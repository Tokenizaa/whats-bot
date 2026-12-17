import fs from 'fs';
import path from 'path';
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
import {
  WhatsAppInstance,
  InstanceStatus,
  ChatMessage,
  MessageType,
  Contact,
  Conversation,
  InteractiveButton,
  InteractiveListSection
} from '../types';

export const eventBus = new EventEmitter();

export interface IWhatsAppProvider {
  connect(instanceId: string): Promise<{ qrCode?: string; pairingCode?: string }>;
  disconnect(instanceId: string): Promise<void>;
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
  reconnectTimeout?: NodeJS.Timeout;
  qrTimeout?: NodeJS.Timeout;
  pendingCredsSave?: Promise<void>;
  // Identificador da tentativa de conexão ativa. Usado para detectar
  // se a sessão ainda é a tentativa válida antes de resolver o QR.
  connectionAttemptId: string;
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
  private isShuttingDown = false;

  constructor() {
    // Use persistent disk on Render, fallback to project sessions folder
    const persistentDir = process.env.SQLITE_STORAGE_DIR
      ? path.join(process.env.SQLITE_STORAGE_DIR, 'sessions')
      : path.resolve(process.cwd(), 'sessions');

    this.sessionsDir = persistentDir;
    if (!fs.existsSync(this.sessionsDir)) {
      fs.mkdirSync(this.sessionsDir, { recursive: true });
    }

    // Baileys already maintains its own websocket keepalive. Do not run a
    // second, handcrafted IQ-ping loop that can misclassify a healthy socket.
    // Handle graceful shutdown
    this.setupGracefulShutdown();

    // Reconcile persisted instance state immediately; never expose stale "connected".
    void this.restoreSessions();
  }

  private setupGracefulShutdown() {
    const shutdown = async (signal: string) => {
      console.log(`[Baileys] Received ${signal}, initiating graceful shutdown...`);
      this.isShuttingDown = true;

      // Stop scheduled reconnections before closing sockets.
      for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
      this.reconnectTimers.clear();
      this.reconnectAttempts.clear();

      // Disconnect all sessions cleanly.
      for (const [instanceId, session] of this.baileysSessions.entries()) {
        this.baileysSessions.delete(instanceId);
        try {
          if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
          if (session.qrTimeout) clearTimeout(session.qrTimeout);
          if (session.socket) {
            // Process shutdown must preserve the paired device credentials.
            session.socket.end(new Error(`Process shutdown: ${signal}`));
          }
          if (session.pendingCredsSave) {
            await session.pendingCredsSave;
          }
        } catch (err) {
          console.warn(`[Baileys] Error during shutdown for ${instanceId}:`, err);
        }
      }

      console.log('[Baileys] Graceful shutdown complete');
      process.exit(0);
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  }

  private calculateRetryDelay(retryCount: number): number {
    // Exponential backoff with jitter: base * 2^retry + random(0, 1000)
    const delay = Math.min(
      this.BASE_RETRY_DELAY_MS * Math.pow(2, retryCount),
      this.MAX_RETRY_DELAY_MS
    );
    return delay + Math.floor(Math.random() * 1000);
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
        if (fs.existsSync(credsPath)) {
          db.updateInstance(instance.id, { status: 'reconnecting', qrCode: undefined, pairingCode: undefined });
          this.broadcast('instance.updated', { instanceId: instance.id, status: 'reconnecting' });
          console.log(`[Baileys] Restaurando sessão para ${instance.name} (${instance.id})`);
          await this.connectBaileys(instance.id).catch(err => {
            console.error(`[Baileys] Falha ao restaurar ${instance.id}:`, err.message);
            db.updateInstance(instance.id, {
              status: 'error',
              qrCode: undefined,
              pairingCode: undefined,
              failureReason: `Falha ao restaurar sessão: ${err.message}`
            });
            this.broadcast('instance.updated', { instanceId: instance.id, status: 'error' });
            // A transient startup/network timeout must not permanently strand a valid auth state.
            if (fs.existsSync(credsPath)) this.handleReconnection(instance.id);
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

  private async connectBaileys(instanceId: string, retryCount = 0): Promise<{ qrCode?: string; pairingCode?: string }> {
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
      db.updateInstance(instanceId, {
        status: 'connecting',
        qrCode: undefined,
        pairingCode: undefined,
        failureReason: undefined
      });
      this.broadcast('instance.updated', { instanceId, status: 'connecting' });
      db.addLog('info', 'baileys', `Iniciando nova conexão Baileys para "${instance.name}" (${instanceId})`);

      const sessionPath = path.join(this.sessionsDir, instanceId);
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
        connectionAttemptId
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

          this.broadcast('instance.updated', { instanceId, status: 'connected', phone, jid: connectedJid });
          await this.dispatchWebhooks('instance.connected', { instanceId, phone, jid: connectedJid });

          db.addLog('info', 'baileys', `Instância "${instance.name}" (${instanceId}) CONECTADA: ${connectedIdentity}`);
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
              this.connectBaileys(instanceId).catch(err => {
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
              uptimeSeconds: 0
            });

            // A logged-out/bad-session state invalidates the entire multi-file auth store.
            if (session.pendingCredsSave) {
              await session.pendingCredsSave.catch(err => console.warn('[Baileys] Falha ao aguardar persistência antes da limpeza:', err));
            }
            if (fs.existsSync(sessionPath)) {
              fs.rmSync(sessionPath, { recursive: true, force: true });
            }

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

      socket.ev.on('creds.update', () => {
        if (this.baileysSessions.get(instanceId) !== session) return;
        // Serialize auth writes so rapid credential updates cannot race each other.
        session.pendingCredsSave = (session.pendingCredsSave || Promise.resolve())
          .then(() => saveCreds())
          .catch(err => {
            console.error(`[Baileys:${instanceId}] Failed to persist updated credentials:`, err);
            attemptRetired = true;
            const authPersistenceError = new Error('Baileys credentials could not be persisted');
            if (qrResolve && qrReject) {
              const reject = qrReject;
              qrResolve = undefined;
              qrReject = undefined;
              reject(authPersistenceError);
            }
            this.baileysSessions.delete(instanceId);
            session.isConnected = false;
            session.socket.end(authPersistenceError);
            try {
              db.updateInstance(instanceId, { status: 'error', failureReason: 'Falha ao persistir credenciais da sessão' });
              this.broadcast('instance.updated', { instanceId, status: 'error' });
            } catch (stateError) {
              console.error(`[Baileys:${instanceId}] Could not persist credential failure state:`, stateError);
            }
          });
      });

      // Handle incoming messages
      socket.ev.on('messages.upsert', async (m: { type: string; messages: proto.IWebMessageInfo[] }) => {
        if (this.baileysSessions.get(instanceId) !== session) return;
        if (m.type === 'notify') {
          for (const msg of m.messages) {
            await this.handleIncomingMessage(instanceId, msg, socket);
          }
        }
      });

      // Handle message receipts (delivery/read)
      socket.ev.on('messages.update', async (updates: Array<{ key: proto.IMessageKey; update: Partial<proto.IWebMessageInfo> }>) => {
        if (this.baileysSessions.get(instanceId) !== session) return;
        for (const { key, update } of updates) {
          if (!key.id || !key.fromMe || (update.status === undefined && !update.messageStubType)) continue;

          // Baileys WebMessageInfo.Status: ERROR=0, PENDING=1,
          // SERVER_ACK=2, DELIVERY_ACK=3, READ=4, PLAYED=5.
          const numericStatus = typeof update.status === 'number' ? update.status : Number(update.status);
          const statusByCode: Record<number, ChatMessage['status']> = {
            0: 'failed',
            1: 'pending',
            2: 'sent',
            3: 'delivered',
            4: 'read',
            5: 'read'
          };
          const statusByName: Record<string, ChatMessage['status']> = {
            ERROR: 'failed',
            PENDING: 'pending',
            SERVER_ACK: 'sent',
            DELIVERY_ACK: 'delivered',
            READ: 'read',
            PLAYED: 'read'
          };
          const status = statusByCode[numericStatus] || statusByName[String(update.status).toUpperCase()];
          if (!status) continue;
          try {
            const saved = db.updateMessageStatusByProviderId(instanceId, key.id, status);
            if (saved) {
              this.broadcast('message.status', {
                instanceId,
                messageId: saved.id,
                providerMessageId: key.id,
                conversationId: saved.conversationId,
                status
              });
            } else {
              const pendingKey = `${instanceId}:${key.id}`;
              this.pendingReceiptStatuses.set(pendingKey, status);
              if (this.pendingReceiptStatuses.size > 500) {
                const oldestKey = this.pendingReceiptStatuses.keys().next().value;
                if (oldestKey) this.pendingReceiptStatuses.delete(oldestKey);
              }
            }
          } catch (err) {
            console.error(`[Baileys:${instanceId}] Failed to persist receipt for ${key.id}:`, err);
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

      // Timeout para o QR Code (30 segundos). Se o Baileys não emitir QR nesse período,
      // a promise é resolvida sem QR e o frontend exibe erro.
      const hasStoredCredentials = fs.existsSync(path.join(sessionPath, 'creds.json'));
      const startupTimeoutMs = hasStoredCredentials ? 90000 : 30000;
      session.qrTimeout = setTimeout(() => {
        if (!qrResolve || this.baileysSessions.get(instanceId) !== session) return;
        const timeoutError = new Error(
          hasStoredCredentials
            ? 'Timeout aguardando abertura da sessão WhatsApp restaurada'
            : 'Timeout aguardando QR Code do WhatsApp'
        );
        console.error(`[Baileys:${instanceId}] Connection startup timeout after ${startupTimeoutMs}ms; retiring socket attempt ${connectionAttemptId}`);
        // Retire ownership before ending the socket so its close event cannot
        // schedule a reconnect for an attempt that has already timed out.
        attemptRetired = true;
        this.baileysSessions.delete(instanceId);
        session.isConnected = false;
        if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
        session.socket.end(timeoutError);
        qrResolve = undefined;
        db.updateInstance(instanceId, { status: 'error', failureReason: timeoutError.message });
        this.broadcast('instance.updated', { instanceId, status: 'error' });
        qrReject?.(timeoutError);
        qrReject = undefined;
      }, startupTimeoutMs);
      session.qrTimeout.unref?.();

      // Aguarda o resultado: QR Code, conexão aberta, ou timeout
      const result = await qrPromise;

      return result;
    } catch (err: any) {
      console.error(`[Baileys] Erro ao conectar ${instanceId}:`, err);
      if (!attemptRetired) {
        const activeSession = this.baileysSessions.get(instanceId);
        if (activeSession?.connectionAttemptId === connectionAttemptId) {
          this.baileysSessions.delete(instanceId);
          if (activeSession.qrTimeout) clearTimeout(activeSession.qrTimeout);
          if (activeSession.reconnectTimeout) clearTimeout(activeSession.reconnectTimeout);
          activeSession.socket.end(new Error('Baileys connection attempt failed'));
        }
        db.updateInstance(instanceId, { status: 'error', failureReason: err.message });
        this.broadcast('instance.updated', { instanceId, status: 'error' });
      }
      db.addLog('error', 'baileys', `Erro na conexão "${instanceId}": ${err.message}`);
      if (qrReject) {
        qrReject!(err);
        qrReject = undefined;
      }
      throw err;
    } finally {
      // An older attempt must not delete the promise belonging to a newer attempt.
      if (this.connectingPromises.get(instanceId) === qrPromise) {
        this.connectingPromises.delete(instanceId);
      }
      if (this.connectionCancels.get(instanceId) === cancelConnection) {
        this.connectionCancels.delete(instanceId);
      }
    }
  }

  private async handleIncomingMessage(instanceId: string, msg: proto.IWebMessageInfo, socket: ReturnType<typeof makeWASocket>) {
    try {
      if (!msg.message || !msg.key || msg.key.fromMe) return; // Ignore own messages
      if (!msg.key.remoteJid || msg.key.remoteJid === 'status@broadcast') return; // Ignore status updates

      const instance = db.getInstance(instanceId);
      if (!instance) return;

      const messageKey = msg.key as import('@whiskeysockets/baileys').WAMessageKey;
      const identity = resolveIncomingIdentity(msg.key.remoteJid!, messageKey.remoteJidAlt);
      const fromJid = identity.whatsappJid;
      // Group chats need their own group-conversation model; do not misclassify
      // the group JID as a person's phone number.
      if (identity.isGroup) {
        db.addLog('warn', 'baileys', `Mensagem de grupo ignorada até existir suporte a conversas de grupo: ${fromJid}`);
        return;
      }
      const alternateJid = identity.alternateJid;
      const cleanPhone = identity.phone;

      // Preserve the actual JID for replies. PN and LID are distinct identities;
      // remoteJidAlt is only used as a phone display/lookup hint when supplied.
      let contact = db.getContacts().find(c =>
        c.whatsappJid === fromJid ||
        (alternateJid && c.whatsappJid === alternateJid) ||
        c.phone === cleanPhone
      );
      const isNewContact = !contact;

      if (!contact) {
        const pushName = msg.pushName || (cleanPhone.startsWith('LID:') ? 'Contato WhatsApp' : `Contato ${cleanPhone.slice(-4)}`);
        contact = db.createContact({
          name: pushName,
          phone: cleanPhone,
          whatsappJid: fromJid,
          source: 'WhatsApp Inbound'
        });
        await this.dispatchWebhooks('contact.created', { contact });
      } else if (contact.whatsappJid !== fromJid) {
        // Prefer the exact JID from the latest inbound message for the reply path.
        contact = db.updateContact(contact.id, { whatsappJid: fromJid }) || contact;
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
        userMessage: messageContent,
        isNewContact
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

      const mediaMessage = m.imageMessage || m.videoMessage || m.audioMessage || m.documentMessage || m.stickerMessage;
      const maxMediaBytes = 25 * 1024 * 1024;
      const reportedLength = mediaMessage?.fileLength ? Number(mediaMessage.fileLength) : 0;
      if (reportedLength > maxMediaBytes) throw new Error('Mídia recebida excede o limite de 25 MB');

      const buffer = await downloadMediaMessage(waMsg, 'buffer', {}, { reuploadRequest: async () => waMsg, logger: { level: 'silent', child: () => ({}) } as any });
      if (buffer.length > maxMediaBytes) throw new Error('Mídia recebida excede o limite de 25 MB');
      const base64 = buffer.toString('base64');
      const rawMimeType = (mediaMessage as any)?.mimetype ||
        (mediaType === 'image' ? 'image/jpeg' : mediaType === 'video' ? 'video/mp4' : mediaType === 'audio' ? 'audio/ogg' : 'application/octet-stream');
      const mimeType = String(rawMimeType).split(';')[0].trim();

      return {
        url: `data:${mimeType};base64,${base64}`,
        fileName: m.documentMessage?.fileName || (m.imageMessage ? 'image.jpg' : m.videoMessage ? 'video.mp4' : m.audioMessage ? 'audio.ogg' : 'file'),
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

  async disconnect(instanceId: string): Promise<void> {
    const instance = db.getInstance(instanceId);
    if (!instance) return;

    // Close Baileys socket
    const pendingReconnect = this.reconnectTimers.get(instanceId);
    if (pendingReconnect) clearTimeout(pendingReconnect);
    this.reconnectTimers.delete(instanceId);
    this.reconnectAttempts.delete(instanceId);
    const session = this.baileysSessions.get(instanceId);
    const pendingConnection = this.connectingPromises.get(instanceId);
    this.connectionCancels.get(instanceId)?.(new Error('Connection explicitly disconnected'));
    this.connectionCancels.delete(instanceId);
    this.connectingPromises.delete(instanceId);
    // Wait for an in-flight auth-state load to observe cancellation before deleting files.
    if (pendingConnection) await pendingConnection.catch(() => undefined);
    if (session) {
      // Remove ownership before logout; the resulting close event is intentional
      // and must not start the automatic reconnection loop.
      this.baileysSessions.delete(instanceId);
      if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
      if (session.qrTimeout) clearTimeout(session.qrTimeout);
      if (session.pendingCredsSave) {
        await session.pendingCredsSave.catch(err => console.warn('[Baileys] Falha ao aguardar persistência antes do logout:', err));
      }

      try {
        await session.socket.logout();
      } catch (err) {
        console.warn('[Baileys] Erro ao fazer logout:', err);
      }
    }

    // Clear the complete multi-file auth state, not only creds.json.
    const sessionPath = path.join(this.sessionsDir, instanceId);
    if (fs.existsSync(sessionPath)) {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }

    db.updateInstance(instanceId, {
      status: 'disconnected',
      qrCode: undefined,
      pairingCode: undefined,
      uptimeSeconds: 0
    });

    db.addLog('info', 'baileys', `Instância "${instanceId}" desconectada`);
    this.broadcast('instance.updated', { instanceId, status: 'disconnected' });
    await this.dispatchWebhooks('instance.disconnected', { instanceId });
  }

  async restart(instanceId: string): Promise<void> {
    const pendingReconnect = this.reconnectTimers.get(instanceId);
    if (pendingReconnect) clearTimeout(pendingReconnect);
    this.reconnectTimers.delete(instanceId);
    this.reconnectAttempts.delete(instanceId);
    const session = this.baileysSessions.get(instanceId);
    if (!db.getInstance(instanceId)) throw new Error('Instância não encontrada');

    db.addLog('info', 'baileys', `Reiniciando transporte da instância "${instanceId}" sem desparear...`);
    const pendingConnection = this.connectingPromises.get(instanceId);
    this.connectionCancels.get(instanceId)?.(new Error('Connection transport restart requested'));
    this.connectionCancels.delete(instanceId);
    this.connectingPromises.delete(instanceId);
    // Do not start a replacement socket while the previous auth-state load is still running.
    if (pendingConnection) await pendingConnection.catch(() => undefined);
    if (session) {
      // A restart is a transport operation, not a user logout. Preserve creds.json.
      this.baileysSessions.delete(instanceId);
      if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
      if (session.qrTimeout) clearTimeout(session.qrTimeout);
      if (session.pendingCredsSave) await session.pendingCredsSave;
      session.isConnected = false;
      session.socket.end(new Error('Baileys transport restart requested'));
    }
    db.updateInstance(instanceId, { status: 'reconnecting', qrCode: undefined, pairingCode: undefined });
    this.broadcast('instance.updated', { instanceId, status: 'reconnecting' });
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
    const instance = db.getInstance(instanceId);
    if (!instance) throw new Error(`Instância ${instanceId} não encontrada`);
    if (instance.provider !== 'baileys') throw new Error('Provedor da instância não suportado');
    const activeSession = this.baileysSessions.get(instanceId);
    if (!this.isSessionReady(activeSession)) throw new Error('Instância Baileys não conectada ou socket não está aberto');

    const recipient = normalizeContactAddress(toPhone);
    const cleanPhone = recipient.phone;
    let contact = db.getContacts().find(c => c.phone === cleanPhone || c.whatsappJid === recipient.jid);

    if (!contact) {
      contact = db.createContact({
        name: cleanPhone.startsWith('LID:') ? 'Contato WhatsApp' : `Lead ${cleanPhone.slice(-4)}`,
        phone: cleanPhone,
        whatsappJid: recipient.jid,
        source: 'WhatsApp Outbound'
      });
    } else if (!contact.whatsappJid) {
      contact = db.updateContact(contact.id, { whatsappJid: recipient.jid }) || contact;
    }

    const rawConversation = db.createOrGetConversation(instanceId, contact);
    const conversation = db.getConversation(rawConversation.id) || rawConversation;

    // Envio via Baileys (único provedor)
    const sentMessage = await this.sendBaileysMessage(instanceId, recipient.jid, content, type, mediaUrl, fileName);

    const message = this.applyPendingReceipt(db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type,
      content,
      mediaUrl,
      fileName,
      status: 'sent',
      providerMessageId: sentMessage.key.id!,
      providerJid: sentMessage.key.remoteJid || recipient.jid
    }));

    db.addLog('info', 'baileys', `Msg enviada para ${cleanPhone} via ${instanceId} [${type.toUpperCase()}]`);
    this.broadcast('message.created', { message, conversationId: conversation.id });

    // Delivery/read are emitted only when WhatsApp reports real receipt updates.

    await this.dispatchWebhooks('message.sent', {
      instanceId,
      to: cleanPhone,
      messageId: message.id,
      content,
      type
    });

    return message;
  }

  private async loadOutboundMedia(mediaUrl: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const maxMediaBytes = 25 * 1024 * 1024;
    let buffer: Buffer;
    let mimeType = 'application/octet-stream';

    if (mediaUrl.startsWith('data:')) {
      const comma = mediaUrl.indexOf(',');
      if (comma < 0) throw new Error('Data URL de mídia inválida');
      const metadata = mediaUrl.slice(0, comma);
      const base64Data = mediaUrl.slice(comma + 1);
      if (!/^data:[^;,]+;base64$/i.test(metadata) || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64Data)) {
        throw new Error('Formato de mídia base64 inválido');
      }
      if (Math.ceil(base64Data.length * 3 / 4) > maxMediaBytes) {
        throw new Error('Arquivo excede o limite de 25 MB');
      }
      mimeType = metadata.slice(5, metadata.indexOf(';'));
      buffer = Buffer.from(base64Data, 'base64');
    } else {
      const target = await validatePublicHttpUrl(mediaUrl);
      const response = await fetch(target, {
        redirect: 'manual',
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) throw new Error(`Falha ao buscar mídia: HTTP ${response.status}`);
      const declaredLength = Number(response.headers.get('content-length') || 0);
      if (declaredLength > maxMediaBytes) throw new Error('Arquivo excede o limite de 25 MB');
      mimeType = response.headers.get('content-type')?.split(';')[0] || mimeType;
      const arrayBuffer = await response.arrayBuffer();
      if (arrayBuffer.byteLength > maxMediaBytes) throw new Error('Arquivo excede o limite de 25 MB');
      buffer = Buffer.from(arrayBuffer);
    }

    if (buffer.length === 0 || buffer.length > maxMediaBytes) {
      throw new Error('Arquivo de mídia vazio ou acima do limite de 25 MB');
    }
    return { buffer, mimeType };
  }

  private async sendBaileysMessage(
    instanceId: string,
    toPhone: string,
    content: string,
    type: MessageType,
    mediaUrl?: string,
    fileName?: string
  ) {
    const session = this.baileysSessions.get(instanceId);
    if (!session || !this.isSessionReady(session)) {
      throw new Error('Instância Baileys não conectada ou socket não está aberto');
    }

    const jid = normalizeContactAddress(toPhone).jid;
    let sentMessage: WAMessage | undefined;
    const assertCurrentSession = () => {
      if (this.baileysSessions.get(instanceId) !== session || !this.isSessionReady(session)) {
        throw new Error('A conexão WhatsApp foi interrompida antes do envio');
      }
    };

    try {
      assertCurrentSession();
      switch (type) {
        case 'text':
          sentMessage = await session.socket.sendMessage(jid, { text: content }, { quoted: undefined });
          break;

        case 'image':
          if (mediaUrl) {
            const { buffer, mimeType } = await this.loadOutboundMedia(mediaUrl);
            assertCurrentSession();
            sentMessage = await session.socket.sendMessage(jid, {
              image: buffer,
              mimetype: mimeType,
              caption: content || '',
              fileName: fileName || 'image.jpg'
            });
          }
          break;

        case 'video':
          if (mediaUrl) {
            const { buffer, mimeType } = await this.loadOutboundMedia(mediaUrl);
            assertCurrentSession();
            sentMessage = await session.socket.sendMessage(jid, {
              video: buffer,
              mimetype: mimeType,
              caption: content || '',
              fileName: fileName || 'video.mp4',
              gifPlayback: false
            });
          }
          break;

        case 'audio':
          if (mediaUrl) {
            const { buffer, mimeType } = await this.loadOutboundMedia(mediaUrl);
            assertCurrentSession();
            sentMessage = await session.socket.sendMessage(jid, {
              audio: buffer,
              mimetype: mimeType === 'application/octet-stream' ? 'audio/ogg; codecs=opus' : mimeType,
              fileName: fileName || 'audio.ogg'
            });
          }
          break;

        case 'document':
          if (mediaUrl) {
            const { buffer, mimeType } = await this.loadOutboundMedia(mediaUrl);
            assertCurrentSession();
            sentMessage = await session.socket.sendMessage(jid, {
              document: buffer,
              fileName: fileName || 'document',
              mimetype: mimeType,
              caption: content || ''
            });
          }
          break;

        case 'location':
          // content should be "lat,lon"
          const [lat, lon] = content.split(',').map(Number);
          if (!isNaN(lat) && !isNaN(lon)) {
            sentMessage = await session.socket.sendMessage(jid, {
              location: { degreesLatitude: lat, degreesLongitude: lon, name: fileName }
            });
          }
          break;

        default:
          sentMessage = await session.socket.sendMessage(jid, { text: content });
      }

      if (!sentMessage?.key?.id) {
        throw new Error('Baileys não retornou a chave da mensagem enviada');
      }
      db.addLog('info', 'baileys', `Mensagem ${type} enviada via Baileys para ${jid}`);
      return sentMessage;
    } catch (err: any) {
      db.addLog('error', 'baileys', `Falha ao enviar via Baileys: ${err.message}`);
      throw err;
    }
  }

  async sendProduct(instanceId: string, toPhone: string, productId: string): Promise<ChatMessage> {
    const product = db.getProduct(productId);
    if (!product) throw new Error('Produto não encontrado no catálogo');
    const instance = db.getInstance(instanceId);
    if (!instance || instance.provider !== 'baileys') throw new Error('Instância Baileys não encontrada');
    if (!this.isSessionReady(this.baileysSessions.get(instanceId))) throw new Error('Instância Baileys não conectada ou socket não está aberto');

    const recipient = normalizeContactAddress(toPhone);
    const cleanPhone = recipient.phone;
    let contact = db.getContacts().find(c => c.phone === cleanPhone || c.whatsappJid === recipient.jid);
    if (!contact) {
      contact = db.createContact({
        name: cleanPhone.startsWith('LID:') ? 'Contato WhatsApp' : `Lead ${cleanPhone.slice(-4)}`,
        phone: cleanPhone,
        whatsappJid: recipient.jid,
        source: 'Catalog Inquiry'
      });
    } else if (contact.whatsappJid !== recipient.jid) {
      contact = db.updateContact(contact.id, { whatsappJid: recipient.jid }) || contact;
    }

    const conversation = db.createOrGetConversation(instanceId, contact);

    // Baileys envia o produto como imagem com legenda + texto descritivo
    const productText = `*${product.title}*\n${product.description}\n\n💰 *R$ ${product.price.toFixed(2)}*\n📦 SKU: ${product.sku}`;

    const sentMessage = product.imageUrl
      ? await this.sendBaileysMessage(instanceId, recipient.jid, productText, 'image', product.imageUrl, `${product.sku}.jpg`)
      : await this.sendBaileysMessage(instanceId, recipient.jid, productText, 'text');

    const message = this.applyPendingReceipt(db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'product',
      content: `Produto: ${product.title} (R$ ${product.price.toFixed(2)})`,
      status: 'sent',
      providerMessageId: sentMessage.key.id!,
      providerJid: sentMessage.key.remoteJid || recipient.jid,
      productData: {
        productId: product.id,
        title: product.title,
        price: product.price,
        currency: product.currency,
        imageUrl: product.imageUrl,
        description: product.description
      }
    }));

    db.addLog('info', 'baileys', `Produto "${product.title}" enviado para ${cleanPhone}`);
    this.broadcast('message.created', { message, conversationId: conversation.id });
    return message;
  }

  async sendInteractive(instanceId: string, toPhone: string, interactiveData: ChatMessage['interactiveData']): Promise<ChatMessage> {
    if (!interactiveData) throw new Error('Dados interativos inválidos');
    const instance = db.getInstance(instanceId);
    if (!instance || instance.provider !== 'baileys') throw new Error('Instância Baileys não encontrada');
    if (!this.isSessionReady(this.baileysSessions.get(instanceId))) throw new Error('Instância Baileys não conectada ou socket não está aberto');

    const recipient = normalizeContactAddress(toPhone);
    const cleanPhone = recipient.phone;
    let contact = db.getContacts().find(c => c.phone === cleanPhone || c.whatsappJid === recipient.jid);
    if (!contact) {
      contact = db.createContact({
        name: cleanPhone.startsWith('LID:') ? 'Contato WhatsApp' : `Lead ${cleanPhone.slice(-4)}`,
        phone: cleanPhone,
        whatsappJid: recipient.jid,
        source: 'Interactive Message'
      });
    } else if (contact.whatsappJid !== recipient.jid) {
      contact = db.updateContact(contact.id, { whatsappJid: recipient.jid }) || contact;
    }

    const conversation = db.createOrGetConversation(instanceId, contact);

    // Build interactive message for Baileys
    let messageContent = interactiveData.header || 'Opções:';
    const buttons: Array<{ buttonId: string; buttonText: { displayText: string }; type: number }> = [];
    const sections: Array<{ title: string; rows: Array<{ rowId: string; title: string; description?: string }> }> = [];

    if (interactiveData.type === 'buttons' && interactiveData.buttons) {
      interactiveData.buttons.forEach((btn, i) => {
        buttons.push({
          buttonId: btn.id,
          buttonText: { displayText: btn.title },
          type: 1
        });
        messageContent += `\n${i + 1}. ${btn.title}`;
      });
    } else if (interactiveData.type === 'list' && interactiveData.sections) {
      interactiveData.sections.forEach(sec => {
        sections.push({
          title: sec.title,
          rows: sec.rows.map(r => ({ rowId: r.id, title: r.title, description: r.description || '' }))
        });
      });
      messageContent += '\n' + sections.flatMap(s => s.rows.map(r => `• ${r.title}`)).join('\n');
    }

    const session = this.baileysSessions.get(instanceId);
    if (!session || !this.isSessionReady(session)) {
      throw new Error('Instância Baileys não conectada ou socket não está aberto');
    }
    const jid = recipient.jid;
    let sentMessage: WAMessage | undefined;
    if (buttons.length > 0) {
      sentMessage = await session.socket.sendMessage(jid, {
        text: messageContent,
        footer: interactiveData.footer,
        buttons: buttons
      } as any);
    } else if (sections.length > 0) {
      sentMessage = await session.socket.sendMessage(jid, {
        text: messageContent,
        footer: interactiveData.footer,
        listMessage: { sections, buttonText: 'Ver opções', title: interactiveData.header || 'Menu' }
      } as any);
    } else {
      throw new Error('Mensagem interativa sem botões ou opções válidas');
    }
    if (!sentMessage?.key?.id) {
      throw new Error('Baileys não retornou a chave da mensagem interativa');
    }

    const message = this.applyPendingReceipt(db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'interactive',
      content: messageContent,
      status: 'sent',
      providerMessageId: sentMessage.key.id!,
      providerJid: sentMessage.key.remoteJid || recipient.jid,
      interactiveData
    }));

    db.addLog('info', 'baileys', `Interativo (${interactiveData.type}) enviado para ${cleanPhone}`);
    this.broadcast('message.created', { message, conversationId: conversation.id });
    return message;
  }

  async receiveIncomingMessage(
    instanceId: string,
    fromPhone: string,
    senderName: string,
    content: string,
    type: MessageType = 'text',
    mediaUrl?: string,
    flowPayload?: Record<string, any>
  ): Promise<ChatMessage> {
    // Endpoint manual de simulação para testes (não exibe dados fictícios da aplicação)
    const cleanPhone = fromPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);

    const isNewContact = !contact;
    if (!contact) {
      contact = db.createContact({
        name: senderName || `Lead ${cleanPhone.slice(-4)}`,
        phone: cleanPhone,
        source: 'WhatsApp Inbound'
      });
      await this.dispatchWebhooks('contact.created', { contact });
    }

    const conversation = db.createOrGetConversation(instanceId, contact);

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: false,
      senderPhone: cleanPhone,
      senderName: senderName || contact.name,
      type,
      content,
      mediaUrl,
      status: 'read'
    });

    db.addLog('info', 'baileys', `Msg de teste de ${contact.name} (+${cleanPhone}): ${content.slice(0, 30)}`);
    this.broadcast('message.created', { message, conversationId: conversation.id, contact });

    await this.dispatchWebhooks('message.received', {
      instanceId,
      from: cleanPhone,
      senderName: contact.name,
      messageId: message.id,
      content,
      type
    });

    await this.processAutomations({ instanceId, contact, conversation, message, isNewContact });
    await this.processChatbot({ instanceId, contact, conversation, userMessage: content, isNewContact });

    return message;
  }

  // ========== AUTOMATIONS & CHATBOT ==========

  private async processAutomations(context: {
    instanceId: string;
    contact: Contact;
    conversation: Conversation;
    message: ChatMessage;
    isNewContact: boolean;
  }) {
    const automations = db.getAutomations().filter(a => a.isActive);

    for (const auto of automations) {
      let shouldTrigger = false;

      if (auto.trigger === 'contact_created' && context.isNewContact) {
        shouldTrigger = true;
      } else if (auto.trigger === 'message_received') {
        shouldTrigger = true;
      } else if (auto.trigger === 'keyword_matched') {
        const keyword = auto.triggerConfig.keyword?.toLowerCase();
        if (keyword && context.message.content.toLowerCase().includes(keyword)) {
          shouldTrigger = true;
        }
      }

      if (shouldTrigger) {
        auto.executionCount++;
        auto.lastExecutedAt = new Date().toISOString();
        db.updateAutomation(auto.id, { executionCount: auto.executionCount, lastExecutedAt: auto.lastExecutedAt });
        db.addLog('info', 'automation', `Regra executada: "${auto.title}" para ${context.contact.name}`);

        for (const action of auto.actions) {
          if (action.type === 'send_message' && action.config.message) {
            setTimeout(() => {
              void this.sendMessage(context.instanceId, context.contact.whatsappJid || context.contact.phone, action.config.message)
                .catch(err => db.addLog('error', 'automation', `Falha ao enviar mensagem da regra "${auto.title}": ${err instanceof Error ? err.message : String(err)}`));
            }, 1000);
          } else if (action.type === 'create_lead') {
            const existingLead = db.getLeads().find(l => l.contactId === context.contact.id);
            if (!existingLead) {
              const newLead = db.createLead({
                title: `Oportunidade - ${context.contact.name}`,
                contactId: context.contact.id,
                contactName: context.contact.name,
                contactPhone: context.contact.phone,
                company: context.contact.company,
                stageId: action.config.stageId || 'stage-novo',
                pipelineId: action.config.pipelineId || 'pipeline-default',
                value: action.config.initialValue || 2000,
                priority: 'medium',
                tags: context.contact.tags
              });
              this.broadcast('lead.created', { lead: newLead });
              await this.dispatchWebhooks('lead.created', { lead: newLead });
            }
          } else if (action.type === 'add_tag' && action.config.tag) {
            const updatedTags = Array.from(new Set([...context.contact.tags, action.config.tag]));
            db.updateContact(context.contact.id, { tags: updatedTags });
          } else if (action.type === 'move_lead') {
            const lead = db.getLeads().find(l => l.contactId === context.contact.id);
            if (lead && action.config.stageId) {
              const moved = db.moveLeadStage(lead.id, action.config.stageId);
              if (moved) {
                this.broadcast('lead.updated', { lead: moved });
                await this.dispatchWebhooks('lead.moved', { lead: moved });
              }
            }
          } else if (action.type === 'trigger_webhook') {
            await this.dispatchWebhooks(action.config.event || 'automation.triggered', {
              contact: context.contact,
              ruleTitle: auto.title
            });
          }
        }
      }
    }
  }

  private async processChatbot(context: {
    instanceId: string;
    contact: Contact;
    conversation: Conversation;
    userMessage: string;
    isNewContact: boolean;
  }) {
    const config = db.getChatbotConfig();
    if (!config.enabled) return;
    const businessTimezone = config.businessHours.timezone || 'America/Sao_Paulo';
    const localDayKey = (date: Date) => {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: businessTimezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(date);
      const part = (type: string) => parts.find(item => item.type === type)?.value || '';
      return `${part('year')}-${part('month')}-${part('day')}`;
    };

    if (config.businessHours.enabled) {
      const now = new Date();
      const [startHour, startMinute] = config.businessHours.start.split(':').map(Number);
      const [endHour, endMinute] = config.businessHours.end.split(':').map(Number);
      const timeParts = new Intl.DateTimeFormat('en-GB', {
        timeZone: businessTimezone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      }).formatToParts(now);
      const currentHour = Number(timeParts.find(item => item.type === 'hour')?.value);
      const currentMinute = Number(timeParts.find(item => item.type === 'minute')?.value);
      const currentMinutes = currentHour * 60 + currentMinute;
      const startMinutes = startHour * 60 + startMinute;
      const endMinutes = endHour * 60 + endMinute;
      const weekday = new Intl.DateTimeFormat('en-US', { timeZone: businessTimezone, weekday: 'short' })
        .format(now).toLowerCase();
      const weekdayNumber: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
      const isWorkingDay = config.businessHours.workDays.includes(weekdayNumber[weekday]);
      const inBusinessHours = isWorkingDay &&
        Number.isFinite(startMinutes) &&
        Number.isFinite(endMinutes) &&
        currentMinutes >= startMinutes &&
        currentMinutes <= endMinutes;

      if (!inBusinessHours) {
        const lastNotice = context.conversation.lastOutOfOfficeAt
          ? new Date(context.conversation.lastOutOfOfficeAt)
          : undefined;
        const alreadyNotifiedToday = lastNotice &&
          !Number.isNaN(lastNotice.getTime()) &&
          localDayKey(lastNotice) === localDayKey(now);
        if (config.outOfOfficeMessage && !alreadyNotifiedToday) {
          void this.sendMessage(
            context.instanceId,
            context.contact.whatsappJid || context.contact.phone,
            config.outOfOfficeMessage
          ).then(() => {
            db.updateConversation(context.conversation.id, { lastOutOfOfficeAt: now.toISOString() });
          }).catch(err => db.addLog('error', 'ai', `Falha ao enviar mensagem fora do expediente: ${err instanceof Error ? err.message : String(err)}`));
        }
        return;
      }
    }

    const welcomePrefix = context.isNewContact && config.welcomeMessage
      ? `${config.welcomeMessage.trim()}\n\n`
      : '';

    const matchOption = config.menuOptions.find(opt => opt.key === context.userMessage.trim());
    if (matchOption) {
      const response = welcomePrefix + matchOption.response;
      setTimeout(() => {
        void this.sendMessage(context.instanceId, context.contact.whatsappJid || context.contact.phone, response)
          .catch(err => db.addLog('error', 'ai', `Falha ao enviar resposta de menu: ${err instanceof Error ? err.message : String(err)}`));
      }, 1000);
      return;
    }

    if (config.aiEnabled) {
      setTimeout(async () => {
        try {
          const history = db.getMessages(context.conversation.id)
            .slice(-11, -1)
            .map(message => ({
              role: message.fromMe ? 'model' as const : 'user' as const,
              content: message.content
            }));
          const aiReply = await aiService.generateChatbotReply(context.userMessage, history, config.aiPrompt);
          if (aiReply) {
            await this.sendMessage(
              context.instanceId,
              context.contact.whatsappJid || context.contact.phone,
              welcomePrefix + aiReply
            );
          } else if (welcomePrefix) {
            await this.sendMessage(context.instanceId, context.contact.whatsappJid || context.contact.phone, welcomePrefix.trim());
          }
        } catch (err) {
          console.error('[Chatbot AI Error]', err);
          db.addLog('error', 'ai', `Falha no chatbot: ${err instanceof Error ? err.message : String(err)}`);
        }
      }, 1800);
    } else if (welcomePrefix) {
      void this.sendMessage(context.instanceId, context.contact.whatsappJid || context.contact.phone, welcomePrefix.trim())
        .catch(err => db.addLog('error', 'ai', `Falha ao enviar boas-vindas: ${err instanceof Error ? err.message : String(err)}`));
    }
  }

  // ========== WEBHOOKS ==========

  async dispatchWebhooks(event: string, payload: any, onlyWebhookId?: string): Promise<Array<{ webhookId: string; statusCode: number; ok: boolean; response: string }>> {
    const webhooks = db.getWebhooks().filter(w =>
      w.isActive &&
      (!onlyWebhookId || w.id === onlyWebhookId) &&
      (onlyWebhookId !== undefined || w.events.includes(event) || w.events.includes('*'))
    );
    const results: Array<{ webhookId: string; statusCode: number; ok: boolean; response: string }> = [];

    for (const wh of webhooks) {
      const startTime = Date.now();
      const payloadString = JSON.stringify({ event, timestamp: new Date().toISOString(), data: payload });
      const signingSecret = wh.secret || `whsec_${crypto.randomBytes(32).toString('hex')}`;
      if (!wh.secret) db.updateWebhook(wh.id, { secret: signingSecret });
      const signature = crypto.createHmac('sha256', signingSecret).update(payloadString).digest('hex');

      try {
        const target = await validatePublicHttpUrl(wh.url);
        const response = await fetch(target, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'Content-Type': 'application/json',
            'X-WAConnect-Event': event,
            'X-WAConnect-Signature': signature
          },
          body: payloadString,
          signal: AbortSignal.timeout(4000)
        });
        const responseText = await response.text();
        const status = response.status;
        const ok = response.ok;
        const deliveredAt = new Date().toISOString();
        const latency = Date.now() - startTime;

        db.updateWebhook(wh.id, {
          lastDeliveryStatus: status,
          lastDeliveryAt: deliveredAt,
          failureCount: ok ? 0 : (wh.failureCount || 0) + 1
        });
        db.addWebhookLog({
          webhookId: wh.id,
          url: wh.url,
          event,
          statusCode: status,
          latencyMs: latency,
          payload,
          response: responseText.slice(0, 150)
        });
        results.push({ webhookId: wh.id, statusCode: status, ok, response: responseText.slice(0, 150) });
      } catch (err: any) {
        const deliveredAt = new Date().toISOString();
        const failureCount = (wh.failureCount || 0) + 1;
        db.updateWebhook(wh.id, { lastDeliveryStatus: 500, lastDeliveryAt: deliveredAt, failureCount });
        db.addWebhookLog({
          webhookId: wh.id,
          url: wh.url,
          event,
          statusCode: 500,
          latencyMs: Date.now() - startTime,
          payload,
          response: err.message || 'Connection timeout'
        });
        results.push({ webhookId: wh.id, statusCode: 500, ok: false, response: err.message || 'Connection timeout' });
      }
    }

    return results;
  }

  broadcast(event: string, data: any) {
    eventBus.emit('event', { event, data, timestamp: new Date().toISOString() });
  }
}

export const whatsappEngine = new WhatsAppEngine();
