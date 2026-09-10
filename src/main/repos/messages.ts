import { randomUUID } from 'node:crypto'
import type { Message, MessageMeta, MessageRole } from '@ai-chat-tool/protocol'
import { now, type Db } from '../db'

interface Row {
  id: string
  chat_id: string
  role: MessageRole
  content: string
  status: Message['status']
  error: string | null
  meta: string
  created_at: string
}

function toMessage(r: Row): Message {
  return {
    id: r.id,
    chatId: r.chat_id,
    role: r.role,
    content: r.content,
    status: r.status,
    error: r.error,
    meta: JSON.parse(r.meta || '{}') as MessageMeta,
    createdAt: r.created_at
  }
}

export function listMessages(db: Db, chatId: string): Message[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at, rowid')
    .all(chatId) as Row[]
  return rows.map(toMessage)
}

export function getMessage(db: Db, id: string): Message | null {
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined
  return row ? toMessage(row) : null
}

export function createMessage(
  db: Db,
  chatId: string,
  role: MessageRole,
  content: string,
  status: Message['status'] = 'complete',
  meta: MessageMeta = {}
): Message {
  const id = randomUUID()
  db.prepare(
    'INSERT INTO messages (id, chat_id, role, content, status, error, meta, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)'
  ).run(id, chatId, role, content, status, JSON.stringify(meta), now())
  return getMessage(db, id)!
}

export interface InsertMessage {
  id?: string
  chatId: string
  role: MessageRole
  content: string
  status?: Message['status']
  meta?: MessageMeta
  createdAt?: string
}

/** Insert a message with explicit id/timestamp (used for synced turns). Ignored if the id exists. */
export function insertMessage(db: Db, m: InsertMessage): Message {
  const id = m.id ?? randomUUID()
  db.prepare(
    'INSERT OR IGNORE INTO messages (id, chat_id, role, content, status, error, meta, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)'
  ).run(id, m.chatId, m.role, m.content, m.status ?? 'complete', JSON.stringify(m.meta ?? {}), m.createdAt ?? now())
  return getMessage(db, id)!
}

export function finishMessage(
  db: Db,
  id: string,
  update: { content: string; status: Message['status']; error?: string | null; meta?: MessageMeta }
): Message {
  db.prepare('UPDATE messages SET content = ?, status = ?, error = ?, meta = ? WHERE id = ?').run(
    update.content,
    update.status,
    update.error ?? null,
    JSON.stringify(update.meta ?? {}),
    id
  )
  return getMessage(db, id)!
}

/**
 * Ends replies that are still marked 'streaming'. A turn lives only in the process that started
 * it, so one left behind by a quit or a crash can never finish: the chat would stay busy forever
 * and refuse new prompts. Replies streamed by someone else's machine (`meta.remote`) are left
 * alone — their turn is still running there and the completion arrives over sync.
 */
export function interruptStreaming(db: Db, error = 'Interrupted: the app quit before this reply finished.'): Message[] {
  const rows = db
    .prepare("SELECT * FROM messages WHERE status = 'streaming' AND COALESCE(json_extract(meta, '$.remote'), 0) = 0")
    .all() as Row[]
  if (rows.length === 0) return []
  const update = db.prepare("UPDATE messages SET status = 'error', error = ? WHERE id = ?")
  db.transaction(() => {
    for (const r of rows) update.run(error, r.id)
  })()
  return rows.map((r) => getMessage(db, r.id)!)
}

/** Replace a message's metadata, leaving its content and status alone. */
export function setMessageMeta(db: Db, id: string, meta: MessageMeta): Message {
  db.prepare('UPDATE messages SET meta = ? WHERE id = ?').run(JSON.stringify(meta), id)
  return getMessage(db, id)!
}

export interface ImportedMessage {
  role: MessageRole
  content: string
  createdAt: string
}

/** Bulk insert already-complete messages, preserving the given order and timestamps. */
export function importMessages(db: Db, chatId: string, items: ImportedMessage[]): Message[] {
  const insert = db.prepare(
    "INSERT INTO messages (id, chat_id, role, content, status, error, meta, created_at) VALUES (?, ?, ?, ?, 'complete', NULL, '{}', ?)"
  )
  const ids: string[] = []
  db.transaction(() => {
    for (const m of items) {
      const id = randomUUID()
      insert.run(id, chatId, m.role, m.content, m.createdAt)
      ids.push(id)
    }
  })()
  return ids.map((id) => getMessage(db, id)!)
}
