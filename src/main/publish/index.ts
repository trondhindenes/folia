import type { PublishProvider, PublishSettings } from '@ai-chat-tool/protocol'
import { OutlinePublisher } from './outline'
import { OneDrivePublisher } from './onedrive'
import type { Publisher } from './publisher'

let registry: Publisher[] | null = null

/**
 * The destinations the app knows how to push to, each reading its settings live. Built once:
 * OneDrive keeps a sign-in in progress and a token cache, which must outlive a single call.
 */
export function publishers(settings: () => PublishSettings): Publisher[] {
  registry ??= [new OutlinePublisher(() => settings().outline), new OneDrivePublisher(() => settings().onedrive)]
  return registry
}

export function publisherFor(provider: PublishProvider, settings: () => PublishSettings): Publisher {
  const p = publishers(settings).find((x) => x.provider === provider)
  if (!p) throw new Error(`Publishing to ${provider} is not supported yet`)
  return p
}

export { splitTitle } from './publisher'
export type { Publisher, PublishDoc, RemoteDoc } from './publisher'
