import { app, ipcMain, shell, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Api, Events, ImageAttachment, Message, SendMessageInput, StoredImage } from '@ai-chat-tool/protocol'
import { SUMMARY_ARTIFACT_NAME } from '@ai-chat-tool/protocol'
import { openDb } from './db'
import * as topics from './repos/topics'
import * as chats from './repos/chats'
import * as messages from './repos/messages'
import * as artifacts from './repos/artifacts'
import * as bookmarks from './repos/bookmarks'
import { ClaudeAgentProvider } from './ai/claude-agent'
import { ClaudeCli } from './ai/claude-cli'
import type { ChatProvider } from './ai/provider'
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

export function registerIpc({ getWindow, settings, search, sync }: IpcDeps): void {
  const db = openDb()
  const cli = new ClaudeCli()
  const provider: ChatProvider = new ClaudeAgentProvider(() => cli.path(settings.get().assistant.claudePath))
  const running = new Map<string, AbortController>()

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

  async function send(input: SendMessageInput): Promise<{ userMessage: Message; assistantMessage: Message }> {
    const chat = chats.getChat(db, input.chatId)
    if (!chat) throw new Error('Chat not found')
    if (running.has(chat.id)) throw new Error('A reply is already in progress for this chat')

    const history = messages.listMessages(db, chat.id)
    const topic = chat.topicId ? topics.getTopic(db, chat.topicId) : null
    const images = input.images?.length ? storeImages(chat.id, input.images) : undefined
    const userMessage = messages.createMessage(db, chat.id, 'user', input.text, 'complete', images ? { images } : {})
    const assistantMessage = messages.createMessage(db, chat.id, 'assistant', '', 'streaming')
    chats.touchChat(db, chat.id)
    emit('message:updated', { message: userMessage })
    emit('message:updated', { message: assistantMessage })
    if (chat.sharedAt) {
      void sync.publishPrompt(chat, userMessage, assistantMessage.id, input.images ?? []).catch((err) => console.error('[sync] publish prompt failed', err))
    }

    const ac = new AbortController()
    running.set(chat.id, ac)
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
            sessionId: chat.providerSessionId,
            history,
            userText: input.text,
            images: input.images,
            instructions: topic?.systemPrompt,
            author: chat.sharedAt ? sync.myName : undefined,
            webAccess: settings.get().assistant.webAccess,
            artifacts: artifactBridge(chat.id),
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
          meta: { artifacts: written, costUsd: result.costUsd, model: chat.model, ...(tools.length ? { tools } : {}) }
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
          meta: { artifacts: written, model: chat.model, ...(tools.length ? { tools } : {}) }
        })
        emit('message:activity', { chatId: chat.id, messageId: assistantMessage.id, activity: null })
        emit('message:updated', { message: finished })
        void sync.publishComplete(chat.id, userMessage.id, finished).catch(() => {})
      } finally {
        running.delete(chat.id)
      }
    })()

    return { userMessage, assistantMessage }
  }

  const handlers: Handlers = {
    app: {
      info: () => ({ dataDir: dataRoot(), version: app.getVersion() }),
      claudeCli: () => {
        cli.reset()
        return cli.info(settings.get().assistant.claudePath)
      }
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
        running.get(id)?.abort()
        chats.removeChat(db, id)
        search.removeChat(id)
      },
      messages: (chatId) => messages.listMessages(db, chatId),
      send,
      cancel: (chatId) => {
        running.get(chatId)?.abort()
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
        if (existing) {
          search.removeArtifact(existing.id)
          sync.publishArtifactDelete(chatId, existing.name)
        }
        emit('artifacts:changed', { chatId })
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
}
