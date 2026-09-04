import type { SearchQuery, SearchResult, SearchStatus } from '@ai-chat-tool/protocol'
import type { Db } from '../db'
import type { SettingsStore } from '../settings'
import * as chats from '../repos/chats'
import { artifactDocId, buildChatDocs, messageDocId } from './documents'
import { BinaryRuntime } from './typesense-process'
import { TypesenseIndexer } from './typesense-indexer'
import { downloadBinary, isBinaryInstalled, TYPESENSE_VERSION, typesenseBinaryPath } from './typesense-binary'

type Job = () => Promise<void>

/**
 * Owns the Typesense lifecycle and all indexing. Every method is safe to call
 * when search is disabled: it becomes a no-op. Index operations are queued
 * while the server is starting and run in order once it is healthy.
 */
export class SearchService {
  private runtime: BinaryRuntime | null = null
  private indexer: TypesenseIndexer | null = null
  private status: SearchStatus
  private queue: Job[] = []
  private draining = false
  private starting: Promise<void> | null = null

  constructor(
    private readonly db: Db,
    private readonly settings: SettingsStore,
    private readonly onStatus: (status: SearchStatus) => void
  ) {
    const s = settings.get().search
    this.status = {
      enabled: s.enabled,
      runtime: s.runtime,
      port: s.port,
      binary: { installed: isBinaryInstalled(), version: TYPESENSE_VERSION, path: null },
      download: { active: false, progress: 0, error: null },
      server: s.enabled ? 'stopped' : 'disabled',
      error: null,
      documents: 0,
      indexing: false
    }
    this.refreshBinaryStatus()
  }

  getStatus(): SearchStatus {
    return structuredClone(this.status)
  }

  private patch(p: Partial<SearchStatus>): void {
    this.status = { ...this.status, ...p }
    this.onStatus(this.getStatus())
  }

  private refreshBinaryStatus(): void {
    const installed = isBinaryInstalled()
    this.status.binary = { installed, version: TYPESENSE_VERSION, path: installed ? typesenseBinaryPath() : null }
  }

  /** Called at app start and whenever settings change. Never throws. */
  async apply(): Promise<void> {
    const s = this.settings.get().search
    const portChanged = s.port !== this.status.port
    this.patch({ enabled: s.enabled, runtime: s.runtime, port: s.port })
    if (!s.enabled) {
      await this.stop()
      this.patch({ server: 'disabled', error: null })
      return
    }
    if (this.status.server === 'running' && !portChanged) return
    if (this.status.server === 'starting' && this.starting) return this.starting
    if (portChanged) await this.stop()
    this.starting = this.start().finally(() => (this.starting = null))
    return this.starting
  }

  private async start(): Promise<void> {
    const s = this.settings.get().search
    this.refreshBinaryStatus()
    if (s.runtime !== 'binary') {
      this.patch({ server: 'error', error: `Runtime "${s.runtime}" is not supported yet` })
      return
    }
    if (!this.status.binary.installed) {
      this.patch({ server: 'not-installed', error: null })
      return
    }
    this.patch({ server: 'starting', error: null })
    try {
      this.runtime = new BinaryRuntime({ binaryPath: typesenseBinaryPath(), port: s.port, apiKey: s.apiKey })
      await this.runtime.start()
      this.indexer = new TypesenseIndexer(s.port, s.apiKey)
      const created = await this.indexer.ensureCollection()
      this.patch({ server: 'running', documents: await this.indexer.count() })
      if (created) await this.reindexAll()
      void this.drain()
    } catch (err) {
      this.indexer = null
      this.patch({ server: 'error', error: (err as Error).message })
    }
  }

  async stop(): Promise<void> {
    const rt = this.runtime
    this.runtime = null
    this.indexer = null
    if (rt) {
      try {
        await rt.stop()
      } catch (err) {
        console.error('[search] stop failed', err)
      }
    }
    if (this.status.server !== 'disabled') this.patch({ server: 'stopped' })
  }

  async download(): Promise<void> {
    if (this.status.download.active) return
    this.patch({ download: { active: true, progress: 0, error: null } })
    try {
      await downloadBinary((f) => this.patch({ download: { active: true, progress: f, error: null } }))
      this.refreshBinaryStatus()
      this.patch({ download: { active: false, progress: 1, error: null } })
      await this.apply()
    } catch (err) {
      this.refreshBinaryStatus()
      this.patch({ download: { active: false, progress: 0, error: (err as Error).message } })
      throw err
    }
  }

  async search(input: SearchQuery): Promise<SearchResult> {
    if (!this.indexer) throw new Error(this.status.enabled ? 'Search server is not running' : 'Search is disabled')
    return this.indexer.search(input)
  }

  // ---- indexing hooks --------------------------------------------------

  /** Index one chat's messages and artifacts (upsert). Used after turns and metadata changes. */
  reindexChat(chatId: string): void {
    this.enqueue(async (ix) => {
      const docs = buildChatDocs(this.db, chatId)
      await ix.deleteByChat(chatId)
      await ix.upsertMany(docs)
    })
  }

  indexMessages(chatId: string, messageIds: string[]): void {
    this.enqueue(async (ix) => {
      const ids = new Set(messageIds.map(messageDocId))
      const docs = buildChatDocs(this.db, chatId).filter((d) => ids.has(d.id))
      await ix.upsertMany(docs)
    })
  }

  indexArtifact(chatId: string, artifactId: string): void {
    this.enqueue(async (ix) => {
      const id = artifactDocId(artifactId)
      const doc = buildChatDocs(this.db, chatId).find((d) => d.id === id)
      if (doc) await ix.upsertMany([doc])
    })
  }

  removeArtifact(artifactId: string): void {
    this.enqueue((ix) => ix.deleteDoc(artifactDocId(artifactId)))
  }

  removeChat(chatId: string): void {
    this.enqueue((ix) => ix.deleteByChat(chatId))
  }

  reindexTopic(topicId: string): void {
    for (const c of chats.listChats(this.db)) if (c.topicId === topicId) this.reindexChat(c.id)
  }

  async reindexAll(): Promise<void> {
    if (!this.indexer) throw new Error('Search server is not running')
    this.patch({ indexing: true })
    try {
      const ix = this.indexer
      await ix.truncate()
      for (const c of chats.listChats(this.db)) {
        await ix.upsertMany(buildChatDocs(this.db, c.id))
      }
      this.patch({ documents: await ix.count() })
    } finally {
      this.patch({ indexing: false })
    }
  }

  private enqueue(job: (ix: TypesenseIndexer) => Promise<void>): void {
    if (!this.status.enabled) return
    this.queue.push(async () => {
      if (this.indexer) await job(this.indexer)
    })
    if (this.queue.length > 500) this.queue.shift()
    void this.drain()
  }

  private async drain(): Promise<void> {
    if (this.draining || !this.indexer) return
    this.draining = true
    try {
      while (this.queue.length && this.indexer) {
        const job = this.queue.shift()!
        try {
          await job()
        } catch (err) {
          console.error('[search] index job failed', err)
          this.patch({ error: `Indexing error: ${(err as Error).message}` })
        }
      }
      if (this.indexer) this.patch({ documents: await this.indexer.count().catch(() => this.status.documents) })
    } finally {
      this.draining = false
    }
  }
}
