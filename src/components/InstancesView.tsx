import React, { useState } from 'react';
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
  ShieldCheck, 
  Copy, 
  Check, 
  X,
  Send,
  Sparkles,
  Layers,
  HelpCircle,
  ExternalLink,
  Key,
  Shield,
  Sliders,
  Database,
  RefreshCw
} from 'lucide-react';
import { WhatsAppInstance, SqliteEnvironmentInfo } from '../types';
import { api } from '../services/api';
import { WabaNumbersView } from './WabaNumbersView';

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
  const [qrCodeData, setQrCodeData] = useState<{ qrCode?: string; pairingCode?: string } | null>(null);
  const [isLoadingQr, setIsLoadingQr] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [isSimulatingPair, setIsSimulatingPair] = useState(false);

  // Meta Cloud API Setup Modal
  const [metaModalOpen, setMetaModalOpen] = useState(false);
  const [metaName, setMetaName] = useState('Número Comercial Oficial WABA');
  const [metaWabaId, setMetaWabaId] = useState('waba_102938475620192');
  const [metaPhoneId, setMetaPhoneId] = useState('phone_id_998877665544');
  const [metaToken, setMetaToken] = useState('EAAG982...live_token');
  const [metaPhone, setMetaPhone] = useState('551130908800');

  // Simulation test message modal
  const [simModalOpen, setSimModalOpen] = useState(false);
  const [simInstanceId, setSimInstanceId] = useState('');
  const [simSenderName, setSimSenderName] = useState('Eduardo Brandão');
  const [simSenderPhone, setSimSenderPhone] = useState('5511995544332');
  const [simMessage, setSimMessage] = useState('Olá! Gostaria de uma cotação para o plano Enterprise com a Cloud API oficial da Meta.');
  const [simSending, setSimSending] = useState(false);

  // Baileys profile quick target & SQLite status
  const [selectedBaileysForProfile, setSelectedBaileysForProfile] = useState<string | null>(null);
  const [sqliteInfo, setSqliteInfo] = useState<SqliteEnvironmentInfo | null>(null);
  const [reinstallingSqlite, setReinstallingSqlite] = useState(false);

  React.useEffect(() => {
    api.getSqliteStatus().then(setSqliteInfo).catch(() => {});
  }, []);

  const handleReverifySqlite = async () => {
    setReinstallingSqlite(true);
    try {
      const updated = await api.reinstallSqlite();
      setSqliteInfo(updated);
    } finally {
      setReinstallingSqlite(false);
    }
  };

  const handleOpenQr = async (inst: WhatsAppInstance) => {
    setActiveQrModal(inst);
    setIsLoadingQr(true);
    try {
      const res = await api.connectInstance(inst.id);
      setQrCodeData(res);
      onRefresh();
    } catch (err) {
      console.error('Error getting QR code:', err);
    } finally {
      setIsLoadingQr(false);
    }
  };

  const handleConfirmPairingSimulation = async (instId: string) => {
    setIsSimulatingPair(true);
    try {
      await api.confirmPairing(instId);
      setActiveQrModal(null);
      setQrCodeData(null);
      onRefresh();
    } catch (err) {
      console.error('Failed to confirm pairing:', err);
    } finally {
      setIsSimulatingPair(false);
    }
  };

  const handleCreateMetaInstance = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.setupMetaWaba({
      name: metaName,
      wabaId: metaWabaId,
      phoneNumberId: metaPhoneId,
      accessToken: metaToken,
      phone: metaPhone
    });
    setMetaModalOpen(false);
    onRefresh();
  };

  const handleDisconnect = async (id: string) => {
    if (confirm('Deseja realmente desconectar esta sessão?')) {
      await api.disconnectInstance(id);
      onRefresh();
    }
  };

  const handleRestart = async (id: string) => {
    await api.restartInstance(id);
    onRefresh();
  };

  const handleDelete = async (id: string) => {
    if (confirm('Tem certeza que deseja excluir esta instância permanentemente?')) {
      await api.deleteInstance(id);
      onRefresh();
    }
  };

  const handleSendSimulatedMessage = async () => {
    if (!simInstanceId || !simMessage) return;
    setSimSending(true);
    try {
      await api.simulateIncoming({
        instanceId: simInstanceId,
        from: simSenderPhone,
        name: simSenderName,
        content: simMessage
      });
      setSimModalOpen(false);
      onRefresh();
    } catch (err) {
      console.error('Simulation error:', err);
    } finally {
      setSimSending(false);
    }
  };

  return (
    <div className="h-full flex flex-col bg-[#0B1120] overflow-y-auto p-6 space-y-6">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#1E293B]">
        <div>
          <div className="flex items-center space-x-2 text-emerald-400 text-xs font-semibold uppercase tracking-wider mb-1">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Dual-Provider Architecture (Cloud API + Baileys)</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">Gerenciamento de Instâncias WhatsApp</h1>
          <p className="text-xs text-gray-400 mt-0.5">
            Conecte números através da <strong>Meta Cloud API Oficial</strong> (WABA verificada) ou do <strong>Baileys (WhatsApp Web QR Code)</strong> dentro do mesmo CRM.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => {
              const active = instances.find(i => i.status === 'connected') || instances[0];
              if (active) setSimInstanceId(active.id);
              setSimModalOpen(true);
            }}
            className="flex items-center space-x-1.5 px-3 py-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-emerald-400 border border-emerald-500/30 text-xs font-semibold transition"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Simular Mensagem Recebida</span>
          </button>

          <button
            onClick={() => setMetaModalOpen(true)}
            className="flex items-center space-x-1.5 px-3.5 py-2 rounded-lg bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold shadow-md shadow-emerald-500/20 transition"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>Conectar Meta Cloud API Oficial</span>
          </button>

          <button
            onClick={onOpenNewInstanceModal}
            className="flex items-center space-x-1.5 px-3.5 py-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-200 border border-[#334155] text-xs font-semibold transition"
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>Nova Instância Baileys</span>
          </button>
        </div>
      </div>

      {/* Instances Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {instances.map(inst => {
          const isConnected = inst.status === 'connected';
          const isCloudApi = inst.provider === 'cloud_api';

          return (
            <div
              key={inst.id}
              className={`bg-[#111827] border rounded-2xl p-5 flex flex-col justify-between space-y-4 shadow-md transition ${
                isCloudApi
                  ? 'border-emerald-500/30 hover:border-emerald-500/60 shadow-emerald-500/5'
                  : 'border-[#1E293B] hover:border-[#334155]'
              }`}
            >
              <div>
                {/* Title & Provider Badge */}
                <div className="flex items-start justify-between mb-3">
                  <div className="flex items-center space-x-3">
                    <div className="relative">
                      <img
                        src={inst.profilePicUrl || `https://api.dicebear.com/7.x/identicon/svg?seed=${inst.id}`}
                        alt=""
                        className="w-11 h-11 rounded-xl object-cover ring-1 ring-gray-700 bg-gray-900"
                      />
                      <span className={`absolute -bottom-1 -right-1 w-3.5 h-3.5 rounded-full border-2 border-[#111827] ${
                        isConnected ? 'bg-emerald-500' : 'bg-rose-500'
                      }`}></span>
                    </div>

                    <div>
                      <div className="flex items-center space-x-1.5">
                        <h3 className="text-sm font-bold text-white truncate max-w-[150px]">{inst.name}</h3>
                        {inst.isOfficialVerified && (
                          <span title="Verificado Oficial Meta">
                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-gray-400">ID: {inst.id}</p>
                    </div>
                  </div>

                  <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full border ${
                    isCloudApi
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                      : 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
                  }`}>
                    {isCloudApi ? 'Meta Cloud API' : 'Baileys Web'}
                  </span>
                </div>

                {/* Details List */}
                <div className="space-y-2 text-xs bg-[#0F172A] p-3 rounded-xl border border-[#1E293B]">
                  <div className="flex items-center justify-between text-gray-300">
                    <span className="text-gray-400">Número:</span>
                    <strong className="text-white font-mono">{inst.phone ? `+${inst.phone}` : 'Não pareado'}</strong>
                  </div>

                  {isCloudApi ? (
                    <>
                      <div className="flex items-center justify-between text-gray-300">
                        <span className="text-gray-400">Qualidade Meta:</span>
                        <span className="text-emerald-400 font-bold flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                          <span>{inst.qualityRating || 'GREEN'} (Alta)</span>
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-gray-300">
                        <span className="text-gray-400">Limite de Envio:</span>
                        <span className="font-semibold text-white">{inst.messagingLimit || 'TIER_10K'} msgs/dia</span>
                      </div>
                      <div className="flex items-center justify-between text-gray-300 text-[10px]">
                        <span className="text-gray-400">WABA ID:</span>
                        <span className="font-mono text-gray-400 truncate max-w-[130px]">{inst.wabaId}</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex items-center justify-between text-gray-300">
                        <span className="text-gray-400">Bateria do Celular:</span>
                        <div className="flex items-center space-x-1 text-emerald-400">
                          <Battery className="w-3.5 h-3.5" />
                          <span>{inst.batteryLevel || 95}%</span>
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-gray-300">
                        <span className="text-gray-400">Tipo de Sessão:</span>
                        <span>Multi-Device Socket</span>
                      </div>
                    </>
                  )}

                  <div className="flex items-center justify-between text-gray-300">
                    <span className="text-gray-400">Mensagens:</span>
                    <span>{inst.messagesSent || 0} env. / {inst.messagesReceived || 0} rec.</span>
                  </div>
                </div>
              </div>

              {/* Bottom Actions */}
              <div className="pt-2 border-t border-[#1E293B] flex items-center justify-between gap-2">
                <div className="flex items-center space-x-1.5">
                  <button
                    onClick={() => handleRestart(inst.id)}
                    className="p-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-white transition"
                    title="Reiniciar Conexão"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                  </button>

                  {!isCloudApi && (
                    <button
                      onClick={() => setSelectedBaileysForProfile(inst.id)}
                      className="p-2 rounded-lg bg-[#1E293B] hover:bg-indigo-600/30 text-indigo-300 hover:text-white transition"
                      title="Gerenciar Perfil Comercial pela Baileys"
                    >
                      <Sliders className="w-3.5 h-3.5" />
                    </button>
                  )}

                  <button
                    onClick={() => handleDelete(inst.id)}
                    className="p-2 rounded-lg bg-[#1E293B] hover:bg-rose-950/40 text-gray-400 hover:text-rose-400 transition"
                    title="Excluir Instância"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {isConnected ? (
                  <button
                    onClick={() => handleDisconnect(inst.id)}
                    className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-1.5 rounded-lg bg-rose-900/30 hover:bg-rose-900/50 text-rose-300 border border-rose-800/40 text-xs font-semibold transition"
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span>Desconectar</span>
                  </button>
                ) : isCloudApi ? (
                  <button
                    onClick={() => setMetaModalOpen(true)}
                    className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow transition"
                  >
                    <Key className="w-3.5 h-3.5" />
                    <span>Configurar Token</span>
                  </button>
                ) : (
                  <button
                    onClick={() => handleOpenQr(inst)}
                    className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow transition"
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    <span>Gerar QR Code</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Dedicated WABA Linked Phone Numbers & Business Profile View */}
      <WabaNumbersView
        instances={instances}
        onRefreshInstances={onRefresh}
        preselectedBaileysInstanceId={selectedBaileysForProfile}
        onClearPreselectedBaileys={() => setSelectedBaileysForProfile(null)}
      />

      {/* SQLite Auto-Install & OS Environment Status Strip */}
      {sqliteInfo && (
        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
          <div className="flex items-start md:items-center space-x-3">
            <div className="p-2.5 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 shrink-0">
              <Database className="w-4 h-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-white">Banco SQLite Auto-Instalado</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                  {sqliteInfo.osLabel}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[#0F172A] text-gray-300 border border-[#334155]">
                  SQLite v{sqliteInfo.sqliteVersion} • {sqliteInfo.journalMode}
                </span>
              </div>
              <p className="text-[11px] text-gray-400 font-mono mt-0.5 truncate max-w-2xl">
                {sqliteInfo.dbPath} ({(sqliteInfo.dbSizeBytes / 1024).toFixed(1)} KB • {sqliteInfo.tables.length} tabelas)
              </p>
            </div>
          </div>

          <button
            onClick={handleReverifySqlite}
            disabled={reinstallingSqlite}
            className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-200 border border-[#334155] text-[11px] font-semibold transition shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${reinstallingSqlite ? 'animate-spin' : ''}`} />
            <span>{reinstallingSqlite ? 'Verificando...' : 'Reverificar Schema SQLite'}</span>
          </button>
        </div>
      )}

      {/* Feature Comparison Matrix Table (Section 23.14) */}
      <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-5 shadow-sm space-y-4">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Layers className="w-4 h-4 text-indigo-400" />
            <span>Matriz Comparativa de Recursos por Provedor</span>
          </h3>
          <p className="text-xs text-gray-400">
            A WA Connect unifica o CRM, automações e atendimento para ambos os provedores respeitando suas capacidades técnicas reais.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0F172A] border-b border-[#1E293B] text-[10px] text-gray-400 uppercase tracking-wider">
              <tr>
                <th className="py-2.5 px-3">Recurso Corporativo</th>
                <th className="py-2.5 px-3">Baileys (WhatsApp Web)</th>
                <th className="py-2.5 px-3">WhatsApp Cloud API (Meta Oficial)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B] text-gray-300">
              <tr>
                <td className="py-2 px-3 font-medium text-white">Método de Conexão</td>
                <td className="py-2 px-3 text-indigo-400">QR Code / Código 8 Dígitos</td>
                <td className="py-2 px-3 text-emerald-400">WABA / Meta Embedded Signup</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-medium text-white">Risco de Bloqueio por Disparo em Massa</td>
                <td className="py-2 px-3 text-rose-400">Alto se não houver aquecimento</td>
                <td className="py-2 px-3 text-emerald-400">Zero (Infraestrutura Oficial Meta)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-medium text-white">Templates Aprovados Meta</td>
                <td className="py-2 px-3 text-gray-500">Não nativo</td>
                <td className="py-2 px-3 text-emerald-400">Sim (Marketing, Utilidade, 2FA)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-medium text-white">Catálogo de Produtos Meta Commerce</td>
                <td className="py-2 px-3 text-gray-500">Parcial</td>
                <td className="py-2 px-3 text-emerald-400">Sim (Sincronização Oficial)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-medium text-white">WhatsApp Flows (Formulários Nativos)</td>
                <td className="py-2 px-3 text-gray-500">Não suportado</td>
                <td className="py-2 px-3 text-emerald-400">Sim (Suporte Nativo Oficial)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-medium text-white">Regra da Janela de 24 Horas</td>
                <td className="py-2 px-3 text-gray-400">Livre (Dependente da política)</td>
                <td className="py-2 px-3 text-amber-400">Obrigatória (Templates fora da janela)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-medium text-white">Integração com CRM Kanban & Automações</td>
                <td className="py-2 px-3 text-emerald-400">100% Unificado no mesmo painel</td>
                <td className="py-2 px-3 text-emerald-400">100% Unificado no mesmo painel</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Meta Cloud API Onboarding Modal */}
      {metaModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateMetaInstance} className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-lg p-6 shadow-2xl space-y-4 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-emerald-400">
                <ShieldCheck className="w-5 h-5" />
                <h3 className="text-sm font-bold text-white">Conectar Conta Oficial Meta Cloud API</h3>
              </div>
              <button type="button" onClick={() => setMetaModalOpen(false)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 rounded-xl bg-emerald-950/30 border border-emerald-800/40 text-emerald-200">
              <p className="font-semibold mb-0.5">Integração Oficial Meta Business Platform</p>
              <p className="text-[11px]">Insira os identificadores obtidos no Meta for Developers ou realize a vinculação via Embedded Signup.</p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-gray-400 mb-1">Nome de Identificação da Conta *</label>
                <input
                  type="text"
                  required
                  value={metaName}
                  onChange={e => setMetaName(e.target.value)}
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-400 mb-1">WABA ID (WhatsApp Business Account) *</label>
                  <input
                    type="text"
                    required
                    value={metaWabaId}
                    onChange={e => setMetaWabaId(e.target.value)}
                    placeholder="Ex: 102938475620192"
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-gray-400 mb-1">Phone Number ID *</label>
                  <input
                    type="text"
                    required
                    value={metaPhoneId}
                    onChange={e => setMetaPhoneId(e.target.value)}
                    placeholder="Ex: 998877665544"
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-400 mb-1">Número Comercial (com DDI)</label>
                  <input
                    type="text"
                    required
                    value={metaPhone}
                    onChange={e => setMetaPhone(e.target.value)}
                    placeholder="551130908800"
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-gray-400 mb-1">Access Token Permanente (Meta)</label>
                  <input
                    type="password"
                    value={metaToken}
                    onChange={e => setMetaToken(e.target.value)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end space-x-2 pt-2 border-t border-[#1E293B]">
              <button
                type="button"
                onClick={() => setMetaModalOpen(false)}
                className="px-3 py-1.5 rounded-lg bg-[#1E293B] text-gray-300 hover:text-white"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold shadow"
              >
                Vincular WABA Oficial
              </button>
            </div>
          </form>
        </div>
      )}

      {/* QR Code Pairing Modal for Baileys */}
      {activeQrModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2">
                <QrCode className="w-5 h-5 text-indigo-400" />
                <h3 className="text-sm font-bold text-white">Conectar Baileys - {activeQrModal.name}</h3>
              </div>
              <button
                onClick={() => {
                  setActiveQrModal(null);
                  setQrCodeData(null);
                }}
                className="text-gray-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isLoadingQr ? (
              <div className="py-12 text-center text-gray-400 space-y-2">
                <div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto"></div>
                <p className="text-xs">Gerando QR Code Baileys...</p>
              </div>
            ) : qrCodeData?.qrCode ? (
              <div className="space-y-4 text-center">
                <div className="p-4 bg-white rounded-2xl inline-block shadow-2xl mx-auto ring-4 ring-indigo-500/20">
                  <img
                    src={qrCodeData.qrCode}
                    alt="WhatsApp QR Code"
                    className="w-56 h-56 mx-auto object-contain"
                  />
                </div>

                <div className="space-y-1">
                  <p className="text-xs font-semibold text-white">Abra o WhatsApp no celular e escaneie o QR Code.</p>
                </div>

                {qrCodeData.pairingCode && (
                  <div className="p-3 bg-[#0F172A] border border-[#1E293B] rounded-xl flex items-center justify-between text-xs">
                    <div className="text-left">
                      <span className="text-[10px] text-gray-400 block">Ou conecte via Código:</span>
                      <strong className="text-indigo-400 font-mono text-sm tracking-wider">{qrCodeData.pairingCode}</strong>
                    </div>

                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(qrCodeData.pairingCode || '');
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
                    onClick={() => handleConfirmPairingSimulation(activeQrModal.id)}
                    disabled={isSimulatingPair}
                    className="w-full py-2 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow transition disabled:opacity-50 flex items-center justify-center space-x-1.5"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{isSimulatingPair ? 'Autenticando...' : 'Confirmar Pareamento Baileys (Simular Scan)'}</span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Simulator Modal */}
      {simModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-emerald-400">
                <Sparkles className="w-5 h-5" />
                <h3 className="text-sm font-bold text-white">Simulador de Mensagem WhatsApp</h3>
              </div>
              <button onClick={() => setSimModalOpen(false)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-gray-400 mb-1">Instância de Destino</label>
                <select
                  value={simInstanceId}
                  onChange={e => setSimInstanceId(e.target.value)}
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                >
                  {instances.map(i => (
                    <option key={i.id} value={i.id}>
                      {i.name} [{i.provider.toUpperCase()}]
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-400 mb-1">Nome do Cliente</label>
                  <input
                    type="text"
                    value={simSenderName}
                    onChange={e => setSimSenderName(e.target.value)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-gray-400 mb-1">WhatsApp (com DDI)</label>
                  <input
                    type="text"
                    value={simSenderPhone}
                    onChange={e => setSimSenderPhone(e.target.value)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-gray-400 mb-1">Mensagem Recebida</label>
                <textarea
                  rows={3}
                  value={simMessage}
                  onChange={e => setSimMessage(e.target.value)}
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white resize-none"
                />
              </div>

              <div className="flex items-center justify-end space-x-2 pt-2">
                <button
                  onClick={() => setSimModalOpen(false)}
                  className="px-3 py-1.5 rounded-lg bg-[#1E293B] text-gray-300 hover:text-white"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleSendSimulatedMessage}
                  disabled={simSending}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center space-x-1.5 transition disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{simSending ? 'Disparando...' : 'Disparar Mensagem'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
