import { create } from 'zustand'
import type { Artifact, AssistantSettings, Bookmark, BookmarkTarget, Chat, CreateTopicInput, DirectoryResponse, Grant, ImageAttachment, Message, ModelId, Principal, SearchSettings, SearchStatus, ServerSettings, Settings, SettingsPatch, SyncStatus, Tag, Topic, UpdateTopicInput } from '@ai-chat-tool/protocol'

interface State {
  ready: boolean
  topics: Topic[]
  chats: Chat[]
  selectedChatId: string | null
  messages: Record<string, Message[]>
  artifacts: Record<string, Artifact[]>
  /** Reading-mode bookmarks per chat, local only. */
  bookmarks: Record<string, Bookmark[]>
  artifactPanelOpen: boolean
  selectedArtifact: string | null
  summarizing: boolean
  error: string | null
  /** Transient confirmation shown at the bottom, with an optional action. */
  notice: { text: string; action?: { label: string; run(): void } } | null
  /** Share dialog: null = closed, otherwise the chat id being shared or managed. */
  shareDialog: string | null
  /** Users and groups on the server, loaded on demand. */
  directory: DirectoryResponse | null
  view: 'chat' | 'settings'
  settings: Settings | null
  searchStatus: SearchStatus | null
  syncStatus: SyncStatus | null
  /** Live progress text per streaming assistant message id. */
  activity: Record<string, string>
  searchOpen: boolean
  /** Find on this page (Ctrl-F / Cmd-F), not Typesense search. */
  findOpen: boolean
  /** Topic dialog: null = closed, 'new' = create, otherwise the topic id being edited. */
  topicDialog: string | null
  readingMode: { kind: 'chat' } | { kind: 'artifact'; name: string } | null

  init(): Promise<void>
  selectChat(id: string | null): Promise<void>
  newChat(topicId?: string | null): Promise<void>
  sendMessage(text: string, images?: ImageAttachment[]): Promise<void>
  cancel(): Promise<void>
  updateChat(id: string, input: { title?: string; topicId?: string | null; model?: ModelId; tags?: Tag[] }): Promise<void>
  removeChat(id: string): Promise<void>
  summarize(): Promise<void>
  createTopic(input: CreateTopicInput): Promise<Topic>
  updateTopic(id: string, input: UpdateTopicInput): Promise<void>
  removeTopic(id: string): Promise<void>
  loadArtifacts(chatId: string): Promise<void>
  loadBookmarks(chatId: string): Promise<void>
  toggleBookmark(chatId: string, target: BookmarkTarget, line: number): Promise<void>
  clearBookmarks(chatId: string): Promise<void>
  openArtifact(name: string | null): void
  toggleArtifactPanel(): void
  setError(msg: string | null): void
  setView(view: 'chat' | 'settings'): void
  updateSettings(patch: SettingsPatch): Promise<void>
  /** Share with the given grants; with none given, uses the defaults or opens the picker. */
  shareChat(id: string, grants?: Grant[]): Promise<void>
  grantAccess(chatId: string, grant: Grant): Promise<void>
  revokeAccess(chatId: string, principal: Principal): Promise<void>
  unshareChat(chatId: string): Promise<void>
  openShareDialog(chatId: string | null): void
  setNotice(notice: State['notice']): void
  loadDirectory(): Promise<DirectoryResponse>
  openSearch(): void
  closeSearch(): void
  openFind(): void
  closeFind(): void
  importClaudeSession(sessionId: string): Promise<void>
  openTopicDialog(target: string | 'new' | null): void
  enterReading(mode: { kind: 'chat' } | { kind: 'artifact'; name: string }): void
  exitReading(): void
}

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id)
  if (i === -1) return [...list, item]
  const next = list.slice()
  next[i] = item
  return next
}

export const useStore = create<State>((set, get) => ({
  ready: false,
  topics: [],
  chats: [],
  selectedChatId: null,
  messages: {},
  artifacts: {},
  bookmarks: {},
  artifactPanelOpen: true,
  selectedArtifact: null,
  summarizing: false,
  error: null,
  notice: null,
  shareDialog: null,
  directory: null,
  view: 'chat',
  settings: null,
  searchStatus: null,
  syncStatus: null,
  activity: {},
  searchOpen: false,
  findOpen: false,
  topicDialog: null,
  readingMode: null,

  async init() {
    const [topics, chats, settings, searchStatus, syncStatus] = await Promise.all([
      window.api.topics.list(),
      window.api.chats.list(),
      window.api.settings.get(),
      window.api.search.status(),
      window.api.sync.status()
    ])
    set({ topics, chats, settings, searchStatus, syncStatus, ready: true })

    window.events.on('search:status', ({ status }) => set({ searchStatus: status }))
    window.events.on('sync:status', ({ status }) => set({ syncStatus: status }))
    window.events.on('message:activity', ({ messageId, activity }) => {
      set((s) => {
        const next = { ...s.activity }
        if (activity) next[messageId] = activity
        else delete next[messageId]
        return { activity: next }
      })
    })

    window.events.on('message:delta', ({ chatId, messageId, text }) => {
      set((s) => {
        const list = s.messages[chatId]
        if (!list) return s
        return {
          messages: {
            ...s.messages,
            [chatId]: list.map((m) => (m.id === messageId ? { ...m, content: m.content + text } : m))
          }
        }
      })
    })
    window.events.on('message:updated', ({ message }) => {
      set((s) => {
        const list = s.messages[message.chatId] ?? []
        return { messages: { ...s.messages, [message.chatId]: upsert(list, message) } }
      })
    })
    window.events.on('chats:reloaded', ({ chats, topics }) => {
      set({ chats, topics })
      void window.api.settings.get().then((settings) => set({ settings }))
    })
    window.events.on('chat:updated', ({ chat }) => {
      set((s) => ({ chats: upsert(s.chats, chat).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) }))
    })
    window.events.on('artifacts:changed', ({ chatId }) => {
      void get().loadArtifacts(chatId)
    })

    if (chats[0]) await get().selectChat(chats[0].id)
  },

  async selectChat(id) {
    set({ selectedChatId: id, selectedArtifact: null, readingMode: null })
    if (!id) return
    if (!get().messages[id]) {
      const msgs = await window.api.chats.messages(id)
      set((s) => ({ messages: { ...s.messages, [id]: msgs } }))
    }
    await Promise.all([get().loadArtifacts(id), get().loadBookmarks(id)])
  },

  async newChat(topicId = null) {
    const chat = await window.api.chats.create({ topicId })
    set((s) => ({ chats: [chat, ...s.chats], messages: { ...s.messages, [chat.id]: [] } }))
    await get().selectChat(chat.id)
  },

  async sendMessage(text, images = []) {
    const chatId = get().selectedChatId
    if (!chatId || (!text.trim() && images.length === 0)) return
    try {
      await window.api.chats.send({ chatId, text, images })
    } catch (err) {
      set({ error: (err as Error).message })
    }
  },

  async cancel() {
    const chatId = get().selectedChatId
    if (chatId) await window.api.chats.cancel(chatId)
  },

  async updateChat(id, input) {
    const chat = await window.api.chats.update(id, input)
    set((s) => ({ chats: upsert(s.chats, chat) }))
  },

  async removeChat(id) {
    await window.api.chats.remove(id)
    const chats = get().chats.filter((c) => c.id !== id)
    set({ chats })
    if (get().selectedChatId === id) await get().selectChat(chats[0]?.id ?? null)
  },

  async summarize() {
    const chatId = get().selectedChatId
    if (!chatId) return
    set({ summarizing: true })
    try {
      const a = await window.api.chats.summarize(chatId)
      set({ selectedArtifact: a.name, artifactPanelOpen: true })
    } catch (err) {
      set({ error: (err as Error).message })
    } finally {
      set({ summarizing: false })
    }
  },

  async createTopic(input) {
    const topic = await window.api.topics.create(input)
    set((s) => ({ topics: [...s.topics, topic].sort((a, b) => a.name.localeCompare(b.name)) }))
    return topic
  },

  async updateTopic(id, input) {
    const topic = await window.api.topics.update(id, input)
    // Inherited tags may have changed; refresh chats.
    const chats = await window.api.chats.list()
    set((s) => ({ topics: upsert(s.topics, topic).sort((a, b) => a.name.localeCompare(b.name)), chats }))
  },

  async removeTopic(id) {
    await window.api.topics.remove(id)
    const chats = await window.api.chats.list()
    set((s) => ({ topics: s.topics.filter((t) => t.id !== id), chats }))
  },

  async loadArtifacts(chatId) {
    const list = await window.api.artifacts.list(chatId)
    set((s) => ({ artifacts: { ...s.artifacts, [chatId]: list } }))
  },

  async loadBookmarks(chatId) {
    const list = await window.api.bookmarks.list(chatId)
    set((s) => ({ bookmarks: { ...s.bookmarks, [chatId]: list } }))
  },

  async toggleBookmark(chatId, target, line) {
    const list = await window.api.bookmarks.toggle(chatId, target, line)
    set((s) => ({ bookmarks: { ...s.bookmarks, [chatId]: list } }))
  },

  async clearBookmarks(chatId) {
    await window.api.bookmarks.clear(chatId)
    set((s) => ({ bookmarks: { ...s.bookmarks, [chatId]: [] } }))
  },

  openArtifact(name) {
    set({ selectedArtifact: name, artifactPanelOpen: true })
  },

  toggleArtifactPanel() {
    set((s) => ({ artifactPanelOpen: !s.artifactPanelOpen }))
  },

  setError(msg) {
    set({ error: msg })
  },

  setView(view) {
    set({ view })
  },

  async updateSettings(patch) {
    const settings = await window.api.settings.update(patch)
    set({ settings })
  },

  async shareChat(id, grants) {
    const server = get().settings?.server
    if (!grants) {
      // Topic default wins over the server default; either way "ask every time" opens the picker.
      const chat = get().chats.find((c) => c.id === id)
      const topic = chat?.topicId ? get().topics.find((t) => t.id === chat.topicId) : undefined
      const defaults = topic?.defaultShareWith ?? server?.defaultShareWith ?? []
      if (defaults.length && !server?.askBeforeShare) grants = defaults
      else return set({ shareDialog: id })
    }
    try {
      const chat = await window.api.chats.share(id, grants)
      set((s) => ({ chats: upsert(s.chats, chat) }))
      const who = grants.map((g) => g.label).join(', ')
      get().setNotice({
        text: grants.length ? `Shared with ${who}` : 'Shared, nobody else has access yet',
        action: { label: 'Change', run: () => set({ shareDialog: id, notice: null }) }
      })
    } catch (err) {
      set({ error: (err as Error).message })
    }
  },

  async grantAccess(chatId, grant) {
    try {
      await window.api.chats.grant(chatId, grant)
    } catch (err) {
      set({ error: (err as Error).message })
    }
  },

  async revokeAccess(chatId, principal) {
    try {
      await window.api.chats.revoke(chatId, principal)
    } catch (err) {
      set({ error: (err as Error).message })
    }
  },

  async unshareChat(chatId) {
    try {
      const chat = await window.api.chats.unshare(chatId)
      set((s) => ({ chats: upsert(s.chats, chat) }))
      get().setNotice({ text: 'Sharing stopped. The chat stays here; others lost access.' })
    } catch (err) {
      set({ error: (err as Error).message })
    }
  },

  openShareDialog(chatId) {
    set({ shareDialog: chatId })
  },

  setNotice(notice) {
    set({ notice })
    if (notice) setTimeout(() => get().notice === notice && set({ notice: null }), 6000)
  },

  async loadDirectory() {
    const directory = await window.api.sync.directory()
    set({ directory })
    return directory
  },

  openFind() {
    set({ findOpen: true })
  },

  closeFind() {
    set({ findOpen: false })
  },

  openSearch() {
    set({ searchOpen: true })
  },

  closeSearch() {
    set({ searchOpen: false })
  },

  openTopicDialog(target) {
    set({ topicDialog: target })
  },

  enterReading(mode) {
    set({ readingMode: mode, searchOpen: false })
  },

  exitReading() {
    set({ readingMode: null })
  },

  async importClaudeSession(sessionId) {
    const current = get().chats.find((c) => c.id === get().selectedChatId)
    const chat = await window.api.claudeSessions.import({ sessionId, topicId: current?.topicId ?? null })
    set((s) => ({ chats: [chat, ...s.chats] }))
    await get().selectChat(chat.id)
  }
}))

if (import.meta.env.DEV) (window as unknown as { __store: unknown }).__store = useStore
