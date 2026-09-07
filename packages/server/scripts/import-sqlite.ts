// One-off import of a pre-Postgres `log.db` (better-sqlite3) into the Postgres
// database. Blob files are left where they are. Refuses to run against a database
// that already holds chats.
//
//   pnpm --filter @ai-chat-tool/server db:import-sqlite [path/to/log.db]
import Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { SyncEvent } from '@ai-chat-tool/protocol'
import { createDb, describeDbError, runMigrations } from '../src/db/index.ts'
import { loadConfig } from '../src/config.ts'
import { blobs, chats, events } from '../src/db/schema.ts'

const config = loadConfig()
const dataDir = config.dataDir
const file = process.argv[2] ? resolve(process.argv[2]) : join(dataDir, 'log.db')
if (!existsSync(file)) {
  console.error(`no such file: ${file}`)
  process.exit(1)
}

const sqlite = new Database(file, { readonly: true })
const srcChats = sqlite.prepare('SELECT chat_id, title, seq, updated_at FROM chats').all() as {
  chat_id: string
  title: string
  seq: number
  updated_at: string
}[]
const srcEvents = sqlite.prepare('SELECT chat_id, seq, ts, client_id, event FROM events ORDER BY chat_id, seq').all() as {
  chat_id: string
  seq: number
  ts: string
  client_id: string
  event: string
}[]
const srcBlobs = sqlite.prepare('SELECT hash, media_type, size, created_at FROM blobs').all() as {
  hash: string
  media_type: string
  size: number
  created_at: string
}[]
sqlite.close()

const url = config.databaseUrl
const { db, client } = createDb(url)
try {
  await runMigrations(db)
  const existing = await db.$count(chats)
  if (existing > 0) throw new Error(`target database already holds ${existing} chat(s); refusing to import`)

  const chunk = <T>(rows: T[], n: number): T[][] => Array.from({ length: Math.ceil(rows.length / n) }, (_, i) => rows.slice(i * n, i * n + n))

  await db.transaction(async (tx) => {
    for (const c of srcChats) await tx.insert(chats).values({ chatId: c.chat_id, title: c.title, seq: c.seq, updatedAt: new Date(c.updated_at) })
    for (const batch of chunk(srcEvents, 500)) {
      await tx.insert(events).values(
        batch.map((e) => ({ chatId: e.chat_id, seq: e.seq, ts: new Date(e.ts), clientId: e.client_id, event: JSON.parse(e.event) as SyncEvent }))
      )
    }
    for (const batch of chunk(srcBlobs, 500)) {
      await tx.insert(blobs).values(batch.map((b) => ({ hash: b.hash, mediaType: b.media_type, size: b.size, createdAt: new Date(b.created_at) })))
    }
  })

  const counts = { chats: await db.$count(chats), events: await db.$count(events), blobs: await db.$count(blobs) }
  const expected = { chats: srcChats.length, events: srcEvents.length, blobs: srcBlobs.length }
  for (const k of Object.keys(expected) as (keyof typeof expected)[]) {
    if (counts[k] !== expected[k]) throw new Error(`${k}: imported ${counts[k]}, expected ${expected[k]}`)
  }
  console.log(`imported ${counts.chats} chats, ${counts.events} events, ${counts.blobs} blob records from ${file}`)
} catch (err) {
  console.error((err as NodeJS.ErrnoException).code ? describeDbError(err, url) : (err as Error).message)
  process.exitCode = 1
} finally {
  await client.end()
}
