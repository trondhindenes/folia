// Sync server: one process, one Postgres database, one blob dir. Every request
// except sign-in carries a session token; see src/auth for identity.
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import type { PostEventBody, PostRelayBody, UserInfo, WsClientMessage, WsServerMessage } from '@ai-chat-tool/protocol'
import { createDb, databaseUrl, describeDbError, runMigrations } from './db/index.ts'
import { FileBlobStore } from './blob-store.ts'
import { Store } from './store.ts'
import { loadConfig } from './config.ts'
import { AuthService, toUserInfo } from './auth/service.ts'
import { buildProviders } from './auth/providers.ts'
import { AuthRoutes, type Principal } from './auth/routes.ts'
import { HttpError, json, readBody, type Req, type Res } from './http.ts'

const PORT = Number(process.env.PORT ?? 8787)
const DATA_DIR = process.env.DATA_DIR ?? new URL('../data', import.meta.url).pathname
const MAX_BLOB_BYTES = 10 * 1024 * 1024
const WS_AUTH_TIMEOUT_MS = 5000
const SERVER_ID = randomUUID()

function log(msg: string): void {
  console.log(`${new Date().toISOString().slice(11, 19)} ${msg}`)
}

const config = loadConfig(PORT)
const { url: dbUrl, fromEnv: dbFromEnv } = databaseUrl()
const { db, client: dbClient } = createDb(dbUrl)
const store = new Store(db)
const blobStore = new FileBlobStore(db, join(DATA_DIR, 'blobs'))
const auth = new AuthService(db, config)
const providers = buildProviders(config.providers, auth)
const authRoutes = new AuthRoutes(auth, providers, config, log)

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

function broadcast(chatId: string | null, msg: WsServerMessage): void {
  for (const [ws, s] of sockets) {
    if (chatId === null || s.chats.has(chatId)) send(ws, msg)
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function handle(req: Req, res: Res): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const parts = url.pathname.split('/').filter(Boolean)
  const method = req.method ?? 'GET'

  if (method === 'GET' && url.pathname === '/health') {
    return json(res, 200, { ok: true, serverId: SERVER_ID, providers: providers.map((p) => ({ id: p.id, kind: p.kind, label: p.label })) })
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
  const { user } = principal
  const by = user.displayName

  if (parts[0] === 'chats') {
    if (method === 'GET' && parts.length === 1) return json(res, 200, await store.listChats())
    const chatId = parts[1]
    if (!chatId || !UUID.test(chatId)) return json(res, 400, { error: 'Bad chat id' })

    if (method === 'GET' && parts[2] === 'events') {
      const since = Number(url.searchParams.get('since') ?? 0)
      const events = await store.eventsSince(chatId, Number.isFinite(since) ? since : 0)
      if (events.length) log(`catch-up ${await chatLabel(chatId)} for ${by}: ${events.length} events after seq ${since}`)
      return json(res, 200, events)
    }
    if (method === 'POST' && parts[2] === 'events') {
      const body = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString('utf8')) as PostEventBody
      if (!body.clientId || !body.event?.type) return json(res, 400, { error: 'clientId and event required' })
      // The author is whoever holds the session, never what the client claims.
      const ev = body.event
      if (ev.type === 'turn.prompt' || ev.type === 'artifact.write' || ev.type === 'artifact.delete') ev.author = by
      try {
        const isNew = !(await store.getChat(chatId))
        const envelope = await store.append(chatId, body.clientId, user.id, ev)
        broadcast(chatId, { type: 'event', envelope })
        if (ev.type === 'chat.upsert') broadcast(null, { type: 'chat.listed', chat: (await store.getChat(chatId))! })
        await logEvent(chatId, body, by, isNew)
        return json(res, 201, envelope)
      } catch (err) {
        log(`rejected event from ${by} for ${chatId.slice(0, 8)}: ${(err as Error).message}`)
        return json(res, 409, { error: (err as Error).message })
      }
    }
    if (method === 'POST' && parts[2] === 'relay') {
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
  ws.on('message', (raw) => {
    let msg: WsClientMessage
    try {
      msg = JSON.parse(raw.toString()) as WsClientMessage
    } catch {
      return
    }
    const s = sockets.get(ws)
    if (!s) {
      if (msg.type !== 'auth') return ws.close(4401, 'auth required')
      void auth.authenticate(String(msg.token ?? '')).then((p) => {
        if (ws.readyState !== WebSocket.OPEN) return
        if (!p) return ws.close(4401, 'invalid session')
        clearTimeout(timer)
        const user = toUserInfo(p.user)
        sockets.set(ws, { chats: new Set(), user })
        log(`connected ${user.name} (${p.session.clientName}) from ${peer} (${sockets.size} online)`)
        send(ws, { type: 'hello', serverId: SERVER_ID, user })
      })
      return
    }
    if (msg.type === 'subscribe') {
      for (const id of msg.chatIds) if (UUID.test(id)) s.chats.add(id)
      if (msg.chatIds.length) log(`${s.user.name} follows ${msg.chatIds.length} chat(s), ${s.chats.size} total`)
    }
    if (msg.type === 'unsubscribe') for (const id of msg.chatIds) s.chats.delete(id)
  })
  ws.on('close', () => {
    clearTimeout(timer)
    const s = sockets.get(ws)
    sockets.delete(ws)
    if (s) log(`disconnected ${s.user.name} (${sockets.size} online)`)
  })
})

try {
  await runMigrations(db)
  await auth.ensureEveryoneGroup()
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
