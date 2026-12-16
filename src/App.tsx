import React, { useState, useEffect, useCallback } from 'react';
import { Layout, ActiveTab } from './components/Layout';
import { DashboardView } from './components/DashboardView';
import { ChatView } from './components/ChatView';
import { KanbanView } from './components/KanbanView';
import { InstancesView } from './components/InstancesView';
import { ContactsView } from './components/ContactsView';
import { AutomationsView } from './components/AutomationsView';
import { ChatbotView } from './components/ChatbotView';
import { WebhooksView } from './components/WebhooksView';
import { SdkDocsView } from './components/SdkDocsView';
import { UsersView } from './components/UsersView';
import { LogsView } from './components/LogsView';
import { SettingsView } from './components/SettingsView';
import { CatalogView } from './components/CatalogView';
import { TemplatesView } from './components/TemplatesView';
import { FlowsView } from './components/FlowsView';
import { CampaignsView } from './components/CampaignsView';
import { BusinessProfileView } from './components/BusinessProfileView';
import { CommandPalette } from './components/CommandPalette';
import { LOCAL_ASSETS } from './components/SafeMedia';
import { api, setAuthTokenGetter } from './services/api';
import {
  WhatsAppInstance,
  Conversation,
  Lead,
  Contact,
  Pipeline,
  AutomationRule,
  WebhookEndpoint,
  AnalyticsSummary,
  SystemLogEntry,
  SystemUser,
  ProductItem,
  WhatsAppTemplate,
  WhatsAppFlow,
  Campaign,
  AuthResponse
} from './types';
import { X, Smartphone, DollarSign, ShieldCheck, Lock, AlertCircle } from 'lucide-react';

const AUTH_STORAGE_KEY = 'waconnect_auth';

interface AuthState {
  user: AuthResponse['user'] | null;
  accessToken: string | null;
  refreshToken: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
}

export default function App() {
  const [auth, setAuth] = useState<AuthState>({
    user: null,
    accessToken: null,
    refreshToken: null,
    isAuthenticated: false,
    isLoading: true
  });

  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [commandOpen, setCommandOpen] = useState(false);
  const [targetChatPhone, setTargetChatPhone] = useState<string | null>(null);
  const [instances, setInstances] = useState<WhatsAppInstance[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [automations, setAutomations] = useState<AutomationRule[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookEndpoint[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [logs, setLogs] = useState<SystemLogEntry[]>([]);
  const [users, setUsers] = useState<SystemUser[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [templates, setTemplates] = useState<WhatsAppTemplate[]>([]);
  const [flows, setFlows] = useState<WhatsAppFlow[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);

  // Global Modals
  const [newInstanceModal, setNewInstanceModal] = useState(false);
  const [newInstanceName, setNewInstanceName] = useState('');
  const [newProviderType, setNewProviderType] = useState<'baileys' | 'cloud_api'>('baileys');
  const [newWabaId, setNewWabaId] = useState('');
  const [newPhoneId, setNewPhoneId] = useState('');

  const [newLeadModal, setNewLeadModal] = useState(false);
  const [newLeadTitle, setNewLeadTitle] = useState('');
  const [newLeadValue, setNewLeadValue] = useState(3500);
  const [newLeadStageId, setNewLeadStageId] = useState('stage-novo');
  const [newLeadContactName, setNewLeadContactName] = useState('');
  const [newLeadContactPhone, setNewLeadContactPhone] = useState('');
  const [newLeadCompany, setNewLeadCompany] = useState('');
  const [newLeadPriority, setNewLeadPriority] = useState<Lead['priority']>('medium');
  const [newLeadProductId, setNewLeadProductId] = useState('');

  // Login Form State
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Set up auth token getter for API
  useEffect(() => {
    setAuthTokenGetter(() => auth.accessToken);
  }, [auth.accessToken]);

  // Load auth from localStorage on init
  useEffect(() => {
    const loadAuth = () => {
      try {
        const stored = localStorage.getItem(AUTH_STORAGE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored);
          if (parsed.accessToken && parsed.user) {
            setAuth({
              user: parsed.user,
              accessToken: parsed.accessToken,
              refreshToken: parsed.refreshToken,
              isAuthenticated: true,
              isLoading: false
            });
            return;
          }
        }
      } catch (e) {
        console.warn('Failed to load auth from storage:', e);
      }
      setAuth(prev => ({ ...prev, isLoading: false }));
    };
    loadAuth();
  }, []);

  // Persist auth to localStorage
  useEffect(() => {
    if (auth.isAuthenticated && auth.accessToken && auth.user) {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({
        user: auth.user,
        accessToken: auth.accessToken,
        refreshToken: auth.refreshToken
      }));
    } else {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    }
  }, [auth.isAuthenticated, auth.accessToken, auth.user, auth.refreshToken]);

  // Load all data
  const refreshAll = useCallback(async () => {
    if (!auth.isAuthenticated) return;

    try {
      const [
        insts,
        convs,
        lds,
        cnts,
        pipe,
        autos,
        whs,
        anlyt,
        lgs,
        usrs,
        prods,
        tpls,
        flws,
        camps
      ] = await Promise.all([
        api.getInstances(),
        api.getConversations(),
        api.getLeads(),
        api.getContacts(),
        api.getPipelines(),
        api.getAutomations(),
        api.getWebhooks(),
        api.getAnalytics(),
        api.getLogs(),
        api.getUsers(),
        api.getProducts(),
        api.getTemplates(),
        api.getFlows(),
        api.getCampaigns()
      ]);

      setInstances(insts);
      setConversations(convs);
      setLeads(lds);
      setContacts(cnts);
      setPipelines(pipe);
      setAutomations(autos);
      setWebhooks(whs);
      setAnalytics(anlyt);
      setLogs(lgs);
      setUsers(usrs);
      setProducts(prods);
      setTemplates(tpls);
      setFlows(flws);
      setCampaigns(camps);
    } catch (err) {
      console.error('[App] Failed to load data:', err);
      // If 401, logout
      if (err instanceof Error && err.message.includes('401')) {
        handleLogout();
      }
    }
  }, [auth.isAuthenticated]);

  useEffect(() => {
    if (auth.isAuthenticated) {
      refreshAll();
    }
  }, [auth.isAuthenticated, refreshAll]);

  // Server-Sent Events (SSE) live updates
  useEffect(() => {
    if (!auth.isAuthenticated) return;

    let eventSource: EventSource | null = null;
    try {
      eventSource = new EventSource('/api/events');
      eventSource.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data);
          if (parsed.event && parsed.event !== 'connected') {
            refreshAll();
          }
        } catch (e) {
          // ignore
        }
      };
    } catch (err) {
      console.warn('SSE connection failed', err);
    }

    return () => {
      if (eventSource) eventSource.close();
    };
  }, [auth.isAuthenticated, refreshAll]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setIsLoggingIn(true);

    try {
      const response = await api.login({ email: loginEmail, password: loginPassword });

      setAuth({
        user: response.user,
        accessToken: response.accessToken,
        refreshToken: response.refreshToken,
        isAuthenticated: true,
        isLoading: false
      });

      setLoginEmail('');
      setLoginPassword('');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Credenciais inválidas');
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    if (auth.refreshToken) {
      try {
        await api.logout(auth.refreshToken);
      } catch (e) {
        // ignore logout errors
      }
    }
    setAuth({
      user: null,
      accessToken: null,
      refreshToken: null,
      isAuthenticated: false,
      isLoading: false
    });
    setActiveTab('dashboard');
  };

  const handleCreateInstance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newInstanceName) return;

    if (newProviderType === 'cloud_api') {
      await api.setupMetaWaba({
        name: newInstanceName,
        wabaId: newWabaId,
        phoneNumberId: newPhoneId,
        phone: '551130908800'
      });
    } else {
      await api.createInstance({
        name: newInstanceName,
        provider: 'baileys'
      });
    }

    setNewInstanceModal(false);
    setNewInstanceName('');
    setNewWabaId('');
    setNewPhoneId('');
    setActiveTab('instances');
    refreshAll();
  };

  const handleCreateLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLeadTitle || !newLeadStageId) return;

    const currentUser = auth.user;
    const prod = products.find(p => p.id === newLeadProductId);

    await api.createLead({
      title: newLeadTitle,
      value: Number(newLeadValue),
      stageId: newLeadStageId,
      pipelineId: 'pipeline-default',
      contactName: newLeadContactName || 'Contato Novo',
      contactPhone: newLeadContactPhone || '5511999999999',
      company: newLeadCompany,
      priority: newLeadPriority,
      assignedAgentId: currentUser?.id,
      assignedAgentName: currentUser?.name,
      productId: prod?.id,
      productName: prod?.title
    });

    setNewLeadModal(false);
    setNewLeadTitle('');
    setNewLeadValue(3500);
    setNewLeadContactName('');
    setNewLeadContactPhone('');
    setNewLeadCompany('');
    setActiveTab('kanban');
    refreshAll();
  };

  const openNewLeadWithContact = (contact: Contact) => {
    setNewLeadTitle(`Oportunidade - ${contact.name}`);
    setNewLeadContactName(contact.name);
    setNewLeadContactPhone(contact.phone);
    setNewLeadCompany(contact.company || '');
    setNewLeadModal(true);
  };

  // Global Cmd/Ctrl+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const openChatWithPhone = (phone: string) => {
    setTargetChatPhone(phone);
    setActiveTab('chat');
  };

  const currentPipeline = pipelines[0] || {
    id: 'pipeline-default',
    name: 'Funil Comercial Padrão',
    isDefault: true,
    stages: []
  };

  // Show loading screen while checking auth
  if (auth.isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-4 border-blue-600 border-t-transparent mx-auto mb-4"></div>
          <p className="text-gray-600">Carregando...</p>
        </div>
      </div>
    );
  }

  // Show login page if not authenticated
  if (!auth.isAuthenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 via-white to-indigo-50 px-4">
        <div className="w-full max-w-md">
          <div className="bg-white rounded-2xl shadow-xl p-8">
            <div className="text-center mb-8">
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-blue-600 mb-4">
                <Smartphone className="w-8 h-8 text-white" />
              </div>
              <h1 className="text-2xl font-bold text-gray-900">WA Connect</h1>
              <p className="text-gray-500 mt-1">Plataforma de Automação WhatsApp</p>
            </div>

            <form onSubmit={handleLogin} className="space-y-5">
              {loginError && (
                <div className="flex items-center gap-2 p-3 bg-red-50 text-red-600 rounded-lg text-sm">
                  <AlertCircle className="w-5 h-5 flex-shrink-0" />
                  <span>{loginError}</span>
                </div>
              )}

              <div>
                <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1">
                  Email
                </label>
                <input
                  id="email"
                  type="email"
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  required
                  autoComplete="email"
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-colors"
                  placeholder="seu@email.com"
                />
              </div>

              <div>
                <label htmlFor="password" className="block text-sm font-medium text-gray-700 mb-1">
                  Senha
                </label>
                <input
                  id="password"
                  type="password"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-colors"
                  placeholder="••••••••"
                />
              </div>

              <button
                type="submit"
                disabled={isLoggingIn}
                className="w-full py-3 bg-blue-600 text-white font-medium rounded-lg hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2"
              >
                {isLoggingIn ? (
                  <>
                    <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    Entrando...
                  </>
                ) : (
                  <>
                    <Lock className="w-5 h-5" />
                    Entrar
                  </>
                )}
              </button>
            </form>

            <div className="mt-6 p-4 bg-gray-50 rounded-lg text-xs text-gray-500 space-y-1">
              <p><strong>Usuários de teste:</strong></p>
              <p>carlos@empresa.com.br (super_admin)</p>
              <p>marina@empresa.com.br (admin)</p>
              <p>lucas@empresa.com.br (supervisor)</p>
              <p>beatriz@empresa.com.br (agent)</p>
              <p className="mt-2"><strong>Senha:</strong> admin123</p>
            </div>
          </div>

          <p className="text-center text-gray-400 text-sm mt-6">
            WA Connect v3.2.0 &copy; 2026
          </p>
        </div>
      </div>
    );
  }

  // Main authenticated app
  return (
    <Layout
      activeTab={activeTab}
      setActiveTab={setActiveTab}
      instances={instances}
      conversations={conversations}
      users={users}
      currentUser={auth.user!}
      setCurrentUser={setAuth as any}
      onOpenNewInstanceModal={() => setNewInstanceModal(true)}
      onOpenNewLeadModal={() => setNewLeadModal(true)}
      onOpenCommandPalette={() => setCommandOpen(true)}
      onLogout={handleLogout}
    >
      {activeTab === 'dashboard' && (
        <DashboardView
          analytics={analytics}
          instances={instances}
          logs={logs}
          onNavigate={(tab) => setActiveTab(tab)}
        />
      )}

      {activeTab === 'chat' && (
        <ChatView
          conversations={conversations}
          contacts={contacts}
          leads={leads}
          instances={instances}
          currentUser={auth.user!}
          users={users}
          products={products}
          templates={templates}
          flows={flows}
          initialPhone={targetChatPhone}
          onInitialPhoneHandled={() => setTargetChatPhone(null)}
          onOpenNewLeadWithContact={openNewLeadWithContact}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'kanban' && (
        <KanbanView
          leads={leads}
          pipeline={currentPipeline}
          users={users}
          onOpenNewLeadModal={() => setNewLeadModal(true)}
          onOpenChatWithPhone={openChatWithPhone}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'instances' && (
        <InstancesView
          instances={instances}
          onOpenNewInstanceModal={() => setNewInstanceModal(true)}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'contacts' && (
        <ContactsView
          contacts={contacts}
          onOpenChatWithPhone={openChatWithPhone}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'automations' && (
        <AutomationsView
          automations={automations}
          pipeline={currentPipeline}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'chatbot' && (
        <ChatbotView
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'webhooks' && (
        <WebhooksView
          webhooks={webhooks}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'sdk' && (
        <SdkDocsView />
      )}

      {activeTab === 'users' && (
        <UsersView
          users={users}
          currentUser={auth.user!}
        />
      )}

      {activeTab === 'logs' && (
        <LogsView
          logs={logs}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'settings' && (
        <SettingsView />
      )}

      {activeTab === 'catalog' && (
        <CatalogView
          products={products}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'templates' && (
        <TemplatesView
          templates={templates}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'flows' && (
        <FlowsView
          flows={flows}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'campaigns' && (
        <CampaignsView
          campaigns={campaigns}
          templates={templates}
          instances={instances}
          pipeline={currentPipeline}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'profile' && (
        <BusinessProfileView
          instances={instances}
          onRefresh={refreshAll}
        />
      )}

      {/* Global Modals */}
      {newInstanceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
            <h2 className="text-xl font-bold text-gray-900 mb-4">Nova Instância WhatsApp</h2>
            <form onSubmit={handleCreateInstance} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Nome da Instância</label>
                <input
                  type="text"
                  value={newInstanceName}
                  onChange={(e) => setNewInstanceName(e.target.value)}
                  required
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                  placeholder="Ex: Vendas Matriz"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Provedor</label>
                <select
                  value={newProviderType}
                  onChange={(e) => setNewProviderType(e.target.value as 'baileys' | 'cloud_api')}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                >
                  <option value="baileys">Baileys (WhatsApp Web - QR Code)</option>
                  <option value="cloud_api">Meta Cloud API (Oficial WABA)</option>
                </select>
              </div>
              {newProviderType === 'cloud_api' && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">WABA ID</label>
                    <input
                      type="text"
                      value={newWabaId}
                      onChange={(e) => setNewWabaId(e.target.value)}
                      required
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                      placeholder="waba_123456789"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Phone Number ID</label>
                    <input
                      type="text"
                      value={newPhoneId}
                      onChange={(e) => setNewPhoneId(e.target.value)}
                      required
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                      placeholder="phone_id_123456789"
                    />
                  </div>
                </>
              )}
              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setNewInstanceModal(false)}
                  className="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                >
                  Criar Instância
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {newLeadModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-6 max-h-[90vh] overflow-y-auto">
            <h2 className="text-xl font-bold text-gray-900 mb-4">Nova Oportunidade</h2>
            <form onSubmit={handleCreateLead} className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Título *</label>
                  <input
                    type="text"
                    value={newLeadTitle}
                    onChange={(e) => setNewLeadTitle(e.target.value)}
                    required
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Valor (R$)</label>
                  <input
                    type="number"
                    value={newLeadValue}
                    onChange={(e) => setNewLeadValue(Number(e.target.value))}
                    step="0.01"
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Etapa *</label>
                <select
                  value={newLeadStageId}
                  onChange={(e) => setNewLeadStageId(e.target.value)}
                  required
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                >
                  {currentPipeline.stages.map(stage => (
                    <option key={stage.id} value={stage.id}>{stage.title}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Nome do Contato</label>
                  <input
                    type="text"
                    value={newLeadContactName}
                    onChange={(e) => setNewLeadContactName(e.target.value)}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Telefone</label>
                  <input
                    type="text"
                    value={newLeadContactPhone}
                    onChange={(e) => setNewLeadContactPhone(e.target.value)}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Empresa</label>
                <input
                  type="text"
                  value={newLeadCompany}
                  onChange={(e) => setNewLeadCompany(e.target.value)}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Prioridade</label>
                  <select
                    value={newLeadPriority}
                    onChange={(e) => setNewLeadPriority(e.target.value as Lead['priority'])}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                  >
                    <option value="low">Baixa</option>
                    <option value="medium">Média</option>
                    <option value="high">Alta</option>
                    <option value="urgent">Urgente</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Produto (opcional)</label>
                  <select
                    value={newLeadProductId}
                    onChange={(e) => setNewLeadProductId(e.target.value)}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                  >
                    <option value="">Selecione um produto</option>
                    {products.map(p => (
                      <option key={p.id} value={p.id}>{p.title} - R$ {p.price}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setNewLeadModal(false)}
                  className="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                >
                  Criar Oportunidade
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {commandOpen && (
        <CommandPalette
          open={commandOpen}
          onClose={() => setCommandOpen(false)}
          onNavigate={(tab) => {
            setActiveTab(tab);
            setCommandOpen(false);
          }}
          onOpenChatWithPhone={openChatWithPhone}
          onOpenNewInstanceModal={() => setNewInstanceModal(true)}
          onOpenNewLeadModal={() => setNewLeadModal(true)}
          conversations={conversations}
          leads={leads}
          contacts={contacts}
        />
      )}
    </Layout>
  );
}