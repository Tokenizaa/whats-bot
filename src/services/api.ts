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
  WhatsAppTemplate,
  WhatsAppFlow,
  Campaign,
  WabaPhoneNumber,
  SqliteEnvironmentInfo
} from '../types';

export const api = {
  // --- Instances ---
  async getInstances(): Promise<WhatsAppInstance[]> {
    const res = await fetch('/api/instances');
    return res.json();
  },

  async createInstance(params: {
    name: string;
    provider?: 'baileys' | 'cloud_api';
    id?: string;
    wabaId?: string;
    phoneNumberId?: string;
    phone?: string;
  }): Promise<WhatsAppInstance> {
    const res = await fetch('/api/instances', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    return res.json();
  },

  async setupMetaWaba(params: {
    name: string;
    wabaId: string;
    phoneNumberId: string;
    businessAccountId?: string;
    accessToken?: string;
    phone?: string;
  }): Promise<WhatsAppInstance> {
    const res = await fetch('/api/instances/meta-setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    return res.json();
  },

  async connectInstance(id: string): Promise<{ qrCode?: string; pairingCode?: string }> {
    const res = await fetch(`/api/instances/${id}/connect`, { method: 'POST' });
    return res.json();
  },

  async confirmPairing(id: string, phone?: string): Promise<WhatsAppInstance> {
    const res = await fetch(`/api/instances/${id}/confirm-pairing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone })
    });
    return res.json();
  },

  async disconnectInstance(id: string): Promise<void> {
    await fetch(`/api/instances/${id}/disconnect`, { method: 'POST' });
  },

  async restartInstance(id: string): Promise<void> {
    await fetch(`/api/instances/${id}/restart`, { method: 'POST' });
  },

  async deleteInstance(id: string): Promise<void> {
    await fetch(`/api/instances/${id}`, { method: 'DELETE' });
  },

  // --- WABA Phone Numbers & Baileys Profile Management ---
  async getWabaPhones(wabaId?: string): Promise<WabaPhoneNumber[]> {
    const url = wabaId ? `/api/waba/phones?wabaId=${encodeURIComponent(wabaId)}` : '/api/waba/phones';
    const res = await fetch(url);
    return res.json();
  },

  async createWabaPhone(data: Partial<WabaPhoneNumber>): Promise<WabaPhoneNumber> {
    const res = await fetch('/api/waba/phones', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Erro ao vincular número WABA');
    }
    return res.json();
  },

  async updateWabaPhone(id: string, data: Partial<WabaPhoneNumber>): Promise<WabaPhoneNumber> {
    const res = await fetch(`/api/waba/phones/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  },

  async deleteWabaPhone(id: string): Promise<void> {
    await fetch(`/api/waba/phones/${id}`, { method: 'DELETE' });
  },

  async updateBaileysProfile(params: {
    baileysInstanceId: string;
    wabaPhoneId?: string;
    profileName: string;
    profileDescription: string;
    profilePicUrl?: string;
  }): Promise<{
    instance: WhatsAppInstance;
    wabaPhone?: WabaPhoneNumber;
    executedCommands: string[];
    syncedAt: string;
  }> {
    const res = await fetch('/api/baileys/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Erro ao atualizar perfil via Baileys');
    }
    return res.json();
  },

  async syncWabaProfile(
    wabaPhoneId: string,
    params: {
      profileName: string;
      profileDescription: string;
      profilePicUrl?: string;
      syncMode?: 'cloud_api' | 'baileys' | 'both';
      baileysInstanceId?: string;
    }
  ): Promise<{
    wabaPhone: WabaPhoneNumber;
    executedCommands: string[];
    syncedAt: string;
  }> {
    const res = await fetch(`/api/waba/phones/${wabaPhoneId}/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Erro ao sincronizar perfil comercial via API');
    }
    return res.json();
  },

  // --- Conversations & Messages ---
  async getConversations(): Promise<Conversation[]> {
    const res = await fetch('/api/conversations');
    return res.json();
  },

  async getMessages(conversationId: string): Promise<ChatMessage[]> {
    const res = await fetch(`/api/messages/${conversationId}`);
    return res.json();
  },

  async sendMessage(params: {
    instanceId: string;
    to: string;
    text: string;
    type?: string;
    mediaUrl?: string;
    fileName?: string;
  }): Promise<ChatMessage> {
    const res = await fetch('/api/messages/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Falha ao enviar mensagem');
    }
    return res.json();
  },

  async sendTemplate(params: {
    instanceId: string;
    to: string;
    templateId: string;
    parameters?: string[];
  }): Promise<ChatMessage> {
    const res = await fetch('/api/messages/send-template', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Falha ao enviar template');
    }
    return res.json();
  },

  async sendProduct(params: {
    instanceId: string;
    to: string;
    productId: string;
  }): Promise<ChatMessage> {
    const res = await fetch('/api/messages/send-product', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Falha ao enviar produto');
    }
    return res.json();
  },

  async sendInteractive(params: {
    instanceId: string;
    to: string;
    interactiveData: ChatMessage['interactiveData'];
  }): Promise<ChatMessage> {
    const res = await fetch('/api/messages/send-interactive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Falha ao enviar mensagem interativa');
    }
    return res.json();
  },

  async sendFlow(params: {
    instanceId: string;
    to: string;
    flowId: string;
  }): Promise<ChatMessage> {
    const res = await fetch('/api/messages/send-flow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Falha ao enviar flow');
    }
    return res.json();
  },

  async simulateIncoming(params: {
    instanceId: string;
    from: string;
    name: string;
    content: string;
    flowPayload?: Record<string, any>;
  }): Promise<ChatMessage> {
    const res = await fetch('/api/messages/simulate-incoming', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    return res.json();
  },

  async markConversationRead(id: string): Promise<void> {
    await fetch(`/api/conversations/${id}/read`, { method: 'POST' });
  },

  async assignConversation(id: string, agentId: string, agentName: string): Promise<Conversation> {
    const res = await fetch(`/api/conversations/${id}/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId, agentName })
    });
    return res.json();
  },

  async toggleConversationFavorite(id: string): Promise<Conversation> {
    const res = await fetch(`/api/conversations/${id}/favorite`, { method: 'POST' });
    return res.json();
  },

  async closeConversation(id: string): Promise<Conversation> {
    const res = await fetch(`/api/conversations/${id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'closed' })
    });
    return res.json();
  },

  // --- Catalog ---
  async getProducts(): Promise<ProductItem[]> {
    const res = await fetch('/api/catalog');
    return res.json();
  },

  async createProduct(data: Partial<ProductItem>): Promise<ProductItem> {
    const res = await fetch('/api/catalog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  },

  async updateProduct(id: string, data: Partial<ProductItem>): Promise<ProductItem> {
    const res = await fetch(`/api/catalog/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  },

  async deleteProduct(id: string): Promise<void> {
    await fetch(`/api/catalog/${id}`, { method: 'DELETE' });
  },

  // --- Templates ---
  async getTemplates(): Promise<WhatsAppTemplate[]> {
    const res = await fetch('/api/templates');
    return res.json();
  },

  async createTemplate(data: Partial<WhatsAppTemplate>): Promise<WhatsAppTemplate> {
    const res = await fetch('/api/templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  },

  async deleteTemplate(id: string): Promise<void> {
    await fetch(`/api/templates/${id}`, { method: 'DELETE' });
  },

  // --- WhatsApp Flows ---
  async getFlows(): Promise<WhatsAppFlow[]> {
    const res = await fetch('/api/flows');
    return res.json();
  },

  async createFlow(data: Partial<WhatsAppFlow>): Promise<WhatsAppFlow> {
    const res = await fetch('/api/flows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  },

  async deleteFlow(id: string): Promise<void> {
    await fetch(`/api/flows/${id}`, { method: 'DELETE' });
  },

  // --- Campaigns ---
  async getCampaigns(): Promise<Campaign[]> {
    const res = await fetch('/api/campaigns');
    return res.json();
  },

  async createCampaign(data: Partial<Campaign>): Promise<Campaign> {
    const res = await fetch('/api/campaigns', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  },

  async startCampaign(id: string): Promise<any> {
    const res = await fetch(`/api/campaigns/${id}/start`, { method: 'POST' });
    return res.json();
  },

  // --- CRM Leads ---
  async getLeads(): Promise<Lead[]> {
    const res = await fetch('/api/leads');
    return res.json();
  },

  async createLead(lead: Partial<Lead>): Promise<Lead> {
    const res = await fetch('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lead)
    });
    return res.json();
  },

  async updateLead(id: string, lead: Partial<Lead>): Promise<Lead> {
    const res = await fetch(`/api/leads/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lead)
    });
    return res.json();
  },

  async moveLead(id: string, stageId: string): Promise<Lead> {
    const res = await fetch(`/api/leads/${id}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stageId })
    });
    return res.json();
  },

  async deleteLead(id: string): Promise<void> {
    await fetch(`/api/leads/${id}`, { method: 'DELETE' });
  },

  async getPipelines(): Promise<Pipeline[]> {
    const res = await fetch('/api/pipelines');
    return res.json();
  },

  // --- Contacts ---
  async getContacts(): Promise<Contact[]> {
    const res = await fetch('/api/contacts');
    return res.json();
  },

  async createContact(contact: Partial<Contact>): Promise<Contact> {
    const res = await fetch('/api/contacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(contact)
    });
    return res.json();
  },

  async updateContact(id: string, contact: Partial<Contact>): Promise<Contact> {
    const res = await fetch(`/api/contacts/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(contact)
    });
    return res.json();
  },

  async deleteContact(id: string): Promise<void> {
    await fetch(`/api/contacts/${id}`, { method: 'DELETE' });
  },

  async importContacts(contacts: Partial<Contact>[]): Promise<any> {
    const res = await fetch('/api/contacts/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contacts })
    });
    return res.json();
  },

  // --- Automations ---
  async getAutomations(): Promise<AutomationRule[]> {
    const res = await fetch('/api/automations');
    return res.json();
  },

  async createAutomation(rule: Partial<AutomationRule>): Promise<AutomationRule> {
    const res = await fetch('/api/automations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rule)
    });
    return res.json();
  },

  async updateAutomation(id: string, rule: Partial<AutomationRule>): Promise<AutomationRule> {
    const res = await fetch(`/api/automations/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rule)
    });
    return res.json();
  },

  async deleteAutomation(id: string): Promise<void> {
    await fetch(`/api/automations/${id}`, { method: 'DELETE' });
  },

  // --- Chatbot & AI ---
  async getChatbot(): Promise<ChatbotConfig> {
    const res = await fetch('/api/chatbot');
    return res.json();
  },

  async updateChatbot(config: Partial<ChatbotConfig>): Promise<ChatbotConfig> {
    const res = await fetch('/api/chatbot', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config)
    });
    return res.json();
  },

  async getAiCopilotSuggestion(message: string, prompt?: string): Promise<string> {
    const res = await fetch('/api/ai/suggest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, prompt })
    });
    const data = await res.json();
    return data.suggestion;
  },

  // --- Webhooks ---
  async getWebhooks(): Promise<WebhookEndpoint[]> {
    const res = await fetch('/api/webhooks');
    return res.json();
  },

  async createWebhook(data: Partial<WebhookEndpoint>): Promise<WebhookEndpoint> {
    const res = await fetch('/api/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  },

  async deleteWebhook(id: string): Promise<void> {
    await fetch(`/api/webhooks/${id}`, { method: 'DELETE' });
  },

  async testWebhook(id: string): Promise<any> {
    const res = await fetch(`/api/webhooks/${id}/test`, { method: 'POST' });
    return res.json();
  },

  async getWebhookLogs(): Promise<WebhookLog[]> {
    const res = await fetch('/api/webhooks/logs');
    return res.json();
  },

  // --- Analytics & Logs ---
  async getAnalytics(): Promise<AnalyticsSummary> {
    const res = await fetch('/api/analytics');
    return res.json();
  },

  async getLogs(): Promise<SystemLogEntry[]> {
    const res = await fetch('/api/logs');
    return res.json();
  },

  async getUsers(): Promise<SystemUser[]> {
    const res = await fetch('/api/users');
    return res.json();
  },

  async getApiKeys(): Promise<ApiKey[]> {
    const res = await fetch('/api/apikeys');
    return res.json();
  },

  async createApiKey(name: string, permissions: string[]): Promise<{ key: string; apiKeyRecord: ApiKey }> {
    const res = await fetch('/api/apikeys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, permissions })
    });
    return res.json();
  },

  async deleteApiKey(id: string): Promise<void> {
    await fetch(`/api/apikeys/${id}`, { method: 'DELETE' });
  },

  // --- SQLite Environment Diagnostics ---
  async getSqliteStatus(): Promise<SqliteEnvironmentInfo> {
    const res = await fetch('/api/system/sqlite-status');
    return res.json();
  },

  async reinstallSqlite(): Promise<SqliteEnvironmentInfo> {
    const res = await fetch('/api/system/sqlite-reinstall', { method: 'POST' });
    return res.json();
  }
};
