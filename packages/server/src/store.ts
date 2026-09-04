import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Envelope, SharedChatListing, SyncEvent } from '@ai-chat-tool/protocol'

export class Store {
  private readonly db: Database.Database
  private readonly blobDir: string

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true })
    this.blobDir = join(dataDir, 'blobs')
    mkdirSync(this.blobDir, { recursive: true })
    this.db = new Database(join(dataDir, 'log.db'))
    this.db.pragma('journal_mode = WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chats (
        chat_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        seq INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        chat_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        ts TEXT NOT NULL,
        client_id TEXT NOT NULL,
        event TEXT NOT NULL,
        PRIMARY KEY (chat_id, seq)
      );
      CREATE TABLE IF NOT EXISTS blobs (
        hash TEXT PRIMARY KEY,
        media_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
    `)
  }

  listChats(): SharedChatListing[] {
    return (this.db.prepare('SELECT chat_id, title, seq, updated_at FROM chats ORDER BY updated_at DESC').all() as {
      chat_id: string
      title: string
      seq: number
      updated_at: string
    }[]).map((r) => ({ chatId: r.chat_id, title: r.title, seq: r.seq, updatedAt: r.updated_at }))
  }

  getChat(chatId: string): SharedChatListing | null {
    const r = this.db.prepare('SELECT chat_id, title, seq, updated_at FROM chats WHERE chat_id = ?').get(chatId) as
      | { chat_id: string; title: string; seq: number; updated_at: string }
      | undefined
    return r ? { chatId: r.chat_id, title: r.title, seq: r.seq, updatedAt: r.updated_at } : null
  }

  /** Append one event, assigning the next sequence number for the chat. */
  append(chatId: string, clientId: string, event: SyncEvent): Envelope {
    const ts = new Date().toISOString()
    const tx = this.db.transaction((): Envelope => {
      const row = this.db.prepare('SELECT seq, title FROM chats WHERE chat_id = ?').get(chatId) as
        | { seq: number; title: string }
        | undefined
      if (!row && event.type !== 'chat.upsert') throw new Error('Unknown chat; send chat.upsert first')
      const seq = (row?.seq ?? 0) + 1
      const title = event.type === 'chat.upsert' ? event.chat.title : row!.title
      this.db
        .prepare(
          'INSERT INTO chats (chat_id, title, seq, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET title = excluded.title, seq = excluded.seq, updated_at = excluded.updated_at'
        )
        .run(chatId, title, seq, ts)
      this.db
        .prepare('INSERT INTO events (chat_id, seq, ts, client_id, event) VALUES (?, ?, ?, ?, ?)')
        .run(chatId, seq, ts, clientId, JSON.stringify(event))
      return { seq, chatId, ts, clientId, event }
    })
    return tx()
  }

  eventsSince(chatId: string, since: number, limit = 5000): Envelope[] {
    return (this.db
      .prepare('SELECT seq, ts, client_id, event FROM events WHERE chat_id = ? AND seq > ? ORDER BY seq LIMIT ?')
      .all(chatId, since, limit) as { seq: number; ts: string; client_id: string; event: string }[]).map((r) => ({
      seq: r.seq,
      chatId,
      ts: r.ts,
      clientId: r.client_id,
      event: JSON.parse(r.event) as SyncEvent
    }))
  }

  putBlob(bytes: Buffer, mediaType: string): string {
    const hash = createHash('sha256').update(bytes).digest('hex')
    const file = join(this.blobDir, hash)
    if (!existsSync(file)) writeFileSync(file, bytes)
    this.db
      .prepare('INSERT OR IGNORE INTO blobs (hash, media_type, size, created_at) VALUES (?, ?, ?, ?)')
      .run(hash, mediaType, bytes.byteLength, new Date().toISOString())
    return hash
  }

  getBlob(hash: string): { bytes: Buffer; mediaType: string } | null {
    if (!/^[0-9a-f]{64}$/.test(hash)) return null
    const row = this.db.prepare('SELECT media_type FROM blobs WHERE hash = ?').get(hash) as { media_type: string } | undefined
    const file = join(this.blobDir, hash)
    if (!row || !existsSync(file)) return null
    return { bytes: readFileSync(file), mediaType: row.media_type }
  }
}
