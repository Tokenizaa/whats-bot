import BetterSqlite3 from 'better-sqlite3';
import { resolveStorageLayout, type StorageLayout } from './paths.ts';

export type AppDatabase = BetterSqlite3.Database;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_token_hash ON user_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);

CREATE TABLE IF NOT EXISTS instances (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('disconnected', 'connecting', 'qr_ready', 'connected', 'reconnecting', 'logged_out', 'error')),
  phone_number TEXT,
  jid TEXT,
  lid TEXT,
  push_name TEXT,
  qr_code TEXT,
  qr_updated_at TEXT,
  last_connected_at TEXT,
  last_disconnected_at TEXT,
  last_disconnect_code INTEGER,
  last_error TEXT,
  reconnect_attempts INTEGER NOT NULL DEFAULT 0,
  should_auto_reconnect INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS instance_user_access (
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN ('manage', 'send', 'read')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (instance_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_instance_user_access_user ON instance_user_access(user_id);

CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  canonical_jid TEXT NOT NULL,
  pn_jid TEXT,
  lid_jid TEXT,
  phone_number TEXT,
  display_name TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (instance_id, canonical_jid)
);

CREATE INDEX IF NOT EXISTS idx_contacts_instance ON contacts(instance_id);
CREATE INDEX IF NOT EXISTS idx_contacts_pn_jid ON contacts(instance_id, pn_jid);
CREATE INDEX IF NOT EXISTS idx_contacts_lid_jid ON contacts(instance_id, lid_jid);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  remote_jid TEXT NOT NULL,
  last_message_id TEXT,
  last_message_preview TEXT,
  last_message_at TEXT,
  unread_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (instance_id, contact_id)
);

CREATE INDEX IF NOT EXISTS idx_conversations_instance_last ON conversations(instance_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS media_files (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  message_id TEXT,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_rel_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_files_instance ON media_files(instance_id);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  provider_message_id TEXT,
  remote_jid TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  message_type TEXT NOT NULL CHECK (message_type IN ('text', 'image', 'video', 'audio', 'document')),
  body TEXT NOT NULL,
  media_id TEXT REFERENCES media_files(id) ON DELETE SET NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed')),
  failure_reason TEXT,
  raw_status_code INTEGER,
  provider_timestamp TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages(conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_messages_provider_lookup ON messages(instance_id, provider_message_id);

CREATE TABLE IF NOT EXISTS message_state_transitions (
  id TEXT PRIMARY KEY,
  internal_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  provider_message_id TEXT,
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  recipient TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  event_received TEXT NOT NULL,
  previous_state TEXT CHECK (previous_state IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed') OR previous_state IS NULL),
  new_state TEXT NOT NULL CHECK (new_state IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed')),
  failure_reason TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_transitions_message ON message_state_transitions(internal_message_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_transitions_instance ON message_state_transitions(instance_id, created_at DESC);

CREATE TABLE IF NOT EXISTS system_logs (
  id TEXT PRIMARY KEY,
  level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error', 'debug')),
  domain TEXT NOT NULL,
  instance_id TEXT,
  message TEXT NOT NULL,
  context_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_system_logs_created ON system_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_logs_instance ON system_logs(instance_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  actor_email TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  details_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_by_user_id TEXT,
  created_at TEXT NOT NULL,
  verified_at TEXT
);
`;

export interface DatabaseContext {
  db: AppDatabase;
  layout: StorageLayout;
  close: () => void;
}

export function openDatabase(options?: { rootDir?: string; inMemory?: boolean }): DatabaseContext {
  const layout = resolveStorageLayout(options?.rootDir);
  const dbTarget = options?.inMemory ? ':memory:' : layout.dbPath;
  const db = new BetterSqlite3(dbTarget);

  if (!options?.inMemory) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  db.exec(SCHEMA_SQL);

  return {
    db,
    layout,
    close: () => {
      if (db.open) {
        db.close();
      }
    },
  };
}
