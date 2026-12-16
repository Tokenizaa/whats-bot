export type WhatsAppProviderType = 'baileys' | 'cloud_api';
export type InstanceStatus = 'connected' | 'connecting' | 'qrcode' | 'disconnected';
export type PhoneQualityRating = 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
export type MessagingLimitTier = 'TIER_50' | 'TIER_1K' | 'TIER_10K' | 'TIER_100K' | 'UNLIMITED';

export interface BusinessProfile {
  name: string;
  description?: string;
  category?: string;
  address?: string;
  email?: string;
  website?: string;
  businessHours?: string;
  profilePictureUrl?: string;
}

export interface WhatsAppInstance {
  id: string;
  name: string;
  provider: WhatsAppProviderType;
  phone?: string;
  status: InstanceStatus;
  qrCode?: string;
  pairingCode?: string;
  profileName?: string;
  profilePicUrl?: string;
  batteryLevel?: number;
  uptimeSeconds: number;
  createdAt: string;
  updatedAt: string;
  messagesSent: number;
  messagesReceived: number;
  // Cloud API specific fields
  wabaId?: string;
  phoneNumberId?: string;
  businessAccountId?: string;
  accessTokenMasked?: string;
  qualityRating?: PhoneQualityRating;
  messagingLimit?: MessagingLimitTier;
  verifiedName?: string;
  isOfficialVerified?: boolean;
  businessProfile?: BusinessProfile;
}

export type MessageType = 
  | 'text' 
  | 'image' 
  | 'video' 
  | 'audio' 
  | 'document' 
  | 'location'
  | 'interactive'
  | 'template'
  | 'product'
  | 'flow';

export type MessageStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'failed';

export interface InteractiveButton {
  id: string;
  title: string;
  type: 'reply' | 'url' | 'call';
  url?: string;
  phone?: string;
}

export interface InteractiveListSection {
  title: string;
  rows: {
    id: string;
    title: string;
    description?: string;
  }[];
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  instanceId: string;
  fromMe: boolean;
  senderName?: string;
  senderPhone: string;
  type: MessageType;
  content: string;
  mediaUrl?: string;
  fileName?: string;
  fileSize?: string;
  status: MessageStatus;
  timestamp: string;
  quotedMessageId?: string;
  // Meta Cloud API Rich Payloads
  interactiveData?: {
    type: 'buttons' | 'list' | 'cta_url';
    header?: string;
    footer?: string;
    buttons?: InteractiveButton[];
    sections?: InteractiveListSection[];
  };
  templateData?: {
    templateId: string;
    templateName: string;
    language: string;
    parameters: string[];
  };
  productData?: {
    productId: string;
    title: string;
    price: number;
    currency: string;
    imageUrl?: string;
    description?: string;
  };
  flowData?: {
    flowId: string;
    flowName: string;
    ctaText: string;
    responsePayload?: Record<string, any>;
  };
}

export interface Contact {
  id: string;
  name: string;
  phone: string;
  email?: string;
  company?: string;
  avatar?: string;
  tags: string[];
  notes?: string;
  source: string;
  assignedAgentId?: string;
  optInStatus: 'OPT_IN' | 'OPT_OUT' | 'PENDING';
  optInDate?: string;
  optInSource?: string;
  createdAt: string;
  lastInteractionAt: string;
}

export interface Conversation {
  id: string;
  instanceId: string;
  contactId: string;
  contactName: string;
  contactPhone: string;
  contactAvatar?: string;
  lastMessage?: string;
  lastMessageTimestamp?: string;
  unreadCount: number;
  status: 'open' | 'pending' | 'closed';
  assignedAgentId?: string;
  assignedAgentName?: string;
  isFavorite?: boolean;
  isArchived?: boolean;
  tags: string[];
  // Meta Cloud API 24h Window
  lastCustomerMessageAt?: string;
  windowExpiresAt?: string;
  isWindowOpen: boolean;
}

export type LeadPriority = 'low' | 'medium' | 'high';

export interface Lead {
  id: string;
  title: string;
  contactId: string;
  contactName: string;
  contactPhone: string;
  contactEmail?: string;
  company?: string;
  stageId: string;
  pipelineId: string;
  value: number; // in BRL
  priority: LeadPriority;
  assignedAgentId: string;
  assignedAgentName: string;
  returnDate?: string;
  tags: string[];
  notes?: string;
  productId?: string;
  productName?: string;
  createdAt: string;
  updatedAt: string;
  lastInteractionAt: string;
}

export interface PipelineStage {
  id: string;
  title: string;
  color: string;
  order: number;
}

export interface Pipeline {
  id: string;
  name: string;
  isDefault: boolean;
  stages: PipelineStage[];
}

export type AutomationTrigger = 
  | 'message_received'
  | 'keyword_matched'
  | 'contact_created'
  | 'lead_created'
  | 'lead_stage_changed'
  | 'no_response_timeout'
  | 'webhook_received'
  | 'flow_completed';

export type AutomationAction = 
  | 'send_message'
  | 'send_template'
  | 'send_interactive'
  | 'add_tag'
  | 'create_lead'
  | 'move_lead'
  | 'assign_agent'
  | 'trigger_webhook'
  | 'trigger_ai_agent';

export interface AutomationRule {
  id: string;
  title: string;
  description: string;
  isActive: boolean;
  trigger: AutomationTrigger;
  triggerConfig: {
    keyword?: string;
    stageId?: string;
    instanceId?: string;
    flowId?: string;
  };
  condition?: {
    hasTag?: string;
    inBusinessHours?: boolean;
    stageId?: string;
  };
  actions: {
    type: AutomationAction;
    config: Record<string, any>;
  }[];
  executionCount: number;
  lastExecutedAt?: string;
}

export interface ChatbotConfig {
  enabled: boolean;
  aiEnabled: boolean;
  aiModel: string;
  aiPrompt: string;
  welcomeMessage: string;
  outOfOfficeMessage: string;
  businessHours: {
    enabled: boolean;
    start: string;
    end: string;
    workDays: number[];
  };
  menuOptions: {
    id: string;
    key: string;
    title: string;
    response: string;
    action?: 'human_transfer' | 'create_lead' | 'send_media' | 'send_flow';
    flowId?: string;
  }[];
}

export interface WebhookEndpoint {
  id: string;
  url: string;
  description: string;
  events: string[];
  secret: string;
  isActive: boolean;
  createdAt: string;
  lastDeliveryStatus?: number;
  lastDeliveryAt?: string;
  failureCount: number;
}

export interface WebhookLog {
  id: string;
  webhookId: string;
  url: string;
  event: string;
  statusCode: number;
  latencyMs: number;
  payload: any;
  response: string;
  timestamp: string;
}

export interface SystemUser {
  id: string;
  name: string;
  email: string;
  role: 'super_admin' | 'admin' | 'supervisor' | 'agent';
  avatar?: string;
  status: 'active' | 'inactive';
}

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  keyMasked: string;
  permissions: string[];
  createdAt: string;
  lastUsedAt?: string;
}

export interface SystemLogEntry {
  id: string;
  level: 'info' | 'warn' | 'error';
  module: 'baileys' | 'cloud_api' | 'webhook' | 'crm' | 'auth' | 'automation' | 'ai' | 'campaign';
  message: string;
  details?: any;
  timestamp: string;
}

// ==========================================
// AUTHENTICATION & AUTHORIZATION
// ==========================================

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: 'super_admin' | 'admin' | 'supervisor' | 'agent';
  avatar?: string;
  status: 'active' | 'inactive';
  passwordHash: string;
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuthSession {
  id: string;
  userId: string;
  token: string;
  refreshToken: string;
  expiresAt: string;
  createdAt: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  name: string;
  email: string;
  password: string;
  role?: 'super_admin' | 'admin' | 'supervisor' | 'agent';
}

export interface AuthResponse {
  user: Omit<AuthUser, 'passwordHash'>;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface JWTPayload {
  sub: string;
  email: string;
  role: string;
  iat: number;
  exp: number;
}

export type UserRole = 'super_admin' | 'admin' | 'supervisor' | 'agent';

export interface PermissionCheck {
  userId: string;
  resource: string;
  action: string;
  allowed: boolean;
}

export interface AnalyticsSummary {
  totalSent: number;
  totalReceived: number;
  openConversations: number;
  closedConversations: number;
  totalLeads: number;
  convertedLeads: number;
  totalPipelineValue: number;
  totalContacts: number;
  connectedInstances: number;
  cloudApiInstances: number;
  baileysInstances: number;
  todaySent: number;
  todayReceived: number;
  conversionRate: number;
  dailyMessages: { date: string; sent: number; received: number }[];
  leadsByStage: { stageId: string; stageName: string; count: number; value: number }[];
  agentPerformance: { agentName: string; openChats: number; resolvedChats: number; avgResponseMin: number }[];
}

// ==========================================
// WHATSAPP BUSINESS PLATFORM ENTITIES
// ==========================================

export interface ProductItem {
  id: string;
  title: string;
  price: number;
  currency: string;
  description: string;
  imageUrl: string;
  sku: string;
  inStock: boolean;
  category: string;
  retailerId: string;
}

export type TemplateCategory = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
export type TemplateStatus = 'APPROVED' | 'PENDING' | 'REJECTED';

export interface TemplateComponent {
  type: 'HEADER' | 'BODY' | 'FOOTER' | 'BUTTONS';
  format?: 'TEXT' | 'IMAGE' | 'DOCUMENT' | 'VIDEO';
  text?: string;
  exampleUrl?: string;
  buttons?: {
    type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER';
    text: string;
    url?: string;
    phoneNumber?: string;
  }[];
}

export interface WhatsAppTemplate {
  id: string;
  name: string;
  category: TemplateCategory;
  language: string;
  status: TemplateStatus;
  components: TemplateComponent[];
  qualityRating: 'HIGH' | 'MEDIUM' | 'LOW';
  rejectionReason?: string;
  lastUpdated: string;
}

export interface FlowScreenField {
  id: string;
  label: string;
  type: 'text' | 'email' | 'phone' | 'dropdown' | 'date' | 'radio';
  required: boolean;
  options?: string[];
  placeholder?: string;
}

export interface WhatsAppFlow {
  id: string;
  name: string;
  category: 'lead_generation' | 'appointment' | 'survey' | 'support' | 'custom';
  status: 'DRAFT' | 'PUBLISHED';
  ctaText: string;
  title: string;
  description: string;
  fields: FlowScreenField[];
  createdAt: string;
}

export interface Campaign {
  id: string;
  name: string;
  templateId: string;
  templateName: string;
  instanceId: string;
  status: 'draft' | 'scheduled' | 'running' | 'completed' | 'cancelled';
  audienceCount: number;
  sentCount: number;
  deliveredCount: number;
  readCount: number;
  failedCount: number;
  targetTags: string[];
  targetStageId?: string;
  scheduledFor?: string;
  createdAt: string;
}

// ==========================================
// WABA PHONE NUMBERS & BAILEYS PROFILE MGMT
// ==========================================

export type WabaPhoneStatus = 'active' | 'inactive';
export type InboundCapabilityStatus = 'enabled' | 'disabled' | 'restricted';

export interface WabaPhoneNumber {
  id: string;
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber: string;
  verifiedName: string;
  status: WabaPhoneStatus;
  inboundCapable: boolean;
  inboundStatus: InboundCapabilityStatus;
  inboundWebhookUrl?: string;
  throughputLimit: string;
  qualityRating: PhoneQualityRating;
  messagingLimit: MessagingLimitTier;
  linkedBaileysInstanceId?: string;
  profileName: string;
  profilePicUrl: string;
  profileDescription: string;
  lastBaileysSyncAt?: string;
  createdAt: string;
  updatedAt: string;
}

// ==========================================
// SQLITE AUTO-INSTALL & OS DETECTION
// ==========================================

export type DetectedOsType = 'windows' | 'wsl' | 'linux' | 'macos' | 'unknown';

export interface SqliteEnvironmentInfo {
  osType: DetectedOsType;
  osLabel: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  release: string;
  isWsl: boolean;
  wslDistro?: string;
  isWindowsMountInWsl?: boolean;
  sqliteEngine: string;
  sqliteVersion: string;
  dbPath: string;
  dbExists: boolean;
  dbSizeBytes: number;
  journalMode: string;
  autoInstalledAt: string;
  tables: { name: string; rows: number }[];
}

