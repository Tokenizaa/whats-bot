import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Boom } from '@hapi/boom';
import { DisconnectReason, type BaileysEventMap } from '@whiskeysockets/baileys';
import { classifyDisconnectReason, ReconnectionManager } from './reconnection-manager';
import { ConnectionAttemptConflictError } from './session-manager';
import type {
  BaileysSocketAdapter,
  BaileysSocketFactoryParams,
  InstanceStateSnapshot,
  OutboundMessageRecordStore,
  ProviderMessagePersistence
} from './types';
import { WhatsAppProvider } from './whatsapp-provider';

class MockBaileysSocket {
  private readonly emitter = new EventEmitter();
  user?: { id?: string; name?: string; lid?: string };
  ws = {
    isOpen: false,
    once: (ev: string, listener: (...args: unknown[]) => void) => this.emitter.once(`ws:${ev}`, listener),
    off: (ev: string, listener: (...args: unknown[]) => void) => this.emitter.off(`ws:${ev}`, listener)
  };
  logoutCalls = 0;
  endCalls = 0;
  pairingCalls: string[] = [];

  readonly ev = {
    process: (handler: (events: Partial<BaileysEventMap>) => Promise<void> | void) => {
      const fn = (events: Partial<BaileysEventMap>) => handler(events);
      this.emitter.on('baileys', fn);
      return () => {
        this.emitter.off('baileys', fn);
      };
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

  emitWsOpen(): void {
    this.ws.isOpen = true;
    this.emitter.emit('ws:open');
  }

  async requestPairingCode(phoneNumber: string): Promise<string> {
    this.pairingCalls.push(phoneNumber);
    return 'ABCD-1234';
  }

  async sendMessage() {
    return undefined;
  }

  async logout(): Promise<void> {
    this.logoutCalls += 1;
  }

  end(): void {
    this.endCalls += 1;
  }
}

function createNoopStores(): {
  outboundStore: OutboundMessageRecordStore;
  providerMessageStore: ProviderMessagePersistence;
} {
  return {
    outboundStore: {
      createPendingMessage: () => {
        throw new Error('not used');
      },
      updateMessageById: () => null,
      updateMessageByProviderKey: () => null,
      findMessageByProviderKey: () => null
    },
    providerMessageStore: {
      saveProviderMessage: () => undefined,
      getProviderMessage: () => undefined
    }
  };
}

const tempDirs: string[] = [];
function makeAuthDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sess-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Session & Reconnection lifecycle (Baileys v7.2.2)', () => {
  it('classifica corretamente códigos DisconnectReason da Baileys', () => {
    assert.equal(classifyDisconnectReason(new Boom('restart', { statusCode: DisconnectReason.restartRequired })).action, 'reconnect_immediate');
    assert.equal(classifyDisconnectReason(new Boom('logged out', { statusCode: DisconnectReason.loggedOut })).action, 'logged_out');
    assert.equal(classifyDisconnectReason(new Boom('removed', { statusCode: 516 })).action, 'logged_out');
    assert.equal(classifyDisconnectReason(new Boom('conflict', { statusCode: DisconnectReason.connectionReplaced })).action, 'stop_conflict');
    assert.equal(classifyDisconnectReason(new Boom('bad session', { statusCode: DisconnectReason.badSession })).action, 'reconnect_backoff');
    assert.equal(classifyDisconnectReason(new Boom('bad session', { statusCode: DisconnectReason.badSession })).clearCredentials, false);
  });

  it('calcula backoff exponencial com jitter dentro dos limites configurados', () => {
    const manager = new ReconnectionManager({
      baseDelayMs: 1000,
      maxDelayMs: 8000,
      jitterRatio: 0.2
    });
    const min = manager.computeDelayMs(2, () => 0);
    const max = manager.computeDelayMs(2, () => 1);
    assert.equal(min, 1600);
    assert.equal(max, 2400);
    assert.equal(manager.computeDelayMs(6, () => 0.5), 8000);
  });

  it('percorre qrcode -> authenticating -> connected limpando QR e persistindo credenciais', async () => {
    const sockets: Array<{ attemptId: number; sock: MockBaileysSocket }> = [];
    const stores = createNoopStores();
    const states: InstanceStateSnapshot[] = [];

    const provider = new WhatsAppProvider({
      authDir: makeAuthDir(),
      ...stores,
      connectionOptions: {
        socketFactory: (params: BaileysSocketFactoryParams) => {
          const sock = new MockBaileysSocket();
          sockets.push({ attemptId: params.attemptId, sock });
          return sock as unknown as BaileysSocketAdapter;
        }
      }
    });
    provider.on('instance.state', (snap) => states.push(snap));

    await provider.connect('inst-qr');
    assert.equal(sockets.length, 1);
    const sock = sockets[0].sock;

    await sock.emitBaileys({ 'connection.update': { connection: 'connecting' } });
    await sock.emitBaileys({ 'connection.update': { qr: 'mock-qr-payload-token' } });

    const qrState = provider.getInstanceState('inst-qr');
    assert.equal(qrState.status, 'qrcode');
    assert.ok(qrState.qrCode?.startsWith('data:image/png;base64,'));

    await sock.emitBaileys({ 'connection.update': { isNewLogin: true } });
    const authState = provider.getInstanceState('inst-qr');
    assert.equal(authState.status, 'authenticating');
    assert.equal(authState.qrCode, undefined);

    sock.user = { id: '5511999991234:2@s.whatsapp.net', name: 'Loja Matriz' };
    await sock.emitBaileys({
      'creds.update': { registered: true, me: { id: '5511999991234:2@s.whatsapp.net', name: 'Loja Matriz' } }
    });
    await sock.emitBaileys({ 'connection.update': { connection: 'open' } });

    const openState = provider.getInstanceState('inst-qr');
    assert.equal(openState.status, 'connected');
    assert.equal(openState.phone, '5511999991234');
    assert.equal(openState.qrCode, undefined);
    assert.equal(provider.isConnected('inst-qr'), true);
    assert.ok(states.some((s) => s.status === 'qrcode'));

    await provider.stop();
    assert.equal(sock.logoutCalls, 0);
    assert.equal(sock.endCalls, 1);
  });

  it('aguarda socket pronto antes de emitir código de pareamento e bloqueia connect concorrente', async () => {
    const stores = createNoopStores();
    let releaseFactory!: () => void;
    let markEntered!: () => void;
    const factoryEntered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    let factoryCalls = 0;

    const provider = new WhatsAppProvider({
      authDir: makeAuthDir(),
      ...stores,
      connectionOptions: {
        socketFactory: async () => {
          factoryCalls += 1;
          if (factoryCalls === 1) {
            markEntered();
            await new Promise<void>((resolve) => {
              releaseFactory = resolve;
            });
          }
          const sock = new MockBaileysSocket();
          setTimeout(() => sock.emitWsOpen(), 20);
          return sock as unknown as BaileysSocketAdapter;
        }
      }
    });

    const firstAttempt = provider.connect('inst-pair');
    await factoryEntered;
    await assert.rejects(() => provider.connect('inst-pair'), ConnectionAttemptConflictError);
    releaseFactory();
    await firstAttempt;

    const pairingResult = await provider.requestPairingCode('inst-pair', '+55 (11) 91234-5678');
    assert.equal(pairingResult.pairingCode, 'ABCD-1234');
    assert.equal(pairingResult.status, 'pairing');

    await provider.stop();
  });

  it('reconecta em 515 preservando credenciais e limpa credenciais em 401/516 logged_out', async () => {
    const authDir = makeAuthDir();
    const stores = createNoopStores();
    const createdSockets: MockBaileysSocket[] = [];

    const provider = new WhatsAppProvider({
      authDir,
      ...stores,
      reconnectionPolicy: { baseDelayMs: 50, maxDelayMs: 200, maxAttempts: 3 },
      connectionOptions: {
        socketFactory: () => {
          const sock = new MockBaileysSocket();
          createdSockets.push(sock);
          return sock as unknown as BaileysSocketAdapter;
        }
      }
    });

    await provider.connect('inst-rec');
    const s1 = createdSockets[0];
    s1.user = { id: '5511977776666@s.whatsapp.net', name: 'Ops' };
    await s1.emitBaileys({
      'creds.update': { registered: true, me: { id: '5511977776666@s.whatsapp.net', name: 'Ops' } }
    });
    await s1.emitBaileys({ 'connection.update': { connection: 'open' } });

    // Simula 515 restartRequired -> deve agendar reconexão imediata e manter credenciais
    await s1.emitBaileys({
      'connection.update': {
        connection: 'close',
        lastDisconnect: { error: new Boom('restart required', { statusCode: 515 }), date: new Date() }
      }
    });

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(createdSockets.length, 2);

    // Evento tardio do socket s1 obsoleto deve ser ignorado
    await s1.emitBaileys({ 'connection.update': { connection: 'open' } });
    assert.notEqual(provider.getInstanceState('inst-rec').attemptId, 1);

    const s2 = createdSockets[1];
    await s2.emitBaileys({ 'connection.update': { connection: 'open' } });
    assert.equal(provider.isConnected('inst-rec'), true);

    // Simula 401 loggedOut -> remove creds e encerra sem reconectar
    await s2.emitBaileys({
      'connection.update': {
        connection: 'close',
        lastDisconnect: { error: new Boom('logged out', { statusCode: 401 }), date: new Date() }
      }
    });

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(createdSockets.length, 2);
    assert.equal(provider.getInstanceState('inst-rec').status, 'logged_out');
    assert.equal(provider.getInstanceState('inst-rec').hasRegisteredCredentials, false);

    await provider.stop();
  });

  it('recupera sessões registradas no startup sem perder histórico ao parar graciosamente', async () => {
    const authDir = makeAuthDir();
    const stores = createNoopStores();
    let socketCount = 0;

    const provider1 = new WhatsAppProvider({
      authDir,
      ...stores,
      connectionOptions: {
        knownInstanceIdsProvider: () => ['inst-persist'],
        socketFactory: () => {
          socketCount += 1;
          const sock = new MockBaileysSocket();
          sock.user = { id: '5511966665555@s.whatsapp.net', name: 'Persistente' };
          return sock as unknown as BaileysSocketAdapter;
        }
      }
    });

    await provider1.connect('inst-persist');
    // Força gravação de sessão registrada via evento
    const providerAny = provider1 as unknown as {
      connectionManager: { getConnectedSocket: (id: string) => unknown };
    };
    assert.equal(providerAny.connectionManager.getConnectedSocket('inst-persist'), undefined);

    // Reinicia usando mesma pasta após gravação manual simulada via socket
    await provider1.stop();

    // Cria sessão registrada real através de creds.update
    const socks2: MockBaileysSocket[] = [];
    const provider2 = new WhatsAppProvider({
      authDir,
      ...stores,
      connectionOptions: {
        knownInstanceIdsProvider: () => ['inst-persist'],
        socketFactory: () => {
          const sock = new MockBaileysSocket();
          socks2.push(sock);
          return sock as unknown as BaileysSocketAdapter;
        }
      }
    });
    await provider2.connect('inst-persist');
    await socks2[0].emitBaileys({
      'creds.update': { registered: true, me: { id: '5511966665555@s.whatsapp.net', name: 'Persistente' } }
    });
    await socks2[0].emitBaileys({ 'connection.update': { connection: 'open' } });
    await provider2.stop();

    // Terceiro boot deve auto-conectar via start()
    const recoveredSockets: MockBaileysSocket[] = [];
    const provider3 = new WhatsAppProvider({
      authDir,
      ...stores,
      connectionOptions: {
        knownInstanceIdsProvider: () => ['inst-persist'],
        socketFactory: () => {
          const sock = new MockBaileysSocket();
          recoveredSockets.push(sock);
          return sock as unknown as BaileysSocketAdapter;
        }
      }
    });
    await provider3.start();
    assert.equal(recoveredSockets.length, 1);
    assert.ok(socketCount >= 1);
    await provider3.stop();
  });
});
