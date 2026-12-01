import { useCallback, useEffect, useState } from 'react'
import { BookOpen, CloudUpload, ExternalLink, Eye, FilePlus2, FileText, Folder, FolderOpen, Link2, MessageSquare, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import type { ArtifactWithContent } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { Markdown } from './Markdown'
import { cx } from '../lib/format'
import { useDates } from '../lib/dates'
import { clampPanelWidth, PANEL_DEFAULT_WIDTH, PANEL_WIDTH_KEY } from '../lib/layout'
import { useResizable } from '../lib/resizable'
import { ResizeHandle } from './ResizeHandle'
import { PublishDialog } from './PublishDialog'


const PROVIDER_LABEL = { outline: 'Outline', onedrive: 'OneDrive' } as const

/** Where the open artifact has been pushed, one row per destination, with Update lit when it drifted. */
function PublishedLinks({ chatId, name }: { chatId: string; name: string }) {
  const { relativeTime } = useDates()
  const links = useStore((s) => s.links[chatId])?.filter((l) => l.artifactName === name) ?? []
  const updateLink = useStore((s) => s.updateLink)
  const refreshLink = useStore((s) => s.refreshLink)
  const unlink = useStore((s) => s.unlink)
  const [busy, setBusy] = useState<string | null>(null)
  if (links.length === 0) return null

  const state = (l: (typeof links)[number]) =>
    !l.pushedAt ? 'linked, not pushed yet' : l.dirty ? `changed since ${relativeTime(l.pushedAt)}` : `pushed ${relativeTime(l.pushedAt)}`

  return (
    <ul className="mx-4 mb-2 flex flex-col gap-1">
      {links.map((l) => (
        <li key={l.id} className="flex items-center gap-2 rounded-md border border-line bg-panel px-2.5 py-1.5 text-[11px] text-muted">
          <span className="flex shrink-0" title={`Published to ${PROVIDER_LABEL[l.provider]}`}>
            <CloudUpload size={12} />
          </span>
          <span className="min-w-0 flex-1 truncate" title={`${l.remoteTitle} — ${l.remoteUrl}`}>
            {PROVIDER_LABEL[l.provider]} · {l.targetLabel} › {l.remoteTitle} · {state(l)}
          </span>
          <button
            onClick={async () => {
              setBusy(`refresh:${l.id}`)
              await refreshLink(l)
              setBusy(null)
            }}
            disabled={busy !== null}
            className="rounded-md p-0.5 hover:text-ink disabled:opacity-50"
            title="Re-read the page's title and location from the provider"
          >
            <RefreshCw size={12} className={cx(busy === `refresh:${l.id}` && 'animate-spin')} />
          </button>
          {l.dirty && (
            <button
              onClick={async () => {
                setBusy(l.id)
                await updateLink(l)
                setBusy(null)
              }}
              disabled={busy !== null}
              className="inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent-soft px-1.5 py-0.5 text-accent hover:border-accent disabled:opacity-50"
              title="Push the current content"
            >
              <RefreshCw size={11} className={cx(busy === l.id && 'animate-spin')} /> Update
            </button>
          )}
          <a href={l.remoteUrl} target="_blank" rel="noreferrer" className="rounded-md p-0.5 hover:text-ink" title="Open">
            <ExternalLink size={12} />
          </a>
          <button onClick={() => void unlink(l)} className="rounded-md p-0.5 hover:text-red-600" title="Forget this link (the page stays)">
            <X size={12} />
          </button>
        </li>
      ))}
    </ul>
  )
}

/**
 * Documents the chat can read but does not own. They live next to the artifacts because that is
 * where the chat's documents already are, but they are deliberately a separate, thinner list:
 * the assistant reads them and never writes them.
 */
function ContextSection({ chatId, shared }: { chatId: string; shared: boolean }) {
  const refs = useStore((s) => s.references[chatId]) ?? []
  const removeReference = useStore((s) => s.removeReference)
  const openPicker = useStore((s) => s.openReferencePicker)

  return (
    <div className="border-b border-line px-4 pb-3 pt-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold tracking-wide text-muted">CONTEXT</span>
        <button
          onClick={() => openPicker(chatId)}
          className="rounded-md p-1 text-muted hover:bg-black/[0.05] hover:text-ink"
          title="Add a document the assistant can read"
        >
          <Plus size={14} />
        </button>
      </div>
      {refs.length === 0 ? (
        <p className="text-xs text-muted">
          Nothing referenced. Add another chat, one of its artifacts, or a file on this computer for the assistant to read.
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {refs.map((r) => (
            <li key={r.id} className="group flex items-center gap-2 text-xs">
              <span className="flex shrink-0" title={REF_KIND[r.source.kind].title}>
                <RefIcon kind={r.source.kind} />
              </span>
              <span className={cx('min-w-0 truncate', !r.available && 'text-red-700 line-through')} title={r.label}>
                {r.label}
              </span>
              <span className="min-w-0 flex-1 truncate text-muted" title={r.origin}>
                {r.origin}
              </span>
              <button
                onClick={() => removeReference(chatId, r.id)}
                className="shrink-0 rounded p-0.5 text-muted opacity-0 hover:text-red-600 group-hover:opacity-100"
                aria-label={`Remove ${r.label}`}
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {shared && refs.length > 0 && (
        <p className="mt-2 text-[11px] leading-snug text-muted">
          References stay on this computer, but anything the assistant quotes from them appears in this shared chat.
        </p>
      )}
    </div>
  )
}

const REF_KIND = {
  artifact: { title: "Another chat's artifact, read live" },
  chat: { title: 'Another chat, the whole conversation, read live' },
  file: { title: 'A file on this computer' }
} as const

function RefIcon({ kind }: { kind: keyof typeof REF_KIND }) {
  if (kind === 'chat') return <MessageSquare size={12} className="text-muted" />
  if (kind === 'artifact') return <Link2 size={12} className="text-muted" />
  return <FileText size={12} className="text-muted" />
}

/**
 * Files and folders the person has let the assistant read in this chat. Unlike context these are
 * not announced to the assistant; the list exists so a permission can be seen and taken back.
 */
function AllowedSection({ chatId }: { chatId: string }) {
  const grants = useStore((s) => s.grants[chatId]) ?? []
  const revokeGrant = useStore((s) => s.revokeGrant)
  if (grants.length === 0) return null

  return (
    <div className="border-b border-line px-4 pb-3 pt-3">
      <div className="mb-2 text-xs font-semibold tracking-wide text-muted">ALLOWED TO READ</div>
      <ul className="flex flex-col gap-1">
        {grants.map((g) => (
          <li key={g.id} className="flex items-center gap-2 text-xs">
            <span className="flex shrink-0" title={g.kind === 'folder' ? 'A folder: every file in it and its subfolders' : 'A single file'}>
              {g.kind === 'folder' ? <Folder size={12} className="text-muted" /> : <FileText size={12} className="text-muted" />}
            </span>
            <span className="min-w-0 flex-1 truncate" title={g.path}>
              {g.display}
            </span>
            <button
              onClick={() => void revokeGrant(chatId, g.id)}
              className="shrink-0 rounded p-0.5 text-muted hover:text-red-600"
              title="Stop allowing this"
              aria-label={`Stop allowing ${g.display}`}
            >
              <X size={12} />
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] leading-snug text-muted">The assistant opens these only when a question calls for it, without asking again.</p>
    </div>
  )
}

export function ArtifactPanel() {
  const { relativeTime } = useDates()
  const width = useStore((s) => s.artifactPanelWidth)
  const setWidth = useStore((s) => s.setArtifactPanelWidth)
  const sidebarWidth = useStore((s) => s.sidebarWidth)
  const { dragging, startDrag, reset } = useResizable({
    width,
    setWidth,
    clamp: (w) => clampPanelWidth(w, sidebarWidth),
    defaultWidth: PANEL_DEFAULT_WIDTH,
    edge: 'left',
    storageKey: PANEL_WIDTH_KEY
  })
  const chatId = useStore((s) => s.selectedChatId)
  const list = useStore((s) => (s.selectedChatId ? s.artifacts[s.selectedChatId] : undefined)) ?? []
  const shared = useStore((s) => !!s.chats.find((c) => c.id === s.selectedChatId)?.sharedAt)
  const selected = useStore((s) => s.selectedArtifact)
  const openArtifact = useStore((s) => s.openArtifact)
  const enterReading = useStore((s) => s.enterReading)
  const toggle = useStore((s) => s.toggleArtifactPanel)
  const [doc, setDoc] = useState<ArtifactWithContent | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [publishing, setPublishing] = useState(false)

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
      <ResizeHandle edge="left" dragging={dragging} onStart={startDrag} onReset={reset} />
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

      <ContextSection chatId={chatId} shared={shared} />
      <AllowedSection chatId={chatId} />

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
            <button onClick={() => setPublishing(true)} className="rounded-md p-1 hover:text-ink" title="Publish to Outline or OneDrive">
              <CloudUpload size={13} />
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
          <PublishedLinks chatId={chatId} name={doc.name} />
          {publishing && <PublishDialog chatId={chatId} name={doc.name} onClose={() => setPublishing(false)} />}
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
