// Reading-position bookmarks. Local only: nothing here is published to the sync server.
import { randomUUID } from 'node:crypto'
import type { Bookmark, BookmarkTarget } from '@ai-chat-tool/protocol'
import { now, type Db } from '../db'

interface Row {
  id: string
  chat_id: string
  target_kind: BookmarkTarget['kind']
  target_id: string
  line: number
  created_at: string
}

function toBookmark(r: Row): Bookmark {
  const target: BookmarkTarget = r.target_kind === 'message' ? { kind: 'message', messageId: r.target_id } : { kind: 'artifact', name: r.target_id }
  return { id: r.id, chatId: r.chat_id, target, line: r.line, createdAt: r.created_at }
}

const targetId = (t: BookmarkTarget): string => (t.kind === 'message' ? t.messageId : t.name)

export function listBookmarks(db: Db, chatId: string): Bookmark[] {
  const rows = db.prepare('SELECT * FROM bookmarks WHERE chat_id = ? ORDER BY created_at, rowid').all(chatId) as Row[]
  return rows.map(toBookmark)
}

export function toggleBookmark(db: Db, chatId: string, target: BookmarkTarget, line: number): Bookmark[] {
  if (!Number.isInteger(line) || line < 1) throw new Error('Bookmark line must be a positive integer')
  const removed = db
    .prepare('DELETE FROM bookmarks WHERE chat_id = ? AND target_kind = ? AND target_id = ? AND line = ?')
    .run(chatId, target.kind, targetId(target), line)
  if (removed.changes === 0) {
    db.prepare('INSERT INTO bookmarks (id, chat_id, target_kind, target_id, line, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      randomUUID(),
      chatId,
      target.kind,
      targetId(target),
      line,
      now()
    )
  }
  return listBookmarks(db, chatId)
}

export function clearBookmarks(db: Db, chatId: string): void {
  db.prepare('DELETE FROM bookmarks WHERE chat_id = ?').run(chatId)
}
