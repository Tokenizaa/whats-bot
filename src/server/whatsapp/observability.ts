import { EventEmitter } from 'events';
import type { BaileysLogger, ProviderLogEvent } from './types';

const SENSITIVE_KEY_PATTERN =
  /^(qr|qrcode|pairingcode|creds|noisekey|signedidentitykey|signedprekey|advsecretkey|authtoken|refreshtoken|password|secret|token|apikey|private|public|mediaKey|encKey)$/i;

const MAX_STRING_PREVIEW = 180;
const MAX_BUFFER_LOG_LIMIT = 240;

export class EventBus extends EventEmitter {
  broadcast(event: string, data: unknown): void {
    this.emit('event', {
      event,
      data,
      timestamp: new Date().toISOString()
    });
  }
}

export function redactSensitiveValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    if (value.startsWith('data:image/')) {
      return '[REDACTED_DATA_URI]';
    }
    if (/^[A-Za-z0-9+/=]{80,}$/.test(value)) {
      return '[REDACTED_BASE64]';
    }
    if (value.length > MAX_STRING_PREVIEW) {
      return `${value.slice(0, MAX_STRING_PREVIEW)}...[truncated]`;
    }
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `[Binary:${value.byteLength}B]`;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveValue(value.message, depth + 1, seen)
    };
  }

  if (depth >= 4) {
    return '[MaxDepth]';
  }

  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);

    if (Array.isArray(value)) {
      return value.slice(0, 12).map((item) => redactSensitiveValue(item, depth + 1, seen));
    }

    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitiveValue(entry, depth + 1, seen);
      }
    }
    return out;
  }

  return String(value);
}

export class WhatsAppObservability {
  private readonly recentLogs: ProviderLogEvent[] = [];
  private readonly maxBuffer = MAX_BUFFER_LOG_LIMIT;

  constructor(private readonly listener?: (entry: ProviderLogEvent) => void) {}

  log(
    level: 'info' | 'warn' | 'error',
    message: string,
    instanceId?: string,
    details?: Record<string, unknown>
  ): ProviderLogEvent {
    const safeDetails = details
      ? (redactSensitiveValue(details) as Record<string, unknown>)
      : undefined;

    const entry: ProviderLogEvent = {
      level,
      instanceId,
      message: String(redactSensitiveValue(message)),
      details: safeDetails,
      timestamp: new Date().toISOString()
    };

    this.recentLogs.unshift(entry);
    if (this.recentLogs.length > this.maxBuffer) {
      this.recentLogs.length = this.maxBuffer;
    }

    this.listener?.(entry);
    return entry;
  }

  info(message: string, instanceId?: string, details?: Record<string, unknown>): ProviderLogEvent {
    return this.log('info', message, instanceId, details);
  }

  warn(message: string, instanceId?: string, details?: Record<string, unknown>): ProviderLogEvent {
    return this.log('warn', message, instanceId, details);
  }

  error(message: string, instanceId?: string, details?: Record<string, unknown>): ProviderLogEvent {
    return this.log('error', message, instanceId, details);
  }

  getRecentLogs(limit = 50): ProviderLogEvent[] {
    return this.recentLogs.slice(0, Math.max(0, limit));
  }
}

export function createBaileysLogger(
  observability: WhatsAppObservability,
  instanceId: string,
  baseContext: Record<string, unknown> = {}
): BaileysLogger {
  const forward = (
    level: 'info' | 'warn' | 'error',
    objOrMsg: unknown,
    msg?: string
  ) => {
    const text =
      typeof msg === 'string'
        ? msg
        : typeof objOrMsg === 'string'
          ? objOrMsg
          : 'baileys.event';
    const meta =
      typeof objOrMsg === 'object' && objOrMsg !== null
        ? { ...baseContext, ...(objOrMsg as Record<string, unknown>) }
        : Object.keys(baseContext).length > 0
          ? baseContext
          : undefined;
    observability.log(level, text, instanceId, meta);
  };

  return {
    level: 'warn',
    child(obj: Record<string, unknown>): BaileysLogger {
      return createBaileysLogger(observability, instanceId, { ...baseContext, ...obj });
    },
    trace(_obj: unknown, _msg?: string): void {
      // Intentionally suppressed to prevent high-volume Signal noise and key material logs.
    },
    debug(_obj: unknown, _msg?: string): void {
      // Intentionally suppressed at runtime; use info/warn/error for lifecycle events.
    },
    info(obj: unknown, msg?: string): void {
      forward('info', obj, msg);
    },
    warn(obj: unknown, msg?: string): void {
      forward('warn', obj, msg);
    },
    error(obj: unknown, msg?: string): void {
      forward('error', obj, msg);
    }
  };
}
