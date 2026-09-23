import { useCallback, useEffect, useState } from 'react'
import { BookMarked, FolderInput, Link2, RefreshCw, Search } from 'lucide-react'
import type { PublishTarget } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { cx } from '../lib/format'

interface Props {
  chatId: string
  name: string
  onClose(): void
}

const PROVIDER_LABEL: Record<PublishTarget['provider'], string> = { outline: 'Outline', onedrive: 'OneDrive' }

/**
 * Where an artifact goes the first time: a fresh page in a collection, or a page that already
 * exists (pasted as a URL or id). Later pushes reuse the link, so this never asks twice.
 */
export function PublishDialog({ chatId, name, onClose }: Props) {
  const pushArtifact = useStore((s) => s.pushArtifact)
  const linkArtifact = useStore((s) => s.linkArtifact)
  const setView = useStore((s) => s.setView)
  const [targets, setTargets] = useState<PublishTarget[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [ref, setRef] = useState('')
  const [folderRef, setFolderRef] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    setTargets(null)
    try {
      setTargets(await window.api.publish.targets())
    } catch (err) {
      setError((err as Error).message)
      setTargets([])
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const visible = (targets ?? []).filter((t) => t.label.toLowerCase().includes(q.trim().toLowerCase()))
  // A provider is configured exactly when it offered at least one target.
  const providers = [...new Set((targets ?? []).map((t) => t.provider))]
  const configured = providers.length > 0
  const [chosen, setChosen] = useState<PublishTarget['provider'] | null>(null)
  const provider = chosen && providers.includes(chosen) ? chosen : providers[0]

  async function pick(target: PublishTarget) {
    setBusy(target.id)
    const ok = await pushArtifact(chatId, name, target)
    setBusy(null)
    if (ok) onClose()
  }

  /** A folder the list does not show: shared with you, a Teams channel, anything deep. */
  async function pickFolderLink() {
    if (!folderRef.trim()) return
    setBusy('folder')
    try {
      const target = await window.api.publish.resolveTarget('onedrive', folderRef)
      const ok = await pushArtifact(chatId, name, target)
      if (ok) onClose()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function linkExisting() {
    if (!ref.trim() || !provider) return
    setBusy('link')
    const ok = await linkArtifact(chatId, name, provider, ref)
    setBusy(null)
    if (ok) onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20" onMouseDown={onClose}>
      <div className="flex max-h-[75vh] w-[480px] flex-col rounded-xl border border-line bg-panel shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="border-b border-line px-5 py-3">
          <h2 className="text-base font-semibold">Publish {name}</h2>
          <p className="mt-0.5 text-xs text-muted">Pick where it goes. Later pushes update the same page.</p>
        </div>

        <div className="flex items-center gap-1.5 border-b border-line px-5 py-2">
          <Search size={13} className="shrink-0 text-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter collections" className="w-full bg-transparent text-xs outline-none" />
          <button
            onClick={() => void load()}
            disabled={targets === null}
            className="rounded-md p-1 text-muted hover:bg-black/[0.05] hover:text-ink disabled:opacity-40"
            title="Reload the list, for a collection added just now"
          >
            <RefreshCw size={13} className={cx(targets === null && 'animate-spin')} />
          </button>
        </div>

        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-2">
          {targets === null && <div className="px-3 py-3 text-xs text-muted">Loading destinations…</div>}
          {error && <div className="mx-2 my-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
          {targets?.length === 0 && !error && (
            <div className="px-3 py-3 text-xs text-muted">
              No destination is set up yet.{' '}
              <button
                onClick={() => {
                  onClose()
                  setView('settings')
                }}
                className="text-accent hover:underline"
              >
                Add Outline in Settings
              </button>
              .
            </div>
          )}
          {visible.map((t) => (
            <button
              key={`${t.provider}:${t.id}`}
              onClick={() => pick(t)}
              disabled={busy !== null}
              className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-paper disabled:opacity-50"
            >
              <BookMarked size={14} className="shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate text-[13px]">{t.label}</span>
              <span className="shrink-0 text-[11px] text-muted">{busy === t.id ? 'Pushing…' : PROVIDER_LABEL[t.provider]}</span>
            </button>
          ))}
        </div>

        {providers.includes('onedrive') && (
          <div className="border-t border-line px-5 py-3">
            <div className="mb-1.5 text-xs font-medium">Or publish into a OneDrive folder by link</div>
            <div className="flex items-center gap-2">
              <FolderInput size={13} className="shrink-0 text-muted" />
              <input
                value={folderRef}
                onChange={(e) => setFolderRef(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void pickFolderLink()}
                placeholder="Paste a folder link from OneDrive, SharePoint or Teams"
                className="w-full rounded-md border border-line bg-paper px-2 py-1 text-xs outline-none focus:border-accent"
              />
              <button
                onClick={() => void pickFolderLink()}
                disabled={!folderRef.trim() || busy !== null}
                className="shrink-0 rounded-md border border-line px-3 py-1 text-xs hover:border-accent hover:text-accent disabled:opacity-40"
              >
                {busy === 'folder' ? 'Pushing…' : 'Publish'}
              </button>
            </div>
            <p className="mt-1.5 text-[11px] text-muted">Folders shared with you and team libraries need "Shared and team folders" switched on in Settings.</p>
          </div>
        )}

        {configured && (
          <div className="border-t border-line px-5 py-3">
            <div className="mb-1.5 flex items-center gap-2 text-xs font-medium">
              <span className="flex-1">Or link to a {provider === 'onedrive' ? 'file' : 'page'} that already exists</span>
              {providers.length > 1 &&
                providers.map((p) => (
                  <button
                    key={p}
                    onClick={() => setChosen(p)}
                    className={cx('rounded-md border px-1.5 py-0.5 text-[11px]', p === provider ? 'border-accent bg-accent-soft text-accent' : 'border-line text-muted hover:border-ink/30')}
                  >
                    {PROVIDER_LABEL[p]}
                  </button>
                ))}
            </div>
            <div className="flex items-center gap-2">
              <Link2 size={13} className="shrink-0 text-muted" />
              <input
                value={ref}
                onChange={(e) => setRef(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void linkExisting()}
                placeholder={provider === 'onedrive' ? 'Paste the file link, or a path like /Documents/notes.md' : 'Paste the page URL or id'}
                className="w-full rounded-md border border-line bg-paper px-2 py-1 text-xs outline-none focus:border-accent"
              />
              <button
                onClick={() => void linkExisting()}
                disabled={!ref.trim() || busy !== null}
                className="shrink-0 rounded-md border border-line px-3 py-1 text-xs hover:border-accent hover:text-accent disabled:opacity-40"
              >
                {busy === 'link' ? 'Linking…' : 'Link'}
              </button>
            </div>
            <p className="mt-1.5 text-[11px] text-muted">Nothing is pushed until you press Update, so what is already there keeps its content until you choose.</p>
          </div>
        )}

        <div className="flex justify-end border-t border-line px-5 py-3">
          <button onClick={onClose} className="rounded-md border border-line px-3 py-1 text-xs hover:bg-paper">
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
