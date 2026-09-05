import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import * as schema from './schema.ts'
import { serverMeta } from './schema.ts'

/** Used when DATABASE_URL is unset; matches docker-compose.yml at the repo root. */
export const DEFAULT_DATABASE_URL = 'postgres://ai_chat:ai_chat@localhost:5432/ai_chat'

export const MIGRATIONS_DIR = new URL('../../drizzle', import.meta.url).pathname

export function databaseUrl(): { url: string; fromEnv: boolean } {
  const url = process.env.DATABASE_URL
  return url ? { url, fromEnv: true } : { url: DEFAULT_DATABASE_URL, fromEnv: false }
}

export function createDb(url: string) {
  const client = postgres(url, { max: 10, onnotice: () => {} })
  const db = drizzle(client, { schema })
  return { db, client }
}

export type Db = ReturnType<typeof createDb>['db']

export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR })
}

/** Stable id of this database: created once, so clients can tell a restart from a wipe. */
export async function instanceId(db: Db): Promise<string> {
  await db.insert(serverMeta).values({ key: 'instance_id', value: randomUUID() }).onConflictDoNothing()
  const [row] = await db.select({ value: serverMeta.value }).from(serverMeta).where(eq(serverMeta.key, 'instance_id'))
  return row.value
}

/** Rewrites connection errors into something actionable for `pnpm server`. */
export function describeDbError(err: unknown, url: string): string {
  const e = err as NodeJS.ErrnoException
  const target = url.replace(/\/\/[^@]*@/, '//***@')
  if (e.code === 'ECONNREFUSED') return `cannot reach Postgres at ${target}. Start it with \`docker compose up -d\` or set DATABASE_URL.`
  if (e.code === '28P01') return `Postgres rejected the credentials in DATABASE_URL (${target}).`
  if (e.code === '3D000') return `database in DATABASE_URL does not exist (${target}).`
  return `${e.message ?? String(err)} (${target})`
}
