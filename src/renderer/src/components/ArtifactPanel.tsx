import { useCallback, useEffect, useState } from 'react'
import { BookOpen, Eye, FilePlus2, FolderOpen, Pencil, Trash2, X } from 'lucide-react'
import type { ArtifactWithContent } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { Markdown } from './Markdown'
import { cx, relativeTime } from '../lib/format'

const DEFAULT_WIDTH = 420
const MIN_WIDTH = 320
const SIDEBAR_WIDTH = 260
const MIN_CHAT_WIDTH = 480
const WIDTH_KEY = 'artifactPanelWidth'

function clampWidth(w: number): number {
  const max = Math.max(MIN_WIDTH, window.innerWidth - SIDEBAR_WIDTH - MIN_CHAT_WIDTH)
  return Math.min(Math.max(w, MIN_WIDTH), max)
}

function loadWidth(): number {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY))
    return n > 0 ? clampWidth(n) : DEFAULT_WIDTH
  } catch {
    return DEFAULT_WIDTH
  }
}

/** Drag handle on the panel's left edge. Width is remembered per machine. */
function useResizablePanel() {
  const [width, setWidth] = useState(loadWidth)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    const onResize = () => setWidth((w) => clampWidth(w))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const startDrag = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setDragging(true)
    document.body.style.cursor = 'col-resize'
    const onMove = (ev: MouseEvent) => setWidth(clampWidth(window.innerWidth - ev.clientX))
    const onUp = () => {
      setDragging(false)
      document.body.style.cursor = ''
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      setWidth((w) => {
        try {
          localStorage.setItem(WIDTH_KEY, String(w))
        } catch {
          // ignore
        }
        return w
      })
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [])

  const reset = useCallback(() => {
    setWidth(DEFAULT_WIDTH)
    try {
      localStorage.removeItem(WIDTH_KEY)
    } catch {
      // ignore
    }
  }, [])

  return { width, dragging, startDrag, reset }
}

export function ArtifactPanel() {
  const { width, dragging, startDrag, reset } = useResizablePanel()
  const chatId = useStore((s) => s.selectedChatId)
  const list = useStore((s) => (s.selectedChatId ? s.artifacts[s.selectedChatId] : undefined)) ?? []
  const selected = useStore((s) => s.selectedArtifact)
  const openArtifact = useStore((s) => s.openArtifact)
  const enterReading = useStore((s) => s.enterReading)
  const toggle = useStore((s) => s.toggleArtifactPanel)
  const [doc, setDoc] = useState<ArtifactWithContent | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  const current = list.find((a) => a.name === selected)

  useEffect(() => {
    if (!chatId || !selected) {
      setDoc(null)
      return
    }
    let alive = true
    void window.api.artifacts.read(chatId, selected).then((d) => {
      if (!alive) return
      setDoc(d)
      if (!editing) setDraft(d?.content ?? '')
    })
    return () => {
      alive = false
    }
    // Refetch when the artifact list changes (updatedAt bumps on write).
  }, [chatId, selected, current?.updatedAt, editing])

  async function save() {
    if (!chatId || !selected) return
    await window.api.artifacts.write(chatId, selected, draft)
    setEditing(false)
  }

  async function createNew() {
    if (!chatId) return
    const name = prompt('Artifact file name', 'notes.md')
    if (!name) return
    const a = await window.api.artifacts.write(chatId, name, `# ${name.replace(/\.md$/i, '')}\n\n`)
    openArtifact(a.name)
    setDraft('')
    setEditing(true)
  }

  async function remove() {
    if (!chatId || !selected) return
    if (!confirm(`Delete ${selected}?`)) return
    await window.api.artifacts.remove(chatId, selected)
    openArtifact(null)
  }

  if (!chatId) return null

  return (
    <aside
      style={{ width }}
      className={cx('relative flex h-full shrink-0 flex-col border-l border-line bg-paper', dragging && 'select-none')}
    >
      <div
        onMouseDown={startDrag}
        onDoubleClick={reset}
        title="Drag to resize, double-click to reset"
        className={cx(
          'absolute left-0 top-0 z-20 h-full w-1.5 -translate-x-1/2 cursor-col-resize hover:bg-accent/40',
          dragging && 'bg-accent/60'
        )}
      />
      <div className="drag flex h-[52px] items-center justify-between px-4">
        <span className="text-xs font-semibold tracking-wide text-muted">ARTIFACTS</span>
        <div className="no-drag flex items-center gap-1">
          <button onClick={createNew} className="rounded-md p-1.5 text-muted hover:bg-black/[0.05] hover:text-ink" title="New artifact">
            <FilePlus2 size={15} />
          </button>
          <button onClick={toggle} className="rounded-md p-1.5 text-muted hover:bg-black/[0.05] hover:text-ink" title="Close panel">
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5 border-b border-line px-4 pb-3">
        {list.length === 0 && <span className="text-xs text-muted">No artifacts yet.</span>}
        {list.map((a) => (
          <button
            key={a.id}
            onClick={() => {
              setEditing(false)
              openArtifact(a.name)
            }}
            className={cx(
              'rounded-md border px-2 py-1 text-xs',
              a.name === selected ? 'border-accent bg-accent-soft text-accent' : 'border-line bg-panel hover:border-ink/30'
            )}
            title={`Updated ${relativeTime(a.updatedAt)} ago`}
          >
            {a.name}
          </button>
        ))}
      </div>

      {doc ? (
        <>
          <div className="flex items-center gap-1 px-4 py-2 text-xs text-muted">
            <span className="min-w-0 flex-1 truncate">{doc.name}</span>
            <span>{relativeTime(doc.updatedAt)}</span>
            <button
              onClick={() => (editing ? save() : setEditing(true))}
              className="ml-2 inline-flex items-center gap-1 rounded-md border border-line bg-panel px-2 py-0.5 hover:border-accent hover:text-accent"
            >
              {editing ? <Eye size={12} /> : <Pencil size={12} />} {editing ? 'Save' : 'Edit'}
            </button>
            <button
              onClick={() => enterReading({ kind: 'artifact', name: doc.name })}
              className="rounded-md p-1 hover:text-ink"
              title="Reading mode (Esc to exit)"
            >
              <BookOpen size={13} />
            </button>
            <button
              onClick={() => window.api.artifacts.revealInFinder(chatId, doc.name)}
              className="rounded-md p-1 hover:text-ink"
              title="Reveal in Finder"
            >
              <FolderOpen size={13} />
            </button>
            <button onClick={remove} className="rounded-md p-1 hover:text-red-600" title="Delete artifact">
              <Trash2 size={13} />
            </button>
          </div>
          {editing ? (
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="scroll-thin m-4 mt-0 flex-1 resize-none rounded-md border border-line bg-panel p-3 font-mono text-[12.5px] leading-relaxed outline-none focus:border-accent"
              spellCheck={false}
            />
          ) : (
            <div data-find-scope="artifact" className="scroll-thin flex-1 overflow-y-auto px-5 pb-6 text-[13.5px]">
              <Markdown>{doc.content}</Markdown>
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-muted">
          {list.length ? 'Select an artifact to view it.' : 'Ask the assistant to write a document, or create one here.'}
        </div>
      )}
    </aside>
  )
}
