import fs from 'node:fs';
import {
  useSqliteAuthState,
  type AuthenticationState,
} from '@whiskeysockets/baileys';
import {
  resolveConfinedPath,
  sanitizeIdentifier,
  type StorageLayout,
} from '../../storage/paths.ts';

export interface OpenedInstanceAuth {
  dbPath: string;
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  close: () => void;
}

export class InstanceAuthStore {
  private readonly authRootDir: string;

  constructor(layout: StorageLayout) {
    this.authRootDir = layout.authDir;
  }

  getInstanceAuthDir(instanceId: string): string {
    const safeId = sanitizeIdentifier(instanceId);
    return resolveConfinedPath(this.authRootDir, safeId);
  }

  getInstanceAuthDbPath(instanceId: string): string {
    const dir = this.getInstanceAuthDir(instanceId);
    return resolveConfinedPath(dir, 'auth.sqlite');
  }

  hasStoredCredentials(instanceId: string): boolean {
    const dbPath = this.getInstanceAuthDbPath(instanceId);
    return fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;
  }

  async open(instanceId: string): Promise<OpenedInstanceAuth> {
    const dir = this.getInstanceAuthDir(instanceId);
    fs.mkdirSync(dir, { recursive: true });
    const dbPath = this.getInstanceAuthDbPath(instanceId);
    const opened = await useSqliteAuthState({ dbPath });
    return {
      dbPath,
      state: opened.state,
      saveCreds: opened.saveCreds,
      close: opened.close,
    };
  }

  clearCredentials(instanceId: string): void {
    const dir = this.getInstanceAuthDir(instanceId);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}
