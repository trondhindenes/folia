import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { X } from 'lucide-react'
import type { ArtifactWithContent, BookmarkTarget, Message } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { Markdown } from './Markdown'
import { MessageImages } from './MessageImages'

/** Distance from the top of the scroller a block is placed at when jumped to. */
const TOP_OFFSET = 48

const bookmarkKey = (t: BookmarkTarget, line: number): string => `${t.kind}:${t.kind === 'message' ? t.messageId : t.name}:${line}`

/** The bookmark target of a rendered block: its source line plus the message or artifact it belongs to. */
function blockTarget(el: HTMLElement): { target: BookmarkTarget; line: number } | null {
  const line = Number(el.dataset.line)
  if (!line) return null
  const holder = el.closest<HTMLElement>('[data-msg],[data-artifact]')
  if (holder?.dataset.msg) return { target: { kind: 'message', messageId: holder.dataset.msg }, line }
  if (holder?.dataset.artifact) return { target: { kind: 'artifact', name: holder.dataset.artifact }, line }
  return null
}

/**
 * Distraction-free full-window view of either the current chat or one
 * artifact. Esc (handled in App) or the close button leaves it. Clicking the
 * margin left of a block bookmarks it; ← and → jump between bookmarks.
 */
export function ReadingView() {
  const mode = useStore((s) => s.readingMode)
  const exit = useStore((s) => s.exitReading)
  const chatId = useStore((s) => s.selectedChatId)
  const chat = useStore((s) => s.chats.find((c) => c.id === s.selectedChatId))
  const messages = useStore((s) => (s.selectedChatId ? s.messages[s.selectedChatId] : undefined)) ?? []
  const bookmarks = useStore((s) => (s.selectedChatId ? s.bookmarks[s.selectedChatId] : undefined)) ?? []
  const toggleBookmark = useStore((s) => s.toggleBookmark)
  const clearBookmarks = useStore((s) => s.clearBookmarks)
  const toggleKey = useStore((s) => s.settings?.reading.toggleKey ?? '')
  const [doc, setDoc] = useState<ArtifactWithContent | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  /** Last bookmark jumped to and where the scroller ended up, so repeated presses step on even when a block cannot reach the top. */
  const lastJump = useRef<{ block: HTMLElement; scrollTop: number } | null>(null)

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
      if (last) el.scrollTop = Math.max(0, last.offsetTop - TOP_OFFSET)
    } else {
      el.scrollTop = 0
    }
  }, [mode?.kind, artifactName])

  // Blocks are produced by the markdown renderer, so the bookmarked class is applied after render.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const keys = new Set(bookmarks.map((b) => bookmarkKey(b.target, b.line)))
    for (const block of el.querySelectorAll<HTMLElement>('[data-line]')) {
      const t = blockTarget(block)
      block.classList.toggle('bookmarked', !!t && keys.has(bookmarkKey(t.target, t.line)))
    }
  }, [bookmarks, messages, doc, mode])

  const onClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      const block = (e.target as HTMLElement).closest<HTMLElement>('[data-line]')
      if (!block || !chatId) return
      // Only the margin toggles; clicks on the text itself (links, selection) are left alone.
      if (e.clientX >= block.getBoundingClientRect().left) return
      const t = blockTarget(block)
      if (t) void toggleBookmark(chatId, t.target, t.line)
    },
    [chatId, toggleBookmark]
  )

  // ← / →: previous or next bookmark relative to the current scroll position, wrapping around.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') || e.metaKey || e.ctrlKey || e.altKey) return
      if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return // typing in the find box
      const el = scroller.current
      if (!el) return
      const marked = [...el.querySelectorAll<HTMLElement>('[data-line].bookmarked')]
      if (!marked.length) return
      e.preventDefault()
      const origin = el.getBoundingClientRect().top - el.scrollTop
      const tops = marked.map((m) => m.getBoundingClientRect().top - origin)
      const step = e.key === 'ArrowRight' ? 1 : -1
      const last = lastJump.current
      const lastIdx = last && Math.abs(el.scrollTop - last.scrollTop) < 2 ? marked.indexOf(last.block) : -1
      let idx: number
      if (lastIdx !== -1) {
        idx = (lastIdx + step + marked.length) % marked.length
      } else {
        const here = el.scrollTop + TOP_OFFSET
        idx = step === 1 ? tops.findIndex((t) => t > here + 2) : tops.findLastIndex((t) => t < here - 2)
        if (idx === -1) idx = step === 1 ? 0 : marked.length - 1
      }
      const before = el.scrollTop
      el.scrollTop = Math.max(0, tops[idx] - TOP_OFFSET)
      const block = marked[idx]
      lastJump.current = { block, scrollTop: el.scrollTop }
      // The landed block settles in from the direction travelled; a wrap that scrolls the other way follows the scroll, not the key.
      const down = el.scrollTop === before ? step === 1 : el.scrollTop > before
      block.classList.remove('bookmark-flash-down', 'bookmark-flash-up')
      void block.offsetWidth // restart the animation when the same block is hit twice
      block.classList.add(down ? 'bookmark-flash-down' : 'bookmark-flash-up')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!mode || !chat) return null

  const title = mode.kind === 'chat' ? chat.title : mode.name
  const visible = bookmarks.filter((b) => (mode.kind === 'chat' ? b.target.kind === 'message' : b.target.kind === 'artifact' && b.target.name === mode.name))

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-panel">
      <div className="drag flex h-[52px] shrink-0 items-center justify-center px-6">
        <span className="max-w-[60%] truncate text-xs font-medium text-muted">{title}</span>
        <div className={`no-drag absolute flex items-center gap-2 text-[11px] text-muted ${window.platform === 'darwin' ? 'left-[84px]' : 'left-5'}`}>
          {visible.length ? (
            <>
              <span>
                {visible.length} bookmark{visible.length === 1 ? '' : 's'} · <kbd className="rounded border border-line px-1">←</kbd>{' '}
                <kbd className="rounded border border-line px-1">→</kbd> to jump
              </span>
              <button onClick={() => chatId && void clearBookmarks(chatId)} className="rounded px-1 hover:bg-black/[0.05] hover:text-ink" title="Remove every bookmark in this chat">
                clear
              </button>
            </>
          ) : (
            <span>Click the margin left of a paragraph to bookmark it</span>
          )}
        </div>
        <div className="no-drag absolute right-5 flex items-center gap-3 text-[11px] text-muted">
          <span>
            <kbd className="rounded border border-line px-1">Esc</kbd>
            {toggleKey && (
              <>
                {' '}or <kbd className="rounded border border-line px-1">{toggleKey}</kbd>
              </>
            )}{' '}
            to exit
          </span>
          <button onClick={exit} className="rounded-md p-1 hover:bg-black/[0.05] hover:text-ink" aria-label="Exit reading mode">
            <X size={16} />
          </button>
        </div>
      </div>
      <div ref={scroller} onClick={onClick} data-find-scope="reading" className="scroll-thin flex-1 overflow-y-auto px-8 pb-24 pt-6">
        <div className="reading mx-auto max-w-[720px]">
          {mode.kind === 'chat' ? (
            <ChatTranscript messages={messages} />
          ) : doc ? (
            <div data-artifact={doc.name}>
              <Markdown>{doc.content}</Markdown>
            </div>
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
          <div key={m.id} data-role="user" data-msg={m.id} className="border-l-2 border-line pl-4 text-muted">
            <div className="mb-1 text-[11px] font-medium uppercase tracking-wide">{m.meta.author ?? 'You'}</div>
            {m.meta.images && <MessageImages chatId={m.chatId} images={m.meta.images} align="start" />}
            <div className="whitespace-pre-wrap">
              {m.content.split('\n').map((line, i) => (
                <div key={i} data-line={i + 1} className="min-h-[1.75em]">
                  {line}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div key={m.id} data-role="assistant" data-msg={m.id}>
            {m.content ? <Markdown>{m.content}</Markdown> : null}
            {m.status === 'streaming' && <span className="ml-0.5 inline-block h-5 w-2 animate-pulse rounded-sm bg-accent/60 align-text-bottom" />}
          </div>
        )
      )}
    </div>
  )
}
