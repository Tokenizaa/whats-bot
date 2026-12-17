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
  pingInterval?: NodeJS.Timeout;
  reconnectTimeout?: NodeJS.Timeout;
  qrTimeout?: NodeJS.Timeout;
  lastPongReceived: Date;
  connectionHealthy: boolean;
  consecutiveFailures: number;
  // Identificador da tentativa de conexão ativa. Usado para detectar
  // se a sessão ainda é a tentativa válida antes de resolver o QR.
  connectionAttemptId: string;
}

export class WhatsAppEngine implements IWhatsAppProvider {
  private sessionsDir: string;
  private baileysSessions: Map<string, BaileysSession> = new Map();
  private connectingPromises: Map<string, Promise<{ qrCode?: string; pairingCode?: string }>> = new Map();
  private readonly MAX_RETRIES = 10;
  private readonly BASE_RETRY_DELAY_MS = 5000;
  private readonly MAX_RETRY_DELAY_MS = 300000; // 5 minutes max
  private readonly PING_INTERVAL_MS = 25000; // 25 seconds
  private readonly PONG_TIMEOUT_MS = 10000; // 10 seconds to receive pong
  private readonly HEALTH_CHECK_INTERVAL_MS = 30000; // 30 seconds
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

    // Restore existing sessions on startup (não bloqueia o listen do servidor;
    // executado no próximo tick do event loop para não impedir o app.listen)
    setTimeout(() => {
      this.restoreSessions();
    }, 0);
  }

  private setupGracefulShutdown() {
    const shutdown = async (signal: string) => {
      console.log(`[Baileys] Received ${signal}, initiating graceful shutdown...`);
      this.isShuttingDown = true;

      // Stop health monitor and disconnect all sessions cleanly
      for (const [instanceId, session] of this.baileysSessions.entries()) {
        this.baileysSessions.delete(instanceId);
        try {
          if (session.pingInterval) clearInterval(session.pingInterval);
          if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
          if (session.qrTimeout) clearTimeout(session.qrTimeout);
          if (session.socket) {
            // Process shutdown must preserve the paired device credentials.
            session.socket.end();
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

    // Disconnect socket
    try {
      await session.socket?.logout?.();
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
    const session = this.baileysSessions.get(instanceId);
    if (!session || this.isShuttingDown || session.reconnectTimeout) return;

    const instance = db.getInstance(instanceId);
    if (!instance || instance.provider !== 'baileys') return;

    console.log(`[Baileys:${instanceId}] Scheduling reconnection attempt ${session.retryCount + 1}/${this.MAX_RETRIES}...`);

    db.updateInstance(instanceId, { status: 'reconnecting' });
    this.broadcast('instance.updated', { instanceId, status: 'reconnecting' });

    const delay = this.calculateRetryDelay(session.retryCount);

    session.reconnectTimeout = setTimeout(() => {
      session.reconnectTimeout = undefined;
      if (this.isShuttingDown || this.baileysSessions.get(instanceId) !== session) return;
      session.retryCount++;
      this.connectBaileys(instanceId).catch(err => {
        console.error(`[Baileys:${instanceId}] Reconnection failed:`, err);
        // If we haven't exceeded max retries, schedule another
        if (session.retryCount < this.MAX_RETRIES) {
          this.handleReconnection(instanceId);
        } else {
          console.error(`[Baileys:${instanceId}] Max retries (${this.MAX_RETRIES}) reached, giving up`);
          db.updateInstance(instanceId, { status: 'error', failureReason: 'Falha ao reconectar após várias tentativas' });
          this.broadcast('instance.updated', { instanceId, status: 'error' });
          db.addLog('error', 'baileys', `Instância "${instance.name}" falhou ao reconectar após ${this.MAX_RETRIES} tentativas.`);
        }
      });
    }, delay);

    session.reconnectTimeout.unref?.();
  }

  private async restoreSessions() {
    try {
      const instances = db.getInstances().filter(i => i.provider === 'baileys');
      for (const instance of instances) {
        // The persisted auth file, not the last UI status, is the source of truth.
        // A process crash can leave a paired session marked as disconnected.
        const credsPath = path.join(this.sessionsDir, instance.id, 'creds.json');
        if (fs.existsSync(credsPath)) {
          console.log(`[Baileys] Restaurando sessão para ${instance.name} (${instance.id})`);
          await this.connectBaileys(instance.id).catch(err => {
            console.error(`[Baileys] Falha ao restaurar ${instance.id}:`, err.message);
          });
        }
      }
    } catch (err) {
      console.error('[Baileys] Erro ao restaurar sessões:', err);
    }
  }

  getStatus(instanceId: string): InstanceStatus {
    const inst = db.getInstance(instanceId);
    return inst ? inst.status : 'disconnected';
  }

  async connect(instanceId: string): Promise<{ qrCode?: string; pairingCode?: string }> {
    const instance = db.getInstance(instanceId);
    if (!instance) {
      throw new Error(`Instância ${instanceId} não encontrada`);
    }

    // Baileys é o único provedor suportado
    return this.connectBaileys(instanceId);
  }

  private async connectBaileys(instanceId: string): Promise<{ qrCode?: string; pairingCode?: string }> {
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
    const connectionAttemptId = `${instanceId}-${Date.now()}`;

    // Cria a promise que será resolvida quando o QR chegar, a conexão abrir, ou houver timeout
    let qrResolve: ((value: { qrCode?: string; pairingCode?: string }) => void) | undefined;
    let qrReject: ((err: Error) => void) | undefined;
    let attemptRetired = false;

    const qrPromise = new Promise<{ qrCode?: string; pairingCode?: string }>((resolve, reject) => {
      qrResolve = resolve;
      qrReject = reject;
    });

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
          if (existingSession.pingInterval) clearInterval(existingSession.pingInterval);
          if (existingSession.reconnectTimeout) clearTimeout(existingSession.reconnectTimeout);
          if (existingSession.qrTimeout) clearTimeout(existingSession.qrTimeout);
          // A technical socket replacement must never log the WhatsApp device out.
          existingSession.socket.end();
        } catch {}
        this.baileysSessions.delete(instanceId);
      }

      // Usa a versão padrão do Baileys. Não consulta versão remota a cada conexão
      // para evitar dependência de rede e incompatibilidade com versões futuras.
      const require = createRequire(import.meta.url);
      const baileysPkg = require('@whiskeysockets/baileys/package.json');
      const version = baileysPkg.version
        ? baileysPkg.version.split('.').map(Number)
        : [7, 2, 2];
      console.log(`[Baileys:${instanceId}] Usando versão do Baileys: ${version.join('.')}`);

      // Load auth state from file system (preserva credenciais de sessões já pareadas)
      const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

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
        version,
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
        retryCount: 0,
        lastActivity: new Date(),
        lastPongReceived: new Date(),
        connectionHealthy: false,
        consecutiveFailures: 0,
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

          const phone = socket.user?.id?.split(':')[0]?.replace('@s.whatsapp.net', '');

          db.updateInstance(instanceId, {
            status: 'connected',
            phone,
            qrCode: undefined,
            pairingCode: undefined,
            lastConnectedAt: new Date().toISOString(),
            failureReason: undefined,
            profileName: socket.user?.name || `WhatsApp - ${phone}`,
            uptimeSeconds: Math.floor((Date.now() - session.lastActivity.getTime()) / 1000)
          });

          session.qrCode = undefined;
          session.phone = phone;

          // Connection health is determined by Baileys connection.update events;
          // no custom IQ ping is sent here.

          this.broadcast('instance.updated', { instanceId, status: 'connected', phone });
          await this.dispatchWebhooks('instance.connected', { instanceId, phone });

          db.addLog('info', 'baileys', `Instância "${instance.name}" (${instanceId}) CONECTADA ao +${phone}`);
          console.log(`[Baileys:${instanceId}] Conexão estabelecida com +${phone}`);

          // Resolve promise se ainda não resolvida (conexão sem QR, já autenticada via credenciais)
          if (qrResolve) {
            qrResolve!({ qrCode: undefined, pairingCode: undefined });
            qrResolve = undefined;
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

            const credsPath = path.join(sessionPath, 'creds.json');
            if (fs.existsSync(credsPath)) {
              fs.unlinkSync(credsPath);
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

      socket.ev.on('creds.update', (update) => {
        if (this.baileysSessions.get(instanceId) !== session) return;
        void saveCreds(update).catch(err => {
          console.error(`[Baileys:${instanceId}] Failed to persist updated credentials:`, err);
          db.updateInstance(instanceId, { status: 'error', failureReason: 'Falha ao persistir credenciais da sessão' });
          this.broadcast('instance.updated', { instanceId, status: 'error' });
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
          if (update.status) {
            const statusStr = typeof update.status === 'string' ? update.status : String(update.status);
            this.broadcast('message.status', {
              instanceId,
              messageId: key.id,
              status: statusStr === 'ERROR' ? 'failed' : statusStr.toLowerCase()
            });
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
      session.qrTimeout = setTimeout(() => {
        if (!qrResolve || this.baileysSessions.get(instanceId) !== session) return;
        const timeoutError = new Error('Timeout aguardando QR Code do WhatsApp');
        console.error(`[Baileys:${instanceId}] QR timeout after 30s; retiring socket attempt ${connectionAttemptId}`);
        // Retire ownership before ending the socket so its close event cannot
        // schedule a reconnect for an attempt that has already timed out.
        attemptRetired = true;
        this.baileysSessions.delete(instanceId);
        session.isConnected = false;
        if (session.pingInterval) clearInterval(session.pingInterval);
        if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
        session.socket.end();
        qrResolve = undefined;
        db.updateInstance(instanceId, { status: 'error', failureReason: timeoutError.message });
        this.broadcast('instance.updated', { instanceId, status: 'error' });
        qrReject?.(timeoutError);
        qrReject = undefined;
      }, 30000);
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
          activeSession.socket.end();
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
    }
  }

  private async handleIncomingMessage(instanceId: string, msg: proto.IWebMessageInfo, socket: ReturnType<typeof makeWASocket>) {
    try {
      if (!msg.message || !msg.key || msg.key.fromMe) return; // Ignore own messages
      if (!msg.key.remoteJid || msg.key.remoteJid === 'status@broadcast') return; // Ignore status updates

      const instance = db.getInstance(instanceId);
      if (!instance) return;

      const fromJid = msg.key.remoteJid!;
      const fromPhone = jidNormalizedUser(fromJid).split('@')[0];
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

  async disconnect(instanceId: string): Promise<void> {
    const instance = db.getInstance(instanceId);
    if (!instance) return;

    // Close Baileys socket
    const session = this.baileysSessions.get(instanceId);
    if (session) {
      // Remove ownership before logout; the resulting close event is intentional
      // and must not start the automatic reconnection loop.
      this.baileysSessions.delete(instanceId);
      if (session.pingInterval) clearInterval(session.pingInterval);
      if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
      if (session.qrTimeout) clearTimeout(session.qrTimeout);

      try {
        await session.socket.logout();
      } catch (err) {
        console.warn('[Baileys] Erro ao fazer logout:', err);
      }
    }

    // Clear creds file for baileys
    const sessionPath = path.join(this.sessionsDir, instanceId);
    const credsPath = path.join(sessionPath, 'creds.json');
    if (fs.existsSync(credsPath)) {
      fs.unlinkSync(credsPath);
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
    const session = this.baileysSessions.get(instanceId);
    if (!db.getInstance(instanceId)) throw new Error('Instância não encontrada');

    db.addLog('info', 'baileys', `Reiniciando transporte da instância "${instanceId}" sem desparear...`);
    if (session) {
      // A restart is a transport operation, not a user logout. Preserve creds.json.
      this.baileysSessions.delete(instanceId);
      if (session.pingInterval) clearInterval(session.pingInterval);
      if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
      if (session.qrTimeout) clearTimeout(session.qrTimeout);
      session.isConnected = false;
      session.socket.end();
    }
    this.connectingPromises.delete(instanceId);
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
    if (!instance) throw new Error(`Instância ${instanceId} não encontrada`);
    if (instance.provider !== 'baileys') throw new Error('Provedor da instância não suportado');
    const rawConversation = db.createOrGetConversation(instanceId, contact);
    const conversation = db.getConversation(rawConversation.id) || rawConversation;

    // Envio via Baileys (único provedor)
    if (instance?.provider === 'baileys') {
      await this.sendBaileysMessage(instanceId, cleanPhone, content, type, mediaUrl, fileName);
    }

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type,
      content,
      mediaUrl,
      fileName,
      status: 'sent'
    });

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

  private async sendBaileysMessage(
    instanceId: string,
    toPhone: string,
    content: string,
    type: MessageType,
    mediaUrl?: string,
    fileName?: string
  ) {
    const session = this.baileysSessions.get(instanceId);
    if (!session || !session.isConnected || !session.socket) {
      throw new Error('Instância Baileys não conectada');
    }

    const jid = `${toPhone}@s.whatsapp.net`;
    const messageId = generateMessageID();

    try {
      switch (type) {
        case 'text':
          await session.socket.sendMessage(jid, { text: content }, { quoted: undefined });
          break;

        case 'image':
          if (mediaUrl) {
            const buffer = mediaUrl.startsWith('data:')
              ? Buffer.from(mediaUrl.split(',')[1], 'base64')
              : Buffer.from(await (await fetch(mediaUrl)).arrayBuffer());
            await session.socket.sendMessage(jid, {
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
            await session.socket.sendMessage(jid, {
              video: buffer,
              caption: content || '',
              fileName: fileName || 'video.mp4',
              gifPlayback: false
            });
          }
          break;

        case 'audio':
          if (mediaUrl) {
            const buffer = mediaUrl.startsWith('data:')
              ? Buffer.from(mediaUrl.split(',')[1], 'base64')
              : Buffer.from(await (await fetch(mediaUrl)).arrayBuffer());
            await session.socket.sendMessage(jid, {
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
            await session.socket.sendMessage(jid, {
              document: buffer,
              fileName: fileName || 'document.pdf',
              mimetype: 'application/pdf',
              caption: content || ''
            });
          }
          break;

        case 'location':
          // content should be "lat,lon"
          const [lat, lon] = content.split(',').map(Number);
          if (!isNaN(lat) && !isNaN(lon)) {
            await session.socket.sendMessage(jid, {
              location: { degreesLatitude: lat, degreesLongitude: lon, name: fileName }
            });
          }
          break;

        default:
          await session.socket.sendMessage(jid, { text: content });
      }

      db.addLog('info', 'baileys', `Mensagem ${type} enviada via Baileys para +${toPhone}`);
    } catch (err: any) {
      db.addLog('error', 'baileys', `Falha ao enviar via Baileys: ${err.message}`);
      throw err;
    }
  }

  async sendProduct(instanceId: string, toPhone: string, productId: string): Promise<ChatMessage> {
    const product = db.getProduct(productId);
    if (!product) throw new Error('Produto não encontrado no catálogo');

    const cleanPhone = toPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);
    if (!contact) {
      contact = db.createContact({ name: `Lead ${cleanPhone.slice(-4)}`, phone: cleanPhone, source: 'Catalog Inquiry' });
    }

    const conversation = db.createOrGetConversation(instanceId, contact);

    // Baileys envia o produto como imagem com legenda + texto descritivo
    const productText = `*${product.title}*\n${product.description}\n\n💰 *R$ ${product.price.toFixed(2)}*\n📦 SKU: ${product.sku}`;

    if (product.imageUrl) {
      await this.sendBaileysMessage(instanceId, cleanPhone, productText, 'image', product.imageUrl, `${product.sku}.jpg`);
    } else {
      await this.sendBaileysMessage(instanceId, cleanPhone, productText, 'text');
    }

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'product',
      content: `Produto: ${product.title} (R$ ${product.price.toFixed(2)})`,
      status: 'sent',
      productData: {
        productId: product.id,
        title: product.title,
        price: product.price,
        currency: product.currency,
        imageUrl: product.imageUrl,
        description: product.description
      }
    });

    db.addLog('info', 'baileys', `Produto "${product.title}" enviado para ${cleanPhone}`);
    this.broadcast('message.created', { message, conversationId: conversation.id });
    return message;
  }

  async sendInteractive(instanceId: string, toPhone: string, interactiveData: ChatMessage['interactiveData']): Promise<ChatMessage> {
    if (!interactiveData) throw new Error('Dados interativos inválidos');

    const cleanPhone = toPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);
    if (!contact) {
      contact = db.createContact({ name: `Lead ${cleanPhone.slice(-4)}`, phone: cleanPhone, source: 'Interactive Message' });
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
    if (!session?.isConnected || !session.socket) {
      throw new Error('Instância Baileys não conectada');
    }
    {
      const jid = `${cleanPhone}@s.whatsapp.net`;
      if (buttons.length > 0) {
        await session.socket.sendMessage(jid, {
          text: messageContent,
          footer: interactiveData.footer,
          buttons: buttons
        } as any);
      } else if (sections.length > 0) {
        await session.socket.sendMessage(jid, {
          text: messageContent,
          footer: interactiveData.footer,
          listMessage: { sections, buttonText: 'Ver opções', title: interactiveData.header || 'Menu' }
        } as any);
      }
    }

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'interactive',
      content: messageContent,
      status: 'sent',
      interactiveData
    });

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
    await this.processChatbot({ instanceId, contact, conversation, userMessage: content });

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
            setTimeout(async () => {
              await this.sendMessage(context.instanceId, context.contact.phone, action.config.message);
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
  }) {
    const config = db.getChatbotConfig();
    if (!config.enabled) return;

    const matchOption = config.menuOptions.find(opt => opt.key === context.userMessage.trim());
    if (matchOption) {
      setTimeout(async () => {
        await this.sendMessage(context.instanceId, context.contact.phone, matchOption.response);
      }, 1000);
      return;
    }

    if (config.aiEnabled) {
      setTimeout(async () => {
        try {
          const aiReply = await aiService.generateChatbotReply(context.userMessage, [], config.aiPrompt);
          if (aiReply) await this.sendMessage(context.instanceId, context.contact.phone, aiReply);
        } catch (err) {
          console.error('[Chatbot AI Error]', err);
        }
      }, 1800);
    }
  }

  // ========== WEBHOOKS ==========

  async dispatchWebhooks(event: string, payload: any) {
    const webhooks = db.getWebhooks().filter(w => w.isActive && (w.events.includes(event) || w.events.includes('*')));

    for (const wh of webhooks) {
      const startTime = Date.now();
      const payloadString = JSON.stringify({ event, timestamp: new Date().toISOString(), data: payload });
      const signature = crypto.createHmac('sha256', wh.secret || 'wac_secret').update(payloadString).digest('hex');

      try {
        let status = 200;
        let responseText = '{"status":"ok"}';

        if (wh.url.startsWith('http') && !wh.url.includes('webhook.site') && !wh.url.includes('example.com')) {
          const res = await fetch(wh.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-WAConnect-Event': event,
              'X-WAConnect-Signature': signature
            },
            body: payloadString,
            signal: AbortSignal.timeout(4000)
          });
          status = res.status;
          responseText = await res.text();
        }

        const latency = Date.now() - startTime;
        wh.lastDeliveryStatus = status;
        wh.lastDeliveryAt = new Date().toISOString();
        db.updateWebhook(wh.id, { lastDeliveryStatus: status, lastDeliveryAt: wh.lastDeliveryAt });

        db.addWebhookLog({
          webhookId: wh.id,
          url: wh.url,
          event,
          statusCode: status,
          latencyMs: latency,
          payload,
          response: responseText.slice(0, 150)
        });
      } catch (err: any) {
        wh.failureCount = (wh.failureCount || 0) + 1;
        wh.lastDeliveryStatus = 500;
        wh.lastDeliveryAt = new Date().toISOString();
        db.updateWebhook(wh.id, { lastDeliveryStatus: 500, failureCount: wh.failureCount });
        db.addWebhookLog({
          webhookId: wh.id,
          url: wh.url,
          event,
          statusCode: 500,
          latencyMs: Date.now() - startTime,
          payload,
          response: err.message || 'Connection timeout'
        });
      }
    }
  }

  broadcast(event: string, data: any) {
    eventBus.emit('event', { event, data, timestamp: new Date().toISOString() });
  }
}

export const whatsappEngine = new WhatsAppEngine();
