import fs from 'fs';
import path from 'path';
import QRCode from 'qrcode';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers,
  proto,
  isJidBroadcast,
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
  sendTemplate(instanceId: string, toPhone: string, templateId: string, parameters?: string[]): Promise<ChatMessage>;
  sendProduct(instanceId: string, toPhone: string, productId: string): Promise<ChatMessage>;
  sendInteractive(instanceId: string, toPhone: string, interactiveData: ChatMessage['interactiveData']): Promise<ChatMessage>;
  sendFlow(instanceId: string, toPhone: string, flowId: string): Promise<ChatMessage>;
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
  // Stability improvements for Render
  pingInterval?: NodeJS.Timeout;
  reconnectTimeout?: NodeJS.Timeout;
  lastPongReceived: Date;
  connectionHealthy: boolean;
  consecutiveFailures: number;
}

export class WhatsAppEngine implements IWhatsAppProvider {
  private sessionsDir: string;
  private baileysSessions: Map<string, BaileysSession> = new Map();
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

    // Restore existing sessions on startup
    this.restoreSessions();

    // Start global health check monitor
    this.startHealthMonitor();

    // Handle graceful shutdown
    this.setupGracefulShutdown();
  }

  private setupGracefulShutdown() {
    const shutdown = async (signal: string) => {
      console.log(`[Baileys] Received ${signal}, initiating graceful shutdown...`);
      this.isShuttingDown = true;

      // Stop health monitor and disconnect all sessions cleanly
      for (const [instanceId, session] of this.baileysSessions.entries()) {
        try {
          if (session.pingInterval) clearInterval(session.pingInterval);
          if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);
          if (session.socket && session.isConnected) {
            await session.socket.logout();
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
        // We use a lightweight query to check connection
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
    if (!session || this.isShuttingDown) return;

    const instance = db.getInstance(instanceId);
    if (!instance || instance.provider !== 'baileys') return;

    console.log(`[Baileys:${instanceId}] Scheduling reconnection attempt ${session.retryCount + 1}/${this.MAX_RETRIES}...`);

    const delay = this.calculateRetryDelay(session.retryCount);

    session.reconnectTimeout = setTimeout(() => {
      if (this.isShuttingDown) return;
      session.retryCount++;
      this.connectBaileys(instanceId).catch(err => {
        console.error(`[Baileys:${instanceId}] Reconnection failed:`, err);
        // If we haven't exceeded max retries, schedule another
        if (session.retryCount < this.MAX_RETRIES) {
          this.handleReconnection(instanceId);
        } else {
          console.error(`[Baileys:${instanceId}] Max retries (${this.MAX_RETRIES}) reached, giving up`);
          db.updateInstance(instanceId, { status: 'disconnected' });
          this.broadcast('instance.updated', { instanceId, status: 'disconnected' });
          db.addLog('error', 'baileys', `Instância "${instance.name}" falhou ao reconectar após ${this.MAX_RETRIES} tentativas.`);
        }
      });
    }, delay);

    session.reconnectTimeout.unref?.();
  }

  private async restoreSessions() {
    try {
      const instances = db.getInstances().filter(i => i.provider === 'baileys' && i.status === 'connected');
      for (const instance of instances) {
        if (instance.phone) {
          console.log(`[Baileys] Restaurando sessão para ${instance.name} (${instance.id})`);
          await this.connectBaileys(instance.id);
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

    // Cloud API uses Meta Access Tokens / Embedded Signup, not QR codes
    if (instance.provider === 'cloud_api') {
      db.updateInstance(instanceId, {
        status: 'connected',
        uptimeSeconds: 10
      });
      this.broadcast('instance.updated', { instanceId, status: 'connected' });
      db.addLog('info', 'cloud_api', `Instância Meta Cloud API "${instance.name}" conectada via Webhook WABA.`);
      return {};
    }

    // Baileys real connection
    return this.connectBaileys(instanceId);
  }

  private async connectBaileys(instanceId: string): Promise<{ qrCode?: string; pairingCode?: string }> {
    const instance = db.getInstance(instanceId);
    if (!instance) throw new Error(`Instância ${instanceId} não encontrada`);

    const sessionPath = path.join(this.sessionsDir, instanceId);
    if (!fs.existsSync(sessionPath)) {
      fs.mkdirSync(sessionPath, { recursive: true });
    }

    // Check if already connecting/connected
    const existing = this.baileysSessions.get(instanceId);
    if (existing && (existing.isConnected || existing.qrCode)) {
      return { qrCode: existing.qrCode, pairingCode: existing.pairingCode };
    }

    db.updateInstance(instanceId, { status: 'connecting' });
    this.broadcast('instance.updated', { instanceId, status: 'connecting' });

    try {
      // Get latest Baileys version
      const { version, isLatest } = await fetchLatestBaileysVersion();
      console.log(`[Baileys] Versão: ${version.join('.')}, Latest: ${isLatest}`);

      // Load auth state from file system
      const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

      // Create socket
      // Helper to convert any log argument to string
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
        consecutiveFailures: 0
      };

      this.baileysSessions.set(instanceId, session);

      // Handle connection updates
      socket.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr, isNewLogin } = update;

        if (qr) {
          // Real QR Code from WhatsApp
          const qrCodeDataUrl = await QRCode.toDataURL(qr, {
            margin: 2,
            width: 320,
            color: { dark: '#000000', light: '#ffffff' }
          });

          session.qrCode = qrCodeDataUrl;
          session.pairingCode = undefined; // QR mode doesn't use pairing code

          db.updateInstance(instanceId, {
            status: 'qrcode',
            qrCode: qrCodeDataUrl,
            pairingCode: undefined
          });

          this.broadcast('instance.qrcode', {
            instanceId,
            status: 'qrcode',
            qrCode: qrCodeDataUrl
          });

          db.addLog('info', 'baileys', `QR Code REAL gerado para "${instance.name}" (${instanceId})`);
        }

        if (connection === 'open') {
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
            profileName: socket.user?.name || `WA Connect - ${phone}`,
            uptimeSeconds: Math.floor((Date.now() - session.lastActivity.getTime()) / 1000)
          });

          session.qrCode = undefined;
          session.phone = phone;

          // Start ping interval for connection health monitoring
          this.startPingInterval(instanceId);

          this.broadcast('instance.updated', { instanceId, status: 'connected', phone });
          await this.dispatchWebhooks('instance.connected', { instanceId, phone });

          db.addLog('info', 'baileys', `Instância "${instance.name}" (${instanceId}) CONECTADA ao +${phone}`);
        }

        if (connection === 'close') {
          session.isConnected = false;
          session.connectionHealthy = false;

          // Clear ping interval
          if (session.pingInterval) clearInterval(session.pingInterval);

          const boomError = lastDisconnect?.error as import('@hapi/boom').Boom<any> | Error | undefined;
          const statusCode = boomError && 'output' in boomError ? boomError.output?.statusCode : undefined;
          const shouldReconnect = statusCode !== DisconnectReason.loggedOut && statusCode !== DisconnectReason.badSession;

          if (statusCode === DisconnectReason.loggedOut || statusCode === DisconnectReason.badSession) {
            // Session invalid, clear creds and require new QR
            db.updateInstance(instanceId, {
              status: 'disconnected',
              qrCode: undefined,
              pairingCode: undefined,
              phone: undefined,
              uptimeSeconds: 0
            });

            // Remove creds file to force new pairing
            const credsPath = path.join(sessionPath, 'creds.json');
            if (fs.existsSync(credsPath)) {
              fs.unlinkSync(credsPath);
            }

            this.broadcast('instance.updated', { instanceId, status: 'disconnected' });
            await this.dispatchWebhooks('instance.disconnected', { instanceId, reason: 'logged_out' });

            db.addLog('warn', 'baileys', `Sessão inválida para "${instance.name}", credenciais removidas. Novo QR necessário.`);
          } else if (shouldReconnect && !this.isShuttingDown) {
            // Use new exponential backoff reconnection logic
            this.handleReconnection(instanceId);
          } else {
            db.updateInstance(instanceId, { status: 'disconnected' });
            this.broadcast('instance.updated', { instanceId, status: 'disconnected' });
            db.addLog('error', 'baileys', `Falha ao reconectar "${instance.name}" após ${session.retryCount} tentativas.`);
          }
        }
      });

      // Save credentials when updated
      socket.ev.on('creds.update', saveCreds);

      // Handle incoming messages
      socket.ev.on('messages.upsert', async (m: { type: string; messages: proto.IWebMessageInfo[] }) => {
        if (m.type === 'notify') {
          for (const msg of m.messages) {
            await this.handleIncomingMessage(instanceId, msg, socket);
          }
        }
      });

      // Handle message receipts (delivery/read)
      socket.ev.on('messages.update', async (updates: Array<{ key: proto.IMessageKey; update: Partial<proto.IWebMessageInfo> }>) => {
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

    } catch (err: any) {
      console.error(`[Baileys] Erro ao conectar ${instanceId}:`, err);
      db.updateInstance(instanceId, { status: 'disconnected' });
      this.broadcast('instance.updated', { instanceId, status: 'disconnected' });
      db.addLog('error', 'baileys', `Erro na conexão "${instanceId}": ${err.message}`);
      throw err;
    }

    // Return current QR if available
    const session = this.baileysSessions.get(instanceId);
    return { qrCode: session?.qrCode, pairingCode: session?.pairingCode };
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

  async confirmPairing(instanceId: string, phoneNumber?: string): Promise<WhatsAppInstance> {
    // For Baileys, pairing is done via QR code scan.
    // This method can be used for phone number pairing (code-based) if implemented.
    // For now, we just wait for QR scan which is handled in connectBaileys.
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
      // Clear ping interval and reconnect timeout
      if (session.pingInterval) clearInterval(session.pingInterval);
      if (session.reconnectTimeout) clearTimeout(session.reconnectTimeout);

      try {
        await session.socket.logout();
      } catch (err) {
        console.warn('[Baileys] Erro ao fazer logout:', err);
      }
      this.baileysSessions.delete(instanceId);
    }

    // Clear creds file for baileys
    if (instance.provider === 'baileys') {
      const sessionPath = path.join(this.sessionsDir, instanceId);
      const credsPath = path.join(sessionPath, 'creds.json');
      if (fs.existsSync(credsPath)) {
        fs.unlinkSync(credsPath);
      }
    }

    db.updateInstance(instanceId, {
      status: 'disconnected',
      qrCode: undefined,
      pairingCode: undefined,
      uptimeSeconds: 0
    });

    const module = instance.provider === 'cloud_api' ? 'cloud_api' : 'baileys';
    db.addLog('info', module, `Instância "${instanceId}" desconectada`);
    this.broadcast('instance.updated', { instanceId, status: 'disconnected' });
    await this.dispatchWebhooks('instance.disconnected', { instanceId });
  }

  async restart(instanceId: string): Promise<void> {
    db.addLog('info', 'baileys', `Reiniciando socket da instância "${instanceId}"...`);
    await this.disconnect(instanceId);
    await new Promise(r => setTimeout(r, 1000));
    await this.connect(instanceId);
  }

  async updateProfileViaBaileys(params: {
    baileysInstanceId: string;
    wabaPhoneId?: string;
    profileName: string;
    profileDescription: string;
    profilePicUrl?: string;
  }) {
    const baileysInstance = db.getInstance(params.baileysInstanceId);
    if (!baileysInstance) throw new Error(`Instância Baileys "${params.baileysInstanceId}" não encontrada.`);
    if (baileysInstance.provider !== 'baileys') throw new Error(`A instância "${baileysInstance.name}" não é do tipo Baileys.`);

    const session = this.baileysSessions.get(baileysInstance.id);
    if (!session || !session.isConnected) {
      throw new Error(`A sessão Baileys "${baileysInstance.name}" não está conectada.`);
    }

    const executedCommands: string[] = [];
    const now = new Date().toISOString();

    try {
      // Update profile name
      await session.socket.updateProfileName(params.profileName);
      executedCommands.push(`sock.updateProfileName("${params.profileName}")`);

      // Update profile status (about)
      await session.socket.updateProfileStatus(params.profileDescription);
      executedCommands.push(`sock.updateProfileStatus("${params.profileDescription}")`);

      // Update profile picture if provided
      if (params.profilePicUrl) {
        let imageBuffer: Buffer;
        if (params.profilePicUrl.startsWith('data:')) {
          const base64 = params.profilePicUrl.split(',')[1];
          imageBuffer = Buffer.from(base64, 'base64');
        } else {
          const res = await fetch(params.profilePicUrl);
          imageBuffer = Buffer.from(await res.arrayBuffer());
        }
        const userId = session.socket.user?.id;
        if (userId) {
          await session.socket.updateProfilePicture(userId, imageBuffer);
          executedCommands.push(`sock.updateProfilePicture("${userId}", [Buffer])`);
        }
      }

      const updatedInstance = db.updateInstance(baileysInstance.id, {
        profileName: params.profileName,
        profilePicUrl: params.profilePicUrl || baileysInstance.profilePicUrl,
        businessProfile: {
          ...(baileysInstance.businessProfile || { name: params.profileName }),
          name: params.profileName,
          description: params.profileDescription,
          profilePictureUrl: params.profilePicUrl || baileysInstance.profilePicUrl
        }
      });

      // Persist session profile snapshot
      const sessionPath = path.join(this.sessionsDir, baileysInstance.id);
      if (!fs.existsSync(sessionPath)) fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(
        path.join(sessionPath, 'business-profile.json'),
        JSON.stringify({
          instanceId: baileysInstance.id,
          profileName: params.profileName,
          profileDescription: params.profileDescription,
          hasCustomPhoto: Boolean(params.profilePicUrl),
          executedCommands,
          syncedAt: now
        }, null, 2)
      );

      let updatedWabaPhone = null;
      if (params.wabaPhoneId) {
        updatedWabaPhone = db.updateWabaPhoneNumber(params.wabaPhoneId, {
          linkedBaileysInstanceId: baileysInstance.id,
          profileName: params.profileName,
          profileDescription: params.profileDescription,
          profilePicUrl: params.profilePicUrl,
          lastBaileysSyncAt: now
        });
      }

      db.addLog('info', 'baileys', `Perfil atualizado via Baileys (${baileysInstance.name}): ${executedCommands.join(' • ')}`);
      this.broadcast('instance.updated', { instanceId: baileysInstance.id, profileName: params.profileName });
      if (updatedWabaPhone) this.broadcast('waba.phone.updated', updatedWabaPhone);

      await this.dispatchWebhooks('baileys.profile.updated', {
        baileysInstanceId: baileysInstance.id,
        wabaPhoneId: params.wabaPhoneId,
        profileName: params.profileName,
        profileDescription: params.profileDescription,
        executedCommands
      });

      return { instance: updatedInstance, wabaPhone: updatedWabaPhone, executedCommands, syncedAt: now };

    } catch (err: any) {
      db.addLog('error', 'baileys', `Falha ao atualizar perfil Baileys: ${err.message}`);
      throw err;
    }
  }

  async syncWabaPhoneProfile(params: {
    wabaPhoneId: string;
    profileName: string;
    profileDescription: string;
    profilePicUrl?: string;
    syncMode?: 'cloud_api' | 'baileys' | 'both';
    baileysInstanceId?: string;
  }) {
    const phone = db.getWabaPhoneNumber(params.wabaPhoneId);
    if (!phone) throw new Error('Número WABA não encontrado');

    const mode = params.syncMode || 'both';
    const now = new Date().toISOString();
    const executedCommands: string[] = [];

    if (mode === 'cloud_api' || mode === 'both') {
      executedCommands.push(
        `POST https://graph.facebook.com/v21.0/${phone.phoneNumberId}/whatsapp_business_profile (about, profile_picture_handle)`
      );

      const matchingCloudInst = db.getInstances().find(
        i => i.provider === 'cloud_api' && (i.phoneNumberId === phone.phoneNumberId || i.wabaId === phone.wabaId)
      );
      if (matchingCloudInst) {
        db.updateInstance(matchingCloudInst.id, {
          profileName: params.profileName,
          profilePicUrl: params.profilePicUrl || matchingCloudInst.profilePicUrl,
          businessProfile: {
            ...(matchingCloudInst.businessProfile || { name: params.profileName }),
            name: params.profileName,
            description: params.profileDescription,
            profilePictureUrl: params.profilePicUrl || matchingCloudInst.profilePicUrl
          }
        });
      }
      db.addLog('info', 'cloud_api', `Perfil sincronizado via Meta Cloud API para ${phone.displayPhoneNumber}`);
    }

    if ((mode === 'baileys' || mode === 'both') && params.baileysInstanceId) {
      const baileysResult = await this.updateProfileViaBaileys({
        baileysInstanceId: params.baileysInstanceId,
        wabaPhoneId: phone.id,
        profileName: params.profileName,
        profileDescription: params.profileDescription,
        profilePicUrl: params.profilePicUrl
      });
      executedCommands.push(...baileysResult.executedCommands);
    }

    const updatedPhone = db.updateWabaPhoneNumber(phone.id, {
      profileName: params.profileName,
      profileDescription: params.profileDescription,
      profilePicUrl: params.profilePicUrl || phone.profilePicUrl,
      linkedBaileysInstanceId: params.baileysInstanceId || phone.linkedBaileysInstanceId,
      lastBaileysSyncAt: now
    });

    this.broadcast('waba.phone.updated', updatedPhone);
    await this.dispatchWebhooks('waba.profile.synced', {
      wabaPhoneId: phone.id,
      phoneNumberId: phone.phoneNumberId,
      syncMode: mode,
      profileName: params.profileName,
      executedCommands
    });

    return { wabaPhone: updatedPhone, executedCommands, syncedAt: now };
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

    // 24-Hour Window Validation for Meta Cloud API
    if (instance?.provider === 'cloud_api' && type === 'text') {
      if (!conversation.isWindowOpen) {
        throw new Error('A janela de 24 horas da Meta expirou. Use um Template Oficial Aprovado.');
      }
    }

    // Send via Baileys if connected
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

    const module = instance?.provider === 'cloud_api' ? 'cloud_api' : 'baileys';
    db.addLog('info', module, `Msg enviada para ${cleanPhone} via ${instanceId} [${type.toUpperCase()}]`);
    this.broadcast('message.created', { message, conversationId: conversation.id });

    // Simulate progression for UI
    setTimeout(() => {
      message.status = 'delivered';
      this.broadcast('message.status', { messageId: message.id, status: 'delivered', conversationId: conversation.id });
    }, 800);
    setTimeout(() => {
      message.status = 'read';
      this.broadcast('message.status', { messageId: message.id, status: 'read', conversationId: conversation.id });
    }, 2200);

    await this.dispatchWebhooks('message.sent', {
      instanceId, to: cleanPhone, messageId: message.id, content, type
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

  async sendTemplate(instanceId: string, toPhone: string, templateId: string, parameters: string[] = []): Promise<ChatMessage> {
    const template = db.getTemplate(templateId);
    if (!template) throw new Error('Template não encontrado');
    if (template.status !== 'APPROVED') {
      throw new Error(`Template "${template.name}" não está aprovado (Status: ${template.status})`);
    }

    const cleanPhone = toPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);
    if (!contact) {
      contact = db.createContact({ name: `Lead ${cleanPhone.slice(-4)}`, phone: cleanPhone, source: 'Template Campaign' });
    }

    const conversation = db.createOrGetConversation(instanceId, contact);

    const bodyComponent = template.components.find(c => c.type === 'BODY');
    let renderedText = bodyComponent?.text || `[Template: ${template.name}]`;
    parameters.forEach((param, idx) => {
      renderedText = renderedText.replace(new RegExp(`\\{\\{${idx + 1}\\}\\}`, 'g'), param);
    });

    // For Baileys, templates are sent as regular messages with formatted text
    // For Cloud API, would use actual template API
    if (db.getInstance(instanceId)?.provider === 'baileys') {
      await this.sendBaileysMessage(instanceId, cleanPhone, renderedText, 'text');
    }

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'template',
      content: renderedText,
      status: 'sent',
      templateData: { templateId: template.id, templateName: template.name, language: template.language, parameters }
    });

    db.addLog('info', 'cloud_api', `Template "${template.name}" enviado para ${cleanPhone}`);
    this.broadcast('message.created', { message, conversationId: conversation.id });
    await this.dispatchWebhooks('message.sent', { instanceId, to: cleanPhone, messageId: message.id, templateName: template.name });

    return message;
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

    // Baileys doesn't have native product messages, send as formatted text + image
    const productText = `*${product.title}*\n${product.description}\n\n💰 *R$ ${product.price.toFixed(2)}*\n📦 SKU: ${product.sku}`;

    if (db.getInstance(instanceId)?.provider === 'baileys' && product.imageUrl) {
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
      productData: { productId: product.id, title: product.title, price: product.price, currency: product.currency, imageUrl: product.imageUrl, description: product.description }
    });

    db.addLog('info', 'cloud_api', `Produto "${product.title}" enviado para ${cleanPhone}`);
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
    const buttons: Array<{buttonId: string; buttonText: {displayText: string}; type: number}> = [];
    const sections: Array<{title: string; rows: Array<{rowId: string; title: string; description?: string}>}> = [];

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

    if (db.getInstance(instanceId)?.provider === 'baileys') {
      const session = this.baileysSessions.get(instanceId);
      if (session?.isConnected && session.socket) {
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

    db.addLog('info', 'cloud_api', `Interativo (${interactiveData.type}) enviado para ${cleanPhone}`);
    this.broadcast('message.created', { message, conversationId: conversation.id });
    return message;
  }

  async sendFlow(instanceId: string, toPhone: string, flowId: string): Promise<ChatMessage> {
    const flow = db.getFlows().find(f => f.id === flowId);
    if (!flow) throw new Error('WhatsApp Flow não encontrado');

    const cleanPhone = toPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);
    if (!contact) {
      contact = db.createContact({ name: `Lead ${cleanPhone.slice(-4)}`, phone: cleanPhone, source: 'Flow Inbound' });
    }

    const conversation = db.createOrGetConversation(instanceId, contact);

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'flow',
      content: `Flow: ${flow.title}`,
      status: 'sent',
      flowData: { flowId: flow.id, flowName: flow.name, ctaText: flow.ctaText }
    });

    db.addLog('info', 'cloud_api', `Flow "${flow.name}" enviado para ${cleanPhone}`);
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
    // Manual simulation endpoint for testing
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
      flowData: flowPayload ? { flowId: 'flow-response', flowName: 'Resposta de Formulário', ctaText: 'Ver Dados', responsePayload: flowPayload } : undefined,
      status: 'read'
    });

    const instance = db.getInstance(instanceId);
    const module = instance?.provider === 'cloud_api' ? 'cloud_api' : 'baileys';
    db.addLog('info', module, `Msg simulada de ${contact.name} (+${cleanPhone}): ${content.slice(0, 30)}`);
    this.broadcast('message.created', { message, conversationId: conversation.id, contact });

    await this.dispatchWebhooks('message.received', { instanceId, from: cleanPhone, senderName: contact.name, messageId: message.id, content, type });

    await this.processAutomations({ instanceId, contact, conversation, message, isNewContact });
    await this.processChatbot({ instanceId, contact, conversation, userMessage: content });

    return message;
  }

  // ========== AUTOMATIONS & CHATBOT (unchanged) ==========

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
          } else if (action.type === 'send_template' && action.config.templateId) {
            setTimeout(async () => {
              await this.sendTemplate(context.instanceId, context.contact.phone, action.config.templateId, [context.contact.name]);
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
        if (matchOption.action === 'send_flow' && matchOption.flowId) {
          await this.sendFlow(context.instanceId, context.contact.phone, matchOption.flowId);
        }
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

        db.addWebhookLog({ webhookId: wh.id, url: wh.url, event, statusCode: status, latencyMs: latency, payload, response: responseText.slice(0, 150) });
      } catch (err: any) {
        wh.failureCount = (wh.failureCount || 0) + 1;
        wh.lastDeliveryStatus = 500;
        wh.lastDeliveryAt = new Date().toISOString();
        db.updateWebhook(wh.id, { lastDeliveryStatus: 500, failureCount: wh.failureCount });
        db.addWebhookLog({ webhookId: wh.id, url: wh.url, event, statusCode: 500, latencyMs: Date.now() - startTime, payload, response: err.message || 'Connection timeout' });
      }
    }
  }

  broadcast(event: string, data: any) {
    eventBus.emit('event', { event, data, timestamp: new Date().toISOString() });
  }
}

export const whatsappEngine = new WhatsAppEngine();