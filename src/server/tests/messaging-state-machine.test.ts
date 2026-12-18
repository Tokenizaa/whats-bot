import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { BaileysEventMap } from '@whiskeysockets/baileys';
import { createAppContext } from '../app-context.ts';
import type {
  BaileysSocketFactory,
  ManagedBaileysSocket,
} from '../domains/instances/baileys-motor.ts';

class MockMsgSocket implements ManagedBaileysSocket {
  public user = { id: '5511999990000@s.whatsapp.net', name: 'Canal' };
  public shouldFailSend = false;
  public handlers: Array<(events: Partial<BaileysEventMap>) => void | Promise<void>> = [];
  private seq = 0;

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

  async end() {}
  async logout() {}

  async sendMessage(jid: string) {
    if (this.shouldFailSend) {
      throw new Error('Falha de transporte simulada');
    }
    this.seq++;
    return {
      key: { remoteJid: jid, fromMe: true, id: `MSG_OUT_${this.seq}` },
      messageTimestamp: Math.floor(Date.now() / 1000),
    };
  }
}

const tempDirs: string[] = [];

function createTempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waconnect-msg-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Messaging State Machine, Delivery Audit & PN/LID Correlation', () => {
  it('enforces honest queued -> sending -> sent without faking delivered/read, then advances on real receipts', async () => {
    let sock!: MockMsgSocket;
    const factory: BaileysSocketFactory = () => {
      sock = new MockMsgSocket();
      return sock;
    };

    const ctx = createAppContext({ rootDir: createTempRoot(), socketFactory: factory });
    try {
      const admin = await ctx.identity.bootstrapInitialAdmin({
        name: 'Admin',
        email: 'admin@waconnect.local',
        password: 'Password1234',
      });
      const inst = ctx.instances.createInstance(admin.user, { name: 'Atendimento' });
      await ctx.instances.connect(admin.user, inst.id);
      await sock.emit({ 'connection.update': { connection: 'open' } });

      // Send message -> MUST stop at 'sent', NEVER 'delivered' or 'read'
      const msg = await ctx.messages.sendOutbound(
        {
          instanceId: inst.id,
          target: '5511977776666',
          body: 'Olá cliente',
        },
        (p) => ctx.motor.sendViaInstance(p)
      );

      assert.equal(msg.state, 'sent');
      assert.equal(msg.providerMessageId, 'MSG_OUT_1');

      let transitions = ctx.messages.getMessageTransitions(msg.id);
      assert.deepEqual(
        transitions.map((t) => `${t.previousState ?? 'null'}->${t.newState}`),
        ['null->queued', 'queued->sending', 'sending->sent']
      );

      // Delivery ACK advances sent -> delivered
      await sock.emit({
        'messages.update': [
          {
            key: { remoteJid: '5511977776666@s.whatsapp.net', fromMe: true, id: 'MSG_OUT_1' },
            update: { status: 3 },
          },
        ],
      });
      assert.equal(ctx.messages.getMessageById(msg.id)!.state, 'delivered');

      // Read receipt advances delivered -> read
      await sock.emit({
        'message-receipt.update': [
          {
            key: { remoteJid: '5511977776666@s.whatsapp.net', fromMe: true, id: 'MSG_OUT_1' },
            receipt: { userJid: '5511977776666@s.whatsapp.net', readTimestamp: 1700000000 },
          },
        ],
      });
      assert.equal(ctx.messages.getMessageById(msg.id)!.state, 'read');

      // Backward status (e.g. duplicate status 2/3) MUST be ignored
      await sock.emit({
        'messages.update': [
          {
            key: { remoteJid: '5511977776666@s.whatsapp.net', fromMe: true, id: 'MSG_OUT_1' },
            update: { status: 3 },
          },
        ],
      });
      assert.equal(ctx.messages.getMessageById(msg.id)!.state, 'read');

      transitions = ctx.messages.getMessageTransitions(msg.id);
      assert.equal(transitions.length, 5);
      assert.equal(transitions[4].newState, 'read');
    } finally {
      await ctx.shutdown();
    }
  });

  it('buffers early receipts before DB write, records failure on send error, and correlates PN + LID contacts', async () => {
    let sock!: MockMsgSocket;
    const factory: BaileysSocketFactory = () => {
      sock = new MockMsgSocket();
      return sock;
    };

    const ctx = createAppContext({ rootDir: createTempRoot(), socketFactory: factory });
    try {
      const admin = await ctx.identity.bootstrapInitialAdmin({
        name: 'Admin',
        email: 'admin@waconnect.local',
        password: 'Password1234',
      });
      const inst = ctx.instances.createInstance(admin.user, { name: 'Comercial' });
      await ctx.instances.connect(admin.user, inst.id);
      await sock.emit({ 'connection.update': { connection: 'open' } });

      // Simulate early receipt arriving before DB persistence
      const early = ctx.stateMachine.applyProviderReceipt({
        instanceId: inst.id,
        providerMessageId: 'EARLY_ID_99',
        nextState: 'delivered',
        eventReceived: 'messages.update(status=3)',
        rawStatusCode: 3,
      });
      assert.equal(early.buffered, true);

      const sentWithEarly = await ctx.messages.sendOutbound(
        {
          instanceId: inst.id,
          target: '5521988881111',
          body: 'Teste early receipt',
        },
        async () => ({ providerMessageId: 'EARLY_ID_99' })
      );
      assert.equal(sentWithEarly.state, 'delivered');

      // Send failure sets state='failed' with failureReason
      sock.shouldFailSend = true;
      const failedMsg = await ctx.messages.sendOutbound(
        {
          instanceId: inst.id,
          target: '5521988881111',
          body: 'Vai falhar',
        },
        (p) => ctx.motor.sendViaInstance(p)
      );
      assert.equal(failedMsg.state, 'failed');
      assert.match(failedMsg.failureReason ?? '', /Falha de transporte/);

      // Inbound message with LID + remoteJidAlt PN resolves to a single unified contact
      await sock.emit({
        'messages.upsert': {
          type: 'notify',
          messages: [
            {
              key: {
                remoteJid: '9988776655@lid',
                remoteJidAlt: '5531999995555@s.whatsapp.net',
                fromMe: false,
                id: 'IN_LID_1',
              },
              pushName: 'Maria Silva',
              message: { conversation: 'Oi, preciso de suporte' },
              messageTimestamp: Math.floor(Date.now() / 1000),
            },
          ],
        },
      });

      const contacts = ctx.contacts.listContacts([inst.id]);
      const maria = contacts.find((c) => c.displayName === 'Maria Silva');
      assert.ok(maria);
      assert.equal(maria.pnJid, '5531999995555@s.whatsapp.net');
      assert.equal(maria.lidJid, '9988776655@lid');
      assert.equal(maria.canonicalJid, '5531999995555@s.whatsapp.net');
    } finally {
      await ctx.shutdown();
    }
  });
});
