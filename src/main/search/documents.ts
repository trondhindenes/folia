import { tagLabel, type MessageRole, type SearchKind } from '@ai-chat-tool/protocol'
import type { Db } from '../db'
import * as chats from '../repos/chats'
import * as topics from '../repos/topics'
import * as messages from '../repos/messages'
import * as artifacts from '../repos/artifacts'

/** Shape of a document in the Typesense collection. */
export interface SearchDoc {
  id: string
  kind: SearchKind
  chat_id: string
  chat_title: string
  topic_id: string | null
  topic_name: string | null
  tags: string[]
  source: string
  /** Chat metadata flattened to "key: value" lines so paths and ids are searchable. */
  meta: string
  role: MessageRole | null
  artifact_name: string | null
  content: string
  created_at: number
}

export function messageDocId(messageId: string): string {
  return `m_${messageId}`
}

export function artifactDocId(artifactId: string): string {
  return `a_${artifactId}`
}

function unix(iso: string): number {
  return Math.floor(new Date(iso).getTime() / 1000)
}

/** Build every document for a chat: one per completed message plus one per artifact. */
export function buildChatDocs(db: Db, chatId: string): SearchDoc[] {
  const chat = chats.getChat(db, chatId)
  if (!chat) return []
  const topic = chat.topicId ? topics.getTopic(db, chat.topicId) : null
  const tags = [...new Set([...chat.inheritedTags, ...chat.tags].map(tagLabel))]
  const base = {
    chat_id: chat.id,
    chat_title: chat.title,
    topic_id: topic?.id ?? null,
    topic_name: topic?.name ?? null,
    tags,
    source: chat.metadata.source ?? 'chat',
    meta: Object.entries(chat.metadata)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n')
  }
  const docs: SearchDoc[] = []
  for (const m of messages.listMessages(db, chatId)) {
    if (m.status !== 'complete' || !m.content.trim()) continue
    docs.push({
      id: messageDocId(m.id),
      kind: 'message',
      ...base,
      role: m.role,
      artifact_name: null,
      content: m.content,
      created_at: unix(m.createdAt)
    })
  }
  for (const a of artifacts.listArtifacts(db, chatId)) {
    const full = artifacts.readArtifact(db, chatId, a.name)
    if (!full) continue
    docs.push({
      id: artifactDocId(a.id),
      kind: 'artifact',
      ...base,
      role: null,
      artifact_name: a.name,
      content: full.content,
      created_at: unix(a.updatedAt)
    })
  }
  return docs
}
