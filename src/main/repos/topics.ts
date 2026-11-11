import { randomUUID } from 'node:crypto'
import type { CreateTopicInput, Grant, Topic, UpdateTopicInput } from '@ai-chat-tool/protocol'
import { now, type Db } from '../db'
import { getTags, setTags } from './tags'

interface Row {
  id: string
  name: string
  description: string
  system_prompt: string
  default_share_with: string | null
  archived_at: string | null
  created_at: string
  updated_at: string
}

function toTopic(db: Db, r: Row): Topic {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    systemPrompt: r.system_prompt ?? '',
    defaultShareWith: r.default_share_with ? (JSON.parse(r.default_share_with) as Grant[]) : null,
    tags: getTags(db, 'topic', r.id),
    archivedAt: r.archived_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

export function listTopics(db: Db): Topic[] {
  const rows = db.prepare('SELECT * FROM topics ORDER BY name COLLATE NOCASE').all() as Row[]
  return rows.map((r) => toTopic(db, r))
}

export function getTopic(db: Db, id: string): Topic | null {
  const row = db.prepare('SELECT * FROM topics WHERE id = ?').get(id) as Row | undefined
  return row ? toTopic(db, row) : null
}

export function createTopic(db: Db, input: CreateTopicInput): Topic {
  const id = randomUUID()
  const ts = now()
  db.prepare(
    'INSERT INTO topics (id, name, description, system_prompt, default_share_with, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(id, input.name.trim() || 'Untitled topic', input.description ?? '', input.systemPrompt ?? '', input.defaultShareWith ? JSON.stringify(input.defaultShareWith) : null, ts, ts)
  if (input.tags) setTags(db, 'topic', id, input.tags)
  return getTopic(db, id)!
}

export function updateTopic(db: Db, id: string, input: UpdateTopicInput): Topic {
  const existing = getTopic(db, id)
  if (!existing) throw new Error(`Topic ${id} not found`)
  const shareWith = input.defaultShareWith === undefined ? existing.defaultShareWith : input.defaultShareWith
  // Archiving again keeps the original date; restoring clears it.
  const archivedAt = input.archived === undefined ? existing.archivedAt : input.archived ? (existing.archivedAt ?? now()) : null
  db.prepare('UPDATE topics SET name = ?, description = ?, system_prompt = ?, default_share_with = ?, archived_at = ?, updated_at = ? WHERE id = ?').run(
    input.name?.trim() || existing.name,
    input.description ?? existing.description,
    input.systemPrompt ?? existing.systemPrompt,
    shareWith ? JSON.stringify(shareWith) : null,
    archivedAt,
    now(),
    id
  )
  if (input.tags) setTags(db, 'topic', id, input.tags)
  return getTopic(db, id)!
}

/** Default share lists carry server-specific ids; drop them all. */
export function clearDefaultShareWith(db: Db): void {
  db.prepare('UPDATE topics SET default_share_with = NULL WHERE default_share_with IS NOT NULL').run()
}

export function removeTopic(db: Db, id: string): void {
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM tags WHERE entity_type = 'topic' AND entity_id = ?").run(id)
    db.prepare('DELETE FROM topics WHERE id = ?').run(id)
  })
  tx()
}
