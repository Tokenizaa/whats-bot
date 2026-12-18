import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  WAMessageStatus,
  type AnyMessageContent,
  type BaileysEventMap,
  type WAMessage,
  type WAMessageKey,
  type proto
} from '@whiskeysockets/baileys';
import { WhatsAppProvider } from './whatsapp-provider';
import { shouldTransitionMessageStatus } from './delivery-tracker';
import type { ChatMessage } from '../../types';
import type {
  BaileysSocketAdapter,
  OutboundMessageRecordStore,
  ProviderMessagePersistence,
  WhatsAppInboundMessageEvent
} from './types';

class MessagingMockSocket implements BaileysSocketAdapter {
  public user = { id: '5511999990000:1@s.whatsapp.net', name: 'Sender' };
  public ws = { isOpen: true };
  public sendCalls = 0;
  public sendImpl: (jid: string, content: AnyMessageContent) => Promise<WAMessage | undefined> =
    async (jid) => ({
      key: { id: 'wa-msg-default', remoteJid: jid, fromMe: true },
      message: { conversation: 'hello' }
    });
  private handlers: Array<(events: Partial<BaileysEventMap>) => Promise<void> | void> = [];

  public ev = {
    process: (handler: (events: Partial<BaileysEventMap>) => Promise<void> | void) => {
      this.handlers.push(handler);
    }
  };

  async emitBatch(events: Partial<BaileysEventMap>): Promise<void> {
    for (const h of this.handlers) {
      await h(events);
    }
  }

  async sendMessage(jid: string, content: AnyMessageContent): Promise<WAMessage | undefined> {
    this.sendCalls++;
    return this.sendImpl(jid, content);
  }

  async requestPairingCode(): Promise<string> {
    return '0000-0000';
  }

  end(): void {}
  async logout(): Promise<void> {}
}

function createInMemoryStores() {
  const messages = new Map<string, ChatMessage>();
  const rawStore = new Map<string, { fromMe: boolean; remoteJid: string; raw: proto.IMessage }>();

  const outboundStore: OutboundMessageRecordStore = {
    createPendingMessage(input) {
      const record: ChatMessage = {
        id: input.id,
        conversationId: 'conv-test',
        instanceId: input.instanceId,
        fromMe: true,
        senderPhone: input.to,
        type: input.type,
        content: input.content,
        mediaUrl: input.mediaUrl,
        fileName: input.fileName,
        interactiveData: input.interactiveData,
        productData: input.productData,
        campaignId: input.campaignId,
        status: 'pending',
        providerJid: input.providerJid,
        timestamp: new Date().toISOString()
      };
      messages.set(record.id, record);
      return { ...record };
    },
    updateMessageById(id, updates) {
      const existing = messages.get(id);
      if (!existing) return null;
      const next = { ...existing, ...updates };
      messages.set(id, next);
      return { ...next };
    },
    findMessageByProviderKey({ instanceId, providerMessageId, equivalentJids }) {
      for (const msg of messages.values()) {
        if (msg.instanceId !== instanceId || msg.providerMessageId !== providerMessageId) continue;
        if (equivalentJids?.length && msg.providerJid && !equivalentJids.includes(msg.providerJid)) {
          continue;
        }
        return { ...msg };
      }
      return null;
    },
    updateMessageByProviderKey({ instanceId, providerMessageId, equivalentJids, updates }) {
      const found = this.findMessageByProviderKey({ instanceId, providerMessageId, equivalentJids });
      if (!found || (found instanceof Promise)) return null;
      return this.updateMessageById(found.id, updates);
    }
  };

  const providerMessageStore: ProviderMessagePersistence = {
    saveProviderMessage({ instanceId, providerMessageId, remoteJid, fromMe, rawMessage }) {
      rawStore.set(`${instanceId}:${providerMessageId}`, {
        fromMe,
        remoteJid,
        raw: rawMessage
      });
    },
    getProviderMessage(instanceId: string, key: WAMessageKey) {
      if (!key.id) return undefined;
      const row = rawStore.get(`${instanceId}:${key.id}`);
      if (!row) return undefined;
      if (typeof key.fromMe === 'boolean' && row.fromMe !== key.fromMe) return undefined;
      if (key.remoteJid && row.remoteJid !== key.remoteJid) return undefined;
      return row.raw;
    }
  };

  return { messages, outboundStore, providerMessageStore };
}

function makeTempDir(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-msg-test-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('Messaging & DeliveryTracker: correlates real receipts, enforces monotonic states, and replays early receipts', async (t) => {
  const authDir = makeTempDir(t);
  const { messages, outboundStore, providerMessageStore } = createInMemoryStores();
  let capturedSocketConfig: any;
  const mockSock = new MessagingMockSocket();

  const provider = new WhatsAppProvider({
    authDir,
    outboundStore,
    providerMessageStore,
    connectionOptions: {
      socketFactory: (cfg) => {
        capturedSocketConfig = cfg;
        return mockSock;
      }
    }
  });
  t.after(() => provider.stop());

  await provider.connect('inst-m');
  await mockSock.emitBatch({
    'creds.update': { me: mockSock.user, registered: true } as any,
    'connection.update': { connection: 'open' }
  });

  // 1. Standard lifecycle: sent -> delivered -> read, and monotonic regression guard
  mockSock.sendImpl = async (jid) => ({
    key: { id: 'wa-100', remoteJid: jid, fromMe: true },
    message: { conversation: 'Olá cliente' }
  });

  const sent = await provider.sendMessage({
    instanceId: 'inst-m',
    to: '5511999991234',
    type: 'text',
    text: 'Olá cliente'
  });
  assert.equal(sent.status, 'sent');
  assert.equal(sent.providerMessageId, 'wa-100');

  // Verify Baileys getMessage callback resolves persisted raw message cleanly
  const fetchedRaw = await capturedSocketConfig.getMessage({
    id: 'wa-100',
    remoteJid: '5511999991234@s.whatsapp.net',
    fromMe: true
  });
  assert.equal(fetchedRaw?.conversation, 'Olá cliente');
  const mismatchRaw = await capturedSocketConfig.getMessage({
    id: 'wa-100',
    remoteJid: '5511999991234@s.whatsapp.net',
    fromMe: false
  });
  assert.equal(mismatchRaw, undefined);

  await mockSock.emitBatch({
    'messages.update': [
      {
        key: { id: 'wa-100', remoteJid: '5511999991234@s.whatsapp.net', fromMe: true },
        update: { status: WAMessageStatus.DELIVERY_ACK }
      }
    ]
  });
  assert.equal(messages.get(sent.id)?.status, 'delivered');
  assert.ok(messages.get(sent.id)?.deliveredAt);

  await mockSock.emitBatch({
    'message-receipt.update': [
      {
        key: { id: 'wa-100', remoteJid: '5511999991234@s.whatsapp.net', fromMe: true },
        receipt: { userJid: '5511999991234@s.whatsapp.net', readTimestamp: 1730000000 }
      }
    ]
  });
  assert.equal(messages.get(sent.id)?.status, 'read');
  assert.ok(messages.get(sent.id)?.readAt);

  // Stale DELIVERY_ACK must NOT downgrade read -> delivered
  await mockSock.emitBatch({
    'messages.update': [
      {
        key: { id: 'wa-100', remoteJid: '5511999991234@s.whatsapp.net', fromMe: true },
        update: { status: WAMessageStatus.DELIVERY_ACK }
      }
    ]
  });
  assert.equal(messages.get(sent.id)?.status, 'read');
  assert.equal(shouldTransitionMessageStatus('read', 'delivered'), false);

  // 2. Early receipt arriving BEFORE sendMessage resolves must be buffered & applied
  mockSock.sendImpl = async (jid) => {
    await mockSock.emitBatch({
      'messages.update': [
        {
          key: { id: 'wa-early', remoteJid: jid, fromMe: true },
          update: { status: WAMessageStatus.DELIVERY_ACK }
        }
      ]
    });
    return {
      key: { id: 'wa-early', remoteJid: jid, fromMe: true },
      message: { conversation: 'early receipt msg' }
    };
  };

  const earlySent = await provider.sendMessage({
    instanceId: 'inst-m',
    to: '5511999995555',
    type: 'text',
    text: 'early receipt msg'
  });
  assert.equal(earlySent.status, 'delivered');
});

test('Messaging: distinguishes failed vs delivery_unknown (no auto-retry) and processes inbound notify upserts', async (t) => {
  const authDir = makeTempDir(t);
  const { messages, outboundStore, providerMessageStore } = createInMemoryStores();
  const mockSock = new MessagingMockSocket();
  const inboundEvents: WhatsAppInboundMessageEvent[] = [];

  const provider = new WhatsAppProvider({
    authDir,
    outboundStore,
    providerMessageStore,
    connectionOptions: {
      socketFactory: () => mockSock
    }
  });
  t.after(() => provider.stop());
  provider.on('message.inbound', (ev) => inboundEvents.push(ev));

  await provider.connect('inst-e');
  await mockSock.emitBatch({
    'creds.update': { me: mockSock.user, registered: true } as any,
    'connection.update': { connection: 'open' }
  });

  // Pre-send deterministic failure -> failed
  mockSock.sendCalls = 0;
  mockSock.sendImpl = async () => {
    throw new Error('No Signal sessions for recipient');
  };
  await assert.rejects(() =>
    provider.sendMessage({
      instanceId: 'inst-e',
      to: '5511977776666',
      type: 'text',
      text: 'msg fail'
    })
  );
  const failedRecord = Array.from(messages.values()).find((m) => m.content === 'msg fail');
  assert.equal(failedRecord?.status, 'failed');
  assert.equal(mockSock.sendCalls, 1);

  // Ambiguous transport timeout -> delivery_unknown with ZERO automatic retries
  mockSock.sendCalls = 0;
  mockSock.sendImpl = async () => {
    throw new Error('Timed Out waiting for response');
  };
  await assert.rejects(() =>
    provider.sendMessage({
      instanceId: 'inst-e',
      to: '5511977776666',
      type: 'text',
      text: 'msg timeout'
    })
  );
  const unknownRecord = Array.from(messages.values()).find((m) => m.content === 'msg timeout');
  assert.equal(unknownRecord?.status, 'delivery_unknown');
  assert.equal(mockSock.sendCalls, 1, 'must never auto-retry delivery_unknown');

  // Inbound notify upsert preserves LID and ignores append history sync
  await mockSock.emitBatch({
    'messages.upsert': {
      type: 'append',
      messages: [
        {
          key: { id: 'hist-1', remoteJid: '5511900000000@s.whatsapp.net', fromMe: false },
          message: { conversation: 'history should be ignored' }
        }
      ]
    }
  });
  assert.equal(inboundEvents.length, 0);

  await mockSock.emitBatch({
    'messages.upsert': {
      type: 'notify',
      messages: [
        {
          key: { id: 'in-1', remoteJid: '88776655443322@lid', fromMe: false },
          pushName: 'Cliente LID',
          messageTimestamp: 1730000100,
          message: {
            buttonsResponseMessage: {
              selectedButtonId: 'btn-1',
              selectedDisplayText: 'Quero orçamento'
            }
          }
        }
      ]
    }
  });

  assert.equal(inboundEvents.length, 1);
  assert.equal(inboundEvents[0].chatJid, '88776655443322@lid');
  assert.equal(inboundEvents[0].displayPhone, 'LID:88776655443322');
  assert.equal(inboundEvents[0].content, 'Quero orçamento');
});
