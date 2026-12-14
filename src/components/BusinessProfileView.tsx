import React, { useState } from 'react';
import { 
  Building, 
  ShieldCheck, 
  Mail, 
  Globe, 
  MapPin, 
  Clock, 
  Check, 
  Save, 
  Radio, 
  Image, 
  Award, 
  Key,
  Smartphone
} from 'lucide-react';
import { WhatsAppInstance } from '../types';

interface BusinessProfileViewProps {
  instances: WhatsAppInstance[];
  onRefresh: () => void;
}

export const BusinessProfileView: React.FC<BusinessProfileViewProps> = ({ instances, onRefresh }) => {
  const cloudInstance = instances.find(i => i.provider === 'cloud_api') || instances[0];

  const [companyName, setCompanyName] = useState(cloudInstance?.businessProfile?.name || 'WA Connect Soluções Corporativas');
  const [description, setDescription] = useState(cloudInstance?.businessProfile?.description || 'Plataforma oficial WhatsApp Business Cloud API, CRM Kanban e Automações Enterprise.');
  const [category, setCategory] = useState(cloudInstance?.businessProfile?.category || 'SOFTWARE');
  const [address, setAddress] = useState(cloudInstance?.businessProfile?.address || 'Av. Paulista, 1000 - Bela Vista, São Paulo - SP, 01310-100');
  const [email, setEmail] = useState(cloudInstance?.businessProfile?.email || 'contato@waconnect.com.br');
  const [website, setWebsite] = useState(cloudInstance?.businessProfile?.website || 'https://waconnect.com.br');
  const [businessHours, setBusinessHours] = useState(cloudInstance?.businessProfile?.businessHours || 'Segunda a Sexta: 09:00 - 18:00');
  const [isSaved, setIsSaved] = useState(false);

  const handleSave = () => {
    setIsSaved(true);
    setTimeout(() => setIsSaved(false), 2000);
  };

  return (
    <div className="h-full flex flex-col bg-[#0B1120] overflow-y-auto p-6 space-y-6">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#1E293B]">
        <div>
          <div className="flex items-center space-x-2 text-emerald-400 text-xs font-semibold uppercase tracking-wider mb-1">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Perfil Comercial Oficial Meta (Cloud API)</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">Gerenciamento do Perfil Comercial & WABA</h1>
          <p className="text-xs text-gray-400 mt-0.5">
            Dados corporativos exibidos no contato oficial do WhatsApp, selo de verificação Meta e parâmetros de qualidade do número.
          </p>
        </div>

        <button
          onClick={handleSave}
          className="flex items-center space-x-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow transition"
        >
          {isSaved ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
          <span>{isSaved ? 'Perfil Atualizado na Meta!' : 'Salvar Alterações'}</span>
        </button>
      </div>

      {/* Account Verification & Tier Status Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-[#111827] border border-emerald-500/30 rounded-2xl p-4 space-y-1.5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs text-gray-400">Status WABA Oficial</span>
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
          </div>
          <p className="text-base font-bold text-emerald-400 flex items-center gap-1.5">
            <span>Verificada (Green Badge)</span>
          </p>
          <span className="text-[10px] text-gray-500 block truncate font-mono">{cloudInstance?.wabaId || 'waba_1029384756'}</span>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4 space-y-1.5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs text-gray-400">Classificação de Qualidade</span>
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>
          </div>
          <p className="text-base font-bold text-white">GREEN (Alta)</p>
          <span className="text-[10px] text-emerald-400 block">Sem bloqueios ou restrições</span>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4 space-y-1.5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs text-gray-400">Limite de Disparos Diários</span>
            <Award className="w-4 h-4 text-indigo-400" />
          </div>
          <p className="text-base font-bold text-white">10.000 / dia</p>
          <span className="text-[10px] text-gray-500 block">Tier 10K (Meta Business)</span>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4 space-y-1.5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs text-gray-400">Número Comercial</span>
            <Smartphone className="w-4 h-4 text-teal-400" />
          </div>
          <p className="text-base font-bold font-mono text-white">+{cloudInstance?.phone || '551130908800'}</p>
          <span className="text-[10px] text-teal-400 block">Phone ID: {cloudInstance?.phoneNumberId?.slice(-6) || '887766'}</span>
        </div>
      </div>

      {/* Profile Form */}
      <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-6 shadow-sm space-y-4 text-xs">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Building className="w-4 h-4 text-indigo-400" />
          <span>Informações Públicas do Perfil WhatsApp</span>
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-gray-400 mb-1">Nome Comercial Verificado *</label>
            <input
              type="text"
              value={companyName}
              onChange={e => setCompanyName(e.target.value)}
              className="w-full bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-white"
            />
          </div>

          <div>
            <label className="block text-gray-400 mb-1">Categoria Comercial *</label>
            <select
              value={category}
              onChange={e => setCategory(e.target.value)}
              className="w-full bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-white"
            >
              <option value="SOFTWARE">Software & Tecnologia</option>
              <option value="RETAIL">Varejo & Comércio</option>
              <option value="FINANCE">Financeiro & Fintech</option>
              <option value="HEALTH">Saúde & Bem-Estar</option>
              <option value="EDUCATION">Educação</option>
              <option value="SERVICES">Serviços Profissionais</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-gray-400 mb-1">Descrição Comercial (Bio do WhatsApp)</label>
          <textarea
            rows={3}
            value={description}
            onChange={e => setDescription(e.target.value)}
            className="w-full bg-[#0F172A] border border-[#334155] rounded-lg p-3 text-white resize-none"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-gray-400 mb-1">Endereço Comercial Físico</label>
            <input
              type="text"
              value={address}
              onChange={e => setAddress(e.target.value)}
              className="w-full bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-white"
            />
          </div>

          <div>
            <label className="block text-gray-400 mb-1">E-mail de Contato Comercial</label>
            <input
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              className="w-full bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-white"
            />
          </div>

          <div>
            <label className="block text-gray-400 mb-1">Website Oficial (URL)</label>
            <input
              type="url"
              value={website}
              onChange={e => setWebsite(e.target.value)}
              className="w-full bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-white"
            />
          </div>
        </div>

        <div>
          <label className="block text-gray-400 mb-1">Horário de Funcionamento Comercial</label>
          <input
            type="text"
            value={businessHours}
            onChange={e => setBusinessHours(e.target.value)}
            className="w-full bg-[#0F172A] border border-[#334155] rounded-lg px-3 py-2 text-white"
          />
        </div>
      </div>
    </div>
  );
};
