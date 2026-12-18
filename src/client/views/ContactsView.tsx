import React, { useState } from 'react';
import { MessageSquare, Plus, Search } from 'lucide-react';
import type { ContactDTO, InstanceDTO, UserDTO } from '../../shared/contracts';
import { api } from '../services/api';

interface ContactsViewProps {
  contacts: ContactDTO[];
  instances: InstanceDTO[];
  currentUser: UserDTO;
  onRefresh: () => Promise<void>;
  onOpenChat: (instanceId: string, targetJid: string, displayName: string) => Promise<void>;
}

export const ContactsView: React.FC<ContactsViewProps> = ({
  contacts,
  instances,
  currentUser,
  onRefresh,
  onOpenChat,
}) => {
  const [search, setSearch] = useState('');
  const [instanceId, setInstanceId] = useState(instances[0]?.id ?? '');
  const [target, setTarget] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canWrite = currentUser.role !== 'viewer';

  const filtered = contacts.filter((c) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      c.displayName.toLowerCase().includes(q) ||
      (c.phoneNumber ?? '').toLowerCase().includes(q) ||
      c.canonicalJid.toLowerCase().includes(q) ||
      (c.lidJid ?? '').toLowerCase().includes(q)
    );
  });

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosenInstance = instanceId || instances[0]?.id;
    if (!chosenInstance || !target.trim()) return;
    setError(null);
    setSaving(true);
    try {
      await api.createContact({
        instanceId: chosenInstance,
        target: target.trim(),
        displayName: displayName.trim() || undefined,
      });
      setTarget('');
      setDisplayName('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar contato.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {canWrite && instances.length > 0 && (
        <form
          onSubmit={handleCreate}
          className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 grid grid-cols-1 md:grid-cols-4 gap-3"
        >
          <select
            value={instanceId || instances[0]?.id || ''}
            onChange={(e) => setInstanceId(e.target.value)}
            className="px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
          >
            {instances.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder="Telefone ou JID (ex: 5511999999999)"
            className="px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
          />
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Nome do contato"
            className="px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
          />
          <button
            type="submit"
            disabled={saving || !target.trim()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 disabled:opacity-50 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Adicionar contato
          </button>
        </form>
      )}

      {error && (
        <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-md px-3 py-2">
          {error}
        </div>
      )}

      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden">
        <div className="p-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center gap-2">
          <Search className="w-4 h-4 text-zinc-400 shrink-0" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por nome, número, PN ou LID..."
            className="w-full text-sm bg-transparent focus:outline-none"
          />
        </div>

        {filtered.length === 0 ? (
          <div className="p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
            Nenhum contato encontrado.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                  <th className="py-2.5 px-4 font-medium">Nome</th>
                  <th className="py-2.5 px-4 font-medium">Telefone</th>
                  <th className="py-2.5 px-4 font-medium">PN / JID</th>
                  <th className="py-2.5 px-4 font-medium">LID</th>
                  <th className="py-2.5 px-4 font-medium text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {filtered.map((c) => (
                  <tr key={c.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                    <td className="py-2.5 px-4 font-medium text-zinc-900 dark:text-zinc-100">
                      {c.displayName}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] tabular-nums text-zinc-700 dark:text-zinc-300">
                      {c.phoneNumber ?? '—'}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                      {c.pnJid ?? c.canonicalJid}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                      {c.lidJid ?? '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onOpenChat(c.instanceId, c.canonicalJid, c.displayName)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        Conversar
                      </button>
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
