import { useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowDown, FileText, Globe, Loader2, RotateCcw, Search, X } from 'lucide-react'
import type { Message, QueuedPrompt } from '@ai-chat-tool/protocol'
import { cx } from '../lib/format'
import { Markdown } from './Markdown'
import { MessageImages } from './MessageImages'
import { useStore } from '../store'

export function MessageList({ messages, queued }: { messages: Message[]; queued: QueuedPrompt[] }) {
  const openArtifact = useStore((s) => s.openArtifact)
  const retryMessage = useStore((s) => s.retryMessage)
  const dequeuePrompt = useStore((s) => s.dequeuePrompt)
  const activity = useStore((s) => s.activity)
  const scroller = useRef<HTMLDivElement>(null)
  // Follow the stream only while the reader is at the bottom. Scrolling up
  // detaches; a new user message or the jump button re-attaches.
  const stick = useRef(true)
  const [detached, setDetached] = useState(false)
  const last = messages[messages.length - 1]
  const streaming = last?.status === 'streaming'
  // A retry is a new turn, so it has to wait for the one in flight.
  const busy = messages.some((m) => m.status === 'streaming' && !m.meta.remote)
  /**
   * A failed reply is past retrying once its prompt was sent again, or once the conversation
   * carried on without it. `retriedAt` only exists on failures retried by this version, so the
   * position check is also what keeps older ones from offering a second click.
   */
  const spent = (m: Message) => !!m.meta.retriedAt || m.id !== last?.id
  const chatId = last?.chatId

  function scrollToBottom() {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
    stick.current = true
    setDetached(false)
  }

  function onScroll() {
    const el = scroller.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48
    stick.current = atBottom
    setDetached(!atBottom)
  }

  // Switching chats, or sending a message that runs or queues, always lands at the bottom.
  useEffect(() => {
    stick.current = true
    scrollToBottom()
  }, [chatId, messages.length, queued.length])

  // Streaming content: only follow if still attached.
  useEffect(() => {
    if (stick.current) {
      const el = scroller.current
      if (el) el.scrollTop = el.scrollHeight
    }
  }, [last?.content.length])

  if (messages.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted">
        Start the conversation below. Ask for a document and it will appear as an artifact.
      </div>
    )
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
    <div ref={scroller} onScroll={onScroll} data-find-scope="chat" className="scroll-thin flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto max-w-[760px] space-y-6">
        {messages.map((m) => (
          <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : ''}>
            {m.role === 'user' ? (
              <div className="max-w-[80%]">
                {m.meta.author && <div className="mb-1 text-right text-[11px] font-medium text-muted">{m.meta.author}</div>}
                {m.meta.images && <MessageImages chatId={m.chatId} images={m.meta.images} />}
                {m.content && (
                  <div className="whitespace-pre-wrap rounded-2xl rounded-br-md bg-ink px-4 py-2.5 text-[14px] leading-relaxed text-white">
                    {m.content}
                  </div>
                )}
              </div>
            ) : (
              <div className="text-[14.5px]">
                {m.content ? (
                  <Markdown>{m.content}</Markdown>
                ) : m.status === 'streaming' && !activity[m.id] ? (
                  <span className="inline-block h-4 w-2 animate-pulse rounded-sm bg-accent/60" />
                ) : null}
                {m.status === 'streaming' && m.content && !activity[m.id] && (
                  <span className="ml-0.5 inline-block h-4 w-2 animate-pulse rounded-sm bg-accent/60 align-text-bottom" />
                )}
                {m.status === 'streaming' && m.meta.remote && (
                  <div className="mt-1 text-[11px] text-muted">Claude is replying to {m.meta.author ?? 'someone else'}…</div>
                )}
                {m.status === 'streaming' && activity[m.id] && (
                  // Same icon language as the finished tool chips below, plus a spinner: the cursor pill is hidden meanwhile.
                  <div className="mt-2 flex w-fit max-w-full items-center gap-1.5 rounded-full border border-line bg-paper px-2.5 py-1 text-[11px] text-muted">
                    {activity[m.id].startsWith('Searching') ? <Search size={11} className="shrink-0" /> : <Globe size={11} className="shrink-0" />}
                    <span className="max-w-[520px] truncate">{activity[m.id]}</span>
                    <Loader2 size={11} className="shrink-0 animate-spin text-accent" />
                  </div>
                )}
                {m.status !== 'streaming' && m.meta.tools && m.meta.tools.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {m.meta.tools.map((t, i) => (
                      <span
                        key={i}
                        title={t.detail}
                        className="inline-flex max-w-[360px] items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[11px] text-muted"
                      >
                        {t.name === 'WebSearch' ? <Search size={11} /> : <Globe size={11} />}
                        <span className="truncate">{t.name === 'WebSearch' ? t.detail : hostname(t.detail)}</span>
                      </span>
                    ))}
                  </div>
                )}
                {m.status === 'error' && (
                  // A failure is only worth retrying while it is the end of the chat. Once it has
                  // been retried, or anything follows it, the notice fades to a spent grey: sending
                  // that prompt again would drop it out of context at the bottom of the transcript.
                  <div
                    className={cx(
                      'mt-2 flex items-start gap-2 rounded-md border px-3 py-2 text-xs',
                      spent(m) ? 'border-line bg-panel text-muted' : 'border-red-200 bg-red-50 text-red-700'
                    )}
                  >
                    <AlertCircle size={14} className="mt-0.5 shrink-0" />
                    <span className="flex-1">{m.error}</span>
                    {!m.meta.remote && (
                      <button
                        onClick={() => void retryMessage(m.id)}
                        disabled={busy || spent(m)}
                        className={cx(
                          '-my-0.5 flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 font-medium disabled:pointer-events-none disabled:opacity-50',
                          spent(m) ? 'border-line bg-paper text-muted' : 'border-red-200 bg-white text-red-700 hover:bg-red-100'
                        )}
                        title={
                          m.meta.retriedAt
                            ? 'Already sent again'
                            : spent(m)
                              ? 'The chat has moved on since this failure'
                              : 'Send the same prompt again'
                        }
                      >
                        <RotateCcw size={12} />
                        {m.meta.retriedAt ? 'Retried' : 'Retry'}
                      </button>
                    )}
                  </div>
                )}
                {m.meta.artifacts && m.meta.artifacts.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {[...new Set(m.meta.artifacts)].map((name) => (
                      <button
                        key={name}
                        onClick={() => openArtifact(name)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel px-2.5 py-1 text-xs hover:border-accent hover:text-accent"
                      >
                        <FileText size={13} /> {name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
        {queued.map((q) => (
          <div key={q.id} className="flex justify-end">
            <div className="max-w-[80%]">
              <div className="group relative whitespace-pre-wrap rounded-2xl rounded-br-md bg-ink/45 px-4 py-2.5 text-[14px] leading-relaxed text-white">
                {q.text}
                <button
                  onClick={() => void dequeuePrompt(q.chatId, q.id)}
                  className="absolute -left-7 top-1/2 hidden -translate-y-1/2 rounded-full p-1 text-muted hover:text-ink group-hover:block"
                  title="Remove from the queue"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="mt-1 text-right text-[11px] text-muted">
                Queued{q.images > 0 && ` · ${q.images} image${q.images > 1 ? 's' : ''}`}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
      {detached && (
        <button
          onClick={scrollToBottom}
          className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-panel px-3 py-1.5 text-xs shadow-lg hover:border-accent hover:text-accent"
        >
          <ArrowDown size={13} /> {streaming ? 'Follow output' : 'Jump to latest'}
        </button>
      )}
    </div>
  )
}

function hostname(url: string): string {
  try {
    const u = new URL(url)
    return u.hostname + (u.pathname !== '/' ? u.pathname : '')
  } catch {
    return url
  }
}
