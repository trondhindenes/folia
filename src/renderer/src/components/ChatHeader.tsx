import { useEffect, useState } from 'react'
import { BookOpen, FileText, Info, PanelRight, ScrollText, Share2, Sparkles, Users } from 'lucide-react'
import type { BackendModelMap, Chat, ModelId } from '@ai-chat-tool/protocol'
import { EFFORT_LEVELS, MODELS, type EffortLevel } from '@ai-chat-tool/protocol'

const effortLabel = (id: EffortLevel): string => EFFORT_LEVELS.find((l) => l.id === id)?.label.toLowerCase() ?? id
import { useStore } from '../store'
import { TagEditor } from './TagEditor'
import { cx } from '../lib/format'
import { useDates } from '../lib/dates'

export function ChatHeader({ chat }: { chat: Chat }) {
  const dates = useDates()
  const topics = useStore((s) => s.topics)
  const updateChat = useStore((s) => s.updateChat)
  const summarize = useStore((s) => s.summarize)
  const summarizing = useStore((s) => s.summarizing)
  const toggleArtifactPanel = useStore((s) => s.toggleArtifactPanel)
  const artifactPanelOpen = useStore((s) => s.artifactPanelOpen)
  const artifactCount = useStore((s) => s.artifacts[chat.id]?.length ?? 0)
  const messageCount = useStore((s) => s.messages[chat.id]?.length ?? 0)
  const openTopicDialog = useStore((s) => s.openTopicDialog)
  const enterReading = useStore((s) => s.enterReading)
  const shareChat = useStore((s) => s.shareChat)
  const openShareDialog = useStore((s) => s.openShareDialog)
  const backend = useStore((s) => s.settings?.assistant.backend)

  /** With a custom endpoint the tier label alone hides which model actually answers. */
  const SLOT: Record<ModelId, keyof BackendModelMap> = {
    'claude-fable-5-2': 'fable',
    'claude-fable-5-1': 'fable',
    'claude-opus-5-5': 'opus',
    'claude-opus-5': 'opus',
    'claude-sonnet-5-5': 'sonnet',
    'claude-sonnet-5': 'sonnet',
    'claude-haiku-5-5': 'haiku',
    'claude-haiku-4-5': 'haiku'
  }
  const mapped = (id: ModelId): string => (backend?.enabled ? backend.models[SLOT[id]].trim() : '')
  const syncStatus = useStore((s) => s.syncStatus)
  const sharing = chat.sharing
  const mine = !sharing?.ownerId || sharing.ownerId === syncStatus?.user?.id
  const sharedWith = sharing?.grants.map((g) => g.label).join(', ')
  const topic = topics.find((t) => t.id === chat.topicId)
  const modelInfo = MODELS.find((m) => m.id === chat.model)
  const hasInstructions = !!topic?.systemPrompt.trim()
  const [title, setTitle] = useState(chat.title)
  const [showInfo, setShowInfo] = useState(false)
  useEffect(() => setTitle(chat.title), [chat.title])
  useEffect(() => setShowInfo(false), [chat.id])

  const info: [string, string][] = [
    ...Object.entries(chat.metadata),
    ['created', dates.dateTime(chat.createdAt)],
    ['updated', dates.dateTime(chat.updatedAt)],
    ...(chat.workingDir ? [['working dir', chat.workingDir] as [string, string]] : []),
    ['chat id', chat.id]
  ]

  return (
    <header className="border-b border-line bg-panel">
      <div className="drag flex h-[52px] items-center gap-3 px-5">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title !== chat.title && updateChat(chat.id, { title })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          className="no-drag min-w-0 flex-1 bg-transparent text-[15px] font-semibold outline-none"
        />
        <select
          value={chat.topicId ?? ''}
          onChange={(e) => updateChat(chat.id, { topicId: e.target.value || null })}
          className="no-drag rounded-md border border-line bg-paper px-2 py-1 text-xs text-muted outline-none"
        >
          <option value="">No topic</option>
          {topics.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <select
          value={chat.model}
          onChange={(e) => updateChat(chat.id, { model: e.target.value as Chat['model'] })}
          className="no-drag rounded-md border border-line bg-paper px-2 py-1 text-xs text-muted outline-none"
          title="Model"
        >
          {MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
              {mapped(m.id) && ` → ${mapped(m.id)}`}
            </option>
          ))}
        </select>
        <select
          value={modelInfo?.defaultEffort ? (chat.effort ?? '') : ''}
          onChange={(e) => updateChat(chat.id, { effort: (e.target.value || null) as EffortLevel | null })}
          disabled={!modelInfo?.defaultEffort}
          className="no-drag rounded-md border border-line bg-paper px-2 py-1 text-xs text-muted outline-none disabled:opacity-50"
          title={
            modelInfo?.defaultEffort
              ? 'Reasoning effort: how much the model thinks before answering. Higher is slower and costs more.'
              : `${modelInfo?.label ?? 'This model'} has no effort setting`
          }
        >
          <option value="">
            {modelInfo?.defaultEffort ? `Effort: default (${effortLabel(modelInfo.defaultEffort)})` : 'Effort: n/a'}
          </option>
          {modelInfo?.defaultEffort &&
            EFFORT_LEVELS.map((l) => (
              <option key={l.id} value={l.id}>
                Effort: {l.label}
              </option>
            ))}
        </select>
        <button
          onClick={() => summarize()}
          disabled={summarizing || messageCount < 2}
          className="no-drag inline-flex items-center gap-1.5 rounded-md border border-line bg-paper px-2.5 py-1 text-xs text-ink hover:border-accent hover:text-accent disabled:opacity-40 disabled:hover:border-line disabled:hover:text-ink"
          title="Generate SUMMARY.md from this chat"
        >
          <Sparkles size={13} className={cx(summarizing && 'animate-pulse')} />
          {summarizing ? 'Summarizing…' : 'Summarize'}
        </button>
        {chat.sharedAt ? (
          <button
            onClick={() => openShareDialog(chat.id)}
            className="no-drag inline-flex items-center gap-1.5 rounded-md border border-accent bg-accent-soft px-2.5 py-1 text-xs text-accent"
            title={
              (mine ? `Shared by you${sharedWith ? ` with ${sharedWith}` : ', nobody else has access yet'}` : `Shared by ${sharing?.ownerName ?? 'someone else'}`) +
              '. Click to see who has access.'
            }
          >
            <Users size={13} /> {mine ? 'Shared' : `Shared by ${sharing?.ownerName ?? '…'}`}
          </button>
        ) : (
          <span className="no-drag inline-flex">
            <button
              onClick={() => shareChat(chat.id)}
              disabled={!syncStatus?.connected}
              className="inline-flex items-center gap-1.5 rounded-l-md border border-line bg-paper px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-accent disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted"
              title={syncStatus?.connected ? 'Share this chat through the sync server' : 'Sign in to a sync server in Settings to share'}
            >
              <Share2 size={13} /> Share
            </button>
            <button
              onClick={() => openShareDialog(chat.id)}
              disabled={!syncStatus?.connected}
              className="-ml-px rounded-r-md border border-line bg-paper px-1.5 py-1 text-xs text-muted hover:border-accent hover:text-accent disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted"
              title="Choose who to share with"
            >
              …
            </button>
          </span>
        )}
        <button
          onClick={() => enterReading({ kind: 'chat' })}
          disabled={messageCount === 0}
          className="no-drag rounded-md border border-line bg-paper p-1.5 text-muted hover:border-accent hover:text-accent disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted"
          title="Reading mode (Esc to exit)"
        >
          <BookOpen size={14} />
        </button>
        <button
          onClick={toggleArtifactPanel}
          className={cx(
            'no-drag inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs',
            artifactPanelOpen ? 'border-accent bg-accent-soft text-accent' : 'border-line bg-paper text-muted hover:text-ink'
          )}
          title="Toggle artifacts"
        >
          <FileText size={13} /> {artifactCount} <PanelRight size={13} />
        </button>
      </div>
      <div className="relative flex items-start gap-2 px-5 pb-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <TagEditor tags={chat.tags} inherited={chat.inheritedTags} onChange={(tags) => updateChat(chat.id, { tags })} />
          {hasInstructions && topic && (
            <button
              onClick={() => openTopicDialog(topic.id)}
              className="inline-flex items-center gap-1 rounded-full border border-dashed border-accent/50 bg-accent-soft px-2 py-0.5 text-xs text-accent"
              title={topic.systemPrompt}
            >
              <ScrollText size={11} /> topic prompt
            </button>
          )}
        </div>
        <button
          onClick={() => setShowInfo((v) => !v)}
          className={cx('shrink-0 rounded-md p-0.5', showInfo ? 'text-accent' : 'text-muted hover:text-ink')}
          title="Chat properties"
        >
          <Info size={15} />
        </button>
        {showInfo && (
          <div className="absolute right-4 top-7 z-30 w-[420px] rounded-lg border border-line bg-panel p-3 text-xs shadow-xl">
            <div className="mb-2 font-medium">Properties</div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              {info.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-muted">{k}</dt>
                  <dd className="min-w-0 select-text break-all font-mono text-[11px]">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </header>
  )
}
