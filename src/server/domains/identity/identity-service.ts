import crypto from 'node:crypto';
import type { AppDatabase } from '../../storage/database.ts';
import type {
  AuthSessionDTO,
  SetupStatusDTO,
  UserDTO,
  UserRole,
} from '../../../shared/contracts.ts';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from './password.ts';

interface UserRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  role: UserRole;
  is_active: number;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

const SESSION_TTL_HOURS = 24 * 7; // 7 days

function mapUserRow(row: UserRow): UserDTO {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at,
  };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export class IdentityService {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase) {
    this.db = db;
  }

  getSetupStatus(): SetupStatusDTO {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
    return { needsInitialAdmin: row.count === 0 };
  }

  async bootstrapInitialAdmin(input: {
    name: string;
    email: string;
    password: string;
    userAgent?: string;
  }): Promise<AuthSessionDTO> {
    const name = input.name.trim();
    const email = normalizeEmail(input.email);
    if (name.length < 2) {
      throw new Error('Nome deve ter ao menos 2 caracteres.');
    }
    if (!isValidEmail(email)) {
      throw new Error('E-mail inválido.');
    }

    const passwordHash = await hashPassword(input.password);
    const now = new Date().toISOString();
    const userId = `usr_${crypto.randomUUID()}`;

    const createTx = this.db.transaction(() => {
      const existing = this.db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
      if (existing.count > 0) {
        throw new Error('Administrador inicial já foi configurado.');
      }

      this.db
        .prepare(
          `INSERT INTO users (id, name, email, password_hash, role, is_active, created_at, updated_at, last_login_at)
           VALUES (?, ?, ?, ?, 'admin', 1, ?, ?, ?)`
        )
        .run(userId, name, email, passwordHash, now, now, now);

      this.writeAuditLog({
        actorUserId: userId,
        actorEmail: email,
        action: 'auth.bootstrap_admin',
        targetType: 'user',
        targetId: userId,
        details: { role: 'admin' },
      });
    });

    createTx();

    const userRow = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow;
    return this.createSessionForUser(mapUserRow(userRow), input.userAgent);
  }

  async login(input: {
    email: string;
    password: string;
    userAgent?: string;
  }): Promise<AuthSessionDTO> {
    const email = normalizeEmail(input.email);
    const userRow = this.db
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(email) as UserRow | undefined;

    if (!userRow) {
      throw new Error('Credenciais inválidas.');
    }
    if (userRow.is_active !== 1) {
      throw new Error('Usuário desativado.');
    }

    const valid = await verifyPassword(input.password, userRow.password_hash);
    if (!valid) {
      throw new Error('Credenciais inválidas.');
    }

    const now = new Date().toISOString();
    this.db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(now, now, userRow.id);
    this.writeAuditLog({
      actorUserId: userRow.id,
      actorEmail: userRow.email,
      action: 'auth.login',
      targetType: 'user',
      targetId: userRow.id,
      details: null,
    });

    const refreshed = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userRow.id) as UserRow;
    return this.createSessionForUser(mapUserRow(refreshed), input.userAgent);
  }

  logout(token: string): void {
    const tokenHash = hashSessionToken(token);
    const now = new Date().toISOString();
    const row = this.db
      .prepare('SELECT user_id FROM user_sessions WHERE token_hash = ? AND revoked_at IS NULL')
      .get(tokenHash) as { user_id: string } | undefined;

    this.db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ?').run(now, tokenHash);

    if (row) {
      const user = this.getUserById(row.user_id);
      this.writeAuditLog({
        actorUserId: row.user_id,
        actorEmail: user?.email ?? null,
        action: 'auth.logout',
        targetType: 'user',
        targetId: row.user_id,
        details: null,
      });
    }
  }

  authenticateToken(token: string): UserDTO | null {
    if (!token) return null;
    const tokenHash = hashSessionToken(token);
    const now = new Date().toISOString();
    const row = this.db
      .prepare(
        `SELECT u.*
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?
           AND s.revoked_at IS NULL
           AND s.expires_at > ?
           AND u.is_active = 1`
      )
      .get(tokenHash, now) as UserRow | undefined;

    return row ? mapUserRow(row) : null;
  }

  listUsers(): UserDTO[] {
    const rows = this.db
      .prepare('SELECT * FROM users ORDER BY created_at ASC')
      .all() as UserRow[];
    return rows.map(mapUserRow);
  }

  getUserById(userId: string): UserDTO | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
    return row ? mapUserRow(row) : null;
  }

  async createUser(
    actor: UserDTO,
    input: { name: string; email: string; password: string; role: UserRole }
  ): Promise<UserDTO> {
    if (actor.role !== 'admin') {
      throw new Error('Apenas administradores podem criar usuários.');
    }
    const name = input.name.trim();
    const email = normalizeEmail(input.email);
    if (name.length < 2) {
      throw new Error('Nome deve ter ao menos 2 caracteres.');
    }
    if (!isValidEmail(email)) {
      throw new Error('E-mail inválido.');
    }
    if (!['admin', 'operator', 'viewer'].includes(input.role)) {
      throw new Error('Papel inválido.');
    }

    const existing = this.db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      throw new Error('Já existe um usuário com este e-mail.');
    }

    const passwordHash = await hashPassword(input.password);
    const now = new Date().toISOString();
    const id = `usr_${crypto.randomUUID()}`;

    this.db
      .prepare(
        `INSERT INTO users (id, name, email, password_hash, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(id, name, email, passwordHash, input.role, now, now);

    this.writeAuditLog({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: 'user.created',
      targetType: 'user',
      targetId: id,
      details: { email, role: input.role },
    });

    const created = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
    return mapUserRow(created);
  }

  async updateUser(
    actor: UserDTO,
    targetUserId: string,
    patch: { name?: string; role?: UserRole; isActive?: boolean; password?: string }
  ): Promise<UserDTO> {
    if (actor.role !== 'admin') {
      throw new Error('Apenas administradores podem atualizar usuários.');
    }
    const target = this.db.prepare('SELECT * FROM users WHERE id = ?').get(targetUserId) as UserRow | undefined;
    if (!target) {
      throw new Error('Usuário não encontrado.');
    }

    if (
      target.role === 'admin' &&
      ((patch.role && patch.role !== 'admin') || patch.isActive === false)
    ) {
      const activeAdminCount = this.db
        .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND is_active = 1")
        .get() as { count: number };
      if (activeAdminCount.count <= 1) {
        throw new Error('Não é possível remover ou desativar o último administrador ativo.');
      }
    }

    const nextName = patch.name !== undefined ? patch.name.trim() : target.name;
    if (nextName.length < 2) {
      throw new Error('Nome deve ter ao menos 2 caracteres.');
    }
    const nextRole = patch.role ?? target.role;
    const nextActive = patch.isActive !== undefined ? (patch.isActive ? 1 : 0) : target.is_active;
    const nextPasswordHash = patch.password ? await hashPassword(patch.password) : target.password_hash;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE users
         SET name = ?, role = ?, is_active = ?, password_hash = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(nextName, nextRole, nextActive, nextPasswordHash, now, targetUserId);

    if (nextActive === 0) {
      this.db
        .prepare('UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
        .run(now, targetUserId);
    }

    this.writeAuditLog({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: 'user.updated',
      targetType: 'user',
      targetId: targetUserId,
      details: { role: nextRole, isActive: nextActive === 1, passwordChanged: Boolean(patch.password) },
    });

    const updated = this.db.prepare('SELECT * FROM users WHERE id = ?').get(targetUserId) as UserRow;
    return mapUserRow(updated);
  }

  canAccessInstance(user: UserDTO, instanceId: string, requiredPermission: 'read' | 'send' | 'manage' = 'read'): boolean {
    if (user.role === 'admin') {
      return true;
    }

    const instance = this.db
      .prepare('SELECT owner_user_id FROM instances WHERE id = ?')
      .get(instanceId) as { owner_user_id: string | null } | undefined;

    if (!instance) {
      return false;
    }

    if (instance.owner_user_id === user.id) {
      if (requiredPermission === 'read') return true;
      if (user.role === 'operator') return true;
      return false;
    }

    const grant = this.db
      .prepare('SELECT permission FROM instance_user_access WHERE instance_id = ? AND user_id = ?')
      .get(instanceId, user.id) as { permission: 'manage' | 'send' | 'read' } | undefined;

    if (!grant) {
      return false;
    }

    if (user.role === 'viewer') {
      return requiredPermission === 'read';
    }

    const rank = { read: 1, send: 2, manage: 3 } as const;
    return rank[grant.permission] >= rank[requiredPermission];
  }

  listAccessibleInstanceIds(user: UserDTO): string[] {
    if (user.role === 'admin') {
      const rows = this.db.prepare('SELECT id FROM instances').all() as { id: string }[];
      return rows.map((r) => r.id);
    }
    const rows = this.db
      .prepare(
        `SELECT DISTINCT i.id
         FROM instances i
         LEFT JOIN instance_user_access a ON a.instance_id = i.id AND a.user_id = ?
         WHERE i.owner_user_id = ? OR a.user_id = ?`
      )
      .all(user.id, user.id, user.id) as { id: string }[];
    return rows.map((r) => r.id);
  }

  writeAuditLog(entry: {
    actorUserId: string | null;
    actorEmail: string | null;
    action: string;
    targetType: string;
    targetId: string | null;
    details: Record<string, unknown> | null;
  }): void {
    const id = `aud_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO audit_logs (id, actor_user_id, actor_email, action, target_type, target_id, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        entry.actorUserId,
        entry.actorEmail,
        entry.action,
        entry.targetType,
        entry.targetId,
        entry.details ? JSON.stringify(entry.details) : null,
        now
      );
  }

  private createSessionForUser(user: UserDTO, userAgent?: string): AuthSessionDTO {
    const token = generateSessionToken();
    const tokenHash = hashSessionToken(token);
    const now = new Date();
    const expires = new Date(now.getTime() + SESSION_TTL_HOURS * 3600 * 1000);
    const id = `ses_${crypto.randomUUID()}`;

    this.db
      .prepare(
        `INSERT INTO user_sessions (id, user_id, token_hash, expires_at, created_at, user_agent)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, user.id, tokenHash, expires.toISOString(), now.toISOString(), userAgent ?? null);

    return {
      token,
      expiresAt: expires.toISOString(),
      user,
    };
  }
}
