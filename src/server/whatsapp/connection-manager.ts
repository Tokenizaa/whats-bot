import makeWASocket, { Browsers } from '@whiskeysockets/baileys';
import type { InstanceStatus } from '../../types';
import { AuthStorage, CorruptAuthStateError, type InstanceAuthHandle } from './auth-storage';
import type { EventProcessor } from './event-processor';
import { createBaileysLogger, type WhatsAppObservability } from './observability';
import { extractOwnPhoneFromJid, normalizePhoneInputToPnJid } from './recipient-resolver';
import { classifyDisconnectReason, ReconnectionManager } from './reconnection-manager';
import { ConnectionAttemptConflictError, type SessionManager } from './session-manager';
import type {
  BaileysSocketAdapter,
  BaileysSocketFactory,
  ConnectionAttemptResult,
  InstanceStateSnapshot,
  LidMappingEvent,
  PairingCodeResult,
  PartialConnectionUpdate,
  ProviderMessagePersistence,
  WhatsAppDiagnosticsSummary,
  WhatsAppInboundMessageEvent
} from './types';

export interface ConnectionManagerOptions {
  authStorage: AuthStorage;
  sessionManager: SessionManager;
  reconnectionManager: ReconnectionManager;
  eventProcessor: EventProcessor;
  providerMessageStore: ProviderMessagePersistence;
  observability: WhatsAppObservability;
  socketFactory?: BaileysSocketFactory;
  knownInstanceIdsProvider?: () => string[];
  qrTtlMs?: number;
  pairingReadinessTimeoutMs?: number;
  onStateChange: (snapshot: InstanceStateSnapshot) => void;
  onInboundMessage: (event: WhatsAppInboundMessageEvent) => void;
  onLidMapped: (event: LidMappingEvent) => void;
}

const DEFAULT_QR_TTL_MS = 60_000;
const DEFAULT_PAIRING_READINESS_TIMEOUT_MS = 15_000;

export class ConnectionManager {
  private readonly states = new Map<string, InstanceStateSnapshot>();
  private readonly qrExpiryTimers = new Map<string, NodeJS.Timeout>();
  private readonly qrTtlMs: number;
  private readonly pairingReadinessTimeoutMs: number;
  private readonly socketFactory: BaileysSocketFactory;
  private isShuttingDown = false;

  constructor(private readonly options: ConnectionManagerOptions) {
    this.qrTtlMs = options.qrTtlMs ?? DEFAULT_QR_TTL_MS;
    this.pairingReadinessTimeoutMs =
      options.pairingReadinessTimeoutMs ?? DEFAULT_PAIRING_READINESS_TIMEOUT_MS;
    this.socketFactory = options.socketFactory ?? ((params) => this.createDefaultSocket(params));
  }

  private async createDefaultSocket(params: {
    instanceId: string;
    attemptId: number;
    auth: InstanceAuthHandle['state'];
    logger: ReturnType<typeof createBaileysLogger>;
    getMessage: Parameters<BaileysSocketFactory>[0]['getMessage'];
  }): Promise<BaileysSocketAdapter> {
    const sock = makeWASocket({
      auth: params.auth,
      logger: params.logger,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: true,
      getMessage: params.getMessage
    });

    return sock as unknown as BaileysSocketAdapter;
  }

  private clearQrTimer(instanceId: string): void {
    const timer = this.qrExpiryTimers.get(instanceId);
    if (timer) {
      clearTimeout(timer);
      this.qrExpiryTimers.delete(instanceId);
    }
  }

  private scheduleQrExpiry(instanceId: string, attemptId: number): string {
    this.clearQrTimer(instanceId);
    const expiresAt = new Date(Date.now() + this.qrTtlMs).toISOString();
    const timer = setTimeout(() => {
      this.qrExpiryTimers.delete(instanceId);
      const current = this.states.get(instanceId);
      if (current && current.attemptId === attemptId && current.status === 'qrcode') {
        this.updateState(instanceId, {
          qrCode: undefined,
          qrExpiresAt: undefined,
          failureReason: 'QR Code expirado. Aguardando renovação ou nova solicitação.'
        });
      }
    }, this.qrTtlMs);
    timer.unref?.();
    this.qrExpiryTimers.set(instanceId, timer);
    return expiresAt;
  }

  private updateState(
    instanceId: string,
    patch: Partial<InstanceStateSnapshot>
  ): InstanceStateSnapshot {
    const prev = this.getInstanceState(instanceId);
    const next: InstanceStateSnapshot = {
      ...prev,
      ...patch,
      instanceId,
      updatedAt: new Date().toISOString()
    };
    this.states.set(instanceId, next);
    this.options.onStateChange(next);
    return next;
  }

  getInstanceState(instanceId: string): InstanceStateSnapshot {
    const existing = this.states.get(instanceId);
    if (existing) return existing;

    let hasCreds = false;
    try {
      hasCreds = this.options.authStorage.hasRegisteredSession(instanceId);
    } catch {
      hasCreds = false;
    }

    return {
      instanceId,
      attemptId: 0,
      status: 'disconnected',
      reconnectAttempt: 0,
      hasRegisteredCredentials: hasCreds,
      updatedAt: new Date().toISOString()
    };
  }

  getAllInstanceStates(): InstanceStateSnapshot[] {
    return Array.from(this.states.values());
  }

  isConnected(instanceId: string): boolean {
    const owner = this.options.sessionManager.getOwner(instanceId);
    const state = this.states.get(instanceId);
    return Boolean(owner?.socket && state?.status === 'connected');
  }

  getConnectedSocket(instanceId: string): BaileysSocketAdapter | undefined {
    if (!this.isConnected(instanceId)) return undefined;
    return this.options.sessionManager.getOwner(instanceId)?.socket;
  }

  getDiagnostics(): WhatsAppDiagnosticsSummary {
    const allStates = this.getAllInstanceStates();
    const activeOwners = this.options.sessionManager.getAllOwners().filter((o) => Boolean(o.socket));

    return {
      activeSockets: activeOwners.length,
      connectedInstances: allStates.filter((s) => s.status === 'connected').length,
      connectingInstances: allStates.filter(
        (s) =>
          s.status === 'initializing' ||
          s.status === 'connecting' ||
          s.status === 'qrcode' ||
          s.status === 'pairing' ||
          s.status === 'authenticating'
      ).length,
      reconnectingInstances: allStates.filter((s) => s.status === 'reconnecting').length,
      instances: allStates.map((s) => ({
        instanceId: s.instanceId,
        status: s.status,
        attemptId: s.attemptId,
        reconnectAttempt: s.reconnectAttempt,
        phone: s.phone,
        whatsappJid: s.whatsappJid,
        hasRegisteredCredentials: s.hasRegisteredCredentials,
        errorCode: s.errorCode,
        failureReason: s.failureReason
      }))
    };
  }

  async start(): Promise<void> {
    this.isShuttingDown = false;
    const storedIds = this.options.authStorage.listStoredInstanceIds();
    const knownIds = new Set(this.options.knownInstanceIdsProvider?.() ?? storedIds);
    const candidates = storedIds.filter((id) => knownIds.has(id));

    for (const instanceId of candidates) {
      let hasSession = false;
      try {
        hasSession = this.options.authStorage.hasRegisteredSession(instanceId);
      } catch (err) {
        if (err instanceof CorruptAuthStateError) {
          this.options.observability.error(
            'Credenciais SQLite corrompidas detectadas no startup',
            instanceId,
            { error: err.message }
          );
          this.updateState(instanceId, {
            status: 'error',
            errorCode: 'CORRUPT_AUTH_STATE',
            failureReason: err.message,
            hasRegisteredCredentials: false
          });
        }
        continue;
      }

      if (!hasSession) {
        continue;
      }

      try {
        await this.connect(instanceId);
      } catch (err) {
        this.options.observability.warn('Falha ao recuperar sessão persistida', instanceId, {
          reason: err instanceof Error ? err.message : String(err)
        });
      }
    }
  }

  async stop(): Promise<void> {
    this.isShuttingDown = true;
    this.options.reconnectionManager.clearAll();

    for (const instanceId of Array.from(this.qrExpiryTimers.keys())) {
      this.clearQrTimer(instanceId);
    }

    const owners = this.options.sessionManager.getAllOwners();
    for (const owner of owners) {
      this.options.sessionManager.markExplicitDisconnect(owner.instanceId, owner.attemptId);
      await this.options.sessionManager.retireOwner(owner.instanceId, {
        expectedAttemptId: owner.attemptId,
        callLogout: false,
        closeAuth: true,
        rejectReason: 'Servidor encerrado.'
      });

      const current = this.states.get(owner.instanceId);
      if (current && current.status !== 'logged_out' && current.status !== 'error') {
        this.updateState(owner.instanceId, {
          status: 'disconnected',
          qrCode: undefined,
          qrExpiresAt: undefined,
          pairingCode: undefined
        });
      }
    }
  }

  async connect(instanceId: string, internalOptions: { isReconnect?: boolean } = {}): Promise<ConnectionAttemptResult> {
    this.options.authStorage.validateInstanceId(instanceId);

    const existingOwner = this.options.sessionManager.getOwner(instanceId);
    const existingState = this.states.get(instanceId);
    if (
      existingOwner?.socket &&
      existingState?.status === 'connected' &&
      !internalOptions.isReconnect
    ) {
      return {
        instanceId,
        attemptId: existingOwner.attemptId,
        status: 'connected'
      };
    }

    if (this.options.sessionManager.isConnecting(instanceId)) {
      throw new ConnectionAttemptConflictError(instanceId);
    }

    if (existingOwner) {
      await this.options.sessionManager.retireOwner(instanceId, {
        expectedAttemptId: existingOwner.attemptId,
        callLogout: false,
        closeAuth: true,
        rejectReason: 'Nova tentativa de conexão iniciada.'
      });
    }

    this.options.reconnectionManager.cancelTimer(instanceId);
    this.clearQrTimer(instanceId);

    const owner = this.options.sessionManager.beginAttempt(instanceId, false);
    const attemptId = owner.attemptId;

    this.updateState(instanceId, {
      attemptId,
      status: 'initializing',
      qrCode: undefined,
      qrExpiresAt: undefined,
      pairingCode: undefined,
      failureReason: undefined,
      errorCode: undefined,
      reconnectAttempt: internalOptions.isReconnect
        ? this.options.reconnectionManager.getAttempt(instanceId)
        : 0
    });

    try {
      const logger = createBaileysLogger(this.options.observability, instanceId, { attemptId });
      const authHandle = await this.options.authStorage.openInstanceAuth(instanceId, logger);

      if (!this.options.sessionManager.isCurrentOwner(instanceId, attemptId)) {
        await authHandle.close();
        return { instanceId, attemptId, status: this.getInstanceState(instanceId).status };
      }

      this.options.sessionManager.attachAuthHandle(instanceId, attemptId, authHandle);

      const hasRegistered = Boolean(authHandle.state.creds.registered && authHandle.state.creds.me?.id);
      this.updateState(instanceId, {
        status: 'connecting',
        hasRegisteredCredentials: hasRegistered,
        whatsappJid: authHandle.state.creds.me?.id,
        phone: extractOwnPhoneFromJid(authHandle.state.creds.me?.id),
        profileName: authHandle.state.creds.me?.name
      });

      const socket = await this.socketFactory({
        instanceId,
        attemptId,
        auth: authHandle.state,
        logger,
        getMessage: async (key) => {
          return this.options.providerMessageStore.getProviderMessage(instanceId, {
            id: key.id,
            remoteJid: key.remoteJid,
            fromMe: key.fromMe
          });
        }
      });

      if (!this.options.sessionManager.isCurrentOwner(instanceId, attemptId)) {
        try {
          await Promise.resolve(socket.end(undefined));
        } catch {
          // Ignore stale end error.
        }
        await authHandle.close();
        return { instanceId, attemptId, status: this.getInstanceState(instanceId).status };
      }

      const unsubscribe = this.options.eventProcessor.attach({
        instanceId,
        attemptId,
        socket,
        authHandle,
        callbacks: {
          isCurrentAttempt: () =>
            !this.isShuttingDown &&
            this.options.sessionManager.isCurrentOwner(instanceId, attemptId),
          onConnectionUpdate: (update, qrDataUrl) =>
            this.handleConnectionUpdate(instanceId, attemptId, socket, authHandle, update, qrDataUrl),
          onInboundMessage: (event) => this.options.onInboundMessage(event),
          onLidMapped: (event) => this.options.onLidMapped(event)
        }
      });

      this.options.sessionManager.attachSocket(instanceId, attemptId, socket, unsubscribe);
      this.options.sessionManager.releaseConnectLock(instanceId, attemptId);

      return {
        instanceId,
        attemptId,
        status: this.getInstanceState(instanceId).status
      };
    } catch (err) {
      this.options.sessionManager.releaseConnectLock(instanceId, attemptId);
      const message = err instanceof Error ? err.message : String(err);
      const errorCode =
        err instanceof CorruptAuthStateError ? 'CORRUPT_AUTH_STATE' : 'CONNECTION_INIT_FAILED';

      await this.options.sessionManager.retireOwner(instanceId, {
        expectedAttemptId: attemptId,
        callLogout: false,
        closeAuth: true,
        rejectReason: message
      });

      this.updateState(instanceId, {
        status: 'error',
        errorCode,
        failureReason: message,
        qrCode: undefined,
        qrExpiresAt: undefined,
        pairingCode: undefined
      });
      throw err;
    }
  }

  private async handleConnectionUpdate(
    instanceId: string,
    attemptId: number,
    socket: BaileysSocketAdapter,
    authHandle: InstanceAuthHandle,
    update: PartialConnectionUpdate,
    qrDataUrl?: string
  ): Promise<void> {
    if (!this.options.sessionManager.isCurrentOwner(instanceId, attemptId)) {
      return;
    }

    const currentState = this.getInstanceState(instanceId);

    if (update.isNewLogin) {
      this.clearQrTimer(instanceId);
      this.updateState(instanceId, {
        status: 'authenticating',
        qrCode: undefined,
        qrExpiresAt: undefined,
        pairingCode: undefined,
        failureReason: undefined,
        errorCode: undefined
      });
    }

    if (update.qr && qrDataUrl) {
      const qrExpiresAt = this.scheduleQrExpiry(instanceId, attemptId);
      this.updateState(instanceId, {
        status: currentState.pairingMethod === 'pairing_code' && currentState.pairingCode
          ? currentState.status
          : 'qrcode',
        qrCode: qrDataUrl,
        qrExpiresAt,
        pairingMethod: currentState.pairingMethod ?? 'qr',
        failureReason: undefined,
        errorCode: undefined
      });
    } else if (update.connection === 'connecting' && !update.isNewLogin) {
      if (
        currentState.status !== 'qrcode' &&
        currentState.status !== 'pairing' &&
        currentState.status !== 'authenticating' &&
        currentState.status !== 'connected'
      ) {
        this.updateState(instanceId, {
          status: 'connecting',
          failureReason: undefined,
          errorCode: undefined
        });
      }
    }

    if (update.connection === 'open') {
      this.clearQrTimer(instanceId);
      this.options.reconnectionManager.reset(instanceId);

      const jid = socket.user?.id || authHandle.state.creds.me?.id;
      const phone = extractOwnPhoneFromJid(jid) || currentState.phone;
      const profileName = socket.user?.name || authHandle.state.creds.me?.name || currentState.profileName;

      this.updateState(instanceId, {
        status: 'connected',
        phone,
        whatsappJid: jid,
        profileName,
        qrCode: undefined,
        qrExpiresAt: undefined,
        pairingCode: undefined,
        failureReason: undefined,
        errorCode: undefined,
        reconnectAttempt: 0,
        lastConnectedAt: new Date().toISOString(),
        hasRegisteredCredentials: true
      });
      return;
    }

    if (update.connection === 'close') {
      this.clearQrTimer(instanceId);
      const owner = this.options.sessionManager.getOwner(instanceId);
      const isExplicit = Boolean(owner?.explicitDisconnect || this.isShuttingDown);

      await this.options.sessionManager.retireOwner(instanceId, {
        expectedAttemptId: attemptId,
        callLogout: false,
        closeAuth: true,
        rejectReason: 'Conexão fechada antes da conclusão do pareamento.'
      });

      if (isExplicit) {
        this.updateState(instanceId, {
          status: 'disconnected',
          qrCode: undefined,
          qrExpiresAt: undefined,
          pairingCode: undefined
        });
        return;
      }

      const lastError = update.lastDisconnect?.error;
      const classification = classifyDisconnectReason(lastError);

      this.options.observability.warn('Conexão Baileys encerrada', instanceId, {
        attemptId,
        statusCode: classification.statusCode,
        action: classification.action,
        errorCode: classification.errorCode
      });

      if (classification.clearCredentials) {
        await this.options.authStorage.clearInstanceAuth(instanceId);
        this.options.reconnectionManager.reset(instanceId);
        this.updateState(instanceId, {
          status: classification.terminalStatus,
          qrCode: undefined,
          qrExpiresAt: undefined,
          pairingCode: undefined,
          failureReason: classification.reason,
          errorCode: classification.errorCode,
          reconnectAttempt: 0,
          hasRegisteredCredentials: false
        });
        return;
      }

      if (!classification.shouldReconnect) {
        this.options.reconnectionManager.reset(instanceId);
        this.updateState(instanceId, {
          status: classification.terminalStatus,
          qrCode: undefined,
          qrExpiresAt: undefined,
          pairingCode: undefined,
          failureReason: classification.reason,
          errorCode: classification.errorCode
        });
        return;
      }

      const scheduleResult = this.options.reconnectionManager.evaluateAndSchedule(
        instanceId,
        classification,
        async () => {
          if (this.isShuttingDown) return;
          try {
            await this.connect(instanceId, { isReconnect: true });
          } catch (err) {
            this.options.observability.warn('Tentativa de reconexão falhou', instanceId, {
              reason: err instanceof Error ? err.message : String(err)
            });
          }
        }
      );

      if (scheduleResult.exhausted) {
        this.updateState(instanceId, {
          status: 'error',
          qrCode: undefined,
          qrExpiresAt: undefined,
          pairingCode: undefined,
          errorCode: 'MAX_RECONNECT_ATTEMPTS',
          failureReason: 'Limite máximo de tentativas de reconexão automática atingido.',
          reconnectAttempt: scheduleResult.attempt
        });
        return;
      }

      this.updateState(instanceId, {
        status: 'reconnecting',
        qrCode: undefined,
        qrExpiresAt: undefined,
        pairingCode: undefined,
        errorCode: classification.errorCode,
        failureReason: classification.reason,
        reconnectAttempt: scheduleResult.attempt
      });
    }
  }

  async requestPairingCode(instanceId: string, phoneNumber: string): Promise<PairingCodeResult> {
    this.options.authStorage.validateInstanceId(instanceId);
    const pnJid = normalizePhoneInputToPnJid(phoneNumber);
    const cleanDigits = pnJid.split('@')[0];

    let owner = this.options.sessionManager.getOwner(instanceId);
    const currentState = this.getInstanceState(instanceId);
    if (owner?.socket && currentState.status === 'connected') {
      throw new Error('Instância já está conectada ao WhatsApp.');
    }

    if (!owner) {
      await this.connect(instanceId);
      owner = this.options.sessionManager.getOwner(instanceId);
    }

    if (!owner || !owner.socket) {
      throw new Error('Socket WhatsApp indisponível para solicitar código de pareamento.');
    }

    const attemptId = owner.attemptId;
    await this.options.sessionManager.waitForPairingReadiness(
      instanceId,
      attemptId,
      this.pairingReadinessTimeoutMs
    );

    const activeOwner = this.options.sessionManager.getOwner(instanceId);
    if (!activeOwner || activeOwner.attemptId !== attemptId || !activeOwner.socket) {
      throw new Error('Tentativa de conexão substituída antes da emissão do código.');
    }

    const pairingCode = await activeOwner.socket.requestPairingCode(cleanDigits);
    this.clearQrTimer(instanceId);

    this.updateState(instanceId, {
      status: 'pairing',
      pairingCode,
      pairingMethod: 'pairing_code',
      phone: cleanDigits,
      qrCode: undefined,
      qrExpiresAt: undefined,
      failureReason: undefined,
      errorCode: undefined
    });

    return {
      instanceId,
      attemptId,
      pairingCode,
      status: 'pairing'
    };
  }

  async disconnect(instanceId: string): Promise<void> {
    this.options.authStorage.validateInstanceId(instanceId);
    this.options.reconnectionManager.reset(instanceId);
    this.clearQrTimer(instanceId);

    const owner = this.options.sessionManager.getOwner(instanceId);
    if (owner) {
      this.options.sessionManager.markExplicitDisconnect(instanceId, owner.attemptId);
      this.updateState(instanceId, {
        status: 'disconnecting',
        qrCode: undefined,
        qrExpiresAt: undefined,
        pairingCode: undefined
      });
      await this.options.sessionManager.retireOwner(instanceId, {
        expectedAttemptId: owner.attemptId,
        callLogout: true,
        closeAuth: true,
        rejectReason: 'Desconectado explicitamente pelo usuário.'
      });
    }

    await this.options.authStorage.clearInstanceAuth(instanceId);
    this.updateState(instanceId, {
      status: 'disconnected',
      qrCode: undefined,
      qrExpiresAt: undefined,
      pairingCode: undefined,
      failureReason: undefined,
      errorCode: undefined,
      reconnectAttempt: 0,
      hasRegisteredCredentials: false
    });
  }

  async restart(instanceId: string): Promise<ConnectionAttemptResult> {
    this.options.authStorage.validateInstanceId(instanceId);
    this.options.reconnectionManager.reset(instanceId);
    this.clearQrTimer(instanceId);

    const owner = this.options.sessionManager.getOwner(instanceId);
    if (owner) {
      this.options.sessionManager.markExplicitDisconnect(instanceId, owner.attemptId);
      await this.options.sessionManager.retireOwner(instanceId, {
        expectedAttemptId: owner.attemptId,
        callLogout: false,
        closeAuth: true,
        rejectReason: 'Instância reiniciada pelo usuário.'
      });
    }

    return this.connect(instanceId);
  }

  async removeInstance(instanceId: string): Promise<void> {
    this.options.authStorage.validateInstanceId(instanceId);
    this.options.reconnectionManager.reset(instanceId);
    this.clearQrTimer(instanceId);

    const owner = this.options.sessionManager.getOwner(instanceId);
    if (owner) {
      this.options.sessionManager.markExplicitDisconnect(instanceId, owner.attemptId);
      await this.options.sessionManager.retireOwner(instanceId, {
        expectedAttemptId: owner.attemptId,
        callLogout: true,
        closeAuth: true,
        rejectReason: 'Instância removida.'
      });
    }

    await this.options.authStorage.clearInstanceAuth(instanceId);
    this.states.delete(instanceId);
  }
}
