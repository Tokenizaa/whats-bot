import fs from 'node:fs';
import path from 'node:path';

export interface StorageLayout {
  rootDir: string;
  dbPath: string;
  authDir: string;
  mediaDir: string;
  backupDir: string;
}

/**
 * Resolves a path strictly inside `baseDir` and rejects traversal attempts.
 */
export function resolveConfinedPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, ...segments);
  const prefix = resolvedBase.endsWith(path.sep)
    ? resolvedBase
    : `${resolvedBase}${path.sep}`;

  if (candidate !== resolvedBase && !candidate.startsWith(prefix)) {
    throw new Error(`Path traversal rejected outside confined root: ${candidate}`);
  }
  return candidate;
}

export function sanitizeIdentifier(id: string): string {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
    throw new Error(`Invalid storage identifier: ${id}`);
  }
  return id;
}

export function resolveStorageLayout(customRootDir?: string): StorageLayout {
  const configured =
    customRootDir?.trim() ||
    process.env.WACONNECT_DATA_DIR?.trim() ||
    process.env.SQLITE_STORAGE_DIR?.trim() ||
    path.join(process.cwd(), 'data');

  const rootDir = path.resolve(configured);
  const dbPath = resolveConfinedPath(rootDir, 'waconnect.sqlite');
  const authDir = resolveConfinedPath(rootDir, 'auth');
  const mediaDir = resolveConfinedPath(rootDir, 'media');
  const backupDir = resolveConfinedPath(rootDir, 'backups');

  for (const dir of [rootDir, authDir, mediaDir, backupDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  return {
    rootDir,
    dbPath,
    authDir,
    mediaDir,
    backupDir,
  };
}
