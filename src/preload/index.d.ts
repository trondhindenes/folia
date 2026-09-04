import type { Api, EventName, Events } from '@ai-chat-tool/protocol'

declare global {
  interface Window {
    api: Api
    platform: NodeJS.Platform
    events: { on<E extends EventName>(event: E, handler: (payload: Events[E]) => void): () => void }
  }
}

export {}
