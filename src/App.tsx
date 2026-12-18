import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Server,
  Settings,
  Sun,
  Users,
  X,
} from 'lucide-react';
import type {
  AuthSessionDTO,
  ContactDTO,
  ConversationDTO,
  HealthReportDTO,
  InstanceDTO,
  MessageDTO,
  MetricsReportDTO,
  UserDTO,
  WsServerEvent,
} from './shared/contracts';
import { api } from './client/services/api';
import { useRealtimeEvents } from './client/hooks/useRealtime';
import { AuthGate } from './client/components/AuthGate';
import { OverviewView } from './client/views/OverviewView';
import { ConversationsView } from './client/views/ConversationsView';
import { InstancesView } from './client/views/InstancesView';
import { ContactsView } from './client/views/ContactsView';
import { ReportsView } from './client/views/ReportsView';
import { SettingsView } from './client/views/SettingsView';

type NavTab = 'overview' | 'conversations' | 'instances' | 'contacts' | 'reports' | 'settings';

const NAV_ITEMS: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'overview', label: 'Visão geral', icon: LayoutDashboard },
  { id: 'conversations', label: 'Conversas', icon: MessageSquare },
  { id: 'instances', label: 'Instâncias', icon: Server },
  { id: 'contacts', label: 'Contatos', icon: Users },
  { id: 'reports', label: 'Relatórios', icon: BarChart3 },
  { id: 'settings', label: 'Configurações', icon: Settings },
];

export function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('waconnect_theme');
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  const [checkingSetup, setCheckingSetup] = useState(true);
  const [needsInitialAdmin, setNeedsInitialAdmin] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<UserDTO | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [instances, setInstances] = useState<InstanceDTO[]>([]);
  const [conversations, setConversations] = useState<ConversationDTO[]>([]);
  const [contacts, setContacts] = useState<ContactDTO[]>([]);
  const [metrics, setMetrics] = useState<MetricsReportDTO | null>(null);
  const [health, setHealth] = useState<HealthReportDTO | null>(null);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [messagesByConv, setMessagesByConv] = useState<Record<string, MessageDTO[]>>({});

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('waconnect_theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const handleSessionReset = useCallback(() => {
    api.setToken(null);
    setToken(null);
    setCurrentUser(null);
    setInstances([]);
    setConversations([]);
    setContacts([]);
    setMetrics(null);
    setHealth(null);
    setMessagesByConv({});
    setSelectedConversationId(null);
    void api.getSetupStatus().then((res) => setNeedsInitialAdmin(res.needsInitialAdmin));
  }, []);

  useEffect(() => {
    api.setUnauthorizedHandler(handleSessionReset);
    api
      .getSetupStatus()
      .then((res) => setNeedsInitialAdmin(res.needsInitialAdmin))
      .catch(() => setNeedsInitialAdmin(false))
      .finally(() => setCheckingSetup(false));
  }, [handleSessionReset]);

  const refreshAll = useCallback(async () => {
    if (!api.getToken()) return;
    const [instRes, convRes, contactRes, metricsRes, healthRes] = await Promise.all([
      api.listInstances(),
      api.listConversations(),
      api.listContacts(),
      api.getMetrics(),
      api.getHealth(),
    ]);
    setInstances(instRes.instances);
    setConversations(convRes.conversations);
    setContacts(contactRes.contacts);
    setMetrics(metricsRes.metrics);
    setHealth(healthRes);
  }, []);

  useEffect(() => {
    if (token && currentUser) {
      void refreshAll();
    }
  }, [token, currentUser, refreshAll]);

  const loadMessagesForConversation = useCallback(async (conversationId: string) => {
    const res = await api.listMessages(conversationId);
    setMessagesByConv((prev) => ({
      ...prev,
      [conversationId]: res.messages,
    }));
  }, []);

  const handleRealtimeEvent = useCallback((event: WsServerEvent) => {
    if (event.type === 'instance.updated') {
      setInstances((prev) => {
        const exists = prev.some((i) => i.id === event.instance.id);
        return exists
          ? prev.map((i) => (i.id === event.instance.id ? event.instance : i))
          : [event.instance, ...prev];
      });
      void api.getMetrics().then((r) => setMetrics(r.metrics)).catch(() => undefined);
    } else if (event.type === 'instance.deleted') {
      setInstances((prev) => prev.filter((i) => i.id !== event.instanceId));
      void api.getMetrics().then((r) => setMetrics(r.metrics)).catch(() => undefined);
    } else if (event.type === 'conversation.updated') {
      setConversations((prev) => {
        const filtered = prev.filter((c) => c.id !== event.conversation.id);
        return [event.conversation, ...filtered].sort((a, b) =>
          (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt)
        );
      });
    } else if (event.type === 'message.created') {
      setMessagesByConv((prev) => {
        const list = prev[event.message.conversationId] ?? [];
        if (list.some((m) => m.id === event.message.id)) return prev;
        return {
          ...prev,
          [event.message.conversationId]: [...list, event.message],
        };
      });
      void api.getMetrics().then((r) => setMetrics(r.metrics)).catch(() => undefined);
    } else if (event.type === 'message.updated') {
      setMessagesByConv((prev) => {
        const list = prev[event.message.conversationId];
        if (!list) return prev;
        return {
          ...prev,
          [event.message.conversationId]: list.map((m) =>
            m.id === event.message.id ? event.message : m
          ),
        };
      });
      void api.getMetrics().then((r) => setMetrics(r.metrics)).catch(() => undefined);
    } else if (event.type === 'message.transition') {
      void api.getMetrics().then((r) => setMetrics(r.metrics)).catch(() => undefined);
    } else if (event.type === 'contact.updated') {
      setContacts((prev) => {
        const exists = prev.some((c) => c.id === event.contact.id);
        return exists
          ? prev.map((c) => (c.id === event.contact.id ? event.contact : c))
          : [event.contact, ...prev];
      });
    }
  }, []);

  useRealtimeEvents(token, handleRealtimeEvent);

  const handleAuthenticated = (session: AuthSessionDTO) => {
    api.setToken(session.token);
    setToken(session.token);
    setCurrentUser(session.user);
    setNeedsInitialAdmin(false);
  };

  const handleLogout = async () => {
    await api.logout();
    handleSessionReset();
  };

  const handleOpenChatFromContact = async (
    instanceId: string,
    targetJid: string,
    displayName: string
  ) => {
    const res = await api.openConversation({ instanceId, target: targetJid, displayName });
    await refreshAll();
    setSelectedConversationId(res.conversation.id);
    setActiveTab('conversations');
  };

  if (checkingSetup) {
    return (
      <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 flex items-center justify-center text-xs text-zinc-500">
        Carregando WA Connect...
      </div>
    );
  }

  if (!token || !currentUser) {
    return (
      <AuthGate
        needsInitialAdmin={needsInitialAdmin}
        theme={theme}
        onToggleTheme={toggleTheme}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const currentNav = NAV_ITEMS.find((item) => item.id === activeTab)!;

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex w-60 shrink-0 border-r border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 flex-col justify-between">
        <div>
          <div className="h-14 px-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="text-sm font-semibold tracking-tight">WA Connect</span>
            <span className="font-mono text-[11px] text-zinc-400">v1</span>
          </div>

          <nav className="p-2.5 space-y-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-md transition-colors ${
                    active
                      ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 hover:text-zinc-900 dark:hover:text-zinc-100'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
          <div className="px-1">
            <div className="text-xs font-medium truncate">{currentUser.name}</div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate font-mono">
              {currentUser.role} · {currentUser.email}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleTheme}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{theme === 'dark' ? 'Claro' : 'Escuro'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="p-1.5 rounded-md border border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-red-600 dark:hover:text-red-400"
              title="Sair"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 max-w-[80vw] bg-white dark:bg-zinc-900 border-r border-zinc-200 dark:border-zinc-800 flex flex-col justify-between z-10">
            <div>
              <div className="h-14 px-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
                <span className="text-sm font-semibold">WA Connect</span>
                <button type="button" onClick={() => setMobileMenuOpen(false)}>
                  <X className="w-4 h-4" />
                </button>
              </div>
              <nav className="p-2.5 space-y-0.5">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-md ${
                        active
                          ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900'
                          : 'text-zinc-600 dark:text-zinc-400'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>
            <div className="p-3 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
              <button
                type="button"
                onClick={toggleTheme}
                className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded border border-zinc-200 dark:border-zinc-800"
              >
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                {theme === 'dark' ? 'Claro' : 'Escuro'}
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex items-center gap-1 text-xs text-red-600 dark:text-red-400 px-2.5 py-1.5"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sair
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 px-4 sm:px-6 border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-1.5 rounded border border-zinc-200 dark:border-zinc-800"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400 whitespace-nowrap truncate">
              <span>WA Connect</span>
              <span>/</span>
              <h1 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {currentNav.label}
              </h1>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void refreshAll()}
            className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
          >
            Atualizar dados
          </button>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto">
          {activeTab === 'overview' && (
            <OverviewView
              metrics={metrics}
              health={health}
              instances={instances}
              onNavigate={(tab) => setActiveTab(tab)}
            />
          )}
          {activeTab === 'conversations' && (
            <ConversationsView
              conversations={conversations}
              instances={instances}
              currentUser={currentUser}
              selectedConversationId={selectedConversationId}
              onSelectConversation={setSelectedConversationId}
              messagesByConv={messagesByConv}
              onLoadMessages={loadMessagesForConversation}
              onRefreshConversations={refreshAll}
            />
          )}
          {activeTab === 'instances' && (
            <InstancesView
              instances={instances}
              currentUser={currentUser}
              onRefresh={refreshAll}
            />
          )}
          {activeTab === 'contacts' && (
            <ContactsView
              contacts={contacts}
              instances={instances}
              currentUser={currentUser}
              onRefresh={refreshAll}
              onOpenChat={handleOpenChatFromContact}
            />
          )}
          {activeTab === 'reports' && <ReportsView metrics={metrics} />}
          {activeTab === 'settings' && (
            <SettingsView
              currentUser={currentUser}
              theme={theme}
              onToggleTheme={toggleTheme}
              health={health}
              instances={instances}
              onRefreshHealth={refreshAll}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default App;
