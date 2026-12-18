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
  Copy,
  Check,
  X,
  Send,
  ShieldCheck,
  RefreshCw,
  Phone,
  MessageCircle,
  KeyRound,
  Loader2
} from 'lucide-react';
import { WhatsAppInstance } from '../types';
import { api } from '../services/api';
import {
  deriveInstanceModalView,
  getInstanceStatusMeta
} from '../utils/whatsappStatus';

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
  const [connectModalInstanceId, setConnectModalInstanceId] = useState<string | null>(null);
  const [pairingMethod, setPairingMethod] = useState<'qr' | 'pairing_code'>('qr');
  const [pairingPhone, setPairingPhone] = useState('');
  const [pairingError, setPairingError] = useState('');
  const [isStartingConnect, setIsStartingConnect] = useState(false);
  const [isRequestingPairingCode, setIsRequestingPairingCode] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const [detailsModalInstanceId, setDetailsModalInstanceId] = useState<string | null>(null);

  // Modal de envio de teste
  const [sendTestModal, setSendTestModal] = useState<WhatsAppInstance | null>(null);
  const [testPhone, setTestPhone] = useState('');
  const [testMessage, setTestMessage] = useState('');
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [testError, setTestError] = useState('');
  const [testSuccess, setTestSuccess] = useState(false);

  const connectedCount = instances.filter(i => i.status === 'connected').length;
  const pairingActiveCount = instances.filter(i =>
    ['initializing', 'connecting', 'qrcode', 'pairing', 'authenticating', 'reconnecting'].includes(i.status)
  ).length;
  const issueCount = instances.filter(i =>
    ['error', 'logged_out', 'disconnected'].includes(i.status)
  ).length;

  const liveConnectInstance = connectModalInstanceId
    ? instances.find(i => i.id === connectModalInstanceId)
    : undefined;
  const liveDetailsInstance = detailsModalInstanceId
    ? instances.find(i => i.id === detailsModalInstanceId)
    : undefined;

  const modalView = deriveInstanceModalView(liveConnectInstance, pairingMethod);

  // Fecha o modal de pareamento automaticamente quando a conexão conclui no backend
  useEffect(() => {
    if (connectModalInstanceId && modalView.shouldAutoClose) {
      const timer = setTimeout(() => {
        setConnectModalInstanceId(null);
        setPairingError('');
      }, 600);
      return () => clearTimeout(timer);
    }
  }, [connectModalInstanceId, modalView.shouldAutoClose]);

  const handleOpenConnectModal = async (
    inst: WhatsAppInstance,
    method: 'qr' | 'pairing_code' = 'qr'
  ) => {
    setConnectModalInstanceId(inst.id);
    setPairingMethod(inst.status === 'pairing' ? 'pairing_code' : method);
    setPairingPhone(inst.phone || '');
    setPairingError('');

    const alreadyInFlow = ['initializing', 'connecting', 'qrcode', 'pairing', 'authenticating', 'reconnecting', 'connected'].includes(
      inst.status
    );
    if (method === 'qr' && !alreadyInFlow) {
      setIsStartingConnect(true);
      try {
        await api.connectInstance(inst.id);
        onRefresh();
      } catch (err: any) {
        setPairingError(err?.message || 'Falha ao iniciar conexão Baileys.');
      } finally {
        setIsStartingConnect(false);
      }
    }
  };

  const handleTriggerQrConnect = async () => {
    if (!connectModalInstanceId) return;
    setPairingMethod('qr');
    setPairingError('');
    setIsStartingConnect(true);
    try {
      await api.connectInstance(connectModalInstanceId);
      onRefresh();
    } catch (err: any) {
      setPairingError(err?.message || 'Falha ao iniciar conexão Baileys.');
    } finally {
      setIsStartingConnect(false);
    }
  };

  const handleRequestPairingCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!connectModalInstanceId) return;

    const digits = pairingPhone.replace(/\D/g, '');
    if (digits.length < 10) {
      setPairingError('Informe o número completo com DDI e DDD (ex: 5511999999999).');
      return;
    }

    setIsRequestingPairingCode(true);
    setPairingError('');
    try {
      await api.requestPairingCode(connectModalInstanceId, digits);
      onRefresh();
    } catch (err: any) {
      setPairingError(err?.message || 'Falha ao solicitar código de pareamento.');
    } finally {
      setIsRequestingPairingCode(false);
    }
  };

  const handleDisconnect = async (id: string) => {
    if (window.confirm('Deseja desconectar e encerrar a sessão desta instância? Será necessário parear novamente depois.')) {
      await api.disconnectInstance(id);
      onRefresh();
    }
  };

  const handleRestart = async (id: string) => {
    if (window.confirm('Reiniciar a conexão desta instância mantendo as credenciais?')) {
      await api.restartInstance(id);
      onRefresh();
    }
  };

  const handleDelete = async (id: string) => {
    if (window.confirm('Tem certeza que deseja excluir esta instância permanentemente?')) {
      await api.deleteInstance(id);
      if (connectModalInstanceId === id) setConnectModalInstanceId(null);
      if (detailsModalInstanceId === id) setDetailsModalInstanceId(null);
      onRefresh();
    }
  };

  const handleSendTest = (inst: WhatsAppInstance) => {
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
      setTestError('Informe um número válido com DDI e DDD (ex: 5511999999999).');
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
            Gerencie suas instâncias WhatsApp via Baileys com pareamento por QR Code ou Código de Telefone e persistência isolada.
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
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
          <div className="text-xs text-gray-400 uppercase tracking-wider font-semibold mb-1">Total de Instâncias</div>
          <div className="text-2xl font-bold text-white">{instances.length}</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
          <div className="text-xs text-emerald-400 uppercase tracking-wider font-semibold mb-1">Conectadas</div>
          <div className="text-2xl font-bold text-emerald-400">{connectedCount}</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
          <div className="text-xs text-indigo-400 uppercase tracking-wider font-semibold mb-1">Em Pareamento / Reconexão</div>
          <div className="text-2xl font-bold text-indigo-400">{pairingActiveCount}</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
          <div className="text-xs text-rose-400 uppercase tracking-wider font-semibold mb-1">Desconectadas / Falha</div>
          <div className="text-2xl font-bold text-rose-400">{issueCount}</div>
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
            const status = getInstanceStatusMeta(inst.status);
            const inProgressState = [
              'initializing',
              'connecting',
              'qrcode',
              'pairing',
              'authenticating',
              'reconnecting'
            ].includes(inst.status);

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
                    <div className="flex items-center space-x-2 flex-wrap gap-y-1">
                      <h3 className="text-sm font-bold text-white truncate max-w-[200px]">{inst.name}</h3>
                      <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full border ${status.bg} ${status.border} ${status.color}`}>
                        {status.label}
                      </span>
                    </div>
                    <p className="text-[10px] text-gray-400 truncate max-w-[320px]">
                      ID: {inst.id} {inst.phone ? `• +${inst.phone}` : ''}
                      {inst.profileName ? ` • ${inst.profileName}` : ''}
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
                        className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-1.5 rounded-lg bg-emerald-900/30 hover:bg-emerald-900/50 text-emerald-300 hover:text-emerald-400 text-xs font-semibold transition"
                        title="Enviar mensagem de teste"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        <span>Enviar Teste</span>
                      </button>
                      <button
                        onClick={() => handleRestart(inst.id)}
                        className="p-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-white transition"
                        title="Reiniciar socket mantendo sessão"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleDisconnect(inst.id)}
                        className="p-2 rounded-lg bg-rose-900/30 hover:bg-rose-900/50 text-rose-300 hover:text-rose-400 transition"
                        title="Desconectar e encerrar sessão"
                      >
                        <Power className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => setDetailsModalInstanceId(inst.id)}
                        className="p-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-white transition"
                        title="Detalhes da sessão"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                      </button>
                    </>
                  ) : inProgressState ? (
                    <>
                      <button
                        onClick={() => handleOpenConnectModal(inst, inst.status === 'pairing' ? 'pairing_code' : 'qr')}
                        className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow transition"
                      >
                        {inst.status === 'pairing' ? <KeyRound className="w-3.5 h-3.5" /> : <QrCode className="w-3.5 h-3.5" />}
                        <span>
                          {inst.status === 'qrcode'
                            ? 'Ver QR Code'
                            : inst.status === 'pairing'
                            ? 'Ver Código'
                            : 'Acompanhar Conexão'}
                        </span>
                      </button>
                      <button
                        onClick={() => handleRestart(inst.id)}
                        className="p-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-white transition"
                        title="Reiniciar tentativa"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleDisconnect(inst.id)}
                        className="p-2 rounded-lg bg-rose-900/30 hover:bg-rose-900/50 text-rose-300 hover:text-rose-400 transition"
                        title="Cancelar / Desconectar"
                      >
                        <Power className="w-3.5 h-3.5" />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => handleOpenConnectModal(inst, 'qr')}
                        disabled={inst.status === 'disconnecting'}
                        className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow transition disabled:opacity-50"
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        <span>Conectar</span>
                      </button>
                      <button
                        onClick={() => handleOpenConnectModal(inst, 'pairing_code')}
                        disabled={inst.status === 'disconnecting'}
                        className="p-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-indigo-300 hover:text-white transition disabled:opacity-50"
                        title="Conectar com código de pareamento"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => handleDelete(inst.id)}
                    className="p-2 rounded-lg bg-[#1E293B] hover:bg-rose-900/40 text-gray-400 hover:text-rose-400 transition"
                    title="Excluir instância"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Modal de Pareamento (QR Code / Pairing Code) */}
      {connectModalInstanceId && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2">
                {pairingMethod === 'pairing_code' ? (
                  <KeyRound className="w-5 h-5 text-violet-400" />
                ) : (
                  <QrCode className="w-5 h-5 text-indigo-400" />
                )}
                <div>
                  <h3 className="text-sm font-bold text-white">
                    Conectar WhatsApp — {liveConnectInstance?.name || connectModalInstanceId}
                  </h3>
                  <span className="text-[11px] text-gray-400">Status: {modalView.statusLabel}</span>
                </div>
              </div>
              <button
                onClick={() => {
                  setConnectModalInstanceId(null);
                  setPairingError('');
                }}
                className="text-gray-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Alternar método quando ainda não conectado/autenticando */}
            {modalView.mode !== 'connected' && modalView.mode !== 'authenticating' && (
              <div className="grid grid-cols-2 gap-1.5 bg-[#0F172A] p-1 rounded-xl border border-[#1E293B] text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setPairingMethod('qr');
                    setPairingError('');
                  }}
                  className={`py-1.5 px-3 rounded-lg font-medium flex items-center justify-center gap-1.5 transition ${
                    pairingMethod === 'qr'
                      ? 'bg-indigo-600 text-white'
                      : 'text-gray-400 hover:text-white'
                  }`}
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>QR Code</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPairingMethod('pairing_code');
                    setPairingError('');
                  }}
                  className={`py-1.5 px-3 rounded-lg font-medium flex items-center justify-center gap-1.5 transition ${
                    pairingMethod === 'pairing_code'
                      ? 'bg-violet-600 text-white'
                      : 'text-gray-400 hover:text-white'
                  }`}
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Código por Telefone</span>
                </button>
              </div>
            )}

            {pairingError && (
              <div className="flex items-center gap-2 p-3 rounded-lg bg-rose-950/50 border border-rose-800/50 text-rose-200 text-xs">
                <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                <span>{pairingError}</span>
              </div>
            )}

            {/* Corpo do modal guiado estritamente pelo estado real do backend */}
            {modalView.mode === 'connected' && (
              <div className="py-8 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto" />
                <p className="text-sm font-bold text-white">WhatsApp conectado!</p>
                <p className="text-xs text-gray-400">{modalView.message}</p>
              </div>
            )}

            {modalView.mode === 'authenticating' && (
              <div className="py-10 text-center space-y-3">
                <Loader2 className="w-9 h-9 text-cyan-400 animate-spin mx-auto" />
                <p className="text-xs font-semibold text-white">Autenticando sessão</p>
                <p className="text-xs text-gray-400">{modalView.message}</p>
              </div>
            )}

            {modalView.mode === 'qr' && modalView.showQr && modalView.qrCode && (
              <div className="space-y-4 text-center">
                <div className="p-4 bg-white rounded-2xl inline-block shadow-2xl mx-auto ring-4 ring-indigo-500/20">
                  <img
                    src={modalView.qrCode}
                    alt="WhatsApp QR Code"
                    className="w-56 h-56 mx-auto object-contain"
                  />
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-white">{modalView.message}</p>
                  <p className="text-[10px] text-gray-500">
                    WhatsApp &gt; Aparelhos conectados &gt; Conectar aparelho. A conexão é confirmada automaticamente após a leitura.
                  </p>
                </div>
              </div>
            )}

            {modalView.mode === 'pairing_code' && modalView.showPairingCode && modalView.pairingCode && (
              <div className="space-y-4 text-center py-2">
                <p className="text-xs text-gray-300">{modalView.message}</p>
                <div className="p-4 bg-[#0F172A] border border-violet-500/40 rounded-xl flex items-center justify-between">
                  <strong className="text-violet-300 font-mono text-xl tracking-[0.25em] mx-auto">
                    {modalView.pairingCode}
                  </strong>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(modalView.pairingCode || '');
                      setCopiedCode(true);
                      setTimeout(() => setCopiedCode(false), 2000);
                    }}
                    className="p-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-white transition"
                    title="Copiar código"
                  >
                    {copiedCode ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[10px] text-gray-500">
                  Aguardando confirmação no aparelho WhatsApp...
                </p>
              </div>
            )}

            {(modalView.mode === 'pairing_form' || (pairingMethod === 'pairing_code' && modalView.mode === 'qr')) && (
              <form onSubmit={handleRequestPairingCode} className="space-y-3 pt-1">
                <div>
                  <label className="block text-xs font-medium text-gray-300 mb-1">
                    Número do WhatsApp (DDI + DDD + Número)
                  </label>
                  <input
                    type="tel"
                    value={pairingPhone}
                    onChange={(e) => setPairingPhone(e.target.value)}
                    placeholder="5511999999999"
                    className="w-full px-3 py-2 border border-[#334155] rounded-lg bg-[#0F172A] text-gray-100 text-xs focus:ring-2 focus:ring-violet-500 outline-none"
                    autoComplete="off"
                  />
                </div>
                <button
                  type="submit"
                  disabled={isRequestingPairingCode}
                  className="w-full py-2.5 px-4 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold transition disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {isRequestingPairingCode ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Solicitando código...</span>
                    </>
                  ) : (
                    <>
                      <KeyRound className="w-4 h-4" />
                      <span>Gerar Código de Pareamento</span>
                    </>
                  )}
                </button>
              </form>
            )}

            {modalView.mode === 'loading' && !(pairingMethod === 'pairing_code') && (
              <div className="py-10 text-center text-gray-400 space-y-2">
                <div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto"></div>
                <p className="text-xs">{modalView.message}</p>
              </div>
            )}

            {modalView.mode === 'error' && (
              <div className="space-y-4">
                <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-800/40 text-xs text-rose-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{modalView.message}</span>
                </div>
                {pairingMethod === 'qr' && (
                  <button
                    type="button"
                    onClick={handleTriggerQrConnect}
                    disabled={isStartingConnect}
                    className="w-full py-2 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition disabled:opacity-50"
                  >
                    {isStartingConnect ? 'Reiniciando...' : 'Tentar Gerar Novo QR Code'}
                  </button>
                )}
              </div>
            )}

            {modalView.mode === 'idle' && pairingMethod === 'qr' && (
              <div className="space-y-3 text-center py-4">
                <p className="text-xs text-gray-400">{modalView.message}</p>
                <button
                  type="button"
                  onClick={handleTriggerQrConnect}
                  disabled={isStartingConnect}
                  className="w-full py-2 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition disabled:opacity-50"
                >
                  {isStartingConnect ? 'Conectando...' : 'Gerar QR Code'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal de Detalhes da Sessão */}
      {liveDetailsInstance && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2">
                <ShieldCheck className="w-5 h-5 text-emerald-400" />
                <h3 className="text-sm font-bold text-white">Detalhes da Instância — {liveDetailsInstance.name}</h3>
              </div>
              <button onClick={() => setDetailsModalInstanceId(null)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 bg-[#0F172A] border border-[#1E293B] rounded-xl p-4">
              <div className="flex justify-between"><span className="text-gray-400">ID:</span><span className="text-white font-mono">{liveDetailsInstance.id}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Status:</span><span className="text-emerald-400 font-semibold">{getInstanceStatusMeta(liveDetailsInstance.status).label}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Telefone:</span><span className="text-white">{liveDetailsInstance.phone ? `+${liveDetailsInstance.phone}` : '—'}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">WhatsApp JID:</span><span className="text-white font-mono truncate max-w-[220px]">{liveDetailsInstance.whatsappJid || '—'}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Perfil:</span><span className="text-white">{liveDetailsInstance.profileName || '—'}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Enviadas / Recebidas:</span><span className="text-white">{liveDetailsInstance.messagesSent} / {liveDetailsInstance.messagesReceived}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Tentativas reconexão:</span><span className="text-white">{liveDetailsInstance.reconnectAttempt ?? 0}</span></div>
            </div>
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
                <p className="text-xs font-semibold text-emerald-400">Mensagem despachada ao servidor WhatsApp!</p>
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
                  <div className="flex items-center gap-2 p-3 rounded-lg bg-rose-950/50 border border-rose-800/50 text-rose-200 text-xs">
                    <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                    <span>{testError}</span>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-gray-300 mb-1">Telefone (com DDI e DDD)</label>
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
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed"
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
