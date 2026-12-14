import React, { useState } from 'react';
import { 
  Send, 
  Plus, 
  Play, 
  Calendar, 
  Tag, 
  CheckCircle2, 
  AlertCircle, 
  Clock, 
  Users, 
  BarChart2, 
  X,
  FileCheck2,
  TrendingUp
} from 'lucide-react';
import { Campaign, WhatsAppTemplate, WhatsAppInstance, Pipeline } from '../types';
import { api } from '../services/api';

interface CampaignsViewProps {
  campaigns: Campaign[];
  templates: WhatsAppTemplate[];
  instances: WhatsAppInstance[];
  pipeline: Pipeline;
  onRefresh: () => void;
}

export const CampaignsView: React.FC<CampaignsViewProps> = ({
  campaigns,
  templates,
  instances,
  pipeline,
  onRefresh
}) => {
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [templateId, setTemplateId] = useState(templates[0]?.id || '');
  const [instanceId, setInstanceId] = useState(instances.find(i => i.provider === 'cloud_api')?.id || instances[0]?.id || '');
  const [selectedTag, setSelectedTag] = useState('');
  const [selectedStageId, setSelectedStageId] = useState('all');
  const [scheduledFor, setScheduledFor] = useState('');
  const [isStartingId, setIsStartingId] = useState<string | null>(null);

  const approvedTemplates = templates.filter(t => t.status === 'APPROVED');

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name || !templateId || !instanceId) return;

    await api.createCampaign({
      name,
      templateId,
      instanceId,
      targetTags: selectedTag ? [selectedTag] : ['Todos os Leads'],
      targetStageId: selectedStageId === 'all' ? undefined : selectedStageId,
      scheduledFor: scheduledFor || new Date().toISOString()
    });

    setNewModalOpen(false);
    setName('');
    onRefresh();
  };

  const handleStartCampaign = async (id: string) => {
    setIsStartingId(id);
    try {
      await api.startCampaign(id);
      onRefresh();
    } catch (err) {
      console.error('Error starting campaign:', err);
    } finally {
      setTimeout(() => setIsStartingId(null), 1000);
    }
  };

  return (
    <div className="h-full flex flex-col bg-[#0B1120] overflow-y-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#1E293B]">
        <div>
          <div className="flex items-center space-x-2 text-indigo-400 text-xs font-semibold uppercase tracking-wider mb-1">
            <Send className="w-3.5 h-3.5" />
            <span>Disparos em Massa & Drip Campaigns</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">Campanhas Empresariais com Templates Meta</h1>
          <p className="text-xs text-gray-400 mt-0.5">
            Dispare templates oficiais aprovados para bases segmentadas por tags e etapas do CRM Kanban com respeito às regras de opt-in e limites de envio.
          </p>
        </div>

        <button
          onClick={() => {
            if (approvedTemplates.length > 0) setTemplateId(approvedTemplates[0].id);
            setNewModalOpen(true);
          }}
          className="flex items-center space-x-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow transition"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Nova Campanha</span>
        </button>
      </div>

      {/* Campaigns Grid */}
      <div className="space-y-4">
        {campaigns.map(camp => {
          const isRunning = camp.status === 'running';
          const isCompleted = camp.status === 'completed';
          const deliveryRate = camp.sentCount > 0 ? Math.round((camp.deliveredCount / camp.sentCount) * 100) : 0;
          const readRate = camp.deliveredCount > 0 ? Math.round((camp.readCount / camp.deliveredCount) * 100) : 0;

          return (
            <div
              key={camp.id}
              className="bg-[#111827] border border-[#1E293B] hover:border-[#334155] rounded-2xl p-5 shadow-sm space-y-4 transition"
            >
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center space-x-2.5">
                    <h3 className="text-sm font-bold text-white">{camp.name}</h3>
                    <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full border ${
                      isCompleted
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                        : isRunning
                        ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30 animate-pulse'
                        : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                    }`}>
                      {camp.status === 'completed' ? 'Concluída' : camp.status === 'running' ? 'Em Disparo...' : 'Agendada'}
                    </span>
                  </div>

                  <p className="text-xs text-gray-400">
                    Template: <strong className="text-indigo-400 font-mono">{camp.templateName}</strong> • Instância: {camp.instanceId}
                  </p>
                </div>

                {camp.status !== 'completed' && (
                  <button
                    onClick={() => handleStartCampaign(camp.id)}
                    disabled={isStartingId === camp.id || isRunning}
                    className="flex items-center space-x-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow transition disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{isRunning ? 'Processando Fila...' : 'Iniciar Disparos'}</span>
                  </button>
                )}
              </div>

              {/* Progress and KPIs */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 bg-[#0F172A] p-3.5 rounded-xl border border-[#1E293B] text-xs">
                <div>
                  <span className="text-gray-400 block text-[10px]">Público Alvo</span>
                  <span className="text-white font-bold text-sm">{camp.audienceCount} contatos</span>
                </div>
                <div>
                  <span className="text-gray-400 block text-[10px]">Enviadas</span>
                  <span className="text-indigo-400 font-bold text-sm">{camp.sentCount} ({camp.audienceCount > 0 ? Math.round((camp.sentCount / camp.audienceCount) * 100) : 0}%)</span>
                </div>
                <div>
                  <span className="text-gray-400 block text-[10px]">Entregues</span>
                  <span className="text-teal-400 font-bold text-sm">{camp.deliveredCount} ({deliveryRate}%)</span>
                </div>
                <div>
                  <span className="text-gray-400 block text-[10px]">Lidas</span>
                  <span className="text-emerald-400 font-bold text-sm">{camp.readCount} ({readRate}%)</span>
                </div>
              </div>

              {/* Segment criteria */}
              <div className="flex flex-wrap items-center justify-between text-[11px] text-gray-400 pt-1">
                <div className="flex items-center space-x-2">
                  <Tag className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Segmentação: <strong>{camp.targetTags.join(', ')}</strong></span>
                </div>
                <div className="flex items-center space-x-1.5">
                  <Clock className="w-3.5 h-3.5" />
                  <span>Criada em: {new Date(camp.createdAt).toLocaleDateString('pt-BR')}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* New Campaign Modal */}
      {newModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <form onSubmit={handleCreate} className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-lg p-6 shadow-2xl space-y-4 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-emerald-400">
                <Send className="w-5 h-5" />
                <h3 className="text-sm font-bold text-white">Criar Nova Campanha de Disparo</h3>
              </div>
              <button type="button" onClick={() => setNewModalOpen(false)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-gray-400 mb-1">Nome da Campanha *</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder="Ex: Reativação Clientes Q4"
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-400 mb-1">Template Oficial Meta Aprovado *</label>
                  <select
                    value={templateId}
                    onChange={e => setTemplateId(e.target.value)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  >
                    {approvedTemplates.map(t => (
                      <option key={t.id} value={t.id}>{t.name} ({t.category})</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-gray-400 mb-1">Instância Disparadora *</label>
                  <select
                    value={instanceId}
                    onChange={e => setInstanceId(e.target.value)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  >
                    {instances.map(inst => (
                      <option key={inst.id} value={inst.id}>
                        {inst.name} ({inst.provider === 'cloud_api' ? 'Meta Cloud API Oficial' : 'Baileys Web'})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-400 mb-1">Filtrar por Tag de Contato</label>
                  <input
                    type="text"
                    value={selectedTag}
                    onChange={e => setSelectedTag(e.target.value)}
                    placeholder="Ex: Enterprise, Quente"
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  />
                </div>

                <div>
                  <label className="block text-gray-400 mb-1">Filtrar por Etapa do Funil CRM</label>
                  <select
                    value={selectedStageId}
                    onChange={e => setSelectedStageId(e.target.value)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  >
                    <option value="all">Todas as Etapas</option>
                    {pipeline.stages.map(s => (
                      <option key={s.id} value={s.id}>{s.title}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[#0F172A] border border-[#1E293B] text-[11px] text-gray-400">
              <span className="text-emerald-400 font-semibold block mb-0.5">Conformidade com Opt-in:</span>
              Apenas contatos com consentimento explícito registrado (Opt-in) receberão os disparos da campanha.
            </div>

            <div className="flex items-center justify-end space-x-2 pt-2 border-t border-[#1E293B]">
              <button
                type="button"
                onClick={() => setNewModalOpen(false)}
                className="px-3 py-1.5 rounded-lg bg-[#1E293B] text-gray-300 hover:text-white"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold shadow"
              >
                Agendar Campanha
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
