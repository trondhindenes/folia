import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import type { Chat, ChatMetadata, ChatSharing, CreateChatInput, EffortLevel, UpdateChatInput } from '@ai-chat-tool/protocol'
import { DEFAULT_MODEL } from '@ai-chat-tool/protocol'
import { now, type Db } from '../db'
import { chatDir } from '../storage/paths'
import { getTags, setTags } from './tags'

interface Row {
  id: string
  topic_id: string | null
  title: string
  model: Chat['model']
  effort: EffortLevel | null
  provider_session_id: string | null
  working_dir: string | null
  metadata: string
  shared_at: string | null
  sync_seq: number
  sharing: string | null
  created_at: string
  updated_at: string
}

function toChat(db: Db, r: Row): Chat {
  return {
    id: r.id,
    topicId: r.topic_id,
    title: r.title,
    model: r.model,
    effort: r.effort ?? null,
    providerSessionId: r.provider_session_id,
    workingDir: r.working_dir,
    sharedAt: r.shared_at,
    sharing: r.sharing ? (JSON.parse(r.sharing) as ChatSharing) : null,
    metadata: JSON.parse(r.metadata || '{}') as ChatMetadata,
    tags: getTags(db, 'chat', r.id),
    inheritedTags: r.topic_id ? getTags(db, 'topic', r.topic_id) : [],
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

export function listChats(db: Db): Chat[] {
  const rows = db.prepare('SELECT * FROM chats ORDER BY updated_at DESC').all() as Row[]
  return rows.map((r) => toChat(db, r))
}

export function getChat(db: Db, id: string): Chat | null {
  const row = db.prepare('SELECT * FROM chats WHERE id = ?').get(id) as Row | undefined
  return row ? toChat(db, row) : null
}

export interface CreateChatInternal extends CreateChatInput {
  /** Reuse an id, e.g. for a chat that arrived from the sync server. */
  id?: string
  sharedAt?: string | null
  providerSessionId?: string | null
  workingDir?: string | null
  metadata?: ChatMetadata
  createdAt?: string
}

export function createChat(db: Db, input: CreateChatInternal): Chat {
  const id = input.id ?? randomUUID()
  const ts = now()
  db.prepare(
    'INSERT INTO chats (id, topic_id, title, model, effort, provider_session_id, working_dir, metadata, shared_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    id,
    input.topicId ?? null,
    input.title ?? 'New chat',
    input.model ?? DEFAULT_MODEL,
    input.effort ?? null,
    input.providerSessionId ?? null,
    input.workingDir ?? null,
    JSON.stringify(input.metadata ?? {}),
    input.sharedAt ?? null,
    input.createdAt ?? ts,
    ts
  )
  chatDir(id)
  return getChat(db, id)!
}

export function updateChat(db: Db, id: string, input: UpdateChatInput): Chat {
  const existing = getChat(db, id)
  if (!existing) throw new Error(`Chat ${id} not found`)
  db.prepare(
    'UPDATE chats SET title = ?, topic_id = ?, model = ?, effort = ?, updated_at = ? WHERE id = ?'
  ).run(
    input.title?.trim() || existing.title,
    input.topicId === undefined ? existing.topicId : input.topicId,
    input.model ?? existing.model,
    input.effort === undefined ? existing.effort : input.effort,
    now(),
    id
  )
  if (input.tags) setTags(db, 'chat', id, input.tags)
  return getChat(db, id)!
}

export function touchChat(db: Db, id: string): void {
  db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(now(), id)
}

export function setShared(db: Db, id: string, sharedAt: string | null): void {
  db.prepare('UPDATE chats SET shared_at = ? WHERE id = ?').run(sharedAt, id)
}

export function getSharing(db: Db, id: string): ChatSharing | null {
  const r = db.prepare('SELECT sharing FROM chats WHERE id = ?').get(id) as { sharing: string | null } | undefined
  return r?.sharing ? (JSON.parse(r.sharing) as ChatSharing) : null
}

export function setSharing(db: Db, id: string, sharing: ChatSharing | null): void {
  db.prepare('UPDATE chats SET sharing = ? WHERE id = ?').run(sharing ? JSON.stringify(sharing) : null, id)
}

export function getSyncSeq(db: Db, id: string): number {
  const r = db.prepare('SELECT sync_seq FROM chats WHERE id = ?').get(id) as { sync_seq: number } | undefined
  return r?.sync_seq ?? 0
}

export function setSyncSeq(db: Db, id: string, seq: number): void {
  db.prepare('UPDATE chats SET sync_seq = ? WHERE id = ?').run(seq, id)
}

/**
 * Forget that anything is shared: chats stay, badges go. The log position
 * (sync_seq) is kept per chat id, so returning to the same server later
 * resumes without re-applying history. Returns the ids that changed.
 */
export function resetSharing(db: Db): string[] {
  const ids = (db.prepare('SELECT id FROM chats WHERE shared_at IS NOT NULL OR sharing IS NOT NULL').all() as { id: string }[]).map((r) => r.id)
  db.prepare('UPDATE chats SET shared_at = NULL, sharing = NULL').run()
  return ids
}

export function listSharedChats(db: Db): Chat[] {
  return listChats(db).filter((c) => c.sharedAt !== null)
}

export function setProviderSession(db: Db, id: string, sessionId: string | null): void {
  db.prepare('UPDATE chats SET provider_session_id = ? WHERE id = ?').run(sessionId, id)
}

export function removeChat(db: Db, id: string): void {
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM tags WHERE entity_type = 'chat' AND entity_id = ?").run(id)
    db.prepare('DELETE FROM chats WHERE id = ?').run(id)
  })
  tx()
  rmSync(chatDir(id), { recursive: true, force: true })
}
