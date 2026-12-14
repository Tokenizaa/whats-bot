import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Phone,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Sliders,
  Plus,
  Trash2,
  Upload,
  Image as ImageIcon,
  Save,
  X,
  RefreshCw,
  Terminal,
  Building2,
  Sparkles,
  Power,
  AlertTriangle,
  Search,
  Radio
} from 'lucide-react';
import { WabaPhoneNumber, WhatsAppInstance } from '../types';
import { api } from '../services/api';
import { LOCAL_ASSETS } from './SafeMedia';

interface WabaNumbersViewProps {
  instances: WhatsAppInstance[];
  onRefreshInstances: () => void;
  preselectedBaileysInstanceId?: string | null;
  onClearPreselectedBaileys?: () => void;
}

type StatusFilter = 'all' | 'active' | 'inactive' | 'receiving';

const PRESET_AVATARS = [
  LOCAL_ASSETS.catalogSuite,
  LOCAL_ASSETS.avatarMarina,
  LOCAL_ASSETS.avatarCarlos,
  LOCAL_ASSETS.catalogKit
];

export const WabaNumbersView: React.FC<WabaNumbersViewProps> = ({
  instances,
  onRefreshInstances,
  preselectedBaileysInstanceId,
  onClearPreselectedBaileys
}) => {
  const [phones, setPhones] = useState<WabaPhoneNumber[]>([]);
  const [knownWabaIds, setKnownWabaIds] = useState<string[]>([]);
  const [selectedWabaId, setSelectedWabaId] = useState<string>('ALL');
  const [customWabaInput, setCustomWabaInput] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Add WABA Phone Modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newWabaId, setNewWabaId] = useState('waba_102938475620192');
  const [newDisplayPhone, setNewDisplayPhone] = useState('+55 11 3090-8855');
  const [newVerifiedName, setNewVerifiedName] = useState('WA Connect Filial Sul');
  const [newPhoneNumberId, setNewPhoneNumberId] = useState('');
  const [newInboundCapable, setNewInboundCapable] = useState(true);
  const [newStatus, setNewStatus] = useState<'active' | 'inactive'>('active');
  const [newBaileysId, setNewBaileysId] = useState('');

  // Business Profile Editor Modal (Meta Cloud API + Baileys)
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [editingPhone, setEditingPhone] = useState<WabaPhoneNumber | null>(null);
  const [syncMode, setSyncMode] = useState<'both' | 'cloud_api' | 'baileys'>('both');
  const [baileysInstanceId, setBaileysInstanceId] = useState('');
  const [profileName, setProfileName] = useState('');
  const [profilePicUrl, setProfilePicUrl] = useState('');
  const [profileDescription, setProfileDescription] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [executedCommands, setExecutedCommands] = useState<string[] | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const baileysInstances = instances.filter(i => i.provider === 'baileys');

  // Keep known WABA IDs populated from instances and fetched numbers
  useEffect(() => {
    const instanceWabas = instances
      .filter(i => Boolean(i.wabaId))
      .map(i => i.wabaId as string);
    if (instanceWabas.length > 0) {
      setKnownWabaIds(prev => Array.from(new Set([...prev, ...instanceWabas])));
    }
  }, [instances]);

  const loadPhones = useCallback(async (wabaFilter: string = selectedWabaId) => {
    setLoading(true);
    setFetchError(null);
    try {
      const targetWabaId = wabaFilter && wabaFilter !== 'ALL' ? wabaFilter.trim() : undefined;
      const data = await api.getWabaPhones(targetWabaId);
      setPhones(data);
      const discovered = data.map(p => p.wabaId).filter(Boolean);
      if (discovered.length > 0) {
        setKnownWabaIds(prev => Array.from(new Set([...prev, ...discovered])));
      }
    } catch (err: any) {
      console.error('Erro ao carregar números WABA:', err);
      setFetchError(err?.message || 'Não foi possível consultar os números vinculados à WABA.');
    } finally {
      setLoading(false);
    }
  }, [selectedWabaId]);

  useEffect(() => {
    loadPhones(selectedWabaId);
  }, [selectedWabaId, instances, loadPhones]);

  // Allow opening profile modal directly from a Baileys instance card
  useEffect(() => {
    if (preselectedBaileysInstanceId) {
      const baileysInst = instances.find(i => i.id === preselectedBaileysInstanceId);
      const linkedPhone = phones.find(p => p.linkedBaileysInstanceId === preselectedBaileysInstanceId) || null;
      if (baileysInst) {
        setEditingPhone(linkedPhone);
        setSyncMode('baileys');
        setBaileysInstanceId(baileysInst.id);
        setProfileName(linkedPhone?.profileName || baileysInst.profileName || baileysInst.name);
        setProfilePicUrl(linkedPhone?.profilePicUrl || baileysInst.profilePicUrl || PRESET_AVATARS[0]);
        setProfileDescription(
          linkedPhone?.profileDescription ||
            baileysInst.businessProfile?.description ||
            'Atendimento oficial via WhatsApp • WA Connect Enterprise.'
        );
        setProfileError(null);
        setExecutedCommands(null);
        setProfileModalOpen(true);
      }
      if (onClearPreselectedBaileys) onClearPreselectedBaileys();
    }
  }, [preselectedBaileysInstanceId, instances, phones, onClearPreselectedBaileys]);

  const availableWabaIds = Array.from(
    new Set([
      ...knownWabaIds,
      ...instances.filter(i => i.wabaId).map(i => i.wabaId as string),
      ...phones.map(p => p.wabaId)
    ])
  );

  const handleLookupWabaId = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customWabaInput.trim();
    if (!trimmed) {
      setSelectedWabaId('ALL');
      return;
    }
    setKnownWabaIds(prev => Array.from(new Set([...prev, trimmed])));
    setSelectedWabaId(trimmed);
  };

  const activeCount = phones.filter(p => p.status === 'active').length;
  const inactiveCount = phones.filter(p => p.status === 'inactive').length;
  const receivingCount = phones.filter(p => p.inboundCapable && p.inboundStatus !== 'disabled').length;

  const displayedPhones = phones.filter(row => {
    if (statusFilter === 'active') return row.status === 'active';
    if (statusFilter === 'inactive') return row.status === 'inactive';
    if (statusFilter === 'receiving') return row.inboundCapable && row.inboundStatus !== 'disabled';
    return true;
  });

  const openProfileEditor = (phoneRow: WabaPhoneNumber) => {
    setEditingPhone(phoneRow);
    const defaultBaileys =
      phoneRow.linkedBaileysInstanceId ||
      baileysInstances.find(b => b.status === 'connected')?.id ||
      baileysInstances[0]?.id ||
      '';
    const hasConnectedBaileys = baileysInstances.some(b => b.id === defaultBaileys && b.status === 'connected');
    setSyncMode(hasConnectedBaileys ? 'both' : 'cloud_api');
    setBaileysInstanceId(defaultBaileys);
    setProfileName(phoneRow.profileName || phoneRow.verifiedName);
    setProfilePicUrl(phoneRow.profilePicUrl || PRESET_AVATARS[0]);
    setProfileDescription(phoneRow.profileDescription || '');
    setProfileError(null);
    setExecutedCommands(null);
    setProfileModalOpen(true);
  };

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setProfilePicUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileName.trim()) {
      setProfileError('Informe o nome comercial.');
      return;
    }
    if ((syncMode === 'baileys' || !editingPhone) && !baileysInstanceId) {
      setProfileError('Selecione uma sessão Baileys para aplicar a alteração.');
      return;
    }

    setSavingProfile(true);
    setProfileError(null);
    try {
      let res: { executedCommands: string[] };
      if (editingPhone) {
        res = await api.syncWabaProfile(editingPhone.id, {
          profileName: profileName.trim(),
          profileDescription: profileDescription.trim(),
          profilePicUrl: profilePicUrl.trim() || undefined,
          syncMode,
          baileysInstanceId: syncMode !== 'cloud_api' ? baileysInstanceId || undefined : undefined
        });
      } else {
        res = await api.updateBaileysProfile({
          baileysInstanceId,
          profileName: profileName.trim(),
          profileDescription: profileDescription.trim(),
          profilePicUrl: profilePicUrl.trim() || undefined
        });
      }
      setExecutedCommands(res.executedCommands);
      await loadPhones(selectedWabaId);
      onRefreshInstances();
    } catch (err: any) {
      setProfileError(err.message || 'Falha ao sincronizar perfil comercial via API');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleToggleStatus = async (phoneRow: WabaPhoneNumber) => {
    const nextStatus = phoneRow.status === 'active' ? 'inactive' : 'active';
    await api.updateWabaPhone(phoneRow.id, { status: nextStatus });
    await loadPhones(selectedWabaId);
  };

  const handleToggleInbound = async (phoneRow: WabaPhoneNumber) => {
    const nextInbound = !phoneRow.inboundCapable;
    await api.updateWabaPhone(phoneRow.id, {
      inboundCapable: nextInbound,
      inboundStatus: nextInbound ? 'enabled' : 'disabled'
    });
    await loadPhones(selectedWabaId);
  };

  const handleDeletePhone = async (id: string) => {
    if (confirm('Deseja desvincular este número de telefone da conta WABA?')) {
      await api.deleteWabaPhone(id);
      await loadPhones(selectedWabaId);
    }
  };

  const handleCreateWabaPhone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWabaId || !newDisplayPhone || !newVerifiedName) return;

    await api.createWabaPhone({
      wabaId: newWabaId.trim(),
      phoneNumberId: newPhoneNumberId || undefined,
      displayPhoneNumber: newDisplayPhone,
      verifiedName: newVerifiedName,
      status: newStatus,
      inboundCapable: newInboundCapable,
      linkedBaileysInstanceId: newBaileysId || undefined,
      profileName: newVerifiedName
    });

    setKnownWabaIds(prev => Array.from(new Set([...prev, newWabaId.trim()])));
    setAddModalOpen(false);
    await loadPhones(selectedWabaId);
  };

  const selectedBaileysInstance = baileysInstances.find(b => b.id === baileysInstanceId);

  return (
    <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-5 shadow-md space-y-5">
      {/* Header & WABA Selector */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 pb-4 border-b border-[#1E293B]">
        <div>
          <div className="flex items-center space-x-2 text-emerald-400 text-[11px] font-bold uppercase tracking-wider mb-1">
            <Building2 className="w-3.5 h-3.5" />
            <span>WabaNumbersView • Números WABA & Perfil Comercial</span>
          </div>
          <h2 className="text-base font-bold text-white tracking-tight">
            Números Vinculados à Conta WABA & Perfil Comercial (API + Baileys)
          </h2>
          <p className="text-xs text-gray-400 mt-0.5">
            Consulte os números vinculados a um WABA ID específico, acompanhe status (ativo, inativo e recebimento) e edite nome, foto e descrição sincronizados via API.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* WABA Dropdown */}
          <select
            aria-label="Selecionar conta WABA"
            value={selectedWabaId}
            onChange={e => {
              setSelectedWabaId(e.target.value);
              if (e.target.value !== 'ALL') {
                setCustomWabaInput(e.target.value);
              } else {
                setCustomWabaInput('');
              }
            }}
            className="bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-xs text-white font-mono"
          >
            <option value="ALL">Todas as Contas WABA</option>
            {availableWabaIds.map(waba => (
              <option key={waba} value={waba}>
                WABA: {waba}
              </option>
            ))}
          </select>

          {/* Direct WABA ID Lookup */}
          <form onSubmit={handleLookupWabaId} className="flex items-center">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-gray-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={customWabaInput}
                onChange={e => setCustomWabaInput(e.target.value)}
                placeholder="Buscar por WABA ID..."
                className="bg-[#0F172A] border border-[#334155] rounded-l-lg pl-8 pr-2.5 py-2 text-xs text-white font-mono w-44 focus:outline-none focus:border-indigo-500"
              />
            </div>
            <button
              type="submit"
              className="px-2.5 py-2 rounded-r-lg bg-[#1E293B] hover:bg-[#283548] border border-l-0 border-[#334155] text-xs text-gray-200 font-semibold transition"
            >
              Buscar
            </button>
          </form>

          <button
            onClick={() => loadPhones(selectedWabaId)}
            className="p-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-300 hover:text-white border border-[#334155] transition"
            title="Sincronizar Números WABA"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <button
            onClick={() => {
              setNewWabaId(
                selectedWabaId !== 'ALL'
                  ? selectedWabaId
                  : availableWabaIds[0] || 'waba_102938475620192'
              );
              setNewBaileysId(baileysInstances[0]?.id || '');
              setAddModalOpen(true);
            }}
            className="flex items-center space-x-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow transition"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Vincular Número WABA</span>
          </button>
        </div>
      </div>

      {/* KPI & Status Filter Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter('all')}
          className={`text-left bg-[#0F172A] border rounded-xl p-3.5 flex items-center justify-between transition ${
            statusFilter === 'all' ? 'border-indigo-500/60 ring-1 ring-indigo-500/30' : 'border-[#1E293B] hover:border-[#334155]'
          }`}
        >
          <div>
            <span className="text-[11px] text-gray-400 block">Total na Consulta</span>
            <strong className="text-lg font-bold text-white">{phones.length}</strong>
          </div>
          <Phone className="w-5 h-5 text-indigo-400" />
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'active' ? 'all' : 'active')}
          className={`text-left bg-[#0F172A] border rounded-xl p-3.5 flex items-center justify-between transition ${
            statusFilter === 'active' ? 'border-emerald-500 ring-1 ring-emerald-500/30' : 'border-emerald-500/20 hover:border-emerald-500/40'
          }`}
        >
          <div>
            <span className="text-[11px] text-gray-400 block">Ativos (Active)</span>
            <strong className="text-lg font-bold text-emerald-400">{activeCount}</strong>
          </div>
          <CheckCircle2 className="w-5 h-5 text-emerald-400" />
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'inactive' ? 'all' : 'inactive')}
          className={`text-left bg-[#0F172A] border rounded-xl p-3.5 flex items-center justify-between transition ${
            statusFilter === 'inactive' ? 'border-rose-500 ring-1 ring-rose-500/30' : 'border-rose-500/20 hover:border-rose-500/40'
          }`}
        >
          <div>
            <span className="text-[11px] text-gray-400 block">Inativos (Inactive)</span>
            <strong className="text-lg font-bold text-rose-400">{inactiveCount}</strong>
          </div>
          <XCircle className="w-5 h-5 text-rose-400" />
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'receiving' ? 'all' : 'receiving')}
          className={`text-left bg-[#0F172A] border rounded-xl p-3.5 flex items-center justify-between transition ${
            statusFilter === 'receiving' ? 'border-teal-500 ring-1 ring-teal-500/30' : 'border-teal-500/20 hover:border-teal-500/40'
          }`}
        >
          <div>
            <span className="text-[11px] text-gray-400 block">Recebendo (Receiving)</span>
            <strong className="text-lg font-bold text-teal-400">{receivingCount}</strong>
          </div>
          <Radio className="w-5 h-5 text-teal-400" />
        </button>
      </div>

      {fetchError && (
        <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-700/40 text-rose-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{fetchError}</span>
        </div>
      )}

      {/* Linked Phone Numbers Table */}
      <div className="overflow-x-auto rounded-xl border border-[#1E293B]">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#0F172A] border-b border-[#1E293B] text-[10px] text-gray-400 uppercase tracking-wider">
            <tr>
              <th className="py-3 px-4">Número & WABA ID</th>
              <th className="py-3 px-4">Perfil Comercial</th>
              <th className="py-3 px-4">Status (Active / Inactive)</th>
              <th className="py-3 px-4">Recebimento (Receiving)</th>
              <th className="py-3 px-4 text-right">Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E293B] bg-[#0B1120]/40">
            {loading && displayedPhones.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-gray-400">
                  Carregando números vinculados à conta WABA...
                </td>
              </tr>
            ) : displayedPhones.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-gray-400">
                  {selectedWabaId !== 'ALL'
                    ? `Nenhum número vinculado encontrado para a conta "${selectedWabaId}".`
                    : 'Nenhum número vinculado encontrado para este filtro.'}
                </td>
              </tr>
            ) : (
              displayedPhones.map(row => {
                const isActive = row.status === 'active';
                const isReceiving = row.inboundCapable && row.inboundStatus !== 'disabled';
                const linkedBaileys = baileysInstances.find(b => b.id === row.linkedBaileysInstanceId);

                return (
                  <tr key={row.id} className="hover:bg-[#1E293B]/40 transition">
                    {/* Número & WABA */}
                    <td className="py-3.5 px-4">
                      <div className="flex items-start space-x-2.5">
                        <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 shrink-0 mt-0.5">
                          <ShieldCheck className="w-4 h-4" />
                        </div>
                        <div className="space-y-0.5">
                          <div className="flex items-center space-x-2">
                            <span className="font-mono font-bold text-white text-xs">{row.displayPhoneNumber}</span>
                            <span
                              className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                                row.qualityRating === 'GREEN'
                                  ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                                  : row.qualityRating === 'YELLOW'
                                  ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                                  : 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                              }`}
                            >
                              {row.qualityRating}
                            </span>
                          </div>
                          <p className="text-[11px] text-gray-300 font-medium">{row.verifiedName}</p>
                          <p className="text-[10px] font-mono text-gray-500">
                            WABA: {row.wabaId} • ID: {row.phoneNumberId}
                          </p>
                        </div>
                      </div>
                    </td>

                    {/* Perfil Comercial */}
                    <td className="py-3.5 px-4">
                      <div className="flex items-center space-x-3 max-w-xs">
                        <img
                          src={row.profilePicUrl || PRESET_AVATARS[0]}
                          alt={row.profileName}
                          className="w-10 h-10 rounded-full object-cover ring-2 ring-indigo-500/30 shrink-0 bg-gray-900"
                        />
                        <div className="min-w-0">
                          <p className="font-semibold text-white truncate">{row.profileName}</p>
                          <p className="text-[11px] text-gray-400 truncate" title={row.profileDescription}>
                            {row.profileDescription || 'Sem descrição configurada'}
                          </p>
                          <div className="flex items-center space-x-1.5 mt-0.5 text-[10px]">
                            <span className="text-indigo-400 font-medium">
                              Baileys: {linkedBaileys ? linkedBaileys.name : 'API Cloud / Selecionar'}
                            </span>
                            {row.lastBaileysSyncAt && (
                              <span className="text-gray-500">
                                • Sinc: {new Date(row.lastBaileysSyncAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Status Active / Inactive */}
                    <td className="py-3.5 px-4">
                      <div className="flex flex-col items-start gap-1.5">
                        <span
                          className={`inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase border ${
                            isActive
                              ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                              : 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                          }`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${isActive ? 'bg-emerald-400' : 'bg-rose-400'}`}></span>
                          <span>{isActive ? 'Ativo • Active' : 'Inativo • Inactive'}</span>
                        </span>

                        <button
                          onClick={() => handleToggleStatus(row)}
                          className="text-[10px] text-gray-400 hover:text-white underline flex items-center space-x-1"
                        >
                          <Power className="w-3 h-3" />
                          <span>{isActive ? 'Inativar número' : 'Ativar número'}</span>
                        </button>
                      </div>
                    </td>

                    {/* Recebimento / Receiving */}
                    <td className="py-3.5 px-4">
                      <div className="space-y-1">
                        <div className="flex items-center space-x-1.5">
                          {isReceiving ? (
                            <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md bg-teal-500/15 text-teal-300 border border-teal-500/30 text-[10px] font-semibold">
                              <ArrowDownLeft className="w-3 h-3" />
                              <span>Recebendo • Receiving</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-semibold">
                              <ArrowUpRight className="w-3 h-3" />
                              <span>Somente Envio (Off)</span>
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-gray-400">
                          Throughput: <strong className="text-gray-200">{row.throughputLimit}</strong> • {row.messagingLimit}
                        </p>
                        <button
                          onClick={() => handleToggleInbound(row)}
                          className="text-[10px] text-indigo-400 hover:text-indigo-300 underline"
                        >
                          {isReceiving ? 'Desabilitar recebimento' : 'Habilitar recebimento'}
                        </button>
                      </div>
                    </td>

                    {/* Ações */}
                    <td className="py-3.5 px-4 text-right">
                      <div className="inline-flex items-center space-x-2">
                        <button
                          onClick={() => openProfileEditor(row)}
                          className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold shadow transition"
                        >
                          <Sliders className="w-3.5 h-3.5" />
                          <span>Editar Perfil</span>
                        </button>

                        <button
                          onClick={() => handleDeletePhone(row.id)}
                          className="p-1.5 rounded-lg bg-[#1E293B] hover:bg-rose-950/40 text-gray-400 hover:text-rose-400 transition"
                          title="Desvincular número"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Modal: Editar Perfil Comercial & Sincronizar via API */}
      {profileModalOpen && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-2xl p-6 shadow-2xl space-y-5 text-xs max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-indigo-400">
                <Sliders className="w-5 h-5" />
                <div>
                  <h3 className="text-sm font-bold text-white">
                    Editar Perfil Comercial & Sincronizar via API
                  </h3>
                  <p className="text-[11px] text-gray-400">
                    {editingPhone
                      ? `Número WABA: ${editingPhone.displayPhoneNumber} (${editingPhone.verifiedName})`
                      : 'Atualização direta via Socket Multi-Device Baileys'}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setProfileModalOpen(false)}
                className="text-gray-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveProfile} className="grid grid-cols-1 md:grid-cols-5 gap-5">
              {/* Left Form: 3 cols */}
              <div className="md:col-span-3 space-y-3.5">
                {editingPhone && (
                  <div>
                    <label className="block text-gray-400 mb-1 font-semibold">
                      Modo de Sincronização API *
                    </label>
                    <select
                      value={syncMode}
                      onChange={e => setSyncMode(e.target.value as 'both' | 'cloud_api' | 'baileys')}
                      className="w-full bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-white"
                    >
                      <option value="both">Dual-Sync (Meta Cloud API + Baileys)</option>
                      <option value="cloud_api">Somente Meta WABA Cloud API</option>
                      <option value="baileys">Somente Baileys Socket (WhatsApp Web)</option>
                    </select>
                  </div>
                )}

                {syncMode !== 'cloud_api' && (
                  <div>
                    <label className="block text-gray-400 mb-1 font-semibold">
                      Sessão Baileys Executora *
                    </label>
                    <select
                      value={baileysInstanceId}
                      onChange={e => setBaileysInstanceId(e.target.value)}
                      required={syncMode === 'baileys' || !editingPhone}
                      className="w-full bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-white"
                    >
                      <option value="">Selecione uma instância Baileys...</option>
                      {baileysInstances.map(b => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.phone ? `+${b.phone}` : 'Sem número'}) — {b.status.toUpperCase()}
                        </option>
                      ))}
                    </select>
                    {selectedBaileysInstance && selectedBaileysInstance.status !== 'connected' && (
                      <p className="text-[11px] text-amber-400 mt-1 flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>Esta sessão Baileys não está conectada. Conecte via QR Code antes de aplicar.</span>
                      </p>
                    )}
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-gray-400 font-semibold">Nome Comercial (Profile Name) *</label>
                    <span className="text-[10px] text-gray-500">{profileName.length}/25</span>
                  </div>
                  <input
                    type="text"
                    required
                    maxLength={25}
                    value={profileName}
                    onChange={e => setProfileName(e.target.value)}
                    placeholder="Ex: WA Connect Comercial"
                    className="w-full bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-gray-400 font-semibold">Descrição / Recado Comercial</label>
                    <span className="text-[10px] text-gray-500">{profileDescription.length}/139</span>
                  </div>
                  <textarea
                    rows={3}
                    maxLength={139}
                    value={profileDescription}
                    onChange={e => setProfileDescription(e.target.value)}
                    placeholder="Ex: Atendimento comercial oficial de Seg a Sex das 09h às 18h."
                    className="w-full bg-[#0F172A] border border-[#334155] rounded-lg p-3 text-white resize-none"
                  />
                </div>

                <div>
                  <label className="block text-gray-400 mb-1 font-semibold">Foto de Perfil (URL ou Upload Local)</label>
                  <div className="flex items-center space-x-2">
                    <input
                      type="text"
                      value={profilePicUrl}
                      onChange={e => setProfilePicUrl(e.target.value)}
                      placeholder="https://... ou faça upload ao lado"
                      className="flex-1 bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-white font-mono text-[11px]"
                    />
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={handlePhotoUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex items-center space-x-1 px-3 py-2 rounded-lg bg-[#1E293B] hover:bg-[#283548] text-gray-200 border border-[#334155] transition shrink-0"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload</span>
                    </button>
                  </div>

                  {/* Quick Preset Photos */}
                  <div className="flex items-center space-x-2 mt-2">
                    <span className="text-[10px] text-gray-500">Sugestões:</span>
                    {PRESET_AVATARS.map((url, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setProfilePicUrl(url)}
                        className={`w-7 h-7 rounded-full overflow-hidden ring-2 transition ${
                          profilePicUrl === url ? 'ring-indigo-500 scale-110' : 'ring-transparent opacity-70 hover:opacity-100'
                        }`}
                      >
                        <img src={url} alt="" className="w-full h-full object-cover" />
                      </button>
                    ))}
                  </div>
                </div>

                {profileError && (
                  <div className="p-2.5 rounded-lg bg-rose-950/50 border border-rose-700/50 text-rose-300 text-[11px]">
                    {profileError}
                  </div>
                )}

                {executedCommands && (
                  <div className="p-3 rounded-xl bg-emerald-950/40 border border-emerald-700/40 space-y-1.5">
                    <div className="flex items-center space-x-1.5 text-emerald-400 font-bold text-[11px]">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Perfil comercial sincronizado com sucesso via API!</span>
                    </div>
                    <div className="bg-[#0B1120] rounded-lg p-2 font-mono text-[10px] text-emerald-300 space-y-0.5">
                      {executedCommands.map((cmd, idx) => (
                        <div key={idx} className="truncate">&gt; {cmd}</div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-end space-x-2 pt-2 border-t border-[#1E293B]">
                  <button
                    type="button"
                    onClick={() => setProfileModalOpen(false)}
                    className="px-3 py-2 rounded-lg bg-[#1E293B] text-gray-300 hover:text-white"
                  >
                    Fechar
                  </button>
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="flex items-center space-x-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold shadow transition disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingProfile ? 'Sincronizando API...' : 'Salvar e Sincronizar Perfil'}</span>
                  </button>
                </div>
              </div>

              {/* Right Live WhatsApp Preview: 2 cols */}
              <div className="md:col-span-2 bg-[#0F172A] border border-[#1E293B] rounded-2xl p-4 flex flex-col justify-between space-y-4">
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-[10px] text-gray-400 uppercase font-bold tracking-wider">
                    <span>Preview WhatsApp</span>
                    <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                  </div>

                  <div className="bg-[#0B141A] border border-gray-800 rounded-2xl overflow-hidden shadow-inner">
                    <div className="bg-[#1F2C34] p-4 flex flex-col items-center text-center space-y-2">
                      <div className="relative">
                        <img
                          src={profilePicUrl || PRESET_AVATARS[0]}
                          alt="Preview"
                          className="w-20 h-20 rounded-full object-cover ring-2 ring-emerald-500/40 bg-gray-900"
                        />
                        <span className="absolute bottom-0 right-0 w-5 h-5 rounded-full bg-emerald-500 border-2 border-[#1F2C34] flex items-center justify-center">
                          <ImageIcon className="w-2.5 h-2.5 text-white" />
                        </span>
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-white">{profileName || 'Nome Comercial'}</h4>
                        <p className="text-[11px] text-emerald-400 font-mono">
                          {editingPhone?.displayPhoneNumber || (selectedBaileysInstance?.phone ? `+${selectedBaileysInstance.phone}` : '+55 11 98822-3344')}
                        </p>
                      </div>
                    </div>

                    <div className="p-3.5 space-y-2 border-t border-gray-800">
                      <span className="text-[10px] text-gray-500 uppercase font-semibold block">Recado / Descrição</span>
                      <p className="text-[11px] text-gray-200 leading-relaxed break-words">
                        {profileDescription || 'Nenhuma descrição informada.'}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[#111827] border border-[#1E293B] space-y-1.5 text-[10px] text-gray-400">
                  <div className="flex items-center space-x-1.5 text-indigo-400 font-semibold">
                    <Terminal className="w-3.5 h-3.5" />
                    <span>Endpoints & Socket API</span>
                  </div>
                  <p className="font-mono text-[10px] text-gray-400">• PUT /api/waba/phones/:id/profile</p>
                  <p className="font-mono text-[10px] text-gray-400">• sock.updateProfileName()</p>
                  <p className="font-mono text-[10px] text-gray-400">• sock.updateProfilePicture()</p>
                  <p className="font-mono text-[10px] text-gray-400">• sock.updateProfileStatus()</p>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Vincular Novo Número à Conta WABA */}
      {addModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateWabaPhone}
            className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4 text-xs"
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-emerald-400">
                <Phone className="w-5 h-5" />
                <h3 className="text-sm font-bold text-white">Vincular Número à Conta WABA</h3>
              </div>
              <button type="button" onClick={() => setAddModalOpen(false)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-gray-400 mb-1">WABA ID *</label>
                <input
                  type="text"
                  required
                  value={newWabaId}
                  onChange={e => setNewWabaId(e.target.value)}
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-400 mb-1">Número de Exibição *</label>
                  <input
                    type="text"
                    required
                    value={newDisplayPhone}
                    onChange={e => setNewDisplayPhone(e.target.value)}
                    placeholder="+55 11 3090-8855"
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-gray-400 mb-1">Phone Number ID</label>
                  <input
                    type="text"
                    value={newPhoneNumberId}
                    onChange={e => setNewPhoneNumberId(e.target.value)}
                    placeholder="Auto-gerado se vazio"
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-gray-400 mb-1">Nome Comercial Verificado *</label>
                <input
                  type="text"
                  required
                  value={newVerifiedName}
                  onChange={e => setNewVerifiedName(e.target.value)}
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-400 mb-1">Status Inicial</label>
                  <select
                    value={newStatus}
                    onChange={e => setNewStatus(e.target.value as 'active' | 'inactive')}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  >
                    <option value="active">Ativo (Active)</option>
                    <option value="inactive">Inativo (Inactive)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-gray-400 mb-1">Instância Baileys (Perfil)</label>
                  <select
                    value={newBaileysId}
                    onChange={e => setNewBaileysId(e.target.value)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  >
                    <option value="">Nenhuma</option>
                    {baileysInstances.map(b => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="flex items-center space-x-2 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newInboundCapable}
                  onChange={e => setNewInboundCapable(e.target.checked)}
                  className="rounded border-gray-600 bg-[#1E293B] text-emerald-500"
                />
                <span className="text-gray-300">Habilitar recebimento de mensagens (Receiving / Inbound Webhook)</span>
              </label>
            </div>

            <div className="flex items-center justify-end space-x-2 pt-3 border-t border-[#1E293B]">
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="px-3 py-1.5 rounded-lg bg-[#1E293B] text-gray-300 hover:text-white"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold shadow"
              >
                Salvar Número WABA
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
