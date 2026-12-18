import React from 'react';
import { ArrowUpRight } from 'lucide-react';
import type {
  HealthReportDTO,
  InstanceDTO,
  MetricsReportDTO,
} from '../../shared/contracts';
import { InstanceStatusText, MESSAGE_STATE_LABELS } from '../components/StatusText';

interface OverviewViewProps {
  metrics: MetricsReportDTO | null;
  health: HealthReportDTO | null;
  instances: InstanceDTO[];
  onNavigate: (tab: 'conversations' | 'instances' | 'reports' | 'settings') => void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  metrics,
  health,
  instances,
  onNavigate,
}) => {
  const m = metrics;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Instâncias conectadas</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-50">
              {m ? m.instances.connected : '—'}
            </span>
            <span className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
              de {m ? m.instances.total : '—'}
            </span>
          </div>
        </div>

        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Conversas ativas</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-50">
              {m ? m.conversations.total : '—'}
            </span>
            <span className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
              {m ? `${m.conversations.unreadTotal} não lidas` : ''}
            </span>
          </div>
        </div>

        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Mensagens registradas</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-50">
              {m ? m.messages.total : '—'}
            </span>
            <span className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
              {m ? `${m.messages.outbound} env · ${m.messages.inbound} rec` : ''}
            </span>
          </div>
        </div>

        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Falhas de envio</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-50">
              {m ? m.messages.byState.failed : '—'}
            </span>
            <span className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
              {m ? `${m.messages.byState.read} lidas` : ''}
            </span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg">
          <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Estado das instâncias
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('instances')}
              className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 whitespace-nowrap"
            >
              Gerenciar <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {instances.length === 0 ? (
            <div className="p-6 text-center">
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Nenhuma instância cadastrada ainda. Crie sua primeira conexão WhatsApp.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('instances')}
                className="mt-3 px-3 py-1.5 text-xs font-medium rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900"
              >
                Criar instância
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                    <th className="py-2.5 px-4 font-medium">Nome</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium">Número / JID</th>
                    <th className="py-2.5 px-4 font-medium text-right">Reconexões</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {instances.map((inst) => (
                    <tr key={inst.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                      <td className="py-2.5 px-4 font-medium text-zinc-900 dark:text-zinc-100">
                        {inst.name}
                      </td>
                      <td className="py-2.5 px-4">
                        <InstanceStatusText status={inst.status} />
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-600 dark:text-zinc-400 tabular-nums">
                        {inst.phoneNumber ?? inst.jid ?? '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                        {inst.reconnectAttempts}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Saúde do serviço
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              Diagnóstico
            </button>
          </div>
          <dl className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <dt className="text-zinc-500 dark:text-zinc-400">Banco SQLite</dt>
              <dd className="font-mono text-zinc-900 dark:text-zinc-100">
                {health ? (health.database.ok ? 'íntegro' : 'degradado') : '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-zinc-500 dark:text-zinc-400">Armazenamento</dt>
              <dd className="font-mono text-zinc-900 dark:text-zinc-100">
                {health ? (health.storage.ok ? 'gravável' : 'indisponível') : '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-zinc-500 dark:text-zinc-400">Sockets Baileys</dt>
              <dd className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {health ? health.runtime.activeSockets : '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-zinc-500 dark:text-zinc-400">Tempo ativo</dt>
              <dd className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {health ? `${health.uptimeSeconds}s` : '—'}
              </dd>
            </div>
          </dl>

          <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800">
            <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-2">
              Distribuição de estados
            </div>
            <div className="grid grid-cols-2 gap-y-1.5 gap-x-3 text-xs">
              {(['queued', 'sending', 'sent', 'delivered', 'read', 'failed'] as const).map((st) => (
                <div key={st} className="flex items-center justify-between">
                  <span className="text-zinc-500 dark:text-zinc-400">{MESSAGE_STATE_LABELS[st]}</span>
                  <span className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                    {m ? m.messages.byState[st] : 0}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg">
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Últimas transições de entrega registradas
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            Ver relatórios <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
        {!m || m.recentTransitions.length === 0 ? (
          <div className="p-6 text-center text-xs text-zinc-500 dark:text-zinc-400">
            Nenhuma transição de mensagem registrada até o momento.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                  <th className="py-2 px-4 font-medium">Horário</th>
                  <th className="py-2 px-4 font-medium">Destinatário</th>
                  <th className="py-2 px-4 font-medium">Evento</th>
                  <th className="py-2 px-4 font-medium">Transição</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {m.recentTransitions.slice(0, 8).map((tr) => (
                  <tr key={tr.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                    <td className="py-2 px-4 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                      {new Date(tr.timestamp).toLocaleTimeString('pt-BR')}
                    </td>
                    <td className="py-2 px-4 font-mono text-[11px] text-zinc-800 dark:text-zinc-200">
                      {tr.recipient}
                    </td>
                    <td className="py-2 px-4 font-mono text-[11px] text-zinc-600 dark:text-zinc-400">
                      {tr.eventReceived}
                    </td>
                    <td className="py-2 px-4 font-mono text-[11px] text-zinc-900 dark:text-zinc-100 whitespace-nowrap">
                      {(tr.previousState ?? 'init')} → {tr.newState}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
