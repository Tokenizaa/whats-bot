import React, { useState } from 'react';
import { 
  Layers, 
  Plus, 
  Trash2, 
  Smartphone, 
  CheckCircle2, 
  Calendar, 
  DollarSign, 
  HelpCircle, 
  ClipboardList, 
  X,
  Play,
  Send
} from 'lucide-react';
import { WhatsAppFlow, FlowScreenField } from '../types';
import { api } from '../services/api';

interface FlowsViewProps {
  flows: WhatsAppFlow[];
  onRefresh: () => void;
}

export const FlowsView: React.FC<FlowsViewProps> = ({ flows, onRefresh }) => {
  const [selectedFlow, setSelectedFlow] = useState<WhatsAppFlow>(flows[0] || null);
  const [newModalOpen, setNewModalOpen] = useState(false);

  // Form state
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [ctaText, setCtaText] = useState('Preencher Formulário 📋');
  const [category, setCategory] = useState<WhatsAppFlow['category']>('appointment');
  const [fields, setFields] = useState<FlowScreenField[]>([
    { id: 'f1', label: 'Nome da Empresa', type: 'text', required: true, placeholder: 'Ex: ACME Corp' },
    { id: 'f2', label: 'Telefone de Contato', type: 'phone', required: true, placeholder: '5511999998888' },
    { id: 'f3', label: 'Data Preferida', type: 'date', required: true }
  ]);

  const handleAddField = () => {
    const nextId = `f_${Date.now().toString(36)}`;
    setFields([
      ...fields,
      { id: nextId, label: 'Novo Campo', type: 'text', required: false, placeholder: 'Digite aqui...' }
    ]);
  };

  const handleRemoveField = (id: string) => {
    setFields(fields.filter(f => f.id !== id));
  };

  const handleCreateFlow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name || !title) return;

    await api.createFlow({
      name,
      title,
      description,
      ctaText,
      category,
      fields
    });

    setNewModalOpen(false);
    setName('');
    setTitle('');
    setDescription('');
    onRefresh();
  };

  const handleDelete = async (id: string) => {
    if (confirm('Tem certeza que deseja excluir este WhatsApp Flow?')) {
      await api.deleteFlow(id);
      onRefresh();
    }
  };

  const activeFlow = selectedFlow || flows[0];

  return (
    <div className="h-full flex flex-col bg-[#0B1120] overflow-y-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#1E293B]">
        <div>
          <div className="flex items-center space-x-2 text-indigo-400 text-xs font-semibold uppercase tracking-wider mb-1">
            <Layers className="w-3.5 h-3.5" />
            <span>Formulários Nativos no WhatsApp (Meta Cloud API)</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">WhatsApp Flows Interativos</h1>
          <p className="text-xs text-gray-400 mt-0.5">
            Crie formulários ricos executados nativamente dentro do WhatsApp para agendamentos, orçamentos e cadastros com conversão imediata em Leads no CRM Kanban.
          </p>
        </div>

        <button
          onClick={() => setNewModalOpen(true)}
          className="flex items-center space-x-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow transition"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Novo WhatsApp Flow</span>
        </button>
      </div>

      {/* Main Grid: Flows list + Smartphone Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 flex-1 min-h-[500px]">
        {/* Flows list (7 cols) */}
        <div className="lg:col-span-7 space-y-3">
          {flows.map(fl => {
            const isSelected = activeFlow?.id === fl.id;
            return (
              <div
                key={fl.id}
                onClick={() => setSelectedFlow(fl)}
                className={`p-5 rounded-2xl bg-[#111827] border cursor-pointer transition flex items-start justify-between gap-4 ${
                  isSelected
                    ? 'border-indigo-500/80 bg-indigo-950/20 shadow-md shadow-indigo-500/10'
                    : 'border-[#1E293B] hover:border-[#334155]'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-center space-x-2">
                    <span className="w-7 h-7 rounded-lg bg-indigo-500/20 text-indigo-400 flex items-center justify-center font-bold">
                      <ClipboardList className="w-4 h-4" />
                    </span>
                    <div>
                      <h3 className="text-sm font-bold text-white">{fl.name}</h3>
                      <p className="text-[11px] text-gray-400">{fl.title}</p>
                    </div>
                  </div>

                  <p className="text-xs text-gray-400 leading-relaxed">{fl.description}</p>

                  <div className="flex items-center space-x-3 text-[11px] text-gray-400 pt-1">
                    <span className="text-indigo-400 font-semibold">{fl.fields.length} campos interativos</span>
                    <span>Botão no WhatsApp: <strong className="text-white">"{fl.ctaText}"</strong></span>
                  </div>
                </div>

                <div className="flex items-center space-x-2 shrink-0">
                  <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                    {fl.status}
                  </span>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(fl.id);
                    }}
                    className="p-1.5 rounded-lg text-gray-500 hover:text-rose-400 hover:bg-[#1E293B] transition"
                    title="Excluir Flow"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Smartphone Flow Simulation (5 cols) */}
        <div className="lg:col-span-5 bg-[#111827] border border-[#1E293B] rounded-2xl p-5 flex flex-col items-center justify-between shadow-lg">
          <div className="w-full text-center pb-3 border-b border-[#1E293B]">
            <span className="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center justify-center gap-1.5">
              <Smartphone className="w-4 h-4" />
              <span>Simulador de Tela Nativa WhatsApp Flow</span>
            </span>
          </div>

          {activeFlow && (
            <div className="w-72 my-3 bg-[#0F172A] border-4 border-[#334155] rounded-[36px] p-3.5 shadow-2xl relative overflow-hidden">
              <div className="w-24 h-4 bg-[#334155] rounded-b-xl mx-auto mb-3"></div>

              {/* Native WhatsApp Flow Form Screen */}
              <div className="bg-[#1E293B] rounded-2xl p-4 space-y-3 border border-[#334155] text-xs">
                <div className="border-b border-gray-700 pb-2">
                  <h4 className="font-bold text-white text-xs">{activeFlow.title}</h4>
                  <p className="text-[10px] text-gray-400">{activeFlow.description}</p>
                </div>

                <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
                  {activeFlow.fields.map((fld, idx) => (
                    <div key={idx} className="space-y-1">
                      <label className="text-[10px] font-semibold text-gray-300 block">
                        {fld.label} {fld.required && <span className="text-rose-400">*</span>}
                      </label>
                      {fld.type === 'dropdown' ? (
                        <select className="w-full bg-[#0F172A] border border-[#334155] rounded-lg px-2 py-1 text-[11px] text-gray-200">
                          {fld.options?.map((opt, oIdx) => (
                            <option key={oIdx}>{opt}</option>
                          ))}
                        </select>
                      ) : fld.type === 'radio' ? (
                        <div className="space-y-1">
                          {fld.options?.map((opt, oIdx) => (
                            <label key={oIdx} className="flex items-center space-x-1.5 text-[10px] text-gray-300">
                              <input type="radio" name={fld.id} defaultChecked={oIdx === 0} className="text-emerald-500" />
                              <span>{opt}</span>
                            </label>
                          ))}
                        </div>
                      ) : (
                        <input
                          type={fld.type === 'date' ? 'date' : 'text'}
                          placeholder={fld.placeholder || ''}
                          className="w-full bg-[#0F172A] border border-[#334155] rounded-lg px-2 py-1 text-[11px] text-white"
                        />
                      )}
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => alert('Simulação: Dados enviados! Lead criado automaticamente no Kanban.')}
                  className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow transition mt-2"
                >
                  Enviar Resposta
                </button>
              </div>
            </div>
          )}

          <div className="w-full text-center pt-3 border-t border-[#1E293B]">
            <p className="text-[10px] text-gray-400">
              Quando o cliente clica em "Enviar Resposta", os dados chegam via webhook oficial e geram automaticamente um Lead qualificado no Kanban.
            </p>
          </div>
        </div>
      </div>

      {/* New Flow Modal */}
      {newModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateFlow} className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-lg p-6 shadow-2xl space-y-4 text-xs max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-emerald-400">
                <Layers className="w-5 h-5" />
                <h3 className="text-sm font-bold text-white">Criar WhatsApp Flow</h3>
              </div>
              <button type="button" onClick={() => setNewModalOpen(false)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-gray-400 mb-1">Nome Interno do Flow *</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder="Ex: Form Agendamento Consultoria"
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-400 mb-1">Título Exibido no Formulário *</label>
                  <input
                    type="text"
                    required
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    placeholder="Ex: Agende sua Demonstração"
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-gray-400 mb-1">Texto do Botão no Chat *</label>
                  <input
                    type="text"
                    required
                    value={ctaText}
                    onChange={e => setCtaText(e.target.value)}
                    placeholder="Ex: Abrir Formulário 📋"
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-gray-400 mb-1">Descrição</label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  placeholder="Preencha os campos abaixo para confirmarmos..."
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg p-2.5 text-white resize-none"
                />
              </div>

              {/* Fields Builder */}
              <div className="pt-2 border-t border-[#1E293B] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-white">Campos do Formulário</span>
                  <button
                    type="button"
                    onClick={handleAddField}
                    className="px-2.5 py-1 rounded bg-[#1E293B] hover:bg-[#283548] text-emerald-400 font-semibold"
                  >
                    + Adicionar Campo
                  </button>
                </div>

                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {fields.map((f, fIdx) => (
                    <div key={f.id} className="p-2.5 rounded-xl bg-[#0F172A] border border-[#334155] flex items-center justify-between gap-2">
                      <input
                        type="text"
                        value={f.label}
                        onChange={e => {
                          const updated = [...fields];
                          updated[fIdx].label = e.target.value;
                          setFields(updated);
                        }}
                        className="bg-transparent text-white font-medium focus:outline-none flex-1 border-b border-transparent focus:border-indigo-500"
                      />
                      <select
                        value={f.type}
                        onChange={e => {
                          const updated = [...fields];
                          updated[fIdx].type = e.target.value as any;
                          setFields(updated);
                        }}
                        className="bg-[#1E293B] text-gray-300 border border-[#334155] rounded px-2 py-0.5 text-[11px]"
                      >
                        <option value="text">Texto</option>
                        <option value="email">E-mail</option>
                        <option value="phone">Telefone</option>
                        <option value="date">Data</option>
                        <option value="dropdown">Menu Seleção</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => handleRemoveField(f.id)}
                        className="text-gray-500 hover:text-rose-400 p-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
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
                Publicar WhatsApp Flow
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
