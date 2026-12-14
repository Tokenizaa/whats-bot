import React, { useState } from 'react';
import { 
  FileCheck2, 
  Plus, 
  Search, 
  Trash2, 
  CheckCircle2, 
  AlertCircle, 
  Clock, 
  Smartphone, 
  Sparkles, 
  ExternalLink, 
  X,
  FileText,
  Image,
  ArrowRight
} from 'lucide-react';
import { WhatsAppTemplate, TemplateCategory } from '../types';
import { api } from '../services/api';

interface TemplatesViewProps {
  templates: WhatsAppTemplate[];
  onRefresh: () => void;
}

export const TemplatesView: React.FC<TemplatesViewProps> = ({ templates, onRefresh }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedTemplate, setSelectedTemplate] = useState<WhatsAppTemplate>(templates[0] || null);
  const [newModalOpen, setNewModalOpen] = useState(false);

  // New Template form state
  const [name, setName] = useState('');
  const [category, setCategory] = useState<TemplateCategory>('MARKETING');
  const [headerType, setHeaderType] = useState<'NONE' | 'TEXT' | 'IMAGE' | 'DOCUMENT'>('TEXT');
  const [headerText, setHeaderText] = useState('Novidade Exclusiva!');
  const [bodyText, setBodyText] = useState('Olá {{1}}, temos uma condição especial para a sua empresa {{2}} válida até {{3}}.');
  const [footerText, setFooterText] = useState('Responda esta mensagem para mais informações.');
  const [button1Text, setButton1Text] = useState('Quero Aproveitar');
  const [button2Text, setButton2Text] = useState('Falar com Consultor');

  const handleCreateTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name || !bodyText) return;

    const components: any[] = [];
    if (headerType === 'TEXT') {
      components.push({ type: 'HEADER', format: 'TEXT', text: headerText });
    } else if (headerType === 'IMAGE') {
      components.push({ type: 'HEADER', format: 'IMAGE', text: 'Imagem de cabeçalho' });
    } else if (headerType === 'DOCUMENT') {
      components.push({ type: 'HEADER', format: 'DOCUMENT', text: 'Documento PDF' });
    }

    components.push({ type: 'BODY', text: bodyText });
    if (footerText) components.push({ type: 'FOOTER', text: footerText });

    const buttons: any[] = [];
    if (button1Text) buttons.push({ type: 'QUICK_REPLY', text: button1Text });
    if (button2Text) buttons.push({ type: 'QUICK_REPLY', text: button2Text });
    if (buttons.length) components.push({ type: 'BUTTONS', buttons });

    const formattedName = name.toLowerCase().replace(/[^a-z0-9_]/g, '_');

    await api.createTemplate({
      name: formattedName,
      category,
      language: 'pt_BR',
      components
    });

    setNewModalOpen(false);
    setName('');
    onRefresh();
  };

  const handleDelete = async (id: string) => {
    if (confirm('Tem certeza que deseja remover este template da conta Meta Cloud API?')) {
      await api.deleteTemplate(id);
      onRefresh();
    }
  };

  const filteredTemplates = templates.filter(tpl => {
    if (selectedCategory !== 'all' && tpl.category !== selectedCategory) return false;
    if (searchTerm && !tpl.name.toLowerCase().includes(searchTerm.toLowerCase())) return false;
    return true;
  });

  const activeTpl = selectedTemplate || templates[0];
  const headerComp = activeTpl?.components.find(c => c.type === 'HEADER');
  const bodyComp = activeTpl?.components.find(c => c.type === 'BODY');
  const footerComp = activeTpl?.components.find(c => c.type === 'FOOTER');
  const buttonsComp = activeTpl?.components.find(c => c.type === 'BUTTONS');

  return (
    <div className="h-full flex flex-col bg-[#0B1120] overflow-y-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#1E293B]">
        <div>
          <div className="flex items-center space-x-2 text-indigo-400 text-xs font-semibold uppercase tracking-wider mb-1">
            <FileCheck2 className="w-3.5 h-3.5" />
            <span>WhatsApp Business Platform Oficial (Meta Cloud API)</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">Gerenciador de Templates Oficiais da Meta</h1>
          <p className="text-xs text-gray-400 mt-0.5">
            Modelos pré-aprovados para marketing, utilidade e autenticação. Obrigatórios para iniciar conversas fora da janela de 24 horas.
          </p>
        </div>

        <button
          onClick={() => setNewModalOpen(true)}
          className="flex items-center space-x-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow transition"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Criar Novo Template</span>
        </button>
      </div>

      {/* Main Grid: Templates List + Live Mobile Smartphone Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 flex-1 min-h-[500px]">
        {/* Left Column: Template List (7 cols) */}
        <div className="lg:col-span-7 space-y-4 flex flex-col">
          {/* Filter Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Buscar por nome do modelo..."
                className="w-full bg-[#111827] border border-[#1E293B] rounded-xl pl-9 pr-4 py-2 text-xs text-white placeholder-gray-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>

            <div className="flex items-center space-x-1.5 text-xs">
              {['all', 'MARKETING', 'UTILITY', 'AUTHENTICATION'].map(cat => (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition ${
                    selectedCategory === cat
                      ? 'bg-indigo-600 text-white'
                      : 'bg-[#111827] text-gray-400 hover:text-white border border-[#1E293B]'
                  }`}
                >
                  {cat === 'all' ? 'Todos' : cat}
                </button>
              ))}
            </div>
          </div>

          {/* Cards List */}
          <div className="space-y-3 flex-1 overflow-y-auto">
            {filteredTemplates.map(tpl => {
              const isSelected = activeTpl?.id === tpl.id;
              const isApproved = tpl.status === 'APPROVED';

              return (
                <div
                  key={tpl.id}
                  onClick={() => setSelectedTemplate(tpl)}
                  className={`p-4 rounded-2xl bg-[#111827] border cursor-pointer transition flex items-center justify-between gap-4 group ${
                    isSelected
                      ? 'border-indigo-500/80 bg-indigo-950/20 shadow-md shadow-indigo-500/10'
                      : 'border-[#1E293B] hover:border-[#334155]'
                  }`}
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center space-x-2">
                      <h3 className="text-xs font-bold font-mono text-white group-hover:text-indigo-300 transition truncate">
                        {tpl.name}
                      </h3>
                      <span className="text-[10px] uppercase font-bold px-2 py-0.2 rounded bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
                        {tpl.category}
                      </span>
                    </div>

                    <p className="text-xs text-gray-400 line-clamp-1">
                      {tpl.components.find(c => c.type === 'BODY')?.text || 'Template oficial Meta Cloud API'}
                    </p>

                    <div className="flex items-center space-x-3 text-[10px] text-gray-500">
                      <span>Idioma: {tpl.language}</span>
                      <span>Qualidade: <strong className="text-emerald-400">{tpl.qualityRating}</strong></span>
                      <span>Atualizado em: {new Date(tpl.lastUpdated).toLocaleDateString('pt-BR')}</span>
                    </div>
                  </div>

                  <div className="flex items-center space-x-2 shrink-0">
                    <span className={`text-[10px] font-bold px-2.5 py-1 rounded-full border ${
                      isApproved
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                        : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                    }`}>
                      {tpl.status}
                    </span>

                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(tpl.id);
                      }}
                      className="p-1.5 rounded-lg text-gray-500 hover:text-rose-400 hover:bg-[#1E293B] transition"
                      title="Excluir Template"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Column: Live Mobile Smartphone Preview (5 cols) */}
        <div className="lg:col-span-5 bg-[#111827] border border-[#1E293B] rounded-2xl p-5 flex flex-col items-center justify-between shadow-lg">
          <div className="w-full text-center pb-3 border-b border-[#1E293B]">
            <span className="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center justify-center gap-1.5">
              <Smartphone className="w-4 h-4" />
              <span>Pré-Visualização no WhatsApp Oficial</span>
            </span>
          </div>

          {activeTpl ? (
            /* Smartphone Mockup Frame */
            <div className="w-72 my-4 bg-[#0F172A] border-4 border-[#334155] rounded-[36px] p-3 shadow-2xl relative overflow-hidden">
              {/* Notch */}
              <div className="w-24 h-4 bg-[#334155] rounded-b-xl mx-auto mb-3"></div>

              {/* Chat Header in Mockup */}
              <div className="p-2 bg-[#1E293B] rounded-xl flex items-center space-x-2 mb-3">
                <div className="w-6 h-6 rounded-full bg-emerald-500 flex items-center justify-center text-white text-[10px] font-bold">
                  WA
                </div>
                <div>
                  <p className="text-[11px] font-bold text-white leading-none">WA Connect Oficial</p>
                  <p className="text-[9px] text-emerald-400 leading-tight">Conta Comercial Verificada</p>
                </div>
              </div>

              {/* Message Bubble Container */}
              <div className="bg-[#1E293B] rounded-2xl p-3 text-xs text-white shadow space-y-2 border border-[#334155]">
                {/* Header */}
                {headerComp && headerComp.text && (
                  <p className="font-bold text-white text-xs border-b border-white/10 pb-1">
                    {headerComp.text}
                  </p>
                )}

                {/* Body */}
                <p className="text-[11px] text-gray-200 leading-relaxed whitespace-pre-wrap">
                  {bodyComp?.text?.replace('{{1}}', 'Juliana').replace('{{2}}', 'Tech Solutions').replace('{{3}}', 'R$ 1.500,00')}
                </p>

                {/* Footer */}
                {footerComp && (
                  <p className="text-[9px] text-gray-400 pt-1">
                    {footerComp.text}
                  </p>
                )}

                {/* Status Time */}
                <div className="text-right text-[9px] text-gray-400">
                  14:32 • <CheckCircle2 className="w-2.5 h-2.5 inline text-blue-400" />
                </div>
              </div>

              {/* Buttons attached below bubble */}
              {buttonsComp && buttonsComp.buttons && (
                <div className="mt-1 space-y-1">
                  {buttonsComp.buttons.map((btn, bIdx) => (
                    <button
                      key={bIdx}
                      className="w-full py-1.5 px-3 rounded-xl bg-[#1E293B] text-indigo-300 font-semibold text-[11px] border border-[#334155] hover:bg-[#283548] transition flex items-center justify-center space-x-1"
                    >
                      <span>{btn.text}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="text-center text-xs text-gray-500 py-12">
              Selecione um template para visualizar a renderização móvel.
            </div>
          )}

          <div className="w-full text-center pt-3 border-t border-[#1E293B]">
            <p className="text-[10px] text-gray-400">
              Templates aprovados pela Meta podem ser disparados para clientes a qualquer momento, mesmo fora da janela de 24 horas.
            </p>
          </div>
        </div>
      </div>

      {/* New Template Modal */}
      {newModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateTemplate} className="bg-[#111827] border border-[#1E293B] rounded-2xl w-full max-w-lg p-6 shadow-2xl space-y-4 text-xs max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-[#1E293B]">
              <div className="flex items-center space-x-2 text-emerald-400">
                <FileCheck2 className="w-5 h-5" />
                <h3 className="text-sm font-bold text-white">Criar Modelo de Mensagem (Meta Template)</h3>
              </div>
              <button type="button" onClick={() => setNewModalOpen(false)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-gray-400 mb-1">Nome Técnico do Template (letras minúsculas e _)*</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder="ex: confirmacao_proposta_vendas"
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-400 mb-1">Categoria Meta *</label>
                  <select
                    value={category}
                    onChange={e => setCategory(e.target.value as any)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  >
                    <option value="MARKETING">Marketing (Ofertas, Campanhas)</option>
                    <option value="UTILITY">Utilidade (Avisos, Faturas, Pedidos)</option>
                    <option value="AUTHENTICATION">Autenticação (Códigos 2FA)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-gray-400 mb-1">Cabeçalho (Header)</label>
                  <select
                    value={headerType}
                    onChange={e => setHeaderType(e.target.value as any)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  >
                    <option value="NONE">Sem cabeçalho</option>
                    <option value="TEXT">Texto</option>
                    <option value="IMAGE">Imagem</option>
                    <option value="DOCUMENT">Documento PDF</option>
                  </select>
                </div>
              </div>

              {headerType === 'TEXT' && (
                <div>
                  <label className="block text-gray-400 mb-1">Texto do Cabeçalho</label>
                  <input
                    type="text"
                    value={headerText}
                    onChange={e => setHeaderText(e.target.value)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  />
                </div>
              )}

              <div>
                <label className="block text-gray-400 mb-1">Corpo da Mensagem (Suporta variáveis: {'{{1}}'}, {'{{2}}'}) *</label>
                <textarea
                  rows={4}
                  required
                  value={bodyText}
                  onChange={e => setBodyText(e.target.value)}
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg p-3 text-white resize-none leading-relaxed"
                />
              </div>

              <div>
                <label className="block text-gray-400 mb-1">Rodapé (Footer opcional)</label>
                <input
                  type="text"
                  value={footerText}
                  onChange={e => setFooterText(e.target.value)}
                  className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-400 mb-1">Botão de Resposta 1</label>
                  <input
                    type="text"
                    value={button1Text}
                    onChange={e => setButton1Text(e.target.value)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-gray-400 mb-1">Botão de Resposta 2</label>
                  <input
                    type="text"
                    value={button2Text}
                    onChange={e => setButton2Text(e.target.value)}
                    className="w-full bg-[#1E293B] border border-[#334155] rounded-lg px-3 py-2 text-white"
                  />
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
                Submeter à Meta
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
