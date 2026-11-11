import { useEffect, useRef, useState } from 'react'
import { FileText, MessageSquare, Search, X } from 'lucide-react'
import type { SearchKind, SearchResult } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { cx } from '../lib/format'
import { useDates } from '../lib/dates'

export function SearchOverlay() {
  const { relativeTime } = useDates()
  const close = useStore((s) => s.closeSearch)
  const status = useStore((s) => s.searchStatus)
  const selectChat = useStore((s) => s.selectChat)
  const openArtifact = useStore((s) => s.openArtifact)
  const setView = useStore((s) => s.setView)
  const [q, setQ] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [kind, setKind] = useState<SearchKind | null>(null)
  const [result, setResult] = useState<SearchResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  const ready = status?.server === 'running'

  useEffect(() => {
    if (!ready) return
    const handle = setTimeout(async () => {
      try {
        setResult(await window.api.search.query({ q, tags, kind, limit: 30 }))
        setError(null)
        setActive(0)
      } catch (err) {
        setError((err as Error).message)
      }
    }, 120)
    return () => clearTimeout(handle)
  }, [q, tags, kind, ready])

  function open(i: number) {
    const hit = result?.hits[i]
    if (!hit) return
    setView('chat')
    void selectChat(hit.chatId).then(() => {
      if (hit.artifactName) openArtifact(hit.artifactName)
    })
    close()
  }

  function onKey(e: React.KeyboardEvent) {
    const n = result?.hits.length ?? 0
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(a + 1, n - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === 'Enter') open(active)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/25 pt-[10vh]" onMouseDown={close}>
      <div
        className="flex max-h-[75vh] w-[720px] flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <Search size={16} className="text-muted" />
          <input
            ref={input}
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={ready ? 'Search chats and artifacts…' : 'Search is not running. Enable it in Settings.'}
            disabled={!ready}
            className="flex-1 bg-transparent text-[15px] outline-none"
          />
          <button onClick={close} className="text-muted hover:text-ink" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-4 py-2">
          {(['message', 'artifact'] as const).map((k) => (
            <Chip key={k} active={kind === k} onClick={() => setKind(kind === k ? null : k)}>
              {k === 'message' ? 'Messages' : 'Artifacts'}
            </Chip>
          ))}
          {result && result.tagFacets.length > 0 && <span className="mx-1 h-4 w-px bg-line" />}
          {result?.tagFacets.map((f) => (
            <Chip
              key={f.value}
              active={tags.includes(f.value)}
              onClick={() => setTags(tags.includes(f.value) ? tags.filter((t) => t !== f.value) : [...tags, f.value])}
            >
              {f.value} <span className="opacity-60">{f.count}</span>
            </Chip>
          ))}
          {tags.filter((t) => !result?.tagFacets.some((f) => f.value === t)).map((t) => (
            <Chip key={t} active onClick={() => setTags(tags.filter((x) => x !== t))}>
              {t}
            </Chip>
          ))}
        </div>

        <div className="scroll-thin flex-1 overflow-y-auto">
          {error && <div className="px-4 py-3 text-xs text-red-700">{error}</div>}
          {result && result.hits.length === 0 && !error && (
            <div className="px-4 py-8 text-center text-sm text-muted">No results.</div>
          )}
          {result?.hits.map((h, i) => (
            <button
              key={h.id}
              onClick={() => open(i)}
              onMouseEnter={() => setActive(i)}
              className={cx('block w-full border-b border-line px-4 py-3 text-left', i === active ? 'bg-accent-soft' : 'hover:bg-paper')}
            >
              <div className="mb-1 flex items-center gap-2 text-xs text-muted">
                {h.kind === 'artifact' ? <FileText size={13} /> : <MessageSquare size={13} />}
                <span className="font-medium text-ink">{h.chatTitle}</span>
                {h.artifactName && <span>· {h.artifactName}</span>}
                {h.role && <span>· {h.role}</span>}
                {h.topicName && <span>· {h.topicName}</span>}
                <span className="flex-1" />
                <span>{relativeTime(h.createdAt)}</span>
              </div>
              <div className="line-clamp-3 text-[13px] leading-relaxed text-ink/90">
                <Snippet html={h.snippet} />
              </div>
              {h.tags.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {h.tags.map((t) => (
                    <span key={t} className="rounded-full border border-line px-1.5 py-px text-[10px] text-muted">
                      {t}
                    </span>
                  ))}
                </div>
              )}
            </button>
          ))}
        </div>
        {result && (
          <div className="border-t border-line px-4 py-1.5 text-[11px] text-muted">
            {result.found} result{result.found === 1 ? '' : 's'} · ↑↓ to move, Enter to open, Esc to close
          </div>
        )}
      </div>
    </div>
  )
}

/** Render a Typesense snippet: only <mark> is honoured, everything else is shown as text. */
function Snippet({ html }: { html: string }) {
  const parts = html.split(/(<mark>|<\/mark>)/)
  let marked = false
  return (
    <>
      {parts.map((p, i) => {
        if (p === '<mark>') {
          marked = true
          return null
        }
        if (p === '</mark>') {
          marked = false
          return null
        }
        return marked ? (
          <mark key={i} className="rounded-sm bg-amber-200 px-0.5">
            {p}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        )
      })}
    </>
  )
}

function Chip({ active, onClick, children }: { active: boolean; onClick(): void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={cx(
        'rounded-full border px-2 py-0.5 text-xs',
        active ? 'border-accent bg-accent-soft text-accent' : 'border-line text-muted hover:border-ink/30 hover:text-ink'
      )}
    >
      {children}
    </button>
  )
}
