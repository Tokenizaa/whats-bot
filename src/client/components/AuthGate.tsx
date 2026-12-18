import React, { useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import type { AuthSessionDTO } from '../../shared/contracts';
import { api } from '../services/api';

interface AuthGateProps {
  needsInitialAdmin: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onAuthenticated: (session: AuthSessionDTO) => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  needsInitialAdmin,
  theme,
  onToggleTheme,
  onAuthenticated,
}) => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const session = needsInitialAdmin
        ? await api.setupAdmin({ name, email, password })
        : await api.login({ email, password });
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao autenticar.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 flex flex-col justify-between px-4 py-8">
      <div className="w-full max-w-sm mx-auto flex items-center justify-between">
        <span className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          WA Connect
        </span>
        <button
          type="button"
          onClick={onToggleTheme}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          aria-label="Alternar tema"
        >
          {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          <span>{theme === 'dark' ? 'Claro' : 'Escuro'}</span>
        </button>
      </div>

      <main className="w-full max-w-sm mx-auto my-auto">
        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-6">
          <div className="mb-5">
            <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
              {needsInitialAdmin ? 'Configuração inicial do administrador' : 'Entrar no WA Connect'}
            </h1>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
              {needsInitialAdmin
                ? 'Crie a primeira conta administrativa para iniciar a operação da plataforma.'
                : 'Acesse o painel operacional com suas credenciais corporativas.'}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {needsInitialAdmin && (
              <div>
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                  Nome completo
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Administrador"
                  className="w-full px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-emerald-600"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                E-mail
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operacao@empresa.com"
                className="w-full px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-emerald-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                Senha
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Mínimo 8 caracteres"
                className="w-full px-3 py-2 text-sm rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-emerald-600"
              />
            </div>

            {error && (
              <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-md px-3 py-2">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2 px-4 text-sm font-medium rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-50 transition-colors"
            >
              {submitting
                ? 'Processando...'
                : needsInitialAdmin
                  ? 'Criar administrador e entrar'
                  : 'Entrar'}
            </button>
          </form>
        </div>
      </main>

      <footer className="w-full max-w-sm mx-auto text-[11px] text-zinc-500 dark:text-zinc-500 text-center">
        Operação multi-instância WhatsApp via Baileys
      </footer>
    </div>
  );
};
