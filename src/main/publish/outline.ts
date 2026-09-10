// Outline (getoutline.com, or self-hosted). Its API is plain JSON-over-POST with a bearer token,
// and it stores documents as markdown, so a page is the artifact with the title lifted out.
import type { OutlineSettings, PublishTarget } from '@ai-chat-tool/protocol'
import type { PublishDoc, Publisher, RemoteDoc } from './publisher'

interface OutlineDocument {
  id: string
  /** Path relative to the instance, e.g. /doc/notes-AbC123. */
  url: string
  title: string
  collectionId: string
  updatedAt: string
  deletedAt?: string | null
  archivedAt?: string | null
}

interface OutlineCollection {
  id: string
  name: string
}

export class OutlinePublisher implements Publisher {
  readonly provider = 'outline' as const

  constructor(private readonly settings: () => OutlineSettings) {}

  private get base(): string {
    return this.settings().url.trim().replace(/\/+$/, '')
  }

  configured(): boolean {
    const s = this.settings()
    return !!s.url.trim() && !!s.token.trim()
  }

  /** Every Outline endpoint is a POST under /api; errors come back as JSON with a message. */
  private async post<T>(method: string, body: Record<string, unknown> = {}): Promise<T> {
    if (!this.configured()) throw new Error('Outline is not configured: set its URL and API token in Settings')
    let res: Response
    try {
      res = await fetch(`${this.base}/api/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${this.settings().token.trim()}` },
        body: JSON.stringify(body)
      })
    } catch (err) {
      throw new Error(`Could not reach ${this.base}: ${(err as Error).message}`)
    }
    const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; data?: T; message?: string; error?: string }
    if (!res.ok || payload.ok === false) {
      throw new Error(`Outline ${method}: ${payload.message ?? payload.error ?? `HTTP ${res.status}`}`)
    }
    return payload.data as T
  }

  async check(): Promise<{ account: string }> {
    const info = await this.post<{ user: { name: string; email?: string }; team: { name: string } }>('auth.info')
    return { account: `${info.user.name} at ${info.team.name}` }
  }

  async targets(): Promise<PublishTarget[]> {
    const out: PublishTarget[] = []
    const limit = 100
    for (let offset = 0; ; offset += limit) {
      const page = await this.post<OutlineCollection[]>('collections.list', { limit, offset })
      out.push(...page.map((c) => ({ provider: this.provider, id: c.id, label: c.name })))
      if (page.length < limit) break
    }
    return out.sort((a, b) => a.label.localeCompare(b.label))
  }

  /** The document plus the name of the collection it is in, which every response only gives by id. */
  private async remote(doc: OutlineDocument): Promise<RemoteDoc> {
    const collection = await this.post<OutlineCollection>('collections.info', { id: doc.collectionId }).catch(() => null)
    return {
      id: doc.id,
      url: new URL(doc.url, this.base + '/').toString(),
      version: doc.updatedAt,
      title: doc.title,
      targetLabel: collection?.name ?? 'Unknown collection'
    }
  }

  /**
   * Outline's documents.info takes a UUID, a urlId, or the whole "title-urlId" slug, so a pasted
   * link only needs its last path segment lifted out.
   */
  async resolve(ref: string): Promise<RemoteDoc> {
    let id = ref.trim()
    if (/^https?:\/\//i.test(id)) {
      const path = new URL(id).pathname.replace(/\/+$/, '')
      id = path.slice(path.lastIndexOf('/') + 1)
    }
    if (!id) throw new Error('Paste the page URL or its id')
    const doc = await this.post<OutlineDocument>('documents.info', { id })
    if (doc.deletedAt) throw new Error(`"${doc.title}" is in Outline's trash`)
    return this.remote(doc)
  }

  async create(doc: PublishDoc, target: PublishTarget): Promise<RemoteDoc> {
    const created = await this.post<OutlineDocument>('documents.create', {
      title: doc.title,
      text: doc.text,
      collectionId: target.id,
      publish: true
    })
    return this.remote(created)
  }

  async update(doc: PublishDoc, remoteId: string): Promise<RemoteDoc> {
    const updated = await this.post<OutlineDocument>('documents.update', {
      id: remoteId,
      title: doc.title,
      text: doc.text,
      publish: true
    })
    return this.remote(updated)
  }
}
