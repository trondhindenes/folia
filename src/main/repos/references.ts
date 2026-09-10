// Documents a chat can read but does not own: another chat's artifact, or a file on this
// computer. Local only, like bookmarks - nothing here is published to the sync server,
// because neither a local path nor another chat's id means anything on someone else's machine.
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import type { Reference, ReferenceSource } from '@ai-chat-tool/protocol'
import { now, type Db } from '../db'
import { listArtifacts, readArtifact } from './artifacts'

/** Files above this are refused at add time: they belong in the chat, not in a turn's context. */
export const MAX_REFERENCE_BYTES = 512 * 1024

interface Row {
  id: string
  chat_id: string
  kind: ReferenceSource['kind']
  source_chat_id: string | null
  name: string | null
  path: string | null
  label: string
  ref_key: string
  created_at: string
}

function toSource(r: Row): ReferenceSource {
  return r.kind === 'artifact'
    ? { kind: 'artifact', chatId: r.source_chat_id ?? '', name: r.name ?? '' }
    : { kind: 'file', path: r.path ?? '' }
}

const refKey = (s: ReferenceSource): string =>
  s.kind === 'artifact' ? `artifact:${s.chatId}/${s.name}` : `file:${s.path}`

/** Shorten a path for display the way a shell prompt would. */
function displayPath(p: string): string {
  const home = homedir()
  return p.startsWith(home + '/') ? '~' + p.slice(home.length) : p
}

function chatTitle(db: Db, chatId: string): string | null {
  const r = db.prepare('SELECT title FROM chats WHERE id = ?').get(chatId) as { title: string } | undefined
  return r?.title ?? null
}

/** Where the document comes from, and whether it can still be reached. */
function resolveOrigin(db: Db, source: ReferenceSource): { origin: string; available: boolean } {
  if (source.kind === 'artifact') {
    const title = chatTitle(db, source.chatId)
    if (!title) return { origin: 'chat no longer exists', available: false }
    // Names are stored already normalised, so the index row is enough - no need to read the file.
    const found = listArtifacts(db, source.chatId).some((a) => a.name === source.name)
    return { origin: found ? `from "${title}"` : `deleted from "${title}"`, available: found }
  }
  try {
    statSync(source.path)
    return { origin: displayPath(dirname(source.path)), available: true }
  } catch {
    return { origin: `${displayPath(source.path)} (missing)`, available: false }
  }
}

function toReference(db: Db, r: Row): Reference {
  const source = toSource(r)
  const { origin, available } = resolveOrigin(db, source)
  return { id: r.id, chatId: r.chat_id, source, label: r.label, origin, available, createdAt: r.created_at }
}

export function listReferences(db: Db, chatId: string): Reference[] {
  const rows = db.prepare('SELECT * FROM chat_refs WHERE chat_id = ? ORDER BY created_at, rowid').all(chatId) as Row[]
  return rows.map((r) => toReference(db, r))
}

/**
 * The label is how the assistant addresses the document, so it has to be unambiguous within
 * the chat: two chats can both have a "summary.md".
 */
function uniqueLabel(db: Db, chatId: string, base: string, hint: string): string {
  const taken = new Set(
    (db.prepare('SELECT label FROM chat_refs WHERE chat_id = ?').all(chatId) as { label: string }[]).map((r) => r.label)
  )
  if (!taken.has(base)) return base
  const ext = /\.[^.]+$/.exec(base)?.[0] ?? ''
  const stem = ext ? base.slice(0, -ext.length) : base
  const withHint = `${stem} (${hint})${ext}`
  if (!taken.has(withHint)) return withHint
  for (let i = 2; ; i++) {
    const candidate = `${stem}-${i}${ext}`
    if (!taken.has(candidate)) return candidate
  }
}

function insert(db: Db, chatId: string, source: ReferenceSource, label: string): Reference {
  const id = randomUUID()
  const ts = now()
  db.prepare(
    'INSERT INTO chat_refs (id, chat_id, kind, source_chat_id, name, path, label, ref_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    id,
    chatId,
    source.kind,
    source.kind === 'artifact' ? source.chatId : null,
    source.kind === 'artifact' ? source.name : null,
    source.kind === 'file' ? source.path : null,
    label,
    refKey(source),
    ts
  )
  return toReference(db, {
    id,
    chat_id: chatId,
    kind: source.kind,
    source_chat_id: source.kind === 'artifact' ? source.chatId : null,
    name: source.kind === 'artifact' ? source.name : null,
    path: source.kind === 'file' ? source.path : null,
    label,
    ref_key: refKey(source),
    created_at: ts
  })
}

function existing(db: Db, chatId: string, source: ReferenceSource): Reference | null {
  const row = db.prepare('SELECT * FROM chat_refs WHERE chat_id = ? AND ref_key = ?').get(chatId, refKey(source)) as
    | Row
    | undefined
  return row ? toReference(db, row) : null
}

export function addFileReference(db: Db, chatId: string, path: string): Reference {
  if (!isAbsolute(path)) throw new Error('A referenced file needs an absolute path')
  const stat = statSync(path)
  if (!stat.isFile()) throw new Error(`${basename(path)} is not a file`)
  if (stat.size > MAX_REFERENCE_BYTES)
    throw new Error(`${basename(path)} is larger than ${Math.round(MAX_REFERENCE_BYTES / 1024)} KB`)
  if (isBinary(readFileSync(path))) throw new Error(`${basename(path)} does not look like a text document`)
  const source: ReferenceSource = { kind: 'file', path }
  return existing(db, chatId, source) ?? insert(db, chatId, source, uniqueLabel(db, chatId, basename(path), basename(dirname(path))))
}

export function addArtifactReference(db: Db, chatId: string, sourceChatId: string, name: string): Reference {
  if (sourceChatId === chatId) throw new Error('That artifact already belongs to this chat')
  const artifact = readArtifact(db, sourceChatId, name)
  if (!artifact) throw new Error(`No artifact named ${name} in that chat`)
  const source: ReferenceSource = { kind: 'artifact', chatId: sourceChatId, name: artifact.name }
  const hint = chatTitle(db, sourceChatId) ?? 'other chat'
  return existing(db, chatId, source) ?? insert(db, chatId, source, uniqueLabel(db, chatId, artifact.name, hint))
}

export function removeReference(db: Db, chatId: string, id: string): void {
  db.prepare('DELETE FROM chat_refs WHERE chat_id = ? AND id = ?').run(chatId, id)
}

/** A NUL byte early in the file is the usual cheap signal that this is not text. */
function isBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8192).includes(0)
}

export type ReferenceContent = { ok: true; text: string } | { ok: false; error: string }

/**
 * Read one of the chat's references by label. Only labels already stored on this chat resolve,
 * so the assistant can name a document but can never name a path.
 */
export function readReference(db: Db, chatId: string, label: string): ReferenceContent {
  const rows = db.prepare('SELECT * FROM chat_refs WHERE chat_id = ?').all(chatId) as Row[]
  const row = rows.find((r) => r.label.toLowerCase() === label.trim().toLowerCase())
  if (!row) {
    const known = rows.map((r) => r.label).join(', ')
    return { ok: false, error: known ? `No reference named "${label}". Available: ${known}` : 'This chat has no references.' }
  }
  const source = toSource(row)
  if (source.kind === 'artifact') {
    const artifact = readArtifact(db, source.chatId, source.name)
    if (!artifact) return { ok: false, error: `${row.label} is no longer available; the source chat or artifact was deleted.` }
    return { ok: true, text: artifact.content }
  }
  try {
    const stat = statSync(source.path)
    if (stat.size > MAX_REFERENCE_BYTES)
      return { ok: false, error: `${row.label} has grown past ${Math.round(MAX_REFERENCE_BYTES / 1024)} KB and was not read.` }
    const buf = readFileSync(source.path)
    if (isBinary(buf)) return { ok: false, error: `${row.label} is not a text document.` }
    return { ok: true, text: buf.toString('utf8') }
  } catch {
    return { ok: false, error: `${row.label} could not be read; the file may have been moved or deleted.` }
  }
}
