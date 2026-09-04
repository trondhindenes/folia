import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { ArtifactWithContent, Message } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { Markdown } from './Markdown'
import { MessageImages } from './MessageImages'

/**
 * Distraction-free full-window view of either the current chat or one
 * artifact. Esc (handled in App) or the close button leaves it.
 */
export function ReadingView() {
  const mode = useStore((s) => s.readingMode)
  const exit = useStore((s) => s.exitReading)
  const chatId = useStore((s) => s.selectedChatId)
  const chat = useStore((s) => s.chats.find((c) => c.id === s.selectedChatId))
  const messages = useStore((s) => (s.selectedChatId ? s.messages[s.selectedChatId] : undefined)) ?? []
  const [doc, setDoc] = useState<ArtifactWithContent | null>(null)
  const scroller = useRef<HTMLDivElement>(null)

  const artifactName = mode?.kind === 'artifact' ? mode.name : null
  const artifactStamp = useStore((s) =>
    s.selectedChatId && artifactName ? s.artifacts[s.selectedChatId]?.find((a) => a.name === artifactName)?.updatedAt : undefined
  )

  useEffect(() => {
    if (!chatId || !artifactName) {
      setDoc(null)
      return
    }
    let alive = true
    void window.api.artifacts.read(chatId, artifactName).then((d) => alive && setDoc(d))
    return () => {
      alive = false
    }
  }, [chatId, artifactName, artifactStamp])

  // Chat mode opens at the start of the latest reply; artifacts open at the top.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    if (mode?.kind === 'chat') {
      const targets = el.querySelectorAll<HTMLElement>('[data-role="assistant"]')
      const last = targets[targets.length - 1]
      if (last) el.scrollTop = Math.max(0, last.offsetTop - 48)
    } else {
      el.scrollTop = 0
    }
  }, [mode?.kind, artifactName])

  if (!mode || !chat) return null

  const title = mode.kind === 'chat' ? chat.title : mode.name

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-panel">
      <div className="drag flex h-[52px] shrink-0 items-center justify-center px-6">
        <span className="max-w-[60%] truncate text-xs font-medium text-muted">{title}</span>
        <div className="no-drag absolute right-5 flex items-center gap-3 text-[11px] text-muted">
          <span>
            <kbd className="rounded border border-line px-1">Esc</kbd> to exit
          </span>
          <button onClick={exit} className="rounded-md p-1 hover:bg-black/[0.05] hover:text-ink" aria-label="Exit reading mode">
            <X size={16} />
          </button>
        </div>
      </div>
      <div ref={scroller} className="scroll-thin flex-1 overflow-y-auto px-8 pb-24 pt-6">
        <div className="reading mx-auto max-w-[720px]">
          {mode.kind === 'chat' ? (
            <ChatTranscript messages={messages} />
          ) : doc ? (
            <Markdown>{doc.content}</Markdown>
          ) : (
            <div className="text-sm text-muted">Loading…</div>
          )}
        </div>
      </div>
    </div>
  )
}

function ChatTranscript({ messages }: { messages: Message[] }) {
  return (
    <div className="space-y-10">
      {messages.map((m) =>
        m.role === 'user' ? (
          <div key={m.id} data-role="user" className="border-l-2 border-line pl-4 text-muted">
            <div className="mb-1 text-[11px] font-medium uppercase tracking-wide">{m.meta.author ?? 'You'}</div>
            {m.meta.images && <MessageImages chatId={m.chatId} images={m.meta.images} align="start" />}
            <div className="whitespace-pre-wrap">{m.content}</div>
          </div>
        ) : (
          <div key={m.id} data-role="assistant">
            {m.content ? <Markdown>{m.content}</Markdown> : null}
            {m.status === 'streaming' && <span className="ml-0.5 inline-block h-5 w-2 animate-pulse rounded-sm bg-accent/60 align-text-bottom" />}
          </div>
        )
      )}
    </div>
  )
}
