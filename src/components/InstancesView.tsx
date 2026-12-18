import React, { useState, useEffect } from 'react';
import {
  Plus,
  Smartphone,
  QrCode,
  Power,
  RotateCw,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Battery,
  Clock,
  Copy,
  Check,
  X,
  Send,
  ShieldCheck,
  RefreshCw,
  Phone,
  MessageCircle
} from 'lucide-react';
import { WhatsAppInstance } from '../types';
import { api } from '../services/api';

const STATUS_LABEL: Record<string, { label: string; color: string; bg: string; border: string; dot: string }> = {
  disconnected: { label: 'Não conectado', color: 'text-gray-400', bg: 'bg-gray-900/50', border: 'border-gray-700/50', dot: 'bg-gray-500' },
  connecting: { label: 'Conectando', color: 'text-blue-400', bg: 'bg-blue-900/20', border: 'border-blue-500/30', dot: 'bg-blue-500 animate-pulse' },
  autenticando: { label: 'Autenticando', color: 'text-indigo-400', bg: 'bg-indigo-900/20', border: 'border-indigo-500/30', dot: 'bg-indigo-500 animate-pulse' },
  qrcode: { label: 'Aguardando QR Code', color: 'text-indigo-400', bg: 'bg-indigo-900/20', border: 'border-indigo-500/30', dot: 'bg-indigo-500 animate-pulse' },
  connected: { label: 'Conectado', color: 'text-emerald-400', bg: 'bg-emerald-900/20', border: 'border-emerald-500/30', dot: 'bg-emerald-500' },
  reconnecting: { label: 'Reconectando', color: 'text-amber-400', bg: 'bg-amber-900/20', border: 'border-amber-500/30', dot: 'bg-amber-500 animate-pulse' },
  restoring: { label: 'Restaurando sessão', color: 'text-cyan-400', bg: 'bg-cyan-900/20', border: 'border-cyan-500/30', dot: 'bg-cyan-500 animate-pulse' },
  error: { label: 'Falha na conexão', color: 'text-rose-400', bg: 'bg-rose-900/20', border: 'border-rose-500/30', dot: 'bg-rose-500' }
};

interface InstancesViewProps {
  instances: WhatsAppInstance[];
  onOpenNewInstanceModal: () => void;
  onRefresh: () => void;
}

export const InstancesView: React.FC<InstancesViewProps> = ({
  instances,
  onOpenNewInstanceModal,
  onRefresh
}) => {
  const [activeQrModal, setActiveQrModal] = useState<WhatsAppInstance | null>(null);
  const [isLoadingQr, setIsLoadingQr] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  // Modal de envio de teste
  const [sendTestModal, setSendTestModal] = useState<WhatsAppInstance | null>(null);
  const [testPhone, setTestPhone] = useState('');
  const [testMessage, setTestMessage] = useState('');
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [testError, setTestError] = useState('');
  const [testSuccess, setTestSuccess] = useState(false);

  const connectedCount = instances.filter(i => i.status === 'connected').length;

  // Instância ativa no modal QR (atualizada pelo SSE via refreshAll)
  const liveInstance = activeQrModal ? instances.find(i => i.id === activeQrModal.id) : undefined;
  const liveQrCode = liveInstance?.qrCode;

  const handleOpenQr = async (inst: WhatsAppInstance) => {
    // Abre a modal imediatamente com indicador de carregamento.
    // Limpa o QR anterior antes de abrir para não exibir imagem expirada.
    setActiveQrModal(inst);
    setIsLoadingQr(true);

    // Inicia a conexão Baileys (cria o socket, gera o QR Code assincronamente).
    // O QR Code chega pelo evento connection.update e é entregue via SSE;
    // o modal lê o qrCode da instância ativa no estado `instances` (atualizado
    // pelo refreshAll do SSE), não da resposta síncrona desta chamada.
    try {
      await api.connectInstance(inst.id);
      onRefresh();
    } catch (err) {
      console.error('Error starting Baileys connection:', err);
    } finally {
      // The API only acknowledges startup. QR/open/error arrive through SSE.
      setIsLoadingQr(false);
    }
  };

  const handleConfirmPairing = async (instId: string) => {
    try {
      await api.confirmPairing(instId);
      setActiveQrModal(null);
      onRefresh();
    } catch (err) {
      // Ainda aguardando QR — mantém o modal aberto
      console.error('Aguardando leitura do QR Code:', err);
    }
  };

  const handleDisconnect = async (id: string) => {
    if (window.confirm('Deseja realmente desconectar esta instância?')) {
      await api.disconnectInstance(id);
      onRefresh();
    }
  };

  const handleRestart = async (id: string) => {
    if (window.confirm('Reiniciar a conexão desta instância?')) {
      await api.restartInstance(id);
      onRefresh();
    }
  };

  const handleDelete = async (id: string) => {
    if (window.confirm('Tem certeza que deseja excluir esta instância permanentemente?')) {
      await api.deleteInstance(id);
      onRefresh();
    }
  };

  const handleSendTest = async (inst: WhatsAppInstance) => {
    setSendTestModal(inst);
    setTestPhone('');
    setTestMessage('');
    setTestError('');
    setTestSuccess(false);
  };

  const handleSubmitTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sendTestModal) return;

    const phone = testPhone.replace(/\D/g, '');
    if (!phone || phone.length < 8) {
      setTestError('Informe um número válido com DDD (ex: 5511999999999).');
      return;
    }
    if (!testMessage.trim()) {
      setTestError('Informe uma mensagem.');
      return;
    }

    setIsSendingTest(true);
    setTestError('');
    setTestSuccess(false);

    try {
      await api.sendMessage({
        instanceId: sendTestModal.id,
        to: phone,
        text: testMessage.trim(),
        type: 'text'
      });
      setTestSuccess(true);
      setTestMessage('');
      onRefresh();
    } catch (err: any) {
      setTestError(err.message || 'Falha ao enviar mensagem de teste.');
    } finally {
      setIsSendingTest(false);
    }
  };

  const formatLastSeen = (inst: WhatsAppInstance): string => {
    if (inst.lastConnectedAt) {
      return `Última conexão: ${new Date(inst.lastConnectedAt).toLocaleString('pt-BR')}`;
    }
    if (inst.createdAt) {
      return `Criada em: ${new Date(inst.createdAt).toLocaleString('pt-BR')}`;
    }
    return 'Sem histórico';
  };

  return (
    <div className="h-full flex flex-col bg-[#0B1120] overflow-y-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#1E293B]">
        <div>
          <div className="flex items-center space-x-2 text-indigo-400 text-xs font-semibold uppercase tracking-wider mb-1">
            <Smartphone className="w-3.5 h-3.5" />
            <span>Conexões Baileys</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">Conexões WhatsApp</h1>
          <p className="text-xs text-gray-400 mt-0.5">
            Gerencie suas instâncias WhatsApp via Baileys (WhatsApp Web Multi-Device). Cada instância é independente e persistida.
          </p>
        </div>

        <button
          onClick={onOpenNewInstanceModal}
          className="flex items-center space-x-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow transition"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Adicionar WhatsApp</span>
        </button>
      </div>

      {/* Resumo */}
      <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
          <div className="text-xs text-gray-400 uppercase tracking-wider font-semibold mb-1">Total de Instâncias</div>
          <div className="text-2xl font-bold text-white">{instances.length}</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
          <div className="text-xs text-emerald-400 uppercase tracking-wider font-semibold mb-1">Conectadas</div>
          <div className="text-2xl font-bold text-emerald-400">{connectedCount}</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
          <div className="text-xs text-indigo-400 uppercase tracking-wider font-semibold mb-1">Aguardando QR</div>
          <div className="text-2xl font-bold text-indigo-400">{instances.filter(i => i.status === 'qrcode' || i.status === 'autenticando').length}</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
          <div className="text-xs text-cyan-400 uppercase tracking-wider font-semibold mb-1">Restaurando</div>
          <div className="text-2xl font-bold text-cyan-400">{instances.filter(i => i.status === 'restoring' || i.status === 'reconnecting').length}</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
          <div className="text-xs text-rose-400 uppercase tracking-wider font-semibold mb-1">Com Falha</div>
          <div className="text-2xl font-bold text-rose-400">{instances.filter(i => i.status === 'error' || i.status === 'disconnected').length}</div>
        </div>
      </div>

      {/* Lista de instâncias */}
      <div className="space-y-3">
        {instances.length === 0 ? (
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-8 text-center">
            <div className="w-12 h-12 rounded-full bg-gray-800 flex items-center justify-center mx-auto mb-3">
              <Smartphone className="w-6 h-6 text-gray-400" />
            </div>
            <h3 className="text-sm font-bold text-white mb-1">Nenhuma instância cadastrada</h3>
            <p className="text-xs text-gray-400 mb-4">
              Clique em <strong>Adicionar WhatsApp</strong> para criar uma nova instância Baileys.
            </p>
          </div>
        ) : (
          instances.map(inst => {
            const status = STATUS_LABEL[inst.status] || STATUS_LABEL.disconnected;
            return (
              <div
                key={inst.id}
                className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 transition hover:border-[#334155]"
              >
                <div className="flex items-center space-x-3 min-w-0">
                  <div className="relative">
                    <img
                      src={inst.profilePicUrl || `https://api.dicebear.com/7.x/identicon/svg?seed=${inst.id}`}
                      alt=""
                      className="w-10 h-10 rounded-xl object-cover ring-1 ring-gray-700 bg-gray-900"
                    />
                    <span className={`absolute -bottom-1 -right-1 w-3 h-3 rounded-full border-2 border-[#0B1120] ${status.dot}`}></span>
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center space-x-2">
                      <h3 className="text-sm font-bold text-white truncate max-w-[200px]">{inst.name}</h3>
                      <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full ${status.bg} ${status.border} ${status.color}`}>
                        {status.label}
                      </span>
                    </div>
                    <p className="text-[10px] text-gray-400 truncate max-w-[260px]">
                      ID: {inst.id} {inst.phone ? `• +${inst.phone}` : ''}
                    </p>
                    <p className="text-[10px] text-gray-500">{formatLastSeen(inst)}</p>
                    {inst.failureReason && (
                      <p className="text-[10px] text-rose-400 mt-1">{inst.failureReason}</p>
                    )}
                  </div>
                </div>

                <div className="flex items-center space-x-1.5 md:min-w-[320px]">
                  {inst.status === 'connected' ? (
                    <>
                      <button
                        onClick={() => handleSendTest(inst)}
                        className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-1.5 rounded-lg bg-emerald-900/30 hover:bg-emerald-900/50 text-emerald-300 hover:text-emerald-400 transition"
                        title="Enviar mensagem de teste"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        <span>Enviar Teste</span>
                      </button>
                      <button
                        onClick={() => handleDisconnect(inst.id)}
                        className="p-2 rounded-lg bg-rose-900/30 hover:bg-rose-900/50 text-rose-300 hover:text-rose-400 transition"
                        title="Desconectar"
                      >
                        <Power className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleRestart(inst.id)}
                        className="p-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-white transition"
                        title="Reiniciar conexão"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => setActiveQrModal(inst)}
                        className="p-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-white transition"
                        title="Detalhes / logs"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                      </button>
                    </>
                  ) : inst.status === 'qrcode' || inst.status === 'autenticando' || inst.status === 'connecting' ? (
                    <>
                      <button
                        onClick={() => handleOpenQr(inst)}
                        disabled={isLoadingQr}
                        className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow transition disabled:opacity-60"
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        <span>{isLoadingQr ? 'Gerando...' : 'Gerar QR Code'}</span>
                      </button>
                      <button
                        onClick={() => handleRestart(inst.id)}
                        className="p-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-white transition"
                        title="Reiniciar"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                    </>
                  ) : inst.status === 'restoring' || inst.status === 'reconnecting' ? (
                    // Restaurando ou reconectando: não mostra botão de QR, apenas reiniciar
                    <>
                      <button
                        disabled
                        className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-1.5 rounded-lg bg-gray-600 text-white text-xs font-semibold opacity-60 cursor-not-allowed"
                      >
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>{inst.status === 'restoring' ? 'Restaurando...' : 'Reconectando...'}</span>
                      </button>
                      <button
                        onClick={() => handleRestart(inst.id)}
                        className="p-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-white transition"
                        title="Forçar reinício"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => handleOpenQr(inst)}
                        className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow transition"
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        <span>Conectar</span>
                      </button>
                      <button
                        onClick={() => handleDelete(inst.id)}
                        className="p-2 rounded-lg bg-[#1E293B] hover:bg-rose-900/40 text-gray-400 hover:text-rose-400 transition"
                        title="Excluir instância"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => handleDelete(inst.id)}
                    className="hidden md:block p-2 rounded-lg bg-[#1E293B] hover:bg-rose-900/40 text-gray-400 hover:text-rose-400 transition"
                    title="Excluir"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* QR Code Pairing Modal */}
      {activeQrModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2">
                <QrCode className="w-5 h-5 text-indigo-400" />
                <h3 className="text-sm font-bold text-white">Conectar WhatsApp - {activeQrModal.name}</h3>
              </div>
              <button
                onClick={() => {
                  setActiveQrModal(null);
                }}
                className="text-gray-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-gray-400 mb-2">
              Fechar este modal <strong>não remove</strong> a instância. O QR Code é temporário — se expirar, gere um novo clicando em "Gerar QR Code".
            </p>

            {/* QR Code carregado via SSE: o qrCode vem do estado da instância */}
            {liveInstance && (liveInstance.status === 'restoring' || liveInstance.status === 'reconnecting') ? (
              <div className="py-12 text-center text-gray-400 space-y-2">
                <div className="w-8 h-8 border-2 border-cyan-500 border-t-transparent rounded-full animate-spin mx-auto"></div>
                <p className="text-xs">{liveInstance.status === 'restoring' ? 'Restaurando sessão existente...' : 'Reconectando ao WhatsApp...'}</p>
                <p className="text-[10px] text-gray-500">Aguarde, não é necessário escanear QR Code.</p>
              </div>
            ) : (!liveInstance || liveQrCode === undefined) && liveInstance ? (
              <div className="py-12 text-center text-gray-400 space-y-2">
                <div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto"></div>
                <p className="text-xs">Gerando QR Code Baileys...</p>
              </div>
            ) : liveQrCode ? (
              <div className="space-y-4 text-center">
                <div className="p-4 bg-white rounded-2xl inline-block shadow-2xl mx-auto ring-4 ring-indigo-500/20">
                  <img
                    src={liveQrCode}
                    alt="WhatsApp QR Code"
                    className="w-56 h-56 mx-auto object-contain"
                  />
                </div>

                <div className="space-y-1">
                  <p className="text-xs font-semibold text-white">Abra o WhatsApp no celular e escaneie o QR Code.</p>
                  <p className="text-[10px] text-gray-500">WhatsApp &gt; Configurados &gt; Aparelhos conectados &gt; Conectar aparelho</p>
                </div>

                {liveInstance?.pairingCode && (
                  <div className="p-3 bg-[#0F172A] border border-[#1E293B] rounded-xl flex items-center justify-between text-xs">
                    <div className="text-left">
                      <span className="text-[10px] text-gray-400 block">Código de pareamento:</span>
                      <strong className="text-indigo-400 font-mono text-sm tracking-wider">{liveInstance.pairingCode}</strong>
                    </div>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(liveInstance.pairingCode || '');
                        setCopiedCode(true);
                        setTimeout(() => setCopiedCode(false), 2000);
                      }}
                      className="p-1.5 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-white transition"
                    >
                      {copiedCode ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                    </button>
                  </div>
                )}

                <div className="pt-2 border-t border-[#1E293B]">
                  <button
                    onClick={() => handleConfirmPairing(activeQrModal.id)}
                    disabled={isLoadingQr}
                    className="w-full py-2 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow transition disabled:opacity-50 flex items-center justify-center space-x-1.5"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Confirmar Conexão</span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Envio de Mensagem de Teste Modal */}
      {sendTestModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2">
                <Phone className="w-5 h-5 text-emerald-400" />
                <h3 className="text-sm font-bold text-white">Enviar Teste - {sendTestModal.name}</h3>
              </div>
              <button
                onClick={() => setSendTestModal(null)}
                className="text-gray-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-gray-400 mb-2">
              Envie uma mensagem de teste real via Baileys para validar a conexão.
            </p>

            {testSuccess ? (
              <div className="bg-emerald-900/20 border border-emerald-500/30 rounded-xl p-4 text-center">
                <CheckCircle2 className="w-6 h-6 text-emerald-400 mx-auto mb-2" />
                <p className="text-xs font-semibold text-emerald-400">Mensagem enviada com sucesso!</p>
                <button
                  onClick={() => setTestSuccess(false)}
                  className="mt-3 px-3 py-1 rounded-lg bg-emerald-500/20 text-emerald-400 text-xs hover:bg-emerald-500/40 transition"
                >
                  Enviar outra
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitTest} className="space-y-4">
                {testError && (
                  <div className="flex items-center gap-2 p-3 rounded-lg bg-rose-950/50 border border-rose-800/50 text-rose-200 text-xs flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                    <span>{testError}</span>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-gray-300 mb-1">Telefone (com DDD)</label>
                  <input
                    type="tel"
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    placeholder="5511999999999"
                    className="w-full px-3 py-2 border border-[#334155] rounded-lg bg-[#0F172A] text-gray-100 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-300 mb-1">Mensagem</label>
                  <textarea
                    value={testMessage}
                    onChange={(e) => setTestMessage(e.target.value)}
                    rows={3}
                    placeholder="Olá! Esta é uma mensagem de teste."
                    className="w-full px-3 py-2 border border-[#334155] rounded-lg bg-[#0F172A] text-gray-100 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                  />
                </div>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => setSendTestModal(null)}
                    className="flex-1 px-3 py-2 rounded-lg border border-[#334155] text-gray-300 hover:bg-[#1E293B] transition"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={isSendingTest}
                    className="flex-1 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isSendingTest ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        <span>Enviando...</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-4 h-4" />
                        <span>Enviar Teste</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
