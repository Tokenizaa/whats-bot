import React, { useEffect, useState } from 'react';
import { CheckCircle2, Database, Download, Moon, Plus, Shield, Sun } from 'lucide-react';
import type {
  AuditLogDTO,
  BackupRecordDTO,
  HealthReportDTO,
  InstanceDTO,
  LogLevel,
  SystemLogDTO,
  UserDTO,
  UserRole,
} from '../../shared/contracts';
import { api } from '../services/api';

interface SettingsViewProps {
  currentUser: UserDTO;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  health: HealthReportDTO | null;
  instances: InstanceDTO[];
  onRefreshHealth: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  currentUser,
  theme,
  onToggleTheme,
  health,
  instances,
  onRefreshHealth,
}) => {
  const isAdmin = currentUser.role === 'admin';
  const [subTab, setSubTab] = useState<'general' | 'users' | 'logs' | 'backups'>('general');

  // Users state
  const [users, setUsers] = useState<UserDTO[]>([]);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('operator');
  const [grantInstanceId, setGrantInstanceId] = useState(instances[0]?.id ?? '');
  const [grantUserId, setGrantUserId] = useState('');
  const [grantPerm, setGrantPerm] = useState<'manage' | 'send' | 'read'>('send');

  // Logs & Audit state
  const [logs, setLogs] = useState<SystemLogDTO[]>([]);
  const [logLevel, setLogLevel] = useState<'' | LogLevel>('');
  const [auditLogs, setAuditLogs] = useState<AuditLogDTO[]>([]);

  // Backups state
  const [backups, setBackups] = useState<BackupRecordDTO[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAdminData = async () => {
    try {
      const logRes = await api.listSystemLogs({
        level: logLevel || undefined,
        limit: 120,
      });
      setLogs(logRes.logs);

      if (isAdmin) {
        const [uRes, aRes, bRes] = await Promise.all([
          api.listUsers(),
          api.listAuditLogs(80),
          api.listBackups(),
        ]);
        setUsers(uRes.users);
        setAuditLogs(aRes.audit);
        setBackups(bRes.backups);
        if (!grantUserId && uRes.users.length > 0) {
          setGrantUserId(uRes.users[0].id);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar configurações.');
    }
  };

  useEffect(() => {
    void loadAdminData();
  }, [subTab, logLevel]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await api.createUser({
        name: newName,
        email: newEmail,
        password: newPassword,
        role: newRole,
      });
      setNewName('');
      setNewEmail('');
      setNewPassword('');
      setFeedback('Usuário criado com sucesso.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar usuário.');
    }
  };

  const handleToggleActive = async (user: UserDTO) => {
    setError(null);
    try {
      await api.updateUser(user.id, { isActive: !user.isActive });
      await loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar usuário.');
    }
  };

  const handleGrantAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetInst = grantInstanceId || instances[0]?.id;
    if (!targetInst || !grantUserId) return;
    setError(null);
    setFeedback(null);
    try {
      await api.grantInstanceAccess(targetInst, grantUserId, grantPerm);
      setFeedback('Permissão de instância atualizada.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao conceder acesso.');
    }
  };

  const handleCreateBackup = async () => {
    setError(null);
    setFeedback(null);
    try {
      await api.createBackup();
      setFeedback('Backup SQLite gerado e verificado.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar backup.');
    }
  };

  const handleVerifyBackup = async (id: string) => {
    setError(null);
    setFeedback(null);
    try {
      const res = await api.verifyBackup(id);
      setFeedback(res.message);
      await loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na verificação do backup.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 dark:border-zinc-800 pb-3">
        {[
          { id: 'general', label: 'Geral e Diagnóstico' },
          ...(isAdmin ? [{ id: 'users', label: 'Usuários e Acesso' }] : []),
          { id: 'logs', label: 'Logs e Auditoria' },
          ...(isAdmin ? [{ id: 'backups', label: 'Backups' }] : []),
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setSubTab(item.id as typeof subTab)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === item.id
                ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900'
                : 'border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {feedback && (
        <div className="text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 rounded-md px-3 py-2">
          {feedback}
        </div>
      )}
      {error && (
        <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-md px-3 py-2">
          {error}
        </div>
      )}

      {subTab === 'general' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-5 space-y-4">
            <h2 className="text-sm font-semibold">Aparência e Preferências</h2>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs font-medium">Tema da interface</div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400">
                  Alternar entre modo claro e modo escuro
                </div>
              </div>
              <button
                type="button"
                onClick={onToggleTheme}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                {theme === 'dark' ? 'Modo claro' : 'Modo escuro'}
              </button>
            </div>
            <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 text-xs space-y-1">
              <div>
                <span className="text-zinc-500">Operador autenticado:</span>{' '}
                <span className="font-medium">{currentUser.name}</span>
              </div>
              <div>
                <span className="text-zinc-500">E-mail:</span>{' '}
                <span className="font-mono">{currentUser.email}</span>
              </div>
              <div>
                <span className="text-zinc-500">Perfil RBAC:</span>{' '}
                <span className="font-mono">{currentUser.role}</span>
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Diagnóstico do servidor</h2>
              <button
                type="button"
                onClick={() => void onRefreshHealth()}
                className="text-xs px-2.5 py-1 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                Atualizar
              </button>
            </div>
            {health && (
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Status geral</dt>
                  <dd className="font-mono">{health.status}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Integridade SQLite</dt>
                  <dd className="font-mono">{health.database.integrity}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Node.js</dt>
                  <dd className="font-mono">{health.runtime.nodeVersion}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Memória RSS</dt>
                  <dd className="font-mono tabular-nums">
                    {(health.runtime.memoryRssBytes / (1024 * 1024)).toFixed(1)} MB
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Clientes WebSocket ativos</dt>
                  <dd className="font-mono tabular-nums">{health.runtime.activeWsClients}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-zinc-500">Sockets Baileys ativos</dt>
                  <dd className="font-mono tabular-nums">{health.runtime.activeSockets}</dd>
                </div>
              </dl>
            )}
          </div>
        </div>
      )}

      {subTab === 'users' && isAdmin && (
        <div className="space-y-4">
          <form
            onSubmit={handleCreateUser}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 grid grid-cols-1 md:grid-cols-5 gap-3"
          >
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Nome"
              className="px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
            />
            <input
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="E-mail"
              className="px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
            />
            <input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Senha (mín. 8)"
              className="px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
            />
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as UserRole)}
              className="px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
            >
              <option value="operator">operator</option>
              <option value="viewer">viewer</option>
              <option value="admin">admin</option>
            </select>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Criar usuário
            </button>
          </form>

          {instances.length > 0 && users.length > 0 && (
            <form
              onSubmit={handleGrantAccess}
              className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 grid grid-cols-1 md:grid-cols-4 gap-3 items-center"
            >
              <select
                value={grantInstanceId || instances[0]?.id || ''}
                onChange={(e) => setGrantInstanceId(e.target.value)}
                className="px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
              >
                {instances.map((i) => (
                  <option key={i.id} value={i.id}>
                    Instância: {i.name}
                  </option>
                ))}
              </select>
              <select
                value={grantUserId}
                onChange={(e) => setGrantUserId(e.target.value)}
                className="px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
              >
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.role})
                  </option>
                ))}
              </select>
              <select
                value={grantPerm}
                onChange={(e) => setGrantPerm(e.target.value as 'manage' | 'send' | 'read')}
                className="px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
              >
                <option value="read">Leitura</option>
                <option value="send">Envio e leitura</option>
                <option value="manage">Gerenciamento</option>
              </select>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium rounded-md border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
              >
                <Shield className="w-4 h-4" />
                Atribuir acesso
              </button>
            </form>
          )}

          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                  <th className="py-2.5 px-4 font-medium">Nome</th>
                  <th className="py-2.5 px-4 font-medium">E-mail</th>
                  <th className="py-2.5 px-4 font-medium">Perfil</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="py-2.5 px-4 font-medium">{u.name}</td>
                    <td className="py-2.5 px-4 font-mono text-[11px]">{u.email}</td>
                    <td className="py-2.5 px-4 font-mono text-[11px]">{u.role}</td>
                    <td className="py-2.5 px-4">{u.isActive ? 'Ativo' : 'Desativado'}</td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleToggleActive(u)}
                        className="px-2.5 py-1 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        {u.isActive ? 'Desativar' : 'Reativar'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'logs' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
              <h3 className="text-xs font-semibold">Logs operacionais (segredos omitidos)</h3>
              <select
                value={logLevel}
                onChange={(e) => setLogLevel(e.target.value as '' | LogLevel)}
                className="px-2.5 py-1 text-xs rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
              >
                <option value="">Todos os níveis</option>
                <option value="info">info</option>
                <option value="warn">warn</option>
                <option value="error">error</option>
              </select>
            </div>
            <div className="max-h-96 overflow-y-auto divide-y divide-zinc-200 dark:divide-zinc-800 text-xs">
              {logs.length === 0 ? (
                <div className="p-6 text-center text-zinc-500">Nenhum log registrado.</div>
              ) : (
                logs.map((l) => (
                  <div key={l.id} className="px-4 py-2.5 space-y-0.5">
                    <div className="flex items-center justify-between font-mono text-[11px] text-zinc-500">
                      <span>
                        [{l.level.toUpperCase()}] {l.domain}
                        {l.instanceId ? ` · ${l.instanceId}` : ''}
                      </span>
                      <span className="tabular-nums">
                        {new Date(l.createdAt).toLocaleString('pt-BR')}
                      </span>
                    </div>
                    <div className="text-zinc-900 dark:text-zinc-100">{l.message}</div>
                  </div>
                ))
              )}
            </div>
          </div>

          {isAdmin && (
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
                <h3 className="text-xs font-semibold">Trilha de auditoria administrativa</h3>
              </div>
              <div className="max-h-80 overflow-y-auto divide-y divide-zinc-200 dark:divide-zinc-800 text-xs">
                {auditLogs.map((a) => (
                  <div key={a.id} className="px-4 py-2.5 flex items-center justify-between gap-4">
                    <div>
                      <span className="font-mono font-medium">{a.action}</span>{' '}
                      <span className="text-zinc-500">
                        por {a.actorEmail ?? 'sistema'} · {a.targetType}
                        {a.targetId ? `:${a.targetId}` : ''}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-zinc-500 whitespace-nowrap">
                      {new Date(a.createdAt).toLocaleString('pt-BR')}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === 'backups' && isAdmin && (
        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <div>
              <h3 className="text-xs font-semibold">Backups online do SQLite</h3>
              <p className="text-[11px] text-zinc-500">
                Snapshots consistentes via SQLite Online Backup API com verificação SHA-256.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCreateBackup}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 whitespace-nowrap"
            >
              <Database className="w-3.5 h-3.5" />
              Gerar backup agora
            </button>
          </div>
          {backups.length === 0 ? (
            <div className="p-6 text-center text-xs text-zinc-500">
              Nenhum backup gerado ainda.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                    <th className="py-2.5 px-4 font-medium">Arquivo</th>
                    <th className="py-2.5 px-4 font-medium">Tamanho</th>
                    <th className="py-2.5 px-4 font-medium">SHA-256</th>
                    <th className="py-2.5 px-4 font-medium text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {backups.map((b) => (
                    <tr key={b.id}>
                      <td className="py-2.5 px-4 font-mono text-[11px]">{b.filename}</td>
                      <td className="py-2.5 px-4 font-mono text-[11px] tabular-nums">
                        {(b.sizeBytes / 1024).toFixed(1)} KB
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-zinc-500">
                        {b.sha256.slice(0, 16)}…
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleVerifyBackup(b.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Verificar
                          </button>
                          <button
                            type="button"
                            onClick={() => void api.downloadBackup(b.id, b.filename)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Baixar
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
