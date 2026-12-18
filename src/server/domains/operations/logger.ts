import crypto from 'node:crypto';
import type { AppDatabase } from '../../storage/database.ts';
import type { LogLevel, SystemLogDTO } from '../../../shared/contracts.ts';

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'authorization',
  'secret',
  'qrcode',
  'qr',
  'creds',
  'auth',
  'noisekey',
  'signedidentitykey',
  'signedprekey',
  'advsecretkey',
  'pairingephemeralkeypair',
  'mediakey',
]);

export function redactSensitiveValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (/^Bearer\s+/i.test(value)) {
      return 'Bearer [REDACTED]';
    }
    if (value.length > 512) {
      return `${value.slice(0, 128)}...[TRUNCATED:${value.length}]`;
    }
    return value;
  }
  if (typeof value !== 'object') return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `[Binary:${value.byteLength}B]`;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => redactSensitiveValue(item, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (SENSITIVE_KEYS.has(normalizedKey)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactSensitiveValue(val, depth + 1);
    }
  }
  return out;
}

export type LogListener = (log: SystemLogDTO) => void;

export class OperationsLogger {
  private readonly db: AppDatabase;
  private readonly listeners = new Set<LogListener>();

  constructor(db: AppDatabase) {
    this.db = db;
  }

  subscribe(listener: LogListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  log(
    level: LogLevel,
    domain: string,
    message: string,
    options?: {
      instanceId?: string | null;
      context?: Record<string, unknown> | null;
      persist?: boolean;
    }
  ): SystemLogDTO {
    const id = `log_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const safeContext = options?.context
      ? (redactSensitiveValue(options.context) as Record<string, unknown>)
      : null;

    const entry: SystemLogDTO = {
      id,
      level,
      domain,
      instanceId: options?.instanceId ?? null,
      message,
      context: safeContext,
      createdAt: now,
    };

    if (options?.persist !== false && this.db.open) {
      try {
        this.db
          .prepare(
            `INSERT INTO system_logs (id, level, domain, instance_id, message, context_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            entry.id,
            entry.level,
            entry.domain,
            entry.instanceId,
            entry.message,
            safeContext ? JSON.stringify(safeContext) : null,
            entry.createdAt
          );
      } catch {
        // Ignore logging DB failure during shutdown
      }
    }

    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // Never crash caller due to log subscriber error
      }
    }

    return entry;
  }

  info(domain: string, message: string, options?: { instanceId?: string | null; context?: Record<string, unknown> }) {
    return this.log('info', domain, message, options);
  }

  warn(domain: string, message: string, options?: { instanceId?: string | null; context?: Record<string, unknown> }) {
    return this.log('warn', domain, message, options);
  }

  error(domain: string, message: string, options?: { instanceId?: string | null; context?: Record<string, unknown> }) {
    return this.log('error', domain, message, options);
  }

  debug(domain: string, message: string, options?: { instanceId?: string | null; context?: Record<string, unknown> }) {
    return this.log('debug', domain, message, { ...options, persist: false });
  }
}

/**
 * Baileys-compatible ILogger adapter forwarding warn/error logs into OperationsLogger with secret redaction.
 */
export function createBaileysLoggerAdapter(opsLogger: OperationsLogger, instanceId: string) {
  const makeChild = (bindings: Record<string, unknown> = {}) => ({
    level: 'info',
    child(childBindings: Record<string, unknown>) {
      return makeChild({ ...bindings, ...childBindings });
    },
    trace(obj: unknown, msg?: string) {
      void obj;
      void msg;
    },
    debug(obj: unknown, msg?: string) {
      void obj;
      void msg;
    },
    info(obj: unknown, msg?: string) {
      const text = typeof obj === 'string' ? obj : msg ?? 'Baileys event';
      const ctx = typeof obj === 'object' && obj !== null ? (obj as Record<string, unknown>) : {};
      opsLogger.debug('baileys', text, { instanceId, context: { ...bindings, ...ctx } });
    },
    warn(obj: unknown, msg?: string) {
      const text = typeof obj === 'string' ? obj : msg ?? 'Baileys warning';
      const ctx = typeof obj === 'object' && obj !== null ? (obj as Record<string, unknown>) : {};
      opsLogger.warn('baileys', text, { instanceId, context: { ...bindings, ...ctx } });
    },
    error(obj: unknown, msg?: string) {
      const text = typeof obj === 'string' ? obj : msg ?? 'Baileys error';
      const ctx = typeof obj === 'object' && obj !== null ? (obj as Record<string, unknown>) : {};
      opsLogger.error('baileys', text, { instanceId, context: { ...bindings, ...ctx } });
    },
  });

  return makeChild({ instanceId });
}
