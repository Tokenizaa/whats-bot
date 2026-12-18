import React from 'react';
import { AlertCircle, Check, CheckCheck, Clock, Loader2 } from 'lucide-react';
import type { InstanceStatus, MessageState } from '../../shared/contracts';

const INSTANCE_STATUS_MAP: Record<InstanceStatus, { label: string; dot: string; text: string }> = {
  connected: {
    label: 'Conectada',
    dot: 'bg-emerald-600 dark:bg-emerald-400',
    text: 'text-emerald-700 dark:text-emerald-400',
  },
  qr_ready: {
    label: 'Aguardando QR',
    dot: 'bg-amber-600 dark:bg-amber-400',
    text: 'text-amber-700 dark:text-amber-400',
  },
  connecting: {
    label: 'Conectando',
    dot: 'bg-amber-500 dark:bg-amber-400',
    text: 'text-amber-700 dark:text-amber-400',
  },
  reconnecting: {
    label: 'Reconectando',
    dot: 'bg-amber-600 dark:bg-amber-400',
    text: 'text-amber-700 dark:text-amber-400',
  },
  disconnected: {
    label: 'Desconectada',
    dot: 'bg-zinc-400 dark:bg-zinc-500',
    text: 'text-zinc-600 dark:text-zinc-400',
  },
  logged_out: {
    label: 'Sessão encerrada',
    dot: 'bg-red-600 dark:bg-red-400',
    text: 'text-red-700 dark:text-red-400',
  },
  error: {
    label: 'Erro',
    dot: 'bg-red-600 dark:bg-red-400',
    text: 'text-red-700 dark:text-red-400',
  },
};

export const InstanceStatusText: React.FC<{ status: InstanceStatus }> = ({ status }) => {
  const cfg = INSTANCE_STATUS_MAP[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${cfg.text}`}>
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${cfg.dot}`} />
      {cfg.label}
    </span>
  );
};

export const MESSAGE_STATE_LABELS: Record<MessageState, string> = {
  queued: 'Na fila',
  sending: 'Enviando',
  sent: 'Enviada',
  delivered: 'Entregue',
  read: 'Lida',
  failed: 'Falhou',
};

export const MessageStateIndicator: React.FC<{
  state: MessageState;
  showLabel?: boolean;
}> = ({ state, showLabel = false }) => {
  const label = MESSAGE_STATE_LABELS[state];
  if (state === 'queued') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400" title={label}>
        <Clock className="w-3 h-3" />
        {showLabel && <span>{label}</span>}
      </span>
    );
  }
  if (state === 'sending') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400" title={label}>
        <Loader2 className="w-3 h-3 animate-spin" />
        {showLabel && <span>{label}</span>}
      </span>
    );
  }
  if (state === 'sent') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400" title={label}>
        <Check className="w-3.5 h-3.5" />
        {showLabel && <span>{label}</span>}
      </span>
    );
  }
  if (state === 'delivered') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-zinc-600 dark:text-zinc-300" title={label}>
        <CheckCheck className="w-3.5 h-3.5" />
        {showLabel && <span>{label}</span>}
      </span>
    );
  }
  if (state === 'read') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-medium" title={label}>
        <CheckCheck className="w-3.5 h-3.5" />
        {showLabel && <span>{label}</span>}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-red-600 dark:text-red-400 font-medium" title={label}>
      <AlertCircle className="w-3.5 h-3.5" />
      {showLabel && <span>{label}</span>}
    </span>
  );
};
