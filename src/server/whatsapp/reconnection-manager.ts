import { DisconnectReason } from '@whiskeysockets/baileys';
import type { InstanceStatus } from '../../types';
import type { ReconnectionPolicyConfig } from './types';

export type DisconnectAction =
  | 'reconnect_immediate'
  | 'reconnect_backoff'
  | 'logged_out'
  | 'stop_conflict'
  | 'stop_forbidden'
  | 'stop_multidevice_mismatch';

export interface DisconnectClassification {
  statusCode?: number;
  action: DisconnectAction;
  clearCredentials: boolean;
  shouldReconnect: boolean;
  terminalStatus: InstanceStatus;
  errorCode: string;
  reason: string;
}

export function extractBoomStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  const errObj = error as {
    output?: { statusCode?: unknown };
    statusCode?: unknown;
    status?: unknown;
    data?: { statusCode?: unknown };
  };
  const candidate =
    errObj.output?.statusCode ?? errObj.statusCode ?? errObj.status ?? errObj.data?.statusCode;
  return typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : undefined;
}

export function classifyDisconnectReason(error: unknown): DisconnectClassification {
  const statusCode = extractBoomStatusCode(error);
  const rawMessage = error instanceof Error ? error.message : '';

  if (statusCode === DisconnectReason.loggedOut || statusCode === 516) {
    return {
      statusCode,
      action: 'logged_out',
      clearCredentials: true,
      shouldReconnect: false,
      terminalStatus: 'logged_out',
      errorCode: 'LOGGED_OUT',
      reason: 'Dispositivo desvinculado no WhatsApp (401/516). Gere um novo pareamento.'
    };
  }

  if (statusCode === DisconnectReason.connectionReplaced) {
    return {
      statusCode,
      action: 'stop_conflict',
      clearCredentials: false,
      shouldReconnect: false,
      terminalStatus: 'error',
      errorCode: 'CONNECTION_REPLACED',
      reason: 'Sessão substituída por outra conexão ativa (440).'
    };
  }

  if (statusCode === DisconnectReason.forbidden) {
    return {
      statusCode,
      action: 'stop_forbidden',
      clearCredentials: false,
      shouldReconnect: false,
      terminalStatus: 'error',
      errorCode: 'FORBIDDEN',
      reason: 'Acesso negado pelo servidor WhatsApp (403).'
    };
  }

  if (statusCode === DisconnectReason.multideviceMismatch) {
    return {
      statusCode,
      action: 'stop_multidevice_mismatch',
      clearCredentials: false,
      shouldReconnect: false,
      terminalStatus: 'error',
      errorCode: 'MULTIDEVICE_MISMATCH',
      reason: 'Incompatibilidade multi-dispositivo detectada (411).'
    };
  }

  if (statusCode === DisconnectReason.restartRequired) {
    return {
      statusCode,
      action: 'reconnect_immediate',
      clearCredentials: false,
      shouldReconnect: true,
      terminalStatus: 'reconnecting',
      errorCode: 'RESTART_REQUIRED',
      reason: 'Reinício imediato de socket solicitado pelo WhatsApp (515).'
    };
  }

  if (statusCode === DisconnectReason.badSession) {
    return {
      statusCode,
      action: 'reconnect_backoff',
      clearCredentials: false,
      shouldReconnect: true,
      terminalStatus: 'reconnecting',
      errorCode: 'BAD_SESSION',
      reason: 'Erro interno temporário do servidor WhatsApp (500). Tentando reconexão com backoff.'
    };
  }

  if (statusCode === DisconnectReason.unavailableService) {
    return {
      statusCode,
      action: 'reconnect_backoff',
      clearCredentials: false,
      shouldReconnect: true,
      terminalStatus: 'reconnecting',
      errorCode: 'UNAVAILABLE_SERVICE',
      reason: 'Serviço WhatsApp temporariamente indisponível (503). Tentando reconexão.'
    };
  }

  if (statusCode === DisconnectReason.connectionClosed) {
    return {
      statusCode,
      action: 'reconnect_backoff',
      clearCredentials: false,
      shouldReconnect: true,
      terminalStatus: 'reconnecting',
      errorCode: 'CONNECTION_CLOSED',
      reason: 'Conexão encerrada pelo servidor (428). Tentando reconectar.'
    };
  }

  if (statusCode === DisconnectReason.connectionLost || statusCode === DisconnectReason.timedOut) {
    return {
      statusCode,
      action: 'reconnect_backoff',
      clearCredentials: false,
      shouldReconnect: true,
      terminalStatus: 'reconnecting',
      errorCode: 'CONNECTION_LOST',
      reason: rawMessage || 'Conexão perdida ou expirada (408). Tentando reconectar.'
    };
  }

  return {
    statusCode,
    action: 'reconnect_backoff',
    clearCredentials: false,
    shouldReconnect: true,
    terminalStatus: 'reconnecting',
    errorCode: statusCode ? `DISCONNECT_${statusCode}` : 'TRANSIENT_DISCONNECT',
    reason: rawMessage || 'Conexão interrompida. Agendando reconexão automática.'
  };
}

export class ReconnectionManager {
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly maxAttempts: number;
  private readonly jitterRatio: number;
  private readonly attempts = new Map<string, number>();
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(config: ReconnectionPolicyConfig = {}) {
    this.baseDelayMs = config.baseDelayMs ?? 1500;
    this.maxDelayMs = config.maxDelayMs ?? 30000;
    this.maxAttempts = config.maxAttempts ?? 8;
    this.jitterRatio = config.jitterRatio ?? 0.25;
  }

  getAttempt(instanceId: string): number {
    return this.attempts.get(instanceId) ?? 0;
  }

  reset(instanceId: string): void {
    this.cancelTimer(instanceId);
    this.attempts.delete(instanceId);
  }

  cancelTimer(instanceId: string): void {
    const existing = this.timers.get(instanceId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(instanceId);
    }
  }

  computeDelayMs(attempt: number, randomFn: () => number = Math.random): number {
    const exponent = Math.max(0, attempt - 1);
    const raw = Math.min(this.maxDelayMs, this.baseDelayMs * Math.pow(2, exponent));
    const jitterWindow = raw * this.jitterRatio;
    const offset = (randomFn() * 2 - 1) * jitterWindow;
    return Math.max(50, Math.round(raw + offset));
  }

  evaluateAndSchedule(
    instanceId: string,
    classification: DisconnectClassification,
    onReconnect: () => Promise<void> | void
  ): {
    scheduled: boolean;
    attempt: number;
    delayMs?: number;
    exhausted: boolean;
  } {
    this.cancelTimer(instanceId);

    if (!classification.shouldReconnect) {
      return { scheduled: false, attempt: this.getAttempt(instanceId), exhausted: false };
    }

    if (classification.action === 'reconnect_immediate') {
      const currentAttempt = this.getAttempt(instanceId);
      const timer = setTimeout(() => {
        this.timers.delete(instanceId);
        void onReconnect();
      }, 0);
      timer.unref?.();
      this.timers.set(instanceId, timer);
      return { scheduled: true, attempt: currentAttempt, delayMs: 0, exhausted: false };
    }

    const nextAttempt = this.getAttempt(instanceId) + 1;
    if (nextAttempt > this.maxAttempts) {
      return { scheduled: false, attempt: nextAttempt - 1, exhausted: true };
    }

    this.attempts.set(instanceId, nextAttempt);
    const delayMs = this.computeDelayMs(nextAttempt);
    const timer = setTimeout(() => {
      this.timers.delete(instanceId);
      void onReconnect();
    }, delayMs);
    timer.unref?.();
    this.timers.set(instanceId, timer);

    return { scheduled: true, attempt: nextAttempt, delayMs, exhausted: false };
  }

  clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.attempts.clear();
  }
}
