import type { Envelope, RelayEvent, SharedChatListing, SyncEvent, WsClientMessage, WsServerMessage } from '@ai-chat-tool/protocol'

export interface SyncClientHandlers {
  onMessage(msg: WsServerMessage): void
  onOpen(): void
  onClose(reason: string | null): void
}

/** HTTP + WebSocket access to one sync server, with automatic reconnect. */
export class SyncClient {
  private ws: WebSocket | null = null
  private closed = false
  private retryMs = 1000
  private timer: NodeJS.Timeout | null = null
  private subscribed = new Set<string>()

  constructor(
    readonly baseUrl: string,
    readonly clientId: string,
    readonly name: string,
    private readonly handlers: SyncClientHandlers
  ) {}

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  connect(): void {
    if (this.closed || this.ws) return
    const params = new URLSearchParams({ clientId: this.clientId, name: this.name })
    const url = `${this.baseUrl.replace(/^http/, 'ws').replace(/\/$/, '')}/ws?${params}`
    let ws: WebSocket
    try {
      ws = new WebSocket(url)
    } catch (err) {
      this.scheduleReconnect((err as Error).message)
      return
    }
    this.ws = ws
    ws.addEventListener('open', () => {
      this.retryMs = 1000
      if (this.subscribed.size) this.send({ type: 'subscribe', chatIds: [...this.subscribed] })
      this.handlers.onOpen()
    })
    ws.addEventListener('message', (ev) => {
      try {
        this.handlers.onMessage(JSON.parse(String(ev.data)) as WsServerMessage)
      } catch (err) {
        console.error('[sync] bad message', err)
      }
    })
    ws.addEventListener('close', (ev) => {
      this.ws = null
      this.scheduleReconnect(ev.reason || `closed (${ev.code})`)
    })
    ws.addEventListener('error', () => {
      // 'close' follows and carries the reconnect.
    })
  }

  private scheduleReconnect(reason: string): void {
    this.handlers.onClose(reason)
    if (this.closed || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.connect()
    }, this.retryMs)
    this.retryMs = Math.min(this.retryMs * 2, 30_000)
  }

  close(): void {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.ws?.close()
    this.ws = null
  }

  subscribe(chatIds: string[]): void {
    const fresh = chatIds.filter((id) => !this.subscribed.has(id))
    for (const id of fresh) this.subscribed.add(id)
    if (fresh.length && this.connected) this.send({ type: 'subscribe', chatIds: fresh })
  }

  private send(msg: WsClientMessage): void {
    this.ws?.send(JSON.stringify(msg))
  }

  // ---- HTTP ------------------------------------------------------------

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(this.baseUrl.replace(/\/$/, '') + path, init)
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`Sync server ${res.status}: ${body || res.statusText}`)
    }
    return (await res.json()) as T
  }

  listChats(): Promise<SharedChatListing[]> {
    return this.request('/chats')
  }

  eventsSince(chatId: string, since: number): Promise<Envelope[]> {
    return this.request(`/chats/${chatId}/events?since=${since}`)
  }

  postEvent(chatId: string, event: SyncEvent): Promise<Envelope> {
    return this.request(`/chats/${chatId}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: this.clientId, event })
    })
  }

  relay(chatId: string, event: RelayEvent): Promise<unknown> {
    return this.request(`/chats/${chatId}/relay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: this.clientId, event })
    })
  }

  async putBlob(bytes: Buffer, mediaType: string): Promise<string> {
    const { hash } = await this.request<{ hash: string }>('/blobs', {
      method: 'PUT',
      headers: { 'content-type': mediaType },
      body: new Uint8Array(bytes)
    })
    return hash
  }

  async getBlob(hash: string): Promise<{ bytes: Buffer; mediaType: string }> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/blobs/${hash}`)
    if (!res.ok) throw new Error(`Blob ${hash} not found on server`)
    return { bytes: Buffer.from(await res.arrayBuffer()), mediaType: res.headers.get('content-type') ?? 'application/octet-stream' }
  }
}
