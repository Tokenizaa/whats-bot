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
import { CampaignsView } from './components/CampaignsView';
import { CommandPalette } from './components/CommandPalette';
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
  Campaign,
  AuthResponse
} from './types';
import { X, Smartphone, DollarSign, ShieldCheck, Lock, AlertCircle, Plus, UserCog, AlertTriangle, RefreshCw } from 'lucide-react';

const AUTH_STORAGE_KEY = 'waconnect_auth';

interface AuthState {
  user: AuthResponse['user'] | null;
  accessToken: string | null;
  refreshToken: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  needsSetup: boolean;
}

export default function App() {
  const [auth, setAuth] = useState<AuthState>({
    user: null,
    accessToken: null,
    refreshToken: null,
    isAuthenticated: false,
    isLoading: true,
    needsSetup: false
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
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);

  // Global Modals
  const [newInstanceModal, setNewInstanceModal] = useState(false);
  const [newInstanceName, setNewInstanceName] = useState('');
  const [isCreatingInstance, setIsCreatingInstance] = useState(false);
  const [createInstanceError, setCreateInstanceError] = useState('');

  const [newLeadModal, setNewLeadModal] = useState(false);
  const [newLeadTitle, setNewLeadTitle] = useState('');
  const [newLeadValue, setNewLeadValue] = useState(3500);
  const [newLeadStageId, setNewLeadStageId] = useState('stage-novo');
  const [newLeadContactName, setNewLeadContactName] = useState('');
  const [newLeadContactPhone, setNewLeadContactPhone] = useState('');
  const [newLeadCompany, setNewLeadCompany] = useState('');
  const [newLeadPriority, setNewLeadPriority] = useState<Lead['priority']>('medium');
  const [newLeadProductId, setNewLeadProductId] = useState('');

  // Setup primeiro administrador
  const [setupModalOpen, setSetupModalOpen] = useState(false);
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupError, setSetupError] = useState('');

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
    const loadAuth = async () => {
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
              isLoading: false,
              needsSetup: false
            });
            return;
          }
        }
      } catch (e) {
        console.warn('Failed to load auth from storage:', e);
      }

      // Verifica se já existe algum usuário de autenticação cadastrado
      try {
        const me = await api.getMe();
        setAuth({
          user: me.user,
          accessToken: auth.accessToken,
          refreshToken: auth.refreshToken,
          isAuthenticated: true,
          isLoading: false,
          needsSetup: false
        });
        return;
      } catch {
        // Sem sessão válida
      }

      // Se não existe nenhum usuário auth, exige setup do primeiro admin
      const status = await (async () => {
        try {
          const authStatus = await api.getAuthStatus();
          return authStatus.needsSetup;
        } catch {
          // Em caso de erro de rede, não interpretar como ausência de usuários.
          // Retornar false para não exibir setup incorretamente.
          return false;
        }
      })();

      setAuth(prev => ({
        ...prev,
        isLoading: false,
        needsSetup: status
      }));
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
      setCampaigns(camps);
    } catch (err) {
      console.error('[App] Failed to load data:', err);
      if (err instanceof Error && err.message.includes('401')) {
        handleLogout();
      }
    }
  }, [auth.isAuthenticated]);

  useEffect(() => {
    if (auth.isAuthenticated && !auth.needsSetup) {
      refreshAll();
    }
  }, [auth.isAuthenticated, auth.needsSetup, refreshAll]);

  // Server-Sent Events (SSE) live updates
  useEffect(() => {
    if (!auth.isAuthenticated || auth.needsSetup) return;

    let eventSource: EventSource | null = null;
    try {
      const token = auth.accessToken || '';
      eventSource = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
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
  }, [auth.isAuthenticated, auth.needsSetup, refreshAll]);

  const handleSetupFirstAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSetupError('');

    try {
      const result = await api.setupFirstAdmin({
        name: setupName,
        email: setupEmail,
        password: setupPassword
      });

      setSetupModalOpen(false);
      setSetupName('');
      setSetupEmail('');
      setSetupPassword('');

      // Fazer login automático após setup
      const loginResult = await api.login({ email: setupEmail, password: setupPassword });
      setAuth({
        user: loginResult.user,
        accessToken: loginResult.accessToken,
        refreshToken: loginResult.refreshToken,
        isAuthenticated: true,
        isLoading: false,
        needsSetup: false
      });
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : 'Erro ao configurar administrador');
    }
  };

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
        isLoading: false,
        needsSetup: false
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
      isLoading: false,
      needsSetup: false
    });
    setActiveTab('dashboard');
  };

  const handleCreateInstance = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateInstanceError('');

    if (!newInstanceName || newInstanceName.trim().length < 2) {
      setCreateInstanceError('Informe um nome válido para a instância (mínimo 2 caracteres).');
      return;
    }

    const trimmedName = newInstanceName.trim();

    // Evita criação duplicada por cliques repetidos
    if (isCreatingInstance) return;
    setIsCreatingInstance(true);

    try {
      // Verifica se já existe uma instância com esse nome localmente
      const existing = instances.find(i => i.name.toLowerCase() === trimmedName.toLowerCase());
      if (existing) {
        setCreateInstanceError(`Já existe uma instância chamada "${existing.name}".`);
        return;
      }

      await api.createInstance({ name: trimmedName });

      setNewInstanceModal(false);
      setNewInstanceName('');
      setActiveTab('instances');

      // Atualiza a listagem de forma não-bloqueante: o botão já foi liberado
      // pelo finally abaixo, não depende do refreshAll terminar.
      void refreshAll();
    } catch (err: any) {
      const message = err.message || 'Falha ao criar instância. Tente novamente.';

      // Se foi timeout, verifica se a instância foi criada no servidor mesmo assim (idempotência)
      if (message.includes('Tempo limite excedido')) {
        try {
          const insts = await api.getInstances();
          const alreadyExists = insts.find(i => i.name.toLowerCase() === trimmedName.toLowerCase());
          if (alreadyExists) {
            setNewInstanceModal(false);
            setNewInstanceName('');
            setActiveTab('instances');
            void refreshAll();
            return;
          }
        } catch {
          // Ignora erro na verificação de idempotência
        }
      }

      setCreateInstanceError(message);
    } finally {
      setIsCreatingInstance(false);
    }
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

  // Se não há nenhum usuário cadastrado, exige setup do primeiro administrador
  if (auth.needsSetup) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
        <div className="w-full max-w-md">
          <div className="bg-white rounded-2xl shadow-xl p-8">
            <div className="text-center mb-8">
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-emerald-600 mb-4">
                <UserCog className="w-8 h-8 text-white" />
              </div>
              <h1 className="text-2xl font-bold text-gray-900">Configuração Inicial</h1>
              <p className="text-gray-500 mt-1">Crie o primeiro administrador do sistema</p>
            </div>

            <form onSubmit={handleSetupFirstAdmin} className="space-y-5">
              {setupError && (
                <div className="flex items-center gap-2 p-3 bg-red-50 text-red-600 rounded-lg text-sm">
                  <AlertCircle className="w-5 h-5 flex-shrink-0" />
                  <span>{setupError}</span>
                </div>
              )}

              <div>
                <label htmlFor="name" className="block text-sm font-medium text-gray-700 mb-1">
                  Nome completo
                </label>
                <input
                  id="name"
                  type="text"
                  value={setupName}
                  onChange={(e) => setSetupName(e.target.value)}
                  required
                  autoComplete="name"
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none transition-colors"
                  placeholder="Ex: Carlos Silveira"
                />
              </div>

              <div>
                <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1">
                  Email
                </label>
                <input
                  id="email"
                  type="email"
                  value={setupEmail}
                  onChange={(e) => setSetupEmail(e.target.value)}
                  required
                  autoComplete="email"
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none transition-colors"
                  placeholder="seu@empresa.com.br"
                />
              </div>

              <div>
                <label htmlFor="password" className="block text-sm font-medium text-gray-700 mb-1">
                  Senha (mínimo 8 caracteres, maiúscula, minúscula e número)
                </label>
                <input
                  id="password"
                  type="password"
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none transition-colors"
                  placeholder="••••••••"
                />
              </div>

              <button
                type="submit"
                className="w-full py-3 bg-emerald-600 text-white font-medium rounded-lg hover:bg-emerald-700 focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2 transition-colors flex items-center justify-center gap-2"
              >
                <ShieldCheck className="w-5 h-5" />
                <span>Criar Administrador</span>
              </button>
            </form>

            <p className="text-center text-gray-400 text-sm mt-6">
              WA Connect v3.2.0 &copy; 2026
            </p>
          </div>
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

            <p className="text-center text-gray-400 text-sm mt-6">
              WA Connect v3.2.0 &copy; 2026
            </p>
          </div>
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

      {activeTab === 'campaigns' && (
        <CampaignsView
          campaigns={campaigns}
          instances={instances}
          pipeline={currentPipeline}
          onRefresh={refreshAll}
        />
      )}

      {/* Global Modals */}
      {newInstanceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl shadow-xl w-full max-w-md p-6">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-indigo-400">
                <Smartphone className="w-5 h-5" />
                <h2 className="text-xl font-bold text-white mb-0">Nova Conexão WhatsApp (Baileys)</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setNewInstanceModal(false);
                  setCreateInstanceError('');
                  setNewInstanceName('');
                }}
                className="text-gray-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-gray-400 mb-5">
              Crie uma instância Baileys. Após salvar, gere o QR Code e escaneie com o WhatsApp do celular.
            </p>

            {createInstanceError && (
              <div className="mb-4 p-3 rounded-lg bg-rose-950/50 border border-rose-800/50 text-rose-200 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                <span>{createInstanceError}</span>
              </div>
            )}

            <form onSubmit={handleCreateInstance} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">Nome da Instância</label>
                <input
                  type="text"
                  value={newInstanceName}
                  onChange={(e) => setNewInstanceName(e.target.value)}
                  required
                  className="w-full px-4 py-2 border border-[#334155] rounded-lg bg-[#0F172A] text-gray-100 placeholder-gray-500 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                  placeholder="Ex: Vendas Matriz"
                />
              </div>
              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  disabled={isCreatingInstance}
                  onClick={() => {
                    setNewInstanceModal(false);
                    setCreateInstanceError('');
                    setNewInstanceName('');
                  }}
                  className={`flex-1 px-4 py-2 rounded-lg transition-colors ${isCreatingInstance ? 'opacity-50 cursor-not-allowed' : 'border border-[#334155] text-gray-300 hover:text-white hover:bg-[#1E293B]'}`}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isCreatingInstance}
                  className={`flex-1 px-4 py-2 rounded-lg transition-colors ${isCreatingInstance ? 'bg-indigo-600/50 text-white cursor-not-allowed' : 'bg-indigo-600 text-white hover:bg-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500'}`}
                >
                  {isCreatingInstance ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Criando...</span>
                    </>
                  ) : (
                    <>
                      <Plus className="w-4 h-4" />
                      <span>Criar Instância</span>
                    </>
                  )}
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
