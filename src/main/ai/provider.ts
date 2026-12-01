import type { EffortLevel, ImageAttachment, Message, ModelId } from '@ai-chat-tool/protocol'

export interface ArtifactBridge {
  list(): { name: string; updatedAt: string }[]
  read(name: string): string | null
  write(name: string, content: string): void
}

/**
 * Documents the chat can read but does not own. Labels are the only handle the model gets:
 * it can name a document from `list()`, never a path of its own choosing.
 */
export interface ReferenceBridge {
  list(): { label: string; origin: string; available: boolean }[]
  read(label: string, opts?: ReadOptions): Promise<ReadResult>
  search(label: string, query: string, sheet?: string): Promise<ReadResult>
}

/** Long documents come back a page at a time; `offset` is a 1-based line number. */
export interface ReadOptions {
  sheet?: string
  offset?: number
  limit?: number
}

export type ReadResult = { ok: true; text: string } | { ok: false; error: string }

/**
 * Files on this computer, named by path. A path is only a request: whoever implements the
 * bridge decides whether the file may be read, which for the app means asking the user the
 * first time. A refusal comes back as an error result, never as an exception.
 */
export interface FileBridge {
  /** Every file under a folder, subfolders included. */
  list(path: string): Promise<ReadResult>
  read(path: string, opts?: ReadOptions): Promise<ReadResult>
  search(path: string, query: string, sheet?: string): Promise<ReadResult>
}

export interface TurnInput {
  chatId: string
  /** Working directory for the provider session (per chat). */
  cwd: string
  model: ModelId
  /** Reasoning effort; undefined leaves it to the model. */
  effort?: EffortLevel
  /** Previous provider session to resume, if any. */
  sessionId: string | null
  /** Full stored history, used to rebuild context when a session can't be resumed. */
  history: Message[]
  userText: string
  /** Images attached to this turn's user message. */
  images?: ImageAttachment[]
  /** Extra instructions from the chat's topic, appended to the base system prompt. */
  instructions?: string
  /** Set for shared chats: the sender's display name. User turns are then attributed by name. */
  author?: string
  /** Allow WebSearch and WebFetch built-in tools. */
  webAccess?: boolean
  artifacts: ArtifactBridge
  references: ReferenceBridge
  files: FileBridge
  signal: AbortSignal
}

export interface TurnEvents {
  onDelta(text: string): void
  /** A tool call started: name plus a one-line detail (query, URL). */
  onToolUse(name: string, detail: string): void
  /** Replace the live text with the authoritative text so far (after a completed block or a retried response). */
  onReplace(text: string): void
  onSessionId(id: string): void
  onArtifactWritten(name: string): void
}

export interface TurnResult {
  text: string
  sessionId: string | null
  costUsd: number
}

export interface CompletionInput {
  model: ModelId
  system: string
  prompt: string
  signal?: AbortSignal
}

/**
 * A chat model provider. The Claude Agent SDK is the only implementation for
 * now; other providers plug in behind this interface.
 */
export interface ChatProvider {
  readonly id: string
  runTurn(input: TurnInput, events: TurnEvents): Promise<TurnResult>
  /** Single-shot, tool-less completion used for titles and summaries. */
  complete(input: CompletionInput): Promise<string>
}
