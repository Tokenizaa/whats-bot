import { Boom } from '@hapi/boom';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  type AnyMessageContent,
  type BaileysEventMap,
  type UserFacingSocketConfig,
  type WAMessage,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import type { AppDatabase } from '../../storage/database.ts';
import type { InstanceStatus } from '../../../shared/contracts.ts';
import { ContactService } from '../contacts/contact-service.ts';
import { MessageService } from '../messages/message-service.ts';
import { createBaileysLoggerAdapter, OperationsLogger } from '../operations/logger.ts';
import { InstanceAuthStore, type OpenedInstanceAuth } from './auth-store.ts';
import { extractPhoneFromJid, normalizeTargetInput } from './jid-resolver.ts';

export interface ManagedBaileysSocket {
  ev: {
    process(handler: (events: Partial<BaileysEventMap>) => void | Promise<void>): () => void;
  };
  user?: { id?: string; lid?: string; name?: string };
  end: (error: Error | undefined) => Promise<void> | void;
  logout: (msg?: string) => Promise<void>;
  sendMessage: (
    jid: string,
    content: AnyMessageContent
  ) => Promise<WAMessage | undefined>;
  signalRepository?: {
    lidMapping?: {
      getLIDForPN?: (pn: string) => Promise<string | null | undefined>;
      getPNForLID?: (lid: string) => Promise<string | null | undefined>;
    };
  };
}

export type BaileysSocketFactory = (config: UserFacingSocketConfig) => ManagedBaileysSocket;

interface ActiveRuntimeSession {
  instanceId: string;
  attemptId: number;
  socket: ManagedBaileysSocket;
  auth: OpenedInstanceAuth;
  isOpen: boolean;
  unsubscribeEvents: () => void;
}

const BACKOFF_BASE_MS = 2000;
const BACKOFF_MAX_MS = 60_000;

export function calculateBackoffDelayMs(attempt: number): number {
  const exp = Math.min(attempt, 6);
  const raw = Math.min(BACKOFF_BASE_MS * Math.pow(2, Math.max(0, exp - 1)), BACKOFF_MAX_MS);
  const jitter = Math.floor(Math.random() * 500);
  return raw + jitter;
}

export class BaileysMotor {
  private readonly db: AppDatabase;
  private readonly authStore: InstanceAuthStore;
  private readonly contacts: ContactService;
  private readonly messages: MessageService;
  private readonly logger: OperationsLogger;
  private readonly socketFactory: BaileysSocketFactory;

  private readonly activeSessions = new Map<string, ActiveRuntimeSession>();
  private readonly instanceLocks = new Map<string, Promise<unknown>>();
  private readonly reconnectTimers = new Map<string, NodeJS.Timeout>();
  private readonly attemptCounters = new Map<string, number>();

  private isShuttingDown = false;
  private onInstanceStateChanged?: (instanceId: string) => void;

  constructor(deps: {
    db: AppDatabase;
    authStore: InstanceAuthStore;
    contacts: ContactService;
    messages: MessageService;
    logger: OperationsLogger;
    socketFactory?: BaileysSocketFactory;
    onInstanceStateChanged?: (instanceId: string) => void;
  }) {
    this.db = deps.db;
    this.authStore = deps.authStore;
    this.contacts = deps.contacts;
    this.messages = deps.messages;
    this.logger = deps.logger;
    this.socketFactory = deps.socketFactory ?? ((cfg) => makeWASocket(cfg) as unknown as ManagedBaileysSocket);
    this.onInstanceStateChanged = deps.onInstanceStateChanged;
  }

  setInstanceUpdatedCallback(cb: (instanceId: string) => void): void {
    this.onInstanceStateChanged = cb;
  }

  getActiveSocketCount(): number {
    return this.activeSessions.size;
  }

  isInstanceConnected(instanceId: string): boolean {
    const row = this.db
      .prepare('SELECT status FROM instances WHERE id = ?')
      .get(instanceId) as { status: InstanceStatus } | undefined;
    const session = this.activeSessions.get(instanceId);
    return row?.status === 'connected' && session?.isOpen === true;
  }

  async connectInstance(instanceId: string, options?: { reason?: string }): Promise<void> {
    return this.withInstanceLock(instanceId, async () => {
      if (this.isShuttingDown) return;

      this.clearReconnectTimer(instanceId);

      const currentRow = this.db
        .prepare('SELECT id, status FROM instances WHERE id = ?')
        .get(instanceId) as { id: string; status: InstanceStatus } | undefined;
      if (!currentRow) {
        throw new Error('Instância não encontrada.');
      }

      // Connecting is idempotent: never replace a live socket because the UI
      // retried a request or the operator clicked Connect twice.
      const active = this.activeSessions.get(instanceId);
      if (
        active &&
        ['connecting', 'qr_ready', 'connected', 'reconnecting'].includes(currentRow.status)
      ) {
        this.logger.info('motor', 'Conexão já está em andamento; tentativa duplicada ignorada', {
          instanceId,
          context: { attemptId: active.attemptId, status: currentRow.status, socketOpen: active.isOpen },
        });
        return;
      }

      // Tear down only a genuinely stale/superseded socket, preserving auth creds.
      await this.teardownActiveSession(instanceId, 'replaced_by_new_connect_attempt');

      const attemptId = (this.attemptCounters.get(instanceId) ?? 0) + 1;
      this.attemptCounters.set(instanceId, attemptId);

      this.updateInstanceDb(instanceId, {
        status: 'connecting',
        should_auto_reconnect: 1,
        last_error: null,
      });

      this.logger.info('motor', 'Iniciando conexão Baileys', {
        instanceId,
        context: { attemptId, reason: options?.reason ?? 'manual' },
      });

      let auth: OpenedInstanceAuth | null = null;
      try {
        auth = await this.authStore.open(instanceId);
        const baileysLogger = createBaileysLoggerAdapter(this.logger, instanceId);

        let version: [number, number, number] | undefined;
        let versionTimeout: NodeJS.Timeout | undefined;
        try {
          // Version discovery is optional. Never let a slow upstream request
          // keep the instance stuck in "connecting" before a QR can be emitted.
          const latest = await Promise.race([
            fetchLatestBaileysVersion(),
            new Promise<never>((_, reject) => {
              versionTimeout = setTimeout(
                () => reject(new Error('Baileys version lookup timed out')),
                5000
              );
            }),
          ]);
          if (latest?.version) {
            version = latest.version;
          }
        } catch (err) {
          this.logger.warn('motor', 'Usando versão Baileys empacotada; consulta remota indisponível', {
            instanceId,
            context: { reason: err instanceof Error ? err.message : String(err) },
          });
        } finally {
          if (versionTimeout) clearTimeout(versionTimeout);
        }

        const socket = this.socketFactory({
          ...(version ? { version } : {}),
          auth: {
            creds: auth.state.creds,
            keys: makeCacheableSignalKeyStore(auth.state.keys, baileysLogger),
          },
          logger: baileysLogger,
          browser: Browsers.ubuntu('WA Connect'),
          markOnlineOnConnect: false,
          syncFullHistory: false,
          generateHighQualityLinkPreview: false,
          getMessage: async (key) => {
            if (!key.id) return undefined;
            const row = this.db
              .prepare(
                `SELECT body FROM messages
                 WHERE instance_id = ? AND provider_message_id = ?
                 LIMIT 1`
              )
              .get(instanceId, key.id) as { body: string } | undefined;
            return row ? { conversation: row.body } : undefined;
          },
        });

        const session: ActiveRuntimeSession = {
          instanceId,
          attemptId,
          socket,
          auth,
          isOpen: false,
          unsubscribeEvents: () => {},
        };

        session.unsubscribeEvents = socket.ev.process(async (events) => {
          // Fence against stale sockets from previous connection attempts
          const current = this.activeSessions.get(instanceId);
          if (!current || current.attemptId !== attemptId) {
            return;
          }
          await this.processSocketEvents(session, events);
        });

        this.activeSessions.set(instanceId, session);
      } catch (err) {
        if (auth) {
          try {
            auth.close();
          } catch {
            // ignore
          }
        }
        const message = err instanceof Error ? err.message : String(err);
        this.updateInstanceDb(instanceId, {
          status: 'error',
          last_error: message,
          qr_code: null,
        });
        this.logger.error('motor', 'Erro ao inicializar socket Baileys', {
          instanceId,
          context: { attemptId, error: message },
        });
        throw err;
      }
    });
  }

  async disconnectInstance(instanceId: string, options?: { logout?: boolean }): Promise<void> {
    return this.withInstanceLock(instanceId, async () => {
      this.clearReconnectTimer(instanceId);
      const session = this.activeSessions.get(instanceId);

      // Advance attempt counter so any close handler on the torn-down socket ignores reconnect
      const nextAttempt = (this.attemptCounters.get(instanceId) ?? 0) + 1;
      this.attemptCounters.set(instanceId, nextAttempt);

      if (options?.logout) {
        if (session) {
          try {
            await session.socket.logout('Operator logout');
          } catch {
            // Proceed to clear local credentials regardless
          }
        }
        await this.teardownActiveSession(instanceId, 'operator_logout');
        this.authStore.clearCredentials(instanceId);

        this.updateInstanceDb(instanceId, {
          status: 'logged_out',
          qr_code: null,
          qr_updated_at: null,
          should_auto_reconnect: 0,
          reconnect_attempts: 0,
          last_disconnected_at: new Date().toISOString(),
          last_disconnect_code: DisconnectReason.loggedOut,
        });

        this.logger.info('motor', 'Instância desconectada e credenciais removidas (logout)', {
          instanceId,
        });
        return;
      }

      await this.teardownActiveSession(instanceId, 'operator_disconnect');
      this.updateInstanceDb(instanceId, {
        status: 'disconnected',
        qr_code: null,
        qr_updated_at: null,
        should_auto_reconnect: 0,
        reconnect_attempts: 0,
        last_disconnected_at: new Date().toISOString(),
      });

      this.logger.info('motor', 'Instância desconectada preservando sessão', { instanceId });
    });
  }

  async sendViaInstance(input: {
    instanceId: string;
    remoteJid: string;
    messageType: 'text' | 'image' | 'video' | 'audio' | 'document';
    body: string;
    media?: { buffer: Buffer; mimeType: string; originalName: string } | null;
  }): Promise<{ providerMessageId: string | null }> {
    const session = this.activeSessions.get(input.instanceId);
    const row = this.db
      .prepare('SELECT status FROM instances WHERE id = ?')
      .get(input.instanceId) as { status: InstanceStatus } | undefined;

    if (!session || !session.isOpen || row?.status !== 'connected') {
      throw new Error('Instância não está conectada ao WhatsApp.');
    }

    // Normalize every destination at the provider boundary. The DB may contain
    // a phone number, a PN JID, a device-qualified JID, a LID, or a group JID.
    const parsedTarget = normalizeTargetInput(input.remoteJid);
    if (
      parsedTarget.normalizedJid === 'status@broadcast' ||
      parsedTarget.normalizedJid.endsWith('@broadcast')
    ) {
      throw new Error('Este endereço não aceita envio de mensagens.');
    }

    let sendTarget = parsedTarget.normalizedJid;
    if (parsedTarget.isLid && session.socket.signalRepository?.lidMapping?.getPNForLID) {
      try {
        const mappedPn = await session.socket.signalRepository.lidMapping.getPNForLID(sendTarget);
        if (mappedPn) {
          sendTarget = normalizeTargetInput(mappedPn).normalizedJid;
        }
      } catch (err) {
        this.logger.warn('motor', 'Não foi possível resolver o LID para PN; mantendo JID original', {
          instanceId: input.instanceId,
          context: {
            attemptId: session.attemptId,
            recipient: sendTarget,
            error: err instanceof Error ? err.message : String(err),
          },
        });
      }
    }

    let content: AnyMessageContent;
    if (input.media) {
      if (input.messageType === 'image') {
        content = {
          image: input.media.buffer,
          mimetype: input.media.mimeType,
          caption: input.body || undefined,
        };
      } else if (input.messageType === 'video') {
        content = {
          video: input.media.buffer,
          mimetype: input.media.mimeType,
          caption: input.body || undefined,
        };
      } else if (input.messageType === 'audio') {
        content = {
          audio: input.media.buffer,
          mimetype: input.media.mimeType,
          ptt: input.media.mimeType.includes('ogg'),
        };
      } else {
        content = {
          document: input.media.buffer,
          mimetype: input.media.mimeType,
          fileName: input.media.originalName,
          caption: input.body || undefined,
        };
      }
    } else {
      content = { text: input.body };
    }

    let result: WAMessage | undefined;
    try {
      result = await session.socket.sendMessage(sendTarget, content);
    } catch (err) {
      this.logger.error('motor', 'Baileys rejeitou o envio da mensagem', {
        instanceId: input.instanceId,
        context: {
          attemptId: session.attemptId,
          recipient: sendTarget,
          messageType: input.messageType,
          error: err instanceof Error ? err.message : String(err),
        },
      });
      throw err;
    }

    const providerMessageId = result?.key?.id?.trim();
    if (!providerMessageId) {
      this.logger.error('motor', 'Baileys não retornou ID do envio; mensagem não será marcada como enviada', {
        instanceId: input.instanceId,
        context: {
          attemptId: session.attemptId,
          recipient: sendTarget,
          messageType: input.messageType,
        },
      });
      throw new Error('Baileys não confirmou o envio: resposta sem ID de mensagem do WhatsApp.');
    }

    this.logger.info('motor', 'Baileys aceitou o envio e retornou ID do provedor', {
      instanceId: input.instanceId,
      context: {
        attemptId: session.attemptId,
        recipient: result?.key?.remoteJid ?? sendTarget,
        providerMessageId,
        messageType: input.messageType,
      },
    });

    return { providerMessageId };
  }

  async recoverSessionsOnStartup(): Promise<void> {
    if (this.isShuttingDown) return;

    const candidates = this.db
      .prepare(
        `SELECT id, status, should_auto_reconnect
         FROM instances
         WHERE should_auto_reconnect = 1
            OR status IN ('connected', 'connecting', 'reconnecting')`
      )
      .all() as { id: string; status: InstanceStatus; should_auto_reconnect: number }[];

    if (candidates.length === 0) return;

    this.logger.info('motor', 'Recuperando instâncias na inicialização', {
      context: { count: candidates.length },
    });

    const tasks: Promise<void>[] = [];
    for (const inst of candidates) {
      if (!this.authStore.hasStoredCredentials(inst.id)) {
        this.updateInstanceDb(inst.id, {
          status: 'disconnected',
          should_auto_reconnect: 0,
          qr_code: null,
        });
        continue;
      }

      tasks.push(
        this.connectInstance(inst.id, { reason: 'startup_recovery' }).catch((err) => {
          this.logger.error('motor', 'Falha na recuperação automática da instância', {
            instanceId: inst.id,
            context: { error: err instanceof Error ? err.message : String(err) },
          });
        })
      );
    }

    await Promise.allSettled(tasks);
  }

  async shutdownAll(): Promise<void> {
    this.isShuttingDown = true;
    for (const timer of this.reconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.reconnectTimers.clear();

    const ids = Array.from(this.activeSessions.keys());
    for (const id of ids) {
      const nextAttempt = (this.attemptCounters.get(id) ?? 0) + 1;
      this.attemptCounters.set(id, nextAttempt);
      await this.teardownActiveSession(id, 'server_shutdown');
    }

    this.logger.info('motor', 'Motor Baileys encerrado com preservação das credenciais');
  }

  private async processSocketEvents(
    session: ActiveRuntimeSession,
    events: Partial<BaileysEventMap>
  ): Promise<void> {
    const { instanceId, socket, auth } = session;

    if (events['creds.update']) {
      try {
        await auth.saveCreds();
      } catch (err) {
        this.logger.error('motor', 'Falha ao persistir creds.update', {
          instanceId,
          context: { error: err instanceof Error ? err.message : String(err) },
        });
      }
    }

    if (events['connection.update']) {
      const update = events['connection.update'];
      if (update.connection || update.qr || update.isNewLogin) {
        const disconnectError = update.lastDisconnect?.error;
        const statusCode =
          disconnectError && typeof (disconnectError as Boom).output?.statusCode === 'number'
            ? (disconnectError as Boom).output.statusCode
            : null;
        this.logger.info('motor', 'Evento de conexão Baileys recebido', {
          instanceId,
          context: {
            attemptId: session.attemptId,
            connection: update.connection ?? null,
            hasQr: Boolean(update.qr),
            isNewLogin: Boolean(update.isNewLogin),
            disconnectCode: statusCode,
            disconnectMessage: disconnectError?.message ?? null,
          },
        });
      }

      if (update.qr) {
        try {
          const qrDataUrl = await QRCode.toDataURL(update.qr, {
            width: 280,
            margin: 2,
          });
          this.updateInstanceDb(instanceId, {
            status: 'qr_ready',
            qr_code: qrDataUrl,
            qr_updated_at: new Date().toISOString(),
            last_error: null,
          });
          this.logger.info('motor', 'QR Code gerado para pareamento', { instanceId });
        } catch (err) {
          this.logger.error('motor', 'Erro ao converter QR Code', {
            instanceId,
            context: { error: err instanceof Error ? err.message : String(err) },
          });
        }
      }

      if (update.connection === 'connecting') {
        const currentRow = this.db
          .prepare('SELECT status FROM instances WHERE id = ?')
          .get(instanceId) as { status: InstanceStatus } | undefined;

        if (currentRow?.status !== 'qr_ready') {
          this.updateInstanceDb(instanceId, {
            status: 'connecting',
            last_error: null,
          });
        }
      }

      if (update.connection === 'open') {
        session.isOpen = true;
        const me = socket.user ?? auth.state.creds.me;
        const normalizedJid = me?.id ? jidNormalizedUser(me.id) : null;
        const normalizedLid = me?.lid ? jidNormalizedUser(me.lid) : null;
        const phoneNumber = extractPhoneFromJid(normalizedJid);

        this.updateInstanceDb(instanceId, {
          status: 'connected',
          qr_code: null,
          qr_updated_at: null,
          jid: normalizedJid,
          lid: normalizedLid,
          phone_number: phoneNumber,
          push_name: me?.name ?? null,
          last_connected_at: new Date().toISOString(),
          last_disconnect_code: null,
          last_error: null,
          reconnect_attempts: 0,
          should_auto_reconnect: 1,
        });

        this.logger.info('motor', 'Instância conectada ao WhatsApp', {
          instanceId,
          context: { jid: normalizedJid, phoneNumber },
        });
      }

      if (update.connection === 'close') {
        session.isOpen = false;
        await this.handleConnectionClose(session, update.lastDisconnect?.error);
      }
    }

    if (events['lid-mapping.update']) {
      const mapping = events['lid-mapping.update'];
      this.contacts.linkPnAndLid(instanceId, mapping.pn, mapping.lid);
    }

    if (events['messaging-history.set']) {
      const history = events['messaging-history.set'];
      if (history.lidPnMappings) {
        for (const mapping of history.lidPnMappings) {
          this.contacts.linkPnAndLid(instanceId, mapping.pn, mapping.lid);
        }
      }
      for (const c of history.contacts ?? []) {
        if (c.id) {
          this.contacts.upsertFromWhatsApp({
            instanceId,
            primaryJid: c.id,
            altJid: c.phoneNumber ? `${c.phoneNumber}@s.whatsapp.net` : c.lid ?? null,
            displayName: c.name ?? c.notify ?? null,
          });
        }
      }
    }

    if (events['contacts.upsert']) {
      for (const c of events['contacts.upsert']) {
        if (c.id) {
          this.contacts.upsertFromWhatsApp({
            instanceId,
            primaryJid: c.id,
            altJid: c.phoneNumber ? `${c.phoneNumber}@s.whatsapp.net` : c.lid ?? null,
            displayName: c.name ?? c.notify ?? null,
          });
        }
      }
    }

    if (events['contacts.update']) {
      for (const c of events['contacts.update']) {
        if (c.id) {
          this.contacts.upsertFromWhatsApp({
            instanceId,
            primaryJid: c.id,
            altJid: c.phoneNumber ? `${c.phoneNumber}@s.whatsapp.net` : c.lid ?? null,
            displayName: c.name ?? c.notify ?? null,
          });
        }
      }
    }

    if (events['messages.upsert']) {
      const upsert = events['messages.upsert'];
      for (const waMsg of upsert.messages) {
        const downloaded = await this.tryDownloadInboundMedia(session, waMsg);
        this.messages.recordProviderMessage({
          instanceId,
          waMessage: waMsg,
          downloadedMedia: downloaded,
        });
      }
    }

    if (events['messages.update']) {
      for (const item of events['messages.update']) {
        if (item.key?.id && item.update?.status !== undefined && item.update?.status !== null) {
          this.messages.handleMessageStatusUpdate({
            instanceId,
            providerMessageId: item.key.id,
            statusCode: item.update.status,
            eventReceived: `messages.update(status=${item.update.status})`,
          });
        }
      }
    }

    if (events['message-receipt.update']) {
      for (const item of events['message-receipt.update']) {
        if (!item.key?.id) continue;
        const r = item.receipt;
        let statusCode: number | null = null;
        let receiptName = 'receipt';
        if (r.readTimestamp || r.playedTimestamp) {
          statusCode = 4; // READ
          receiptName = r.playedTimestamp ? 'played' : 'read';
        } else if (r.receiptTimestamp) {
          statusCode = 3; // DELIVERY_ACK
          receiptName = 'delivered';
        }
        if (statusCode !== null) {
          this.messages.handleMessageStatusUpdate({
            instanceId,
            providerMessageId: item.key.id,
            statusCode,
            eventReceived: `message-receipt.update(${receiptName})`,
          });
        }
      }
    }
  }

  private async handleConnectionClose(
    session: ActiveRuntimeSession,
    rawError: Boom | Error | undefined
  ): Promise<void> {
    const { instanceId, attemptId } = session;
    const statusCode =
      rawError && typeof (rawError as Boom).output?.statusCode === 'number'
        ? (rawError as Boom).output.statusCode
        : null;
    const errorMessage = rawError?.message ?? 'Conexão encerrada';

    await this.teardownActiveSession(instanceId, `close_${statusCode ?? 'unknown'}`);

    if (this.isShuttingDown) {
      return;
    }

    const row = this.db
      .prepare('SELECT reconnect_attempts, should_auto_reconnect FROM instances WHERE id = ?')
      .get(instanceId) as { reconnect_attempts: number; should_auto_reconnect: number } | undefined;

    if (!row) return;

    // 401 (loggedOut) or 516 (device removed) -> wipe creds & stay logged_out
    if (statusCode === DisconnectReason.loggedOut || statusCode === 516) {
      this.authStore.clearCredentials(instanceId);
      this.updateInstanceDb(instanceId, {
        status: 'logged_out',
        qr_code: null,
        qr_updated_at: null,
        last_disconnected_at: new Date().toISOString(),
        last_disconnect_code: statusCode,
        last_error: 'Sessão encerrada pelo WhatsApp. Novo pareamento por QR Code necessário.',
        should_auto_reconnect: 0,
        reconnect_attempts: 0,
      });
      this.logger.warn('motor', 'Sessão deslogada pelo servidor WhatsApp (credenciais limpas)', {
        instanceId,
        context: { statusCode, attemptId },
      });
      return;
    }

    // 440 (connectionReplaced) -> do not aggressively reconnect loop
    if (statusCode === DisconnectReason.connectionReplaced) {
      this.updateInstanceDb(instanceId, {
        status: 'disconnected',
        qr_code: null,
        qr_updated_at: null,
        last_disconnected_at: new Date().toISOString(),
        last_disconnect_code: statusCode,
        last_error: 'Sessão substituída por outro cliente.',
        should_auto_reconnect: 0,
      });
      this.logger.warn('motor', 'Conexão substituída por outro cliente (440)', {
        instanceId,
        context: { statusCode },
      });
      return;
    }

    if (row.should_auto_reconnect !== 1) {
      this.updateInstanceDb(instanceId, {
        status: 'disconnected',
        qr_code: null,
        last_disconnected_at: new Date().toISOString(),
        last_disconnect_code: statusCode,
      });
      return;
    }

    const nextAttempts = row.reconnect_attempts + 1;
    const delayMs =
      statusCode === DisconnectReason.restartRequired ? 500 : calculateBackoffDelayMs(nextAttempts);

    this.updateInstanceDb(instanceId, {
      status: 'reconnecting',
      qr_code: null,
      last_disconnected_at: new Date().toISOString(),
      last_disconnect_code: statusCode,
      last_error: errorMessage,
      reconnect_attempts: nextAttempts,
    });

    this.logger.warn('motor', 'Reagendando reconexão controlada', {
      instanceId,
      context: { statusCode, nextAttempts, delayMs, errorMessage },
    });

    this.clearReconnectTimer(instanceId);
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(instanceId);
      if (this.isShuttingDown) return;
      this.connectInstance(instanceId, { reason: `auto_reconnect_${statusCode ?? 'err'}` }).catch((err) => {
        this.logger.error('motor', 'Falha ao executar reconexão agendada', {
          instanceId,
          context: { error: err instanceof Error ? err.message : String(err) },
        });
      });
    }, delayMs);
    this.reconnectTimers.set(instanceId, timer);
  }

  private async tryDownloadInboundMedia(
    session: ActiveRuntimeSession,
    waMsg: WAMessage
  ): Promise<{ buffer: Buffer; mimeType: string; originalName: string } | null> {
    const m = waMsg.message;
    if (!m) return null;

    const inner =
      m.ephemeralMessage?.message ??
      m.viewOnceMessage?.message ??
      m.viewOnceMessageV2?.message ??
      m;

    let mimeType: string | null = null;
    let originalName = 'anexo';

    if (inner.imageMessage) {
      mimeType = inner.imageMessage.mimetype ?? 'image/jpeg';
      originalName = `imagem.${mimeType.split('/')[1] || 'jpg'}`;
    } else if (inner.videoMessage) {
      mimeType = inner.videoMessage.mimetype ?? 'video/mp4';
      originalName = `video.${mimeType.split('/')[1] || 'mp4'}`;
    } else if (inner.audioMessage) {
      mimeType = inner.audioMessage.mimetype ?? 'audio/ogg';
      originalName = `audio.ogg`;
    } else if (inner.documentMessage) {
      mimeType = inner.documentMessage.mimetype ?? 'application/octet-stream';
      originalName = inner.documentMessage.fileName ?? 'documento';
    }

    if (!mimeType) return null;

    try {
      const buffer = await downloadMediaMessage(
        waMsg,
        'buffer',
        {},
        {
          logger: createBaileysLoggerAdapter(this.logger, session.instanceId) as never,
          reuploadRequest: (msg) =>
            (session.socket as unknown as { updateMediaMessage: (m: WAMessage) => Promise<WAMessage> }).updateMediaMessage(
              msg
            ),
        }
      );
      if (Buffer.isBuffer(buffer) && buffer.byteLength > 0) {
        return { buffer, mimeType, originalName };
      }
    } catch (err) {
      this.logger.warn('motor', 'Não foi possível baixar mídia recebida', {
        instanceId: session.instanceId,
        context: { messageId: waMsg.key?.id, error: err instanceof Error ? err.message : String(err) },
      });
    }
    return null;
  }

  private async teardownActiveSession(instanceId: string, reason: string): Promise<void> {
    const existing = this.activeSessions.get(instanceId);
    if (!existing) return;
    this.activeSessions.delete(instanceId);

    try {
      existing.unsubscribeEvents();
    } catch {
      // ignore
    }
    try {
      await existing.socket.end(new Error(reason));
    } catch {
      // ignore
    }
    try {
      existing.auth.close();
    } catch {
      // ignore
    }
  }

  private clearReconnectTimer(instanceId: string): void {
    const timer = this.reconnectTimers.get(instanceId);
    if (timer) {
      clearTimeout(timer);
      this.reconnectTimers.delete(instanceId);
    }
  }

  private updateInstanceDb(
    instanceId: string,
    fields: Record<string, string | number | null>
  ): void {
    if (!this.db.open) return;
    const entries = Object.entries(fields);
    if (entries.length === 0) return;

    const now = new Date().toISOString();
    const sets = [...entries.map(([col]) => `${col} = ?`), 'updated_at = ?'].join(', ');
    const values = [...entries.map(([, val]) => val), now, instanceId];

    this.db.prepare(`UPDATE instances SET ${sets} WHERE id = ?`).run(...values);
    this.onInstanceStateChanged?.(instanceId);
  }

  private async withInstanceLock<T>(instanceId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.instanceLocks.get(instanceId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    this.instanceLocks.set(instanceId, next);
    try {
      return await next;
    } finally {
      if (this.instanceLocks.get(instanceId) === next) {
        this.instanceLocks.delete(instanceId);
      }
    }
  }
}
