// Minimal sync server: no auth, no UI. One process, one Postgres database, one blob dir.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import type {
  PostEventBody,
  PostRelayBody,
  WsClientMessage,
  WsServerMessage
} from '@ai-chat-tool/protocol'
import { createDb, databaseUrl, describeDbError, runMigrations } from './db/index.ts'
import { FileBlobStore } from './blob-store.ts'
import { Store } from './store.ts'

const PORT = Number(process.env.PORT ?? 8787)
const DATA_DIR = process.env.DATA_DIR ?? new URL('../data', import.meta.url).pathname
const MAX_BLOB_BYTES = 10 * 1024 * 1024
const SERVER_ID = randomUUID()

const { url: dbUrl, fromEnv: dbFromEnv } = databaseUrl()
const { db, client: dbClient } = createDb(dbUrl)
const store = new Store(db)
const blobStore = new FileBlobStore(db, join(DATA_DIR, 'blobs'))
const subscriptions = new Map<WebSocket, Set<string>>()

// ---- logging: one line per meaningful thing, never per streamed delta ----
const names = new Map<string, string>() // clientId -> display name
const streams = new Map<string, { chars: number; startedAt: number }>() // replyId -> progress
const prompts = new Map<string, number>() // replyId -> prompt time

function log(msg: string): void {
  console.log(`${new Date().toISOString().slice(11, 19)} ${msg}`)
}

function who(clientId: string): string {
  return names.get(clientId) ?? clientId.slice(0, 8)
}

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
  for (const [ws, chats] of subscriptions) {
    if (chatId === null || chats.has(chatId)) send(ws, msg)
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        reject(new Error('Body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const parts = url.pathname.split('/').filter(Boolean)
  const method = req.method ?? 'GET'

  if (method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, serverId: SERVER_ID })

  if (parts[0] === 'chats') {
    if (method === 'GET' && parts.length === 1) return json(res, 200, await store.listChats())
    const chatId = parts[1]
    if (!chatId || !UUID.test(chatId)) return json(res, 400, { error: 'Bad chat id' })

    if (method === 'GET' && parts[2] === 'events') {
      const since = Number(url.searchParams.get('since') ?? 0)
      const events = await store.eventsSince(chatId, Number.isFinite(since) ? since : 0)
      if (events.length) log(`catch-up ${await chatLabel(chatId)}: ${events.length} events after seq ${since}`)
      return json(res, 200, events)
    }
    if (method === 'POST' && parts[2] === 'events') {
      const body = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString('utf8')) as PostEventBody
      if (!body.clientId || !body.event?.type) return json(res, 400, { error: 'clientId and event required' })
      try {
        const isNew = !(await store.getChat(chatId))
        const envelope = await store.append(chatId, body.clientId, body.event)
        broadcast(chatId, { type: 'event', envelope })
        if (body.event.type === 'chat.upsert') broadcast(null, { type: 'chat.listed', chat: (await store.getChat(chatId))! })
        await logEvent(chatId, body, isNew)
        return json(res, 201, envelope)
      } catch (err) {
        log(`rejected event from ${who(body.clientId)} for ${chatId.slice(0, 8)}: ${(err as Error).message}`)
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
          log(`stream ${await chatLabel(chatId)}: ${who(body.clientId)}'s reply started${seconds(prompts.get(body.event.replyId))}`)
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
      log(`blob ${hash.slice(0, 10)} ${mediaType} ${(bytes.byteLength / 1024).toFixed(0)} KB`)
      return json(res, 201, { hash })
    }
    if (method === 'GET' && parts[1]) {
      const blob = await blobStore.get(parts[1])
      if (!blob) return json(res, 404, { error: 'Not found' })
      res.writeHead(200, { 'content-type': blob.mediaType, 'content-length': blob.bytes.byteLength, 'cache-control': 'immutable, max-age=31536000' })
      return void res.end(blob.bytes)
    }
  }

  json(res, 404, { error: 'Not found' })
}

async function logEvent(chatId: string, body: PostEventBody, isNew: boolean): Promise<void> {
  const ev = body.event
  const by = who(body.clientId)
  const label = await chatLabel(chatId)
  switch (ev.type) {
    case 'chat.upsert':
      log(`${isNew ? 'shared' : 'updated'} ${label} by ${by}`)
      return
    case 'turn.prompt':
      names.set(body.clientId, ev.author)
      prompts.set(ev.replyId, Date.now())
      log(`prompt ${label}: ${ev.author} (${ev.text.length} chars${ev.images.length ? `, ${ev.images.length} image(s)` : ''})`)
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
      log(`artifact ${label}: ${ev.author} wrote ${ev.name} (${ev.content.length} chars)`)
      return
    case 'artifact.delete':
      log(`artifact ${label}: ${ev.author} deleted ${ev.name}`)
      return
  }
}

const server = createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(err)
    if (!res.headersSent) json(res, 500, { error: (err as Error).message })
  })
})

const wss = new WebSocketServer({ server, path: '/ws' })
wss.on('connection', (ws, req) => {
  subscriptions.set(ws, new Set())
  const params = new URL(req.url ?? '/', 'http://localhost').searchParams
  const clientId = params.get('clientId') ?? 'anonymous'
  const name = params.get('name')
  if (name) names.set(clientId, name)
  const peer = req.socket.remoteAddress?.replace(/^::ffff:/, '') ?? '?'
  log(`connected ${who(clientId)} from ${peer} (${subscriptions.size} online)`)
  send(ws, { type: 'hello', serverId: SERVER_ID })
  ws.on('message', (raw) => {
    let msg: WsClientMessage
    try {
      msg = JSON.parse(raw.toString()) as WsClientMessage
    } catch {
      return
    }
    const set = subscriptions.get(ws)!
    if (msg.type === 'subscribe') {
      for (const id of msg.chatIds) set.add(id)
      if (msg.chatIds.length) log(`${who(clientId)} follows ${msg.chatIds.length} chat(s), ${set.size} total`)
    }
    if (msg.type === 'unsubscribe') for (const id of msg.chatIds) set.delete(id)
  })
  ws.on('close', () => {
    subscriptions.delete(ws)
    log(`disconnected ${who(clientId)} (${subscriptions.size} online)`)
  })
})

try {
  await runMigrations(db)
} catch (err) {
  console.error(`database: ${describeDbError(err, dbUrl)}`)
  await dbClient.end().catch(() => {})
  process.exit(1)
}

server.listen(PORT, async () => {
  log(`listening on http://localhost:${PORT}  data=${DATA_DIR}  db=${dbFromEnv ? 'DATABASE_URL' : 'default (docker compose)'}  chats=${await store.countChats()}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close()
    wss.close()
    void dbClient.end().finally(() => process.exit(0))
  })
}
