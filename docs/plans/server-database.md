# Server database: move to Postgres with Drizzle

Status: implemented (September 2026). Kept for the reasoning; `auth-and-sharing.md` builds on it.

Scope: the sync server in `packages/server` only. The desktop app keeps its local
better-sqlite3 database in `src/main/db`; it is local-first and single-user, and
nothing here touches it.

## Where we are

The server stores everything in one SQLite file (`log.db`) through hand-written SQL in
`packages/server/src/store.ts`: three tables (chats, events, blobs) and about ten
queries. Blob bytes live on disk next to it. Schema creation is `CREATE TABLE IF NOT
EXISTS` at startup; there is no migration history.

This has been fine because the server is a dumb relay. Auth and sharing change that:
the server becomes the owner of identity and access control, adds roughly eight
tables and thirty queries, and becomes something a team depends on. That is the point
where we want a database with real concurrency, a migration history, and ordinary
backup and hosting options.

## Decision

- **Postgres** as the server database. Standard, hosted everywhere, one process can
  serve several server instances later, and `LISTEN/NOTIFY` gives a path to multi-instance
  WebSocket fan-out if we ever need it.
- **Drizzle ORM** on top, with `drizzle-kit` generated SQL migrations checked into the
  repo and applied by the server at startup through Drizzle's migrator. Drizzle is a
  thin typed layer over SQL: the schema is TypeScript, queries are typed, there is no
  query engine binary, and the generated migrations are plain `.sql` files we can read
  and hand-edit. That matches how this codebase already thinks about schema changes.
- **Driver**: `postgres` (postgres.js). Small, fast, no native build.
- **Blobs stay on disk** behind a small `BlobStore` interface. Content-addressed files do
  not belong in Postgres. An S3-compatible implementation can be added behind the same
  interface later without a schema change.

### Alternatives considered

- **Keep SQLite, add Drizzle now, switch dialect later.** Drizzle schema modules are
  dialect specific (`sqliteTable` vs `pgTable`) and column types differ, so the switch
  is a rewrite of every table and migration anyway. Doing that after auth and sharing
  means rewriting eight more tables. Rejected.
- **Prisma.** Heavier runtime, migrations are tied to the provider, and its query API is
  further from SQL than we want for the event log queries. Rejected.
- **Kysely.** Excellent type safety and the most dialect-portable query builder, but no
  schema-as-code and migrations are hand written. Reasonable second choice; Drizzle wins
  on the migration workflow.
- **Embedded Postgres via PGlite** for zero-install dev and tiny installs. Drizzle has a
  PGlite driver, so the same schema and migrations would run against a directory on
  disk without Docker. Worth evaluating in a spike once the Postgres port is done. Not
  the baseline because it is single-connection and still young.

## Ordering: database first

Do this refactor before auth and sharing, for three reasons:

1. Auth and sharing is almost entirely new tables and queries. Written once against
   Drizzle and Postgres they are done; written against raw SQLite first they get
   rewritten within weeks.
2. The data to migrate is smallest now: three tables, no users, no access rows. A
   one-off import script covers it. After auth ships, a migration has to move sessions,
   grants and identities without logging anyone out.
3. The port is small. Store is about 130 lines. Expect half a day including the
   compose file, import script and README changes.

The cost is that local development now needs a Postgres. `docker compose up -d` covers
it, and the PGlite spike may remove even that.

## Plan

### 1. Dependencies and layout

- Add `drizzle-orm`, `postgres`, and `drizzle-kit` (dev) to `packages/server`.
- `packages/server/src/db/schema.ts`: Drizzle schema. `packages/server/src/db/index.ts`:
  connection from `DATABASE_URL`, runs migrations on startup.
- `packages/server/drizzle/`: generated migrations. `drizzle.config.ts` at the package
  root points at the schema and this folder.
- `docker-compose.yml` at the repo root with a `db` service (Postgres 17, volume,
  port 5432). The server defaults `DATABASE_URL` to the compose credentials so `pnpm server` needs no env setup.

### 2. Schema (port of today's tables)

```
chats       chat_id uuid pk, title text, seq int, updated_at timestamptz
events      chat_id uuid, seq int, ts timestamptz, client_id text, event jsonb,
            pk (chat_id, seq)
blobs       hash text pk, media_type text, size int, created_at timestamptz
```

`event` becomes `jsonb` so sharing and admin queries can filter on event type without
a full scan. Everything else keeps its current shape and the wire protocol is unchanged.

### 3. Store port

Rewrite `store.ts` against Drizzle, same public methods. `append` keeps its single
transaction that bumps `chats.seq` and inserts the event. Blob methods move to
`blob-store.ts` behind the `BlobStore` interface with the filesystem implementation.

### 4. Import script

`packages/server/scripts/import-sqlite.ts`: reads `log.db` with better-sqlite3, inserts
into Postgres in one transaction, verifies row counts, refuses to run if the target
already has chats. Blob files are left in place, the directory layout is unchanged.
Run once per existing install; then better-sqlite3 leaves the server's dependencies.

### 5. Scripts and docs

- `pnpm server` keeps working: the dev script fails fast with a clear message if
  `DATABASE_URL` is unset or the database is unreachable.
- `pnpm --filter @ai-chat-tool/server db:generate` to create a migration after a
  schema change, `db:migrate` to apply without starting the server.
- README "Sharing chats" section: replace the one-line start instruction with compose
  plus server. CLAUDE.md: replace the SQLite server note with "schema in
  `packages/server/src/db/schema.ts`, never edit a generated migration, run
  `db:generate` instead".

### 6. Verification

- [x] Fresh Postgres, server starts, migrations apply, `/health` ok
- [ ] Two desktop instances share a chat, stream, exchange images and artifacts
- [x] Import script moves an existing `log.db`; a second run refuses; catch-up returns the imported events
- [x] Restarting the server re-runs migrations as a no-op
- [x] Ten concurrent appends to one chat get distinct consecutive sequence numbers
- [x] `pnpm typecheck` clean
