import { useEffect, useState } from 'react'
import { ChevronLeft, FileText, FolderOpen, MessageSquare, Search } from 'lucide-react'
import type { Artifact } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { cx } from '../lib/format'
import { useDates } from '../lib/dates'

interface Props {
  chatId: string
  onClose(): void
}

/**
 * Two steps rather than one flat list: building a single list would mean loading every chat's
 * artifacts up front, and picking the chat first is how people remember where a doc lives.
 */
export function ReferencePicker({ chatId, onClose }: Props) {
  const { relativeTime } = useDates()
  const chats = useStore((s) => s.chats)
  const addFiles = useStore((s) => s.addFileReferences)
  const addArtifact = useStore((s) => s.addArtifactReference)
  const [source, setSource] = useState<{ id: string; title: string } | null>(null)
  const [artifacts, setArtifacts] = useState<Artifact[] | null>(null)
  const [q, setQ] = useState('')

  useEffect(() => {
    if (!source) return
    let alive = true
    setArtifacts(null)
    void window.api.artifacts.list(source.id).then((list) => alive && setArtifacts(list))
    return () => {
      alive = false
    }
  }, [source])

  const others = chats.filter((c) => c.id !== chatId && c.title.toLowerCase().includes(q.trim().toLowerCase()))

  async function pickFiles() {
    onClose()
    await addFiles(chatId)
  }

  async function pickArtifact(name: string) {
    if (!source) return
    onClose()
    await addArtifact(chatId, { chatId: source.id, name })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20" onMouseDown={onClose}>
      <div
        className="flex max-h-[70vh] w-[560px] flex-col rounded-xl border border-line bg-panel shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-5 py-3">
          {source && (
            <button onClick={() => setSource(null)} className="rounded-md p-1 text-muted hover:bg-black/[0.05] hover:text-ink" title="Back">
              <ChevronLeft size={15} />
            </button>
          )}
          <h2 className="text-base font-semibold">{source ? `Artifacts in "${source.title}"` : 'Add context'}</h2>
        </div>

        {source ? (
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-2">
            {artifacts === null && <div className="px-3 py-3 text-xs text-muted">Loading…</div>}
            {artifacts?.length === 0 && <div className="px-3 py-3 text-xs text-muted">That chat has no artifacts.</div>}
            {artifacts?.map((a) => (
              <button
                key={a.id}
                onClick={() => pickArtifact(a.name)}
                className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-paper"
              >
                <FileText size={14} className="shrink-0 text-muted" />
                <span className="min-w-0 flex-1 truncate text-[13px]">{a.name}</span>
                <span className="shrink-0 text-[11px] text-muted">{relativeTime(a.updatedAt)}</span>
              </button>
            ))}
          </div>
        ) : (
          <>
            <button
              onClick={pickFiles}
              className="mx-2 mt-2 flex items-center gap-3 rounded-md px-3 py-2.5 text-left hover:bg-paper"
            >
              <FolderOpen size={15} className="shrink-0 text-muted" />
              <div className="min-w-0">
                <div className="text-[13px]">A file on this computer…</div>
                <div className="text-[11px] text-muted">Text documents up to 512 KB. Read fresh on every turn.</div>
              </div>
            </button>

            <div className="mt-1 border-t border-line px-5 pb-2 pt-3 text-xs font-semibold tracking-wide text-muted">
              OR AN ARTIFACT FROM ANOTHER CHAT
            </div>
            <div className="mx-2 mb-1 flex items-center gap-2 rounded-md border border-line px-2.5 py-1.5 focus-within:border-accent">
              <Search size={13} className="text-muted" />
              <input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Find a chat"
                className="w-full bg-transparent text-[13px] outline-none"
              />
            </div>
            <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-2 pt-0">
              {others.length === 0 && <div className="px-3 py-3 text-xs text-muted">No other chat matches.</div>}
              {others.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setSource({ id: c.id, title: c.title })}
                  className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-paper"
                >
                  <MessageSquare size={14} className="shrink-0 text-muted" />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{c.title}</span>
                  <span className="shrink-0 text-[11px] text-muted">{relativeTime(c.updatedAt)}</span>
                </button>
              ))}
            </div>
          </>
        )}

        <div className="flex justify-end border-t border-line px-5 py-3">
          <button onClick={onClose} className={cx('rounded-md border border-line px-3 py-1.5 text-sm hover:border-ink/30')}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
