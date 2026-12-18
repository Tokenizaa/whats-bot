import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import {
  makeCacheableSignalKeyStore,
  useSqliteAuthState,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
  type SignalKeyStore
} from '@whiskeysockets/baileys';
import type { BaileysLogger } from './types';

const INSTANCE_ID_PATTERN = /^[a-zA-Z0-9_-]{2,80}$/;

export class InvalidInstanceIdError extends Error {
  constructor(instanceId: string) {
    super(`Identificador de instância inválido ou inseguro: "${instanceId}".`);
    this.name = 'InvalidInstanceIdError';
  }
}

export class CorruptAuthStateError extends Error {
  constructor(instanceId: string, reason: string) {
    super(`Estado de autenticação corrompido para "${instanceId}": ${reason}`);
    this.name = 'CorruptAuthStateError';
  }
}

export interface InstanceAuthHandle {
  instanceId: string;
  dbPath: string;
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  close: () => Promise<void>;
}

class AsyncWriteQueue {
  private chain: Promise<void> = Promise.resolve();

  enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    const next = this.chain.then(() => task(), () => task());
    this.chain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  drain(): Promise<void> {
    return this.chain;
  }
}

export class AuthStorage {
  private readonly baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = path.resolve(
      baseDir || process.env.WA_AUTH_DIR || path.join(process.cwd(), 'data', 'whatsapp-auth')
    );
  }

  getBaseDir(): string {
    return this.baseDir;
  }

  validateInstanceId(instanceId: string): string {
    if (
      typeof instanceId !== 'string' ||
      !INSTANCE_ID_PATTERN.test(instanceId) ||
      instanceId.includes('..') ||
      instanceId.includes('/') ||
      instanceId.includes('\\')
    ) {
      throw new InvalidInstanceIdError(String(instanceId));
    }
    return instanceId;
  }

  getInstanceDir(instanceId: string): string {
    const validId = this.validateInstanceId(instanceId);
    const resolvedBase = path.resolve(this.baseDir);
    const resolvedDir = path.resolve(resolvedBase, validId);
    if (!resolvedDir.startsWith(`${resolvedBase}${path.sep}`)) {
      throw new InvalidInstanceIdError(instanceId);
    }
    return resolvedDir;
  }

  getAuthDbPath(instanceId: string): string {
    return path.join(this.getInstanceDir(instanceId), 'auth.sqlite');
  }

  probeStoredAuthIntegrity(instanceId: string): void {
    const dbPath = this.getAuthDbPath(instanceId);
    if (!fs.existsSync(dbPath)) {
      return;
    }

    let handle: DatabaseSync | undefined;
    try {
      handle = new DatabaseSync(dbPath, { readOnly: true });
      const tables = handle
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('creds', 'signal_keys')")
        .all() as Array<{ name: string }>;

      const names = new Set(tables.map((t) => t.name));
      if (!names.has('creds') || !names.has('signal_keys')) {
        throw new CorruptAuthStateError(instanceId, 'tabelas obrigatórias ausentes em auth.sqlite');
      }

      const credsRow = handle
        .prepare("SELECT value FROM creds WHERE key = '__creds__'")
        .get() as { value?: string } | undefined;

      if (credsRow?.value !== undefined) {
        try {
          JSON.parse(credsRow.value);
        } catch {
          throw new CorruptAuthStateError(instanceId, 'JSON inválido na tabela creds');
        }
      }

      const keyRows = handle
        .prepare('SELECT type, id, value FROM signal_keys')
        .all() as Array<{ type: string; id: string; value: string }>;

      for (const row of keyRows) {
        try {
          JSON.parse(row.value);
        } catch {
          throw new CorruptAuthStateError(
            instanceId,
            `JSON inválido em signal_keys (${row.type}:${row.id})`
          );
        }
      }
    } catch (err) {
      if (err instanceof CorruptAuthStateError) {
        throw err;
      }
      throw new CorruptAuthStateError(
        instanceId,
        err instanceof Error ? err.message : 'erro ao inspecionar auth.sqlite'
      );
    } finally {
      try {
        handle?.close();
      } catch {
        // Ignore close failure on broken file.
      }
    }
  }

  hasRegisteredSession(instanceId: string): boolean {
    const dbPath = this.getAuthDbPath(instanceId);
    if (!fs.existsSync(dbPath)) {
      return false;
    }

    this.probeStoredAuthIntegrity(instanceId);

    let handle: DatabaseSync | undefined;
    try {
      handle = new DatabaseSync(dbPath, { readOnly: true });
      const row = handle
        .prepare("SELECT value FROM creds WHERE key = '__creds__'")
        .get() as { value?: string } | undefined;

      if (!row?.value) {
        return false;
      }

      const parsed = JSON.parse(row.value) as {
        registered?: boolean;
        me?: { id?: string };
      };

      // Baileys requestPairingCode() temporarily assigns creds.me while registered === false.
      // Only consider a session registered once WhatsApp completed pairing/registration.
      return Boolean(parsed?.registered === true && parsed?.me?.id);
    } finally {
      try {
        handle?.close();
      } catch {
        // Ignore close failure.
      }
    }
  }

  async openInstanceAuth(
    instanceId: string,
    logger: BaileysLogger
  ): Promise<InstanceAuthHandle> {
    const validId = this.validateInstanceId(instanceId);
    const instanceDir = this.getInstanceDir(validId);
    fs.mkdirSync(instanceDir, { recursive: true });

    const dbPath = this.getAuthDbPath(validId);
    this.probeStoredAuthIntegrity(validId);

    const rawAuth = await useSqliteAuthState({ dbPath });
    const writeQueue = new AsyncWriteQueue();

    const rawKeys = rawAuth.state.keys;
    const serializedKeys: SignalKeyStore = {
      get: <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) =>
        writeQueue.enqueue(() => rawKeys.get(type, ids)),
      set: (data: SignalDataSet) => writeQueue.enqueue(() => rawKeys.set(data)),
      clear: rawKeys.clear
        ? () => writeQueue.enqueue(() => rawKeys.clear!())
        : undefined,
      list: rawKeys.list
        ? async function* <T extends keyof SignalDataTypeMap>(type: T) {
            const iterable = await writeQueue.enqueue(() => rawKeys.list!(type));
            for await (const entry of iterable) {
              yield entry;
            }
          }
        : undefined,
      listIds: rawKeys.listIds
        ? async function* <T extends keyof SignalDataTypeMap>(type: T) {
            const iterable = await writeQueue.enqueue(() => rawKeys.listIds!(type));
            for await (const id of iterable) {
              yield id;
            }
          }
        : undefined
    };

    const cachedKeys = makeCacheableSignalKeyStore(serializedKeys, logger);

    const state: AuthenticationState = {
      creds: rawAuth.state.creds,
      keys: cachedKeys
    };

    let closed = false;

    const saveCreds = () =>
      writeQueue.enqueue(async () => {
        if (closed) return;
        await rawAuth.saveCreds();
      });

    const close = async () => {
      if (closed) return;
      closed = true;
      await writeQueue.drain();
      rawAuth.close();
    };

    return {
      instanceId: validId,
      dbPath,
      state,
      saveCreds,
      close
    };
  }

  async clearInstanceAuth(instanceId: string): Promise<void> {
    const instanceDir = this.getInstanceDir(instanceId);
    const dbPath = this.getAuthDbPath(instanceId);
    const files = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`];

    for (const file of files) {
      if (fs.existsSync(file)) {
        fs.rmSync(file, { force: true });
      }
    }

    if (fs.existsSync(instanceDir)) {
      const remaining = fs.readdirSync(instanceDir);
      if (remaining.length === 0) {
        fs.rmdirSync(instanceDir);
      }
    }
  }

  listStoredInstanceIds(): string[] {
    if (!fs.existsSync(this.baseDir)) {
      return [];
    }

    const entries = fs.readdirSync(this.baseDir, { withFileTypes: true });
    const ids: string[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const validId = this.validateInstanceId(entry.name);
        if (fs.existsSync(this.getAuthDbPath(validId))) {
          ids.push(validId);
        }
      } catch {
        // Skip invalid directories outside the strict instanceId pattern.
      }
    }

    return ids;
  }
}
