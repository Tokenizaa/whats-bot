import {
  WhatsAppInstance,
  Conversation,
  ChatMessage,
  Lead,
  Pipeline,
  Contact,
  AutomationRule,
  ChatbotConfig,
  WebhookEndpoint,
  WebhookLog,
  AnalyticsSummary,
  SystemLogEntry,
  ApiKey,
  SystemUser,
  ProductItem,
  Campaign,
  SqliteEnvironmentInfo,
  AuthResponse,
  LoginRequest,
  RegisterRequest
} from '../types';

// Auth token getter - will be set by App component
let getAuthToken: () => string | null = () => null;

export function setAuthTokenGetter(getter: () => string | null) {
  getAuthToken = getter;
}

async function apiFetch<T>(url: string, options: RequestInit = {}, timeoutMs = 30000): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> || {})
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      ...options,
      headers,
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (!res.ok) {
      const error = await res.json().catch(() => ({ error: 'Request failed' }));
      throw new Error(error.error || `HTTP ${res.status}`);
    }

    // Handle 204 No Content
    if (res.status === 204) {
      return undefined as T;
    }

    return res.json();
  } catch (err) {
    clearTimeout(timeoutId);
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Tempo limite excedido. O servidor não respondeu dentro do prazo esperado.');
    }
    throw err;
  }
}

export const api = {
  // --- Auth ---
  async login(credentials: LoginRequest): Promise<AuthResponse> {
    return apiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials)
    });
  },

  async register(userData: RegisterRequest): Promise<AuthResponse['user']> {
    return apiFetch('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(userData)
    });
  },

  async setupFirstAdmin(data: { name: string; email: string; password: string }): Promise<{ message: string; user: AuthResponse['user'] }> {
    return apiFetch('/api/auth/setup-first-admin', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async getAuthStatus(): Promise<{ needsSetup: boolean }> {
    return apiFetch('/api/auth/status');
  },

  async refresh(refreshToken: string): Promise<AuthResponse> {
    return apiFetch('/api/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken })
    });
  },

  async logout(refreshToken: string): Promise<void> {
    return apiFetch('/api/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ refreshToken })
    });
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    return apiFetch('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword })
    });
  },

  async getMe(): Promise<{ user: AuthResponse['user']; session: { expiresAt: string } }> {
    return apiFetch('/api/auth/me');
  },

  async getUsers(): Promise<AuthResponse['user'][]> {
    return apiFetch('/api/auth/users');
  },

  async updateUser(id: string, data: Partial<AuthResponse['user']>): Promise<AuthResponse['user']> {
    return apiFetch(`/api/auth/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },

  async deleteUser(id: string): Promise<void> {
    return apiFetch(`/api/auth/users/${id}`, {
      method: 'DELETE'
    });
  },

  async cleanSessions(): Promise<{ cleaned: number }> {
    return apiFetch('/api/auth/clean-sessions', {
      method: 'POST'
    });
  },

  // --- Instances (Baileys) ---
  async getInstances(): Promise<WhatsAppInstance[]> {
    return apiFetch('/api/instances');
  },

  async getInstanceStatus(id: string): Promise<WhatsAppInstance> {
    return apiFetch(`/api/instances/${id}/status`);
  },

  async createInstance(params: {
    name: string;
    phone?: string;
  }): Promise<WhatsAppInstance> {
    return apiFetch('/api/instances', {
      method: 'POST',
      body: JSON.stringify(params)
    });
  },

  async connectInstance(id: string): Promise<{ instanceId: string; status: string; attemptId: number }> {
    return apiFetch(`/api/instances/${id}/connect`, { method: 'POST' });
  },

  async requestPairingCode(
    id: string,
    phoneNumber: string
  ): Promise<{ instanceId: string; pairingCode: string; status: string; attemptId: number }> {
    return apiFetch(`/api/instances/${id}/pairing-code`, {
      method: 'POST',
      body: JSON.stringify({ phoneNumber })
    });
  },

  async disconnectInstance(id: string): Promise<void> {
    return apiFetch(`/api/instances/${id}/disconnect`, { method: 'POST' });
  },

  async restartInstance(id: string): Promise<void> {
    return apiFetch(`/api/instances/${id}/restart`, { method: 'POST' });
  },

  async deleteInstance(id: string): Promise<void> {
    return apiFetch(`/api/instances/${id}`, { method: 'DELETE' });
  },

  // --- Messages (Baileys) ---
  async sendMessage(params: {
    instanceId: string;
    to: string;
    text: string;
    type?: string;
    mediaUrl?: string;
    fileName?: string;
  }): Promise<ChatMessage> {
    return apiFetch('/api/messages/send', {
      method: 'POST',
      body: JSON.stringify(params)
    });
  },

  async sendProduct(params: {
    instanceId: string;
    to: string;
    productId: string;
  }): Promise<ChatMessage> {
    return apiFetch('/api/messages/send-product', {
      method: 'POST',
      body: JSON.stringify(params)
    });
  },

  async sendInteractive(params: {
    instanceId: string;
    to: string;
    interactiveData: ChatMessage['interactiveData'];
  }): Promise<ChatMessage> {
    return apiFetch('/api/messages/send-interactive', {
      method: 'POST',
      body: JSON.stringify(params)
    });
  },

  async simulateIncoming(params: {
    instanceId: string;
    from: string;
    name: string;
    content: string;
    type?: string;
    mediaUrl?: string;
  }): Promise<ChatMessage> {
    return apiFetch('/api/messages/simulate-incoming', {
      method: 'POST',
      body: JSON.stringify(params)
    });
  },

  async getMessages(conversationId: string): Promise<ChatMessage[]> {
    return apiFetch(`/api/messages/${conversationId}`);
  },

  async markConversationRead(id: string): Promise<void> {
    return apiFetch(`/api/conversations/${id}/read`, { method: 'POST' });
  },

  async assignConversation(id: string, agentId: string, agentName: string): Promise<Conversation> {
    return apiFetch(`/api/conversations/${id}/assign`, {
      method: 'POST',
      body: JSON.stringify({ agentId, agentName })
    });
  },

  async toggleConversationFavorite(id: string): Promise<Conversation> {
    return apiFetch(`/api/conversations/${id}/favorite`, { method: 'POST' });
  },

  async closeConversation(id: string): Promise<Conversation> {
    return apiFetch(`/api/conversations/${id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'closed' })
    });
  },

  // --- Conversations ---
  async getConversations(): Promise<Conversation[]> {
    return apiFetch('/api/conversations');
  },

  // --- Catalog ---
  async getProducts(): Promise<ProductItem[]> {
    return apiFetch('/api/catalog');
  },

  async createProduct(data: Partial<ProductItem>): Promise<ProductItem> {
    return apiFetch('/api/catalog', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async updateProduct(id: string, data: Partial<ProductItem>): Promise<ProductItem> {
    return apiFetch(`/api/catalog/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },

  async deleteProduct(id: string): Promise<void> {
    return apiFetch(`/api/catalog/${id}`, { method: 'DELETE' });
  },

  // --- Campaigns (Baileys) ---
  async getCampaigns(): Promise<Campaign[]> {
    return apiFetch('/api/campaigns');
  },

  async createCampaign(data: Partial<Campaign>): Promise<Campaign> {
    return apiFetch('/api/campaigns', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async startCampaign(id: string): Promise<any> {
    return apiFetch(`/api/campaigns/${id}/start`, { method: 'POST' });
  },

  // --- CRM Leads ---
  async getLeads(): Promise<Lead[]> {
    return apiFetch('/api/leads');
  },

  async createLead(lead: Partial<Lead>): Promise<Lead> {
    return apiFetch('/api/leads', {
      method: 'POST',
      body: JSON.stringify(lead)
    });
  },

  async updateLead(id: string, lead: Partial<Lead>): Promise<Lead> {
    return apiFetch(`/api/leads/${id}`, {
      method: 'PUT',
      body: JSON.stringify(lead)
    });
  },

  async moveLead(id: string, stageId: string): Promise<Lead> {
    return apiFetch(`/api/leads/${id}/move`, {
      method: 'POST',
      body: JSON.stringify({ stageId })
    });
  },

  async deleteLead(id: string): Promise<void> {
    return apiFetch(`/api/leads/${id}`, { method: 'DELETE' });
  },

  async getPipelines(): Promise<Pipeline[]> {
    return apiFetch('/api/pipelines');
  },

  // --- Contacts ---
  async getContacts(): Promise<Contact[]> {
    return apiFetch('/api/contacts');
  },

  async createContact(contact: Partial<Contact>): Promise<Contact> {
    return apiFetch('/api/contacts', {
      method: 'POST',
      body: JSON.stringify(contact)
    });
  },

  async updateContact(id: string, contact: Partial<Contact>): Promise<Contact> {
    return apiFetch(`/api/contacts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(contact)
    });
  },

  async deleteContact(id: string): Promise<void> {
    return apiFetch(`/api/contacts/${id}`, { method: 'DELETE' });
  },

  async importContacts(contacts: Partial<Contact>[]): Promise<any> {
    return apiFetch('/api/contacts/import', {
      method: 'POST',
      body: JSON.stringify({ contacts })
    });
  },

  // --- Automations ---
  async getAutomations(): Promise<AutomationRule[]> {
    return apiFetch('/api/automations');
  },

  async createAutomation(rule: Partial<AutomationRule>): Promise<AutomationRule> {
    return apiFetch('/api/automations', {
      method: 'POST',
      body: JSON.stringify(rule)
    });
  },

  async updateAutomation(id: string, rule: Partial<AutomationRule>): Promise<AutomationRule> {
    return apiFetch(`/api/automations/${id}`, {
      method: 'PUT',
      body: JSON.stringify(rule)
    });
  },

  async deleteAutomation(id: string): Promise<void> {
    return apiFetch(`/api/automations/${id}`, { method: 'DELETE' });
  },

  // --- Chatbot & AI ---
  async getChatbot(): Promise<ChatbotConfig> {
    return apiFetch('/api/chatbot');
  },

  async updateChatbot(config: Partial<ChatbotConfig>): Promise<ChatbotConfig> {
    return apiFetch('/api/chatbot', {
      method: 'PUT',
      body: JSON.stringify(config)
    });
  },

  async getAiCopilotSuggestion(message: string, prompt?: string): Promise<string> {
    const data = await apiFetch<{ suggestion: string }>('/api/ai/suggest', {
      method: 'POST',
      body: JSON.stringify({ message, prompt })
    });
    return data.suggestion;
  },

  // --- Webhooks ---
  async getWebhooks(): Promise<WebhookEndpoint[]> {
    return apiFetch('/api/webhooks');
  },

  async createWebhook(data: Partial<WebhookEndpoint>): Promise<WebhookEndpoint> {
    return apiFetch('/api/webhooks', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async deleteWebhook(id: string): Promise<void> {
    return apiFetch(`/api/webhooks/${id}`, { method: 'DELETE' });
  },

  async testWebhook(id: string): Promise<any> {
    return apiFetch(`/api/webhooks/${id}/test`, { method: 'POST' });
  },

  async getWebhookLogs(): Promise<WebhookLog[]> {
    return apiFetch('/api/webhooks/logs');
  },

  // --- Analytics & Logs ---
  async getAnalytics(): Promise<AnalyticsSummary> {
    return apiFetch('/api/analytics');
  },

  async getLogs(): Promise<SystemLogEntry[]> {
    return apiFetch('/api/logs');
  },

  async getApiKeys(): Promise<ApiKey[]> {
    return apiFetch('/api/apikeys');
  },

  async createApiKey(name: string, permissions: string[]): Promise<{ key: string; apiKeyRecord: ApiKey }> {
    return apiFetch('/api/apikeys', {
      method: 'POST',
      body: JSON.stringify({ name, permissions })
    });
  },

  async deleteApiKey(id: string): Promise<void> {
    return apiFetch(`/api/apikeys/${id}`, { method: 'DELETE' });
  },

  // --- SQLite Environment Diagnostics ---
  async getSqliteStatus(): Promise<SqliteEnvironmentInfo> {
    return apiFetch('/api/system/sqlite-status');
  },

  async reinstallSqlite(): Promise<SqliteEnvironmentInfo> {
    return apiFetch('/api/system/sqlite-reinstall', { method: 'POST' });
  }
};
