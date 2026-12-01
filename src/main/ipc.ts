import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import type { Api, ApprovalDecision, ArtifactLink, Chat, Events, FileApproval, ImageAttachment, Message, PublishTarget, QueuedPrompt, Reference, SendMessageInput, SendResult, StoredImage } from '@ai-chat-tool/protocol'
import { SUMMARY_ARTIFACT_NAME, effectiveEffort } from '@ai-chat-tool/protocol'

/** Recorded on the reply so it is visible later which effort produced it. */
function effortMeta(chat: Chat): { effort?: NonNullable<ReturnType<typeof effectiveEffort>> } {
  const effort = effectiveEffort(chat.model, chat.effort)
  return effort ? { effort } : {}
}
import { openDb } from './db'
import * as topics from './repos/topics'
import * as chats from './repos/chats'
import * as messages from './repos/messages'
import * as artifacts from './repos/artifacts'
import * as bookmarks from './repos/bookmarks'
import * as references from './repos/references'
import * as grants from './repos/grants'
import * as links from './repos/links'
import { publisherFor, publishers, splitTitle } from './publish'
import { ClaudeAgentProvider } from './ai/claude-agent'
import { ClaudeCli } from './ai/claude-cli'
import { probeBackendModels } from './ai/backend'
import type { ChatProvider, FileBridge, ReadResult, ReferenceBridge } from './ai/provider'
import { checkReadable, pageOf, renderDocument, searchIn, type RenderedDocument } from './documents'
import { listFolder } from './documents/folder'
import { fallbackTitle, generateTitle, summarizeChat } from './ai/tasks'
import { importClaudeSession, listClaudeSessions } from './ai/claude-sessions'
import type { SearchService } from './search/service'
import type { SyncService } from './sync/service'
import type { SettingsStore } from './settings'
import { attachmentsDir, chatDir, dataRoot } from './storage/paths'

const EXT: Record<ImageAttachment['mediaType'], string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp'
}
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

const PICK_REFERENCE: Electron.OpenDialogOptions = {
  title: 'Add reference documents',
  properties: ['openFile', 'multiSelections'],
  filters: [
    { name: 'Documents', extensions: ['md', 'markdown', 'txt', 'csv', 'tsv', 'json', 'yml', 'yaml', 'xml', 'html', 'log', 'docx', 'xlsx', 'xlsm', 'xls'] },
    { name: 'All files', extensions: ['*'] }
  ]
}

/** Persist pasted images under the chat's attachments folder. */
function storeImages(chatId: string, images: ImageAttachment[]): StoredImage[] {
  const dir = attachmentsDir(chatId)
  return images.map((img) => {
    const ext = EXT[img.mediaType]
    if (!ext) throw new Error(`Unsupported image type ${img.mediaType}`)
    const bytes = Buffer.from(img.data, 'base64')
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error(`${img.name} is larger than 5 MB`)
    const file = `${randomUUID()}.${ext}`
    writeFileSync(join(dir, file), bytes)
    return { name: img.name, mediaType: img.mediaType, file }
  })
}

/** Read images stored with a message back into the form a turn takes. */
function loadImages(chatId: string, stored: StoredImage[]): ImageAttachment[] {
  return stored.map((img) => ({
    name: img.name,
    mediaType: img.mediaType,
    data: readFileSync(join(attachmentsDir(chatId), img.file)).toString('base64')
  }))
}

type Handlers = {
  [K in keyof Api]: {
    [M in keyof Api[K]]: Api[K][M] extends (...args: infer A) => Promise<infer R>
      ? (...args: A) => Promise<R> | R
      : never
  }
}

export interface IpcDeps {
  getWindow: () => BrowserWindow | null
  settings: SettingsStore
  search: SearchService
  sync: SyncService
}

export interface IpcHandle {
  /** Stops every in-flight turn and leaves no reply stuck in 'streaming'. Called on quit. */
  shutdown(): Promise<void>
}

export function registerIpc({ getWindow, settings, search, sync }: IpcDeps): IpcHandle {
  const db = openDb()
  const cli = new ClaudeCli()
  const provider: ChatProvider = new ClaudeAgentProvider(
    () => cli.path(settings.get().assistant.claudePath),
    () => settings.get().assistant.backend
  )
  /** In-flight turns by chat id. The ids let a quit publish the interrupted reply to viewers. */
  const running = new Map<string, { ac: AbortController; turnId: string; replyId: string }>()
  /**
   * Prompts typed while a reply was still streaming, oldest first. They stay here — out of the
   * database, the search index and the sync stream — until their turn actually starts, so a
   * queued prompt is never part of the chat's history and never survives a quit.
   */
  const queues = new Map<string, { id: string; text: string; images?: ImageAttachment[] }[]>()

  function emitQueue(chatId: string): void {
    const queued: QueuedPrompt[] = (queues.get(chatId) ?? []).map((q) => ({
      id: q.id,
      chatId,
      text: q.text,
      images: q.images?.length ?? 0
    }))
    emit('queue:changed', { chatId, queued })
  }

  function clearQueue(chatId: string): void {
    if (!queues.delete(chatId)) return
    emitQueue(chatId)
  }

  function emit<E extends keyof Events>(event: E, payload: Events[E]): void {
    getWindow()?.webContents.send(event, payload)
  }

  function artifactBridge(chatId: string) {
    return {
      list: () => artifacts.listArtifacts(db, chatId).map((a) => ({ name: a.name, updatedAt: a.updatedAt })),
      read: (name: string) => artifacts.readArtifact(db, chatId, name)?.content ?? null,
      write: (name: string, content: string) => {
        const a = artifacts.writeArtifact(db, chatId, name, content)
        search.indexArtifact(chatId, a.id)
        sync.publishArtifact(chatId, name, content)
        emit('artifacts:changed', { chatId })
      }
    }
  }

  function referenceBridge(chatId: string): ReferenceBridge {
    return {
      list: () => references.listReferences(db, chatId).map((r) => ({ label: r.label, origin: r.origin, available: r.available })),
      read: (label, opts) => references.readReference(db, chatId, label, opts),
      search: (label, query, sheet) => references.searchReference(db, chatId, label, query, sheet)
    }
  }

  /**
   * Questions the assistant's file tools have put to the person and that are not answered yet,
   * by approval id. Memory only, like the queue: an unanswered one does not outlive its turn.
   * 'covered' is the answer given when a grant made for another question settles this one too.
   */
  type Answer = ApprovalDecision | 'covered'
  const approvals = new Map<string, { request: FileApproval; answer: Promise<Answer>; settle: (answer: Answer) => void }>()

  const pendingApprovals = (chatId: string): FileApproval[] =>
    [...approvals.values()].map((a) => a.request).filter((r) => r.chatId === chatId)

  /** The home folder and everything above it are too much to hand over as "this folder". */
  const tooBroad = (folder: string): boolean => {
    const home = homedir()
    return folder === home || home.startsWith(folder.endsWith(sep) ? folder : folder + sep)
  }

  /** A file the person attached as a reference, or anything a grant reaches. */
  const mayRead = (chatId: string, path: string): boolean =>
    !!references.findFileReference(db, chatId, path) || grants.isGranted(db, chatId, path)

  /** Ask the person whether the assistant may read this. Stopping the reply answers no. */
  function requestApproval(chatId: string, messageId: string, kind: FileApproval['kind'], path: string, signal: AbortSignal): Promise<Answer> {
    if (signal.aborted) return Promise.resolve('deny')
    // Two tool calls for the same thing in one reply share a single question.
    const asked = [...approvals.values()].find((a) => a.request.chatId === chatId && a.request.path === path && a.request.kind === kind)
    if (asked) return asked.answer
    const folder = kind === 'folder' ? path : dirname(path)
    const request: FileApproval = {
      id: randomUUID(),
      chatId,
      messageId,
      kind,
      path,
      name: basename(path),
      folder: references.displayPath(folder),
      folderOffered: !tooBroad(folder),
      size: kind === 'file' ? statSync(path).size : 0
    }
    let settle!: (answer: Answer) => void
    const answer = new Promise<Answer>((resolve) => {
      settle = (given) => {
        if (!approvals.delete(request.id)) return
        signal.removeEventListener('abort', onAbort)
        emit('approvals:changed', { chatId, pending: pendingApprovals(chatId) })
        resolve(given)
      }
    })
    const onAbort = (): void => settle('deny')
    signal.addEventListener('abort', onAbort, { once: true })
    approvals.set(request.id, { request, answer, settle })
    emit('approvals:changed', { chatId, pending: pendingApprovals(chatId) })
    return answer
  }

  /** Record the person's answer as a grant, and let it answer the chat's other open questions. */
  function respondApproval(id: string, decision: ApprovalDecision): void {
    const pending = approvals.get(id)
    if (!pending) return
    const { request } = pending
    if (decision !== 'deny') {
      const folder = request.kind === 'folder' ? request.path : dirname(request.path)
      // A folder can only be listed with a grant on the folder, and a folder too broad to offer
      // cannot be granted by a renderer that asks for it anyway.
      const scope = request.kind === 'folder' ? 'folder' : decision
      if (scope === 'folder' && tooBroad(folder)) return pending.settle('deny')
      grants.addGrant(db, request.chatId, scope, scope === 'folder' ? folder : request.path)
      emit('grants:changed', { chatId: request.chatId })
    }
    pending.settle(decision)
    for (const other of [...approvals.values()]) {
      if (other.request.chatId === request.chatId && grants.isGranted(db, request.chatId, other.request.path)) other.settle('covered')
    }
  }

  /**
   * The assistant's way to the files it is given paths to. Whatever the chat has a grant for, or
   * the person attached as a reference, is read straight away; anything else waits for the
   * person's answer. Grants are checked against the path with symlinks resolved, so a link
   * inside an allowed folder cannot lead out of it.
   */
  function fileBridge(chatId: string, messageId: string, signal: AbortSignal): FileBridge {
    const activity = (text: string | null): void => emit('message:activity', { chatId, messageId, activity: text })

    /** The real path behind what the model typed, or why there is nothing to ask the person about. */
    function resolve(given: string, kind: FileApproval['kind']): { ok: true; path: string } | { ok: false; error: string } {
      const typed = given.trim().replace(/^(['"])(.*)\1$/, '$2')
      const expanded = typed === '~' || typed.startsWith('~/') ? join(homedir(), typed.slice(1)) : typed
      if (!isAbsolute(expanded)) return { ok: false, error: `"${given}" is not a full path. Ask the user where it is.` }
      try {
        // The question shown to the person has to name what is really read.
        const path = realpathSync(expanded)
        if (kind === 'file') checkReadable(path)
        else if (!statSync(path).isDirectory()) return { ok: false, error: `${basename(path)} is a file, not a folder. Use read_file.` }
        else if (tooBroad(path)) return { ok: false, error: `${references.displayPath(path)} is too broad to list. Ask the user which folder inside it they mean.` }
        return { ok: true, path }
      } catch (err) {
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT'
        return { ok: false, error: missing ? `There is nothing at ${expanded}.` : (err as Error).message }
      }
    }

    async function allowed(kind: FileApproval['kind'], path: string): Promise<boolean> {
      const ok = (): boolean => (kind === 'folder' ? grants.isGranted(db, chatId, path) : mayRead(chatId, path))
      if (ok()) return true
      activity(`Waiting for permission to read ${basename(path)}`)
      const answer = await requestApproval(chatId, messageId, kind, path, signal)
      // The grant is what counts, not the answer: it is written before the answer is delivered.
      if (answer !== 'deny' && ok()) return true
      activity(null)
      return false
    }

    const refused = (path: string): { ok: false; error: string } => ({
      ok: false,
      error: `The user did not allow ${basename(path)} to be read. Carry on without it, and do not ask for it again unless they bring it up.`
    })

    async function open(given: string): Promise<{ ok: true; name: string; doc: RenderedDocument } | { ok: false; error: string }> {
      const found = resolve(given, 'file')
      if (!found.ok) return found
      if (!(await allowed('file', found.path))) return refused(found.path)
      const name = basename(found.path)
      activity(`Reading ${name}`)
      try {
        return { ok: true, name, doc: await renderDocument(found.path) }
      } catch (err) {
        return { ok: false, error: (err as Error).message }
      }
    }

    return {
      list: async (given): Promise<ReadResult> => {
        const found = resolve(given, 'folder')
        if (!found.ok) return found
        if (!(await allowed('folder', found.path))) return refused(found.path)
        activity(`Reading folder ${basename(found.path)}`)
        return { ok: true, text: listFolder(found.path) }
      },
      read: async (path, opts): Promise<ReadResult> => {
        const file = await open(path)
        return file.ok ? pageOf(file.doc, file.name, opts) : file
      },
      search: async (path, query, sheet): Promise<ReadResult> => {
        const file = await open(path)
        return file.ok ? searchIn(file.doc, file.name, query, sheet) : file
      }
    }
  }

  async function send(input: SendMessageInput): Promise<SendResult> {
    const chat = chats.getChat(db, input.chatId)
    if (!chat) throw new Error('Chat not found')
    // A reply is already running: park this prompt and start it when that turn ends.
    if (running.has(chat.id)) {
      const prompt = { id: randomUUID(), text: input.text, images: input.images }
      queues.set(chat.id, [...(queues.get(chat.id) ?? []), prompt])
      emitQueue(chat.id)
      return { status: 'queued', prompt: { id: prompt.id, chatId: chat.id, text: prompt.text, images: input.images?.length ?? 0 } }
    }
    return startTurn(chat, input)
  }

  /** Records the prompt and runs the turn. Only ever called with the chat idle. */
  async function startTurn(chat: Chat, input: SendMessageInput): Promise<SendResult> {
    const topic = chat.topicId ? topics.getTopic(db, chat.topicId) : null
    const images = input.images?.length ? storeImages(chat.id, input.images) : undefined
    const history = messages.listMessages(db, chat.id)
    const userMessage = messages.createMessage(db, chat.id, 'user', input.text, 'complete', images ? { images } : {})
    const assistantMessage = messages.createMessage(db, chat.id, 'assistant', '', 'streaming')
    chats.touchChat(db, chat.id)
    emit('message:updated', { message: userMessage })
    emit('message:updated', { message: assistantMessage })
    if (chat.sharedAt) {
      void sync.publishPrompt(chat, userMessage, assistantMessage.id, input.images ?? []).catch((err) => console.error('[sync] publish prompt failed', err))
    }

    const ac = new AbortController()
    running.set(chat.id, { ac, turnId: userMessage.id, replyId: assistantMessage.id })
    const isFirstExchange = history.length === 0

    // Run the turn in the background; the renderer follows along via events.
    void (async () => {
      const written: string[] = []
      const tools: { name: string; detail: string }[] = []
      let streamed = ''
      try {
        const result = await provider.runTurn(
          {
            chatId: chat.id,
            cwd: chat.workingDir ?? chatDir(chat.id),
            model: chat.model,
            effort: effectiveEffort(chat.model, chat.effort),
            sessionId: chat.providerSessionId,
            history,
            userText: input.text,
            images: input.images,
            instructions: topic?.systemPrompt,
            author: chat.sharedAt ? sync.myName : undefined,
            webAccess: settings.get().assistant.webAccess,
            artifacts: artifactBridge(chat.id),
            references: referenceBridge(chat.id),
            files: fileBridge(chat.id, assistantMessage.id, ac.signal),
            signal: ac.signal
          },
          {
            onDelta: (text) => {
              streamed += text
              emit('message:delta', { chatId: chat.id, messageId: assistantMessage.id, text })
              sync.publishDelta(chat.id, userMessage.id, assistantMessage.id, text)
            },
            onSessionId: (id) => chats.setProviderSession(db, chat.id, id),
            onReplace: (text) => {
              streamed = text
              emit('message:updated', { message: { ...assistantMessage, content: text } })
              sync.publishReplace(chat.id, userMessage.id, assistantMessage.id, text)
            },
            onToolUse: (name, detail) => {
              if (name === 'mcp__references__read_reference' || name === 'mcp__references__search_reference') {
                emit('message:activity', { chatId: chat.id, messageId: assistantMessage.id, activity: `Reading ${detail}` })
                return
              }
              if (name !== 'WebSearch' && name !== 'WebFetch') return
              tools.push({ name, detail })
              const activity = name === 'WebSearch' ? `Searching the web: ${detail}` : `Reading ${detail}`
              emit('message:activity', { chatId: chat.id, messageId: assistantMessage.id, activity })
            },
            onArtifactWritten: (name) => written.push(artifacts.normalizeArtifactName(name))
          }
        )
        const finished = messages.finishMessage(db, assistantMessage.id, {
          content: result.text || streamed,
          status: 'complete',
          meta: { artifacts: written, costUsd: result.costUsd, model: chat.model, ...effortMeta(chat), ...(tools.length ? { tools } : {}) }
        })
        emit('message:activity', { chatId: chat.id, messageId: assistantMessage.id, activity: null })
        emit('message:updated', { message: finished })
        chats.touchChat(db, chat.id)
        search.indexMessages(chat.id, [userMessage.id, finished.id])
        void sync.publishComplete(chat.id, userMessage.id, finished).catch((err) => console.error('[sync] publish complete failed', err))

        if (isFirstExchange && chat.title === 'New chat') {
          const title = await generateTitle(provider, input.text || '(image)', finished.content).catch(() =>
            fallbackTitle(input.text || 'Image')
          )
          emit('chat:updated', { chat: chats.updateChat(db, chat.id, { title }) })
          // The title is denormalised into every indexed document of the chat.
          search.reindexChat(chat.id)
          sync.publishChat(chat.id)
        } else {
          emit('chat:updated', { chat: chats.getChat(db, chat.id)! })
        }
      } catch (err) {
        const cancelled = ac.signal.aborted
        const finished = messages.finishMessage(db, assistantMessage.id, {
          content: streamed,
          status: cancelled ? 'complete' : 'error',
          error: cancelled ? null : (err as Error).message,
          meta: { artifacts: written, model: chat.model, ...effortMeta(chat), ...(tools.length ? { tools } : {}) }
        })
        emit('message:activity', { chatId: chat.id, messageId: assistantMessage.id, activity: null })
        emit('message:updated', { message: finished })
        void sync.publishComplete(chat.id, userMessage.id, finished).catch(() => {})
      } finally {
        running.delete(chat.id)
        startNext(chat.id)
      }
    })()

    return { status: 'started', userMessage, assistantMessage }
  }

  /** Starts the next prompt queued behind a turn that just ended. */
  function startNext(chatId: string): void {
    const queue = queues.get(chatId)
    const next = queue?.shift()
    if (!queue || !next) return
    if (queue.length === 0) queues.delete(chatId)
    emitQueue(chatId)
    const chat = chats.getChat(db, chatId)
    if (!chat) return
    void startTurn(chat, { chatId, text: next.text, images: next.images }).catch((err) => {
      console.error('[chat] queued prompt failed to start', err)
    })
  }

  /**
   * Run the prompt behind a failed or interrupted reply again. The failed exchange stays in the
   * history — replies are append-only for anyone the chat is shared with — so this is exactly the
   * prompt being sent a second time, images included.
   */
  async function retry(messageId: string): Promise<SendResult> {
    const reply = messages.getMessage(db, messageId)
    if (!reply || reply.role !== 'assistant') throw new Error('Message not found')
    if (reply.meta.remote) throw new Error('That reply is running on another machine')
    const history = messages.listMessages(db, reply.chatId)
    const prompt = history.slice(0, history.findIndex((m) => m.id === reply.id)).findLast((m) => m.role === 'user')
    if (!prompt) throw new Error('Nothing to retry: the prompt is gone')
    if (reply.meta.retriedAt) throw new Error('That prompt has already been sent again')
    const result = await send({
      chatId: reply.chatId,
      text: prompt.content,
      images: prompt.meta.images ? loadImages(reply.chatId, prompt.meta.images) : undefined
    })
    // Stamped whether the turn started or queued: either way the prompt is on its way, and the
    // failed reply should stop offering itself for retry.
    emit('message:updated', {
      message: messages.setMessageMeta(db, reply.id, { ...reply.meta, retriedAt: new Date().toISOString() })
    })
    return result
  }

  const handlers: Handlers = {
    app: {
      info: () => ({ dataDir: dataRoot(), version: app.getVersion() }),
      claudeCli: () => {
        cli.reset()
        return cli.info(settings.get().assistant.claudePath)
      },
      backendModels: () => probeBackendModels(settings.get().assistant.backend)
    },
    settings: {
      get: () => settings.get(),
      update: async (patch) => {
        const next = settings.update(patch)
        void search.apply()
        sync.apply()
        return next
      }
    },
    sync: {
      status: () => sync.getStatus(),
      directory: () => sync.directory(),
      access: (chatId) => sync.access(chatId),
      forgetServer: () => sync.forgetServer()
    },
    auth: {
      signIn: () => sync.signIn(),
      cancelSignIn: () => sync.cancelSignIn(),
      signOut: () => sync.signOut()
    },
    admin: {
      users: () => sync.api().adminUsers(),
      updateUser: (id, patch) => sync.api().adminUpdateUser(id, patch),
      createInvite: (email) => sync.api().adminCreateInvite(email),
      groups: () => sync.api().adminGroups(),
      createGroup: (name) => sync.api().adminCreateGroup(name),
      deleteGroup: (id) => sync.api().adminDeleteGroup(id),
      groupMembers: (id) => sync.api().groupMembers(id),
      addGroupMember: (groupId, userId) => sync.api().adminAddGroupMember(groupId, userId),
      removeGroupMember: (groupId, userId) => sync.api().adminRemoveGroupMember(groupId, userId)
    },
    search: {
      status: () => search.getStatus(),
      download: () => search.download(),
      reindex: () => search.reindexAll(),
      query: (input) => search.search(input)
    },
    topics: {
      list: () => topics.listTopics(db),
      create: (input) => topics.createTopic(db, input),
      update: (id, input) => {
        const t = topics.updateTopic(db, id, input)
        search.reindexTopic(id)
        return t
      },
      remove: (id) => {
        const affected = chats.listChats(db).filter((c) => c.topicId === id)
        topics.removeTopic(db, id)
        for (const c of affected) search.reindexChat(c.id)
      }
    },
    chats: {
      list: () => chats.listChats(db),
      get: (id) => chats.getChat(db, id),
      create: (input) => chats.createChat(db, input),
      update: (id, input) => {
        const c = chats.updateChat(db, id, input)
        if (input.tags || input.topicId !== undefined || input.title) {
          search.reindexChat(id)
          sync.publishChat(id)
        }
        return c
      },
      share: (chatId, grants) => sync.share(chatId, grants),
      grant: (chatId, grant) => sync.grant(chatId, grant),
      revoke: (chatId, principal) => sync.revoke(chatId, principal),
      unshare: (chatId) => sync.unshare(chatId),
      remove: (id) => {
        queues.delete(id)
        running.get(id)?.ac.abort()
        chats.removeChat(db, id)
        search.removeChat(id)
      },
      messages: (chatId) => messages.listMessages(db, chatId),
      send,
      retry,
      queue: (chatId) => (queues.get(chatId) ?? []).map((q) => ({ id: q.id, chatId, text: q.text, images: q.images?.length ?? 0 })),
      dequeue: (chatId, id) => {
        const queue = queues.get(chatId)
        if (!queue) return
        const rest = queue.filter((q) => q.id !== id)
        if (rest.length === queue.length) return
        if (rest.length === 0) queues.delete(chatId)
        else queues.set(chatId, rest)
        emitQueue(chatId)
      },
      cancel: (chatId) => {
        // Stop means stop: whatever was queued behind this reply is dropped, before the abort
        // lands and startNext could pick it up.
        clearQueue(chatId)
        running.get(chatId)?.ac.abort()
      },
      summarize: async (chatId) => {
        const chat = chats.getChat(db, chatId)
        if (!chat) throw new Error('Chat not found')
        const content = await summarizeChat(provider, chat.model, chat.title, messages.listMessages(db, chatId))
        const artifact = artifacts.writeArtifact(db, chatId, SUMMARY_ARTIFACT_NAME, content)
        search.indexArtifact(chatId, artifact.id)
        sync.publishArtifact(chatId, SUMMARY_ARTIFACT_NAME, content)
        emit('artifacts:changed', { chatId })
        return artifact
      }
    },
    claudeSessions: {
      list: (input) => listClaudeSessions(input),
      import: async (input) => {
        const chat = await importClaudeSession(db, input)
        search.reindexChat(chat.id)
        return chat
      }
    },
    bookmarks: {
      list: (chatId) => bookmarks.listBookmarks(db, chatId),
      toggle: (chatId, target, line) => bookmarks.toggleBookmark(db, chatId, target, line),
      clear: (chatId) => bookmarks.clearBookmarks(db, chatId)
    },
    references: {
      list: (chatId) => references.listReferences(db, chatId),
      addFiles: async (chatId) => {
        if (!chats.getChat(db, chatId)) throw new Error('Chat not found')
        const win = getWindow()
        // The picker runs in main: the renderer never learns a path it did not already have.
        const result = await (win
          ? dialog.showOpenDialog(win, PICK_REFERENCE)
          : dialog.showOpenDialog(PICK_REFERENCE))
        if (result.canceled || result.filePaths.length === 0) return []
        const added: Reference[] = []
        const failed: string[] = []
        for (const path of result.filePaths) {
          try {
            added.push(references.addFileReference(db, chatId, path))
          } catch (err) {
            failed.push((err as Error).message)
          }
        }
        if (added.length) emit('references:changed', { chatId })
        // One unreadable file should not cost the user the ones that did work.
        if (failed.length && !added.length) throw new Error(failed.join('; '))
        if (failed.length) console.warn('[references] skipped:', failed.join('; '))
        return added
      },
      addArtifact: (chatId, source) => {
        if (!chats.getChat(db, chatId)) throw new Error('Chat not found')
        const ref = references.addArtifactReference(db, chatId, source.chatId, source.name)
        emit('references:changed', { chatId })
        return ref
      },
      addChat: (chatId, sourceChatId) => {
        if (!chats.getChat(db, chatId)) throw new Error('Chat not found')
        const ref = references.addChatReference(db, chatId, sourceChatId)
        emit('references:changed', { chatId })
        return ref
      },
      remove: (chatId, id) => {
        references.removeReference(db, chatId, id)
        emit('references:changed', { chatId })
      }
    },
    approvals: {
      list: (chatId) => pendingApprovals(chatId),
      respond: (id, decision) => respondApproval(id, decision),
      grants: (chatId) => grants.listGrants(db, chatId),
      revoke: (chatId, grantId) => {
        grants.removeGrant(db, chatId, grantId)
        emit('grants:changed', { chatId })
      }
    },
    publish: {
      targets: async () => {
        const out: PublishTarget[] = []
        for (const p of publishers(() => settings.get().publish)) {
          if (p.configured()) out.push(...(await p.targets()))
        }
        return out
      },
      links: (chatId) => links.listLinks(db, chatId),
      push: async (chatId, name, target): Promise<ArtifactLink> => {
        const artifact = artifacts.readArtifact(db, chatId, name)
        if (!artifact) throw new Error('Artifact not found')
        const remote = await publisherFor(target.provider, () => settings.get().publish).create(splitTitle(artifact.name, artifact.content), target)
        const link = links.createLink(db, {
          chatId,
          artifactName: artifact.name,
          provider: target.provider,
          remoteId: remote.id,
          remoteUrl: remote.url,
          targetLabel: remote.targetLabel,
          remoteTitle: remote.title,
          content: artifact.content,
          remoteVersion: remote.version
        })
        emit('links:changed', { chatId })
        return link
      },
      link: async (chatId, name, provider, ref): Promise<ArtifactLink> => {
        const artifact = artifacts.readArtifact(db, chatId, name)
        if (!artifact) throw new Error('Artifact not found')
        const remote = await publisherFor(provider, () => settings.get().publish).resolve(ref)
        if (links.listLinks(db, chatId).some((l) => l.artifactName === artifact.name && l.provider === provider && l.remoteId === remote.id)) {
          throw new Error(`${artifact.name} is already linked to "${remote.title}"`)
        }
        const link = links.createLink(db, {
          chatId,
          artifactName: artifact.name,
          provider,
          remoteId: remote.id,
          remoteUrl: remote.url,
          targetLabel: remote.targetLabel,
          remoteTitle: remote.title,
          content: null,
          remoteVersion: remote.version
        })
        emit('links:changed', { chatId })
        return link
      },
      refresh: async (linkId): Promise<ArtifactLink> => {
        const link = links.getLink(db, linkId)
        if (!link) throw new Error('Link not found')
        const remote = await publisherFor(link.provider, () => settings.get().publish).resolve(link.remoteId)
        const refreshed = links.refreshRemote(db, linkId, remote)
        emit('links:changed', { chatId: link.chatId })
        return refreshed
      },
      update: async (linkId): Promise<ArtifactLink> => {
        const link = links.getLink(db, linkId)
        if (!link) throw new Error('Link not found')
        const artifact = artifacts.readArtifact(db, link.chatId, link.artifactName)
        if (!artifact) throw new Error('The artifact behind this link is gone')
        const remote = await publisherFor(link.provider, () => settings.get().publish).update(splitTitle(artifact.name, artifact.content), link.remoteId)
        const updated = links.markPushed(db, linkId, artifact.content, remote)
        emit('links:changed', { chatId: link.chatId })
        return updated
      },
      resolveTarget: async (provider, ref) => {
        const p = publisherFor(provider, () => settings.get().publish)
        if (!p.resolveTarget) throw new Error(`${provider} has no folders to link to`)
        return p.resolveTarget(ref)
      },
      unlink: (linkId) => {
        const link = links.getLink(db, linkId)
        if (!link) return
        links.removeLink(db, linkId)
        emit('links:changed', { chatId: link.chatId })
      },
      check: async (provider) => {
        try {
          const { account } = await publisherFor(provider, () => settings.get().publish).check()
          return { ok: true as const, account }
        } catch (err) {
          return { ok: false as const, error: (err as Error).message }
        }
      },
      signIn: async (provider) => {
        const p = publisherFor(provider, () => settings.get().publish)
        if (!p.signIn) throw new Error(`${provider} does not sign in; paste its token in Settings`)
        try {
          await p.signIn((code) => emit('publish:deviceCode', { provider, ...code }))
          const { account } = await p.check()
          return { ok: true as const, account }
        } catch (err) {
          return { ok: false as const, error: (err as Error).message }
        }
      },
      cancelSignIn: (provider) => {
        publisherFor(provider, () => settings.get().publish).cancelSignIn?.()
      },
      signOut: async (provider) => {
        await publisherFor(provider, () => settings.get().publish).signOut?.()
      }
    },
    artifacts: {
      list: (chatId) => artifacts.listArtifacts(db, chatId),
      read: (chatId, name) => artifacts.readArtifact(db, chatId, name),
      write: (chatId, name, content) => {
        const a = artifacts.writeArtifact(db, chatId, name, content)
        search.indexArtifact(chatId, a.id)
        sync.publishArtifact(chatId, a.name, content)
        emit('artifacts:changed', { chatId })
        return a
      },
      remove: (chatId, name) => {
        const existing = artifacts.readArtifact(db, chatId, name)
        artifacts.removeArtifact(db, chatId, name)
        links.removeLinksForArtifact(db, chatId, name)
        if (existing) {
          search.removeArtifact(existing.id)
          sync.publishArtifactDelete(chatId, existing.name)
        }
        emit('artifacts:changed', { chatId })
        emit('links:changed', { chatId })
      },
      revealInFinder: (chatId, name) => {
        shell.showItemInFolder(artifacts.artifactPath(chatId, name))
      }
    }
  }

  for (const [ns, methods] of Object.entries(handlers)) {
    for (const [name, fn] of Object.entries(methods as Record<string, (...a: unknown[]) => unknown>)) {
      ipcMain.handle(`${ns}:${name}`, (_e, ...args) => fn(...args))
    }
  }

  return {
    async shutdown() {
      queues.clear()
      const turns = [...running.entries()]
      for (const [, turn] of turns) turn.ac.abort()
      running.clear()
      // The abort handlers finish their messages asynchronously and the process may not live that
      // long, so write the interrupted state here instead.
      const stuck = messages.interruptStreaming(db)
      if (stuck.length) console.log(`[app] interrupted ${stuck.length} reply(s) still streaming at quit`)

      // Viewers of a shared chat would otherwise wait on a reply that is never coming. Quitting
      // must not hang on the network, so give the publishes a moment and move on.
      const byId = new Map(stuck.map((m) => [m.id, m]))
      const publishes = turns
        .map(([chatId, turn]) => {
          const reply = byId.get(turn.replyId)
          return reply ? sync.publishComplete(chatId, turn.turnId, reply).catch(() => {}) : null
        })
        .filter((p): p is Promise<void> => p !== null)
      if (publishes.length === 0) return
      await Promise.race([Promise.all(publishes), new Promise((r) => setTimeout(r, 2000))])
    }
  }
}
