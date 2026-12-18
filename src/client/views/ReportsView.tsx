import React from 'react';
import { Download } from 'lucide-react';
import type { MetricsReportDTO } from '../../shared/contracts';
import { api } from '../services/api';
import { MESSAGE_STATE_LABELS } from '../components/StatusText';

interface ReportsViewProps {
  metrics: MetricsReportDTO | null;
}

export const ReportsView: React.FC<ReportsViewProps> = ({ metrics }) => {
  const m = metrics;

  return (
    <div className="space-y-4">
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Auditoria de entrega e transições de estado
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            Todos os números e eventos abaixo são derivados diretamente da trilha persistida no SQLite.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void api.downloadTransitionsCsv()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          Exportar CSV
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {(['queued', 'sending', 'sent', 'delivered', 'read', 'failed'] as const).map((state) => (
          <div
            key={state}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3.5"
          >
            <div className="text-xs text-zinc-500 dark:text-zinc-400">
              {MESSAGE_STATE_LABELS[state]}
            </div>
            <div className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-50">
              {m ? m.messages.byState[state] : 0}
            </div>
          </div>
        ))}
      </div>

      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between text-xs">
          <span className="font-semibold text-zinc-900 dark:text-zinc-100">
            Histórico de transições ({m ? m.transitions.total : 0} total · {m ? m.transitions.last24h : 0} nas últimas 24h)
          </span>
        </div>

        {!m || m.recentTransitions.length === 0 ? (
          <div className="p-8 text-center text-xs text-zinc-500">
            Nenhuma transição registrada.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                  <th className="py-2.5 px-4 font-medium">Data / Hora</th>
                  <th className="py-2.5 px-4 font-medium">ID Provedor</th>
                  <th className="py-2.5 px-4 font-medium">Instância</th>
                  <th className="py-2.5 px-4 font-medium">Destinatário</th>
                  <th className="py-2.5 px-4 font-medium">Evento</th>
                  <th className="py-2.5 px-4 font-medium">Transição</th>
                  <th className="py-2.5 px-4 font-medium">Motivo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {m.recentTransitions.map((t) => (
                  <tr key={t.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                    <td className="py-2.5 px-4 font-mono text-[11px] tabular-nums whitespace-nowrap text-zinc-500">
                      {new Date(t.timestamp).toLocaleString('pt-BR')}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-600 dark:text-zinc-400">
                      {t.providerMessageId ?? '—'}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-600 dark:text-zinc-400">
                      {t.instanceId}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-800 dark:text-zinc-200">
                      {t.recipient}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-600 dark:text-zinc-400">
                      {t.eventReceived}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] whitespace-nowrap font-medium">
                      {t.previousState ?? 'init'} → {t.newState}
                    </td>
                    <td className="py-2.5 px-4 text-[11px] text-red-600 dark:text-red-400 max-w-xs truncate">
                      {t.failureReason ?? '—'}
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
