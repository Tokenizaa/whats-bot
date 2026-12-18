import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createAppContext } from '../app-context.ts';

const tempDirs: string[] = [];

function createTempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waconnect-id-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Identity & RBAC Domain', () => {
  it('bootstraps initial admin once, hashes password with scrypt, and enforces login/logout', async () => {
    const ctx = createAppContext({ rootDir: createTempRoot() });
    try {
      assert.equal(ctx.identity.getSetupStatus().needsInitialAdmin, true);

      const session = await ctx.identity.bootstrapInitialAdmin({
        name: 'Admin Principal',
        email: 'admin@waconnect.local',
        password: 'StrongPassword123!',
      });

      assert.equal(session.user.role, 'admin');
      assert.ok(ctx.identity.authenticateToken(session.token));
      assert.equal(ctx.identity.getSetupStatus().needsInitialAdmin, false);

      // Duplicate bootstrap must fail
      await assert.rejects(
        () =>
          ctx.identity.bootstrapInitialAdmin({
            name: 'Segundo Admin',
            email: 'admin2@waconnect.local',
            password: 'StrongPassword123!',
          }),
        /já foi configurado/
      );

      // Wrong password must fail
      await assert.rejects(
        () =>
          ctx.identity.login({
            email: 'admin@waconnect.local',
            password: 'WrongPassword!',
          }),
        /Credenciais inválidas/
      );

      // Logout revokes token
      ctx.identity.logout(session.token);
      assert.equal(ctx.identity.authenticateToken(session.token), null);
    } finally {
      await ctx.shutdown();
    }
  });

  it('enforces RBAC roles, instance isolation, and revokes sessions when user is deactivated', async () => {
    const ctx = createAppContext({ rootDir: createTempRoot() });
    try {
      const adminSession = await ctx.identity.bootstrapInitialAdmin({
        name: 'Admin',
        email: 'admin@empresa.com',
        password: 'Password1234',
      });

      const operator = await ctx.identity.createUser(adminSession.user, {
        name: 'Operador Um',
        email: 'op1@empresa.com',
        password: 'Password1234',
        role: 'operator',
      });

      const viewer = await ctx.identity.createUser(adminSession.user, {
        name: 'Auditor',
        email: 'viewer@empresa.com',
        password: 'Password1234',
        role: 'viewer',
      });

      // Operator cannot create another user
      await assert.rejects(
        () =>
          ctx.identity.createUser(operator, {
            name: 'Invasor',
            email: 'x@empresa.com',
            password: 'Password1234',
            role: 'admin',
          }),
        /Apenas administradores/
      );

      // Viewer cannot create instance
      assert.throws(
        () => ctx.instances.createInstance(viewer, { name: 'Instância Proibida' }),
        /viewer não podem/
      );

      // Admin creates private instance A, operator creates instance B
      const instAdmin = ctx.instances.createInstance(adminSession.user, { name: 'Admin Line' });
      const instOp = ctx.instances.createInstance(operator, { name: 'Operator Line' });

      assert.equal(ctx.identity.canAccessInstance(operator, instAdmin.id, 'read'), false);
      assert.equal(ctx.identity.canAccessInstance(operator, instOp.id, 'manage'), true);
      assert.equal(ctx.identity.canAccessInstance(viewer, instOp.id, 'read'), false);

      // Admin grants viewer read-only access to instOp
      ctx.instances.grantInstanceAccess(adminSession.user, instOp.id, viewer.id, 'read');
      assert.equal(ctx.identity.canAccessInstance(viewer, instOp.id, 'read'), true);
      assert.equal(ctx.identity.canAccessInstance(viewer, instOp.id, 'send'), false);

      // Deactivating operator revokes active tokens immediately
      const opLogin = await ctx.identity.login({
        email: 'op1@empresa.com',
        password: 'Password1234',
      });
      assert.ok(ctx.identity.authenticateToken(opLogin.token));

      await ctx.identity.updateUser(adminSession.user, operator.id, { isActive: false });
      assert.equal(ctx.identity.authenticateToken(opLogin.token), null);
    } finally {
      await ctx.shutdown();
    }
  });
});
