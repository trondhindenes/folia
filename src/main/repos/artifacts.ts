import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Artifact, ArtifactWithContent } from '@ai-chat-tool/protocol'
import { now, type Db } from '../db'
import { artifactsDir } from '../storage/paths'

interface Row {
  id: string
  chat_id: string
  name: string
  kind: Artifact['kind']
  created_at: string
  updated_at: string
}

function toArtifact(r: Row): Artifact {
  return {
    id: r.id,
    chatId: r.chat_id,
    name: r.name,
    kind: r.kind,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

/** Normalise a user or model supplied name into a safe markdown file name. */
export function normalizeArtifactName(name: string): string {
  let n = basename(name.trim()).replace(/[\\/:*?"<>|]/g, '-')
  if (!n) n = 'untitled'
  if (!/\.(md|markdown)$/i.test(n)) n += '.md'
  return n
}

export function artifactPath(chatId: string, name: string): string {
  return join(artifactsDir(chatId), normalizeArtifactName(name))
}

export function listArtifacts(db: Db, chatId: string): Artifact[] {
  const rows = db
    .prepare('SELECT * FROM artifacts WHERE chat_id = ? ORDER BY name COLLATE NOCASE')
    .all(chatId) as Row[]
  return rows.map(toArtifact)
}

export function readArtifact(db: Db, chatId: string, name: string): ArtifactWithContent | null {
  const n = normalizeArtifactName(name)
  const row = db
    .prepare('SELECT * FROM artifacts WHERE chat_id = ? AND name = ?')
    .get(chatId, n) as Row | undefined
  if (!row) return null
  const p = artifactPath(chatId, n)
  const content = existsSync(p) ? readFileSync(p, 'utf8') : ''
  return { ...toArtifact(row), content }
}

export function writeArtifact(db: Db, chatId: string, name: string, content: string): Artifact {
  const n = normalizeArtifactName(name)
  writeFileSync(artifactPath(chatId, n), content, 'utf8')
  const ts = now()
  const existing = db
    .prepare('SELECT * FROM artifacts WHERE chat_id = ? AND name = ?')
    .get(chatId, n) as Row | undefined
  if (existing) {
    db.prepare('UPDATE artifacts SET updated_at = ? WHERE id = ?').run(ts, existing.id)
    return toArtifact({ ...existing, updated_at: ts })
  }
  const id = randomUUID()
  db.prepare(
    "INSERT INTO artifacts (id, chat_id, name, kind, created_at, updated_at) VALUES (?, ?, ?, 'markdown', ?, ?)"
  ).run(id, chatId, n, ts, ts)
  return toArtifact({ id, chat_id: chatId, name: n, kind: 'markdown', created_at: ts, updated_at: ts })
}

export function removeArtifact(db: Db, chatId: string, name: string): void {
  const n = normalizeArtifactName(name)
  db.prepare('DELETE FROM artifacts WHERE chat_id = ? AND name = ?').run(chatId, n)
  rmSync(artifactPath(chatId, n), { force: true })
}
