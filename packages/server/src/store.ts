import { asc, and, eq, gt } from 'drizzle-orm'
import type { Envelope, SyncEvent } from '@ai-chat-tool/protocol'
import type { Db } from './db/index.ts'
import { chats, events } from './db/schema.ts'

/** Per-chat append-only event log. */
export class Store {
  constructor(private readonly db: Db) {}

  async countChats(): Promise<number> {
    return (await this.db.$count(chats))
  }

  async getChat(chatId: string): Promise<{ chatId: string; title: string; seq: number; updatedAt: Date; ownerId: string | null; closedAt: Date | null } | null> {
    const [row] = await this.db.select().from(chats).where(eq(chats.chatId, chatId))
    return row ?? null
  }

  /** Append one event, assigning the next sequence number for the chat. */
  append(chatId: string, clientId: string, userId: string | null, event: SyncEvent): Promise<Envelope> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select({ seq: chats.seq, title: chats.title }).from(chats).where(eq(chats.chatId, chatId)).for('update')
      if (!row && event.type !== 'chat.upsert') throw new Error('Unknown chat; send chat.upsert first')
      const now = new Date()
      const seq = (row?.seq ?? 0) + 1
      const title = event.type === 'chat.upsert' ? event.chat.title : row!.title
      // The first publisher owns the chat; later upserts never change that.
      await tx
        .insert(chats)
        .values({ chatId, title, seq, updatedAt: now, ownerId: userId })
        .onConflictDoUpdate({ target: chats.chatId, set: { title, seq, updatedAt: now } })
      await tx.insert(events).values({ chatId, seq, ts: now, clientId, userId, event })
      return { seq, chatId, ts: now.toISOString(), clientId, userId, event }
    })
  }

  async eventsSince(chatId: string, since: number, limit = 5000): Promise<Envelope[]> {
    const rows = await this.db
      .select()
      .from(events)
      .where(and(eq(events.chatId, chatId), gt(events.seq, since)))
      .orderBy(asc(events.seq))
      .limit(limit)
    return rows.map((r) => ({ seq: r.seq, chatId, ts: r.ts.toISOString(), clientId: r.clientId, userId: r.userId, event: r.event }))
  }
}
