// Where artifacts have been pushed. Local only, like bookmarks and references: a link names a
// document in someone's Outline or OneDrive, which means nothing on another machine.
import { createHash, randomUUID } from 'node:crypto'
import type { ArtifactLink, PublishProvider } from '@ai-chat-tool/protocol'
import { now, type Db } from '../db'
import { normalizeArtifactName, readArtifact } from './artifacts'

interface Row {
  id: string
  chat_id: string
  artifact_name: string
  provider: PublishProvider
  remote_id: string
  remote_url: string
  target_label: string
  pushed_hash: string
  pushed_at: string
  remote_version: string
  remote_title: string
}

export function contentHash(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function toLink(db: Db, r: Row): ArtifactLink {
  const current = readArtifact(db, r.chat_id, r.artifact_name)
  return {
    id: r.id,
    chatId: r.chat_id,
    artifactName: r.artifact_name,
    provider: r.provider,
    remoteId: r.remote_id,
    remoteUrl: r.remote_url,
    targetLabel: r.target_label,
    remoteTitle: r.remote_title,
    pushedAt: r.pushed_at || null,
    dirty: !current || contentHash(current.content) !== r.pushed_hash
  }
}

export function listLinks(db: Db, chatId: string): ArtifactLink[] {
  const rows = db.prepare('SELECT * FROM artifact_links WHERE chat_id = ? ORDER BY pushed_at').all(chatId) as Row[]
  return rows.map((r) => toLink(db, r))
}

export function getLink(db: Db, id: string): ArtifactLink | null {
  const row = db.prepare('SELECT * FROM artifact_links WHERE id = ?').get(id) as Row | undefined
  return row ? toLink(db, row) : null
}

export interface LinkInput {
  chatId: string
  artifactName: string
  provider: PublishProvider
  remoteId: string
  remoteUrl: string
  targetLabel: string
  remoteTitle: string
  /** The content that was pushed; null when attaching to an existing page without pushing. */
  content: string | null
  remoteVersion: string
}

export function createLink(db: Db, input: LinkInput): ArtifactLink {
  const id = randomUUID()
  db.prepare(
    `INSERT INTO artifact_links (id, chat_id, artifact_name, provider, remote_id, remote_url, target_label, remote_title, pushed_hash, pushed_at, remote_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.chatId,
    normalizeArtifactName(input.artifactName),
    input.provider,
    input.remoteId,
    input.remoteUrl,
    input.targetLabel,
    input.remoteTitle,
    input.content === null ? '' : contentHash(input.content),
    input.content === null ? '' : now(),
    input.remoteVersion
  )
  return getLink(db, id)!
}

interface RemoteState {
  url: string
  version: string
  title: string
  targetLabel: string
}

/** Record that the current content reached the remote, and how the remote looks now. */
export function markPushed(db: Db, id: string, content: string, remote: RemoteState): ArtifactLink {
  db.prepare(
    'UPDATE artifact_links SET pushed_hash = ?, pushed_at = ?, remote_url = ?, remote_version = ?, remote_title = ?, target_label = ? WHERE id = ?'
  ).run(contentHash(content), now(), remote.url, remote.version, remote.title, remote.targetLabel, id)
  return getLink(db, id)!
}

/** Take on the remote's current title, location and URL without touching what was pushed. */
export function refreshRemote(db: Db, id: string, remote: RemoteState): ArtifactLink {
  db.prepare('UPDATE artifact_links SET remote_url = ?, remote_version = ?, remote_title = ?, target_label = ? WHERE id = ?').run(
    remote.url,
    remote.version,
    remote.title,
    remote.targetLabel,
    id
  )
  return getLink(db, id)!
}

export function removeLink(db: Db, id: string): void {
  db.prepare('DELETE FROM artifact_links WHERE id = ?').run(id)
}

/** An artifact that is gone takes its links with it; the remote documents stay. */
export function removeLinksForArtifact(db: Db, chatId: string, name: string): void {
  db.prepare('DELETE FROM artifact_links WHERE chat_id = ? AND artifact_name = ?').run(chatId, normalizeArtifactName(name))
}
