export type UserRole = 'admin' | 'operator' | 'viewer';

export type InstanceStatus =
  | 'disconnected'
  | 'connecting'
  | 'qr_ready'
  | 'connected'
  | 'reconnecting'
  | 'logged_out'
  | 'error';

export type MessageDirection = 'inbound' | 'outbound';

export type MessageType = 'text' | 'image' | 'video' | 'audio' | 'document';

export type MessageState =
  | 'queued'
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed';

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface UserDTO {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface AuthSessionDTO {
  token: string;
  expiresAt: string;
  user: UserDTO;
}

export interface SetupStatusDTO {
  needsInitialAdmin: boolean;
}

export interface InstanceDTO {
  id: string;
  name: string;
  ownerUserId: string | null;
  status: InstanceStatus;
  phoneNumber: string | null;
  jid: string | null;
  lid: string | null;
  pushName: string | null;
  qrCode: string | null;
  qrUpdatedAt: string | null;
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  lastDisconnectCode: number | null;
  lastError: string | null;
  reconnectAttempts: number;
  shouldAutoReconnect: boolean;
  hasStoredCreds: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InstanceAccessDTO {
  instanceId: string;
  userId: string;
  userName: string;
  userEmail: string;
  userRole: UserRole;
  permission: 'manage' | 'send' | 'read';
  createdAt: string;
}

export interface ContactDTO {
  id: string;
  instanceId: string;
  canonicalJid: string;
  pnJid: string | null;
  lidJid: string | null;
  phoneNumber: string | null;
  displayName: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationDTO {
  id: string;
  instanceId: string;
  instanceName: string;
  contactId: string;
  remoteJid: string;
  contactName: string;
  contactPhone: string | null;
  pnJid: string | null;
  lidJid: string | null;
  lastMessageId: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MediaFileDTO {
  id: string;
  instanceId: string;
  messageId: string | null;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
}

export interface MessageDTO {
  id: string;
  instanceId: string;
  conversationId: string;
  contactId: string;
  providerMessageId: string | null;
  remoteJid: string;
  direction: MessageDirection;
  messageType: MessageType;
  body: string;
  mediaId: string | null;
  media: MediaFileDTO | null;
  state: MessageState;
  failureReason: string | null;
  rawStatusCode: number | null;
  providerTimestamp: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessageStateTransitionDTO {
  id: string;
  internalMessageId: string;
  providerMessageId: string | null;
  instanceId: string;
  recipient: string;
  timestamp: string;
  eventReceived: string;
  previousState: MessageState | null;
  newState: MessageState;
  failureReason: string | null;
  createdAt: string;
}

export interface SystemLogDTO {
  id: string;
  level: LogLevel;
  domain: string;
  instanceId: string | null;
  message: string;
  context: Record<string, unknown> | null;
  createdAt: string;
}

export interface AuditLogDTO {
  id: string;
  actorUserId: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface MetricsReportDTO {
  generatedAt: string;
  instances: {
    total: number;
    connected: number;
    connecting: number;
    qrReady: number;
    reconnecting: number;
    disconnected: number;
    loggedOut: number;
    error: number;
  };
  conversations: {
    total: number;
    unreadTotal: number;
  };
  contacts: {
    total: number;
  };
  messages: {
    total: number;
    inbound: number;
    outbound: number;
    byState: Record<MessageState, number>;
  };
  transitions: {
    total: number;
    last24h: number;
  };
  recentTransitions: MessageStateTransitionDTO[];
}

export interface HealthReportDTO {
  status: 'healthy' | 'degraded';
  timestamp: string;
  uptimeSeconds: number;
  database: {
    ok: boolean;
    integrity: string;
    path: string;
  };
  storage: {
    ok: boolean;
    rootDir: string;
  };
  runtime: {
    nodeVersion: string;
    memoryRssBytes: number;
    activeWsClients: number;
    activeSockets: number;
  };
}

export interface BackupRecordDTO {
  id: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  createdByUserId: string | null;
  createdAt: string;
  verifiedAt: string | null;
}

export type WsServerEvent =
  | { type: 'auth.ok'; userId: string }
  | { type: 'auth.error'; error: string }
  | { type: 'instance.updated'; instance: InstanceDTO }
  | { type: 'instance.deleted'; instanceId: string }
  | { type: 'conversation.updated'; conversation: ConversationDTO }
  | { type: 'message.created'; message: MessageDTO }
  | { type: 'message.updated'; message: MessageDTO }
  | { type: 'message.transition'; transition: MessageStateTransitionDTO }
  | { type: 'contact.updated'; contact: ContactDTO }
  | { type: 'log.created'; log: SystemLogDTO };
