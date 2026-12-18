import type { EventEmitter } from 'events';
import type {
  AnyMessageContent,
  AuthenticationState,
  BaileysEventMap,
  ConnectionState,
  WAMessage,
  WAMessageKey,
  proto
} from '@whiskeysockets/baileys';
import type {
  ChatMessage,
  InstanceStatus,
  MessageStatus,
  MessageType
} from '../../types';

export interface BaileysLogger {
  level: string;
  child(obj: Record<string, unknown>): BaileysLogger;
  trace(obj: unknown, msg?: string): void;
  debug(obj: unknown, msg?: string): void;
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

export type PartialConnectionUpdate = Partial<ConnectionState>;

export interface BaileysSocketAdapter {
  readonly user?: {
    id?: string;
    name?: string;
    lid?: string;
  };
  readonly ws?: {
    isOpen?: boolean;
    once?: (event: string, listener: (...args: unknown[]) => void) => void;
    off?: (event: string, listener: (...args: unknown[]) => void) => void;
  };
  readonly ev: {
    process(handler: (events: Partial<BaileysEventMap>) => Promise<void> | void): () => void;
  };
  requestPairingCode(phoneNumber: string, customPairingCode?: string): Promise<string>;
  sendMessage(
    jid: string,
    content: AnyMessageContent,
    options?: Record<string, unknown>
  ): Promise<WAMessage | undefined>;
  sendPresenceUpdate?: (type: string, toJid?: string) => Promise<void>;
  waitForSocketOpen?: () => Promise<void>;
  logout(msg?: string): Promise<void>;
  end(error?: Error): Promise<void> | void;
}

export interface BaileysSocketFactoryParams {
  instanceId: string;
  attemptId: number;
  auth: AuthenticationState;
  logger: BaileysLogger;
  getMessage: (key: WAMessageKey) => Promise<proto.IMessage | undefined>;
}

export type BaileysSocketFactory = (
  params: BaileysSocketFactoryParams
) => Promise<BaileysSocketAdapter> | BaileysSocketAdapter;

export interface InstanceStateSnapshot {
  instanceId: string;
  attemptId: number;
  status: InstanceStatus;
  phone?: string;
  whatsappJid?: string;
  profileName?: string;
  qrCode?: string;
  qrExpiresAt?: string;
  pairingCode?: string;
  pairingMethod?: 'qr' | 'pairing_code';
  lastConnectedAt?: string;
  failureReason?: string;
  errorCode?: string;
  reconnectAttempt: number;
  hasRegisteredCredentials: boolean;
  updatedAt: string;
}

export interface WhatsAppOutboundMessageInput {
  instanceId: string;
  to: string;
  type: MessageType;
  text?: string;
  mediaUrl?: string;
  fileName?: string;
  campaignId?: string;
  interactiveData?: ChatMessage['interactiveData'];
  productData?: ChatMessage['productData'];
}

export interface WhatsAppSendResult {
  message: ChatMessage;
  providerMessageId?: string;
  providerJid: string;
}

export interface WhatsAppInboundMessageEvent {
  instanceId: string;
  providerMessageId?: string;
  chatJid: string;
  senderPhone?: string;
  displayPhone: string;
  pushName?: string;
  content: string;
  type: MessageType;
  mediaUrl?: string;
  fileName?: string;
  timestamp: string;
  rawKey: WAMessageKey;
}

export interface DeliveryReceiptEvent {
  instanceId: string;
  messageId?: string;
  providerMessageId?: string;
  providerJid?: string;
  status: MessageStatus;
  deliveryError?: string;
  deliveredAt?: string;
  readAt?: string;
  campaignId?: string;
}

export interface LidMappingEvent {
  instanceId: string;
  lid: string;
  pn: string;
}

export interface ProviderLogEvent {
  instanceId?: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  details?: Record<string, unknown>;
  timestamp: string;
}

export interface WhatsAppProviderEventMap {
  'instance.state': InstanceStateSnapshot;
  'message.inbound': WhatsAppInboundMessageEvent;
  'message.status': DeliveryReceiptEvent;
  'lid.mapped': LidMappingEvent;
  log: ProviderLogEvent;
}

export interface OutboundMessageRecordStore {
  createPendingMessage(input: {
    id: string;
    instanceId: string;
    to: string;
    providerJid: string;
    type: MessageType;
    content: string;
    mediaUrl?: string;
    fileName?: string;
    campaignId?: string;
    interactiveData?: ChatMessage['interactiveData'];
    productData?: ChatMessage['productData'];
  }): ChatMessage;
  updateMessageById(id: string, updates: Partial<ChatMessage>): ChatMessage | null;
  updateMessageByProviderKey(params: {
    instanceId: string;
    providerMessageId: string;
    providerJid?: string;
    alternativeJids?: string[];
    updates: Partial<ChatMessage>;
  }): ChatMessage | null;
  findMessageByProviderKey(params: {
    instanceId: string;
    providerMessageId: string;
    providerJid?: string;
    alternativeJids?: string[];
  }): ChatMessage | null;
}

export interface ProviderMessagePersistence {
  saveProviderMessage(params: {
    instanceId: string;
    providerMessageId: string;
    remoteJid: string;
    fromMe: boolean;
    rawMessage: proto.IMessage;
  }): void;
  getProviderMessage(
    instanceId: string,
    key: { id?: string | null; remoteJid?: string | null; fromMe?: boolean | null }
  ): proto.IMessage | undefined;
}

export interface ConnectionAttemptResult {
  instanceId: string;
  attemptId: number;
  status: InstanceStatus;
}

export interface PairingCodeResult {
  instanceId: string;
  attemptId: number;
  pairingCode: string;
  status: InstanceStatus;
}

export interface ReconnectionPolicyConfig {
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxAttempts?: number;
  jitterRatio?: number;
}

export interface WhatsAppDiagnosticsSummary {
  activeSockets: number;
  connectedInstances: number;
  connectingInstances: number;
  reconnectingInstances: number;
  instances: Array<{
    instanceId: string;
    status: InstanceStatus;
    attemptId: number;
    reconnectAttempt: number;
    phone?: string;
    whatsappJid?: string;
    hasRegisteredCredentials: boolean;
    errorCode?: string;
    failureReason?: string;
  }>;
}

export interface IWhatsAppProvider extends EventEmitter {
  start(): Promise<void>;
  stop(): Promise<void>;
  connect(instanceId: string): Promise<ConnectionAttemptResult>;
  requestPairingCode(instanceId: string, phoneNumber: string): Promise<PairingCodeResult>;
  disconnect(instanceId: string): Promise<void>;
  restart(instanceId: string): Promise<ConnectionAttemptResult>;
  removeInstance(instanceId: string): Promise<void>;
  sendMessage(input: WhatsAppOutboundMessageInput): Promise<WhatsAppSendResult>;
  getInstanceState(instanceId: string): InstanceStateSnapshot;
  getAllInstanceStates(): InstanceStateSnapshot[];
  getActiveSessionCount(): number;
  getDiagnostics(): WhatsAppDiagnosticsSummary;
  isConnected(instanceId: string): boolean;
  on<K extends keyof WhatsAppProviderEventMap>(
    event: K,
    listener: (payload: WhatsAppProviderEventMap[K]) => void
  ): this;
  off<K extends keyof WhatsAppProviderEventMap>(
    event: K,
    listener: (payload: WhatsAppProviderEventMap[K]) => void
  ): this;
}
