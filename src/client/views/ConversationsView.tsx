import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Info, Paperclip, Plus, Search, Send, X } from 'lucide-react';
import type {
  ConversationDTO,
  InstanceDTO,
  MediaFileDTO,
  MessageDTO,
  MessageStateTransitionDTO,
  UserDTO,
} from '../../shared/contracts';
import { api } from '../services/api';
import { SafeMedia } from '../components/SafeMedia';
import { InstanceStatusText, MessageStateIndicator } from '../components/StatusText';

interface ConversationsViewProps {
  conversations: ConversationDTO[];
  instances: InstanceDTO[];
  currentUser: UserDTO;
  selectedConversationId: string | null;
  onSelectConversation: (id: string | null) => void;
  messagesByConv: Record<string, MessageDTO[]>;
  onLoadMessages: (conversationId: string) => Promise<void>;
  onRefreshConversations: () => Promise<void>;
}

export const ConversationsView: React.FC<ConversationsViewProps> = ({
  conversations,
  instances,
  currentUser,
  selectedConversationId,
  onSelectConversation,
  messagesByConv,
  onLoadMessages,
  onRefreshConversations,
}) => {
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState('');
  const [pendingMedia, setPendingMedia] = useState<MediaFileDTO | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newInstanceId, setNewInstanceId] = useState(instances[0]?.id ?? '');
  const [newTarget, setNewTarget] = useState('');
  const [newName, setNewName] = useState('');
  const [inspectMessage, setInspectMessage] = useState<MessageDTO | null>(null);
  const [transitions, setTransitions] = useState<MessageStateTransitionDTO[]>([]);
  const [loadingTransitions, setLoadingTransitions] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const canSend = currentUser.role !== 'viewer';
  const selectedConversation =
    conversations.find((c) => c.id === selectedConversationId) ?? null;
  const activeInstance = selectedConversation
    ? instances.find((i) => i.id === selectedConversation.instanceId) ?? null
    : null;
  const currentMessages = selectedConversation
    ? messagesByConv[selectedConversation.id] ?? []
    : [];

  useEffect(() => {
    if (!selectedConversationId) return;
    void onLoadMessages(selectedConversationId);
    void api.markConversationRead(selectedConversationId).catch(() => undefined);
  }, [selectedConversationId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [currentMessages.length, selectedConversationId]);

  const filteredConversations = conversations.filter((c) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      c.contactName.toLowerCase().includes(q) ||
      (c.contactPhone ?? '').toLowerCase().includes(q) ||
      c.remoteJid.toLowerCase().includes(q) ||
      (c.lastMessagePreview ?? '').toLowerCase().includes(q)
    );
  });

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedConversation) return;
    setSendError(null);
    setUploading(true);
    try {
      const uploaded = await api.uploadMedia(selectedConversation.instanceId, file);
      setPendingMedia(uploaded);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Erro ao enviar anexo.');
    } finally {
      setUploading(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedConversation) return;
    if (!draft.trim() && !pendingMedia) return;

    setSendError(null);
    setSending(true);
    try {
      const res = await api.sendMessage({
        instanceId: selectedConversation.instanceId,
        conversationId: selectedConversation.id,
        target: selectedConversation.remoteJid,
        body: draft.trim(),
        mediaId: pendingMedia?.id ?? null,
      });
      setDraft('');
      setPendingMedia(null);
      if (res.message.state === 'failed' && res.message.failureReason) {
        setSendError(res.message.failureReason);
      }
      await onLoadMessages(selectedConversation.id);
      await onRefreshConversations();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Falha ao enviar mensagem.');
    } finally {
      setSending(false);
    }
  };

  const handleCreateConversation = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosen = newInstanceId || instances[0]?.id;
    if (!chosen || !newTarget.trim()) return;
    setSendError(null);
    try {
      const res = await api.openConversation({
        instanceId: chosen,
        target: newTarget.trim(),
        displayName: newName.trim() || undefined,
      });
      setNewChatOpen(false);
      setNewTarget('');
      setNewName('');
      await onRefreshConversations();
      onSelectConversation(res.conversation.id);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Erro ao iniciar conversa.');
    }
  };

  const openInspector = async (msg: MessageDTO) => {
    setInspectMessage(msg);
    setLoadingTransitions(true);
    try {
      const res = await api.getMessageTransitions(msg.id);
      setTransitions(res.transitions);
    } catch {
      setTransitions([]);
    } finally {
      setLoadingTransitions(false);
    }
  };

  return (
    <div className="h-[calc(100vh-8.5rem)] min-h-[480px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden flex">
      {/* Conversations list */}
      <aside
        className={`w-full md:w-80 lg:w-96 border-r border-zinc-200 dark:border-zinc-800 flex flex-col shrink-0 ${
          selectedConversation ? 'hidden md:flex' : 'flex'
        }`}
      >
        <div className="p-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center gap-2">
          <div className="flex-1 flex items-center gap-2 px-2.5 py-1.5 rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
            <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar conversa..."
              className="w-full text-xs bg-transparent focus:outline-none"
            />
          </div>
          {canSend && instances.length > 0 && (
            <button
              type="button"
              onClick={() => setNewChatOpen(true)}
              className="p-2 rounded-md border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0"
              title="Nova conversa"
            >
              <Plus className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-zinc-200 dark:divide-zinc-800">
          {filteredConversations.length === 0 ? (
            <div className="p-6 text-center text-xs text-zinc-500 dark:text-zinc-400">
              Nenhuma conversa registrada.
            </div>
          ) : (
            filteredConversations.map((conv) => {
              const isSelected = conv.id === selectedConversationId;
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => onSelectConversation(conv.id)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    isSelected
                      ? 'bg-zinc-100 dark:bg-zinc-800/80'
                      : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                      {conv.contactName}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-zinc-500 shrink-0">
                      {conv.lastMessageAt
                        ? new Date(conv.lastMessageAt).toLocaleTimeString('pt-BR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : ''}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                    <span className="truncate">
                      {conv.lastMessagePreview || conv.contactPhone || conv.remoteJid}
                    </span>
                    {conv.unreadCount > 0 && (
                      <span className="font-mono text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums shrink-0">
                        {conv.unreadCount}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-400 dark:text-zinc-500 truncate">
                    {conv.instanceName}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Active thread */}
      <section
        className={`flex-1 flex flex-col min-w-0 ${
          selectedConversation ? 'flex' : 'hidden md:flex'
        }`}
      >
        {!selectedConversation ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              Selecione uma conversa
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 max-w-xs">
              Visualize histórico persistido, envie anexos e acompanhe o status real de entrega de cada mensagem.
            </p>
          </div>
        ) : (
          <>
            <header className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => onSelectConversation(null)}
                  className="md:hidden p-1.5 rounded border border-zinc-200 dark:border-zinc-800"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                    {selectedConversation.contactName}
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono truncate">
                    {selectedConversation.contactPhone ?? selectedConversation.remoteJid} ·{' '}
                    {selectedConversation.instanceName}
                  </div>
                </div>
              </div>
              {activeInstance && <InstanceStatusText status={activeInstance.status} />}
            </header>

            <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-zinc-50/70 dark:bg-zinc-950/60">
              {currentMessages.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  Nenhuma mensagem nesta conversa ainda.
                </div>
              ) : (
                currentMessages.map((msg) => {
                  const isOut = msg.direction === 'outbound';
                  return (
                    <div
                      key={msg.id}
                      className={`flex ${isOut ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[82%] sm:max-w-[68%] rounded-lg px-3.5 py-2.5 border text-sm space-y-1.5 ${
                          isOut
                            ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 border-zinc-900 dark:border-zinc-200'
                            : 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 border-zinc-200 dark:border-zinc-800'
                        }`}
                      >
                        {msg.media && <SafeMedia media={msg.media} />}
                        {msg.body && (
                          <p className="whitespace-pre-wrap break-words leading-relaxed">
                            {msg.body}
                          </p>
                        )}
                        {msg.state === 'failed' && msg.failureReason && (
                          <p className="text-[11px] text-red-300 dark:text-red-600">
                            {msg.failureReason}
                          </p>
                        )}
                        <div className="flex items-center justify-end gap-2 pt-0.5 text-[11px] opacity-75">
                          <span className="font-mono tabular-nums">
                            {new Date(msg.providerTimestamp ?? msg.createdAt).toLocaleTimeString(
                              'pt-BR',
                              { hour: '2-digit', minute: '2-digit' }
                            )}
                          </span>
                          {isOut && <MessageStateIndicator state={msg.state} />}
                          <button
                            type="button"
                            onClick={() => openInspector(msg)}
                            className="hover:opacity-100 opacity-70"
                            title="Inspecionar trilha de transições"
                          >
                            <Info className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {sendError && (
              <div className="px-4 py-2 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border-t border-red-200 dark:border-red-900/60 flex items-center justify-between">
                <span>{sendError}</span>
                <button type="button" onClick={() => setSendError(null)}>
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {pendingMedia && (
              <div className="px-4 py-2 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 flex items-center justify-between text-xs">
                <span className="truncate">
                  Anexo pronto: <strong className="font-medium">{pendingMedia.originalName}</strong> (
                  {(pendingMedia.sizeBytes / 1024).toFixed(0)} KB)
                </span>
                <button
                  type="button"
                  onClick={() => setPendingMedia(null)}
                  className="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {canSend && (
              <form
                onSubmit={handleSend}
                className="p-3 border-t border-zinc-200 dark:border-zinc-800 flex items-center gap-2 bg-white dark:bg-zinc-900"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  onChange={handleUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="p-2 rounded-md border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 shrink-0"
                  title="Anexar arquivo ou mídia"
                >
                  <Paperclip className="w-4 h-4" />
                </button>
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={
                    activeInstance?.status === 'connected'
                      ? 'Digite sua mensagem...'
                      : 'Instância desconectada (envio registrará falha real)'
                  }
                  className="flex-1 px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-emerald-600"
                />
                <button
                  type="submit"
                  disabled={sending || uploading || (!draft.trim() && !pendingMedia)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Send className="w-4 h-4" />
                  Enviar
                </button>
              </form>
            )}
          </>
        )}
      </section>

      {newChatOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateConversation}
            className="w-full max-w-sm bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-5 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Nova conversa</h3>
              <button type="button" onClick={() => setNewChatOpen(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs text-zinc-500 mb-1">Instância</label>
              <select
                value={newInstanceId || instances[0]?.id || ''}
                onChange={(e) => setNewInstanceId(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
              >
                {instances.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-500 mb-1">Número ou JID</label>
              <input
                type="text"
                required
                value={newTarget}
                onChange={(e) => setNewTarget(e.target.value)}
                placeholder="5511999999999"
                className="w-full px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-500 mb-1">Nome (opcional)</label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Cliente"
                className="w-full px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2 text-sm font-medium rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900"
            >
              Abrir conversa
            </button>
          </form>
        </div>
      )}

      {inspectMessage && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
              <div>
                <h3 className="text-sm font-semibold">Evidência de transições</h3>
                <p className="text-[11px] font-mono text-zinc-500">
                  ID interno: {inspectMessage.id} · Provedor: {inspectMessage.providerMessageId ?? '—'}
                </p>
              </div>
              <button type="button" onClick={() => setInspectMessage(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-zinc-200 dark:divide-zinc-800 text-xs">
              {loadingTransitions ? (
                <div className="p-6 text-center text-zinc-500">Carregando transições...</div>
              ) : transitions.length === 0 ? (
                <div className="p-6 text-center text-zinc-500">Sem transições registradas.</div>
              ) : (
                transitions.map((t) => (
                  <div key={t.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-mono font-medium">
                        {t.previousState ?? 'init'} → {t.newState}
                      </div>
                      <div className="text-[11px] text-zinc-500 font-mono">
                        Evento: {t.eventReceived}
                      </div>
                      {t.failureReason && (
                        <div className="text-[11px] text-red-600 dark:text-red-400">
                          {t.failureReason}
                        </div>
                      )}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-zinc-500">
                      {new Date(t.timestamp).toLocaleString('pt-BR')}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
