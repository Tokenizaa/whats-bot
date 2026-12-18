import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppDatabase } from '../../storage/database.ts';
import {
  resolveConfinedPath,
  sanitizeIdentifier,
  type StorageLayout,
} from '../../storage/paths.ts';
import type { MediaFileDTO, MessageType } from '../../../shared/contracts.ts';

const MAX_MEDIA_BYTES = 16 * 1024 * 1024; // 16 MiB

const ALLOWED_MIME_PREFIXES = ['image/', 'video/', 'audio/'];
const ALLOWED_DOC_MIMES = new Set([
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/json',
  'application/zip',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream',
]);

interface MediaRow {
  id: string;
  instance_id: string;
  message_id: string | null;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  storage_rel_path: string;
  created_at: string;
}

export function mapMediaRow(row: MediaRow): MediaFileDTO {
  return {
    id: row.id,
    instanceId: row.instance_id,
    messageId: row.message_id,
    originalName: row.original_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    createdAt: row.created_at,
  };
}

export function inferMessageTypeFromMime(mimeType: string): Exclude<MessageType, 'text'> {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  return 'document';
}

export function isSupportedMimeType(mimeType: string): boolean {
  const clean = mimeType.split(';')[0].trim().toLowerCase();
  if (ALLOWED_MIME_PREFIXES.some((prefix) => clean.startsWith(prefix))) {
    return true;
  }
  return ALLOWED_DOC_MIMES.has(clean);
}

export class MediaStorageService {
  private readonly db: AppDatabase;
  private readonly layout: StorageLayout;

  constructor(db: AppDatabase, layout: StorageLayout) {
    this.db = db;
    this.layout = layout;
  }

  saveBuffer(input: {
    instanceId: string;
    buffer: Buffer;
    originalName: string;
    mimeType: string;
    messageId?: string | null;
  }): MediaFileDTO {
    const safeInstanceId = sanitizeIdentifier(input.instanceId);
    const cleanMime = input.mimeType.split(';')[0].trim().toLowerCase() || 'application/octet-stream';

    if (!isSupportedMimeType(cleanMime)) {
      throw new Error(`Tipo de mídia não permitido: ${cleanMime}`);
    }
    if (input.buffer.byteLength === 0) {
      throw new Error('Arquivo vazio não permitido.');
    }
    if (input.buffer.byteLength > MAX_MEDIA_BYTES) {
      throw new Error('Arquivo excede o limite de 16 MB.');
    }

    const mediaId = `med_${crypto.randomUUID()}`;
    const safeName = path.basename(input.originalName || 'arquivo').replace(/[^a-zA-Z0-9._-]/g, '_');
    const instanceMediaDir = resolveConfinedPath(this.layout.mediaDir, safeInstanceId);
    fs.mkdirSync(instanceMediaDir, { recursive: true });

    const relPath = path.join(safeInstanceId, `${mediaId}_${safeName}`);
    const absPath = resolveConfinedPath(this.layout.mediaDir, relPath);
    fs.writeFileSync(absPath, input.buffer);

    const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO media_files (id, instance_id, message_id, original_name, mime_type, size_bytes, sha256, storage_rel_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        mediaId,
        safeInstanceId,
        input.messageId ?? null,
        safeName,
        cleanMime,
        input.buffer.byteLength,
        sha256,
        relPath,
        now
      );

    const created = this.db.prepare('SELECT * FROM media_files WHERE id = ?').get(mediaId) as MediaRow;
    return mapMediaRow(created);
  }

  attachMessage(mediaId: string, messageId: string): void {
    this.db.prepare('UPDATE media_files SET message_id = ? WHERE id = ?').run(messageId, mediaId);
  }

  getMediaRecord(mediaId: string): (MediaFileDTO & { absPath: string }) | null {
    const row = this.db.prepare('SELECT * FROM media_files WHERE id = ?').get(mediaId) as MediaRow | undefined;
    if (!row) return null;
    const absPath = resolveConfinedPath(this.layout.mediaDir, row.storage_rel_path);
    return {
      ...mapMediaRow(row),
      absPath,
    };
  }

  readMediaBytes(mediaId: string): { meta: MediaFileDTO; buffer: Buffer } | null {
    const rec = this.getMediaRecord(mediaId);
    if (!rec || !fs.existsSync(rec.absPath)) return null;
    const buffer = fs.readFileSync(rec.absPath);
    return {
      meta: {
        id: rec.id,
        instanceId: rec.instanceId,
        messageId: rec.messageId,
        originalName: rec.originalName,
        mimeType: rec.mimeType,
        sizeBytes: rec.sizeBytes,
        sha256: rec.sha256,
        createdAt: rec.createdAt,
      },
      buffer,
    };
  }
}
