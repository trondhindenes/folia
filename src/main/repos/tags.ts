import type { Tag } from '@ai-chat-tool/protocol'
import type { Db } from '../db'

export type TagEntity = 'chat' | 'topic'

export function getTags(db: Db, entity: TagEntity, id: string): Tag[] {
  return db
    .prepare('SELECT key, value FROM tags WHERE entity_type = ? AND entity_id = ? ORDER BY key')
    .all(entity, id) as Tag[]
}

export function setTags(db: Db, entity: TagEntity, id: string, tags: Tag[]): void {
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM tags WHERE entity_type = ? AND entity_id = ?').run(entity, id)
    const insert = db.prepare(
      'INSERT INTO tags (entity_type, entity_id, key, value) VALUES (?, ?, ?, ?)'
    )
    for (const t of tags) {
      const key = t.key.trim()
      if (!key) continue
      insert.run(entity, id, key, t.value.trim())
    }
  })
  tx()
}
