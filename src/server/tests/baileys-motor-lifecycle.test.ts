import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Boom } from '@hapi/boom';
import { DisconnectReason, type BaileysEventMap } from '@whiskeysockets/baileys';
import { createAppContext } from '../app-context.ts';
import type {
  BaileysSocketFactory,
  ManagedBaileysSocket,
} from '../domains/instances/baileys-motor.ts';

class MockBaileysSocket implements ManagedBaileysSocket {
  public user?: { id: string; lid?: string; name?: string };
  public endedWith: Error | undefined | null = null;
  public loggedOut = false;
  public sentPayloads: Array<{ jid: string; content: unknown }> = [];
  private handlers: Array<(events: Partial<BaileysEventMap>) => void | Promise<void>> = [];

  public ev = {
    process: (handler: (events: Partial<BaileysEventMap>) => void | Promise<void>) => {
      this.handlers.push(handler);
      return () => {
        this.handlers = this.handlers.filter((h) => h !== handler);
      };
    },
  };

  async emit(events: Partial<BaileysEventMap>) {
    for (const h of [...this.handlers]) {
      await h(events);
    }
  }

  async end(error: Error | undefined) {
    this.endedWith = error;
  }

  async logout() {
    this.loggedOut = true;
  }

  async sendMessage(jid: string, content: unknown) {
    this.sentPayloads.push({ jid, content });
    return {
      key: { remoteJid: jid, fromMe: true, id: `WA_${this.sentPayloads.length}` },
      messageTimestamp: Math.floor(Date.now() / 1000),
    };
  }
}

const tempDirs: string[] = [];

function createTempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waconnect-motor-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Baileys Motor & Session Lifecycle', () => {
  it('handles QR pairing, clears QR on open, persists creds, and recovers session across restart without new QR', async () => {
    const rootDir = createTempRoot();
    const createdSockets: MockBaileysSocket[] = [];
    const socketFactory: BaileysSocketFactory = () => {
      const sock = new MockBaileysSocket();
      createdSockets.push(sock);
      return sock;
    };

    // Boot 1: pair via QR
    const ctx1 = createAppContext({ rootDir, socketFactory });
    const admin = await ctx1.identity.bootstrapInitialAdmin({
      name: 'Admin',
      email: 'admin@waconnect.local',
      password: 'Password1234',
    });
    const inst = ctx1.instances.createInstance(admin.user, { name: 'Vendas' });

    await ctx1.instances.connect(admin.user, inst.id);
    assert.equal(createdSockets.length, 1);
    const sock1 = createdSockets[0];

    // Emit QR -> qr_ready
    await sock1.emit({ 'connection.update': { qr: '2@MOCK_QR_PAYLOAD_DATA' } });
    let state = ctx1.instances.getInstanceById(inst.id)!;
    assert.equal(state.status, 'qr_ready');
    assert.ok(state.qrCode?.startsWith('data:image/png;base64,'));

    // Emit open + creds.update -> connected & QR cleared immediately
    sock1.user = { id: '5511999998888:1@s.whatsapp.net', lid: '12345@lid', name: 'Empresa' };
    await sock1.emit({
      'creds.update': { registered: true, me: sock1.user },
      'connection.update': { connection: 'open' },
    });

    state = ctx1.instances.getInstanceById(inst.id)!;
    assert.equal(state.status, 'connected');
    assert.equal(state.qrCode, null);
    assert.equal(state.phoneNumber, '5511999998888');
    assert.equal(state.hasStoredCreds, true);

    // Graceful shutdown must NOT destroy auth creds
    await ctx1.shutdown();
    assert.equal(fs.existsSync(path.join(rootDir, 'auth', inst.id, 'auth.sqlite')), true);

    // Boot 2: startup recovery restores session cleanly
    const ctx2 = createAppContext({ rootDir, socketFactory });
    try {
      await ctx2.motor.recoverSessionsOnStartup();
      assert.equal(createdSockets.length, 2);
      const sock2 = createdSockets[1];
      sock2.user = { id: '5511999998888:1@s.whatsapp.net', name: 'Empresa' };
      await sock2.emit({ 'connection.update': { connection: 'open' } });

      const restored = ctx2.instances.getInstanceById(inst.id)!;
      assert.equal(restored.status, 'connected');
      assert.equal(restored.qrCode, null);
    } finally {
      await ctx2.shutdown();
    }
  });

  it('reuses active sockets, reconnects after restartRequired, and wipes credentials only on loggedOut', async () => {
    const rootDir = createTempRoot();
    const createdSockets: MockBaileysSocket[] = [];
    const socketFactory: BaileysSocketFactory = () => {
      const sock = new MockBaileysSocket();
      createdSockets.push(sock);
      return sock;
    };

    const ctx = createAppContext({ rootDir, socketFactory });
    try {
      const admin = await ctx.identity.bootstrapInitialAdmin({
        name: 'Admin',
        email: 'admin@waconnect.local',
        password: 'Password1234',
      });
      const inst = ctx.instances.createInstance(admin.user, { name: 'Suporte' });

      // Concurrent/repeated connect requests must reuse the same socket.
      await Promise.all([
        ctx.instances.connect(admin.user, inst.id),
        ctx.instances.connect(admin.user, inst.id),
      ]);

      assert.equal(createdSockets.length, 1);
      const activeSock = createdSockets[0];

      await assert.rejects(
        () =>
          ctx.motor.sendViaInstance({
            instanceId: inst.id,
            remoteJid: '5511988887777@s.whatsapp.net',
            messageType: 'text',
            body: 'não enviar antes de open',
          }),
        /não está conectada/
      );

      activeSock.user = { id: '5511988887777@s.whatsapp.net' };
      await activeSock.emit({ 'connection.update': { connection: 'open' } });
      assert.equal(ctx.instances.getInstanceById(inst.id)!.status, 'connected');
      assert.equal(ctx.motor.isInstanceConnected(inst.id), true);

      const sent = await ctx.motor.sendViaInstance({
        instanceId: inst.id,
        remoteJid: '5511988887777@s.whatsapp.net',
        messageType: 'text',
        body: 'teste de envio após open',
      });
      assert.equal(sent.providerMessageId, 'WA_1');

      // A later manual connect must not tear down a healthy WhatsApp session.
      await ctx.instances.connect(admin.user, inst.id);
      assert.equal(createdSockets.length, 1);
      assert.equal(activeSock.endedWith, null);
      assert.equal(ctx.motor.isInstanceConnected(inst.id), true);

      // Transient restartRequired on active socket schedules reconnect and keeps creds
      await activeSock.emit({
        'connection.update': {
          connection: 'close',
          lastDisconnect: {
            error: new Boom('restart', { statusCode: DisconnectReason.restartRequired }),
            date: new Date(),
          },
        },
      });
      assert.equal(ctx.instances.getInstanceById(inst.id)!.status, 'reconnecting');
      assert.equal(ctx.authStore.hasStoredCredentials(inst.id), true);

      // Wait for scheduled restartRequired reconnect (500ms)
      await new Promise((r) => setTimeout(r, 700));
      assert.equal(createdSockets.length, 2);
      const latestSock = createdSockets[createdSockets.length - 1];

      // Real 401 loggedOut wipes credentials cleanly
      await latestSock.emit({
        'connection.update': {
          connection: 'close',
          lastDisconnect: {
            error: new Boom('loggedOut', { statusCode: DisconnectReason.loggedOut }),
            date: new Date(),
          },
        },
      });

      const finalState = ctx.instances.getInstanceById(inst.id)!;
      assert.equal(finalState.status, 'logged_out');
      assert.equal(finalState.hasStoredCreds, false);
    } finally {
      await ctx.shutdown();
    }
  });
});
