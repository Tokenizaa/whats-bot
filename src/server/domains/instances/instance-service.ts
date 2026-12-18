import crypto from 'node:crypto';
import type { AppDatabase } from '../../storage/database.ts';
import type {
  InstanceAccessDTO,
  InstanceDTO,
  InstanceStatus,
  UserDTO,
} from '../../../shared/contracts.ts';
import { IdentityService } from '../identity/identity-service.ts';
import { OperationsLogger } from '../operations/logger.ts';
import { InstanceAuthStore } from './auth-store.ts';
import { BaileysMotor } from './baileys-motor.ts';

interface InstanceRow {
  id: string;
  name: string;
  owner_user_id: string | null;
  status: InstanceStatus;
  phone_number: string | null;
  jid: string | null;
  lid: string | null;
  push_name: string | null;
  qr_code: string | null;
  qr_updated_at: string | null;
  last_connected_at: string | null;
  last_disconnected_at: string | null;
  last_disconnect_code: number | null;
  last_error: string | null;
  reconnect_attempts: number;
  should_auto_reconnect: number;
  created_at: string;
  updated_at: string;
}

export class InstanceService {
  private readonly db: AppDatabase;
  private readonly authStore: InstanceAuthStore;
  private readonly motor: BaileysMotor;
  private readonly identity: IdentityService;
  private readonly logger: OperationsLogger;

  constructor(deps: {
    db: AppDatabase;
    authStore: InstanceAuthStore;
    motor: BaileysMotor;
    identity: IdentityService;
    logger: OperationsLogger;
  }) {
    this.db = deps.db;
    this.authStore = deps.authStore;
    this.motor = deps.motor;
    this.identity = deps.identity;
    this.logger = deps.logger;
  }

  listInstancesForUser(user: UserDTO): InstanceDTO[] {
    const ids = this.identity.listAccessibleInstanceIds(user);
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT * FROM instances WHERE id IN (${placeholders}) ORDER BY created_at DESC`)
      .all(...ids) as InstanceRow[];
    return rows.map((row) => this.mapRow(row));
  }

  getInstanceById(instanceId: string): InstanceDTO | null {
    const row = this.db
      .prepare('SELECT * FROM instances WHERE id = ?')
      .get(instanceId) as InstanceRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  createInstance(actor: UserDTO, input: { name: string }): InstanceDTO {
    if (actor.role === 'viewer') {
      throw new Error('Usuários com papel viewer não podem criar instâncias.');
    }
    const name = input.name.trim();
    if (name.length < 2 || name.length > 60) {
      throw new Error('Nome da instância deve ter entre 2 e 60 caracteres.');
    }

    const id = `inst_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO instances
         (id, name, owner_user_id, status, reconnect_attempts, should_auto_reconnect, created_at, updated_at)
         VALUES (?, ?, ?, 'disconnected', 0, 0, ?, ?)`
      )
      .run(id, name, actor.id, now, now);

    this.identity.writeAuditLog({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: 'instance.created',
      targetType: 'instance',
      targetId: id,
      details: { name },
    });

    this.logger.info('instances', 'Nova instância criada', {
      instanceId: id,
      context: { name, ownerUserId: actor.id },
    });

    return this.getInstanceById(id)!;
  }

  async connect(actor: UserDTO, instanceId: string): Promise<InstanceDTO> {
    if (!this.identity.canAccessInstance(actor, instanceId, 'manage')) {
      throw new Error('Sem permissão para gerenciar esta instância.');
    }
    await this.motor.connectInstance(instanceId, { reason: `user:${actor.id}` });
    this.identity.writeAuditLog({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: 'instance.connect_requested',
      targetType: 'instance',
      targetId: instanceId,
      details: null,
    });
    return this.getInstanceById(instanceId)!;
  }

  async disconnect(actor: UserDTO, instanceId: string, logout = false): Promise<InstanceDTO> {
    if (!this.identity.canAccessInstance(actor, instanceId, 'manage')) {
      throw new Error('Sem permissão para gerenciar esta instância.');
    }
    await this.motor.disconnectInstance(instanceId, { logout });
    this.identity.writeAuditLog({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: logout ? 'instance.logout' : 'instance.disconnect',
      targetType: 'instance',
      targetId: instanceId,
      details: { logout },
    });
    return this.getInstanceById(instanceId)!;
  }

  async deleteInstance(actor: UserDTO, instanceId: string): Promise<void> {
    if (!this.identity.canAccessInstance(actor, instanceId, 'manage')) {
      throw new Error('Sem permissão para excluir esta instância.');
    }
    await this.motor.disconnectInstance(instanceId, { logout: false });
    this.authStore.clearCredentials(instanceId);

    this.db.prepare('DELETE FROM instances WHERE id = ?').run(instanceId);
    this.identity.writeAuditLog({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: 'instance.deleted',
      targetType: 'instance',
      targetId: instanceId,
      details: null,
    });
    this.logger.info('instances', 'Instância excluída', { instanceId });
  }

  listInstanceAccess(instanceId: string): InstanceAccessDTO[] {
    const rows = this.db
      .prepare(
        `SELECT a.instance_id, a.user_id, a.permission, a.created_at,
                u.name AS user_name, u.email AS user_email, u.role AS user_role
         FROM instance_user_access a
         JOIN users u ON u.id = a.user_id
         WHERE a.instance_id = ?
         ORDER BY a.created_at ASC`
      )
      .all(instanceId) as {
      instance_id: string;
      user_id: string;
      permission: 'manage' | 'send' | 'read';
      created_at: string;
      user_name: string;
      user_email: string;
      user_role: InstanceAccessDTO['userRole'];
    }[];

    return rows.map((r) => ({
      instanceId: r.instance_id,
      userId: r.user_id,
      userName: r.user_name,
      userEmail: r.user_email,
      userRole: r.user_role,
      permission: r.permission,
      createdAt: r.created_at,
    }));
  }

  grantInstanceAccess(
    actor: UserDTO,
    instanceId: string,
    targetUserId: string,
    permission: 'manage' | 'send' | 'read'
  ): InstanceAccessDTO[] {
    if (actor.role !== 'admin') {
      throw new Error('Apenas administradores podem atribuir acesso a instâncias.');
    }
    const user = this.identity.getUserById(targetUserId);
    if (!user) {
      throw new Error('Usuário não encontrado.');
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO instance_user_access (instance_id, user_id, permission, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(instance_id, user_id) DO UPDATE SET permission = excluded.permission`
      )
      .run(instanceId, targetUserId, permission, now);

    this.identity.writeAuditLog({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: 'instance.access_granted',
      targetType: 'instance',
      targetId: instanceId,
      details: { targetUserId, permission },
    });

    return this.listInstanceAccess(instanceId);
  }

  revokeInstanceAccess(actor: UserDTO, instanceId: string, targetUserId: string): InstanceAccessDTO[] {
    if (actor.role !== 'admin') {
      throw new Error('Apenas administradores podem revogar acesso a instâncias.');
    }
    this.db
      .prepare('DELETE FROM instance_user_access WHERE instance_id = ? AND user_id = ?')
      .run(instanceId, targetUserId);
    return this.listInstanceAccess(instanceId);
  }

  private mapRow(row: InstanceRow): InstanceDTO {
    return {
      id: row.id,
      name: row.name,
      ownerUserId: row.owner_user_id,
      status: row.status,
      phoneNumber: row.phone_number,
      jid: row.jid,
      lid: row.lid,
      pushName: row.push_name,
      qrCode: row.qr_code,
      qrUpdatedAt: row.qr_updated_at,
      lastConnectedAt: row.last_connected_at,
      lastDisconnectedAt: row.last_disconnected_at,
      lastDisconnectCode: row.last_disconnect_code,
      lastError: row.last_error,
      reconnectAttempts: row.reconnect_attempts,
      shouldAutoReconnect: row.should_auto_reconnect === 1,
      hasStoredCreds: this.authStore.hasStoredCredentials(row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
