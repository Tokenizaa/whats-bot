import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import QRCode from 'qrcode';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  makeCacheableSignalKeyStore,
  Browsers,
  proto,
  jidNormalizedUser,
  generateMessageID,
  downloadMediaMessage,
  type WAMessage,
  type AnyMessageContent,
  type WASocket
} from '@whiskeysockets/baileys';
import type { ILogger } from '@whiskeysockets/baileys/lib/Utils/logger';
import Boom from '@hapi/boom';
import { normalizeContactAddress, resolveIncomingIdentity } from './whatsapp-identity';
import { validatePublicHttpUrl } from './webhook-security';
import { db } from './db';
import { aiService } from './ai-service';
import { resolvePersistentStorageDir, detectPlatformEnvironment } from './sqlite-bootstrap';
import {
  WhatsAppInstance,
  InstanceStatus,
  ChatMessage,
  MessageType,
  MessageStatus,
  Contact,
  Conversation,
  InteractiveButton,
  InteractiveListSection
} from '../types';

export const eventBus = new EventEmitter();

export interface IWhatsAppProvider {
  connect(instanceId: string): Promise<{ qrCode?: string; pairingCode?: string }>;
  disconnect(instanceId: string): Promise<void>;
  unpair(instanceId: string): Promise<void>;
  restart(instanceId: string): Promise<void>;
  sendMessage(instanceId: string, toPhone: string, content: string, type?: MessageType, mediaUrl?: string, fileName?: string): Promise<ChatMessage>;
  sendProduct(instanceId: string, toPhone: string, productId: string): Promise<ChatMessage>;
  sendInteractive(instanceId: string, toPhone: string, interactiveData: ChatMessage['interactiveData']): Promise<ChatMessage>;
  getStatus(instanceId: string): InstanceStatus;
}

interface BaileysSession {
  socket: WASocket;
  instanceId: string;
  qrCode?: string;
  pairingCode?: string;
  isConnected: boolean;
  phone?: string;
  retryCount: number;
  lastActivity: Date;
  // Connection health monitoring
  pingInterval?: NodeJS.Timeout;
  reconnectTimeout?: NodeJS.Timeout;
  lastPongReceived: Date;
  connectionHealthy: boolean;
  consecutiveFailures: number;
  // Unique identifier for this connection attempt. Used to detect
  // if the session is still the valid attempt before resolving QR.
  connectionAttemptId: string;
  // Flag to prevent multiple simultaneous reconnection attempts
  isReconnecting: boolean;
  // Store the real message ID mapping for receipt tracking
  messageIdMap: Map<string, string>; // localId -> baileysId
  // Pending credentials save promise
  pendingCredsSave?: Promise<void>;
  // QR timeout
  qrTimeout?: NodeJS.Timeout;
}

export class WhatsAppEngine implements IWhatsAppProvider {
  private sessionsDir: string;
  private baileysSessions: Map<string, BaileysSession> = new Map();
  private connectingPromises: Map<string, Promise<{ qrCode?: string; pairingCode?: string }>> = new Map();
  private connectionCancels: Map<string, (reason: Error) => void> = new Map();
  private pendingReceiptStatuses: Map<string, ChatMessage['status']> = new Map();
  private reconnectTimers: Map<string, NodeJS.Timeout> = new Map();
  private reconnectAttempts: Map<string, number> = new Map();
  private readonly MAX_RETRIES = 10;
  private readonly BASE_RETRY_DELAY_MS = 5000;
  private readonly MAX_RETRY_DELAY_MS = 300000; // 5 minutes max
  private readonly PING_INTERVAL_MS = 25000; // 25 seconds
  private readonly PONG_TIMEOUT_MS = 10000; // 10 seconds to receive pong
  private readonly HEALTH_CHECK_INTERVAL_MS = 30000; // 30 seconds
  private isShuttingDown = false;

  constructor() {
    // Use SAME persistent directory logic as SQLite database (sqlite-bootstrap.ts)
    // This ensures sessions and database are in the same persistent location on Render
    const env = detectPlatformEnvironment();
    const dataDir = process.env.SQLITE_STORAGE_DIR
      ? process.env.SQLITE_STORAGE_DIR
      : path.resolve(process.cwd(), 'data');
    const storageDir = resolvePersistentStorageDir(dataDir, env);
    this.sessionsDir = path.join(storageDir, 'sessions');

    if (!fs.existsSync(this.sessionsDir)) {
      fs.mkdirSync(this.sessionsDir, { recursive: true });
    }
    console.log(`[Baileys] Diretório de sessões persistente: ${this.sessionsDir}`);

    // Start global health check monitor
    this.startHealthMonitor();

    // Handle graceful shutdown (WITHOUT logout to preserve credentials)
    this.setupGracefulShutdown();

    // Reconcile persisted instance state immediately; never expose stale "connected".
    void this.restoreSessions();
  }

  private setupGracefulShutdown() {
    const shutdown = async (signal: string) => {
      console.log(`[Baileys] Received ${signal}, initiating graceful shutdown (preserving credentials)...`);
      this.isShuttingDown = true;

      // Stop health monitor and scheduled reconnections before closing sockets
      for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
      this.reconnectTimers.clear();
      this.reconnectAttempts.clear();

      // Disconnect all sessions cleanly - WITHOUT logout to preserve credentials
      for (const [instanceId, session] of this.baileysSessions.entries()) {
        this.baileysSessions.delete(instanceId);
        try {
          if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
          if (session.qrTimeout) clearTimeout(session.qrTimeout);
          if (session.pingInterval) clearInterval(session.pingInterval);
          if (session.socket) {
            // Close socket gracefully without logout - preserves creds.json
            // CRITICAL FIX: Use end() instead of logout() to avoid invalidating credentials
            await session.socket.end(new Error(`Process shutdown: ${signal}`)).catch(() => {});
          }
          if (session.pendingCredsSave) {
            await session.pendingCredsSave;
          }
        } catch (err) {
          console.warn(`[Baileys] Error during shutdown for ${instanceId}:`, err);
        }
      }

      console.log('[Baileys] Graceful shutdown complete (credentials preserved)');
      process.exit(0);
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  }

  private startHealthMonitor() {
    setInterval(() => {
      if (this.isShuttingDown) return;

      for (const [instanceId, session] of this.baileysSessions.entries()) {
        if (!session.isConnected || !session.socket) continue;

        const timeSinceLastPong = Date.now() - session.lastPongReceived.getTime();

        // If we haven't received a pong in time, mark as unhealthy
        if (timeSinceLastPong > this.PONG_TIMEOUT_MS * 2) {
          if (session.connectionHealthy) {
            console.warn(`[Baileys:${instanceId}] Connection unhealthy - no pong received for ${timeSinceLastPong}ms`);
            session.connectionHealthy = false;
          }

          // If too many consecutive failures, force reconnect
          if (session.consecutiveFailures >= 3) {
            console.error(`[Baileys:${instanceId}] Too many consecutive failures, forcing reconnect...`);
            this.forceReconnect(instanceId);
          }
        }
      }
    }, this.HEALTH_CHECK_INTERVAL_MS);
  }

  private async forceReconnect(instanceId: string) {
    const session = this.baileysSessions.get(instanceId);
    if (!session) return;

    // Clear existing timers
    if (session.pingInterval) clearInterval(session.pingInterval);
    if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);

    // CRITICAL FIX: Close socket gracefully without logout to preserve credentials
    try {
      await session.socket?.end(undefined).catch(() => {});
    } catch {}

    session.isConnected = false;
    session.connectionHealthy = false;

    // Trigger reconnection logic
    this.handleReconnection(instanceId);
  }

  private calculateRetryDelay(retryCount: number): number {
    // Exponential backoff with jitter: base * 2^retry + random(0, 1000)
    const delay = Math.min(
      this.BASE_RETRY_DELAY_MS * Math.pow(2, retryCount),
      this.MAX_RETRY_DELAY_MS
    );
    return delay + Math.floor(Math.random() * 1000);
  }

  private startPingInterval(instanceId: string) {
    const session = this.baileysSessions.get(instanceId);
    if (!session || !session.socket) return;

    // Clear any existing ping interval
    if (session.pingInterval) clearInterval(session.pingInterval);

    session.lastPongReceived = new Date();
    session.connectionHealthy = true;
    session.consecutiveFailures = 0;

    session.pingInterval = setInterval(async () => {
      if (this.isShuttingDown || !session.isConnected || !session.socket) {
        if (session.pingInterval) clearInterval(session.pingInterval);
        return;
      }

      try {
        // Send a ping using Baileys' built-in mechanism
        await session.socket.query({
          tag: 'iq',
          attrs: {
            to: session.socket.user?.id || 's.whatsapp.net',
            type: 'get',
            id: `ping_${Date.now()}`,
            xmlns: 'w:p'
          },
          content: [{ tag: 'ping', attrs: {} }]
        });

        // Query succeeded = pong received
        session.lastPongReceived = new Date();
        session.consecutiveFailures = 0;
        session.connectionHealthy = true;
      } catch (err) {
        session.consecutiveFailures++;
        console.warn(`[Baileys:${instanceId}] Ping failed (${session.consecutiveFailures}/3):`, err instanceof Error ? err.message : err);

        if (session.consecutiveFailures >= 3) {
          console.error(`[Baileys:${instanceId}] Connection lost after ping failures, triggering reconnect...`);
          clearInterval(session.pingInterval!);
          this.handleReconnection(instanceId);
        }
      }
    }, this.PING_INTERVAL_MS);

    // Don't prevent process exit
    session.pingInterval.unref?.();
  }

  private handleReconnection(instanceId: string) {
    if (this.isShuttingDown || this.reconnectTimers.has(instanceId)) return;

    const instance = db.getInstance(instanceId);
    if (!instance || instance.provider !== 'baileys') return;

    const session = this.baileysSessions.get(instanceId);
    const currentAttempt = Math.max(
      this.reconnectAttempts.get(instanceId) || 0,
      session?.retryCount || 0
    );
    if (currentAttempt >= this.MAX_RETRIES) {
      if (session) {
        this.baileysSessions.delete(instanceId);
        if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
        session.isConnected = false;
        session.socket.end(new Error('Baileys reconnection limit reached'));
      }
      db.updateInstance(instanceId, { status: 'error', failureReason: 'Falha ao reconectar após várias tentativas' });
      this.broadcast('instance.updated', { instanceId, status: 'error' });
      db.addLog('error', 'baileys', `Instância "${instance.name}" falhou ao reconectar após ${this.MAX_RETRIES} tentativas.`);
      return;
    }

    const nextAttempt = currentAttempt + 1;
    this.reconnectAttempts.set(instanceId, nextAttempt);
    console.log(`[Baileys:${instanceId}] Scheduling reconnection attempt ${nextAttempt}/${this.MAX_RETRIES}...`);

    db.updateInstance(instanceId, { status: 'reconnecting' });
    this.broadcast('instance.updated', { instanceId, status: 'reconnecting' });

    const delay = this.calculateRetryDelay(currentAttempt);
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(instanceId);
      if (session) session.reconnectTimeout = undefined;
      if (this.isShuttingDown) return;
      // If a manual/new connection replaced this socket, its lifecycle owns the instance.
      if (session && this.baileysSessions.has(instanceId) && this.baileysSessions.get(instanceId) !== session) return;

      void this.connectBaileys(instanceId, nextAttempt).catch(err => {
        console.error(`[Baileys:${instanceId}] Reconnection attempt ${nextAttempt} failed:`, err);
        if (this.reconnectAttempts.get(instanceId) !== nextAttempt) return;
        if (nextAttempt < this.MAX_RETRIES) {
          this.handleReconnection(instanceId);
        } else {
          db.updateInstance(instanceId, { status: 'error', failureReason: 'Falha ao reconectar após várias tentativas' });
          this.broadcast('instance.updated', { instanceId, status: 'error' });
          db.addLog('error', 'baileys', `Instância "${instance.name}" falhou ao reconectar após ${this.MAX_RETRIES} tentativas.`);
        }
      });
    }, delay);

    this.reconnectTimers.set(instanceId, timer);
    if (session) session.reconnectTimeout = timer;
    timer.unref?.();
  }

  private async restoreSessions() {
    try {
      const instances = db.getInstances().filter(i => i.provider === 'baileys');
      for (const instance of instances) {
        // Persisted DB status is not proof of a live socket. Reconcile each instance.
        const credsPath = path.join(this.sessionsDir, instance.id, 'creds.json');
        const hasPersistedCreds = fs.existsSync(credsPath);

        // CRITICAL FIX: Also restore instances in 'reconnecting' state
        // They have valid credentials and were attempting to reconnect before shutdown
        // Restore if:
        // 1. Has persisted credentials (previously paired session) OR
        // 2. Status is 'connected' (active connection expected) OR
        // 3. Status is 'error' (attempt auto-reconnection) OR
        // 4. Status is 'reconnecting' (was reconnecting before shutdown)
        // DO NOT auto-restore if status is 'qrcode' or 'connecting' (QR expired)
        // DO NOT restore if status is 'disconnected' WITHOUT persisted credentials
        const shouldRestore = hasPersistedCreds ||
          instance.status === 'connected' ||
          instance.status === 'error' ||
          instance.status === 'reconnecting';

        if (shouldRestore) {
          console.log(`[Baileys] Restaurando sessão para ${instance.name} (${instance.id}) - status: ${instance.status}, temCreds: ${hasPersistedCreds}`);

          // Update status to 'restoring' for UI to distinguish from new connection
          if (hasPersistedCreds && instance.status !== 'connected') {
            db.updateInstance(instance.id, { status: 'restoring' });
            this.broadcast('instance.updated', { instanceId: instance.id, status: 'restoring' });
          }

          await this.connectBaileys(instance.id, 0, true).catch(err => {
            console.error(`[Baileys] Falha ao restaurar ${instance.id}:`, err.message);
            db.updateInstance(instance.id, {
              status: 'error',
              qrCode: undefined,
              pairingCode: undefined,
              failureReason: `Falha ao restaurar sessão: ${err.message}`
            });
            this.broadcast('instance.updated', { instanceId: instance.id, status: 'error' });
            // A transient startup/network timeout must not permanently strand a valid auth state.
            if (hasPersistedCreds) this.handleReconnection(instance.id);
          });
        } else {
          // Remove orphaned Signal key files too; a later QR must start from a clean auth state.
          const sessionPath = path.join(this.sessionsDir, instance.id);
          if (fs.existsSync(sessionPath)) fs.rmSync(sessionPath, { recursive: true, force: true });
          if (instance.status === 'connected' || instance.status === 'connecting' || instance.status === 'reconnecting' || instance.status === 'qrcode') {
            db.updateInstance(instance.id, {
              status: 'disconnected',
              qrCode: undefined,
              pairingCode: undefined,
              failureReason: 'Credenciais Baileys não encontradas neste armazenamento'
            });
            this.broadcast('instance.updated', { instanceId: instance.id, status: 'disconnected' });
          }
        }
      }
    } catch (err) {
      console.error('[Baileys] Erro ao restaurar sessões:', err);
    }
  }

  private applyPendingReceipt(message: ChatMessage): ChatMessage {
    if (!message.providerMessageId) return message;
    const key = `${message.instanceId}:${message.providerMessageId}`;
    const pendingStatus = this.pendingReceiptStatuses.get(key);
    if (!pendingStatus) return message;
    this.pendingReceiptStatuses.delete(key);
    return db.updateMessageStatusByProviderId(message.instanceId, message.providerMessageId, pendingStatus) || message;
  }

  private isSessionReady(session?: BaileysSession): boolean {
    if (!session?.isConnected || !session.socket) return false;
    // A close event may be queued while the WebSocket is already closing.
    const readyState = (session.socket as any).ws?.readyState;
    return readyState === undefined || readyState === 1;
  }

  getActiveSessionCount(): number {
    return Array.from(this.baileysSessions.values()).filter(session => this.isSessionReady(session)).length;
  }

  getStatus(instanceId: string): InstanceStatus {
    const inst = db.getInstance(instanceId);
    if (!inst) return 'disconnected';
    if (inst.provider === 'baileys') {
      const session = this.baileysSessions.get(instanceId);
      if (this.isSessionReady(session)) return 'connected';
      if (session?.qrCode) return 'qrcode';
      if (session && inst.status === 'error') return 'error';
      if (session) return 'reconnecting';
      if (inst.status === 'connected' || inst.status === 'connecting' || inst.status === 'reconnecting' || inst.status === 'qrcode') {
        const credsPath = path.join(this.sessionsDir, instanceId, 'creds.json');
        return fs.existsSync(credsPath) ? 'reconnecting' : 'disconnected';
      }
    }
    return inst.status;
  }

  /**
   * Find local message ID by Baileys message ID.
   * Checks in-memory mapping first, then falls back to database lookup.
   * This ensures receipt matching works even after server restart.
   */
  private async findLocalMessageId(instanceId: string, session: BaileysSession, baileysMessageId: string): Promise<string | null> {
    // 1. Check in-memory mapping first (fastest)
    for (const [localId, baileysId] of session.messageIdMap.entries()) {
      if (baileysId === baileysMessageId) {
        return localId;
      }
    }

    // 2. Fallback: Search database for message with matching providerMessageId
    // This handles cases where server restarted and in-memory mapping was lost
    const messages = db.getMessages('').filter(m =>
      m.instanceId === instanceId && m.providerMessageId === baileysMessageId
    );
    if (messages.length > 0) {
      // Restore the in-memory mapping for future lookups
      session.messageIdMap.set(messages[0].id, baileysMessageId);
      console.log(`[Baileys:${instanceId}] Restored message mapping from DB: ${messages[0].id} -> ${baileysMessageId}`);
      return messages[0].id;
    }

    // 3. Also check by providerJid + content as last resort (for messages without providerMessageId)
    // This is less reliable but can help in edge cases
    return null;
  }

  async connect(instanceId: string): Promise<{ qrCode?: string; pairingCode?: string }> {
    const instance = db.getInstance(instanceId);
    if (!instance) {
      throw new Error(`Instância ${instanceId} não encontrada`);
    }

    const pendingReconnect = this.reconnectTimers.get(instanceId);
    if (pendingReconnect) clearTimeout(pendingReconnect);
    this.reconnectTimers.delete(instanceId);
    this.reconnectAttempts.delete(instanceId);

    // Baileys é o único provedor suportado
    return this.connectBaileys(instanceId);
  }

  private async connectBaileys(instanceId: string, retryCount = 0, isRestoring = false): Promise<{ qrCode?: string; pairingCode?: string }> {
    const instance = db.getInstance(instanceId);
    if (!instance) throw new Error(`Instância ${instanceId} não encontrada`);

    // Se já existe uma conexão em andamento para esta instância, reutiliza a promise existente.
    // Impede criação de sockets duplicados para a mesma instância.
    const existingPromise = this.connectingPromises.get(instanceId);
    if (existingPromise) {
      console.log(`[Baileys:${instanceId}] Conexão já em andamento, reutilizando promise existente`);
      return existingPromise;
    }

    // Reuse an already-connected socket or the still-valid QR currently shown.
    const existingSession = this.baileysSessions.get(instanceId);
    if (existingSession?.qrCode && !existingSession.isConnected) {
      return { qrCode: existingSession.qrCode, pairingCode: existingSession.pairingCode };
    }
    if (existingSession && existingSession.isConnected) {
      db.updateInstance(instanceId, { status: 'connected' });
      this.broadcast('instance.updated', { instanceId, status: 'connected' });
      return { qrCode: undefined, pairingCode: undefined };
    }

    // Verifica se existem credenciais persistidas ANTES de decidir o fluxo
    const sessionPath = path.join(this.sessionsDir, instanceId);
    const credsPath = path.join(sessionPath, 'creds.json');
    const hasPersistedCreds = fs.existsSync(credsPath);

    // Gera identificador único desta tentativa de conexão.
    const connectionAttemptId = `${instanceId}-${crypto.randomUUID()}`;

    // Cria a promise que será resolvida quando o QR chegar, a conexão abrir, ou houver timeout
    let qrResolve: ((value: { qrCode?: string; pairingCode?: string }) => void) | undefined;
    let qrReject: ((err: Error) => void) | undefined;
    let attemptRetired = false;

    const qrPromise = new Promise<{ qrCode?: string; pairingCode?: string }>((resolve, reject) => {
      qrResolve = resolve;
      qrReject = reject;
    });
    const cancelConnection = (reason: Error) => {
      attemptRetired = true;
      if (qrResolve && qrReject) {
        const reject = qrReject;
        qrResolve = undefined;
        qrReject = undefined;
        reject(reason);
      }
    };
    this.connectionCancels.set(instanceId, cancelConnection);
    const assertAttemptActive = () => {
      if (attemptRetired || this.isShuttingDown || this.connectionCancels.get(instanceId) !== cancelConnection) {
        throw new Error('Tentativa de conexão Baileys cancelada ou substituída');
      }
    };

    // Guarda a promise para evitar sockets duplicados enquanto a conexão está em andamento
    this.connectingPromises.set(instanceId, qrPromise);

    try {
      // Limpa QR antigo e estado anterior ANTES de iniciar nova conexão.
      // Nunca reutiliza QR Code persistido de uma conexão anterior — o QR é temporário.
      if (!isRestoring) {
        // Nova conexão solicitada pelo usuário: limpa QR antigo e inicia do zero
        db.updateInstance(instanceId, {
          status: 'connecting',
          qrCode: undefined,
          pairingCode: undefined,
          failureReason: undefined
        });
        this.broadcast('instance.updated', { instanceId, status: 'connecting' });
        db.addLog('info', 'baileys', `Iniciando nova conexão Baileys para "${instance.name}" (${instanceId})`);
      } else if (!hasPersistedCreds) {
        // Reconexão automática de instância em erro (sem credenciais salvas)
        db.updateInstance(instanceId, { status: 'reconnecting' });
        this.broadcast('instance.updated', { instanceId, status: 'reconnecting' });
        db.addLog('info', 'baileys', `Tentativa de reconexão automática para "${instance.name}" (${instanceId})`);
      }
      // Se isRestoring && hasPersistedCreds: mantém status 'restoring' já definido

      if (!fs.existsSync(sessionPath)) {
        fs.mkdirSync(sessionPath, { recursive: true });
      }

      // Descarta sessão antiga do Map se existir (ex: restartRequired após leitura do QR).
      // Isso impede que o socket antigo seja reutilizado com credenciais ou QR expirado.
      if (existingSession) {
        console.log(`[Baileys:${instanceId}] Descartando sessão antiga antes de nova tentativa`);
        this.baileysSessions.delete(instanceId);
        try {
          if (existingSession.reconnectTimeout) clearTimeout(existingSession.reconnectTimeout);
          if (existingSession.qrTimeout) clearTimeout(existingSession.qrTimeout);
          if (existingSession.pingInterval) clearInterval(existingSession.pingInterval);
          if (existingSession.pendingCredsSave) await existingSession.pendingCredsSave;
          assertAttemptActive();
          // A technical socket replacement must never log the WhatsApp device out.
          existingSession.socket.end(new Error('Replacing obsolete Baileys socket'));
        } catch {}
        this.baileysSessions.delete(instanceId);
      }

      // Do not pass the Baileys package version as the WhatsApp Web protocol version.
      // Omitting this option makes v7 use its bundled, compatible WA Web default.
      console.log(`[Baileys:${instanceId}] Usando versão WhatsApp Web padrão embutida na Baileys 7`);

      // Load auth state from file system (preserva credenciais de sessões já pareadas)
      const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
      // Disconnect/restart may have happened while the file-backed auth state was loading.
      // Never create a socket after its connection attempt has been cancelled.
      assertAttemptActive();

      // Create socket
      const logFn = (level: string, args: any[]) => {
        const msg = args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ');
        const methods: Record<string, (...data: any[]) => void> = {
          trace: console.log,
          debug: console.debug,
          info: console.info,
          warn: console.warn,
          error: console.error
        };
        (methods[level] || console.log)(`[Baileys:${instanceId}] ${msg}`);
      };

      const createLogger = (): ILogger => ({
        level: 'warn',
        trace: (...args: any[]) => logFn('trace', args),
        debug: (...args: any[]) => logFn('debug', args),
        info: (...args: any[]) => logFn('info', args),
        warn: (...args: any[]) => logFn('warn', args),
        error: (...args: any[]) => logFn('error', args),
        child: createLogger
      });

      const baileysLogger = createLogger() as ILogger;

      const socket = makeWASocket({
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, {
            level: 'silent',
            trace: () => {},
            debug: () => {},
            info: () => {},
            warn: () => {},
            error: () => {},
            child: () => ({} as ILogger)
          } as ILogger)
        },
        printQRInTerminal: false,
        browser: Browsers.ubuntu('Chrome'),
        generateHighQualityLinkPreview: true,
        syncFullHistory: false,
        markOnlineOnConnect: true,
        keepAliveIntervalMs: 30000,
        defaultQueryTimeoutMs: 60000,
        logger: baileysLogger
      });

      const session: BaileysSession = {
        socket,
        instanceId,
        isConnected: false,
        retryCount,
        lastActivity: new Date(),
        lastPongReceived: new Date(),
        connectionHealthy: false,
        consecutiveFailures: 0,
        connectionAttemptId,
        isReconnecting: false,
        messageIdMap: new Map()
      };

      this.baileysSessions.set(instanceId, session);

      // Handle connection updates — única fonte autêntica de QR Code
      socket.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr, isNewLogin } = update;

        // Verifica se esta sessão ainda é a tentativa ativa. Se outra tentativa
        // assumiu o controle, ignora eventos desta sessão obsoleta.
        // The Map is the source of truth. Ignore every event emitted by a socket
        // that has been replaced, timed out, disconnected, or superseded.
        if (this.baileysSessions.get(instanceId) !== session || session.connectionAttemptId !== connectionAttemptId) {
          return;
        }

        if (qr && session.qrTimeout) {
          clearTimeout(session.qrTimeout);
          session.qrTimeout = undefined;
        }

        if (qr) {
          // Real QR Code do Baileys — não é reutilizado, não é estático, não é inventado
          console.log(`[Baileys:${instanceId}] Evento QR Code recebido do Baileys`);

          const qrCodeDataUrl = await QRCode.toDataURL(qr, {
            margin: 2,
            width: 320,
            color: { dark: '#000000', light: '#ffffff' }
          });
          if (this.baileysSessions.get(instanceId) !== session) return;

          session.qrCode = qrCodeDataUrl;
          session.pairingCode = undefined;

          db.updateInstance(instanceId, {
            status: 'qrcode',
            qrCode: qrCodeDataUrl,
            pairingCode: undefined,
            failureReason: undefined
          });

          this.broadcast('instance.qrcode', {
            instanceId,
            status: 'qrcode',
            qrCode: qrCodeDataUrl
          });

          db.addLog('info', 'baileys', `QR Code REAL gerado para "${instance.name}" (${instanceId})`);
          console.log(`[Baileys:${instanceId}] QR Code gerado e publicado via SSE`);

          // Resolve a promise de conexão com o QR Code autêntico
          if (qrResolve) {
            qrResolve!({ qrCode: qrCodeDataUrl });
            qrResolve = undefined;
            qrReject = undefined;
          }
        }

        if (connection === 'open') {
          if (session.qrTimeout) clearTimeout(session.qrTimeout);
          session.qrTimeout = undefined;
          session.isConnected = true;
          session.retryCount = 0;
          session.connectionHealthy = true;
          session.consecutiveFailures = 0;
          session.lastPongReceived = new Date();
          session.isReconnecting = false;
          this.reconnectAttempts.delete(instanceId);

          const connectedJid = socket.user?.id?.split(':')[0];
          const phone = connectedJid?.endsWith('@s.whatsapp.net')
            ? connectedJid.split('@')[0]
            : undefined;
          const connectedIdentity = phone ? `+${phone}` : (connectedJid || 'identidade não informada');

          db.updateInstance(instanceId, {
            status: 'connected',
            phone,
            qrCode: undefined,
            pairingCode: undefined,
            lastConnectedAt: new Date().toISOString(),
            failureReason: undefined,
            profileName: socket.user?.name || (phone ? `WhatsApp - ${phone}` : 'WhatsApp conectado'),
            uptimeSeconds: Math.floor((Date.now() - session.lastActivity.getTime()) / 1000)
          });

          session.qrCode = undefined;
          session.phone = phone;

          this.startPingInterval(instanceId);

          this.broadcast('instance.updated', { instanceId, status: 'connected', phone, jid: connectedJid });
          await this.dispatchWebhooks('instance.connected', { instanceId, phone, jid: connectedJid });

          const logMsg = isRestoring && hasPersistedCreds
            ? `Instância "${instance.name}" (${instanceId}) RESTAURADA e CONECTADA: ${connectedIdentity}`
            : `Instância "${instance.name}" (${instanceId}) CONECTADA: ${connectedIdentity}`;
          db.addLog('info', 'baileys', logMsg);
          console.log(`[Baileys:${instanceId}] Conexão estabelecida: ${connectedIdentity}`);

          // Resolve promise se ainda não resolvida (conexão sem QR, já autenticada via credenciais)
          if (qrResolve) {
            qrResolve!({ qrCode: undefined, pairingCode: undefined });
            qrResolve = undefined;
            qrReject = undefined;
          }
        }

        if (connection === 'close') {
          attemptRetired = true;
          if (session.qrTimeout) clearTimeout(session.qrTimeout);
          session.qrTimeout = undefined;
          if (qrResolve) {
            const closeError = new Error('Socket Baileys fechou antes de concluir a conexão');
            qrReject?.(closeError);
            qrResolve = undefined;
            qrReject = undefined;
          }
          session.isConnected = false;
          session.connectionHealthy = false;

          if (session.pingInterval) clearInterval(session.pingInterval);

          const boomError = lastDisconnect?.error as import('@hapi/boom').Boom<any> | Error | undefined;
          const statusCode = boomError && 'output' in boomError ? boomError.output?.statusCode : undefined;
          const disconnectMessage = boomError instanceof Error ? boomError.message : String(boomError ?? 'unknown');
          console.error(`[Baileys:${instanceId}] Socket closed. statusCode=${statusCode ?? 'unknown'} reason=${disconnectMessage}`, boomError);

          // Tratamento específico de restartRequired: o WhatsApp encerra o socket antigo
          // após a leitura do QR e exige que a aplicação crie um novo socket com as
          // credenciais já validadas (que agora incluem o dispositivo pareado).
          if (statusCode === DisconnectReason.restartRequired) {
            console.log(`[Baileys:${instanceId}] restartRequired detectado — criando novo socket com credenciais validadas`);
            db.addLog('info', 'baileys', `restartRequired para "${instance.name}" — reiniciando socket com sessão pareada`);

            // Limpa a sessão antiga do Map para forçar criação de novo socket
            this.baileysSessions.delete(instanceId);
            this.connectionCancels.get(instanceId)?.(new Error('Baileys restartRequired'));
            if (session.pendingCredsSave) await session.pendingCredsSave;

            // Remove a promise em andamento para permitir nova tentativa
            this.connectingPromises.delete(instanceId);

            // Aguarda um curto período e inicia nova conexão (sem QR, credenciais já são válidas)
            setTimeout(() => {
              this.connectBaileys(instanceId, 0, false).catch(err => {
                console.error(`[Baileys:${instanceId}] Falha no restart após restartRequired:`, err);
                db.updateInstance(instanceId, { status: 'error', failureReason: err.message });
                this.broadcast('instance.updated', { instanceId, status: 'error' });
              });
            }, 1000);

            return;
          }

          const shouldReconnect = statusCode !== DisconnectReason.loggedOut && statusCode !== DisconnectReason.badSession && statusCode !== DisconnectReason.restartRequired;

          if (statusCode === DisconnectReason.loggedOut || statusCode === DisconnectReason.badSession) {
            // WhatsApp invalidated this auth state. Retire the dead socket before
            // removing credentials so it cannot be reused by a later connect().
            this.baileysSessions.delete(instanceId);
            // Sessão inválida, limpa credenciais e exige novo QR
            db.updateInstance(instanceId, {
              status: 'disconnected',
              qrCode: undefined,
              pairingCode: undefined,
              phone: undefined,
              failureReason: 'Sessão inválida ou logout remoto'
            });
            // Remove credenciais persistidas
            if (fs.existsSync(credsPath)) fs.unlinkSync(credsPath);

            this.broadcast('instance.updated', { instanceId, status: 'disconnected' });
            await this.dispatchWebhooks('instance.disconnected', { instanceId, reason: 'logged_out' });

            db.addLog('warn', 'baileys', `Sessão inválida para "${instance.name}", credenciais removidas. Novo QR necessário.`);
          } else if (shouldReconnect && !this.isShuttingDown) {
            this.handleReconnection(instanceId);
          } else {
            db.updateInstance(instanceId, { status: 'disconnected' });
            this.broadcast('instance.updated', { instanceId, status: 'disconnected' });
            db.addLog('error', 'baileys', `Falha ao reconectar "${instance.name}" após ${session.retryCount} tentativas.`);
          }
        }
      });

      socket.ev.on('creds.update', saveCreds);

      // Handle incoming messages
      socket.ev.on('messages.upsert', async (m: { type: string; messages: proto.IWebMessageInfo[] }) => {
        if (m.type === 'notify') {
          for (const msg of m.messages) {
            await this.handleIncomingMessage(instanceId, msg, socket);
          }
        }
      });

      // Handle message receipts (delivery/read) - messages.update
      socket.ev.on('messages.update', async (updates: Array<{ key: proto.IMessageKey; update: Partial<proto.IWebMessageInfo> }>) => {
        const currentSession = this.baileysSessions.get(instanceId);
        if (!currentSession) return;

        for (const { key, update } of updates) {
          if (update.status && key.id) {
            const statusStr = typeof update.status === 'string' ? update.status : String(update.status);

            // Find local message ID using the mapping (primary) or database fallback
            let localMessageId = await this.findLocalMessageId(instanceId, currentSession, key.id);

            // Ensure localMessageId is a valid string
            if (!localMessageId) {
              console.warn(`[Baileys:${instanceId}] No local message found for Baileys ID: ${key.id}`);
              continue;
            }

            const mappedStatus = statusStr === 'ERROR' ? 'failed' : statusStr.toLowerCase();

            this.broadcast('message.status', {
              instanceId,
              messageId: localMessageId,
              status: mappedStatus
            });

            // Also update local message status in database
            if (localMessageId) {
              db.updateMessage(localMessageId, { status: mappedStatus as any });
            }
          }
        }
      });

      // CRITICAL FIX: Handle message-receipt.update for proper receipt tracking
      socket.ev.on('message-receipt.update', async (receipts: any[]) => {
        const currentSession = this.baileysSessions.get(instanceId);
        if (!currentSession) return;

        for (const receiptItem of receipts) {
          const key = receiptItem.key;
          const receipt = receiptItem.receipt;
          const receiptType = receipt?.type; // 'delivery' or 'read'
          const receiptTimestamp = receipt?.timestamp;

          if (!key || !receiptType || !key.id) continue;

          console.log(`[Baileys:${instanceId}] Receipt received: ${receiptType} for message ${key.id} from ${key.remoteJid}`);

          // Map Baileys receipt types to our statuses
          let status: MessageStatus;
          if (receiptType === 'delivery' || receiptType === 'delivered') {
            status = 'delivered';
          } else if (receiptType === 'read') {
            status = 'read';
          } else {
            continue; // Unknown receipt type
          }

          // Find local message ID using the mapping (primary) or database fallback
          let localMessageId = await this.findLocalMessageId(instanceId, currentSession, key.id);

          if (!localMessageId) {
            console.warn(`[Baileys:${instanceId}] No local message found for receipt Baileys ID: ${key.id}`);
            continue;
          }

          this.broadcast('message.status', {
            instanceId,
            messageId: localMessageId,
            status
          });

          // Update local message status in database
          if (localMessageId) {
            db.updateMessage(localMessageId, { status });
          }
        }
      });

      // Handle presence updates
      socket.ev.on('presence.update', ({ id, presences }: { id: string; presences: Record<string, { lastKnownPresence: string }> }) => {
        // Could be used for typing indicators
      });

      // Handle chats list (for sync)
      socket.ev.on('chats.upsert', () => {
        // Chat list updated
      });

      // Handle contacts
      socket.ev.on('contacts.upsert', () => {
        // Contacts updated
      });

      // Timeout para o QR Code (30 segundos).
      // Se o Baileys não emitir QR nesse período, a promise é resolvida sem QR.
      // IMPORTANTE: Se já temos credenciais válidas (hasPersistedCreds=true), o Baileys
      // pode conectar diretamente SEM emitir QR. Nesse caso, não devemos falhar o timeout.
      const qrTimeout = setTimeout(() => {
        if (qrResolve) {
          // Se temos credenciais persistidas e estamos restaurando, não falhar por timeout de QR
          // O Baileys pode estar conectando silenciosamente com as credenciais existentes
          if (hasPersistedCreds && isRestoring) {
            console.log(`[Baileys:${instanceId}] QR timeout mas temos credenciais persistidas - aguardando conexão silenciosa...`);
            // Não resolver a promise - deixar o connection.update 'open' resolver
            return;
          }

          console.warn(`[Baileys:${instanceId}] Timeout aguardando QR Code (30s)`);
          qrResolve!({ qrCode: undefined, pairingCode: undefined });
          qrResolve = undefined;
          db.updateInstance(instanceId, { status: 'error', failureReason: 'Timeout aguardando QR Code do WhatsApp' });
          this.broadcast('instance.updated', { instanceId, status: 'error' });
        }
      }, 30000);
      qrTimeout.unref?.();
      session.qrTimeout = qrTimeout;

      // Aguarda o resultado: QR Code, conexão aberta, ou timeout
      const result = await qrPromise;

      return result;
    } catch (err: any) {
      console.error(`[Baileys] Erro ao conectar ${instanceId}:`, err);
      db.updateInstance(instanceId, { status: 'error', failureReason: err.message });
      this.broadcast('instance.updated', { instanceId, status: 'error' });
      db.addLog('error', 'baileys', `Erro na conexão "${instanceId}": ${err.message}`);
      if (qrReject) {
        qrReject!(err);
        qrReject = undefined;
      }
      throw err;
    } finally {
      // Remove a promise em andamento para permitir novas tentativas posteriormente
      this.connectingPromises.delete(instanceId);
    }
  }

  private async handleIncomingMessage(instanceId: string, msg: proto.IWebMessageInfo, socket: ReturnType<typeof makeWASocket>) {
    try {
      if (!msg.message || !msg.key || msg.key.fromMe) return; // Ignore own messages
      if (!msg.key.remoteJid || msg.key.remoteJid === 'status@broadcast') return; // Ignore status updates

      const instance = db.getInstance(instanceId);
      if (!instance) return;

      const fromJid = msg.key.remoteJid!;

      // CRITICAL FIX: Handle @lid identifiers properly
      // @lid is a Linked Identity used by WhatsApp for privacy - don't convert directly to phone
      let fromPhone: string;
      let isLid = false;

      if (fromJid.includes('@lid')) {
        // This is a LID (Linked Identity) - preserve it for proper routing
        isLid = true;
        fromPhone = fromJid.split('@')[0]; // Keep the LID as identifier
        console.log(`[Baileys:${instanceId}] Received message from LID: ${fromPhone}`);
      } else {
        // Normal phone number JID
        fromPhone = jidNormalizedUser(fromJid).split('@')[0];
      }
      const cleanPhone = fromPhone.replace(/\D/g, '');

      // Get or create contact
      let contact = db.getContacts().find(c => c.phone === cleanPhone);
      const isNewContact = !contact;

      if (!contact) {
        // Try to get push name from message
        const pushName = msg.pushName || `Contato ${cleanPhone.slice(-4)}`;
        contact = db.createContact({
          name: pushName,
          phone: cleanPhone,
          source: 'WhatsApp Inbound'
        });
        await this.dispatchWebhooks('contact.created', { contact });
      }

      // Get or create conversation
      const conversation = db.createOrGetConversation(instanceId, contact);

      // Extract message content
      const messageContent = this.extractMessageContent(msg);
      const messageType = this.getMessageType(msg);
      const mediaInfo = await this.extractMediaInfo(msg, socket);

      // Save message to database
      const message = db.addMessage({
        conversationId: conversation.id,
        instanceId,
        fromMe: false,
        senderPhone: cleanPhone,
        senderName: contact.name,
        type: messageType,
        content: messageContent,
        mediaUrl: mediaInfo?.url,
        fileName: mediaInfo?.fileName,
        fileSize: mediaInfo?.fileSize,
        status: 'read'
      });

      db.addLog('info', 'baileys', `Msg recebida de ${contact.name} (+${cleanPhone}): ${messageContent.slice(0, 50)}`);
      this.broadcast('message.created', { message, conversationId: conversation.id, contact });

      await this.dispatchWebhooks('message.received', {
        instanceId,
        from: cleanPhone,
        senderName: contact.name,
        messageId: message.id,
        content: messageContent,
        type: messageType
      });

      // Run automations
      await this.processAutomations({
        instanceId,
        contact,
        conversation,
        message,
        isNewContact
      });

      // Run chatbot
      await this.processChatbot({
        instanceId,
        contact,
        conversation,
        userMessage: messageContent
      });
    } catch (err) {
      console.error('[Baileys] Erro ao processar mensagem:', err);
    }
  }

  private extractMessageContent(msg: proto.IWebMessageInfo): string {
    const m = msg.message!;

    if (m.conversation) return m.conversation;
    if (m.extendedTextMessage?.text) return m.extendedTextMessage.text;
    if (m.imageMessage?.caption) return `[Imagem] ${m.imageMessage.caption}`;
    if (m.videoMessage?.caption) return `[Vídeo] ${m.videoMessage.caption}`;
    if (m.documentMessage?.title) return `[Documento] ${m.documentMessage.title}`;
    if (m.audioMessage) return '[Áudio]';
    if (m.stickerMessage) return '[Sticker]';
    if (m.locationMessage) return `[Localização] ${m.locationMessage.degreesLatitude}, ${m.locationMessage.degreesLongitude}`;
    if (m.contactMessage) return `[Contato] ${m.contactMessage.displayName}`;
    if (m.reactionMessage) return `[Reação] ${m.reactionMessage.text}`;
    if (m.buttonsResponseMessage) return `[Resposta Botão] ${m.buttonsResponseMessage.selectedButtonId}`;
    if (m.listResponseMessage) return `[Resposta Lista] ${m.listResponseMessage.singleSelectReply?.selectedRowId}`;
    if (m.templateButtonReplyMessage) return `[Template Botão] ${m.templateButtonReplyMessage.selectedId}`;
    if (m.interactiveMessage) {
      const im = m.interactiveMessage;
      if (im.body?.text) return im.body.text;
      if (im.header && 'text' in im.header) {
        const headerText = (im.header as { text?: string }).text;
        if (headerText) return headerText;
      }
    }

    return `[${Object.keys(m)[0] || 'Mensagem'}]`;
  }

  private getMessageType(msg: proto.IWebMessageInfo): MessageType {
    const m = msg.message!;
    if (m.conversation || m.extendedTextMessage) return 'text';
    if (m.imageMessage) return 'image';
    if (m.videoMessage) return 'video';
    if (m.audioMessage) return 'audio';
    if (m.documentMessage) return 'document';
    if (m.locationMessage) return 'location';
    if (m.stickerMessage) return 'image'; // treat as image
    if (m.contactMessage) return 'text';
    if (m.reactionMessage) return 'text';
    if (m.buttonsResponseMessage || m.listResponseMessage || m.templateButtonReplyMessage || m.interactiveMessage) return 'interactive';
    return 'text';
  }

  private async extractMediaInfo(msg: proto.IWebMessageInfo, socket: ReturnType<typeof makeWASocket>): Promise<{ url?: string; fileName?: string; fileSize?: string } | null> {
    const m = msg.message!;
    const mediaType = m.imageMessage ? 'image' : m.videoMessage ? 'video' : m.audioMessage ? 'audio' : m.documentMessage ? 'document' : m.stickerMessage ? 'image' : null;

    if (!mediaType) return null;

    try {
      // Convert IWebMessageInfo to WAMessage for downloadMediaMessage
      const waMsg: import('@whiskeysockets/baileys').WAMessage = {
        key: msg.key as import('@whiskeysockets/baileys').WAMessageKey,
        message: msg.message,
        messageTimestamp: msg.messageTimestamp ? Number(msg.messageTimestamp) : Math.floor(Date.now() / 1000),
        status: msg.status,
        ...msg
      } as import('@whiskeysockets/baileys').WAMessage;

      const buffer = await downloadMediaMessage(waMsg, 'buffer', {}, { reuploadRequest: async () => waMsg, logger: { level: 'silent', child: () => ({}) } as any });
      const base64 = buffer.toString('base64');
      const mimeType = mediaType === 'image' ? 'image/jpeg' : mediaType === 'video' ? 'video/mp4' : mediaType === 'audio' ? 'audio/ogg' : 'application/octet-stream';

      return {
        url: `data:${mimeType};base64,${base64}`,
        fileName: m.documentMessage?.fileName || m.imageMessage ? 'image.jpg' : m.videoMessage ? 'video.mp4' : m.audioMessage ? 'audio.ogg' : 'file',
        fileSize: buffer.length.toString()
      };
    } catch (err) {
      console.warn('[Baileys] Falha ao baixar mídia:', err);
      return null;
    }
  }

  async confirmPairing(instanceId: string): Promise<WhatsAppInstance> {
    // Para Baileys, o pareamento é feito via leitura do QR Code.
    // A confirmação efetiva acontece em connection.update (connection === 'open').
    const instance = db.getInstance(instanceId);
    if (!instance) throw new Error('Instância não encontrada');

    const session = this.baileysSessions.get(instanceId);
    if (!session) throw new Error('Sessão não iniciada. Chame connect() primeiro.');

    // If already connected via QR, return current status
    if (session.isConnected && instance.status === 'connected') {
      return instance;
    }

    throw new Error('Aguardando leitura do QR Code. Escaneie no WhatsApp > Aparelhos conectados > Conectar aparelho.');
  }

  /**
   * Desconecta uma instância.
   * @param instanceId ID da instância
   * @param deleteCreds Se true, apaga credenciais (despareamento explícito do usuário).
   *                    Se false (padrão), mantém credenciais para permitir reconexão automática.
   */
  async disconnect(instanceId: string, deleteCreds = false): Promise<void> {
    const instance = db.getInstance(instanceId);
    if (!instance) return;

    // Close Baileys socket
    const session = this.baileysSessions.get(instanceId);
    if (session) {
      // Clear ping interval and reconnect timeout
      if (session.pingInterval) clearInterval(session.pingInterval);
      if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);

      try {
        if (deleteCreds) {
          // APENAS no despareamento explícito: faz logout (invalida credenciais no servidor WhatsApp)
          await session.socket.logout();
        } else {
          // Reinicialização/reconexão: fecha socket SEM logout (preserva credenciais locais)
          await session.socket.end(undefined).catch(() => {});
        }
      } catch (err) {
        console.warn('[Baileys] Erro ao fechar socket:', err);
      }
      this.baileysSessions.delete(instanceId);
    }

    // Se for despareamento explícito, limpa TODO o diretório de sessão (creds + chaves)
    if (deleteCreds) {
      const sessionPath = path.join(this.sessionsDir, instanceId);
      if (fs.existsSync(sessionPath)) {
        fs.rmSync(sessionPath, { recursive: true, force: true });
        console.log(`[Baileys:${instanceId}] Diretório de sessão removido completamente (despareamento explícito)`);
      }
    }

    db.updateInstance(instanceId, {
      status: 'disconnected',
      qrCode: undefined,
      pairingCode: undefined,
      uptimeSeconds: 0
    });

    const logMsg = deleteCreds
      ? `Instância "${instanceId}" despareada (credenciais removidas)`
      : `Instância "${instanceId}" desconectada (credenciais preservadas)`;
    db.addLog('info', 'baileys', logMsg);
    this.broadcast('instance.updated', { instanceId, status: 'disconnected' });
    await this.dispatchWebhooks('instance.disconnected', { instanceId, reason: deleteCreds ? 'unpaired' : 'disconnected' });
  }

  /**
   * Despareamento explícito - remove credenciais e exige novo QR Code.
   * Use quando o usuário clicar em "Desconectar" na UI querendo desparear.
   */
  async unpair(instanceId: string): Promise<void> {
    await this.disconnect(instanceId, true);
  }

  async restart(instanceId: string): Promise<void> {
    db.addLog('info', 'baileys', `Reiniciando socket da instância "${instanceId}" (preservando credenciais)...`);
    // NÃO chama disconnect() que apaga credenciais!
    // Apenas fecha o socket atual e reconecta usando as mesmas credenciais.
    const session = this.baileysSessions.get(instanceId);
    if (session) {
      if (session.pingInterval) clearInterval(session.pingInterval);
      if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
      try {
        await session.socket.end(undefined).catch(() => {});
      } catch {}
      this.baileysSessions.delete(instanceId);
    }
    await new Promise(r => setTimeout(r, 1000));
    await this.connect(instanceId);
  }

  // ========== SEND METHODS ==========

  async sendMessage(
    instanceId: string,
    toPhone: string,
    content: string,
    type: MessageType = 'text',
    mediaUrl?: string,
    fileName?: string
  ): Promise<ChatMessage> {
    const cleanPhone = toPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);

    if (!contact) {
      contact = db.createContact({
        name: `Lead ${cleanPhone.slice(-4)}`,
        phone: cleanPhone,
        source: 'WhatsApp Outbound'
      });
    }

    const instance = db.getInstance(instanceId);
    const rawConversation = db.createOrGetConversation(instanceId, contact);
    const conversation = db.getConversation(rawConversation.id) || rawConversation;

    // Create message with pending status first
    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type,
      content,
      mediaUrl,
      fileName,
      status: 'pending'
    });

    // Envio via Baileys (único provedor) - returns the actual message ID from Baileys
    let baileysMessageId: string | undefined;
    if (instance?.provider === 'baileys') {
      try {
        baileysMessageId = await this.sendBaileysMessage(instanceId, cleanPhone, content, type, mediaUrl, fileName);
      } catch (err: any) {
        // Update message status to failed
        db.updateMessage(message.id, { status: 'failed' });
        this.broadcast('message.status', { instanceId, messageId: message.id, status: 'failed' });
        throw err;
      }
    }

    // If we got a real Baileys message ID, update the message with provider info and set status to 'sent'
    if (baileysMessageId) {
      const jid = `${cleanPhone}@s.whatsapp.net`;

      // Update in-memory mapping for immediate receipt tracking
      const session = this.baileysSessions.get(instanceId);
      if (session) {
        session.messageIdMap.set(message.id, baileysMessageId);
        console.log(`[Baileys:${instanceId}] Mapped local message ${message.id} to Baileys ID ${baileysMessageId}`);
      }

      // CRITICAL: Persist providerMessageId and providerJid to database
      // This ensures receipt matching works even after server restart
      db.updateMessage(message.id, {
        providerMessageId: baileysMessageId,
        providerJid: jid,
        status: 'sent' // Explicit 'sent' status when Baileys accepts the message
      });

      // Broadcast status update to UI
      this.broadcast('message.status', { instanceId, messageId: message.id, status: 'sent' });

      db.addLog('info', 'baileys', `Msg enviada para ${cleanPhone} via ${instanceId} [${type.toUpperCase()}] (Baileys ID: ${baileysMessageId})`);
    } else {
      db.addLog('warn', 'baileys', `Msg enviada para ${cleanPhone} via ${instanceId} [${type.toUpperCase()}] - SEM ID DO BAILEYS`);
    }

    this.broadcast('message.created', { message: { ...message, providerMessageId: baileysMessageId, providerJid: `${cleanPhone}@s.whatsapp.net`, status: baileysMessageId ? 'sent' : 'pending' }, conversationId: conversation.id });

    // Dispatch webhook with updated message info
    await this.dispatchWebhooks('message.sent', {
      instanceId,
      to: cleanPhone,
      messageId: message.id,
      providerMessageId: baileysMessageId,
      providerJid: `${cleanPhone}@s.whatsapp.net`,
      content,
      type,
      status: baileysMessageId ? 'sent' : 'pending'
    });

    return db.getMessages(conversation.id).find(m => m.id === message.id) || message;
  }

  private async sendBaileysMessage(
    instanceId: string,
    toPhone: string,
    content: string,
    type: MessageType,
    mediaUrl?: string,
    fileName?: string
  ): Promise<string | undefined> {
    const session = this.baileysSessions.get(instanceId);
    if (!session || !session.isConnected || !session.socket) {
      throw new Error('Instância Baileys não conectada');
    }

    const jid = `${toPhone}@s.whatsapp.net`;

    try {
      let result: any;

      switch (type) {
        case 'text':
          result = await session.socket.sendMessage(jid, { text: content }, { quoted: undefined });
          break;

        case 'image':
          if (mediaUrl) {
            const buffer = mediaUrl.startsWith('data:')
              ? Buffer.from(mediaUrl.split(',')[1], 'base64')
              : Buffer.from(await (await fetch(mediaUrl)).arrayBuffer());
            result = await session.socket.sendMessage(jid, {
              image: buffer,
              caption: content || '',
              fileName: fileName || 'image.jpg'
            });
          }
          break;

        case 'video':
          if (mediaUrl) {
            const buffer = mediaUrl.startsWith('data:')
              ? Buffer.from(mediaUrl.split(',')[1], 'base64')
              : Buffer.from(await (await fetch(mediaUrl)).arrayBuffer());
            result = await session.socket.sendMessage(jid, {
              video: buffer,
              caption: content || '',
              fileName: fileName || 'video.mp4'
            });
          }
          break;

        case 'audio':
          if (mediaUrl) {
            const buffer = mediaUrl.startsWith('data:')
              ? Buffer.from(mediaUrl.split(',')[1], 'base64')
              : Buffer.from(await (await fetch(mediaUrl)).arrayBuffer());
            result = await session.socket.sendMessage(jid, {
              audio: buffer,
              mimetype: 'audio/ogg; codecs=opus',
              fileName: fileName || 'audio.ogg'
            });
          }
          break;

        case 'document':
          if (mediaUrl) {
            const buffer = mediaUrl.startsWith('data:')
              ? Buffer.from(mediaUrl.split(',')[1], 'base64')
              : Buffer.from(await (await fetch(mediaUrl)).arrayBuffer());
            result = await session.socket.sendMessage(jid, {
              document: buffer,
              mimetype: 'application/pdf',
              fileName: fileName || 'document.pdf'
            });
          }
          break;

        case 'location':
          // content should be "lat,lng"
          const [lat, lng] = content.split(',').map(Number);
          if (!isNaN(lat) && !isNaN(lng)) {
            result = await session.socket.sendMessage(jid, {
              location: { degreesLatitude: lat, degreesLongitude: lng }
            });
          }
          break;

        default:
          throw new Error(`Tipo de mensagem não suportado: ${type}`);
      }

      if (!result?.key?.id) {
        throw new Error('Baileys não retornou ID da mensagem');
      }

      return result.key.id;
    } catch (err: any) {
      console.error(`[Baileys:${instanceId}] Erro ao enviar mensagem:`, err);
      throw new Error(`Falha ao enviar via Baileys: ${err.message}`);
    }
  }

  async sendProduct(instanceId: string, toPhone: string, productId: string): Promise<ChatMessage> {
    const cleanPhone = toPhone.replace(/\D/g, '');
    const product = db.getProducts().find(p => p.id === productId);
    if (!product) throw new Error('Produto não encontrado');

    const contact = db.getContacts().find(c => c.phone === cleanPhone) ||
      db.createContact({ name: `Lead ${cleanPhone.slice(-4)}`, phone: cleanPhone, source: 'WhatsApp Outbound' });

    const instance = db.getInstance(instanceId);
    const rawConversation = db.createOrGetConversation(instanceId, contact);
    const conversation = db.getConversation(rawConversation.id) || rawConversation;

    let baileysMessageId: string | undefined;
    let baileysJid: string | undefined;
    if (instance?.provider === 'baileys') {
      const session = this.baileysSessions.get(instanceId);
      if (!session || !session.isConnected || !session.socket) {
        throw new Error('Instância Baileys não conectada');
      }

      const jid = `${cleanPhone}@s.whatsapp.net`;
      baileysJid = jid;
      // Use catalog/product message format for Baileys
      const productMessage: AnyMessageContent = {
        product: {
          productId: product.id,
          productImage: { url: product.imageUrl || 'https://via.placeholder.com/150' }
        }
      };
      const result = await session.socket.sendMessage(jid, productMessage);
      if (result?.key?.id) baileysMessageId = result.key.id;
    }

    // Create message with pending status first
    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'product',
      content: product.title,
      mediaUrl: product.imageUrl,
      fileName: product.title,
      status: 'pending'
    });

    // If Baileys send succeeded, update with provider info and set status to 'sent'
    if (baileysMessageId && baileysJid) {
      const updated = db.updateMessage(message.id, {
        providerMessageId: baileysMessageId,
        providerJid: baileysJid,
        status: 'sent'
      });
      if (updated) {
        // Also update in-memory mapping for immediate receipt matching
        const session = this.baileysSessions.get(instanceId);
        if (session) {
          session.messageIdMap.set(message.id, baileysMessageId);
        }
        // Broadcast updated message
        this.broadcast('message.updated', { message: updated, conversationId: conversation.id });
        return updated;
      }
    }

    // If Baileys failed or not available, still broadcast the created message
    this.broadcast('message.created', { message, conversationId: conversation.id });
    return message;
  }

  async sendInteractive(instanceId: string, toPhone: string, interactiveData: ChatMessage['interactiveData']): Promise<ChatMessage> {
    const cleanPhone = toPhone.replace(/\D/g, '');
    const contact = db.getContacts().find(c => c.phone === cleanPhone) ||
      db.createContact({ name: `Lead ${cleanPhone.slice(-4)}`, phone: cleanPhone, source: 'WhatsApp Outbound' });

    const instance = db.getInstance(instanceId);
    const rawConversation = db.createOrGetConversation(instanceId, contact);
    const conversation = db.getConversation(rawConversation.id) || rawConversation;

    let baileysMessageId: string | undefined;
    let baileysJid: string | undefined;
    if (instance?.provider === 'baileys') {
      const session = this.baileysSessions.get(instanceId);
      if (!session || !session.isConnected || !session.socket) {
        throw new Error('Instância Baileys não conectada');
      }

      const jid = `${cleanPhone}@s.whatsapp.net`;
      baileysJid = jid;
      const buttons = interactiveData?.buttons?.map((b: InteractiveButton) => ({
        buttonId: b.id,
        buttonText: { displayText: b.title },
        type: 1 as const
      })) || [];

      const sections = interactiveData?.sections?.map((s: InteractiveListSection) => ({
        title: s.title,
        rows: s.rows.map(r => ({
          rowId: r.id,
          title: r.title,
          description: r.description
        }))
      })) || [];

      let result: any;
      const idata = interactiveData;
      // Type guard to handle different interactive message types
      if (idata && idata.type === 'list' && sections.length > 0) {
        // List message format for Baileys
        const listData = idata as { type: 'list'; header?: string; footer?: string; body?: string; buttonText?: string; sections: InteractiveListSection[] };
        result = await session.socket.sendMessage(jid, {
          text: listData.header || '',
          footer: listData.footer || '',
          title: listData.body || '',
          buttonText: listData.buttonText || 'Ver opções',
          sections
        } as any);
      } else if (buttons.length > 0) {
        // Buttons message format for Baileys
        const buttonData = idata as { type: 'buttons'; header?: string; footer?: string; body?: string; buttons: InteractiveButton[] };
        result = await session.socket.sendMessage(jid, {
          text: buttonData.body || '',
          footer: buttonData.footer || '',
          header: buttonData.header ? { type: 1, text: buttonData.header } : undefined,
          buttons
        } as any);
      }
      if (result?.key?.id) baileysMessageId = result.key.id;
    }

    // Extract content for storage - handle both list and buttons types
    const getContent = (data: ChatMessage['interactiveData']): string => {
      if (!data) return 'Mensagem interativa';
      // Use type predicate to narrow the union
      const d = data as { type: string; body?: string; header?: string };
      return d.body || d.header || 'Mensagem interativa';
    };

    // Create message with pending status first
    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'interactive',
      content: getContent(interactiveData),
      interactiveData,
      status: 'pending'
    });

    // If Baileys send succeeded, update with provider info and set status to 'sent'
    if (baileysMessageId && baileysJid) {
      const updated = db.updateMessage(message.id, {
        providerMessageId: baileysMessageId,
        providerJid: baileysJid,
        status: 'sent'
      });
      if (updated) {
        // Also update in-memory mapping for immediate receipt matching
        const session = this.baileysSessions.get(instanceId);
        if (session) {
          session.messageIdMap.set(message.id, baileysMessageId);
        }
        // Broadcast updated message
        this.broadcast('message.updated', { message: updated, conversationId: conversation.id });
        return updated;
      }
    }

    // If Baileys failed or not available, still broadcast the created message
    this.broadcast('message.created', { message, conversationId: conversation.id });
    return message;
  }

  // ========== AUTOMATIONS ==========

  private async processAutomations(ctx: {
    instanceId: string;
    contact: Contact;
    conversation: Conversation;
    message: ChatMessage;
    isNewContact: boolean;
  }) {
    const automations = db.getAutomations().filter(a => a.isActive);
    for (const rule of automations) {
      try {
        let shouldTrigger = false;

        if (rule.trigger === 'contact_created' && ctx.isNewContact) shouldTrigger = true;
        if (rule.trigger === 'keyword_matched' && rule.triggerConfig?.keyword) {
          const keyword = rule.triggerConfig.keyword.toLowerCase();
          if (ctx.message.content.toLowerCase().includes(keyword)) shouldTrigger = true;
        }
        if (rule.trigger === 'message_received') shouldTrigger = true;
        // 'stage_changed' is handled elsewhere when leads are moved

        if (shouldTrigger) {
          db.addLog('info', 'automation', `Executando automação "${rule.title}" (${rule.id})`);
          for (const action of rule.actions) {
            await this.executeAutomationAction(action, ctx);
          }
        }
      } catch (err) {
        console.error('[Baileys] Erro na automação:', err);
      }
    }
  }

  private async executeAutomationAction(action: any, ctx: any) {
    switch (action.type) {
      case 'send_message':
        if (action.config?.text) {
          await this.sendMessage(ctx.instanceId, ctx.contact.phone, action.config.text, 'text');
        }
        break;
      case 'create_lead':
        if (action.config?.title && action.config?.stageId) {
          db.createLead({
            title: action.config.title,
            stageId: action.config.stageId,
            contactName: ctx.contact.name,
            contactPhone: ctx.contact.phone,
            value: action.config?.value,
            notes: action.config?.notes,
            tags: action.config?.tags
          });
        }
        break;
      case 'move_lead':
        // TODO: implement when lead exists for contact
        break;
      case 'trigger_webhook':
        if (action.config?.url) {
          try {
            await fetch(action.config.url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...ctx, action: action.config })
            });
          } catch (err) {
            console.error('[Baileys] Webhook trigger failed:', err);
          }
        }
        break;
      case 'assign_agent':
        if (action.config?.agentId) {
          db.updateConversation(ctx.conversation.id, {
            assignedAgentId: action.config.agentId,
            assignedAgentName: action.config.agentName
          });
        }
        break;
    }
  }

  // ========== CHATBOT ==========

  private async processChatbot(ctx: {
    instanceId: string;
    contact: Contact;
    conversation: Conversation;
    userMessage: string;
  }) {
    const config = db.getChatbotConfig();
    if (!config.enabled || !config.menuOptions.length) return;

    const isMenuRequest = ctx.userMessage.trim().toLowerCase().match(/^(menu|oi|olá|ola|inicio|início|start|ajuda|help)$/);
    // Note: Conversation type doesn't have chatbotStep, so we track state differently

    if (isMenuRequest) {
      // Send menu
      let menuText = config.welcomeMessage || 'Olá! Como posso ajudar?\n\n';
      config.menuOptions.forEach((opt, i) => {
        menuText += `${i + 1}. ${opt.title}\n`;
      });
      menuText += '\nDigite o número da opção desejada.';

      await this.sendMessage(ctx.instanceId, ctx.contact.phone, menuText, 'text');
      return;
    }

    const isOptionSelection = /^\d+$/.test(ctx.userMessage.trim());
    if (isOptionSelection) {
      const optionIndex = parseInt(ctx.userMessage.trim(), 10) - 1;
      const option = config.menuOptions[optionIndex];
      if (option) {
        await this.sendMessage(ctx.instanceId, ctx.contact.phone, option.response, 'text');
        return;
      }
    }

    // Fallback to AI
    if (config.aiEnabled && config.aiPrompt) {
      try {
        const reply = await aiService.generateChatbotReply(ctx.userMessage, [], config.aiPrompt);
        await this.sendMessage(ctx.instanceId, ctx.contact.phone, reply, 'text');
      } catch (err) {
        console.error('[Baileys] AI chatbot error:', err);
      }
    }
  }

  // ========== WEBHOOKS ==========

  public async dispatchWebhooks(event: string, payload: any, webhookId?: string) {
    const webhooks = db.getWebhooks().filter(w => w.isActive && (w.events.includes('*') || w.events.includes(event)));
    if (!webhooks.length) return [];

    const results = await Promise.all(webhooks.map(async (wh) => {
      if (webhookId && wh.id !== webhookId) return { webhookId: wh.id, ok: false, skipped: true };

      const hmac = crypto.createHmac('sha256', wh.secret).update(JSON.stringify(payload)).digest('hex');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-WhatsBot-Event': event,
        'X-WhatsBot-Signature': `sha256=${hmac}`,
        'X-WhatsBot-Delivery': crypto.randomUUID()
      };

      let attempt = 0;
      const maxAttempts = 3;
      while (attempt < maxAttempts) {
        try {
          const res = await fetch(wh.url, {
            method: 'POST',
            headers,
            body: JSON.stringify({ event, payload, timestamp: new Date().toISOString() })
          });
          const ok = res.ok;
          const startTime = Date.now();
          const latencyMs = Date.now() - startTime;
          db.addWebhookLog({
            webhookId: wh.id,
            event,
            payload,
            statusCode: res.status,
            response: await res.text().catch(() => ''),
            url: wh.url,
            latencyMs
          });
          if (ok) return { webhookId: wh.id, ok: true };
          attempt++;
          await new Promise(r => setTimeout(r, 1000 * attempt));
        } catch (err) {
          attempt++;
          if (attempt >= maxAttempts) {
            db.addWebhookLog({
              webhookId: wh.id,
              event,
              payload,
              statusCode: 0,
              response: String(err),
              url: wh.url,
              latencyMs: 0
            });
            return { webhookId: wh.id, ok: false, error: String(err) };
          }
          await new Promise(r => setTimeout(r, 1000 * attempt));
        }
      }
      return { webhookId: wh.id, ok: false };
    }));

    return results;
  }

  // Broadcast helper for SSE
  public broadcast(event: string, data: any) {
    eventBus.emit('event', { event, data, timestamp: new Date().toISOString() });
  }

  // Public method to receive incoming messages (for webhook/simulation)
  public async receiveIncomingMessage(
    instanceId: string,
    from: string,
    name: string,
    content: string,
    type: MessageType = 'text',
    mediaUrl?: string
  ): Promise<ChatMessage> {
    const cleanPhone = from.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);
    const isNewContact = !contact;

    if (!contact) {
      contact = db.createContact({
        name,
        phone: cleanPhone,
        source: 'WhatsApp Inbound'
      });
    }

    const instance = db.getInstance(instanceId);
    if (!instance) throw new Error('Instância não encontrada');

    const rawConversation = db.createOrGetConversation(instanceId, contact);
    const conversation = db.getConversation(rawConversation.id) || rawConversation;

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: false,
      senderPhone: cleanPhone,
      senderName: contact.name,
      type,
      content,
      mediaUrl,
      status: 'read'
    });

    db.addLog('info', 'baileys', `Msg recebida de ${contact.name} (+${cleanPhone}): ${content.slice(0, 50)}`);
    this.broadcast('message.created', { message, conversationId: conversation.id, contact });

    await this.dispatchWebhooks('message.received', {
      instanceId,
      from: cleanPhone,
      senderName: contact.name,
      messageId: message.id,
      content,
      type
    });

    // Run automations
    await this.processAutomations({
      instanceId,
      contact,
      conversation,
      message,
      isNewContact
    });

    // Run chatbot
    await this.processChatbot({
      instanceId,
      contact,
      conversation,
      userMessage: content
    });

    return message;
  }
}

export const whatsappEngine = new WhatsAppEngine();