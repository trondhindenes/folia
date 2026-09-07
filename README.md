# Folia

Desktop client for AI chats and research. Electron + React + TypeScript, backed by the
Claude Agent SDK.

## Concepts

- **Chat** – a conversation with a title, a model, keyword tags and any number of artifacts.
  Tags are plain keywords; `key=value` is accepted for the few structured dimensions that need it.
  Machine properties such as import origin live in chat metadata (the info button in the header),
  not in tags.
- **Artifact** – a markdown file that belongs to one chat. The assistant can create and edit
  artifacts through a tool; you can also create and edit them by hand in the artifact panel.
- **Topic** – a folder that groups chats. Topic tags are inherited by every chat inside it
  (shown dashed in the chat header). A topic can carry a system prompt: standing instructions
  appended to the assistant's system prompt on every turn of every chat in the topic. It is sent
  per request, so edits apply to the next message in existing chats too. A topic can also carry its
  own default share list, which overrides the one in Settings for chats inside it.
- **Summary** – the Summarize button asks the model for a summary of the chat and writes it to
  the `SUMMARY.md` artifact.

## Running

```sh
pnpm install
pnpm dev        # dev server with hot reload
pnpm build      # production build into out/
pnpm package    # build and package dist/ (unsigned arm64 DMG and zip; `pnpm package:dir` for the bare Folia.app)
pnpm typecheck
```

`pnpm dev` first runs `scripts/dev-app-name.mjs`, which renames the Electron binary's bundle in
`node_modules` so macOS shows "Folia" instead of "Electron" in the menu bar and Dock.

Authentication uses your existing Claude Code login (`claude` CLI). No API key is needed. The app does not bundle Claude Code: it runs the `claude` installed on your machine (found automatically, or set the path under Settings → Assistant), so install it and sign in once before the first chat.
Set `ANTHROPIC_API_KEY` in the environment if you prefer key based auth; the SDK picks it up.

## Data

Everything lives under the Electron user data directory:

```
~/Library/Application Support/folia/data/
  app.db                       SQLite: topics, chats, messages, tags, artifact index
  chats/<chatId>/artifacts/    markdown files
```

The Claude Agent SDK keeps its own session transcripts under `~/.claude/projects/`, keyed by
the chat directory. If a session can't be resumed the app rebuilds context from its own
message history, so the SQLite database is the source of truth.

## Web access

Settings has an "Assistant" section with a Web access toggle, on by default. When on, the
assistant can use the Agent SDK's built-in WebSearch and WebFetch tools. Searches and fetched
pages are shown under the reply while it streams and as chips afterwards. The turn's system
prompt tells the model to cite sources.

## Images

Paste, drop, or attach images in the composer (up to 8 per message). Large images are downscaled
in the renderer to 2000px on the long edge before sending. Files are stored under
`chats/<chatId>/attachments/` and served to the UI through the `attachment://` protocol. Images
are sent to the model as image content blocks and stay in the session context on later turns.

## Slash commands

Type `/` in the composer to see commands.

- `/claude-import <text>` – imports a session from the local Claude Code session catalog
  (`~/.claude/projects`) as a new chat in the current topic. Every word you type must match the
  session title, first prompt, working directory or session id; the whole catalog is searched and
  the 30 newest matches are shown. The transcript is collapsed into
  user/assistant turns with one-line notes for tool calls. The session is forked so continuing the
  chat resumes the fork with full context and never writes to the original session. Imported chats
  get a `claude-code` tag; the session id, working directory and branch are stored as chat
  metadata and are searchable.

## Search and indexing

Settings (gear icon in the sidebar) has a "Search and indexing" section. When enabled, the app
downloads a pinned Typesense server build into the data directory, starts it on launch, stops it
on quit, and indexes every completed turn and every artifact write. Chat tags and inherited
topic tags are stored on each document, so search can filter by tag. Editing tags, moving a
chat between topics, or editing topic tags reindexes the affected chats. Cmd+K opens search.

Typesense files live in `data/typesense/` (binary, data, logs, pid file). Only the "binary"
runtime exists today; Docker is a placeholder in the settings UI.

## Sharing chats (prototype)

The app stays local-first. A chat can be published to a sync server so other clients can see it
and take part. Models keep running on each person's machine: the client that sends a prompt runs
the turn and streams the reply to the server, which fans it out to everyone else.

```sh
docker compose up -d            # local Postgres 17 for the server (volume ai-chat-db)
pnpm server                     # starts packages/server on http://localhost:8787 (blobs in packages/server/data)
```

The server keeps its event log in Postgres and connects to the compose database by default;
set `DATABASE_URL` (or `databaseUrl` in `config.yml`) for anything else. Migrations under `packages/server/drizzle/` are applied on
startup. If you ran the server before it used Postgres, move the old `log.db` once with
`pnpm --filter @ai-chat-tool/server db:import-sqlite`.

Then in Settings, set the server URL and choose Sign in. The app opens the server's sign-in page in
your browser; once you are signed in there, the app picks up a session token and stores it encrypted
with the OS keychain (never in `settings.json`).

"Share" in a chat header uploads the chat's history and artifacts, subscribes to changes, and grants
access to the people and groups you pick. Whoever shares a chat owns it; members can prompt and edit
artifacts, viewers only read. Set **Default share with** in Settings and Share becomes one click,
with a toast naming who got it and a link to change that. The `…` button next to Share always opens
the picker. Once shared, the "Shared" badge opens the access list where the owner can add, change or
revoke grants. You can also type an email address that has no account yet: the grant waits, marked
pending, and turns into a real grant the moment that person signs in through any provider. "Stop
sharing" in that dialog unpublishes the chat: everyone else loses access, you keep your copy, and
sharing it again later reopens the same log on the server instead of re-uploading. Chats other
people shared with you appear under "Shared with me" in the sidebar. When your access is revoked
the local copy stays but stops syncing.

Sharing state belongs to one server and one account. Changing the server URL, signing out, signing in
as someone else, or having the session revoked clears every "shared" badge, owner and grant copy, and
the default share lists; the chats themselves stay. Signing back in re-marks exactly the chats that
server lists for that account, and sharing a chat again asks the server whether it already holds the
log (reopen) or not (upload). The server sends a stable instance id that changes when its database is
wiped, so a wipe is treated like a server change too. "Forget this server" in Settings is the
breakglass for a server that is gone: it clears the URL, session, badges and default lists at once.

Sharing changes are events in the chat's log like everything else, so every participant sees who
has access; the server materialises them into an access table it enforces on every read and write.
Server admins see every chat. Groups are created and populated by admins, either in the app (a
"Server administration" section appears in Settings for admins: people, roles, invite links, groups),
in the browser at `<publicUrl>/admin` (same providers to sign in, a cookie scoped to `/admin`, plain
forms; also shows every shared chat with its owner and grants, and lets an admin hand a chat over),
or with `admin groups …` below; the built-in `everyone` group contains every user. Chats shared before ownership existed are
readable by everyone; an admin can claim them (`POST /chats/:id/owner`).

### Server accounts

Without a `config.yml` the server runs with development defaults: email and password sign-in with
open self-signup on `http://localhost`. The first person to sign in becomes the server admin; everyone
after that is a regular user. For anything beyond your own machine copy
`packages/server/config.example.yml` to `packages/server/config.yml` (or point `CONFIG` at it), set
`publicUrl` (https, with TLS terminated in front of the server), turn self-signup off, and create
accounts with the admin CLI or invite links.

Every setting can also come from the environment, which wins over the file: `AI_CHAT_PUBLIC_URL`,
`AI_CHAT_AUTH__PROVIDERS__MICROSOFT__CLIENT_SECRET` and so on (`__` separates path segments; the
header of `config.example.yml` has the rules). `PORT` and `DATABASE_URL` work without the prefix. A
container can therefore run without a file at all; as soon as any `AI_CHAT_*` variable other than
port, data dir or database URL is set, the development defaults no longer apply and a sign-in
provider must be enabled explicitly. `drizzle-kit` (`db:generate`) runs outside the server and reads
only `DATABASE_URL`. To see what the server will actually use:

```sh
pnpm --filter @ai-chat-tool/server admin config      # effective configuration, secrets masked
```

Admin CLI:

```sh
pnpm --filter @ai-chat-tool/server admin users list
pnpm --filter @ai-chat-tool/server admin users add alice@example.com --name Alice   # prompts for a password
pnpm --filter @ai-chat-tool/server admin invites create bob@example.com             # prints a one-time link
pnpm --filter @ai-chat-tool/server admin users promote bob@example.com
pnpm --filter @ai-chat-tool/server admin groups create "Team A"
pnpm --filter @ai-chat-tool/server admin groups add "Team A" bob@example.com
```

Passwords are hashed with scrypt. Session tokens are random, stored hashed on the server, expire
after 30 days of inactivity, and can be revoked per device. The WebSocket sends the token as its
first frame, so nothing sensitive travels in URLs and the server works behind any reverse proxy. A
`dev` provider (any name, no secret) exists for local testing and is off unless enabled in config.

### Passwordless sign-in

The `email` provider sends a one-time sign-in link (nodemailer over SMTP; `transport: log` prints
the link to the server log for development). People in `allowedDomains` get an account on first
use; the page shows the same "check your inbox" message whether or not an address is known, and each
address gets at most three links per quarter hour.

### Single sign-on

Any OpenID Connect issuer works through the `oidc` provider kind (authorization code with PKCE; the
client secret never leaves the server). `microsoft` and `auth0` are presets that only need the
tenant id or Auth0 domain plus client id and secret; `config.example.yml` shows all three, and the
redirect URI to register is `<publicUrl>/auth/callback/<provider id>`. People whose email domain is in
`allowedDomains` get an account on first sign-in; everyone else needs an existing account or invite.
Several providers can be enabled at once and the login page offers all of them; one person can sign
in through any of them and stays one account, matched by email.

If you already run an authenticating reverse proxy (oauth2-proxy, Authelia, Pomerium, Cloudflare
Access), enable the `proxy` provider and put only `<publicUrl>/auth/login/*/proxy/start` behind it.
The server reads the proxy's identity headers there and issues its own session token; the API and
the WebSocket stay reachable directly with that token, so the proxy never has to pass WebSocket
traffic or app requests.

How it works: every shared chat is an append-only event log on the server with per-chat sequence
numbers (`packages/protocol/src/sync.ts`). Turns are independent units (prompt + reply) ordered by
when the server received the prompt, so two people can prompt concurrently; a reply backfills under
its own prompt. Streaming deltas are relayed but never stored. Images travel through a
content-addressed blob store. After another client completes a turn, this client rebuilds model
context from history on its next prompt instead of resuming its own SDK session.

To try it alone, run a second instance with its own data directory:

```sh
pnpm build && AI_CHAT_DATA_DIR=$HOME/tmp/ai-chat-second pnpm exec electron .
```

## Architecture

The repository is a pnpm workspace: the desktop app at the root, `packages/protocol` (domain
model and wire protocol, imported by both sides) and `packages/server` (sync server).

```
packages/protocol/src/     domain model, IPC contract, sync wire protocol
packages/server/src/       sync server: event log (Postgres via Drizzle), blob store, WebSocket fan-out
packages/server/src/auth/  users, groups, sessions, sign-in providers, login pages, admin routes; cli.ts is the admin CLI
packages/server/src/access.ts  chat owners and grants: who may list, read, write and share
packages/server/src/admin/ui.ts  browser admin pages at /admin (cookie session, server-rendered forms)
packages/server/drizzle/   generated SQL migrations (pnpm --filter @ai-chat-tool/server db:generate)
src/main/
  db/                      better-sqlite3, migrations in code
  repos/                   topics, chats, messages, tags, artifacts
  ai/provider.ts           ChatProvider interface (multi-provider seam)
  ai/claude-agent.ts       Claude Agent SDK implementation + artifact MCP tools
  ai/tasks.ts              title generation, summarization
  ai/claude-sessions.ts    Claude Code session catalog listing + import
  settings.ts              settings.json store
  search/service.ts        Typesense lifecycle + indexing queue (no-op when disabled)
  search/typesense-*.ts    binary download, process manager, client wrapper
  search/documents.ts      builds index documents from chats, messages, artifacts
  sync/service.ts          publishes local changes to shared chats, applies remote events, browser sign-in
  sync/client.ts           HTTP + WebSocket client with reconnect and session token
  auth/token-store.ts      server session token, encrypted with safeStorage
  ipc.ts                   ipcMain handlers, streaming events to renderer
src/preload/               contextBridge: window.api, window.events
src/renderer/src/          React UI, zustand store
```

The renderer only talks to `window.api` (request/response) and `window.events` (push).
Moving to client/server means replacing the preload implementation of that same contract
with HTTP + WebSocket calls.
