// Files and folders the person has allowed the assistant to read in a chat. A grant is only
// permission: unlike a reference it is never announced to the model, so nothing is read, or even
// mentioned, until the assistant asks for a path the grant covers. Local only, like references.
import { randomUUID } from 'node:crypto'
import { sep } from 'node:path'
import type { FileGrant } from '@ai-chat-tool/protocol'
import { now, type Db } from '../db'
import { displayPath } from './references'

interface Row {
  id: string
  chat_id: string
  kind: FileGrant['kind']
  path: string
  created_at: string
}

const toGrant = (r: Row): FileGrant => ({ id: r.id, chatId: r.chat_id, kind: r.kind, path: r.path, display: displayPath(r.path), createdAt: r.created_at })

export function listGrants(db: Db, chatId: string): FileGrant[] {
  const rows = db.prepare('SELECT * FROM chat_file_grants WHERE chat_id = ? ORDER BY created_at, rowid').all(chatId) as Row[]
  return rows.map(toGrant)
}

/** A folder grant reaches everything beneath the folder; a file grant only that file. */
const reaches = (g: FileGrant, path: string): boolean =>
  g.path === path || (g.kind === 'folder' && path.startsWith(g.path.endsWith(sep) ? g.path : g.path + sep))

/** Whether this path, which must already be resolved through any symlinks, may be read. */
export function isGranted(db: Db, chatId: string, path: string): boolean {
  return listGrants(db, chatId).some((g) => reaches(g, path))
}

export function addGrant(db: Db, chatId: string, kind: FileGrant['kind'], path: string): void {
  db.prepare('INSERT OR IGNORE INTO chat_file_grants (id, chat_id, kind, path, created_at) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), chatId, kind, path, now())
  // A folder makes the narrower grants inside it redundant; drop them so the list stays readable.
  if (kind === 'folder') {
    const folder = { kind, path } as FileGrant
    for (const g of listGrants(db, chatId)) {
      if (g.path !== path && reaches(folder, g.path)) removeGrant(db, chatId, g.id)
    }
  }
}

export function removeGrant(db: Db, chatId: string, id: string): void {
  db.prepare('DELETE FROM chat_file_grants WHERE chat_id = ? AND id = ?').run(chatId, id)
}
