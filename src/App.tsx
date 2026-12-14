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
import { api } from './services/api';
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
  Campaign
} from './types';
import { X, Smartphone, DollarSign, ShieldCheck } from 'lucide-react';

export default function App() {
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

  const [currentUser, setCurrentUser] = useState<SystemUser>({
    id: 'user-2',
    name: 'Marina Fontes',
    email: 'marina@empresa.com.br',
    role: 'admin',
    avatar: LOCAL_ASSETS.avatarMarina,
    status: 'active'
  });

  // Global Modals
  const [newInstanceModal, setNewInstanceModal] = useState(false);
  const [newInstanceName, setNewInstanceName] = useState('');
  const [newProviderType, setNewProviderType] = useState<'baileys' | 'cloud_api'>('cloud_api');
  const [newWabaId, setNewWabaId] = useState('waba_102938475620192');
  const [newPhoneId, setNewPhoneId] = useState('phone_id_998877665544');

  const [newLeadModal, setNewLeadModal] = useState(false);
  const [newLeadTitle, setNewLeadTitle] = useState('');
  const [newLeadValue, setNewLeadValue] = useState(3500);
  const [newLeadStageId, setNewLeadStageId] = useState('stage-novo');
  const [newLeadContactName, setNewLeadContactName] = useState('');
  const [newLeadContactPhone, setNewLeadContactPhone] = useState('');
  const [newLeadCompany, setNewLeadCompany] = useState('');
  const [newLeadPriority, setNewLeadPriority] = useState<Lead['priority']>('medium');
  const [newLeadProductId, setNewLeadProductId] = useState('');

  // Load all data
  const refreshAll = useCallback(async () => {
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

      if (usrs.length > 0 && !currentUser.id) {
        setCurrentUser(usrs[0]);
      }
    } catch (err) {
      console.error('[App] Failed to load data:', err);
    }
  }, [currentUser.id]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  // Server-Sent Events (SSE) live updates
  useEffect(() => {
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
  }, [refreshAll]);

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
    setActiveTab('instances');
    refreshAll();
  };

  const handleCreateLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLeadTitle || !newLeadStageId) return;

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
      assignedAgentId: currentUser.id,
      assignedAgentName: currentUser.name,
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

  return (
    <Layout
      activeTab={activeTab}
      setActiveTab={setActiveTab}
      instances={instances}
      conversations={conversations}
      users={users}
      currentUser={currentUser}
      setCurrentUser={setCurrentUser}
      onOpenNewInstanceModal={() => setNewInstanceModal(true)}
      onOpenNewLeadModal={() => setNewLeadModal(true)}
      onOpenCommandPalette={() => setCommandOpen(true)}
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
          currentUser={currentUser}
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
        <ChatbotView onRefresh={refreshAll} />
      )}

      {activeTab === 'webhooks' && (
        <WebhooksView
          webhooks={webhooks}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'sdk' && <SdkDocsView />}

      {activeTab === 'users' && (
        <UsersView
          users={users}
          currentUser={currentUser}
        />
      )}

      {activeTab === 'logs' && (
        <LogsView
          logs={logs}
          onRefresh={refreshAll}
        />
      )}

      {activeTab === 'settings' && <SettingsView />}

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        onNavigate={(tab) => setActiveTab(tab)}
        onOpenChatWithPhone={openChatWithPhone}
        onOpenNewInstanceModal={() => setNewInstanceModal(true)}
        onOpenNewLeadModal={() => setNewLeadModal(true)}
        conversations={conversations}
        leads={leads}
        contacts={contacts}
      />

      {/* Global Modal: Nova Instância Dual-Provider */}
      {newInstanceModal && (
        <div
          className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          onClick={() => setNewInstanceModal(false)}
        >
          <form
            onSubmit={handleCreateInstance}
            onClick={(e) => e.stopPropagation()}
            className="bg-[#111113] border border-zinc-800 rounded-xl w-full max-w-md p-6 shadow-2xl space-y-5 text-xs"
          >
            <div className="flex items-center justify-between pb-3 border-b border-zinc-800">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-emerald-400" />
                <h3 className="font-display text-sm font-semibold text-zinc-100">
                  Adicionar conexão WhatsApp
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setNewInstanceModal(false)}
                aria-label="Fechar"
                className="text-zinc-500 hover:text-zinc-200 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-zinc-400 mb-2 font-medium">Tipo de conexão</label>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setNewProviderType('cloud_api')}
                  className={`p-3 rounded-lg border text-left transition-colors ${
                    newProviderType === 'cloud_api'
                      ? 'border-emerald-500/80 bg-emerald-950/30 text-white'
                      : 'border-zinc-800 bg-[#09090B] text-zinc-400 hover:border-zinc-700'
                  }`}
                >
                  <ShieldCheck className={`w-4 h-4 mb-1.5 ${newProviderType === 'cloud_api' ? 'text-emerald-400' : 'text-zinc-500'}`} />
                  <p className="font-semibold text-xs text-zinc-100">Meta Cloud API</p>
                  <p className="text-[11px] text-zinc-500 mt-0.5">Oficial WABA</p>
                </button>

                <button
                  type="button"
                  onClick={() => setNewProviderType('baileys')}
                  className={`p-3 rounded-lg border text-left transition-colors ${
                    newProviderType === 'baileys'
                      ? 'border-emerald-500/80 bg-emerald-950/30 text-white'
                      : 'border-zinc-800 bg-[#09090B] text-zinc-400 hover:border-zinc-700'
                  }`}
                >
                  <Smartphone className={`w-4 h-4 mb-1.5 ${newProviderType === 'baileys' ? 'text-emerald-400' : 'text-zinc-500'}`} />
                  <p className="font-semibold text-xs text-zinc-100">Baileys Web</p>
                  <p className="text-[11px] text-zinc-500 mt-0.5">QR Code · Multi-device</p>
                </button>
              </div>
            </div>

            <div>
              <label className="block text-zinc-400 mb-1.5">Nome de identificação</label>
              <input
                type="text"
                required
                value={newInstanceName}
                onChange={e => setNewInstanceName(e.target.value)}
                placeholder="Ex: Comercial Principal"
                className="w-full bg-[#09090B] border border-zinc-800 focus:border-emerald-500/70 rounded-lg px-3 py-2 text-zinc-100 placeholder:text-zinc-600"
              />
            </div>

            {newProviderType === 'cloud_api' && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-zinc-400 mb-1.5">WABA ID</label>
                  <input
                    type="text"
                    value={newWabaId}
                    onChange={e => setNewWabaId(e.target.value)}
                    className="w-full bg-[#09090B] border border-zinc-800 focus:border-emerald-500/70 rounded-lg px-3 py-2 text-zinc-100 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400 mb-1.5">Phone Number ID</label>
                  <input
                    type="text"
                    value={newPhoneId}
                    onChange={e => setNewPhoneId(e.target.value)}
                    className="w-full bg-[#09090B] border border-zinc-800 focus:border-emerald-500/70 rounded-lg px-3 py-2 text-zinc-100 font-mono text-[11px]"
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-zinc-800">
              <button
                type="button"
                onClick={() => setNewInstanceModal(false)}
                className="px-3.5 py-2 rounded-lg border border-zinc-800 text-zinc-300 hover:text-white hover:bg-zinc-900 transition-colors"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold transition-colors"
              >
                {newProviderType === 'cloud_api' ? 'Conectar WABA' : 'Criar instância'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Global Modal: Novo Lead */}
      {newLeadModal && (
        <div
          className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          onClick={() => setNewLeadModal(false)}
        >
          <form
            onSubmit={handleCreateLead}
            onClick={(e) => e.stopPropagation()}
            className="bg-[#111113] border border-zinc-800 rounded-xl w-full max-w-lg p-6 shadow-2xl space-y-5 text-xs"
          >
            <div className="flex items-center justify-between pb-3 border-b border-zinc-800">
              <div className="flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-emerald-400" />
                <h3 className="font-display text-sm font-semibold text-zinc-100">
                  Nova oportunidade no funil
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setNewLeadModal(false)}
                aria-label="Fechar"
                className="text-zinc-500 hover:text-zinc-200 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3.5">
              <div>
                <label className="block text-zinc-400 mb-1.5">Título da negociação</label>
                <input
                  type="text"
                  required
                  value={newLeadTitle}
                  onChange={e => setNewLeadTitle(e.target.value)}
                  placeholder="Ex: Assinatura anual Cloud API"
                  className="w-full bg-[#09090B] border border-zinc-800 focus:border-emerald-500/70 rounded-lg px-3 py-2 text-zinc-100 placeholder:text-zinc-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-zinc-400 mb-1.5">Valor estimado (R$)</label>
                  <input
                    type="number"
                    required
                    value={newLeadValue}
                    onChange={e => setNewLeadValue(Number(e.target.value))}
                    className="w-full bg-[#09090B] border border-zinc-800 focus:border-emerald-500/70 rounded-lg px-3 py-2 text-zinc-100 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400 mb-1.5">Produto do catálogo</label>
                  <select
                    value={newLeadProductId}
                    onChange={e => {
                      setNewLeadProductId(e.target.value);
                      const prod = products.find(p => p.id === e.target.value);
                      if (prod) setNewLeadValue(prod.price);
                    }}
                    className="w-full bg-[#09090B] border border-zinc-800 focus:border-emerald-500/70 rounded-lg px-3 py-2 text-zinc-100"
                  >
                    <option value="">Nenhum produto vinculado</option>
                    {products.map(p => (
                      <option key={p.id} value={p.id}>{p.title} (R$ {p.price})</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-zinc-400 mb-1.5">Nome do contato</label>
                  <input
                    type="text"
                    value={newLeadContactName}
                    onChange={e => setNewLeadContactName(e.target.value)}
                    placeholder="Nome do cliente"
                    className="w-full bg-[#09090B] border border-zinc-800 focus:border-emerald-500/70 rounded-lg px-3 py-2 text-zinc-100 placeholder:text-zinc-600"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400 mb-1.5">WhatsApp (com DDI)</label>
                  <input
                    type="text"
                    value={newLeadContactPhone}
                    onChange={e => setNewLeadContactPhone(e.target.value)}
                    placeholder="5511999998888"
                    className="w-full bg-[#09090B] border border-zinc-800 focus:border-emerald-500/70 rounded-lg px-3 py-2 text-zinc-100 font-mono placeholder:text-zinc-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-zinc-400 mb-1.5">Empresa</label>
                  <input
                    type="text"
                    value={newLeadCompany}
                    onChange={e => setNewLeadCompany(e.target.value)}
                    placeholder="Empresa do cliente"
                    className="w-full bg-[#09090B] border border-zinc-800 focus:border-emerald-500/70 rounded-lg px-3 py-2 text-zinc-100 placeholder:text-zinc-600"
                  />
                </div>
                <div>
                  <label className="block text-zinc-400 mb-1.5">Etapa inicial</label>
                  <select
                    value={newLeadStageId}
                    onChange={e => setNewLeadStageId(e.target.value)}
                    className="w-full bg-[#09090B] border border-zinc-800 focus:border-emerald-500/70 rounded-lg px-3 py-2 text-zinc-100"
                  >
                    {currentPipeline.stages.map(s => (
                      <option key={s.id} value={s.id}>{s.title}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-zinc-800">
              <button
                type="button"
                onClick={() => setNewLeadModal(false)}
                className="px-3.5 py-2 rounded-lg border border-zinc-800 text-zinc-300 hover:text-white hover:bg-zinc-900 transition-colors"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold transition-colors"
              >
                Criar oportunidade
              </button>
            </div>
          </form>
        </div>
      )}
    </Layout>
  );
}
