// Pushing a markdown artifact to somewhere outside the app: an Outline page, a OneDrive file.
// Each destination implements Publisher; the IPC layer picks one by provider and records the
// result as an artifact link. Nothing here touches the database.
import type { PublishProvider, PublishTarget } from '@ai-chat-tool/protocol'

/** What a destination receives: a title and the markdown body, already split. */
export interface PublishDoc {
  title: string
  text: string
}

/** What a destination hands back: enough to find the document again and to detect upstream edits. */
export interface RemoteDoc {
  id: string
  /** Absolute URL a person can open. */
  url: string
  /** The provider's change marker: Outline's updatedAt, OneDrive's eTag. */
  version: string
  title: string
  /** The collection or folder the document sits in now. */
  targetLabel: string
}

export interface Publisher {
  readonly provider: PublishProvider
  /** True when the settings hold enough to try. */
  configured(): boolean
  /** Prove the credentials work and say who they belong to. */
  check(): Promise<{ account: string }>
  /** Places a document can go: collections, folders. */
  targets(): Promise<PublishTarget[]>
  create(doc: PublishDoc, target: PublishTarget): Promise<RemoteDoc>
  update(doc: PublishDoc, remoteId: string): Promise<RemoteDoc>
  /** Find an existing document from whatever a person pastes: a URL, or the provider's id. */
  resolve(ref: string): Promise<RemoteDoc>
}

/**
 * Providers keep the title apart from the body, so a leading H1 becomes the title rather than
 * being repeated as the first line of the page. Without one the file name serves.
 */
export function splitTitle(name: string, content: string): PublishDoc {
  const m = /^\s*#\s+(.+?)\s*\r?\n/.exec(content)
  if (m) return { title: m[1], text: content.slice(m[0].length).replace(/^\s*\n/, '') }
  return { title: name.replace(/\.(md|markdown)$/i, ''), text: content }
}
