import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useStore } from '../store'
import { clearPaint, collectMatches, findScopes, paint, reveal } from '../lib/find'

/** Ctrl-F / Cmd-F: find in the visible content. Enter and Shift+Enter step through matches; Esc closes. */
export function FindBar() {
  const close = useStore((s) => s.closeFind)
  const [query, setQuery] = useState('')
  const [count, setCount] = useState(0)
  const [current, setCurrent] = useState(0)
  const ranges = useRef<Range[]>([])
  const input = useRef<HTMLInputElement>(null)

  const search = useCallback(
    (q: string, keepIndex: boolean) => {
      const found = collectMatches(findScopes(), q)
      ranges.current = found
      const index = keepIndex ? Math.min(current, Math.max(0, found.length - 1)) : 0
      setCount(found.length)
      setCurrent(index)
      paint(found, index)
      if (found[index] && !keepIndex) reveal(found[index])
    },
    [current]
  )

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
    return clearPaint
  }, [])

  useEffect(() => {
    search(query, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  // Streaming replies and artifact edits change the text under us; re-run quietly.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new MutationObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(() => search(query, true), 150)
    })
    observer.observe(document.body, { childList: true, characterData: true, subtree: true })
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [query, search])

  const step = useCallback(
    (delta: number) => {
      const n = ranges.current.length
      if (!n) return
      const next = (current + delta + n) % n
      setCurrent(next)
      paint(ranges.current, next)
      reveal(ranges.current[next])
    },
    [current]
  )

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault()
      step(e.shiftKey ? -1 : 1)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  }

  return (
    <div data-find-ignore className="no-drag fixed right-4 top-[60px] z-50 flex items-center gap-1 rounded-lg border border-line bg-panel px-2 py-1 shadow-lg">
      <input
        ref={input}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKey}
        placeholder="Find"
        aria-label="Find on this page"
        className="w-52 bg-transparent px-1 text-sm outline-none"
      />
      <span className={`min-w-[3.5rem] text-right text-[11px] tabular-nums ${query && !count ? 'text-red-600' : 'text-muted'}`}>
        {query ? (count ? `${current + 1} of ${count}` : 'No matches') : ''}
      </span>
      <button onClick={() => step(-1)} disabled={!count} className="rounded p-1 text-muted hover:bg-black/[0.05] hover:text-ink disabled:opacity-40" aria-label="Previous match" title="Previous (Shift+Enter)">
        <ChevronUp size={14} />
      </button>
      <button onClick={() => step(1)} disabled={!count} className="rounded p-1 text-muted hover:bg-black/[0.05] hover:text-ink disabled:opacity-40" aria-label="Next match" title="Next (Enter)">
        <ChevronDown size={14} />
      </button>
      <button onClick={close} className="rounded p-1 text-muted hover:bg-black/[0.05] hover:text-ink" aria-label="Close find" title="Close (Esc)">
        <X size={14} />
      </button>
    </div>
  )
}
