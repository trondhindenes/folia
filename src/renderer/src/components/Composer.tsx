import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, ImagePlus, Square, X } from 'lucide-react'
import type { ClaudeSessionInfo, ImageAttachment } from '@ai-chat-tool/protocol'
import { dataUrl, isImageFile, MAX_IMAGES_PER_MESSAGE, prepareImage } from '../lib/images'
import { parseCommand } from '../lib/commands'
import { CommandPopup } from './CommandPopup'
import { useStore } from '../store'
import { cx } from '../lib/format'

interface Props {
  busy: boolean
  onSend(text: string, images: ImageAttachment[]): void
  onCancel(): void
}

export function Composer({ busy, onSend, onCancel }: Props) {
  const [text, setText] = useState('')
  const [images, setImages] = useState<ImageAttachment[]>([])
  const [dragOver, setDragOver] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [active, setActive] = useState(0)
  const [count, setCount] = useState(0)
  const ref = useRef<HTMLTextAreaElement>(null)
  const enterHandler = useRef<() => boolean>(() => false)
  const importSession = useStore((s) => s.importClaudeSession)
  const setError = useStore((s) => s.setError)
  const [importing, setImporting] = useState(false)

  const parsed = parseCommand(text)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = Math.min(el.scrollHeight, 240) + 'px'
  }, [text])

  useEffect(() => setActive(0), [text])

  function submit() {
    if (busy || (!text.trim() && images.length === 0)) return
    onSend(text, images)
    setText('')
    setImages([])
  }

  async function addFiles(files: Iterable<File | Blob>, fallbackName = 'image') {
    const list = [...files].filter(isImageFile)
    if (list.length === 0) return
    try {
      const prepared: ImageAttachment[] = []
      for (const [i, f] of list.entries()) {
        const name = f instanceof File && f.name ? f.name : `${fallbackName}-${Date.now()}-${i + 1}.png`
        prepared.push(await prepareImage(f, name))
      }
      setImages((cur) => [...cur, ...prepared].slice(0, MAX_IMAGES_PER_MESSAGE))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  function onPaste(e: React.ClipboardEvent) {
    const files = [...e.clipboardData.files].filter(isImageFile)
    if (files.length === 0) return
    e.preventDefault()
    void addFiles(files, 'pasted')
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(false)
    void addFiles(e.dataTransfer.files)
  }

  async function runImport(session: ClaudeSessionInfo) {
    setImporting(true)
    try {
      await importSession(session.id)
      setText('')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setImporting(false)
    }
  }

  const registerEnter = useCallback((fn: () => boolean) => {
    enterHandler.current = fn
  }, [])
  const onCount = useCallback((n: number) => setCount(n), [])

  const canSend = !busy && (text.trim().length > 0 || images.length > 0) && !parsed

  return (
    <div
      className={cx('border-t border-line bg-panel px-6 py-4', dragOver && 'bg-accent-soft')}
      onDragOver={(e) => {
        if ([...e.dataTransfer.items].some((i) => i.kind === 'file' && i.type.startsWith('image/'))) {
          e.preventDefault()
          setDragOver(true)
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      {parsed && !importing && (
        <CommandPopup
          parsed={parsed}
          active={active}
          onActiveChange={setActive}
          onPickCommand={(name) => {
            setText(`/${name} `)
            ref.current?.focus()
          }}
          onImport={runImport}
          onCount={onCount}
          registerEnter={registerEnter}
        />
      )}
      {importing && (
        <div className="mx-auto mb-2 max-w-[760px] rounded-xl border border-line bg-paper px-3 py-2 text-xs text-muted">Importing session…</div>
      )}
      {images.length > 0 && (
        <div className="mx-auto mb-2 flex max-w-[760px] flex-wrap gap-2">
          {images.map((img, i) => (
            <div key={i} className="group relative">
              <img src={dataUrl(img)} alt={img.name} title={img.name} className="h-20 max-w-[160px] rounded-lg border border-line object-cover" />
              <button
                onClick={() => setImages((cur) => cur.filter((_, j) => j !== i))}
                className="absolute -right-1.5 -top-1.5 hidden rounded-full border border-line bg-panel p-0.5 text-muted shadow group-hover:block hover:text-red-600"
                aria-label="Remove image"
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="mx-auto flex max-w-[760px] items-end gap-2 rounded-2xl border border-line bg-paper px-4 py-2 focus-within:border-accent">
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void addFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <button
          onClick={() => fileInput.current?.click()}
          disabled={busy}
          className="mb-0.5 rounded-full p-1.5 text-muted hover:bg-black/[0.05] hover:text-ink disabled:opacity-30"
          title="Attach image (or paste / drop one)"
        >
          <ImagePlus size={16} />
        </button>
        <textarea
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (parsed) {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActive((a) => Math.min(a + 1, Math.max(count - 1, 0)))
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActive((a) => Math.max(a - 1, 0))
                return
              }
              if (e.key === 'Escape') {
                setText('')
                return
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                enterHandler.current()
                return
              }
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              submit()
            }
          }}
          rows={1}
          placeholder="Message… (Enter to send, Shift+Enter for newline, / for commands, paste images)"
          className="scroll-thin max-h-[240px] flex-1 resize-none bg-transparent py-1.5 text-[14px] leading-relaxed outline-none"
        />
        {busy ? (
          <button onClick={onCancel} className="mb-0.5 rounded-full bg-ink p-1.5 text-white" title="Stop">
            <Square size={14} fill="currentColor" />
          </button>
        ) : (
          <button
            onClick={submit}
            disabled={!canSend}
            className="mb-0.5 rounded-full bg-accent p-1.5 text-white disabled:opacity-30"
            title="Send"
          >
            <ArrowUp size={16} />
          </button>
        )}
      </div>
    </div>
  )
}
