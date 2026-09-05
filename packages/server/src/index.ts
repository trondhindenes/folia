// Sync server: one process, one Postgres database, one blob dir. Every request
// except sign-in carries a session token (src/auth); every chat route is
// checked against the chat's owner and grants (src/access.ts).
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import type { PostEventBody, PostRelayBody, ShareRole, SyncEvent, UserInfo, WsClientMessage, WsServerMessage } from '@ai-chat-tool/protocol'
import { createDb, databaseUrl, describeDbError, instanceId, runMigrations } from './db/index.ts'
import { FileBlobStore } from './blob-store.ts'
import { Store } from './store.ts'
import { loadConfig } from './config.ts'
import { AuthService, toUserInfo } from './auth/service.ts'
import { buildProviders } from './auth/providers.ts'
import { AuthRoutes, type Principal } from './auth/routes.ts'
import { AccessService, atLeast, type Actor } from './access.ts'
import { HttpError, json, readBody, readJson, wantsHtml, type Req, type Res } from './http.ts'
import { AdminUi } from './admin/ui.ts'

const PORT = Number(process.env.PORT ?? 8787)
const DATA_DIR = process.env.DATA_DIR ?? new URL('../data', import.meta.url).pathname
const MAX_BLOB_BYTES = 10 * 1024 * 1024
const WS_AUTH_TIMEOUT_MS = 5000
const SERVER_ID = randomUUID()
let INSTANCE_ID = ''

function log(msg: string): void {
  console.log(`${new Date().toISOString().slice(11, 19)} ${msg}`)
}

const config = loadConfig(PORT)
const { url: dbUrl, fromEnv: dbFromEnv } = databaseUrl()
const { db, client: dbClient } = createDb(dbUrl)
const store = new Store(db)
const blobStore = new FileBlobStore(db, join(DATA_DIR, 'blobs'))
const auth = new AuthService(db, config)
const access = new AccessService(db)
const providers = buildProviders(config.providers, auth, config.publicUrl, log)
const authRoutes = new AuthRoutes(auth, providers, config, log)
const adminUi = new AdminUi(auth, access, store, authRoutes, config, log)

interface Socket {
  chats: Set<string>
  user: UserInfo
}
const sockets = new Map<WebSocket, Socket>()

// ---- logging: one line per meaningful thing, never per streamed delta ----
const streams = new Map<string, { chars: number; startedAt: number }>() // replyId -> progress
const prompts = new Map<string, number>() // replyId -> prompt time

async function chatLabel(chatId: string): Promise<string> {
  const title = (await store.getChat(chatId))?.title
  return title ? `"${title.length > 40 ? title.slice(0, 37) + '...' : title}"` : chatId.slice(0, 8)
}

function short(text: string, n = 70): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 3) + '...' : t
}

function seconds(fromMs: number | undefined): string {
  return fromMs ? ` in ${((Date.now() - fromMs) / 1000).toFixed(1)}s` : ''
}

function send(ws: WebSocket, msg: WsServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
}

/** To every socket following the chat. Subscriptions are only granted to users with access. */
function broadcast(chatId: string, msg: WsServerMessage): void {
  for (const [ws, s] of sockets) if (s.chats.has(chatId)) send(ws, msg)
}

/** Tell every online user who can see the chat that it exists (or changed title). */
async function announce(chatId: string): Promise<void> {
  const allowed = await access.usersWithAccess(chatId)
  for (const [ws, s] of sockets) {
    if (!allowed.has(s.user.id) && s.user.role !== 'admin') continue
    const listing = await access.listing(chatId, actorOf(s.user))
    if (listing) send(ws, { type: 'chat.listed', chat: listing })
  }
}

/** After a revoke: drop subscriptions of users who lost access and tell them. */
async function evict(chatId: string): Promise<void> {
  const allowed = await access.usersWithAccess(chatId)
  for (const [ws, s] of sockets) {
    if (!s.chats.has(chatId) || allowed.has(s.user.id) || s.user.role === 'admin') continue
    s.chats.delete(chatId)
    send(ws, { type: 'chat.removed', chatId })
  }
}

function actorOf(u: UserInfo): Actor {
  return { id: u.id, role: u.role }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Minimum role each event type needs on an existing chat. */
function neededRole(ev: SyncEvent, closed: boolean): ShareRole {
  switch (ev.type) {
    case 'share.grant':
    case 'share.revoke':
    case 'share.close':
      return 'owner'
    case 'chat.upsert':
      return closed ? 'owner' : 'member' // reopening is the owner's call
    default:
      return 'member'
  }
}

async function handle(req: Req, res: Res): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const parts = url.pathname.split('/').filter(Boolean)
  const method = req.method ?? 'GET'

  if (method === 'GET' && url.pathname === '/health') {
    return json(res, 200, { ok: true, serverId: SERVER_ID, providers: providers.map((p) => ({ id: p.id, kind: p.kind, label: p.label })) })
  }

  // Browser admin pages: cookie session, HTML in and out. The JSON API below stays bearer-only.
  if (parts[0] === 'admin' && wantsHtml(req)) {
    const viewer = await authRoutes.principal(req, true)
    if (await adminUi.handle(req, res, url, parts, viewer)) return
  }

  const principal = await authRoutes.principal(req)
  if (await authRoutes.handle(req, res, url, parts, principal)) return
  if (!principal) {
    if (authRoutes.isPublic(parts)) return json(res, 404, { error: 'Not found' })
    return json(res, 401, { error: 'Sign in required' })
  }
  await handleApi(req, res, url, parts, method, principal)
}

async function handleApi(req: Req, res: Res, url: URL, parts: string[], method: string, principal: Principal): Promise<void> {
  const user = toUserInfo(principal.user)
  const actor = actorOf(user)
  const by = user.name

  if (parts[0] === 'chats') {
    if (method === 'GET' && parts.length === 1) return json(res, 200, await access.listFor(actor))
    const chatId = parts[1]
    if (!chatId || !UUID.test(chatId)) return json(res, 400, { error: 'Bad chat id' })
    const role = await access.roleFor(chatId, actor)

    if (method === 'GET' && parts[2] === 'events') {
      if (!role) return json(res, 403, { error: 'No access to this chat' })
      const since = Number(url.searchParams.get('since') ?? 0)
      const events = await store.eventsSince(chatId, Number.isFinite(since) ? since : 0)
      if (events.length) log(`catch-up ${await chatLabel(chatId)} for ${by}: ${events.length} events after seq ${since}`)
      return json(res, 200, events)
    }
    if (method === 'GET' && parts[2] === 'access') {
      if (!role) return json(res, 403, { error: 'No access to this chat' })
      return json(res, 200, await access.access(chatId, actor))
    }
    if (method === 'POST' && parts[2] === 'owner') {
      // Admin: claim or hand over a chat, mainly for chats from before ownership existed.
      if (user.role !== 'admin') return json(res, 403, { error: 'Admin only' })
      const b = await readJson<{ userId?: string }>(req)
      const target = b.userId ? await auth.getUser(b.userId) : principal.user
      if (!target || !(await store.getChat(chatId))) return json(res, 404, { error: 'Not found' })
      await access.setOwner(chatId, target.id)
      log(`owner ${await chatLabel(chatId)}: set to ${target.displayName} by ${by}`)
      return json(res, 200, await access.access(chatId, actor))
    }
    if (method === 'POST' && parts[2] === 'events') {
      const body = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString('utf8')) as PostEventBody
      if (!body.clientId || !body.event?.type) return json(res, 400, { error: 'clientId and event required' })
      const ev = body.event
      const existing = await store.getChat(chatId)
      if (existing && !atLeast(role, neededRole(ev, !!existing.closedAt))) return json(res, 403, { error: role ? 'Your role on this chat does not allow that' : 'No access to this chat' })
      if (existing?.closedAt && ev.type !== 'chat.upsert' && ev.type !== 'share.close') return json(res, 409, { error: 'Sharing is stopped for this chat; share it again first' })
      if (ev.type === 'share.close' && !existing) return json(res, 409, { error: 'Unknown chat' })
      if (!existing && ev.type !== 'chat.upsert') return json(res, 409, { error: 'Unknown chat; send chat.upsert first' })
      // The author is whoever holds the session, never what the client claims.
      if (ev.type === 'turn.prompt' || ev.type === 'artifact.write' || ev.type === 'artifact.delete') ev.author = by
      if (ev.type === 'share.grant' || ev.type === 'share.revoke') {
        const p = ev.principal
        const okId = p?.type === 'email' ? typeof p.id === 'string' && p.id.length < 320 : UUID.test(p?.id ?? '')
        if (!p || !['user', 'group', 'email'].includes(p.type) || !okId) return json(res, 400, { error: 'principal {type, id} required' })
        if (ev.type === 'share.grant' && ev.role !== 'member' && ev.role !== 'viewer') return json(res, 400, { error: 'role must be member or viewer' })
        const label = await access.resolvePrincipal(ev.principal)
        if (!label) return json(res, 404, { error: ev.principal.type === 'email' ? 'That is not a valid email address' : 'No such user or group' })
        if (ev.principal.type === 'user' && ev.principal.id === existing?.ownerId) return json(res, 409, { error: 'The owner always has access' })
        if (ev.principal.type === 'email') {
          // Someone who already has an account is granted directly.
          const known = await auth.findUserByEmail(label)
          if (known) {
            if (known.id === existing?.ownerId) return json(res, 409, { error: 'The owner always has access' })
            ev.principal = { type: 'user', id: known.id }
            ev.label = known.displayName
          } else {
            ev.principal = { type: 'email', id: label }
            ev.label = label
          }
        } else ev.label = label
      }
      try {
        const envelope = await store.append(chatId, body.clientId, user.id, ev)
        if (ev.type === 'share.grant') await access.applyGrant(chatId, ev.principal, ev.role, user.id)
        if (ev.type === 'share.revoke') await access.applyRevoke(chatId, ev.principal)
        if (ev.type === 'share.close') await access.close(chatId)
        if (ev.type === 'chat.upsert' && existing?.closedAt) await access.reopen(chatId)
        broadcast(chatId, { type: 'event', envelope })
        if (ev.type === 'chat.upsert' || ev.type === 'share.grant') await announce(chatId)
        if (ev.type === 'share.revoke' || ev.type === 'share.close') await evict(chatId)
        await logEvent(chatId, body, by, !existing)
        return json(res, 201, envelope)
      } catch (err) {
        log(`rejected event from ${by} for ${chatId.slice(0, 8)}: ${(err as Error).message}`)
        return json(res, 409, { error: (err as Error).message })
      }
    }
    if (method === 'POST' && parts[2] === 'relay') {
      if (!atLeast(role, 'member')) return json(res, 403, { error: 'No access to this chat' })
      const body = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8')) as PostRelayBody
      if (!body.clientId || !body.event?.type) return json(res, 400, { error: 'clientId and event required' })
      broadcast(chatId, { type: 'relay', envelope: { chatId, clientId: body.clientId, event: body.event } })
      if (body.event.type === 'turn.replace') {
        const s = streams.get(body.event.replyId)
        if (s) log(`stream ${await chatLabel(chatId)}: reply text reset (retry or new block)`)
      } else if (body.event.type === 'turn.delta') {
        const s = streams.get(body.event.replyId)
        if (!s) {
          streams.set(body.event.replyId, { chars: body.event.text.length, startedAt: Date.now() })
          log(`stream ${await chatLabel(chatId)}: ${by}'s reply started${seconds(prompts.get(body.event.replyId))}`)
        } else s.chars += body.event.text.length
      }
      return json(res, 202, { ok: true })
    }
  }

  if (parts[0] === 'blobs') {
    if (method === 'PUT' && parts.length === 1) {
      const mediaType = req.headers['content-type'] ?? 'application/octet-stream'
      const bytes = await readBody(req, MAX_BLOB_BYTES)
      const hash = await blobStore.put(bytes, mediaType)
      log(`blob ${hash.slice(0, 10)} ${mediaType} ${(bytes.byteLength / 1024).toFixed(0)} KB from ${by}`)
      return json(res, 201, { hash })
    }
    if (method === 'GET' && parts[1]) {
      const blob = await blobStore.get(parts[1])
      if (!blob) return json(res, 404, { error: 'Not found' })
      res.writeHead(200, { 'content-type': blob.mediaType, 'content-length': blob.bytes.byteLength, 'cache-control': 'private, immutable, max-age=31536000' })
      return void res.end(blob.bytes)
    }
  }

  json(res, 404, { error: 'Not found' })
}

async function logEvent(chatId: string, body: PostEventBody, by: string, isNew: boolean): Promise<void> {
  const ev = body.event
  const label = await chatLabel(chatId)
  switch (ev.type) {
    case 'chat.upsert':
      log(`${isNew ? 'shared' : 'updated'} ${label} by ${by}`)
      return
    case 'turn.prompt':
      prompts.set(ev.replyId, Date.now())
      log(`prompt ${label}: ${by} (${ev.text.length} chars${ev.images.length ? `, ${ev.images.length} image(s)` : ''})`)
      return
    case 'turn.complete': {
      const s = streams.get(ev.replyId)
      streams.delete(ev.replyId)
      const started = prompts.get(ev.replyId)
      prompts.delete(ev.replyId)
      log(
        ev.error
          ? `failed ${label}: reply for ${by}: ${short(ev.error)}`
          : `reply ${label}: ${ev.content.length} chars${s ? `, ${s.chars} streamed` : ''}${seconds(started)}${ev.artifacts.length ? `, wrote ${ev.artifacts.join(', ')}` : ''}`
      )
      return
    }
    case 'artifact.write':
      log(`artifact ${label}: ${by} wrote ${ev.name} (${ev.content.length} chars)`)
      return
    case 'artifact.delete':
      log(`artifact ${label}: ${by} deleted ${ev.name}`)
      return
    case 'share.grant':
      log(`share ${label}: ${by} granted ${ev.role} to ${ev.principal.type} ${ev.label}`)
      return
    case 'share.revoke':
      log(`share ${label}: ${by} revoked ${ev.principal.type} ${ev.label}`)
      return
    case 'share.close':
      log(`share ${label}: ${by} stopped sharing`)
      return
  }
}

const server = createServer((req, res) => {
  handle(req, res).catch((err) => {
    if (err instanceof HttpError) return json(res, err.status, { error: err.message })
    console.error(err)
    if (!res.headersSent) json(res, 500, { error: (err as Error).message })
  })
})

// WebSocket: the first frame must be `auth`; nothing is delivered before it.
const wss = new WebSocketServer({ server, path: '/ws' })
wss.on('connection', (ws, req) => {
  const peer = req.socket.remoteAddress?.replace(/^::ffff:/, '') ?? '?'
  const timer = setTimeout(() => ws.close(4401, 'auth timeout'), WS_AUTH_TIMEOUT_MS)
  // Frames that arrive while the auth frame is still being checked wait here.
  let pending: WsClientMessage[] | null = null
  const handleMessage = (msg: WsClientMessage, s: Socket): void => {
    if (msg.type === 'subscribe') {
      void (async () => {
        let added = 0
        for (const id of msg.chatIds) {
          if (!UUID.test(id) || s.chats.has(id)) continue
          if (await access.roleFor(id, actorOf(s.user))) {
            s.chats.add(id)
            added++
          }
        }
        if (added) log(`${s.user.name} follows ${added} chat(s), ${s.chats.size} total`)
      })()
    }
    if (msg.type === 'unsubscribe') for (const id of msg.chatIds) s.chats.delete(id)
  }
  ws.on('message', (raw) => {
    let msg: WsClientMessage
    try {
      msg = JSON.parse(raw.toString()) as WsClientMessage
    } catch {
      return
    }
    const s = sockets.get(ws)
    if (s) return handleMessage(msg, s)
    if (pending) return void pending.push(msg)
    if (msg.type !== 'auth') return ws.close(4401, 'auth required')
    pending = []
    void auth.authenticate(String(msg.token ?? '')).then((p) => {
      if (ws.readyState !== WebSocket.OPEN) return
      if (!p) return ws.close(4401, 'invalid session')
      clearTimeout(timer)
      const user = toUserInfo(p.user)
      const socket: Socket = { chats: new Set(), user }
      sockets.set(ws, socket)
      log(`connected ${user.name} (${p.session.clientName}) from ${peer} (${sockets.size} online)`)
      send(ws, { type: 'hello', serverId: SERVER_ID, instanceId: INSTANCE_ID, user })
      for (const queued of pending ?? []) handleMessage(queued, socket)
      pending = null
    })
  })
  ws.on('close', () => {
    clearTimeout(timer)
    const s = sockets.get(ws)
    sockets.delete(ws)
    if (s) log(`disconnected ${s.user.name} (${sockets.size} online)`)
  })
})

// Grants that were waiting for an email address become real grants once that person exists.
// The server appends the events itself so every client's copy follows the log.
auth.onUserCreated = async (user) => {
  const waiting = await access.takePendingGrants(user.email)
  for (const w of waiting) {
    const envelopes = [
      await store.append(w.chatId, 'server', null, { type: 'share.revoke', principal: { type: 'email', id: user.email }, label: user.email }),
      await store.append(w.chatId, 'server', null, { type: 'share.grant', principal: { type: 'user', id: user.id }, role: w.role, label: user.displayName })
    ]
    await access.applyGrant(w.chatId, { type: 'user', id: user.id }, w.role, w.grantedBy)
    for (const envelope of envelopes) broadcast(w.chatId, { type: 'event', envelope })
    await announce(w.chatId)
    log(`share ${await chatLabel(w.chatId)}: pending grant for ${user.email} became ${w.role} for ${user.displayName}`)
  }
}

try {
  await runMigrations(db)
  INSTANCE_ID = await instanceId(db)
  await auth.ensureEveryoneGroup()
  const legacy = await access.backfillLegacy()
  if (legacy) log(`${legacy} chat(s) from before ownership existed are now shared with everyone; an admin can claim them`)
} catch (err) {
  console.error(`database: ${describeDbError(err, dbUrl)}`)
  await dbClient.end().catch(() => {})
  process.exit(1)
}

server.listen(PORT, async () => {
  log(`listening on ${config.publicUrl} (port ${PORT})  data=${DATA_DIR}  db=${dbFromEnv ? 'DATABASE_URL' : 'default (docker compose)'}  chats=${await store.countChats()}`)
  log(`auth: ${providers.map((p) => p.id).join(', ')}${config.file ? `  config=${config.file}` : '  (no config.yml: development defaults, password sign-in with open self-signup)'}`)
  if (!(await auth.listUsers()).length) log('no users yet: the first person to sign in becomes admin')
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close()
    wss.close()
    void dbClient.end().finally(() => process.exit(0))
  })
}
