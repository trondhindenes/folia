import type {
  AdminUserInfo,
  ChatAccess,
  ClaimLoginResponse,
  DirectoryResponse,
  Envelope,
  GroupInfo,
  InviteInfo,
  ServerRole,
  LoginPollResponse,
  MeResponse,
  RelayEvent,
  SharedChatListing,
  StartLoginBody,
  StartLoginResponse,
  SyncEvent,
  UserInfo,
  WsClientMessage,
  WsServerMessage
} from '@ai-chat-tool/protocol'

export interface SyncClientHandlers {
  onMessage(msg: WsServerMessage): void
  /** The socket is authenticated; the server told us who we are and which database it is. */
  onOpen(user: UserInfo, instanceId: string): void
  onClose(reason: string | null): void
  /** The server no longer accepts our token. No reconnect follows. */
  onUnauthorized(): void
}

/**
 * HTTP + WebSocket access to one sync server, with automatic reconnect.
 * Every request carries the session token; the WebSocket sends it as its
 * first frame. Without a token only the sign-in endpoints are usable.
 */
export class SyncClient {
  private ws: WebSocket | null = null
  private closed = false
  private retryMs = 1000
  private timer: NodeJS.Timeout | null = null
  private subscribed = new Set<string>()
  private authenticated = false

  constructor(
    readonly baseUrl: string,
    readonly clientId: string,
    private readonly token: () => string | null,
    private readonly handlers: SyncClientHandlers
  ) {}

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN && this.authenticated
  }

  connect(): void {
    if (this.closed || this.ws) return
    const token = this.token()
    if (!token) return
    const url = `${this.baseUrl.replace(/^http/, 'ws').replace(/\/$/, '')}/ws`
    let ws: WebSocket
    try {
      ws = new WebSocket(url)
    } catch (err) {
      this.scheduleReconnect((err as Error).message)
      return
    }
    this.ws = ws
    ws.addEventListener('open', () => {
      this.send({ type: 'auth', token })
    })
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WsServerMessage
        if (msg.type === 'hello') {
          this.authenticated = true
          this.retryMs = 1000
          if (this.subscribed.size) this.send({ type: 'subscribe', chatIds: [...this.subscribed] })
          this.handlers.onOpen(msg.user, msg.instanceId)
        }
        this.handlers.onMessage(msg)
      } catch (err) {
        console.error('[sync] bad message', err)
      }
    })
    ws.addEventListener('close', (ev) => {
      this.ws = null
      this.authenticated = false
      if (this.closed) return // we hung up; not an error worth showing
      if (ev.code === 4401) {
        this.handlers.onClose('signed out')
        this.handlers.onUnauthorized()
        return
      }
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
    this.authenticated = false
  }

  subscribe(chatIds: string[]): void {
    const fresh = chatIds.filter((id) => !this.subscribed.has(id))
    for (const id of fresh) this.subscribed.add(id)
    if (fresh.length && this.connected) this.send({ type: 'subscribe', chatIds: fresh })
  }

  unsubscribe(chatIds: string[]): void {
    for (const id of chatIds) this.subscribed.delete(id)
    if (chatIds.length && this.connected) this.send({ type: 'unsubscribe', chatIds })
  }

  private send(msg: WsClientMessage): void {
    this.ws?.send(JSON.stringify(msg))
  }

  // ---- HTTP ------------------------------------------------------------

  private async request<T>(path: string, init: RequestInit = {}, auth = true): Promise<T> {
    const headers = new Headers(init.headers)
    headers.set('accept', 'application/json')
    const token = auth ? this.token() : null
    if (auth && !token) throw new Error('Not signed in')
    if (token) headers.set('authorization', `Bearer ${token}`)
    const res = await fetch(this.baseUrl.replace(/\/$/, '') + path, { ...init, headers })
    if (res.status === 401 && auth) {
      this.handlers.onUnauthorized()
      throw new Error('Signed out: the server rejected the session')
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      let message = body || res.statusText
      try {
        message = (JSON.parse(body) as { error?: string }).error ?? message
      } catch {
        // plain text body
      }
      throw new Error(`Sync server ${res.status}: ${message}`)
    }
    return (await res.json()) as T
  }

  private json(body: unknown): RequestInit {
    return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  }

  // ---- sign-in (no token) ------------------------------------------------

  startLogin(body: StartLoginBody): Promise<StartLoginResponse> {
    return this.request('/auth/login', this.json(body), false)
  }

  pollLogin(loginId: string): Promise<LoginPollResponse> {
    return this.request(`/auth/login/${loginId}`, {}, false)
  }

  claimLogin(loginId: string, verifier: string): Promise<ClaimLoginResponse> {
    return this.request(`/auth/login/${loginId}/claim`, this.json({ verifier }), false)
  }

  logout(): Promise<unknown> {
    return this.request('/auth/logout', { method: 'POST' })
  }

  me(): Promise<MeResponse> {
    return this.request('/me')
  }

  // ---- admin --------------------------------------------------------------

  adminUsers(): Promise<AdminUserInfo[]> {
    return this.request('/admin/users')
  }

  adminUpdateUser(id: string, patch: { name?: string; role?: ServerRole; disabled?: boolean }): Promise<UserInfo> {
    return this.request(`/admin/users/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) })
  }

  adminCreateInvite(email: string): Promise<InviteInfo> {
    return this.request('/admin/invites', this.json({ email }))
  }

  adminGroups(): Promise<GroupInfo[]> {
    return this.request('/admin/groups')
  }

  adminCreateGroup(name: string): Promise<GroupInfo> {
    return this.request('/admin/groups', this.json({ name }))
  }

  async adminDeleteGroup(id: string): Promise<void> {
    await this.request(`/admin/groups/${id}`, { method: 'DELETE' })
  }

  groupMembers(id: string): Promise<UserInfo[]> {
    return this.request(`/groups/${id}/members`)
  }

  async adminAddGroupMember(groupId: string, userId: string): Promise<void> {
    await this.request(`/admin/groups/${groupId}/members`, this.json({ userId }))
  }

  async adminRemoveGroupMember(groupId: string, userId: string): Promise<void> {
    await this.request(`/admin/groups/${groupId}/members/${userId}`, { method: 'DELETE' })
  }

  // ---- chats --------------------------------------------------------------

  listChats(): Promise<SharedChatListing[]> {
    return this.request('/chats')
  }

  directory(): Promise<DirectoryResponse> {
    return this.request('/directory')
  }

  access(chatId: string): Promise<ChatAccess> {
    return this.request(`/chats/${chatId}/access`)
  }

  eventsSince(chatId: string, since: number): Promise<Envelope[]> {
    return this.request(`/chats/${chatId}/events?since=${since}`)
  }

  postEvent(chatId: string, event: SyncEvent): Promise<Envelope> {
    return this.request(`/chats/${chatId}/events`, this.json({ clientId: this.clientId, event }))
  }

  relay(chatId: string, event: RelayEvent): Promise<unknown> {
    return this.request(`/chats/${chatId}/relay`, this.json({ clientId: this.clientId, event }))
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
    const token = this.token()
    if (!token) throw new Error('Not signed in')
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/blobs/${hash}`, { headers: { authorization: `Bearer ${token}` } })
    if (res.status === 401) this.handlers.onUnauthorized()
    if (!res.ok) throw new Error(`Blob ${hash} not found on server`)
    return { bytes: Buffer.from(await res.arrayBuffer()), mediaType: res.headers.get('content-type') ?? 'application/octet-stream' }
  }
}
