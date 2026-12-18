import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import { EventEmitter } from 'events';
import type { AddressInfo } from 'net';
import { InvalidRecipientError } from './recipient-resolver';
import { InstanceNotConnectedError } from './message-service';
import type { InstanceStateSnapshot, IWhatsAppProvider, WhatsAppSendResult } from './types';
import type { ChatMessage, ProductItem, WhatsAppInstance } from '../../types';

const tempDbDirs: string[] = [];
afterEach(() => {
  while (tempDbDirs.length > 0) {
    fs.rmSync(tempDbDirs.pop()!, { recursive: true, force: true });
  }
});

async function createFakeRouterHarness() {
  const tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-api-db-'));
  tempDbDirs.push(tempDbDir);
  process.env.SQLITE_STORAGE_DIR = tempDbDir;
  const { createWhatsAppApiRouter } = await import('./api-adapter');
  const instances = new Map<string, WhatsAppInstance>([
    [
      'inst-1',
      {
        id: 'inst-1',
        name: 'Vendas',
        provider: 'baileys',
        status: 'disconnected',
        uptimeSeconds: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messagesSent: 0,
        messagesReceived: 0
      }
    ]
  ]);

  const products: ProductItem[] = [
    {
      id: 'prod-1',
      title: 'Plano Pro',
      price: 199.9,
      currency: 'BRL',
      description: 'Mensal',
      imageUrl: 'https://example.com/pro.png',
      sku: 'PRO-1',
      inStock: true,
      category: 'SaaS',
      retailerId: 'ret_1'
    }
  ];

  const messages: ChatMessage[] = [];
  let connected = false;
  let state: InstanceStateSnapshot = {
    instanceId: 'inst-1',
    attemptId: 1,
    status: 'disconnected',
    reconnectAttempt: 0,
    hasRegisteredCredentials: false,
    updatedAt: new Date().toISOString()
  };

  class FakeProvider extends EventEmitter implements IWhatsAppProvider {
    async start() {}
    async stop() {}
    async connect(instanceId: string) {
      state = { ...state, instanceId, status: 'connecting', attemptId: 2 };
      return { instanceId, attemptId: 2, status: 'connecting' as const };
    }
    async requestPairingCode(instanceId: string) {
      state = { ...state, instanceId, status: 'pairing', pairingCode: '1234-5678' };
      return { instanceId, attemptId: 2, pairingCode: '1234-5678', status: 'pairing' as const };
    }
    async disconnect(instanceId: string) {
      connected = false;
      state = { ...state, instanceId, status: 'disconnected' };
    }
    async restart(instanceId: string) {
      return this.connect(instanceId);
    }
    async removeInstance(instanceId: string) {
      instances.delete(instanceId);
    }
    async sendMessage(input: {
      instanceId: string;
      to: string;
      type: ChatMessage['type'];
      text?: string;
    }): Promise<WhatsAppSendResult> {
      if (!connected) {
        throw new InstanceNotConnectedError(input.instanceId, 'disconnected');
      }
      if (input.to.startsWith('LID:')) {
        throw new InvalidRecipientError('LID visual inválido');
      }
      const msg: ChatMessage = {
        id: `msg_${messages.length + 1}`,
        conversationId: 'conv-1',
        instanceId: input.instanceId,
        fromMe: true,
        senderPhone: 'me',
        type: input.type,
        content: input.text || 'ok',
        status: 'sent',
        providerJid: `${input.to.replace(/\D/g, '')}@s.whatsapp.net`,
        providerMessageId: `wa_${messages.length + 1}`,
        timestamp: new Date().toISOString()
      };
      messages.push(msg);
      return { message: msg, providerMessageId: msg.providerMessageId, providerJid: msg.providerJid! };
    }
    getInstanceState(instanceId: string) {
      return { ...state, instanceId };
    }
    getAllInstanceStates() {
      return [state];
    }
    getActiveSessionCount() {
      return connected ? 1 : 0;
    }
    getDiagnostics() {
      return {
        activeSockets: connected ? 1 : 0,
        connectedInstances: connected ? 1 : 0,
        connectingInstances: 0,
        reconnectingInstances: 0,
        instances: []
      };
    }
    isConnected() {
      return connected;
    }
  }

  const fakeDb = {
    getInstances: () => Array.from(instances.values()),
    getInstance: (id: string) => instances.get(id),
    createInstance: (p: { name: string; phone?: string }) => {
      const created: WhatsAppInstance = {
        id: `inst-${instances.size + 1}`,
        name: p.name,
        provider: 'baileys',
        phone: p.phone,
        status: 'disconnected',
        uptimeSeconds: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messagesSent: 0,
        messagesReceived: 0
      };
      instances.set(created.id, created);
      return created;
    },
    deleteInstance: (id: string) => instances.delete(id),
    getProducts: () => products,
    getMessages: (convId: string) => messages.filter((m) => m.conversationId === convId)
  };

  const fakeOrchestrator = {
    handleIncomingConversationMessage: async (p: {
      instanceId: string;
      content: string;
      type: ChatMessage['type'];
    }) => {
      const saved: ChatMessage = {
        id: 'sim_1',
        conversationId: 'conv-1',
        instanceId: p.instanceId,
        fromMe: false,
        senderPhone: '5511999990000',
        type: p.type,
        content: p.content,
        status: 'delivered',
        timestamp: new Date().toISOString()
      };
      messages.push(saved);
      return saved;
    }
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as { auth?: unknown }).auth = {
      user: { id: 'u1', role: 'super_admin', email: 'admin@test.local', status: 'active' }
    };
    next();
  });
  app.use(
    '/api',
    createWhatsAppApiRouter({
      provider: new FakeProvider(),
      db: fakeDb as never,
      orchestrator: fakeOrchestrator as never
    })
  );

  return {
    app,
    setConnected: (val: boolean) => {
      connected = val;
      state = { ...state, status: val ? 'connected' : 'disconnected' };
    }
  };
}

describe('WhatsApp API Adapter Router', () => {
  it('expõe rotas Baileys esperadas sem endpoint manual confirm-pairing e aplica códigos HTTP corretos', async () => {
    const harness = await createFakeRouterHarness();
    const server = http.createServer(harness.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const port = (server.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}/api`;

      // Não deve existir rota de pareamento manual
      const confirmRes = await fetch(`${base}/instances/inst-1/confirm-pairing`, { method: 'POST' });
      assert.equal(confirmRes.status, 404);

      const connectRes = await fetch(`${base}/instances/inst-1/connect`, { method: 'POST' });
      assert.equal(connectRes.status, 202);

      const pairingRes = await fetch(`${base}/instances/inst-1/pairing-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '5511999998888' })
      });
      assert.equal(pairingRes.status, 200);
      const pairingJson = (await pairingRes.json()) as { pairingCode: string };
      assert.equal(pairingJson.pairingCode, '1234-5678');

      // Disconnected send -> 409
      const disconnectedSend = await fetch(`${base}/messages/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceId: 'inst-1', to: '5511999998888', text: 'Oi' })
      });
      assert.equal(disconnectedSend.status, 409);

      // Connected send -> 201 and LID: -> 400
      harness.setConnected(true);
      const lidFail = await fetch(`${base}/messages/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceId: 'inst-1', to: 'LID:999', text: 'Oi' })
      });
      assert.equal(lidFail.status, 400);

      const okSend = await fetch(`${base}/messages/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceId: 'inst-1', to: '5511999998888', text: 'Olá!' })
      });
      assert.equal(okSend.status, 201);

      const simRes = await fetch(`${base}/messages/simulate-incoming`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceId: 'inst-1', from: '5511999990000', name: 'Ana', content: 'Oi' })
      });
      assert.equal(simRes.status, 201);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});
