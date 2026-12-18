import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { proto, type AnyMessageContent, type BaileysEventMap, type WAMessage } from '@whiskeysockets/baileys';
import { shouldTransitionMessageStatus } from './delivery-tracker';
import { InstanceNotConnectedError } from './message-service';
import type {
  BaileysSocketAdapter,
  OutboundMessageRecordStore,
  ProviderMessagePersistence,
  WhatsAppInboundMessageEvent
} from './types';
import { WhatsAppProvider } from './whatsapp-provider';
import type { ChatMessage } from '../../types';

class MessagingMockSocket {
  private readonly emitter = new EventEmitter();
  user = { id: '5511999990001@s.whatsapp.net', name: 'Atendimento' };
  ws = { isOpen: true };
  sentPayloads: Array<{ jid: string; content: AnyMessageContent }> = [];
  nextSendHandler?: (jid: string, content: AnyMessageContent) => Promise<WAMessage | undefined>;

  readonly ev = {
    process: (handler: (events: Partial<BaileysEventMap>) => Promise<void> | void) => {
      const fn = (events: Partial<BaileysEventMap>) => void handler(events);
      this.emitter.on('baileys', fn);
      return () => this.emitter.off('baileys', fn);
    }
  };

  async emitBaileys(events: Partial<BaileysEventMap>): Promise<void> {
    const listeners = this.emitter.listeners('baileys') as Array<
      (events: Partial<BaileysEventMap>) => unknown
    >;
    for (const listener of listeners) {
      await listener(events);
    }
  }

  async requestPairingCode(): Promise<string> {
    return '0000-0000';
  }

  async sendMessage(jid: string, content: AnyMessageContent): Promise<WAMessage | undefined> {
    this.sentPayloads.push({ jid, content });
    if (this.nextSendHandler) {
      return this.nextSendHandler(jid, content);
    }
    return {
      key: { id: `wa_${this.sentPayloads.length}`, remoteJid: jid, fromMe: true },
      message: { conversation: typeof (content as { text?: string }).text === 'string' ? (content as { text: string }).text : '' }
    };
  }

  async logout(): Promise<void> {}
  end(): void {}
}

function createMemoryStores() {
  const messages: ChatMessage[] = [];
  const rawMessages = new Map<string, { fromMe: boolean; rawMessage: proto.IMessage }>();

  const outboundStore: OutboundMessageRecordStore = {
    createPendingMessage: (input) => {
      const msg: ChatMessage = {
        id: input.id,
        conversationId: 'conv-1',
        instanceId: input.instanceId,
        fromMe: true,
        senderPhone: 'me',
        type: input.type,
        content: input.content,
        mediaUrl: input.mediaUrl,
        fileName: input.fileName,
        status: 'pending',
        providerJid: input.providerJid,
        interactiveData: input.interactiveData,
        productData: input.productData,
        campaignId: input.campaignId,
        timestamp: new Date().toISOString()
      };
      messages.push(msg);
      return msg;
    },
    updateMessageById: (id, updates) => {
      const idx = messages.findIndex((m) => m.id === id);
      if (idx === -1) return null;
      messages[idx] = { ...messages[idx], ...updates };
      return messages[idx];
    },
    updateMessageByProviderKey: (params) => {
      const jids = new Set([params.providerJid, ...(params.alternativeJids ?? [])].filter(Boolean));
      const idx = messages.findIndex(
        (m) =>
          m.instanceId === params.instanceId &&
          m.providerMessageId === params.providerMessageId &&
          (jids.size === 0 || !m.providerJid || jids.has(m.providerJid))
      );
      if (idx === -1) return null;
      messages[idx] = { ...messages[idx], ...params.updates };
      return messages[idx];
    },
    findMessageByProviderKey: (params) => {
      const jids = new Set([params.providerJid, ...(params.alternativeJids ?? [])].filter(Boolean));
      return (
        messages.find(
          (m) =>
            m.instanceId === params.instanceId &&
            m.providerMessageId === params.providerMessageId &&
            (jids.size === 0 || !m.providerJid || jids.has(m.providerJid))
        ) ?? null
      );
    }
  };

  const providerMessageStore: ProviderMessagePersistence = {
    saveProviderMessage: (params) => {
      rawMessages.set(`${params.instanceId}:${params.providerMessageId}:${params.fromMe}`, {
        fromMe: params.fromMe,
        rawMessage: params.rawMessage
      });
    },
    getProviderMessage: (instanceId, key) => {
      if (!key.id) return undefined;
      const hit = rawMessages.get(`${instanceId}:${key.id}:${Boolean(key.fromMe)}`);
      return hit?.rawMessage;
    }
  };

  return { messages, outboundStore, providerMessageStore };
}

const tempDirs: string[] = [];
function makeAuthDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-msg-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Messaging, receipts e inbound events (Baileys v7.2.2)', () => {
  it('enforces monotonic delivery status transitions', () => {
    assert.equal(shouldTransitionMessageStatus('pending', 'sent'), true);
    assert.equal(shouldTransitionMessageStatus('sent', 'delivered'), true);
    assert.equal(shouldTransitionMessageStatus('delivered', 'read'), true);
    assert.equal(shouldTransitionMessageStatus('read', 'delivered'), false);
    assert.equal(shouldTransitionMessageStatus('delivered', 'sent'), false);
    assert.equal(shouldTransitionMessageStatus('sent', 'failed'), false);
  });

  it('envia mensagem, correlaciona recibos antecipados e armazena rawMessage para retry getMessage', async () => {
    const stores = createMemoryStores();
    const sock = new MessagingMockSocket();
    let capturedGetMessage!: (key: { id?: string | null; fromMe?: boolean | null }) => Promise<proto.IMessage | undefined>;

    const provider = new WhatsAppProvider({
      authDir: makeAuthDir(),
      outboundStore: stores.outboundStore,
      providerMessageStore: stores.providerMessageStore,
      connectionOptions: {
        socketFactory: (params) => {
          capturedGetMessage = params.getMessage;
          return sock as unknown as BaileysSocketAdapter;
        }
      }
    });

    await assert.rejects(
      () => provider.sendMessage({ instanceId: 'inst-msg', to: '5511999998888', type: 'text', text: 'Oi' }),
      InstanceNotConnectedError
    );

    await provider.connect('inst-msg');
    await sock.emitBaileys({ 'connection.update': { connection: 'open' } });

    // Simula recibo chegando antes do resolve de sendMessage
    sock.nextSendHandler = async (jid) => {
      await sock.emitBaileys({
        'messages.update': [
          {
            key: { id: 'wa_early_1', remoteJid: jid, fromMe: true },
            update: { status: proto.WebMessageInfo.Status.DELIVERY_ACK }
          }
        ]
      });
      return {
        key: { id: 'wa_early_1', remoteJid: jid, fromMe: true },
        message: { conversation: 'Olá cliente' }
      };
    };

    const result = await provider.sendMessage({
      instanceId: 'inst-msg',
      to: '+55 11 99999-8888',
      type: 'text',
      text: 'Olá cliente'
    });

    assert.equal(result.message.status, 'delivered');
    assert.equal(result.providerMessageId, 'wa_early_1');

    // Agora chega READ via message-receipt.update
    await sock.emitBaileys({
      'message-receipt.update': [
        {
          key: { id: 'wa_early_1', remoteJid: '5511999998888@s.whatsapp.net', fromMe: true },
          receipt: {
            userJid: '5511999998888@s.whatsapp.net',
            readTimestamp: Math.floor(Date.now() / 1000)
          }
        }
      ]
    });

    assert.equal(stores.messages[0].status, 'read');
    assert.ok(stores.messages[0].readAt);

    // getMessage retorna rawMessage apenas com fromMe coerente
    const foundOut = await capturedGetMessage({ id: 'wa_early_1', fromMe: true });
    assert.equal(foundOut?.conversation, 'Olá cliente');
    const wrongDirection = await capturedGetMessage({ id: 'wa_early_1', fromMe: false });
    assert.equal(wrongDirection, undefined);

    await provider.stop();
  });

  it('marca delivery_unknown em timeout de transporte sem tentar reenviar duplicado', async () => {
    const stores = createMemoryStores();
    const sock = new MessagingMockSocket();
    const provider = new WhatsAppProvider({
      authDir: makeAuthDir(),
      outboundStore: stores.outboundStore,
      providerMessageStore: stores.providerMessageStore,
      connectionOptions: { socketFactory: () => sock as unknown as BaileysSocketAdapter }
    });

    await provider.connect('inst-timeout');
    await sock.emitBaileys({ 'connection.update': { connection: 'open' } });

    sock.nextSendHandler = async () => {
      throw Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' });
    };

    await assert.rejects(() =>
      provider.sendMessage({
        instanceId: 'inst-timeout',
        to: '5511988881111',
        type: 'text',
        text: 'Teste sem duplicidade'
      })
    );

    assert.equal(sock.sentPayloads.length, 1);
    assert.equal(stores.messages[0].status, 'delivery_unknown');
    await provider.stop();
  });

  it('processa notify inbound + ephemeral + history lidPnMappings e ignora append/status', async () => {
    const stores = createMemoryStores();
    const sock = new MessagingMockSocket();
    const inboundList: WhatsAppInboundMessageEvent[] = [];

    const provider = new WhatsAppProvider({
      authDir: makeAuthDir(),
      outboundStore: stores.outboundStore,
      providerMessageStore: stores.providerMessageStore,
      connectionOptions: { socketFactory: () => sock as unknown as BaileysSocketAdapter }
    });
    provider.on('message.inbound', (evt) => inboundList.push(evt));

    await provider.connect('inst-in');
    await sock.emitBaileys({ 'connection.update': { connection: 'open' } });

    await sock.emitBaileys({
      'messaging-history.set': {
        chats: [],
        contacts: [],
        messages: [],
        lidPnMappings: [{ lid: '555666777@lid', pn: '5511955554444@s.whatsapp.net' }]
      }
    });

    // append deve ser ignorado no inbox
    await sock.emitBaileys({
      'messages.upsert': {
        type: 'append',
        messages: [
          {
            key: { id: 'hist-1', remoteJid: '5511955554444@s.whatsapp.net', fromMe: false },
            message: { conversation: 'Histórico antigo' }
          }
        ]
      }
    });
    assert.equal(inboundList.length, 0);

    // notify efêmero usando @lid já aprendido via history
    await sock.emitBaileys({
      'messages.upsert': {
        type: 'notify',
        messages: [
          {
            key: { id: 'live-1', remoteJid: '555666777@lid', fromMe: false },
            pushName: 'Maria',
            message: {
              ephemeralMessage: {
                message: {
                  conversation: 'Quero comprar agora'
                }
              }
            }
          },
          {
            key: { id: 'status-1', remoteJid: 'status@broadcast', fromMe: false },
            message: { conversation: 'Status ignorado' }
          }
        ]
      }
    });

    assert.equal(inboundList.length, 1);
    assert.equal(inboundList[0].chatJid, '5511955554444@s.whatsapp.net');
    assert.equal(inboundList[0].senderPhone, '5511955554444');
    assert.equal(inboundList[0].content, 'Quero comprar agora');
    await provider.stop();
  });
});
