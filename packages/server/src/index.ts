// Minimal sync server: no auth, no UI. One process, one SQLite file, one blob dir.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'
import type {
  PostEventBody,
  PostRelayBody,
  WsClientMessage,
  WsServerMessage
} from '@ai-chat-tool/protocol'
import { Store } from './store.ts'

const PORT = Number(process.env.PORT ?? 8787)
const DATA_DIR = process.env.DATA_DIR ?? new URL('../data', import.meta.url).pathname
const MAX_BLOB_BYTES = 10 * 1024 * 1024
const SERVER_ID = randomUUID()

const store = new Store(DATA_DIR)
const subscriptions = new Map<WebSocket, Set<string>>()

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

const UUID = /^[0-9a-f-]{36}$/i

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const parts = url.pathname.split('/').filter(Boolean)
  const method = req.method ?? 'GET'

  if (method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, serverId: SERVER_ID })

  if (parts[0] === 'chats') {
    if (method === 'GET' && parts.length === 1) return json(res, 200, store.listChats())
    const chatId = parts[1]
    if (!chatId || !UUID.test(chatId)) return json(res, 400, { error: 'Bad chat id' })

    if (method === 'GET' && parts[2] === 'events') {
      const since = Number(url.searchParams.get('since') ?? 0)
      return json(res, 200, store.eventsSince(chatId, Number.isFinite(since) ? since : 0))
    }
    if (method === 'POST' && parts[2] === 'events') {
      const body = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString('utf8')) as PostEventBody
      if (!body.clientId || !body.event?.type) return json(res, 400, { error: 'clientId and event required' })
      try {
        const envelope = store.append(chatId, body.clientId, body.event)
        broadcast(chatId, { type: 'event', envelope })
        if (body.event.type === 'chat.upsert') broadcast(null, { type: 'chat.listed', chat: store.getChat(chatId)! })
        return json(res, 201, envelope)
      } catch (err) {
        return json(res, 409, { error: (err as Error).message })
      }
    }
    if (method === 'POST' && parts[2] === 'relay') {
      const body = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8')) as PostRelayBody
      if (!body.clientId || !body.event?.type) return json(res, 400, { error: 'clientId and event required' })
      broadcast(chatId, { type: 'relay', envelope: { chatId, clientId: body.clientId, event: body.event } })
      return json(res, 202, { ok: true })
    }
  }

  if (parts[0] === 'blobs') {
    if (method === 'PUT' && parts.length === 1) {
      const mediaType = req.headers['content-type'] ?? 'application/octet-stream'
      const bytes = await readBody(req, MAX_BLOB_BYTES)
      return json(res, 201, { hash: store.putBlob(bytes, mediaType) })
    }
    if (method === 'GET' && parts[1]) {
      const blob = store.getBlob(parts[1])
      if (!blob) return json(res, 404, { error: 'Not found' })
      res.writeHead(200, { 'content-type': blob.mediaType, 'content-length': blob.bytes.byteLength, 'cache-control': 'immutable, max-age=31536000' })
      return void res.end(blob.bytes)
    }
  }

  json(res, 404, { error: 'Not found' })
}

const server = createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(err)
    if (!res.headersSent) json(res, 500, { error: (err as Error).message })
  })
})

const wss = new WebSocketServer({ server, path: '/ws' })
wss.on('connection', (ws) => {
  subscriptions.set(ws, new Set())
  send(ws, { type: 'hello', serverId: SERVER_ID })
  ws.on('message', (raw) => {
    let msg: WsClientMessage
    try {
      msg = JSON.parse(raw.toString()) as WsClientMessage
    } catch {
      return
    }
    const set = subscriptions.get(ws)!
    if (msg.type === 'subscribe') for (const id of msg.chatIds) set.add(id)
    if (msg.type === 'unsubscribe') for (const id of msg.chatIds) set.delete(id)
  })
  ws.on('close', () => subscriptions.delete(ws))
})

server.listen(PORT, () => {
  console.log(`[sync] listening on http://localhost:${PORT}  data=${DATA_DIR}`)
})
