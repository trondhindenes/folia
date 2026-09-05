import { shell } from 'electron'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type {
  BlobRef,
  Chat,
  ChatAccess,
  DirectoryResponse,
  Envelope,
  Events,
  Grant,
  Principal,
  SharedChatListing,
  ImageAttachment,
  ImageMediaType,
  Message,
  RelayEnvelope,
  SharedChatSnapshot,
  StoredImage,
  SyncEvent,
  SyncStatus,
  UserInfo,
  WsServerMessage
} from '@ai-chat-tool/protocol'
import { getMeta, setMeta, type Db } from '../db'
import type { SettingsStore } from '../settings'
import type { SearchService } from '../search/service'
import * as chats from '../repos/chats'
import * as messages from '../repos/messages'
import * as artifacts from '../repos/artifacts'
import * as topics from '../repos/topics'
import { attachmentsDir } from '../storage/paths'
import { TokenStore } from '../auth/token-store'
import { SyncClient } from './client'

type Emit = <E extends keyof Events>(event: E, payload: Events[E]) => void

const EXT: Record<ImageMediaType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }
const LOGIN_POLL_MS = 2000
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(done, ms)
    function done(): void {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done)
  })
}

/**
 * Keeps shared chats in step with the sync server. Local writes to shared
 * chats are published as events; incoming events are applied straight to the
 * repositories and surfaced to the renderer through the usual events, so the
 * UI does not distinguish local from remote changes.
 */
export class SyncService {
  private client: SyncClient | null = null
  private status: SyncStatus
  private deltaBuffers = new Map<string, { turnId: string; text: string; timer: NodeJS.Timeout | null }>()
  private catchingUp = new Set<string>()
  private readonly tokens = new TokenStore()
  private loginAbort: AbortController | null = null

  constructor(
    private readonly db: Db,
    private readonly settings: SettingsStore,
    private readonly search: SearchService,
    private readonly emit: Emit
  ) {
    const s = settings.get().server
    this.status = { configured: !!s.url, connected: false, url: s.url, user: this.storedUser(s.url), signingIn: false, error: null }
  }

  getStatus(): SyncStatus {
    return { ...this.status }
  }

  private patch(p: Partial<SyncStatus>): void {
    this.status = { ...this.status, ...p }
    this.emit('sync:status', { status: this.getStatus() })
  }

  /** How our messages are attributed on shared chats. The server overrides it with the profile anyway. */
  get myName(): string {
    return this.status.user?.name ?? 'me'
  }

  private token(url: string): string | null {
    const stored = this.tokens.get()
    return stored && stored.url === url ? stored.token : null
  }

  private storedUser(url: string): UserInfo | null {
    const stored = this.tokens.get()
    return stored && stored.url === url ? stored.user : null
  }

  /** (Re)connect according to settings and the stored session. Safe to call repeatedly. */
  apply(): void {
    const s = this.settings.get().server
    const url = s.url.trim().replace(/\/$/, '')
    if (this.client && this.client.baseUrl === url) return
    this.forgetOldServer(url)
    this.reconnect(url, s.clientId)
  }

  /**
   * Sharing state also belongs to one signed-in person. A different account on
   * the same server starts with nothing shared; the catch-up that follows
   * re-marks the chats that account can actually see.
   */
  private forgetOtherIdentity(url: string, instanceId: string, user: UserInfo): void {
    // Server database (instance id, which a wipe changes), then account. An unknown
    // previous identity counts as different: resetting is safe because the catch-up
    // that follows re-marks whatever the server lists.
    const identity = `${url}|${instanceId}|${user.id}`
    const previous = getMeta(this.db, 'sync.identity')
    setMeta(this.db, 'sync.identity', identity)
    if (previous === identity) return
    const reset = chats.resetSharing(this.db)
    if (reset.length) {
      console.log(`[sync] ${previous === null ? 'first sign-in on this install' : 'different server database or account'}: ${reset.length} chat(s) unshared until the server lists them again`)
      this.emit('chats:reloaded', { chats: chats.listChats(this.db), topics: topics.listTopics(this.db) })
    }
  }

  /**
   * Sharing state (shared flags, owners, grants, default share lists) only means
   * something on the server it came from. When the URL changes, drop all of it;
   * the chats themselves stay.
   */
  private forgetOldServer(url: string): void {
    const previous = getMeta(this.db, 'sync.server')
    if (previous === null) {
      setMeta(this.db, 'sync.server', url)
      return
    }
    if (previous === url) return
    const reset = chats.resetSharing(this.db)
    topics.clearDefaultShareWith(this.db)
    this.settings.update({ server: { defaultShareWith: [] } })
    if (this.token(previous)) this.tokens.clear()
    setMeta(this.db, 'sync.server', url)
    if (reset.length || previous) {
      console.log(`[sync] server changed (${previous || 'none'} -> ${url || 'none'}): ${reset.length} chat(s) unshared, default share lists cleared`)
      this.emit('chats:reloaded', { chats: chats.listChats(this.db), topics: topics.listTopics(this.db) })
    }
  }

  private reconnect(url: string, clientId: string): void {
    this.client?.close()
    this.client = null
    this.patch({ configured: !!url, connected: false, url, user: this.storedUser(url), error: null })
    if (!url) return
    const client = new SyncClient(url, clientId, () => this.token(url), {
      onOpen: (user, instanceId) => {
        const stored = this.tokens.get()
        if (stored && stored.url === url) this.tokens.set({ ...stored, user })
        this.forgetOtherIdentity(url, instanceId, user)
        this.patch({ connected: true, user, error: null })
        void this.catchUpAll()
      },
      onClose: (reason) => this.patch({ connected: false, error: reason }),
      onUnauthorized: () => {
        if (this.token(url)) this.tokens.clear()
        this.forgetSharing('session rejected by the server')
        this.patch({ connected: false, user: null, error: 'Signed out: the server no longer accepts this session' })
      },
      onMessage: (msg) => this.onMessage(msg)
    })
    this.client = client
    client.subscribe(chats.listSharedChats(this.db).map((c) => c.id))
    client.connect()
  }

  // ---- sign-in ---------------------------------------------------------

  /**
   * Browser hand-off: register a login attempt, open the server's page, poll
   * until the person has signed in there, then claim the token with the
   * verifier only this process knows.
   */
  async signIn(): Promise<UserInfo> {
    const s = this.settings.get().server
    const url = s.url.trim()
    if (!url || !this.client) throw new Error('Set the server URL first')
    this.loginAbort?.abort()
    const ac = new AbortController()
    this.loginAbort = ac
    this.patch({ signingIn: true, error: null })
    try {
      const loginId = randomUUID()
      const verifier = randomBytes(32).toString('base64url')
      const started = await this.client.startLogin({
        loginId,
        verifierHash: createHash('sha256').update(verifier).digest('hex'),
        clientId: s.clientId,
        clientName: `${hostname()} (${process.platform})`
      })
      await shell.openExternal(started.url)
      const deadline = Date.now() + LOGIN_TIMEOUT_MS
      for (;;) {
        await sleep(LOGIN_POLL_MS, ac.signal)
        if (ac.signal.aborted) throw new Error('Sign-in cancelled')
        if (Date.now() > deadline) throw new Error('Sign-in timed out; try again')
        const { status } = await this.client.pollLogin(loginId)
        if (status === 'complete') break
      }
      const { token, user } = await this.client.claimLogin(loginId, verifier)
      this.tokens.set({ url, token, user })
      this.patch({ signingIn: false, user })
      this.reconnect(url, s.clientId)
      return user
    } catch (err) {
      this.patch({ signingIn: false, error: (err as Error).message })
      throw err
    } finally {
      if (this.loginAbort === ac) this.loginAbort = null
    }
  }

  cancelSignIn(): void {
    this.loginAbort?.abort()
  }

  async signOut(): Promise<void> {
    const s = this.settings.get().server
    if (this.token(s.url.trim())) await this.client?.logout().catch(() => {})
    this.tokens.clear()
    this.forgetSharing('signed out')
    this.reconnect(s.url.trim(), s.clientId)
  }

  /** Breakglass for a server that is gone: no URL, no session, no shared flags, no default lists. Chats stay. */
  forgetServer(): void {
    this.loginAbort?.abort()
    this.client?.close()
    this.client = null
    this.tokens.clear()
    chats.resetSharing(this.db)
    topics.clearDefaultShareWith(this.db)
    this.settings.update({ server: { url: '', defaultShareWith: [] } })
    setMeta(this.db, 'sync.server', '')
    setMeta(this.db, 'sync.identity', '')
    this.patch({ configured: false, connected: false, url: '', user: null, signingIn: false, error: null })
    this.emit('chats:reloaded', { chats: chats.listChats(this.db), topics: topics.listTopics(this.db) })
    console.log('[sync] server forgotten: sharing state cleared')
  }

  /** Nothing syncs while signed out, so nothing shows as shared; the next sign-in re-marks what the server lists. */
  private forgetSharing(reason: string): void {
    const reset = chats.resetSharing(this.db)
    if (!reset.length) return
    console.log(`[sync] ${reason}: ${reset.length} chat(s) no longer shown as shared`)
    this.emit('chats:reloaded', { chats: chats.listChats(this.db), topics: topics.listTopics(this.db) })
  }

  stop(): void {
    this.client?.close()
    this.client = null
  }

  isShared(chatId: string): boolean {
    return chats.getChat(this.db, chatId)?.sharedAt !== null
  }

  // ---- outgoing --------------------------------------------------------

  private snapshot(chat: Chat): SharedChatSnapshot {
    const topic = chat.topicId ? topics.getTopic(this.db, chat.topicId) : null
    return {
      chatId: chat.id,
      title: chat.title,
      model: chat.model,
      tags: chat.tags,
      topicName: topic?.name ?? null,
      systemPrompt: topic?.systemPrompt ?? ''
    }
  }

  private async post(chatId: string, event: SyncEvent): Promise<void> {
    if (!this.client) throw new Error('No sync server configured')
    try {
      await this.client.postEvent(chatId, event)
    } catch (err) {
      this.patch({ error: (err as Error).message })
      throw err
    }
  }

  /** Publish an existing chat: snapshot, history and artifacts as turns, then the grants. */
  async share(chatId: string, grants: Grant[]): Promise<Chat> {
    const chat = chats.getChat(this.db, chatId)
    if (!chat) throw new Error('Chat not found')
    if (!this.client) throw new Error('Configure a sync server in Settings first')
    if (!this.status.user) throw new Error('Sign in to the sync server first')
    if (chat.sharedAt) {
      for (const g of grants) await this.grant(chatId, g)
      return chats.getChat(this.db, chatId)!
    }
    // Ask the server rather than trusting local counters: they may be from another server or account.
    const known = (await this.client.listChats()).some((c) => c.chatId === chatId)
    if (known) {
      // The server already holds this chat's log (sharing was stopped, or we signed back in): reopen instead of re-uploading.
      await this.post(chatId, { type: 'chat.upsert', chat: this.snapshot(chat) })
      chats.setShared(this.db, chatId, new Date().toISOString())
      chats.setSharing(this.db, chatId, { ownerId: this.status.user.id, ownerName: this.status.user.name, grants: [] })
      this.client.subscribe([chatId])
      await this.catchUp(chatId)
      for (const g of grants) await this.grant(chatId, g)
      const reopened = chats.getChat(this.db, chatId)!
      this.emit('chat:updated', { chat: reopened })
      return reopened
    }
    chats.setSyncSeq(this.db, chatId, 0) // fresh log on this server; our echoes start at 1
    await this.post(chatId, { type: 'chat.upsert', chat: this.snapshot(chat) })
    chats.setSharing(this.db, chatId, { ownerId: this.status.user.id, ownerName: this.status.user.name, grants: [] })
    const history = messages.listMessages(this.db, chatId)
    for (let i = 0; i < history.length; i++) {
      const m = history[i]
      if (m.status !== 'complete' && m.status !== 'error') continue
      if (m.role === 'user') {
        const next = history[i + 1]
        const replyId = next?.role === 'assistant' ? next.id : randomUUID()
        await this.post(chatId, {
          type: 'turn.prompt',
          turnId: m.id,
          messageId: m.id,
          replyId,
          author: m.meta.author ?? this.myName,
          text: m.content,
          images: await this.uploadStored(chatId, m.meta.images ?? []),
          createdAt: m.createdAt
        })
      } else {
        const prev = history[i - 1]
        await this.post(chatId, {
          type: 'turn.complete',
          turnId: prev?.role === 'user' ? prev.id : m.id,
          replyId: m.id,
          content: m.content,
          artifacts: m.meta.artifacts ?? [],
          error: m.error,
          createdAt: m.createdAt
        })
      }
    }
    for (const a of artifacts.listArtifacts(this.db, chatId)) {
      const full = artifacts.readArtifact(this.db, chatId, a.name)
      if (full) await this.post(chatId, { type: 'artifact.write', name: a.name, content: full.content, author: this.myName, updatedAt: a.updatedAt })
    }
    chats.setShared(this.db, chatId, new Date().toISOString())
    this.client.subscribe([chatId])
    for (const g of grants) await this.grant(chatId, g)
    const updated = chats.getChat(this.db, chatId)!
    this.emit('chat:updated', { chat: updated })
    return updated
  }

  /** Owner only. The server stamps the label; our own event comes back and updates the local copy. */
  async grant(chatId: string, g: Grant): Promise<void> {
    if (!this.client) throw new Error('No sync server configured')
    const env = await this.client.postEvent(chatId, { type: 'share.grant', principal: g.principal, role: g.role, label: g.label })
    this.applySharingEvent(chatId, env.event)
  }

  /** Owner only: everyone else loses access; the server keeps the log so sharing again is a reopen. */
  async unshare(chatId: string): Promise<Chat> {
    if (!this.client) throw new Error('No sync server configured')
    try {
      const env = await this.client.postEvent(chatId, { type: 'share.close' })
      chats.setSyncSeq(this.db, chatId, env.seq)
    } catch (err) {
      // The server does not know the chat (wiped, or a stale flag): locally it is unshared either way.
      if (!/Sync server (403|404|409)/.test((err as Error).message)) throw err
      console.warn('[sync] stop sharing: server does not know the chat, clearing the local flag', (err as Error).message)
    }
    this.stopSyncing(chatId)
    return chats.getChat(this.db, chatId)!
  }

  async revoke(chatId: string, principal: Principal): Promise<void> {
    if (!this.client) throw new Error('No sync server configured')
    const env = await this.client.postEvent(chatId, { type: 'share.revoke', principal, label: '' })
    this.applySharingEvent(chatId, env.event)
  }

  directory(): Promise<DirectoryResponse> {
    return this.api().directory()
  }

  /** The signed-in HTTP client, for callers that only need plain server calls. */
  api(): SyncClient {
    if (!this.client) throw new Error('No sync server configured')
    if (!this.status.user) throw new Error('Sign in to the sync server first')
    return this.client
  }

  access(chatId: string): Promise<ChatAccess> {
    if (!this.client) throw new Error('No sync server configured')
    return this.client.access(chatId)
  }

  /** Keeps the local owner/grants copy in step; used for our own and remote share events. */
  private applySharingEvent(chatId: string, event: SyncEvent): void {
    if (event.type !== 'share.grant' && event.type !== 'share.revoke') return
    const cur = chats.getSharing(this.db, chatId) ?? { ownerId: null, ownerName: null, grants: [] }
    const same = (a: Principal, b: Principal) => a.type === b.type && a.id === b.id
    const grants = cur.grants.filter((g) => !same(g.principal, event.principal))
    if (event.type === 'share.grant') grants.push({ principal: event.principal, role: event.role, label: event.label })
    chats.setSharing(this.db, chatId, { ...cur, grants })
    const chat = chats.getChat(this.db, chatId)
    if (chat) this.emit('chat:updated', { chat })
  }

  private async uploadStored(chatId: string, images: StoredImage[]): Promise<BlobRef[]> {
    const out: BlobRef[] = []
    for (const img of images) {
      const file = join(attachmentsDir(chatId), img.file)
      if (!existsSync(file) || !this.client) continue
      out.push({ hash: await this.client.putBlob(readFileSync(file), img.mediaType), mediaType: img.mediaType, name: img.name })
    }
    return out
  }

  publishChat(chatId: string): void {
    const chat = chats.getChat(this.db, chatId)
    if (!chat?.sharedAt || !this.client) return
    void this.post(chatId, { type: 'chat.upsert', chat: this.snapshot(chat) }).catch(() => {})
  }

  async publishPrompt(chat: Chat, userMessage: Message, replyId: string, images: ImageAttachment[]): Promise<void> {
    if (!chat.sharedAt || !this.client) return
    const refs: BlobRef[] = []
    for (const img of images) {
      refs.push({ hash: await this.client.putBlob(Buffer.from(img.data, 'base64'), img.mediaType), mediaType: img.mediaType, name: img.name })
    }
    await this.post(chat.id, {
      type: 'turn.prompt',
      turnId: userMessage.id,
      messageId: userMessage.id,
      replyId,
      author: this.myName,
      text: userMessage.content,
      images: refs,
      createdAt: userMessage.createdAt
    })
  }

  /** Deltas are batched (~100ms) and relayed, never persisted. */
  publishDelta(chatId: string, turnId: string, replyId: string, text: string): void {
    if (!this.client || !this.isShared(chatId)) return
    const buf = this.deltaBuffers.get(replyId) ?? { turnId, text: '', timer: null }
    buf.text += text
    if (!buf.timer) {
      buf.timer = setTimeout(() => {
        const pending = buf.text
        buf.text = ''
        buf.timer = null
        if (pending) void this.client?.relay(chatId, { type: 'turn.delta', turnId, replyId, text: pending }).catch(() => {})
      }, 100)
    }
    this.deltaBuffers.set(replyId, buf)
  }

  /** Reset the live reply text on other clients; drops any pending delta batch first. */
  publishReplace(chatId: string, turnId: string, replyId: string, text: string): void {
    if (!this.client || !this.isShared(chatId)) return
    const buf = this.deltaBuffers.get(replyId)
    if (buf?.timer) clearTimeout(buf.timer)
    this.deltaBuffers.delete(replyId)
    void this.client.relay(chatId, { type: 'turn.replace', turnId, replyId, text }).catch(() => {})
  }

  async publishComplete(chatId: string, turnId: string, reply: Message): Promise<void> {
    const buf = this.deltaBuffers.get(reply.id)
    if (buf?.timer) clearTimeout(buf.timer)
    this.deltaBuffers.delete(reply.id)
    if (!this.client || !this.isShared(chatId)) return
    await this.post(chatId, {
      type: 'turn.complete',
      turnId,
      replyId: reply.id,
      content: reply.content,
      artifacts: reply.meta.artifacts ?? [],
      error: reply.error,
      createdAt: reply.createdAt
    })
  }

  publishArtifact(chatId: string, name: string, content: string): void {
    if (!this.client || !this.isShared(chatId)) return
    void this.post(chatId, { type: 'artifact.write', name, content, author: this.myName, updatedAt: new Date().toISOString() }).catch(() => {})
  }

  publishArtifactDelete(chatId: string, name: string): void {
    if (!this.client || !this.isShared(chatId)) return
    void this.post(chatId, { type: 'artifact.delete', name, author: this.myName }).catch(() => {})
  }

  // ---- incoming --------------------------------------------------------

  private onMessage(msg: WsServerMessage): void {
    if (msg.type === 'event') void this.receive(msg.envelope)
    else if (msg.type === 'relay') this.applyRelay(msg.envelope)
    else if (msg.type === 'chat.listed') void this.listed(msg.chat)
    else if (msg.type === 'chat.removed') this.removed(msg.chatId)
  }

  /** A chat we can see exists or changed: sync it, and record who owns it. */
  private async listed(listing: SharedChatListing): Promise<void> {
    if (listing.closed) return
    const local = chats.getChat(this.db, listing.chatId)
    if (!local || !local.sharedAt || local.sharing?.ownerName !== listing.ownerName) await this.catchUp(listing.chatId, listing)
  }

  /** We lost access: keep the local copy, stop syncing it. */
  private removed(chatId: string): void {
    this.stopSyncing(chatId)
  }

  private stopSyncing(chatId: string): void {
    const chat = chats.getChat(this.db, chatId)
    if (!chat?.sharedAt) return
    chats.setShared(this.db, chatId, null)
    // Keep the owner so "shared by" still renders if it comes back; the grants are gone.
    const cur = chats.getSharing(this.db, chatId)
    chats.setSharing(this.db, chatId, cur ? { ...cur, grants: [] } : null)
    this.client?.unsubscribe([chatId])
    this.emit('chat:updated', { chat: chats.getChat(this.db, chatId)! })
  }

  private async catchUpAll(): Promise<void> {
    if (!this.client) return
    try {
      const listed = await this.client.listChats()
      for (const c of listed) if (!c.closed) await this.catchUp(c.chatId, c)
    } catch (err) {
      this.patch({ error: (err as Error).message })
    }
  }

  /** Fetch and apply everything after the last sequence we have for a chat. */
  private async catchUp(chatId: string, listing?: SharedChatListing): Promise<void> {
    if (!this.client || this.catchingUp.has(chatId)) return
    this.catchingUp.add(chatId)
    try {
      const since = chats.getChat(this.db, chatId) ? chats.getSyncSeq(this.db, chatId) : 0
      const events = await this.client.eventsSince(chatId, since)
      for (const env of events) await this.applyEnvelope(env)
      const chat = chats.getChat(this.db, chatId)
      if (chat && listing) {
        // A chat we had locally (unshared, or access restored) is shared again.
        if (!chat.sharedAt) chats.setShared(this.db, chatId, new Date().toISOString())
        const cur = chats.getSharing(this.db, chatId) ?? { ownerId: null, ownerName: null, grants: [] }
        chats.setSharing(this.db, chatId, { ...cur, ownerId: listing.ownerId, ownerName: listing.ownerName })
        this.emit('chat:updated', { chat: chats.getChat(this.db, chatId)! })
      }
      this.client.subscribe([chatId])
    } catch (err) {
      this.patch({ error: (err as Error).message })
    } finally {
      this.catchingUp.delete(chatId)
    }
  }

  private async receive(env: Envelope): Promise<void> {
    const have = chats.getChat(this.db, env.chatId) ? chats.getSyncSeq(this.db, env.chatId) : 0
    if (env.seq <= have) return
    if (env.seq > have + 1) {
      // Gap: something was missed, replay from the log in order.
      await this.catchUp(env.chatId)
      return
    }
    await this.applyEnvelope(env)
  }

  private async applyEnvelope(env: Envelope): Promise<void> {
    const mine = env.clientId === this.settings.get().server.clientId
    const existing = chats.getChat(this.db, env.chatId)
    if (existing && env.seq <= chats.getSyncSeq(this.db, env.chatId)) return
    // Our own share events were applied when posted; everything else of ours is already local.
    if (!mine) await this.applyEvent(env)
    if (chats.getChat(this.db, env.chatId)) chats.setSyncSeq(this.db, env.chatId, env.seq)
  }

  private async applyEvent(env: Envelope): Promise<void> {
    const { chatId, event } = env
    const chat = chats.getChat(this.db, chatId)
    switch (event.type) {
      case 'chat.upsert': {
        if (!chat) {
          chats.createChat(this.db, {
            id: chatId,
            title: event.chat.title,
            model: event.chat.model,
            sharedAt: env.ts,
            metadata: { source: 'shared', server: this.status.url }
          })
          chats.setSharing(this.db, chatId, { ownerId: env.userId, ownerName: null, grants: [] })
        } else {
          chats.updateChat(this.db, chatId, { title: event.chat.title })
        }
        chats.updateChat(this.db, chatId, { tags: event.chat.tags })
        this.search.reindexChat(chatId)
        this.emit('chat:updated', { chat: chats.getChat(this.db, chatId)! })
        return
      }
      case 'turn.prompt': {
        if (!chat) return
        const images = await this.downloadImages(chatId, event.images)
        const user = messages.insertMessage(this.db, {
          id: event.messageId,
          chatId,
          role: 'user',
          content: event.text,
          meta: { author: event.author, remote: true, ...(images.length ? { images } : {}) },
          createdAt: event.createdAt
        })
        const reply = messages.insertMessage(this.db, {
          id: event.replyId,
          chatId,
          role: 'assistant',
          content: '',
          status: 'streaming',
          meta: { remote: true, author: event.author },
          createdAt: new Date(new Date(event.createdAt).getTime() + 1).toISOString()
        })
        chats.touchChat(this.db, chatId)
        this.emit('message:updated', { message: user })
        this.emit('message:updated', { message: reply })
        this.emit('chat:updated', { chat: chats.getChat(this.db, chatId)! })
        return
      }
      case 'turn.complete': {
        if (!chat) return
        const existingReply = messages.getMessage(this.db, event.replyId)
        const reply = existingReply
          ? messages.finishMessage(this.db, event.replyId, {
              content: event.content,
              status: event.error ? 'error' : 'complete',
              error: event.error,
              meta: { ...existingReply.meta, artifacts: event.artifacts }
            })
          : messages.insertMessage(this.db, {
              id: event.replyId,
              chatId,
              role: 'assistant',
              content: event.content,
              status: event.error ? 'error' : 'complete',
              meta: { remote: true, artifacts: event.artifacts },
              createdAt: event.createdAt
            })
        // Another client ran a turn: our own SDK session no longer has the full history.
        chats.setProviderSession(this.db, chatId, null)
        chats.touchChat(this.db, chatId)
        this.search.indexMessages(chatId, [event.turnId, reply.id])
        this.emit('message:updated', { message: reply })
        this.emit('chat:updated', { chat: chats.getChat(this.db, chatId)! })
        return
      }
      case 'artifact.write': {
        if (!chat) return
        const a = artifacts.writeArtifact(this.db, chatId, event.name, event.content)
        this.search.indexArtifact(chatId, a.id)
        this.emit('artifacts:changed', { chatId })
        return
      }
      case 'artifact.delete': {
        if (!chat) return
        const existingArtifact = artifacts.readArtifact(this.db, chatId, event.name)
        artifacts.removeArtifact(this.db, chatId, event.name)
        if (existingArtifact) this.search.removeArtifact(existingArtifact.id)
        this.emit('artifacts:changed', { chatId })
        return
      }
      case 'share.grant':
      case 'share.revoke': {
        if (!chat) return
        this.applySharingEvent(chatId, event)
        return
      }
      case 'share.close': {
        if (chat) this.stopSyncing(chatId)
        return
      }
    }
  }

  private applyRelay(env: RelayEnvelope): void {
    if (env.clientId === this.settings.get().server.clientId) return
    const reply = messages.getMessage(this.db, env.event.replyId)
    if (reply?.status !== 'streaming') return
    if (env.event.type === 'turn.delta') {
      this.emit('message:delta', { chatId: env.chatId, messageId: env.event.replyId, text: env.event.text })
    } else if (env.event.type === 'turn.replace') {
      this.emit('message:updated', { message: { ...reply, content: env.event.text } })
    }
  }

  private async downloadImages(chatId: string, refs: BlobRef[]): Promise<StoredImage[]> {
    const out: StoredImage[] = []
    for (const ref of refs) {
      if (!this.client) break
      try {
        const { bytes } = await this.client.getBlob(ref.hash)
        const file = `${randomUUID()}.${EXT[ref.mediaType] ?? 'bin'}`
        writeFileSync(join(attachmentsDir(chatId), file), bytes)
        out.push({ name: ref.name, mediaType: ref.mediaType, file })
      } catch (err) {
        console.warn('[sync] image download failed', ref.hash, err)
      }
    }
    return out
  }
}
