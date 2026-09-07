import type { AdminUserInfo, ChatAccess, DirectoryResponse, Grant, GroupInfo, InviteInfo, Principal, ServerRole, UserInfo } from './sync'
// Domain model shared between main, preload and renderer.
// This is also the contract the future server API will expose.

export type ModelId = 'claude-opus-5' | 'claude-sonnet-5' | 'claude-haiku-4-5'

export interface ModelInfo {
  id: ModelId
  label: string
  description: string
}

export const MODELS: ModelInfo[] = [
  { id: 'claude-opus-5', label: 'Opus 5', description: 'Most capable, best for research' },
  { id: 'claude-sonnet-5', label: 'Sonnet 5', description: 'Fast and capable' },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5', description: 'Fastest, cheapest' }
]

export const DEFAULT_MODEL: ModelId = 'claude-opus-5'

/**
 * A tag is a keyword. `value` is empty for plain keywords; the optional
 * key=value form exists for the few structured dimensions that need it.
 */
export interface Tag {
  key: string
  value: string
}

export function tagLabel(t: Tag): string {
  return t.value ? `${t.key}=${t.value}` : t.key
}

/** Parse "keyword" or "key=value" typed by a user. */
export function parseTag(raw: string): Tag | null {
  const text = raw.trim().replace(/^#/, '')
  if (!text) return null
  const i = text.indexOf('=')
  if (i <= 0) return { key: text, value: '' }
  return { key: text.slice(0, i).trim(), value: text.slice(i + 1).trim() }
}

/** Machine-readable properties of a chat (import origin, paths). Not tags. */
export type ChatMetadata = Record<string, string>

export interface ChatSharing {
  ownerId: string | null
  ownerName: string | null
  grants: Grant[]
}

export interface Topic {
  id: string
  name: string
  description: string
  /** Extra instructions prepended to the assistant's system prompt for every chat in this topic. */
  systemPrompt: string
  /** Who Share hands chats in this topic to. Null means use the server default from Settings. */
  defaultShareWith: Grant[] | null
  tags: Tag[]
  createdAt: string
  updatedAt: string
}

export interface Chat {
  id: string
  topicId: string | null
  title: string
  model: ModelId
  /** Provider-specific session handle (Agent SDK session id). */
  providerSessionId: string | null
  /** Working directory for the provider session. Null means the chat's own data folder. */
  workingDir: string | null
  /** Set when the chat is published to the sync server. */
  sharedAt: string | null
  /** Owner and grants as last seen from the server; null for chats that were never shared. */
  sharing: ChatSharing | null
  metadata: ChatMetadata
  tags: Tag[]
  /** Tags inherited from the containing topic. Read-only on the chat. */
  inheritedTags: Tag[]
  createdAt: string
  updatedAt: string
}

export type MessageRole = 'user' | 'assistant'

export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

/** An image pasted into the composer, sent with the next message. */
export interface ImageAttachment {
  name: string
  mediaType: ImageMediaType
  /** Base64 without a data: prefix. */
  data: string
}

/** An image stored with a message. Served to the renderer via attachment://<chatId>/<file>. */
export interface StoredImage {
  name: string
  mediaType: ImageMediaType
  file: string
}

export function attachmentUrl(chatId: string, file: string): string {
  return `attachment://${chatId}/${encodeURIComponent(file)}`
}

export interface ToolUseRecord {
  name: string
  /** Search query, URL, or similar one-line detail. */
  detail: string
}

export interface MessageMeta {
  /** Artifact names written by the assistant during this turn. */
  artifacts?: string[]
  /** Images the user attached to this message. */
  images?: StoredImage[]
  /** Display name of the person who wrote a user message in a shared chat. */
  author?: string
  /** True when the message was produced on another client and synced in. */
  remote?: boolean
  /** Tool calls the assistant made while producing this message (web search, fetch). */
  tools?: ToolUseRecord[]
  costUsd?: number
  model?: string
}

export interface Message {
  id: string
  chatId: string
  role: MessageRole
  content: string
  status: 'streaming' | 'complete' | 'error'
  error: string | null
  meta: MessageMeta
  createdAt: string
}

/** Where a bookmark points: a source line of one message's content or of one artifact. Strictly local, never synced. */
export type BookmarkTarget = { kind: 'message'; messageId: string } | { kind: 'artifact'; name: string }

export interface Bookmark {
  id: string
  chatId: string
  target: BookmarkTarget
  /** 1-based line in the target's markdown source; the UI treats the rendered block starting there as the unit. */
  line: number
  createdAt: string
}

export type ArtifactKind = 'markdown'

export interface Artifact {
  id: string
  chatId: string
  /** File name including extension, unique per chat. */
  name: string
  kind: ArtifactKind
  createdAt: string
  updatedAt: string
}

export interface ArtifactWithContent extends Artifact {
  content: string
}

export const SUMMARY_ARTIFACT_NAME = 'SUMMARY.md'

// ---- Settings and search ------------------------------------------------

export type SearchRuntime = 'binary' | 'docker'

export interface SearchSettings {
  enabled: boolean
  runtime: SearchRuntime
  port: number
  apiKey: string
}

export interface ServerSettings {
  /** Base URL of the sync server, empty when not configured. */
  url: string
  /** Stable id of this installation; the server echoes it on our own events. */
  clientId: string
  /** Who Share hands a chat to without asking. Labels are kept so the list renders offline. */
  defaultShareWith: Grant[]
  /** Open the picker even when defaults exist. */
  askBeforeShare: boolean
}

export interface AssistantSettings {
  /** Let the assistant search the web and fetch pages (WebSearch / WebFetch tools). */
  webAccess: boolean
  /** Path to the Claude Code executable. Empty: found automatically (native installer location, Homebrew, PATH). */
  claudePath: string
}

/** The Claude Code CLI the app drives. Not bundled: it is the one installed on the machine. */
export interface ClaudeCliInfo {
  /** Empty when none was found. */
  path: string
  version: string
  /** CLI version the SDK in this build was made for. */
  sdkVersion: string
  source: 'settings' | 'search'
  /** Why it will not work, or a warning when it might not; null when fine. */
  problem: string | null
}

export interface ReadingSettings {
  /** Key combination that enters and leaves reading mode, e.g. "Tab" or "Ctrl+Shift+R". Empty: none. */
  toggleKey: string
}

export interface Settings {
  search: SearchSettings
  server: ServerSettings
  assistant: AssistantSettings
  reading: ReadingSettings
}

export interface SettingsPatch {
  search?: Partial<SearchSettings>
  server?: Partial<ServerSettings>
  assistant?: Partial<AssistantSettings>
  reading?: Partial<ReadingSettings>
}

export interface SyncStatus {
  configured: boolean
  connected: boolean
  url: string
  /** Who we are on the server; null when signed out. */
  user: UserInfo | null
  /** A browser sign-in is in progress. */
  signingIn: boolean
  error: string | null
}

export type SearchServerState = 'disabled' | 'not-installed' | 'stopped' | 'starting' | 'running' | 'error'

export interface SearchStatus {
  enabled: boolean
  runtime: SearchRuntime
  port: number
  binary: { installed: boolean; version: string; path: string | null }
  download: { active: boolean; progress: number; error: string | null }
  server: SearchServerState
  error: string | null
  documents: number
  indexing: boolean
}

export type SearchKind = 'message' | 'artifact'

export interface SearchQuery {
  q: string
  tags?: string[]
  kind?: SearchKind | null
  limit?: number
}

export interface SearchHit {
  id: string
  kind: SearchKind
  chatId: string
  chatTitle: string
  topicName: string | null
  artifactName: string | null
  role: MessageRole | null
  /** Snippet with <mark> tags around matches. */
  snippet: string
  tags: string[]
  createdAt: string
}

export interface SearchResult {
  hits: SearchHit[]
  found: number
  tagFacets: { value: string; count: number }[]
}

// ---- IPC contract -------------------------------------------------------

export interface CreateChatInput {
  topicId?: string | null
  model?: ModelId
  title?: string
}

export interface UpdateChatInput {
  title?: string
  topicId?: string | null
  model?: ModelId
  tags?: Tag[]
}

export interface CreateTopicInput {
  name: string
  description?: string
  systemPrompt?: string
  defaultShareWith?: Grant[] | null
  tags?: Tag[]
}

export interface UpdateTopicInput {
  name?: string
  description?: string
  systemPrompt?: string
  defaultShareWith?: Grant[] | null
  tags?: Tag[]
}

export interface SendMessageInput {
  chatId: string
  text: string
  images?: ImageAttachment[]
}

/** A session from the local Claude Code session catalog (~/.claude/projects). */
export interface ClaudeSessionInfo {
  id: string
  title: string
  cwd: string | null
  lastModified: string
  createdAt: string | null
  sizeBytes: number | null
}

export interface ImportClaudeSessionInput {
  sessionId: string
  topicId?: string | null
}

export interface AppInfo {
  dataDir: string
  version: string
}

/** Request/response API exposed to the renderer. */
export interface Api {
  app: {
    info(): Promise<AppInfo>
    /** Re-checks the installed Claude Code CLI. */
    claudeCli(): Promise<ClaudeCliInfo>
  }
  topics: {
    list(): Promise<Topic[]>
    create(input: CreateTopicInput): Promise<Topic>
    update(id: string, input: UpdateTopicInput): Promise<Topic>
    remove(id: string): Promise<void>
  }
  chats: {
    list(): Promise<Chat[]>
    get(id: string): Promise<Chat | null>
    create(input: CreateChatInput): Promise<Chat>
    update(id: string, input: UpdateChatInput): Promise<Chat>
    remove(id: string): Promise<void>
    messages(chatId: string): Promise<Message[]>
    send(input: SendMessageInput): Promise<{ userMessage: Message; assistantMessage: Message }>
    cancel(chatId: string): Promise<void>
    summarize(chatId: string): Promise<Artifact>
    /** Publish a chat to the sync server and grant access to the given principals. */
    share(chatId: string, grants: Grant[]): Promise<Chat>
    /** Owner only: add or change one grant on a shared chat. */
    grant(chatId: string, grant: Grant): Promise<void>
    /** Owner only: remove one grant. */
    revoke(chatId: string, principal: Principal): Promise<void>
    /** Owner only: stop sharing; everyone else loses access, the local copy stays. */
    unshare(chatId: string): Promise<Chat>
  }
  settings: {
    get(): Promise<Settings>
    update(patch: SettingsPatch): Promise<Settings>
  }
  sync: {
    status(): Promise<SyncStatus>
    /** Users and groups on the server that a chat can be shared with. */
    directory(): Promise<DirectoryResponse>
    /** Live access list for a shared chat. */
    access(chatId: string): Promise<ChatAccess>
    /** Breakglass: drop the server URL, session, every shared flag and default share list. Chats stay. */
    forgetServer(): Promise<void>
  }
  auth: {
    /** Opens the server's sign-in page in the browser and resolves once the app holds a session. */
    signIn(): Promise<UserInfo>
    cancelSignIn(): Promise<void>
    signOut(): Promise<void>
  }
  /** Server administration; every call fails unless the signed-in user is a server admin. */
  admin: {
    users(): Promise<AdminUserInfo[]>
    updateUser(id: string, patch: { name?: string; role?: ServerRole; disabled?: boolean }): Promise<UserInfo>
    createInvite(email: string): Promise<InviteInfo>
    groups(): Promise<GroupInfo[]>
    createGroup(name: string): Promise<GroupInfo>
    deleteGroup(id: string): Promise<void>
    groupMembers(id: string): Promise<UserInfo[]>
    addGroupMember(groupId: string, userId: string): Promise<void>
    removeGroupMember(groupId: string, userId: string): Promise<void>
  }
  search: {
    status(): Promise<SearchStatus>
    download(): Promise<void>
    reindex(): Promise<void>
    query(input: SearchQuery): Promise<SearchResult>
  }
  claudeSessions: {
    list(input: { q?: string; limit?: number }): Promise<{ sessions: ClaudeSessionInfo[]; total: number }>
    import(input: ImportClaudeSessionInput): Promise<Chat>
  }
  /** Reading-position bookmarks, local to this install. */
  bookmarks: {
    list(chatId: string): Promise<Bookmark[]>
    /** Adds the bookmark, or removes it if one exists at that target and line. Returns the chat's bookmarks. */
    toggle(chatId: string, target: BookmarkTarget, line: number): Promise<Bookmark[]>
    clear(chatId: string): Promise<void>
  }
  artifacts: {
    list(chatId: string): Promise<Artifact[]>
    read(chatId: string, name: string): Promise<ArtifactWithContent | null>
    write(chatId: string, name: string, content: string): Promise<Artifact>
    remove(chatId: string, name: string): Promise<void>
    revealInFinder(chatId: string, name: string): Promise<void>
  }
}

/** Push events from main to renderer. */
export interface Events {
  'message:delta': { chatId: string; messageId: string; text: string }
  'message:updated': { message: Message }
  /** Transient progress for a streaming reply, e.g. "Searching the web: …". */
  'message:activity': { chatId: string; messageId: string; activity: string | null }
  'chat:updated': { chat: Chat }
  /** Many chats changed at once (e.g. sharing state reset after a server change); reload the list. */
  'chats:reloaded': { chats: Chat[]; topics: Topic[] }
  'artifacts:changed': { chatId: string }
  'search:status': { status: SearchStatus }
  'sync:status': { status: SyncStatus }
}

export type EventName = keyof Events
