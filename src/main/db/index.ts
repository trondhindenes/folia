import Database from 'better-sqlite3'
import { dbPath } from '../storage/paths'

export type Db = Database.Database

let db: Db | null = null

const MIGRATIONS: string[] = [
  `
  CREATE TABLE IF NOT EXISTS topics (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY,
    topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    model TEXT NOT NULL,
    provider_session_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS chats_topic_idx ON chats(topic_id);
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'complete',
    error TEXT,
    meta TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_chat_idx ON messages(chat_id, created_at);
  CREATE TABLE IF NOT EXISTS tags (
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (entity_type, entity_id, key)
  );
  CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'markdown',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (chat_id, name)
  );
  `,
  `ALTER TABLE chats ADD COLUMN working_dir TEXT;`,
  `
  ALTER TABLE chats ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}';
  -- Earlier imports stored provenance as tags; move it into metadata and keep one keyword tag.
  UPDATE chats SET metadata = (
    SELECT json_group_object(CASE key WHEN 'session' THEN 'claude-session' ELSE key END, value)
    FROM tags WHERE entity_type = 'chat' AND entity_id = chats.id AND key IN ('source', 'session', 'cwd', 'branch')
  ) WHERE id IN (SELECT entity_id FROM tags WHERE entity_type = 'chat' AND key = 'source' AND value = 'claude-code');
  DELETE FROM tags WHERE entity_type = 'chat' AND key IN ('source', 'session', 'cwd', 'branch')
    AND entity_id IN (SELECT id FROM chats WHERE json_extract(metadata, '$.source') = 'claude-code');
  INSERT OR IGNORE INTO tags (entity_type, entity_id, key, value)
    SELECT 'chat', id, 'claude-code', '' FROM chats WHERE json_extract(metadata, '$.source') = 'claude-code';
  `,
  `ALTER TABLE topics ADD COLUMN system_prompt TEXT NOT NULL DEFAULT '';`,
  `
  ALTER TABLE chats ADD COLUMN shared_at TEXT;
  ALTER TABLE chats ADD COLUMN sync_seq INTEGER NOT NULL DEFAULT 0;
  `,
  `ALTER TABLE chats ADD COLUMN sharing TEXT;`,
  `ALTER TABLE topics ADD COLUMN default_share_with TEXT;`,
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  `
  CREATE TABLE IF NOT EXISTS bookmarks (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    target_kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    line INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (chat_id, target_kind, target_id, line)
  );
  `,
  `
  -- Documents a chat can read but does not own. source_chat_id deliberately carries no
  -- foreign key: when the source chat goes away the reference stays and reports itself
  -- unavailable, rather than silently disappearing from the chat's context.
  CREATE TABLE IF NOT EXISTS chat_refs (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    source_chat_id TEXT,
    name TEXT,
    path TEXT,
    label TEXT NOT NULL,
    ref_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (chat_id, ref_key)
  );
  CREATE INDEX IF NOT EXISTS chat_refs_chat_idx ON chat_refs(chat_id);
  `,
  `
  -- Where an artifact has been pushed (an Outline page, a OneDrive file). Local only: the
  -- destination and the credentials behind it are the user's, not the chat's. Keyed by artifact
  -- name because that is how artifacts are addressed everywhere else.
  CREATE TABLE IF NOT EXISTS artifact_links (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    artifact_name TEXT NOT NULL,
    provider TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    remote_url TEXT NOT NULL,
    target_label TEXT NOT NULL,
    pushed_hash TEXT NOT NULL,
    pushed_at TEXT NOT NULL,
    remote_version TEXT NOT NULL DEFAULT '',
    UNIQUE (chat_id, artifact_name, provider, remote_id)
  );
  CREATE INDEX IF NOT EXISTS artifact_links_chat_idx ON artifact_links(chat_id);
  `,
  `ALTER TABLE artifact_links ADD COLUMN remote_title TEXT NOT NULL DEFAULT '';`,
  `
  -- Files and folders the person has allowed the assistant to read in a chat. Permission only:
  -- unlike chat_refs these are never listed to the model. Local only.
  CREATE TABLE IF NOT EXISTS chat_file_grants (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (chat_id, kind, path)
  );
  `,
  // Archiving only takes a topic, and the chats in it, out of the sidebar's default view.
  `ALTER TABLE topics ADD COLUMN archived_at TEXT;`,
  // Per-chat reasoning effort; NULL means the model's default. Local, like the rest of chat settings.
  `ALTER TABLE chats ADD COLUMN effort TEXT;`
]

export function openDb(): Db {
  if (db) return db
  db = new Database(dbPath())
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  const version = db.pragma('user_version', { simple: true }) as number
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.exec(MIGRATIONS[i])
    db.pragma(`user_version = ${i + 1}`)
  }
  return db
}

/** Small key-value store for local state that is not a setting (e.g. which server the sharing state belongs to). */
export function getMeta(db: Db, key: string): string | null {
  const r = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
  return r?.value ?? null
}

export function setMeta(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

export function now(): string {
  return new Date().toISOString()
}
