import React, { useState, useEffect, useRef } from 'react';
import { 
  Search, 
  Send, 
  Paperclip, 
  Mic, 
  Check, 
  CheckCheck, 
  FileText, 
  MapPin, 
  Sparkles, 
  UserPlus, 
  Star, 
  UserCheck, 
  Phone, 
  Tag, 
  Clock, 
  Building, 
  Mail, 
  AlertCircle,
  ExternalLink,
  Smile,
  X,
  Play,
  Pause,
  ShoppingBag,
  FileCheck2,
  Layers,
  MousePointerClick,
  ShieldCheck,
  Radio,
  AlertTriangle
} from 'lucide-react';
import { 
  Conversation, 
  ChatMessage, 
  Contact, 
  Lead, 
  WhatsAppInstance, 
  SystemUser, 
  ProductItem, 
  WhatsAppTemplate, 
  WhatsAppFlow 
} from '../types';
import { api } from '../services/api';
import { SafeAvatar, resolveProductImageSrc } from './SafeMedia';

interface ChatViewProps {
  conversations: Conversation[];
  contacts: Contact[];
  leads: Lead[];
  instances: WhatsAppInstance[];
  currentUser: SystemUser;
  users: SystemUser[];
  products?: ProductItem[];
  templates?: WhatsAppTemplate[];
  flows?: WhatsAppFlow[];
  initialPhone?: string | null;
  onInitialPhoneHandled?: () => void;
  onOpenNewLeadWithContact: (contact: Contact) => void;
  onRefresh: () => void;
}

export const ChatView: React.FC<ChatViewProps> = ({
  conversations,
  contacts,
  leads,
  instances,
  currentUser,
  users,
  products = [],
  templates = [],
  flows = [],
  initialPhone,
  onInitialPhoneHandled,
  onOpenNewLeadWithContact,
  onRefresh
}) => {
  const [selectedConvId, setSelectedConvId] = useState<string>(conversations[0]?.id || '');
  const [activeTab, setActiveTab] = useState<'all' | 'mine' | 'unread' | 'closed'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isGeneratingAi, setIsGeneratingAi] = useState(false);
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [showDetailsDrawer, setShowDetailsDrawer] = useState(true);
  const [isPlayingAudio, setIsPlayingAudio] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Business Action Modals
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [catalogModalOpen, setCatalogModalOpen] = useState(false);
  const [flowModalOpen, setFlowModalOpen] = useState(false);
  const [interactiveModalOpen, setInteractiveModalOpen] = useState(false);

  // Interactive message state
  const [interHeader, setInterHeader] = useState('Escolha uma das opções abaixo:');
  const [interBtn1, setInterBtn1] = useState('Ver Planos');
  const [interBtn2, setInterBtn2] = useState('Falar com Consultor');

  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!initialPhone || conversations.length === 0) return;
    const digits = initialPhone.replace(/\D/g, '');
    const match = conversations.find(
      c => c.contactPhone === initialPhone || c.contactPhone.replace(/\D/g, '') === digits
    );
    if (match) {
      setSelectedConvId(match.id);
      setActiveTab('all');
    } else {
      setSearchTerm(initialPhone);
    }
    onInitialPhoneHandled?.();
  }, [initialPhone, conversations, onInitialPhoneHandled]);

  const currentConv = conversations.find(c => c.id === selectedConvId);
  const currentContact = contacts.find(c => c.phone === currentConv?.contactPhone);
  const currentLead = leads.find(l => l.contactPhone === currentConv?.contactPhone);
  const currentInstance = instances.find(i => i.id === currentConv?.instanceId) || instances[0];

  useEffect(() => {
    if (selectedConvId) {
      api.getMessages(selectedConvId).then(msgs => {
        setMessages(msgs);
        scrollToBottom();
      });
      api.markConversationRead(selectedConvId);
      setErrorMessage(null);
    }
  }, [selectedConvId]);

  const scrollToBottom = () => {
    setTimeout(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, 100);
  };

  const handleSendMessage = async (textToSend?: string) => {
    const text = textToSend || inputText;
    if (!text.trim() || !currentConv) return;

    setIsSending(true);
    setErrorMessage(null);
    try {
      const activeInstance = currentInstance || instances[0];

      const newMsg = await api.sendMessage({
        instanceId: activeInstance.id,
        to: currentConv.contactPhone,
        text: text.trim(),
        type: 'text'
      });

      setMessages(prev => [...prev, newMsg]);
      setInputText('');
      scrollToBottom();
      onRefresh();
    } catch (err: any) {
      setErrorMessage(err.message || 'Erro ao enviar mensagem.');
    } finally {
      setIsSending(false);
    }
  };

  const handleSendTemplate = async (tpl: WhatsAppTemplate) => {
    if (!currentConv) return;
    setTemplateModalOpen(false);
    setErrorMessage(null);
    try {
      const activeInstance = currentInstance || instances[0];
      const newMsg = await api.sendTemplate({
        instanceId: activeInstance.id,
        to: currentConv.contactPhone,
        templateId: tpl.id,
        parameters: [currentConv.contactName, 'WA Connect Pro', 'R$ 997,00']
      });
      setMessages(prev => [...prev, newMsg]);
      scrollToBottom();
      onRefresh();
    } catch (err: any) {
      setErrorMessage(err.message || 'Erro ao enviar template.');
    }
  };

  const handleSendProduct = async (prod: ProductItem) => {
    if (!currentConv) return;
    setCatalogModalOpen(false);
    try {
      const activeInstance = currentInstance || instances[0];
      const newMsg = await api.sendProduct({
        instanceId: activeInstance.id,
        to: currentConv.contactPhone,
        productId: prod.id
      });
      setMessages(prev => [...prev, newMsg]);
      scrollToBottom();
      onRefresh();
    } catch (err: any) {
      setErrorMessage(err.message || 'Erro ao enviar produto.');
    }
  };

  const handleSendFlow = async (flow: WhatsAppFlow) => {
    if (!currentConv) return;
    setFlowModalOpen(false);
    try {
      const activeInstance = currentInstance || instances[0];
      const newMsg = await api.sendFlow({
        instanceId: activeInstance.id,
        to: currentConv.contactPhone,
        flowId: flow.id
      });
      setMessages(prev => [...prev, newMsg]);
      scrollToBottom();
      onRefresh();
    } catch (err: any) {
      setErrorMessage(err.message || 'Erro ao enviar flow.');
    }
  };

  const handleSendInteractiveButtons = async () => {
    if (!currentConv) return;
    setInteractiveModalOpen(false);
    try {
      const activeInstance = currentInstance || instances[0];
      const newMsg = await api.sendInteractive({
        instanceId: activeInstance.id,
        to: currentConv.contactPhone,
        interactiveData: {
          type: 'buttons',
          header: interHeader,
          footer: 'Selecione tocando em um botão:',
          buttons: [
            { id: 'b1', title: interBtn1, type: 'reply' },
            { id: 'b2', title: interBtn2, type: 'reply' }
          ]
        }
      });
      setMessages(prev => [...prev, newMsg]);
      scrollToBottom();
      onRefresh();
    } catch (err: any) {
      setErrorMessage(err.message || 'Erro ao enviar interativo.');
    }
  };

  const handleAiCopilot = async () => {
    if (!currentConv) return;
    setIsGeneratingAi(true);

    const lastReceived = [...messages].reverse().find(m => !m.fromMe)?.content || 'Gostaria de saber mais sobre a Cloud API e preços.';

    try {
      const suggestion = await api.getAiCopilotSuggestion(lastReceived);
      if (suggestion) {
        setInputText(suggestion);
      }
    } catch (err) {
      console.error('AI copilot error:', err);
    } finally {
      setIsGeneratingAi(false);
    }
  };

  const handleTransfer = async (agent: SystemUser) => {
    if (!currentConv) return;
    await api.assignConversation(currentConv.id, agent.id, agent.name);
    setShowTransferModal(false);
    onRefresh();
  };

  const handleCloseConversation = async () => {
    if (!currentConv) return;
    await api.closeConversation(currentConv.id);
    onRefresh();
  };

  const handleToggleFavorite = async () => {
    if (!currentConv) return;
    await api.toggleConversationFavorite(currentConv.id);
    onRefresh();
  };

  // Filter conversations
  const filteredConversations = conversations.filter(conv => {
    if (searchTerm) {
      const match = conv.contactName.toLowerCase().includes(searchTerm.toLowerCase()) ||
                    conv.contactPhone.includes(searchTerm) ||
                    (conv.lastMessage && conv.lastMessage.toLowerCase().includes(searchTerm.toLowerCase()));
      if (!match) return false;
    }

    if (activeTab === 'mine') return conv.assignedAgentId === currentUser.id;
    if (activeTab === 'unread') return (conv.unreadCount || 0) > 0;
    if (activeTab === 'closed') return conv.status === 'closed';
    return conv.status !== 'closed';
  });

  const isCloudApi = currentInstance?.provider === 'cloud_api';
  const isWindowOpen = currentConv?.isWindowOpen ?? true;

  return (
    <div className="flex h-full w-full bg-[#0B1120] overflow-hidden">
      {/* 1. LEFT COLUMN: CONVERSATIONS LIST */}
      <div className="w-80 lg:w-96 bg-[#0F172A] border-r border-[#1E293B] flex flex-col shrink-0">
        <div className="p-3.5 border-b border-[#1E293B] space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white tracking-wide">Mensagens & Conversas</h2>
            <span className="text-[11px] font-medium text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
              {conversations.filter(c => (c.unreadCount || 0) > 0).length} não lidas
            </span>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              placeholder="Buscar conversa ou telefone..."
              className="w-full bg-[#1E293B] border border-[#334155] rounded-lg pl-9 pr-3 py-1.5 text-xs text-white placeholder-gray-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>

          <div className="flex items-center space-x-1 text-xs">
            {[
              { id: 'all', label: 'Todas' },
              { id: 'mine', label: 'Minhas' },
              { id: 'unread', label: 'Não lidas' },
              { id: 'closed', label: 'Encerradas' },
            ].map(tab => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                className={`flex-1 py-1 rounded-md text-[11px] font-medium transition ${
                  activeTab === tab.id
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-gray-400 hover:text-white hover:bg-[#1E293B]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Conversation List */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#1E293B]/40 scrollbar-thin scrollbar-thumb-gray-800">
          {filteredConversations.length === 0 ? (
            <div className="p-8 text-center text-xs text-gray-500">
              Nenhuma conversa encontrada neste filtro.
            </div>
          ) : (
            filteredConversations.map(conv => {
              const isSelected = conv.id === selectedConvId;
              const convInst = instances.find(i => i.id === conv.instanceId);

              return (
                <div
                  key={conv.id}
                  onClick={() => setSelectedConvId(conv.id)}
                  className={`p-3 cursor-pointer transition-colors flex items-start space-x-3 group ${
                    isSelected 
                      ? 'bg-indigo-950/40 border-l-2 border-indigo-500' 
                      : 'hover:bg-[#1E293B]/60'
                  }`}
                >
                  <div className="relative shrink-0">
                    <SafeAvatar name={conv.contactName} src={conv.contactAvatar} size="lg" />
                    {conv.unreadCount > 0 && (
                      <span className="absolute -top-1 -right-1 w-4 h-4 bg-emerald-500 text-white rounded-full text-[9px] font-bold flex items-center justify-center shadow">
                        {conv.unreadCount}
                      </span>
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between mb-0.5">
                      <div className="flex items-center space-x-1.5 truncate">
                        <p className={`text-xs font-semibold truncate ${isSelected ? 'text-white' : 'text-gray-200'}`}>
                          {conv.contactName}
                        </p>
                        {convInst?.provider === 'cloud_api' && (
                          <span title="Meta Cloud API Oficial">
                            <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] text-gray-400 shrink-0">
                        {conv.lastMessageTimestamp ? new Date(conv.lastMessageTimestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                      </span>
                    </div>

                    <p className="text-[11px] text-gray-400 truncate mb-1.5">
                      {conv.lastMessage || 'Conversa iniciada'}
                    </p>

                    <div className="flex items-center space-x-1.5">
                      <span className={`text-[9px] px-1.5 py-0.2 rounded font-semibold border ${
                        convInst?.provider === 'cloud_api'
                          ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                          : 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20'
                      }`}>
                        {convInst?.provider === 'cloud_api' ? 'Cloud API' : 'Baileys'}
                      </span>
                      {conv.tags?.slice(0, 2).map((tag, i) => (
                        <span key={i} className="text-[9px] px-1.5 py-0.2 rounded bg-gray-800 text-gray-300 border border-gray-700">
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* 2. MIDDLE COLUMN: ACTIVE CHAT */}
      <div className="flex-1 flex flex-col bg-[#0B1120] min-w-0">
        {currentConv ? (
          <>
            {/* Top Bar with Provider & 24h Window Indicator */}
            <div className="h-14 border-b border-[#1E293B] bg-[#0F172A] px-5 flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-3">
                <SafeAvatar name={currentConv.contactName} src={currentConv.contactAvatar} size="lg" className="w-9 h-9" />
                <div>
                  <div className="flex items-center space-x-2">
                    <h3 className="text-sm font-semibold text-white">{currentConv.contactName}</h3>
                    {isCloudApi ? (
                      <span className="text-[10px] text-emerald-400 font-medium px-2 py-0.2 rounded bg-emerald-500/10 border border-emerald-500/20 flex items-center gap-1">
                        <ShieldCheck className="w-3 h-3 text-emerald-400" />
                        <span>Meta Cloud API Oficial</span>
                      </span>
                    ) : (
                      <span className="text-[10px] text-indigo-400 font-medium px-2 py-0.2 rounded bg-indigo-500/10 border border-indigo-500/20">
                        Baileys Web
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-400">+{currentConv.contactPhone} • Atendente: {currentConv.assignedAgentName || 'Sem atendente'}</p>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center space-x-2">
                <button
                  onClick={handleAiCopilot}
                  disabled={isGeneratingAi}
                  className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white text-xs font-semibold shadow transition disabled:opacity-50"
                  title="Gerar sugestão inteligente com Gemini"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{isGeneratingAi ? 'Pensando...' : 'Copilot IA'}</span>
                </button>

                <button
                  onClick={() => setShowTransferModal(true)}
                  className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-[#1E293B] transition"
                  title="Transferir atendimento"
                >
                  <UserCheck className="w-4 h-4" />
                </button>

                <button
                  onClick={handleToggleFavorite}
                  className={`p-1.5 rounded-lg transition ${currentConv.isFavorite ? 'text-amber-400' : 'text-gray-400 hover:text-white hover:bg-[#1E293B]'}`}
                  title="Favoritar conversa"
                >
                  <Star className="w-4 h-4" />
                </button>

                <button
                  onClick={handleCloseConversation}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-300 hover:text-white bg-[#1E293B] hover:bg-rose-900/40 hover:text-rose-300 transition border border-[#334155]"
                >
                  Encerrar
                </button>

                <button
                  onClick={() => setShowDetailsDrawer(!showDetailsDrawer)}
                  className={`p-1.5 rounded-lg transition ${showDetailsDrawer ? 'text-indigo-400 bg-[#1E293B]' : 'text-gray-400 hover:text-white'}`}
                  title="Detalhes do contato e CRM"
                >
                  <ExternalLink className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* 24-HOUR SERVICE WINDOW ALERT BANNER */}
            {isCloudApi && (
              <div className={`px-4 py-2 border-b flex items-center justify-between text-xs ${
                isWindowOpen
                  ? 'bg-emerald-950/30 border-emerald-800/30 text-emerald-300'
                  : 'bg-amber-950/40 border-amber-800/40 text-amber-200'
              }`}>
                <div className="flex items-center space-x-2">
                  {isWindowOpen ? (
                    <>
                      <Clock className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Janela de Atendimento de 24h Aberta (Mensagens livres e conversação direta permitidas).</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                      <span>
                        <strong>Janela de 24h Encerrada:</strong> Mensagens livres bloqueadas pela Meta. Utilize um <strong>Template Oficial Aprovado</strong> para reengajar este contato.
                      </span>
                    </>
                  )}
                </div>

                {!isWindowOpen && (
                  <button
                    onClick={() => setTemplateModalOpen(true)}
                    className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-bold text-[11px] shrink-0 shadow"
                  >
                    Selecionar Template
                  </button>
                )}
              </div>
            )}

            {/* Error Message Notification */}
            {errorMessage && (
              <div className="px-4 py-2 bg-rose-950/50 border-b border-rose-800/50 text-rose-200 text-xs flex items-center justify-between">
                <span>{errorMessage}</span>
                <button onClick={() => setErrorMessage(null)} className="text-rose-400 hover:text-white font-bold ml-2">×</button>
              </div>
            )}

            {/* Messages Feed */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#0B1120] bg-[radial-gradient(#1E293B_1px,transparent_1px)] [background-size:16px_16px] scrollbar-thin scrollbar-thumb-gray-800">
              {messages.map(msg => {
                const isMe = msg.fromMe;
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[78%] rounded-2xl p-3 shadow-md text-xs relative ${
                        isMe
                          ? 'bg-emerald-900/60 text-emerald-100 border border-emerald-700/40 rounded-tr-none'
                          : 'bg-[#1E293B] text-gray-100 border border-[#334155] rounded-tl-none'
                      }`}
                    >
                      {/* 1. Official Template Message */}
                      {msg.type === 'template' && (
                        <div className="space-y-2">
                          <div className="flex items-center space-x-1.5 text-emerald-400 font-bold text-[10px] uppercase">
                            <FileCheck2 className="w-3.5 h-3.5" />
                            <span>Template Oficial Meta • {msg.templateData?.templateName}</span>
                          </div>
                          <p className="whitespace-pre-wrap leading-relaxed text-gray-100">{msg.content}</p>
                          <div className="pt-2 border-t border-white/10 space-y-1">
                            <div className="w-full py-1.5 px-3 rounded-lg bg-black/30 text-indigo-300 font-semibold text-center border border-white/10">
                              Quero Demonstração
                            </div>
                            <div className="w-full py-1.5 px-3 rounded-lg bg-black/30 text-indigo-300 font-semibold text-center border border-white/10">
                              Ver Catálogo de Produtos
                            </div>
                          </div>
                        </div>
                      )}

                      {/* 2. Product Message from Catalog */}
                      {msg.type === 'product' && msg.productData && (
                        <div className="space-y-2">
                          <div className="flex items-center space-x-1.5 text-emerald-400 font-bold text-[10px] uppercase">
                            <ShoppingBag className="w-3.5 h-3.5" />
                            <span>Produto do Catálogo Meta Commerce</span>
                          </div>
                          {msg.productData.imageUrl && (
                            <img
                              src={resolveProductImageSrc(msg.productData.productId || msg.productData.title, msg.productData.imageUrl)}
                              alt={msg.productData.title}
                              referrerPolicy="no-referrer"
                              className="w-full h-36 object-cover rounded-xl border border-white/10"
                            />
                          )}
                          <h4 className="font-bold text-white text-xs">{msg.productData.title}</h4>
                          <p className="text-[11px] text-gray-300">{msg.productData.description}</p>
                          <div className="flex items-center justify-between pt-1 border-t border-white/10">
                            <span className="text-emerald-400 font-bold text-sm">
                              R$ {msg.productData.price.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                            </span>
                            <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold">
                              Em Estoque
                            </span>
                          </div>
                        </div>
                      )}

                      {/* 3. WhatsApp Flow Form Message */}
                      {msg.type === 'flow' && (
                        <div className="space-y-2">
                          <div className="flex items-center space-x-1.5 text-indigo-400 font-bold text-[10px] uppercase">
                            <Layers className="w-3.5 h-3.5" />
                            <span>WhatsApp Flow Interativo</span>
                          </div>
                          <p className="font-semibold text-white">{msg.content}</p>
                          <div className="p-3 bg-black/30 rounded-xl border border-white/10 text-center">
                            <p className="text-[11px] text-gray-300 mb-2">Formulário nativo disponível para preenchimento no WhatsApp</p>
                            <button
                              onClick={() => alert('Simulação do WhatsApp Flow aberto!')}
                              className="w-full py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow flex items-center justify-center space-x-1"
                            >
                              <span>{msg.flowData?.ctaText || 'Abrir Formulário 📋'}</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* 4. Interactive Buttons */}
                      {msg.type === 'interactive' && msg.interactiveData && (
                        <div className="space-y-2">
                          <div className="flex items-center space-x-1.5 text-indigo-400 font-bold text-[10px] uppercase">
                            <MousePointerClick className="w-3.5 h-3.5" />
                            <span>Mensagem Interativa com Botões</span>
                          </div>
                          <p className="text-gray-100">{msg.content}</p>
                          <div className="space-y-1 pt-1">
                            {msg.interactiveData.buttons?.map(btn => (
                              <div key={btn.id} className="w-full py-1.5 px-3 rounded-lg bg-black/30 text-indigo-300 font-semibold text-center border border-white/10">
                                {btn.title}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* 5. Standard Document */}
                      {msg.type === 'document' && (
                        <div className="flex items-center space-x-3 p-2.5 rounded-lg bg-black/20 border border-white/10 mb-1">
                          <FileText className="w-8 h-8 text-emerald-400 shrink-0" />
                          <div className="min-w-0">
                            <p className="font-semibold text-white truncate">{msg.fileName || msg.content}</p>
                            <p className="text-[10px] text-gray-300">{msg.fileSize || 'PDF • 1.8 MB'}</p>
                          </div>
                        </div>
                      )}

                      {/* 6. Standard Image */}
                      {msg.type === 'image' && msg.mediaUrl && (
                        <div className="mb-2 rounded-lg overflow-hidden border border-white/10">
                          <img
                            src={resolveProductImageSrc(msg.id, msg.mediaUrl)}
                            alt="Imagem enviada"
                            referrerPolicy="no-referrer"
                            className="w-full max-h-60 object-cover"
                          />
                        </div>
                      )}

                      {/* 7. Audio Type */}
                      {msg.type === 'audio' && (
                        <div className="flex items-center space-x-3 p-2 rounded-lg bg-black/20 border border-white/10 min-w-[200px]">
                          <button
                            onClick={() => setIsPlayingAudio(isPlayingAudio === msg.id ? null : msg.id)}
                            className="w-7 h-7 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow"
                          >
                            {isPlayingAudio === msg.id ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
                          </button>
                          <div className="flex-1">
                            <div className="h-1 bg-white/20 rounded-full overflow-hidden">
                              <div className={`h-full bg-emerald-400 ${isPlayingAudio === msg.id ? 'w-2/3 animate-pulse' : 'w-1/4'}`}></div>
                            </div>
                            <span className="text-[9px] text-gray-300">0:14 • Áudio gravado</span>
                          </div>
                        </div>
                      )}

                      {/* Standard Text */}
                      {msg.type === 'text' && (
                        <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                      )}

                      {/* Status & Time */}
                      <div className="flex items-center justify-end space-x-1 mt-1 text-[10px] text-gray-400">
                        <span>{new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                        {isMe && (
                          <span>
                            {msg.status === 'read' ? (
                              <CheckCheck className="w-3.5 h-3.5 text-blue-400" />
                            ) : msg.status === 'delivered' ? (
                              <CheckCheck className="w-3.5 h-3.5 text-gray-400" />
                            ) : (
                              <Check className="w-3.5 h-3.5 text-gray-400" />
                            )}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
            </div>

            {/* WHATSAPP BUSINESS QUICK ACTION BAR */}
            <div className="px-4 py-2 bg-[#0F172A] border-t border-[#1E293B] flex items-center space-x-2 overflow-x-auto scrollbar-none">
              <span className="text-[10px] font-bold text-gray-400 uppercase shrink-0">Ferramentas Business:</span>

              <button
                onClick={() => setTemplateModalOpen(true)}
                className="flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-indigo-400 hover:text-indigo-300 text-xs font-semibold border border-indigo-500/30 transition whitespace-nowrap"
              >
                <FileCheck2 className="w-3.5 h-3.5" />
                <span>Enviar Template Oficial</span>
              </button>

              <button
                onClick={() => setCatalogModalOpen(true)}
                className="flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-emerald-400 hover:text-emerald-300 text-xs font-semibold border border-emerald-500/30 transition whitespace-nowrap"
              >
                <ShoppingBag className="w-3.5 h-3.5" />
                <span>Enviar Produto do Catálogo</span>
              </button>

              <button
                onClick={() => setFlowModalOpen(true)}
                className="flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-purple-400 hover:text-purple-300 text-xs font-semibold border border-purple-500/30 transition whitespace-nowrap"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Enviar WhatsApp Flow</span>
              </button>

              <button
                onClick={() => setInteractiveModalOpen(true)}
                className="flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-amber-400 hover:text-amber-300 text-xs font-semibold border border-amber-500/30 transition whitespace-nowrap"
              >
                <MousePointerClick className="w-3.5 h-3.5" />
                <span>Botões Interativos</span>
              </button>
            </div>

            {/* Composer */}
            <div className="p-3 bg-[#0F172A] border-t border-[#1E293B] relative">
              <div className="flex items-center space-x-2">
                <textarea
                  value={inputText}
                  disabled={isCloudApi && !isWindowOpen}
                  onChange={e => setInputText(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSendMessage();
                    }
                  }}
                  rows={1}
                  placeholder={
                    isCloudApi && !isWindowOpen
                      ? 'Janela de 24h fechada. Utilize um Template Oficial para enviar mensagem.'
                      : 'Digite uma mensagem (Pressione Enter para enviar)...'
                  }
                  className="flex-1 bg-[#1E293B] border border-[#334155] rounded-xl px-4 py-2.5 text-xs text-white placeholder-gray-400 focus:outline-none focus:ring-1 focus:ring-indigo-500 resize-none max-h-28 disabled:opacity-50"
                />

                {inputText.trim() ? (
                  <button
                    onClick={() => handleSendMessage()}
                    disabled={isSending || (isCloudApi && !isWindowOpen)}
                    className="p-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white shadow-md transition disabled:opacity-50"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                ) : (
                  <button
                    onClick={() => handleSendMessage('🎤 [Áudio gravado: 0:14]')}
                    disabled={isCloudApi && !isWindowOpen}
                    className="p-2.5 rounded-xl bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-emerald-400 border border-[#334155] transition disabled:opacity-50"
                    title="Gravar áudio"
                  >
                    <Mic className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-8 text-gray-500">
            <div className="w-16 h-16 rounded-2xl bg-[#1E293B] flex items-center justify-center text-indigo-400 mb-3">
              <Phone className="w-8 h-8" />
            </div>
            <h3 className="text-base font-semibold text-white">Nenhuma conversa selecionada</h3>
            <p className="text-xs text-gray-400 max-w-sm mt-1">
              Selecione uma conversa à esquerda ou inicie atendimento com uma oportunidade do CRM Kanban.
            </p>
          </div>
        )}
      </div>

      {/* 3. RIGHT DRAWER: CONTACT & CRM */}
      {showDetailsDrawer && currentConv && (
        <div className="w-80 bg-[#0F172A] border-l border-[#1E293B] p-4 flex flex-col justify-between overflow-y-auto shrink-0">
          <div className="space-y-5">
            <div className="text-center pt-2">
              <SafeAvatar
                name={currentConv.contactName}
                src={currentConv.contactAvatar}
                size="lg"
                className="w-16 h-16 text-lg mx-auto mb-2 border-zinc-700"
              />
              <h4 className="text-sm font-bold text-white">{currentConv.contactName}</h4>
              <p className="text-xs text-emerald-400 font-medium">+{currentConv.contactPhone}</p>
            </div>

            {/* Opt-in & Compliance Badge */}
            <div className="p-3 rounded-xl bg-[#111827] border border-[#1E293B] text-xs space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-gray-400">Consentimento (Opt-in):</span>
                <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                  {currentContact?.optInStatus || 'OPT_IN'}
                </span>
              </div>
              <p className="text-[10px] text-gray-500">Origem: {currentContact?.optInSource || 'WhatsApp Inbound'}</p>
            </div>

            {/* CRM Lead Integration Card */}
            <div className="p-3.5 rounded-xl bg-[#111827] border border-[#1E293B] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-indigo-400" />
                  <span>CRM Kanban Lead</span>
                </span>
                {currentLead ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-semibold border border-emerald-500/30">
                    Ativo
                  </span>
                ) : (
                  <span className="text-[10px] text-gray-500">Não cadastrado</span>
                )}
              </div>

              {currentLead ? (
                <div className="space-y-1.5 text-xs">
                  <p className="font-medium text-white truncate">{currentLead.title}</p>
                  <div className="flex items-center justify-between text-gray-400">
                    <span>Valor estimado:</span>
                    <strong className="text-emerald-400">R$ {currentLead.value.toLocaleString('pt-BR')}</strong>
                  </div>
                  {currentLead.productName && (
                    <div className="text-[10px] text-indigo-300 truncate">
                      Item: {currentLead.productName}
                    </div>
                  )}
                </div>
              ) : (
                <button
                  onClick={() => currentContact && onOpenNewLeadWithContact(currentContact)}
                  className="w-full py-1.5 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center space-x-1.5 transition shadow"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Criar Lead no Funil</span>
                </button>
              )}
            </div>

            {/* Contact Metadata */}
            <div className="p-3 rounded-xl bg-[#111827] border border-[#1E293B] space-y-2 text-xs">
              <div className="flex items-center space-x-2 text-gray-300">
                <Building className="w-3.5 h-3.5 text-gray-500 shrink-0" />
                <span className="truncate">{currentContact?.company || 'Empresa não informada'}</span>
              </div>
              <div className="flex items-center space-x-2 text-gray-300">
                <Mail className="w-3.5 h-3.5 text-gray-500 shrink-0" />
                <span className="truncate">{currentContact?.email || 'email@exemplo.com'}</span>
              </div>
            </div>

            {/* Tags */}
            <div className="space-y-1 text-xs">
              <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Etiquetas</span>
              <div className="flex flex-wrap gap-1">
                {(currentContact?.tags || []).map((t, idx) => (
                  <span key={idx} className="px-2 py-0.5 rounded-md bg-indigo-500/20 text-indigo-300 text-[10px] font-medium border border-indigo-500/30">
                    {t}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 1: ENVIAR TEMPLATE OFICIAL */}
      {templateModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-lg p-5 shadow-2xl space-y-4 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-indigo-400">
                <FileCheck2 className="w-5 h-5" />
                <h3 className="text-sm font-bold text-white">Disparar Template Oficial Meta Cloud API</h3>
              </div>
              <button onClick={() => setTemplateModalOpen(false)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-gray-400">
              Selecione um dos modelos pré-aprovados pela Meta para enviar a este contato:
            </p>

            <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
              {templates.filter(t => t.status === 'APPROVED').map(tpl => (
                <div
                  key={tpl.id}
                  onClick={() => handleSendTemplate(tpl)}
                  className="p-3 rounded-xl bg-[#0F172A] border border-[#1E293B] hover:border-indigo-500 cursor-pointer transition space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold font-mono text-white text-xs">{tpl.name}</span>
                    <span className="text-[9px] uppercase font-bold px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300">
                      {tpl.category}
                    </span>
                  </div>
                  <p className="text-[11px] text-gray-300 line-clamp-2">
                    {tpl.components.find(c => c.type === 'BODY')?.text}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: ENVIAR PRODUTO DO CATÁLOGO */}
      {catalogModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-lg p-5 shadow-2xl space-y-4 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-emerald-400">
                <ShoppingBag className="w-5 h-5" />
                <h3 className="text-sm font-bold text-white">Compartilhar Produto do Catálogo Meta Commerce</h3>
              </div>
              <button onClick={() => setCatalogModalOpen(false)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 max-h-80 overflow-y-auto pr-1">
              {products.map(prod => (
                <div
                  key={prod.id}
                  onClick={() => handleSendProduct(prod)}
                  className="p-3 rounded-xl bg-[#0F172A] border border-[#1E293B] hover:border-emerald-500 cursor-pointer transition space-y-2 flex flex-col justify-between"
                >
                  <img
                    src={resolveProductImageSrc(prod.id, prod.imageUrl)}
                    alt={prod.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-24 object-cover rounded-lg"
                  />
                  <div>
                    <h4 className="font-bold text-white text-xs line-clamp-1">{prod.title}</h4>
                    <p className="text-emerald-400 font-bold text-sm mt-0.5">R$ {prod.price.toFixed(2)}</p>
                  </div>
                  <button className="w-full py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-[10px]">
                    Enviar ao Cliente
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: ENVIAR WHATSAPP FLOW */}
      {flowModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-md p-5 shadow-2xl space-y-4 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-purple-400">
                <Layers className="w-5 h-5" />
                <h3 className="text-sm font-bold text-white">Enviar Formulário WhatsApp Flow</h3>
              </div>
              <button onClick={() => setFlowModalOpen(false)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 max-h-64 overflow-y-auto">
              {flows.map(fl => (
                <div
                  key={fl.id}
                  onClick={() => handleSendFlow(fl)}
                  className="p-3 rounded-xl bg-[#0F172A] border border-[#1E293B] hover:border-purple-500 cursor-pointer transition space-y-1"
                >
                  <h4 className="font-bold text-white text-xs">{fl.name}</h4>
                  <p className="text-[11px] text-gray-400">{fl.title}</p>
                  <span className="text-[10px] text-purple-400 font-semibold">{fl.fields.length} campos • {fl.ctaText}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 4: BOTÕES INTERATIVOS */}
      {interactiveModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-md p-5 shadow-2xl space-y-4 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-amber-400">
                <MousePointerClick className="w-5 h-5" />
                <h3 className="text-sm font-bold text-white">Enviar Mensagem Interativa com Botões</h3>
              </div>
              <button onClick={() => setInteractiveModalOpen(false)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-gray-400 mb-1">Texto da Mensagem</label>
                <input
                  type="text"
                  value={interHeader}
                  onChange={e => setInterHeader(e.target.value)}
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div>
                <label className="block text-gray-400 mb-1">Texto do Botão 1</label>
                <input
                  type="text"
                  value={interBtn1}
                  onChange={e => setInterBtn1(e.target.value)}
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div>
                <label className="block text-gray-400 mb-1">Texto do Botão 2</label>
                <input
                  type="text"
                  value={interBtn2}
                  onChange={e => setInterBtn2(e.target.value)}
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                />
              </div>

              <button
                onClick={handleSendInteractiveButtons}
                className="w-full py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold shadow"
              >
                Disparar Botões
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Transfer Agent Modal */}
      {showTransferModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-sm p-5 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-white">Transferir Atendimento</h3>
              <button onClick={() => setShowTransferModal(false)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              {users.map(u => (
                <button
                  key={u.id}
                  onClick={() => handleTransfer(u)}
                  className="w-full flex items-center space-x-3 p-2.5 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] border border-[#1E293B] text-left transition"
                >
                  <SafeAvatar name={u.name} src={u.avatar} size="md" />
                  <div>
                    <p className="text-xs font-semibold text-white">{u.name}</p>
                    <p className="text-[10px] text-gray-400 capitalize">{u.role.replace('_', ' ')}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
