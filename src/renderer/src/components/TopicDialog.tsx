import { useState } from 'react'
import { Users } from 'lucide-react'
import type { Grant, Tag, Topic } from '@ai-chat-tool/protocol'
import { TagEditor } from './TagEditor'
import { PrincipalPicker } from './ShareDialog'
import { useStore } from '../store'

interface Props {
  topic?: Topic
  onClose(): void
}

export function TopicDialog({ topic, onClose }: Props) {
  const createTopic = useStore((s) => s.createTopic)
  const updateTopic = useStore((s) => s.updateTopic)
  const removeTopic = useStore((s) => s.removeTopic)
  const [name, setName] = useState(topic?.name ?? '')
  const [description, setDescription] = useState(topic?.description ?? '')
  const [systemPrompt, setSystemPrompt] = useState(topic?.systemPrompt ?? '')
  const [tags, setTags] = useState<Tag[]>(topic?.tags ?? [])
  const [shareWith, setShareWith] = useState<Grant[] | null>(topic?.defaultShareWith ?? null)
  const [pickShare, setPickShare] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const signedIn = useStore((s) => !!s.syncStatus?.user)

  async function save() {
    if (!name.trim()) return
    if (topic) await updateTopic(topic.id, { name, description, systemPrompt, defaultShareWith: shareWith, tags })
    else await createTopic({ name, description, systemPrompt, defaultShareWith: shareWith, tags })
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20" onMouseDown={onClose}>
      <div
        className="w-[560px] rounded-xl border border-line bg-panel p-5 shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="mb-4 text-base font-semibold">{topic ? 'Edit topic' : 'New topic'}</h2>
        <label className="mb-1 block text-xs font-medium text-muted">Name</label>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && save()}
          className="mb-3 w-full rounded-md border border-line px-2.5 py-1.5 outline-none focus:border-accent"
        />
        <label className="mb-1 block text-xs font-medium text-muted">Description</label>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          className="mb-3 w-full resize-none rounded-md border border-line px-2.5 py-1.5 outline-none focus:border-accent"
        />
        <label className="mb-1 block text-xs font-medium text-muted">System prompt</label>
        <textarea
          value={systemPrompt}
          onChange={(e) => setSystemPrompt(e.target.value)}
          rows={6}
          placeholder="Standing instructions for every chat in this topic, e.g. who you are, what the project is, preferred style or format."
          className="scroll-thin mb-1 w-full resize-y rounded-md border border-line px-2.5 py-1.5 font-mono text-[12px] leading-relaxed outline-none focus:border-accent"
        />
        <p className="mb-3 text-[11px] text-muted">
          Appended to the assistant's instructions on every turn of chats in this topic. Changes apply to the next message, also in existing chats.
        </p>
        <label className="mb-1 block text-xs font-medium text-muted">Tags (inherited by chats in this topic)</label>
        <div className="mb-4">
          <TagEditor tags={tags} onChange={setTags} />
        </div>
        <label className="mb-1 block text-xs font-medium text-muted">Default share with (chats in this topic)</label>
        <div className="mb-5 flex flex-wrap items-center gap-1.5">
          {shareWith === null ? (
            <span className="text-xs text-muted">Same as Settings</span>
          ) : shareWith.length === 0 ? (
            <span className="text-xs text-muted">Nobody: Share always asks</span>
          ) : (
            shareWith.map((g) => (
              <span key={g.principal.type + g.principal.id} className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2 py-0.5 text-xs">
                <Users size={11} className="text-muted" /> {g.label} <span className="text-muted">· {g.role}</span>
              </span>
            ))
          )}
          <button
            onClick={() => setPickShare(true)}
            disabled={!signedIn}
            title={signedIn ? undefined : 'Sign in to a server in Settings first'}
            className="rounded-md border border-line bg-paper px-2 py-0.5 text-xs hover:border-accent hover:text-accent disabled:opacity-40"
          >
            {shareWith === null ? 'Override…' : 'Change…'}
          </button>
          {shareWith !== null && (
            <button onClick={() => setShareWith(null)} className="text-xs text-muted hover:text-ink">
              Use Settings default
            </button>
          )}
        </div>
        {pickShare && (
          <PrincipalPicker
            title={`Default share with for “${name.trim() || 'this topic'}”`}
            initial={shareWith ?? []}
            confirmLabel="Use for this topic"
            allowEmpty
            onClose={() => setPickShare(false)}
            onConfirm={(grants) => {
              setShareWith(grants)
              setPickShare(false)
            }}
          />
        )}
        <div className="flex items-center justify-between">
          <div>
            {topic &&
              (confirmDelete ? (
                <button
                  onClick={async () => {
                    await removeTopic(topic.id)
                    onClose()
                  }}
                  className="text-xs text-red-600 hover:underline"
                >
                  Confirm delete (chats are kept)
                </button>
              ) : (
                <button onClick={() => setConfirmDelete(true)} className="text-xs text-muted hover:text-red-600">
                  Delete topic
                </button>
              ))}
          </div>
          <div className="flex gap-2">
            <button onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-muted hover:bg-paper">
              Cancel
            </button>
            <button
              onClick={save}
              disabled={!name.trim()}
              className="rounded-md bg-ink px-3 py-1.5 text-sm text-white disabled:opacity-40"
            >
              {topic ? 'Save' : 'Create'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
