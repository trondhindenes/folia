// Server schema. Edit here, then `pnpm db:generate` to produce a migration under
// drizzle/. Never edit a generated migration; add a new one instead.
import { integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { SyncEvent } from '@ai-chat-tool/protocol'

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const chats = pgTable('chats', {
  chatId: uuid('chat_id').primaryKey(),
  title: text('title').notNull(),
  seq: integer('seq').notNull().default(0),
  updatedAt: ts('updated_at').notNull()
})

export const events = pgTable(
  'events',
  {
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.chatId),
    seq: integer('seq').notNull(),
    ts: ts('ts').notNull(),
    clientId: text('client_id').notNull(),
    event: jsonb('event').$type<SyncEvent>().notNull()
  },
  (t) => [primaryKey({ columns: [t.chatId, t.seq] })]
)

export const blobs = pgTable('blobs', {
  hash: text('hash').primaryKey(),
  mediaType: text('media_type').notNull(),
  size: integer('size').notNull(),
  createdAt: ts('created_at').notNull()
})
