import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AppDatabase } from '../../storage/database.ts';
import { resolveConfinedPath, type StorageLayout } from '../../storage/paths.ts';
import type {
  AuditLogDTO,
  BackupRecordDTO,
  HealthReportDTO,
  LogLevel,
  MessageState,
  MetricsReportDTO,
  SystemLogDTO,
  UserDTO,
} from '../../../shared/contracts.ts';
import { MessageStateMachine } from '../messages/state-machine.ts';

interface SystemLogRow {
  id: string;
  level: LogLevel;
  domain: string;
  instance_id: string | null;
  message: string;
  context_json: string | null;
  created_at: string;
}

interface AuditLogRow {
  id: string;
  actor_user_id: string | null;
  actor_email: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  details_json: string | null;
  created_at: string;
}

interface BackupRow {
  id: string;
  filename: string;
  size_bytes: number;
  sha256: string;
  created_by_user_id: string | null;
  created_at: string;
  verified_at: string | null;
}

function mapSystemLog(row: SystemLogRow): SystemLogDTO {
  return {
    id: row.id,
    level: row.level,
    domain: row.domain,
    instanceId: row.instance_id,
    message: row.message,
    context: row.context_json ? (JSON.parse(row.context_json) as Record<string, unknown>) : null,
    createdAt: row.created_at,
  };
}

function mapAuditLog(row: AuditLogRow): AuditLogDTO {
  return {
    id: row.id,
    actorUserId: row.actor_user_id,
    actorEmail: row.actor_email,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    details: row.details_json ? (JSON.parse(row.details_json) as Record<string, unknown>) : null,
    createdAt: row.created_at,
  };
}

function mapBackup(row: BackupRow): BackupRecordDTO {
  return {
    id: row.id,
    filename: row.filename,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    createdByUserId: row.created_by_user_id,
    createdAt: row.created_at,
    verifiedAt: row.verified_at,
  };
}

export class OperationsService {
  private readonly db: AppDatabase;
  private readonly layout: StorageLayout;
  private readonly stateMachine: MessageStateMachine;
  private readonly startedAtMs = Date.now();

  constructor(db: AppDatabase, layout: StorageLayout, stateMachine: MessageStateMachine) {
    this.db = db;
    this.layout = layout;
    this.stateMachine = stateMachine;
  }

  getHealthReport(runtimeStats: { activeWsClients: number; activeSockets: number }): HealthReportDTO {
    let dbOk = false;
    let integrity = 'error';
    try {
      const check = this.db.pragma('quick_check', { simple: true }) as string;
      integrity = String(check || 'unknown');
      dbOk = integrity.toLowerCase() === 'ok';
    } catch (err) {
      integrity = err instanceof Error ? err.message : 'failed';
      dbOk = false;
    }

    let storageOk = false;
    try {
      fs.accessSync(this.layout.rootDir, fs.constants.R_OK | fs.constants.W_OK);
      storageOk = true;
    } catch {
      storageOk = false;
    }

    return {
      status: dbOk && storageOk ? 'healthy' : 'degraded',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor((Date.now() - this.startedAtMs) / 1000),
      database: {
        ok: dbOk,
        integrity,
        path: this.layout.dbPath,
      },
      storage: {
        ok: storageOk,
        rootDir: this.layout.rootDir,
      },
      runtime: {
        nodeVersion: process.version,
        memoryRssBytes: process.memoryUsage().rss,
        activeWsClients: runtimeStats.activeWsClients,
        activeSockets: runtimeStats.activeSockets,
      },
    };
  }

  getMetrics(instanceIds: string[]): MetricsReportDTO {
    const emptyStates: Record<MessageState, number> = {
      queued: 0,
      sending: 0,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
    };

    if (instanceIds.length === 0) {
      return {
        generatedAt: new Date().toISOString(),
        instances: {
          total: 0,
          connected: 0,
          connecting: 0,
          qrReady: 0,
          reconnecting: 0,
          disconnected: 0,
          loggedOut: 0,
          error: 0,
        },
        conversations: { total: 0, unreadTotal: 0 },
        contacts: { total: 0 },
        messages: { total: 0, inbound: 0, outbound: 0, byState: emptyStates },
        transitions: { total: 0, last24h: 0 },
        recentTransitions: [],
      };
    }

    const placeholders = instanceIds.map(() => '?').join(', ');

    const instRows = this.db
      .prepare(`SELECT status, COUNT(*) AS count FROM instances WHERE id IN (${placeholders}) GROUP BY status`)
      .all(...instanceIds) as { status: string; count: number }[];

    const instances = {
      total: 0,
      connected: 0,
      connecting: 0,
      qrReady: 0,
      reconnecting: 0,
      disconnected: 0,
      loggedOut: 0,
      error: 0,
    };

    for (const row of instRows) {
      instances.total += row.count;
      if (row.status === 'connected') instances.connected = row.count;
      else if (row.status === 'connecting') instances.connecting = row.count;
      else if (row.status === 'qr_ready') instances.qrReady = row.count;
      else if (row.status === 'reconnecting') instances.reconnecting = row.count;
      else if (row.status === 'disconnected') instances.disconnected = row.count;
      else if (row.status === 'logged_out') instances.loggedOut = row.count;
      else if (row.status === 'error') instances.error = row.count;
    }

    const convAgg = this.db
      .prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(unread_count), 0) AS unread_total
         FROM conversations
         WHERE instance_id IN (${placeholders})`
      )
      .get(...instanceIds) as { total: number; unread_total: number };

    const contactAgg = this.db
      .prepare(`SELECT COUNT(*) AS total FROM contacts WHERE instance_id IN (${placeholders})`)
      .get(...instanceIds) as { total: number };

    const msgDirRows = this.db
      .prepare(
        `SELECT direction, COUNT(*) AS count
         FROM messages
         WHERE instance_id IN (${placeholders})
         GROUP BY direction`
      )
      .all(...instanceIds) as { direction: 'inbound' | 'outbound'; count: number }[];

    let inbound = 0;
    let outbound = 0;
    for (const row of msgDirRows) {
      if (row.direction === 'inbound') inbound = row.count;
      else outbound = row.count;
    }

    const msgStateRows = this.db
      .prepare(
        `SELECT state, COUNT(*) AS count
         FROM messages
         WHERE instance_id IN (${placeholders})
         GROUP BY state`
      )
      .all(...instanceIds) as { state: MessageState; count: number }[];

    const byState = { ...emptyStates };
    for (const row of msgStateRows) {
      byState[row.state] = row.count;
    }

    const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const transAgg = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS last24h
         FROM message_state_transitions
         WHERE instance_id IN (${placeholders})`
      )
      .get(since24h, ...instanceIds) as { total: number; last24h: number | null };

    return {
      generatedAt: new Date().toISOString(),
      instances,
      conversations: {
        total: convAgg.total,
        unreadTotal: convAgg.unread_total ?? 0,
      },
      contacts: {
        total: contactAgg.total,
      },
      messages: {
        total: inbound + outbound,
        inbound,
        outbound,
        byState,
      },
      transitions: {
        total: transAgg.total,
        last24h: transAgg.last24h ?? 0,
      },
      recentTransitions: this.stateMachine.listRecentTransitions(instanceIds, 40),
    };
  }

  listSystemLogs(options: {
    instanceIds: string[];
    isAdmin: boolean;
    instanceId?: string;
    level?: LogLevel;
    limit?: number;
  }): SystemLogDTO[] {
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (options.instanceId) {
      clauses.push('instance_id = ?');
      params.push(options.instanceId);
    } else if (!options.isAdmin) {
      if (options.instanceIds.length === 0) return [];
      const placeholders = options.instanceIds.map(() => '?').join(', ');
      clauses.push(`instance_id IN (${placeholders})`);
      params.push(...options.instanceIds);
    }

    if (options.level) {
      clauses.push('level = ?');
      params.push(options.level);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM system_logs ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit) as SystemLogRow[];

    return rows.map(mapSystemLog);
  }

  listAuditLogs(limit = 100): AuditLogDTO[] {
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    const rows = this.db
      .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as AuditLogRow[];
    return rows.map(mapAuditLog);
  }

  exportTransitionsCsv(instanceIds: string[]): string {
    const header = [
      'internal_message_id',
      'provider_message_id',
      'instance_id',
      'recipient',
      'timestamp',
      'event_received',
      'previous_state',
      'new_state',
      'failure_reason',
    ].join(',');

    if (instanceIds.length === 0) return `${header}\n`;

    const rows = this.stateMachine.listRecentTransitions(instanceIds, 2000);
    const escapeCsv = (val: string | null | undefined) => {
      const s = val ?? '';
      return `"${s.replace(/"/g, '""')}"`;
    };

    const lines = rows.map((t) =>
      [
        escapeCsv(t.internalMessageId),
        escapeCsv(t.providerMessageId),
        escapeCsv(t.instanceId),
        escapeCsv(t.recipient),
        escapeCsv(t.timestamp),
        escapeCsv(t.eventReceived),
        escapeCsv(t.previousState),
        escapeCsv(t.newState),
        escapeCsv(t.failureReason),
      ].join(',')
    );

    return `${[header, ...lines].join('\n')}\n`;
  }

  async createBackup(actor: UserDTO): Promise<BackupRecordDTO> {
    if (actor.role !== 'admin') {
      throw new Error('Apenas administradores podem gerar backups.');
    }

    const id = `bkp_${crypto.randomUUID()}`;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `waconnect-${stamp}.sqlite`;
    const destPath = resolveConfinedPath(this.layout.backupDir, filename);

    await this.db.backup(destPath);

    const bytes = fs.readFileSync(destPath);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO backups (id, filename, size_bytes, sha256, created_by_user_id, created_at, verified_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, filename, bytes.byteLength, sha256, actor.id, now, now);

    const row = this.db.prepare('SELECT * FROM backups WHERE id = ?').get(id) as BackupRow;
    return mapBackup(row);
  }

  listBackups(): BackupRecordDTO[] {
    const rows = this.db.prepare('SELECT * FROM backups ORDER BY created_at DESC LIMIT 50').all() as BackupRow[];
    return rows.map(mapBackup);
  }

  getBackupFilePath(backupId: string): { meta: BackupRecordDTO; absPath: string } | null {
    const row = this.db.prepare('SELECT * FROM backups WHERE id = ?').get(backupId) as BackupRow | undefined;
    if (!row) return null;
    const absPath = resolveConfinedPath(this.layout.backupDir, row.filename);
    if (!fs.existsSync(absPath)) return null;
    return { meta: mapBackup(row), absPath };
  }

  verifyBackup(backupId: string): { valid: boolean; sha256Match: boolean; message: string } {
    const file = this.getBackupFilePath(backupId);
    if (!file) {
      return { valid: false, sha256Match: false, message: 'Arquivo de backup não encontrado.' };
    }
    const bytes = fs.readFileSync(file.absPath);
    const actualHash = crypto.createHash('sha256').update(bytes).digest('hex');
    const sha256Match = actualHash === file.meta.sha256;
    if (!sha256Match) {
      return { valid: false, sha256Match: false, message: 'Checksum SHA-256 divergente.' };
    }
    const now = new Date().toISOString();
    this.db.prepare('UPDATE backups SET verified_at = ? WHERE id = ?').run(now, backupId);
    return { valid: true, sha256Match: true, message: 'Integridade SHA-256 verificada.' };
  }
}
