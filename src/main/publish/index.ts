import type { PublishProvider, PublishSettings } from '@ai-chat-tool/protocol'
import { OutlinePublisher } from './outline'
import type { Publisher } from './publisher'

/** The destinations the app knows how to push to, each reading its settings live. */
export function publishers(settings: () => PublishSettings): Publisher[] {
  return [new OutlinePublisher(() => settings().outline)]
}

export function publisherFor(provider: PublishProvider, settings: () => PublishSettings): Publisher {
  const p = publishers(settings).find((x) => x.provider === provider)
  if (!p) throw new Error(`Publishing to ${provider} is not supported yet`)
  return p
}

export { splitTitle } from './publisher'
export type { Publisher, PublishDoc, RemoteDoc } from './publisher'
