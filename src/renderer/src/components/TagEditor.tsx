import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { parseTag, type Tag } from '@ai-chat-tool/protocol'

interface Props {
  tags: Tag[]
  inherited?: Tag[]
  onChange(tags: Tag[]): void
  compact?: boolean
}

export function TagChip({ tag, inherited, onRemove }: { tag: Tag; inherited?: boolean; onRemove?: () => void }) {
  return (
    <span
      className={
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ' +
        (inherited ? 'border-dashed border-line text-muted' : 'border-line bg-panel text-ink')
      }
      title={inherited ? 'Inherited from topic' : undefined}
    >
      <span className="font-medium">{tag.key}</span>
      {tag.value && <span className="text-muted">= {tag.value}</span>}
      {onRemove && (
        <button onClick={onRemove} className="ml-0.5 text-muted hover:text-ink" aria-label="Remove tag">
          <X size={11} />
        </button>
      )}
    </span>
  )
}

export function TagEditor({ tags, inherited = [], onChange }: Props) {
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')

  function commit() {
    const tag = parseTag(draft)
    setDraft('')
    setAdding(false)
    if (!tag) return
    onChange([...tags.filter((t) => t.key !== tag.key), tag])
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {inherited
        .filter((t) => !tags.some((own) => own.key === t.key))
        .map((t) => <TagChip key={'i-' + t.key} tag={t} inherited />)}
      {tags.map((t) => (
        <TagChip key={t.key} tag={t} onRemove={() => onChange(tags.filter((x) => x.key !== t.key))} />
      ))}
      {adding ? (
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit()
            if (e.key === 'Escape') {
              setDraft('')
              setAdding(false)
            }
          }}
          placeholder="keyword"
          title="A keyword, or key=value for structured tags"
          className="w-28 rounded-full border border-line bg-panel px-2 py-0.5 text-xs outline-none focus:border-accent"
        />
      ) : (
        <button
          onClick={() => setAdding(true)}
          className="inline-flex items-center gap-0.5 rounded-full border border-dashed border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent"
        >
          <Plus size={11} /> tag
        </button>
      )}
    </div>
  )
}
