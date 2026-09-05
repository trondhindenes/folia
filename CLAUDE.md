# AI Chat Tool

Electron desktop client for AI chats and research. See README.md for concepts and layout.

## Commands
- `pnpm dev` – run with hot reload. `pnpm typecheck` – strict TS for main, renderer and server. `pnpm build` – production build to `out/`. `pnpm server` – sync server.

## Conventions
- `packages/protocol/src/types.ts` is the single contract between main and renderer; `sync.ts` next to it is the wire protocol with the server. Add new IPC methods there first, then implement in `src/main/ipc.ts` and list the method name in `src/preload/index.ts`.
- Sharing: every write path on a chat that others should see (prompt, deltas, completion, artifacts, title/tags) must call the matching `SyncService` publish hook in `src/main/ipc.ts`. Remote events are applied by `SyncService` directly through the repos, never through IPC handlers, so they cannot loop back. The local copy of owner and grants lives in `chats.sharing` (JSON) and is written only by `SyncService`; it is cleared whenever the server URL, server instance id (from `hello`) or signed-in account changes (`meta` keys `sync.server` / `sync.identity`), and on sign-out, and rebuilt from the server's listing on the next sign-in.
- Server: `docker compose up -d` then `pnpm server`. Every route except `/health`, `/auth/*` and `/invite/*` requires a session token; the WebSocket's first frame must be `auth`. The only cookie is the admin pages' session (`admin_session`, path `/admin`, HTML requests only); the JSON API stays bearer-only and browser POSTs to `/admin` must pass `sameOrigin`. Sign-in providers implement `IdentityProvider` in `packages/server/src/auth/providers.ts` and are enabled in `config.yml` (`config.example.yml` documents it). The server stamps `author`, `userId` and share labels on events from the session; never trust client-supplied identity. Access: `packages/server/src/access.ts` decides owner/member/viewer from `chats.owner_id` and `chat_access`; every chat route and WebSocket subscription must go through it, and any new event type needs a minimum role in `neededRole`. Sharing changes are `share.grant`/`share.revoke`/`share.close` events, never direct table edits; when the server itself must change access (pending email grants resolving), it appends events with `clientId: 'server'`. Events are append-only; never mutate stored events, add new event types instead.
- Server schema lives in `packages/server/src/db/schema.ts` (Drizzle, Postgres). After changing it run `pnpm --filter @ai-chat-tool/server db:generate`; never edit a generated migration under `packages/server/drizzle/`, add a new one. Blob bytes go through the `BlobStore` interface in `packages/server/src/blob-store.ts`.
- Main owns all data and model access. The renderer never touches the filesystem or the SDK.
- Streaming replies: main emits `message:delta` then a final `message:updated`; the store applies both.
- Per-turn instructions (topic system prompt) travel as `TurnInput.instructions`; the base prompt lives in `src/main/ai/claude-agent.ts`. Never persist composed prompts.
- Agent SDK sessions always run with `strictMcpConfig: true` so the user's claude.ai connectors are never loaded; only the in-process artifacts MCP server and, when enabled, the built-in WebSearch/WebFetch tools are available.
- Model access goes through the `ChatProvider` interface in `src/main/ai/provider.ts`. Do not import the Agent SDK outside `src/main/ai/`.
- Schema changes: append a new SQL string to `MIGRATIONS` in `src/main/db/index.ts`; never edit an existing one.
- Tags are keywords (`value` empty); never put provenance or paths in tags, use `Chat.metadata`. Metadata is indexed via the `meta` field in `src/main/search/documents.ts`.
- Artifacts are markdown files on disk plus an index row in SQLite; always go through `src/main/repos/artifacts.ts`.
- Search: every write path that changes indexed content or denormalised fields (message complete, artifact write/delete, chat title/tags/topic, topic tags) must call the matching `SearchService` hook in `src/main/ipc.ts`. The service is a no-op when search is disabled.
- Typesense version is pinned in `src/main/search/typesense-binary.ts`; the collection name carries a schema version suffix. Bump it when the schema changes.
- Slash commands are declared in `src/renderer/src/lib/commands.ts` and handled in `CommandPopup.tsx`. Add new ones there; keep the heavy lifting in main.
- Auth is the user's Claude Code login. `ANTHROPIC_API_KEY` is intentionally not required.
