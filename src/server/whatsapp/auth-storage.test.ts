import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';
import { AuthStorage, CorruptAuthStateError, InvalidInstanceIdError } from './auth-storage';
import { createBaileysLogger, WhatsAppObservability } from './observability';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-auth-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('AuthStorage (Baileys SQLite auth)', () => {
  it('rejeita identificadores com path traversal ou caracteres inseguros', () => {
    const storage = new AuthStorage(createTempDir());
    assert.throws(() => storage.getAuthDbPath('../evil'), InvalidInstanceIdError);
    assert.throws(() => storage.getAuthDbPath('a/b'), InvalidInstanceIdError);
    assert.throws(() => storage.getAuthDbPath('x'), InvalidInstanceIdError);
    assert.doesNotThrow(() => storage.getAuthDbPath('inst_vendas-01'));
  });

  it('persiste creds e chaves Signal message-secret entre reaberturas isoladas por instância', async () => {
    const baseDir = createTempDir();
    const storage = new AuthStorage(baseDir);
    const logger = createBaileysLogger(new WhatsAppObservability(), 'inst-alpha');

    const handle = await storage.openInstanceAuth('inst-alpha', logger);
    assert.equal(storage.hasRegisteredSession('inst-alpha'), false);

    // Simula creds temporárias durante requestPairingCode (registered === false)
    handle.state.creds.me = { id: '5511999998888@s.whatsapp.net', name: '~' };
    handle.state.creds.registered = false;
    await handle.saveCreds();
    assert.equal(storage.hasRegisteredSession('inst-alpha'), false);

    // Simula conclusão real de registro e gravação de message-secret
    handle.state.creds.registered = true;
    handle.state.creds.me = { id: '5511999998888:1@s.whatsapp.net', name: 'Comercial' };
    await handle.saveCreds();

    const secretBytes = new Uint8Array([1, 2, 3, 4, 5, 6]);
    await handle.state.keys.set({
      'message-secret': {
        'msg-secret-1': { secret: secretBytes, timestampS: 1700000000 }
      }
    });
    await handle.close();

    assert.equal(storage.hasRegisteredSession('inst-alpha'), true);
    assert.equal(storage.hasRegisteredSession('inst-beta'), false);
    assert.deepEqual(storage.listStoredInstanceIds(), ['inst-alpha']);

    const reopened = await storage.openInstanceAuth('inst-alpha', logger);
    try {
      assert.equal(reopened.state.creds.registered, true);
      assert.equal(reopened.state.creds.me?.id, '5511999998888:1@s.whatsapp.net');
      const loadedSecrets = await reopened.state.keys.get('message-secret', ['msg-secret-1']);
      assert.deepEqual(Array.from(loadedSecrets['msg-secret-1']?.secret ?? []), [1, 2, 3, 4, 5, 6]);
    } finally {
      await reopened.close();
    }
  });

  it('detecta JSON corrompido sem apagar silenciosamente os arquivos de sessão', async () => {
    const baseDir = createTempDir();
    const storage = new AuthStorage(baseDir);
    const logger = createBaileysLogger(new WhatsAppObservability(), 'inst-corrupt');

    const handle = await storage.openInstanceAuth('inst-corrupt', logger);
    await handle.saveCreds();
    const dbPath = handle.dbPath;
    await handle.close();

    const rawDb = new DatabaseSync(dbPath);
    rawDb.prepare("UPDATE creds SET value = '{invalid-json' WHERE key = '__creds__'").run();
    rawDb.close();

    assert.throws(() => storage.probeStoredAuthIntegrity('inst-corrupt'), CorruptAuthStateError);
    assert.equal(fs.existsSync(dbPath), true);
  });

  it('limpa credenciais apenas da instância solicitada em clearInstanceAuth', async () => {
    const baseDir = createTempDir();
    const storage = new AuthStorage(baseDir);
    const loggerA = createBaileysLogger(new WhatsAppObservability(), 'inst-a');
    const loggerB = createBaileysLogger(new WhatsAppObservability(), 'inst-b');

    const a = await storage.openInstanceAuth('inst-a', loggerA);
    a.state.creds.registered = true;
    a.state.creds.me = { id: '5511111111111@s.whatsapp.net', name: 'A' };
    await a.saveCreds();
    await a.close();

    const b = await storage.openInstanceAuth('inst-b', loggerB);
    b.state.creds.registered = true;
    b.state.creds.me = { id: '5511222222222@s.whatsapp.net', name: 'B' };
    await b.saveCreds();
    await b.close();

    await storage.clearInstanceAuth('inst-a');
    assert.equal(storage.hasRegisteredSession('inst-a'), false);
    assert.equal(storage.hasRegisteredSession('inst-b'), true);
  });
});
