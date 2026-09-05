# Users, groups, auth and sharing

Status: phases 1 to 4 implemented (September 2026), except the optional PGlite spike. `server-database.md`
landed first so every table below is written once against Drizzle and Postgres.

Today the server (`packages/server`) is an unauthenticated append-only event log with
global fan-out. The desktop app identifies itself with a per-install `clientId` and a
free-text display name from settings. Sharing is binary per chat: published or not, and
everything published is visible to every connected client.

This plan adds server-side identity, server roles (admin / user), admin-managed groups,
per-chat access control with users and groups as principals, and a one-click "default
share with" in the app.

## Architecture decisions

### Auth lives in the server, not in a proxy

The desktop client only ever needs the server URL. Every provider plugs into one
server-side interface:

```ts
interface IdentityProvider {
  id: string                       // config key, also the login URL segment
  kind: 'password' | 'oidc' | 'proxy' | 'dev'
  label: string                    // shown on the login page
  start(login: LoginAttempt, req, res): Promise<void>   // render form or redirect to IdP
  complete(login: LoginAttempt, req): Promise<Identity> // { provider, subject, email, name }
}
```

Providers, all selectable in config, any combination:

- **password**: local accounts. Email plus password hashed with Node's built-in scrypt
  (no extra dependency). Accounts are created by the admin CLI or an invite link.
- **oidc**: generic OpenID Connect via `openid-client`, authorization code with PKCE,
  confidential client (secret stays on the server). **Microsoft 365** and **Auth0** are
  presets of this provider that fill in issuer, scopes and claim mapping. Nothing is
  hardwired to Auth0; any OIDC issuer works.
- **proxy**: trusted headers from oauth2-proxy, Authelia, Pomerium or Cloudflare Access.
  The proxy fronts exactly one path, the browser-facing `/auth/login/proxy` page. It
  never sees the API or the WebSocket. The server reads the forwarded email header
  there, mints its own session token and hands it to the app; the app then talks to the
  server directly. This answers the "WebSocket through oauth2-proxy" problem by never
  sending the WebSocket through it.
- **dev**: any name, no secret. Only when explicitly enabled in config, never by
  default. Replaces today's no-auth behaviour for local testing.

### Login flow from the app (same for every provider)

1. App generates `loginId` (uuid) and a random `verifier`, stores the verifier in memory,
   and `POST /auth/login` with `{ loginId, verifierHash, clientId, clientName }`.
2. App opens the system browser at `GET /auth/login/{loginId}`. The server renders a
   plain HTML page listing the enabled providers (or goes straight to the only one).
3. Provider does its thing: password form, OIDC redirect and callback, or proxy header
   read. On success the server upserts the user, creates a session and attaches its
   token to the login attempt with status `complete`. The page says "return to the app".
4. App polls `GET /auth/login/{loginId}` every 2 s (timeout 10 min), then
   `POST /auth/login/{loginId}/claim` with `{ verifier }`. Server checks the hash,
   returns the token once, deletes the attempt.

No custom URL scheme, so it behaves identically on macOS, Windows and Linux. The
verifier binds the token to the app instance that started the login.

### Sessions and tokens

- One opaque random token per device, stored **hashed** in `sessions`, 30 day sliding
  expiry, revocable per device from Settings and by admins.
- No JWT and no access/refresh pair. Every request looks the session up in Postgres,
  which is cheap and gives instant revocation.
- Client stores the token with Electron `safeStorage` in its own file, never in
  `settings.json`.
- HTTP: `Authorization: Bearer <token>`. WebSocket: the first frame must be
  `{ type: 'auth', token }`; the server closes any socket that has not authenticated
  within 5 s. No token in a URL, works behind any reverse proxy.
- TLS is assumed to be terminated in front of the server. The server refuses to start
  with a non-`dev` provider unless `PUBLIC_URL` is https or `ALLOW_INSECURE=1`.

### Server roles

- `users.role` is `admin` or `user`. Separate from per-chat roles.
- **Bootstrap**: when a login completes and the users table is empty, that user is
  created as admin. The check and the insert run in one transaction so two simultaneous
  first logins cannot both become admin. Every later user is a regular user.
- `admins:` in config lists emails that are always admin (recovery, pre-assignment).
  Admins can promote and demote through the admin API and CLI.

### Groups

- Created, renamed, deleted and populated by **admins only**. Regular users list
  groups, see members, and pick groups when sharing. No group owner role.
- Built-in `everyone` group always exists and always contains every enabled user.

### Access control

Sharing changes are new **event types** in the chat log, keeping the append-only rule.
The server materialises them into `chat_access` and enforces on that table. Every client
with access receives the grant events too, so the UI can show who a chat is shared with
without a separate query.

- Principals: `{ type: 'user' | 'group', id }`.
- Chat roles: `owner`, `member`, `viewer`. Owner manages sharing and is set by the
  server from whoever posts the first `chat.upsert`. Member can prompt and write
  artifacts. Viewer only reads. Admins can act as owner on any chat.
- The server stamps `userId` on every envelope and no longer trusts the client-supplied
  `author` string; it fills `author` from the user's display name.
- Listing, catch-up, `events`, `relay`, `subscribe` and posting are all filtered by
  `chat_access` (user directly, or via group membership).
- Grant to an online user pushes `chat.listed` to their sockets so they catch up at
  once. Revoke pushes `chat.removed`; the client keeps its local copy but marks the
  chat as no longer shared and unsubscribes.
- Blobs require auth. They stay global and content-addressed (a hash is not
  guessable). Tying blobs to chats can come later if needed.

### Migration of existing data

Chats that exist before this ships get `owner_id = null` and a `member` grant to
`everyone`, so nothing already shared disappears. Admins can claim ownership of them.

## Data model (server, Drizzle schema)

```
users            id uuid pk, email text unique, display_name text, role text,
                 disabled bool, created_at, last_login_at
identities       provider text, subject text, user_id fk, pk (provider, subject)
credentials      user_id pk fk, password_hash text, updated_at
sessions         id uuid pk, user_id fk, token_hash text unique, client_id text,
                 client_name text, created_at, last_seen_at, expires_at, revoked_at
login_attempts   id uuid pk, verifier_hash text, client_id, client_name,
                 provider text null, status text, session_id fk null,
                 oidc_state text null, oidc_verifier text null, created_at, expires_at
invites          id uuid pk, email text, created_by fk, expires_at, used_at
groups           id uuid pk, name text unique, builtin bool, created_at
group_members    group_id fk, user_id fk, pk (group_id, user_id)
chats            + owner_id fk null
chat_access      chat_id fk, principal_type text, principal_id uuid, role text,
                 granted_by fk, granted_at, pk (chat_id, principal_type, principal_id)
```

## Protocol changes (`packages/protocol/src/sync.ts`)

- `Principal`, `ShareRole`, `ServerRole`, `UserInfo { id, email, name, role }`,
  `GroupInfo { id, name, builtin, memberCount }`.
- `SyncEvent` adds `share.grant { principal, role }` and `share.revoke { principal }`.
- `Envelope` adds `userId`. `SharedChatListing` adds `ownerId` and `role` (the caller's).
- `WsClientMessage` adds `{ type: 'auth', token }`. `WsServerMessage` adds
  `{ type: 'chat.removed', chatId }` and `hello` carries `user: UserInfo`.
- Rest: `POST /auth/login`, `GET /auth/login/:id` (browser page and app poll, by
  `Accept`), `POST /auth/login/:id/claim`, `POST /auth/logout`, `GET /me`,
  `GET /sessions`, `DELETE /sessions/:id`, `GET /directory` (users and groups the
  caller can share with), `GET /groups/:id/members`, `GET /chats/:id/access`.
  Admin: `GET/POST/PATCH/DELETE /admin/users`, `/admin/groups`, `/admin/groups/:id/members`,
  `POST /admin/invites`.

## Client changes

- `ServerSettings`: drop `name` (the server profile wins), add
  `defaultShareWith: { principal, label }[]` (labels stored so it renders offline) and
  `askBeforeShare: boolean`.
- `SyncStatus` adds `user: UserInfo | null` and `authError`.
- New local table `chat_grants` via an appended migration in `src/main/db/index.ts`,
  exposed on `Chat` as `sharing: { ownerId, grants } | null`. Written only by
  `SyncService` from `share.*` events.
- `SyncClient` sends the bearer header and the WebSocket auth frame; on 401 it clears
  the token and reports `signed-out` status instead of retrying.
- IPC (add to `types.ts`, implement in `ipc.ts`, list in preload): `auth.signIn()`,
  `auth.signOut()`, `sync.directory()`, `sync.access(chatId)`,
  `chats.share(chatId, grants)`, `chats.revoke(chatId, principal)`.
- "Mine" detection stays on `clientId` (one user may have two installs).

## Sharing UX

- Share button on the chat header opens a picker over the directory: type to search
  users and groups, choose a role, confirm. Owners get a sharing panel to change or
  revoke grants.
- **Default share with** in Settings, server section. When set, Share is one click and
  shares with the defaults straight away, with a toast naming who received it and a
  link to change. "Share with…" next to it always opens the picker. "Ask every time"
  switches back.
- Sidebar gets a "Shared with me" grouping (owner is not me) and an owner label on
  shared chats.
- Settings shows the signed-in user, sign out, and this install's other sessions.

## Server config

`packages/server/config.yml` (path via `CONFIG`), replacing the ad hoc env vars except
`DATABASE_URL` and `PORT`:

```yml
publicUrl: https://chat.example.com
admins: [trond@example.com]
auth:
  providers:
    password: { enabled: true, allowSelfSignup: false }
    microsoft:
      kind: oidc
      preset: microsoft
      tenant: <tenant-id>
      clientId: ...
      clientSecret: ${MS_CLIENT_SECRET}
    auth0:
      kind: oidc
      issuer: https://<tenant>.auth0.com/
      clientId: ...
      clientSecret: ${AUTH0_CLIENT_SECRET}
    proxy: { enabled: false, emailHeader: X-Forwarded-Email, nameHeader: X-Forwarded-User }
    dev: { enabled: false }
  allowedDomains: [example.com]    # auto-provision OIDC users from these domains
```

`${VAR}` values are read from the environment. Unknown OIDC users outside
`allowedDomains` are rejected unless invited.

## Phases

### Phase 1: identity core

Server: tables, config loader, `password` and `dev` providers, bearer middleware,
WebSocket auth handshake, login page, `/me`, sessions endpoints, admin bootstrap, admin
CLI (`users add|list|promote|disable`, `invites create`). Client: sign-in and sign-out in
Settings, safeStorage token, status shows who you are. Behaviour otherwise unchanged
(everyone authenticated still sees everything), so this ships on its own.

### Phase 2: access control and sharing

Server: `share.grant` / `share.revoke` events, `chat_access`, enforcement on every
read and write path, `everyone` group, directory and groups endpoints, admin group
management, migration of existing chats. Client: share picker, sharing panel, default
share with, revoke handling, sidebar grouping.

### Phase 3: external providers

Generic `oidc` provider with Microsoft 365 and Auth0 presets, and the `proxy` provider.
These plug into the phase 1 interface and can be built in parallel with phase 2.

### Phase 4: later, optional

Remaining: PGlite for zero-install dev.
Done: admin panel in the app's Settings (people, roles, invites, groups) for server admins;
per-topic default share lists (topic dialog, overrides the Settings default); invite-by-email
grants (`email` principals kept in `pending_grants`, converted by server-authored share events
when the account appears); magic-link sign-in (`email` provider, SMTP or log transport, one-shot
tokens on the login attempt).

## Verification

- [x] Fresh server: first login becomes admin, second becomes user (concurrent first
      logins are serialised by a table lock; not load-tested)
- [x] Unauthenticated HTTP and WebSocket are rejected; a revoked session is rejected
      on the next request; a socket without an auth frame is closed after 5 s
- [x] Token never appears in `settings.json`, logs or URLs
- [x] User without access cannot list, catch up, subscribe, relay or post to a chat;
      member cannot grant; viewer cannot prompt or relay
- [x] Grant to a user or group makes the chat appear for an online member without
      restart; revoke removes it from "Shared with me" and unsubscribes (verified with
      two app instances)
- [x] Default share with: one click shares with the configured principals; toast and
      sharing panel agree with `/chats/:id/access`
- [x] Existing pre-auth chats remain visible to everyone after upgrade; admin can claim
- [x] OIDC login verified against a local mock issuer (PKCE, state, replay and
      tampering refused, domain allow-list, identity linking); proxy login verified with
      forwarded headers and refused without them
- [ ] OIDC login against real Microsoft Entra and Auth0 tenants (needs tenant credentials)
- [ ] `pnpm typecheck` clean
