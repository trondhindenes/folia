import type { AdminUserInfo, ChatAccess, DirectoryResponse, Grant, GroupInfo, InviteInfo, Principal, ServerRole, UserInfo } from './sync'
// Domain model shared between main, preload and renderer.
// This is also the contract the future server API will expose.

export type ModelId =
  | 'claude-fable-5-2'
  | 'claude-fable-5-1'
  | 'claude-opus-5-5'
  | 'claude-opus-5'
  | 'claude-sonnet-5-5'
  | 'claude-sonnet-5'
  | 'claude-haiku-5-5'
  | 'claude-haiku-4-5'

/** How much the model reasons before answering. Higher is slower, costs more and is better on hard problems. */
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export const EFFORT_LEVELS: { id: EffortLevel; label: string }[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra high' },
  { id: 'max', label: 'Max' }
]

export interface ModelInfo {
  id: ModelId
  label: string
  description: string
  /** What the model uses when no effort is chosen; absent when the model takes no effort setting. */
  defaultEffort?: EffortLevel
}

export const MODELS: ModelInfo[] = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2', description: 'Deepest reasoning; slower and pricier than Opus', defaultEffort: 'high' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', description: 'Long-running agentic and knowledge work; the default', defaultEffort: 'medium' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', description: 'Fast and capable', defaultEffort: 'high' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', description: 'Fastest, cheapest', defaultEffort: 'medium' },
  // Older models stay selectable so chats that use them keep working.
  { id: 'claude-fable-5-1', label: 'Fable 5.1', description: 'Previous Fable, still available', defaultEffort: 'high' },
  { id: 'claude-opus-5', label: 'Opus 5', description: 'Previous Opus, still available', defaultEffort: 'high' },
  { id: 'claude-sonnet-5', label: 'Sonnet 5', description: 'Previous Sonnet, still available', defaultEffort: 'high' },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5', description: 'Previous Haiku, still available' }
]

/** The effort to send for this chat's model, or undefined to leave it to the model. */
export function effectiveEffort(model: ModelId, effort: EffortLevel | null): EffortLevel | undefined {
  const info = MODELS.find((m) => m.id === model)
  return info?.defaultEffort && effort ? effort : undefined
}

export const DEFAULT_MODEL: ModelId = 'claude-opus-5-5'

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
  /**
   * Set while the topic is archived. Archiving is only about clutter: the topic and its chats
   * leave the sidebar's default view, and everything else (search, sharing) carries on as before.
   */
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface Chat {
  id: string
  topicId: string | null
  title: string
  model: ModelId
  /** Reasoning effort chosen for this chat; null leaves it to the model's default. Local, never synced. */
  effort: EffortLevel | null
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
  /** The effort the reply was produced with, when one was chosen. */
  effort?: EffortLevel
  /** When a failed reply's prompt was sent again, so it is not offered for retry twice. */
  retriedAt?: string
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

/**
 * Where a reference points. Artifact and chat references resolve through the repos on every
 * read, so they always see the source chat's current content rather than a snapshot. A chat
 * reference is the whole transcript of another chat.
 */
export type ReferenceSource =
  | { kind: 'artifact'; chatId: string; name: string }
  | { kind: 'chat'; chatId: string }
  | { kind: 'file'; path: string }

/**
 * A document a chat can read but does not own: another chat's artifact or whole transcript, or
 * a file on this computer. Strictly local, never synced - a path means nothing on someone else's machine.
 */
export interface Reference {
  id: string
  chatId: string
  source: ReferenceSource
  /** How the assistant addresses this document, unique within the chat. */
  label: string
  /** One line saying where it comes from, resolved when listed: a chat title, or a path. */
  origin: string
  /** False when the source has since been deleted or moved. */
  available: boolean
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

/**
 * The model slots the Claude Code CLI resolves internally. It asks for a tier by alias for its
 * own background work, so an endpoint that serves one model has to answer for every slot the
 * installed CLI knows about - `fable` is a fourth slot newer CLIs added.
 */
export interface BackendModelMap {
  opus: string
  sonnet: string
  haiku: string
  fable: string
}

/**
 * An Anthropic-compatible endpoint to run replies against (vLLM, a gateway, a proxy) instead of
 * Anthropic's API and the user's Claude Code login. Off by default: the login is the normal path,
 * and nothing here is injected into the CLI unless `enabled` is set.
 */
export interface BackendSettings {
  enabled: boolean
  /** Origin of the compatible API, e.g. http://localhost:8000. Sent as ANTHROPIC_BASE_URL. */
  baseUrl: string
  /** Sent as ANTHROPIC_API_KEY. Local servers usually accept any non-empty value. */
  apiKey: string
  /** Optional bearer credential for gateways that want one; sent as ANTHROPIC_AUTH_TOKEN. */
  authToken: string
  /** What to send for each slot. A blank slot keeps that tier's real Anthropic model name. */
  models: BackendModelMap
  /**
   * Sets CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1, which stops the CLI making calls to
   * Anthropic that are not part of answering. On by default with a custom backend, where those
   * calls would reach a host the endpoint has nothing to do with.
   */
  disableNonessentialTraffic: boolean
  /**
   * Sets CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1. Measured against CLI 2.1.265 this drops three
   * beta opt-ins (thinking-token-count, context-management, prompt-caching-scope) and the
   * `context_management` field from the request body.
   */
  disableExperimentalBetas: boolean
  /**
   * Sets CLAUDE_CODE_DISABLE_THINKING=1, which drops the `thinking: {type:"adaptive"}` field from
   * the request. Adaptive thinking is an Anthropic-model feature and a shim may reject the field.
   */
  disableThinking: boolean
}

/** What a custom endpoint reported when asked for its model list. */
export interface BackendProbe {
  ok: boolean
  /** The URL that was asked, so the UI can say where the answer came from. */
  url: string
  /** Model ids the endpoint serves, in the order it gave them. */
  models: string[]
  status: number | null
  error: string | null
}

export interface AssistantSettings {
  /** Let the assistant search the web and fetch pages (WebSearch / WebFetch tools). */
  webAccess: boolean
  /** Path to the Claude Code executable. Empty: found automatically (native installer location, Homebrew, PATH). */
  claudePath: string
  backend: BackendSettings
}

/** Patches reach `backend` and its model map one field at a time, so both merge rather than replace. */
export interface AssistantSettingsPatch extends Partial<Omit<AssistantSettings, 'backend'>> {
  backend?: Partial<Omit<BackendSettings, 'models'>> & { models?: Partial<BackendModelMap> }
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

/** How a calendar date is written. 'friendly' gives recent moments as an age ("5m ago"). */
export type DateFormat = 'system' | 'iso8601' | 'us' | 'eu' | 'dot' | 'friendly'
export type ClockFormat = 'system' | '24h' | '12h'

/** How dates and times are shown in the app. 'system' follows the computer's region settings. */
export interface DisplaySettings {
  dateFormat: DateFormat
  clockFormat: ClockFormat
}

export interface ReadingSettings {
  /** Key combination that enters and leaves reading mode, e.g. "Tab" or "Ctrl+Shift+R". Empty: none. */
  toggleKey: string
}

// ---- Publishing ----------------------------------------------------------

export type PublishProvider = 'outline' | 'onedrive'

export interface OutlineSettings {
  /** Base URL of the Outline instance, e.g. https://team.getoutline.com. Empty: not configured. */
  url: string
  /** A personal API token from Outline's Settings → API. */
  token: string
}

/**
 * OneDrive through Microsoft Graph. Sign-in is the device-code flow against an Entra app
 * registration; the tokens live in an encrypted cache next to the database, never in settings.
 */
export interface OneDriveSettings {
  /** Application (client) id of the Entra registration. Empty: not configured. */
  clientId: string
  /** Directory (tenant) id, or "common" for a multi-tenant registration. */
  tenantId: string
  /**
   * Also reach folders shared with the user and team (SharePoint) libraries. Asks for
   * Files.ReadWrite.All instead of Files.ReadWrite, which many tenants make an admin approve.
   */
  sharedAccess: boolean
}

export interface PublishSettings {
  outline: OutlineSettings
  onedrive: OneDriveSettings
}

export interface PublishSettingsPatch {
  outline?: Partial<OutlineSettings>
  onedrive?: Partial<OneDriveSettings>
}

/** What a person has to do to finish a device-code sign-in. */
export interface DeviceCodePrompt {
  provider: PublishProvider
  userCode: string
  verificationUri: string
}

/** A place a document can be pushed to: an Outline collection, later a OneDrive folder. */
export interface PublishTarget {
  provider: PublishProvider
  id: string
  label: string
}

/**
 * Where an artifact has been pushed. Local only, like bookmarks and references: destinations and
 * credentials are personal, so nothing here reaches the sync server.
 */
export interface ArtifactLink {
  id: string
  chatId: string
  artifactName: string
  provider: PublishProvider
  remoteId: string
  remoteUrl: string
  /** The collection or folder it is in, as last read from the provider. */
  targetLabel: string
  /** The remote document's title, as last read from the provider. */
  remoteTitle: string
  /** Null for a link made to an existing page that has not been pushed to yet. */
  pushedAt: string | null
  /** True when the artifact has changed since the last push. Computed when listed, never stored. */
  dirty: boolean
}

export type PublishCheck = { ok: true; account: string } | { ok: false; error: string }

export interface Settings {
  search: SearchSettings
  server: ServerSettings
  assistant: AssistantSettings
  reading: ReadingSettings
  display: DisplaySettings
  publish: PublishSettings
}

export interface SettingsPatch {
  search?: Partial<SearchSettings>
  server?: Partial<ServerSettings>
  assistant?: AssistantSettingsPatch
  reading?: Partial<ReadingSettings>
  display?: Partial<DisplaySettings>
  publish?: PublishSettingsPatch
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
  effort?: EffortLevel | null
  title?: string
}

export interface UpdateChatInput {
  title?: string
  topicId?: string | null
  model?: ModelId
  /** null goes back to the model's default. */
  effort?: EffortLevel | null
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
  archived?: boolean
}

export interface SendMessageInput {
  chatId: string
  text: string
  images?: ImageAttachment[]
}

/**
 * A prompt waiting for the reply in front of it to finish. Queued prompts live in the main
 * process only: they have not reached the model, are not part of the chat's history, and are
 * dropped when the app quits or the running reply is stopped.
 */
export interface QueuedPrompt {
  id: string
  chatId: string
  text: string
  /** How many images are attached; the bytes stay in main until the turn starts. */
  images: number
}

/**
 * The assistant asked to read a file, or to list a folder, that it was given a path to, and the
 * reply is waiting on the person's answer. Lives in the main process only, like queued prompts:
 * it is never stored or synced, and it is answered "no" when the reply is stopped or the app quits.
 */
export interface FileApproval {
  id: string
  chatId: string
  /** The reply that is waiting. */
  messageId: string
  /** What was asked for: one file to read, or a folder to list. */
  kind: 'file' | 'folder'
  path: string
  name: string
  /** The folder a grant for "the whole folder" would cover, shortened for display. */
  folder: string
  /** False when that folder is too broad to hand over in one click (the home folder, the disk). */
  folderOffered: boolean
  /** Bytes, for a file. */
  size: number
}

/** The person's answer: this file only, everything in the folder and below, or no. */
export type ApprovalDecision = 'file' | 'folder' | 'deny'

/**
 * A file or folder the person has allowed the assistant to read in a chat. Permission only: it
 * is not shown to the assistant and nothing is read until the assistant asks for a path under
 * it. A folder covers its subfolders and allows listing them. Local to this install, never synced.
 */
export interface FileGrant {
  id: string
  chatId: string
  kind: 'file' | 'folder'
  path: string
  /** The path shortened for display. */
  display: string
  createdAt: string
}

/** A prompt either started a turn, or went behind the reply already running in that chat. */
export type SendResult =
  | { status: 'started'; userMessage: Message; assistantMessage: Message }
  | { status: 'queued'; prompt: QueuedPrompt }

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
    /** Asks the configured custom endpoint which models it serves. Works while the backend is still off. */
    backendModels(): Promise<BackendProbe>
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
    send(input: SendMessageInput): Promise<SendResult>
    /** Send the prompt behind a failed or interrupted reply again, as a new turn. */
    retry(messageId: string): Promise<SendResult>
    /** Prompts waiting behind the chat's running reply. */
    queue(chatId: string): Promise<QueuedPrompt[]>
    /** Drop one queued prompt before it runs. */
    dequeue(chatId: string, id: string): Promise<void>
    /** Stop the running reply and drop everything queued behind it. */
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
  /** Documents a chat can read but does not own. Local to this install, never synced. */
  references: {
    list(chatId: string): Promise<Reference[]>
    /** Opens a file picker; resolves to the references added, or an empty list if cancelled. */
    addFiles(chatId: string): Promise<Reference[]>
    addArtifact(chatId: string, source: { chatId: string; name: string }): Promise<Reference>
    /** The whole transcript of another chat, read live. */
    addChat(chatId: string, sourceChatId: string): Promise<Reference>
    remove(chatId: string, id: string): Promise<void>
  }
  /** Files the assistant is waiting for permission to read. */
  approvals: {
    list(chatId: string): Promise<FileApproval[]>
    /** Anything but 'deny' is remembered as a grant on the chat, so it is not asked about again. */
    respond(id: string, decision: ApprovalDecision): Promise<void>
    /** What the assistant may already read in this chat without asking. */
    grants(chatId: string): Promise<FileGrant[]>
    revoke(chatId: string, grantId: string): Promise<void>
  }
  publish: {
    /** Every target the configured providers offer, e.g. Outline collections. */
    targets(): Promise<PublishTarget[]>
    /** Where the chat's artifacts have been pushed. */
    links(chatId: string): Promise<ArtifactLink[]>
    /** Push an artifact somewhere new; the link is remembered so later pushes update it. */
    push(chatId: string, name: string, target: PublishTarget): Promise<ArtifactLink>
    /** Push the artifact's current content to an existing link. */
    update(linkId: string): Promise<ArtifactLink>
    /**
     * Attach an artifact to a page that already exists at the provider, given its URL or id.
     * Nothing is pushed: the link starts out dirty so the next Update sends the content.
     */
    link(chatId: string, name: string, provider: PublishProvider, ref: string): Promise<ArtifactLink>
    /** Re-read the remote page's title, location and URL after it was renamed or moved. */
    refresh(linkId: string): Promise<ArtifactLink>
    /** Turn a pasted folder link into a target, for folders the provider does not list. */
    resolveTarget(provider: PublishProvider, ref: string): Promise<PublishTarget>
    /** Forget a link. The remote document is left alone. */
    unlink(linkId: string): Promise<void>
    /** Try the provider's credentials and say who they belong to. */
    check(provider: PublishProvider): Promise<PublishCheck>
    /**
     * Interactive sign-in for providers that need one (OneDrive). Resolves when it completes;
     * the code to type arrives meanwhile as a `publish:deviceCode` event.
     */
    signIn(provider: PublishProvider): Promise<PublishCheck>
    cancelSignIn(provider: PublishProvider): Promise<void>
    signOut(provider: PublishProvider): Promise<void>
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
  'queue:changed': { chatId: string; queued: QueuedPrompt[] }
  'artifacts:changed': { chatId: string }
  'references:changed': { chatId: string }
  'approvals:changed': { chatId: string; pending: FileApproval[] }
  'grants:changed': { chatId: string }
  'links:changed': { chatId: string }
  'publish:deviceCode': DeviceCodePrompt
  'search:status': { status: SearchStatus }
  'sync:status': { status: SyncStatus }
}

export type EventName = keyof Events
