import React, { useEffect, useState } from 'react';
import { LogOut, Plus, Power, QrCode, RefreshCw, Trash2, X } from 'lucide-react';
import type { InstanceDTO, SystemLogDTO, UserDTO } from '../../shared/contracts';
import { api } from '../services/api';
import { InstanceStatusText } from '../components/StatusText';

interface InstancesViewProps {
  instances: InstanceDTO[];
  currentUser: UserDTO;
  onRefresh: () => Promise<void>;
}

export const InstancesView: React.FC<InstancesViewProps> = ({
  instances,
  currentUser,
  onRefresh,
}) => {
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [qrModalInstanceId, setQrModalInstanceId] = useState<string | null>(null);
  const [logsModalInstanceId, setLogsModalInstanceId] = useState<string | null>(null);
  const [instanceLogs, setInstanceLogs] = useState<SystemLogDTO[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const canManage = currentUser.role !== 'viewer';
  const qrInstance = instances.find((i) => i.id === qrModalInstanceId) ?? null;

  // WebSocket events update instantly; polling is a fallback so the QR modal
  // still progresses if a browser proxy drops the realtime connection.
  useEffect(() => {
    if (
      !qrModalInstanceId ||
      !qrInstance ||
      !['connecting', 'qr_ready', 'reconnecting'].includes(qrInstance.status)
    ) {
      return;
    }

    let inFlight = false;
    const timer = window.setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void onRefresh()
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    }, 1500);

    return () => window.clearInterval(timer);
  }, [qrModalInstanceId, qrInstance?.status, onRefresh]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setError(null);
    setCreating(true);
    try {
      await api.createInstance(newName.trim());
      setNewName('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar instância.');
    } finally {
      setCreating(false);
    }
  };

  const handleConnect = async (id: string) => {
    setError(null);
    setBusyId(id);
    try {
      await api.connectInstance(id);
      setQrModalInstanceId(id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao conectar.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnect = async (id: string, logout: boolean) => {
    setError(null);
    setBusyId(id);
    try {
      await api.disconnectInstance(id, logout);
      if (qrModalInstanceId === id) setQrModalInstanceId(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao desconectar.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    setBusyId(id);
    try {
      await api.deleteInstance(id);
      if (qrModalInstanceId === id) setQrModalInstanceId(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir instância.');
    } finally {
      setBusyId(null);
    }
  };

  const openLogs = async (id: string) => {
    setLogsModalInstanceId(id);
    setLoadingLogs(true);
    try {
      const res = await api.listSystemLogs({ instanceId: id, limit: 80 });
      setInstanceLogs(res.logs);
    } catch {
      setInstanceLogs([]);
    } finally {
      setLoadingLogs(false);
    }
  };

  return (
    <div className="space-y-4">
      {canManage && (
        <form
          onSubmit={handleCreate}
          className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center"
        >
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Nome da nova instância (ex: Comercial Principal)"
            className="flex-1 px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-emerald-600"
          />
          <button
            type="submit"
            disabled={creating || newName.trim().length < 2}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            {creating ? 'Criando...' : 'Nova instância'}
          </button>
        </form>
      )}

      {error && (
        <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-md px-3 py-2">
          {error}
        </div>
      )}

      {instances.length === 0 ? (
        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-8 text-center">
          <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
            Nenhuma instância WhatsApp configurada
          </p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
            Crie uma instância acima para iniciar o pareamento via QR Code com o Baileys.
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                  <th className="py-3 px-4 font-medium">Instância</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Identidade WhatsApp</th>
                  <th className="py-3 px-4 font-medium">Credenciais</th>
                  <th className="py-3 px-4 font-medium text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {instances.map((inst) => (
                  <tr key={inst.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                    <td className="py-3 px-4">
                      <div className="font-medium text-zinc-900 dark:text-zinc-100">{inst.name}</div>
                      <div className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        {inst.id}
                      </div>
                      {inst.lastError && (
                        <div className="text-[11px] text-red-600 dark:text-red-400 mt-0.5 max-w-xs truncate" title={inst.lastError}>
                          {inst.lastError}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <InstanceStatusText status={inst.status} />
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
                      <div>{inst.phoneNumber ? `+${inst.phoneNumber}` : 'Não pareada'}</div>
                      {inst.pushName && (
                        <div className="text-zinc-500 dark:text-zinc-400 font-sans">{inst.pushName}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-zinc-600 dark:text-zinc-400">
                      {inst.hasStoredCreds ? 'Persistidas em disco' : 'Sem credenciais'}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center justify-end gap-1.5">
                        {inst.status === 'qr_ready' && (
                          <button
                            type="button"
                            onClick={() => setQrModalInstanceId(inst.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 whitespace-nowrap"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                            Ver QR
                          </button>
                        )}
                        {canManage && inst.status !== 'connected' && (
                          <button
                            type="button"
                            disabled={busyId === inst.id}
                            onClick={() => handleConnect(inst.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-900 dark:text-zinc-100 whitespace-nowrap"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            Conectar
                          </button>
                        )}
                        {canManage && (inst.status === 'connected' || inst.status === 'connecting' || inst.status === 'reconnecting' || inst.status === 'qr_ready') && (
                          <button
                            type="button"
                            disabled={busyId === inst.id}
                            onClick={() => handleDisconnect(inst.id, false)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
                            title="Desconectar mantendo credenciais"
                          >
                            <Power className="w-3.5 h-3.5" />
                            Desconectar
                          </button>
                        )}
                        {canManage && inst.hasStoredCreds && (
                          <button
                            type="button"
                            disabled={busyId === inst.id}
                            onClick={() => handleDisconnect(inst.id, true)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-200 dark:border-zinc-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap"
                            title="Encerrar sessão e limpar credenciais"
                          >
                            <LogOut className="w-3.5 h-3.5" />
                            Logout
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openLogs(inst.id)}
                          className="px-2.5 py-1.5 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
                        >
                          Logs
                        </button>
                        {canManage && (
                          <button
                            type="button"
                            disabled={busyId === inst.id}
                            onClick={() => handleDelete(inst.id)}
                            className="p-1.5 rounded border border-zinc-200 dark:border-zinc-700 text-zinc-500 hover:text-red-600 dark:hover:text-red-400"
                            title="Excluir instância"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {qrInstance && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-5">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Pareamento · {qrInstance.name}
                </h3>
                <div className="mt-0.5">
                  <InstanceStatusText status={qrInstance.status} />
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQrModalInstanceId(null)}
                className="p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {qrInstance.status === 'connected' ? (
              <div className="py-6 text-center space-y-2">
                <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
                  Dispositivo conectado com sucesso
                </p>
                <p className="text-xs font-mono text-zinc-500 dark:text-zinc-400">
                  {qrInstance.phoneNumber ? `+${qrInstance.phoneNumber}` : qrInstance.jid}
                </p>
              </div>
            ) : qrInstance.status === 'qr_ready' && qrInstance.qrCode ? (
              <div className="flex flex-col items-center space-y-3 py-2">
                <div className="bg-white p-3 rounded border border-zinc-200">
                  <img
                    src={qrInstance.qrCode}
                    alt="QR Code WhatsApp"
                    className="w-56 h-56 object-contain"
                  />
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 text-center">
                  Abra o WhatsApp no celular em Aparelhos conectados e escaneie este código.
                </p>
              </div>
            ) : (
              <div className="py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                Aguardando geração do QR Code pelo motor Baileys...
              </div>
            )}
          </div>
        </div>
      )}

      {logsModalInstanceId && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
              <h3 className="text-sm font-semibold">Logs da instância · {logsModalInstanceId}</h3>
              <button
                type="button"
                onClick={() => setLogsModalInstanceId(null)}
                className="p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-96 overflow-y-auto divide-y divide-zinc-200 dark:divide-zinc-800 text-xs">
              {loadingLogs ? (
                <div className="p-6 text-center text-zinc-500">Carregando logs...</div>
              ) : instanceLogs.length === 0 ? (
                <div className="p-6 text-center text-zinc-500">Nenhum evento registrado.</div>
              ) : (
                instanceLogs.map((log) => (
                  <div key={log.id} className="px-4 py-2.5 space-y-1">
                    <div className="flex items-center justify-between font-mono text-[11px] text-zinc-500">
                      <span>
                        [{log.level.toUpperCase()}] {log.domain}
                      </span>
                      <span className="tabular-nums">
                        {new Date(log.createdAt).toLocaleString('pt-BR')}
                      </span>
                    </div>
                    <div className="text-zinc-900 dark:text-zinc-100">{log.message}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
