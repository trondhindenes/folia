// Pushing a markdown artifact to somewhere outside the app: an Outline page, a OneDrive file.
// Each destination implements Publisher; the IPC layer picks one by provider and records the
// result as an artifact link. Nothing here touches the database.
import type { PublishProvider, PublishTarget } from '@ai-chat-tool/protocol'

/**
 * What a destination receives. Page-shaped providers (Outline) take the title and the body
 * with the title lifted out; file-shaped ones (OneDrive) write `raw` under `name` unchanged.
 */
export interface PublishDoc {
  /** The artifact's file name, e.g. notes.md. */
  name: string
  title: string
  text: string
  raw: string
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
  /** Find a folder from a pasted link, for places `targets()` does not list. */
  resolveTarget?(ref: string): Promise<PublishTarget>
  /** Interactive sign-in, for providers whose credential is not a pasted token. */
  signIn?(onCode: (code: { userCode: string; verificationUri: string }) => void): Promise<void>
  cancelSignIn?(): void
  signOut?(): Promise<void>
}

/**
 * Providers keep the title apart from the body, so a leading H1 becomes the title rather than
 * being repeated as the first line of the page. Without one the file name serves.
 */
export function splitTitle(name: string, content: string): PublishDoc {
  const m = /^\s*#\s+(.+?)\s*\r?\n/.exec(content)
  if (m) return { name, title: m[1], text: content.slice(m[0].length).replace(/^\s*\n/, ''), raw: content }
  return { name, title: name.replace(/\.(md|markdown)$/i, ''), text: content, raw: content }
}
