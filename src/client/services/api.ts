import type {
  AuditLogDTO,
  AuthSessionDTO,
  BackupRecordDTO,
  ContactDTO,
  ConversationDTO,
  HealthReportDTO,
  InstanceAccessDTO,
  InstanceDTO,
  LogLevel,
  MediaFileDTO,
  MessageDTO,
  MessageStateTransitionDTO,
  MetricsReportDTO,
  SetupStatusDTO,
  SystemLogDTO,
  UserDTO,
  UserRole,
} from '../../shared/contracts';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');

function apiUrl(path: string): string {
  if (!API_BASE_URL) return path;
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

class ApiClient {
  private token: string | null = null;
  private onUnauthorized: (() => void) | null = null;

  setToken(token: string | null) {
    this.token = token;
  }

  getToken(): string | null {
    return this.token;
  }

  setUnauthorizedHandler(handler: () => void) {
    this.onUnauthorized = handler;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    let res: Response;
    try {
      res = await fetch(apiUrl(path), {
        ...init,
        headers,
        signal: init.signal ?? AbortSignal.timeout(20_000),
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'TimeoutError') {
        throw new Error('O servidor demorou mais de 20 segundos para responder. Verifique a conexão e tente novamente.');
      }
      throw err;
    }
    if (res.status === 401 && !path.startsWith('/api/auth/login') && !path.startsWith('/api/auth/setup-admin')) {
      this.onUnauthorized?.();
    }

    const isJson = res.headers.get('content-type')?.includes('application/json');
    const payload = isJson ? await res.json() : await res.text();

    if (!res.ok) {
      const msg =
        typeof payload === 'object' && payload && 'error' in payload
          ? String((payload as { error: string }).error)
          : `HTTP ${res.status}`;
      throw new Error(msg);
    }

    return payload as T;
  }

  // Auth
  getSetupStatus() {
    return this.request<SetupStatusDTO>('/api/auth/setup-status');
  }

  setupAdmin(body: { name: string; email: string; password: string }) {
    return this.request<AuthSessionDTO>('/api/auth/setup-admin', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  login(body: { email: string; password: string }) {
    return this.request<AuthSessionDTO>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async logout() {
    try {
      await this.request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } finally {
      this.token = null;
    }
  }

  // Users
  listUsers() {
    return this.request<{ users: UserDTO[] }>('/api/users');
  }

  createUser(body: { name: string; email: string; password: string; role: UserRole }) {
    return this.request<{ user: UserDTO }>('/api/users', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateUser(id: string, body: { name?: string; role?: UserRole; isActive?: boolean; password?: string }) {
    return this.request<{ user: UserDTO }>(`/api/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  // Instances
  listInstances() {
    return this.request<{ instances: InstanceDTO[] }>('/api/instances');
  }

  createInstance(name: string) {
    return this.request<{ instance: InstanceDTO }>('/api/instances', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  connectInstance(id: string) {
    return this.request<{ instance: InstanceDTO }>(`/api/instances/${encodeURIComponent(id)}/connect`, {
      method: 'POST',
    });
  }

  disconnectInstance(id: string, logout = false) {
    return this.request<{ instance: InstanceDTO }>(`/api/instances/${encodeURIComponent(id)}/disconnect`, {
      method: 'POST',
      body: JSON.stringify({ logout }),
    });
  }

  deleteInstance(id: string) {
    return this.request<{ ok: boolean }>(`/api/instances/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  listInstanceAccess(id: string) {
    return this.request<{ access: InstanceAccessDTO[] }>(`/api/instances/${encodeURIComponent(id)}/access`);
  }

  grantInstanceAccess(id: string, userId: string, permission: 'manage' | 'send' | 'read') {
    return this.request<{ access: InstanceAccessDTO[] }>(`/api/instances/${encodeURIComponent(id)}/access`, {
      method: 'POST',
      body: JSON.stringify({ userId, permission }),
    });
  }

  revokeInstanceAccess(id: string, userId: string) {
    return this.request<{ access: InstanceAccessDTO[] }>(
      `/api/instances/${encodeURIComponent(id)}/access/${encodeURIComponent(userId)}`,
      { method: 'DELETE' }
    );
  }

  // Conversations & Messages
  listConversations(params?: { instanceId?: string; search?: string }) {
    const q = new URLSearchParams();
    if (params?.instanceId) q.set('instanceId', params.instanceId);
    if (params?.search) q.set('search', params.search);
    const qs = q.toString();
    return this.request<{ conversations: ConversationDTO[] }>(`/api/conversations${qs ? `?${qs}` : ''}`);
  }

  openConversation(body: { instanceId: string; target: string; displayName?: string }) {
    return this.request<{ conversation: ConversationDTO }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  markConversationRead(id: string) {
    return this.request<{ conversation: ConversationDTO }>(`/api/conversations/${encodeURIComponent(id)}/read`, {
      method: 'POST',
    });
  }

  listMessages(conversationId: string) {
    return this.request<{ messages: MessageDTO[] }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/messages`
    );
  }

  sendMessage(body: {
    instanceId: string;
    target: string;
    body: string;
    mediaId?: string | null;
    conversationId?: string;
  }) {
    return this.request<{ message: MessageDTO }>('/api/messages/send', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  getMessageTransitions(messageId: string) {
    return this.request<{ transitions: MessageStateTransitionDTO[] }>(
      `/api/messages/${encodeURIComponent(messageId)}/transitions`
    );
  }

  async uploadMedia(instanceId: string, file: File): Promise<MediaFileDTO> {
    const headers = new Headers();
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`);
    headers.set('X-Instance-Id', instanceId);
    headers.set('X-File-Name', encodeURIComponent(file.name));
    headers.set('Content-Type', file.type || 'application/octet-stream');

    const res = await fetch(apiUrl('/api/media/upload'), {
      method: 'POST',
      headers,
      body: file,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Falha no upload de mídia.');
    }
    return data.media as MediaFileDTO;
  }

  async fetchMediaBlobUrl(mediaId: string): Promise<string> {
    const headers = new Headers();
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`);
    const res = await fetch(apiUrl(`/api/media/${encodeURIComponent(mediaId)}`), { headers });
    if (!res.ok) throw new Error('Falha ao carregar mídia');
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  }

  // Contacts
  listContacts(params?: { instanceId?: string; search?: string }) {
    const q = new URLSearchParams();
    if (params?.instanceId) q.set('instanceId', params.instanceId);
    if (params?.search) q.set('search', params.search);
    const qs = q.toString();
    return this.request<{ contacts: ContactDTO[] }>(`/api/contacts${qs ? `?${qs}` : ''}`);
  }

  createContact(body: { instanceId: string; target: string; displayName?: string; notes?: string }) {
    return this.request<{ contact: ContactDTO }>('/api/contacts', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateContact(id: string, body: { displayName?: string; notes?: string | null }) {
    return this.request<{ contact: ContactDTO }>(`/api/contacts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  // Operations
  getMetrics() {
    return this.request<{ metrics: MetricsReportDTO }>('/api/operations/metrics');
  }

  getHealth() {
    return this.request<HealthReportDTO>('/api/health');
  }

  listSystemLogs(params?: { instanceId?: string; level?: LogLevel; limit?: number }) {
    const q = new URLSearchParams();
    if (params?.instanceId) q.set('instanceId', params.instanceId);
    if (params?.level) q.set('level', params.level);
    if (params?.limit) q.set('limit', String(params.limit));
    const qs = q.toString();
    return this.request<{ logs: SystemLogDTO[] }>(`/api/operations/logs${qs ? `?${qs}` : ''}`);
  }

  listAuditLogs(limit = 100) {
    return this.request<{ audit: AuditLogDTO[] }>(`/api/operations/audit?limit=${limit}`);
  }

  async downloadTransitionsCsv(): Promise<void> {
    const headers = new Headers();
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`);
    const res = await fetch(apiUrl('/api/operations/reports/csv'), { headers });
    if (!res.ok) throw new Error('Falha ao exportar CSV.');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `waconnect-transitions-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  listBackups() {
    return this.request<{ backups: BackupRecordDTO[] }>('/api/operations/backups');
  }

  createBackup() {
    return this.request<{ backup: BackupRecordDTO }>('/api/operations/backups', {
      method: 'POST',
    });
  }

  verifyBackup(id: string) {
    return this.request<{ valid: boolean; sha256Match: boolean; message: string }>(
      `/api/operations/backups/${encodeURIComponent(id)}/verify`,
      { method: 'POST' }
    );
  }

  async downloadBackup(id: string, filename: string): Promise<void> {
    const headers = new Headers();
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`);
    const res = await fetch(apiUrl(`/api/operations/backups/${encodeURIComponent(id)}/download`), { headers });
    if (!res.ok) throw new Error('Falha ao baixar backup.');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export const api = new ApiClient();
