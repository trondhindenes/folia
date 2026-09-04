import { Client, Errors } from 'typesense'
import type { SearchHit, SearchQuery, SearchResult } from '@ai-chat-tool/protocol'
import type { SearchDoc } from './documents'

export const COLLECTION = 'documents_v2'

export class TypesenseIndexer {
  private readonly client: Client

  constructor(port: number, apiKey: string) {
    this.client = new Client({
      nodes: [{ host: '127.0.0.1', port, protocol: 'http' }],
      apiKey,
      connectionTimeoutSeconds: 10,
      numRetries: 2,
      retryIntervalSeconds: 0.3
    })
  }

  private get docs() {
    return this.client.collections<SearchDoc>(COLLECTION).documents()
  }

  /** Create the collection if missing. Returns true when it was just created (index is empty). */
  async ensureCollection(): Promise<boolean> {
    try {
      await this.client.collections(COLLECTION).retrieve()
      return false
    } catch (err) {
      if (!(err instanceof Errors.ObjectNotFound)) throw err
      // Drop collections from older schema versions.
      for (const c of await this.client.collections().retrieve()) {
        if (/^documents_v\d+$/.test(c.name) && c.name !== COLLECTION) await this.client.collections(c.name).delete()
      }
      await this.client.collections().create({
        name: COLLECTION,
        default_sorting_field: 'created_at',
        fields: [
          { name: 'kind', type: 'string', facet: true },
          { name: 'chat_id', type: 'string', facet: true },
          { name: 'chat_title', type: 'string' },
          { name: 'topic_id', type: 'string', facet: true, optional: true },
          { name: 'topic_name', type: 'string', facet: true, optional: true },
          { name: 'tags', type: 'string[]', facet: true, optional: true },
          { name: 'source', type: 'string', facet: true },
          { name: 'meta', type: 'string', optional: true },
          { name: 'role', type: 'string', facet: true, optional: true },
          { name: 'artifact_name', type: 'string', optional: true },
          { name: 'content', type: 'string' },
          { name: 'created_at', type: 'int64' }
        ]
      })
      return true
    }
  }

  async upsertMany(docs: SearchDoc[]): Promise<void> {
    if (docs.length === 0) return
    const results = await this.docs.import(docs, { action: 'upsert' })
    const failed = results.filter((r) => !r.success)
    if (failed.length) throw new Error(`Indexing failed for ${failed.length} documents: ${JSON.stringify(failed[0])}`)
  }

  async deleteByChat(chatId: string): Promise<void> {
    await this.docs.delete({ filter_by: `chat_id:=${quote(chatId)}`, ignore_not_found: true })
  }

  async deleteDoc(id: string): Promise<void> {
    try {
      await this.docs.delete({ filter_by: `id:=${quote(id)}`, ignore_not_found: true })
    } catch (err) {
      if (!(err instanceof Errors.ObjectNotFound)) throw err
    }
  }

  async truncate(): Promise<void> {
    await this.docs.delete({ truncate: true })
  }

  async count(): Promise<number> {
    const schema = await this.client.collections(COLLECTION).retrieve()
    return schema.num_documents ?? 0
  }

  async search(input: SearchQuery): Promise<SearchResult> {
    const filters: string[] = []
    if (input.kind) filters.push(`kind:=${input.kind}`)
    for (const t of input.tags ?? []) filters.push(`tags:=${quote(t)}`)
    const res = await this.docs.search({
      q: input.q.trim() || '*',
      query_by: 'content,chat_title,artifact_name,meta',
      query_by_weights: '3,2,2,1',
      filter_by: filters.join(' && ') || undefined,
      facet_by: 'tags',
      max_facet_values: 40,
      per_page: input.limit ?? 20,
      highlight_fields: 'content',
      highlight_start_tag: '<mark>',
      highlight_end_tag: '</mark>',
      snippet_threshold: 40,
      num_typos: 1,
      sort_by: '_text_match:desc,created_at:desc'
    })
    const hits: SearchHit[] = (res.hits ?? []).map((h) => {
      const d = h.document
      const snippet = h.highlight?.content?.snippet ?? h.highlights?.find((x) => x.field === 'content')?.snippet
      return {
        id: d.id,
        kind: d.kind,
        chatId: d.chat_id,
        chatTitle: d.chat_title,
        topicName: d.topic_name,
        artifactName: d.artifact_name,
        role: d.role,
        snippet: snippet ?? trim(d.content),
        tags: d.tags ?? [],
        createdAt: new Date(d.created_at * 1000).toISOString()
      }
    })
    const tagFacet = res.facet_counts?.find((f) => f.field_name === 'tags')
    return {
      hits,
      found: res.found,
      tagFacets: (tagFacet?.counts ?? []).map((c) => ({ value: c.value, count: c.count }))
    }
  }
}

function quote(v: string): string {
  return '`' + v.replace(/`/g, '') + '`'
}

function trim(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 220 ? t.slice(0, 217) + '...' : t
}
