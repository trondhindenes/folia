import { useMemo, useState } from 'react'
import { Archive, ArchiveRestore, ChevronDown, ChevronRight, FolderPlus, MessageSquarePlus, Search, Settings, Settings2, Trash2, Users } from 'lucide-react'
import { tagLabel, type Chat, type Topic } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { cx } from '../lib/format'
import { useDates } from '../lib/dates'
import { clampSidebarWidth, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_WIDTH_KEY } from '../lib/layout'
import { useResizable } from '../lib/resizable'
import { ResizeHandle } from './ResizeHandle'
import { TopicDialog } from './TopicDialog'

/** Which topics the sidebar lists. Archived ones are out of the way unless asked for. */
type TopicView = 'open' | 'archived' | 'all'
const TOPIC_VIEW_KEY = 'sidebarTopicView'
const TOPIC_VIEWS: { id: TopicView; label: string; title: string }[] = [
  { id: 'open', label: 'Open', title: 'Topics that are not archived' },
  { id: 'archived', label: 'Archived', title: 'Only archived topics' },
  { id: 'all', label: 'All', title: 'Open and archived topics' }
]

function readTopicView(): TopicView {
  try {
    const v = localStorage.getItem(TOPIC_VIEW_KEY)
    return v === 'archived' || v === 'all' ? v : 'open'
  } catch {
    return 'open'
  }
}

export function Sidebar() {
  const { relativeTime } = useDates()
  const topics = useStore((s) => s.topics)
  const chats = useStore((s) => s.chats)
  const selectedChatId = useStore((s) => s.selectedChatId)
  const selectChat = useStore((s) => s.selectChat)
  const newChat = useStore((s) => s.newChat)
  const removeChat = useStore((s) => s.removeChat)
  const setView = useStore((s) => s.setView)
  const view = useStore((s) => s.view)
  const openSearch = useStore((s) => s.openSearch)
  const searchStatus = useStore((s) => s.searchStatus)
  const [filter, setFilter] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const updateTopic = useStore((s) => s.updateTopic)
  const [topicView, setTopicViewState] = useState<TopicView>(readTopicView)
  const setTopicView = (v: TopicView) => {
    setTopicViewState(v)
    try {
      localStorage.setItem(TOPIC_VIEW_KEY, v)
    } catch {
      // The choice is a convenience; a blocked localStorage is not worth reporting.
    }
  }
  const topicDialog = useStore((s) => s.topicDialog)
  const openTopicDialog = useStore((s) => s.openTopicDialog)
  const me = useStore((s) => s.syncStatus?.user?.id)
  const width = useStore((s) => s.sidebarWidth)
  const setWidth = useStore((s) => s.setSidebarWidth)
  // The artifact panel keeps its own width; the sidebar may only take what is left over.
  const panelWidth = useStore((s) => (s.artifactPanelOpen && s.view === 'chat' ? s.artifactPanelWidth : 0))
  const { dragging, startDrag, reset } = useResizable({
    width,
    setWidth,
    clamp: (w) => clampSidebarWidth(w, panelWidth),
    defaultWidth: SIDEBAR_DEFAULT_WIDTH,
    edge: 'right',
    storageKey: SIDEBAR_WIDTH_KEY
  })

  // With nothing archived there is nothing to choose between, so the switch is not shown and
  // a remembered "Archived" must not leave the sidebar empty.
  const anyArchived = topics.some((t) => t.archivedAt)
  const mode: TopicView = anyArchived ? topicView : 'open'
  const shownTopics = useMemo(
    () => topics.filter((t) => (mode === 'all' ? true : mode === 'archived' ? !!t.archivedAt : !t.archivedAt)),
    [topics, mode]
  )
  // Chats outside any topic, and chats shared by others, cannot be archived: they belong to "open".
  const showLoose = mode !== 'archived'

  const q = filter.trim().toLowerCase()
  const isFromOthers = (c: Chat) => !!c.sharedAt && !!c.sharing?.ownerId && c.sharing.ownerId !== me
  // The filter narrows what the view shows; it never reaches into topics the view has hidden.
  const visible = useMemo(() => {
    const shownIds = new Set(shownTopics.map((t) => t.id))
    const known = new Set(topics.map((t) => t.id))
    return chats.filter((c) => {
      // Chats from others are listed under "Shared with me" whatever topic they are filed in.
      const loose = isFromOthers(c) || c.topicId === null || !known.has(c.topicId)
      if (loose ? !showLoose : !shownIds.has(c.topicId!)) return false
      if (!q) return true
      const tagText = [...c.tags, ...c.inheritedTags].map(tagLabel).join(' ')
      return c.title.toLowerCase().includes(q) || tagText.toLowerCase().includes(q)
    })
  }, [chats, q, shownTopics, topics, showLoose, me])
  const fromOthers = useMemo(() => visible.filter(isFromOthers), [visible, me])
  const byTopic = useMemo(() => {
    const m = new Map<string | null, Chat[]>()
    for (const c of visible) {
      if (isFromOthers(c)) continue
      const list = m.get(c.topicId) ?? []
      list.push(c)
      m.set(c.topicId, list)
    }
    return m
  }, [visible, me])

  function ChatRow({ chat }: { chat: Chat }) {
    const active = chat.id === selectedChatId
    return (
      <div
        onClick={() => selectChat(chat.id)}
        className={cx(
          'group flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[13px]',
          active ? 'bg-panel shadow-sm' : 'hover:bg-black/[0.04]'
        )}
      >
        {chat.sharedAt && (
          <span className="flex shrink-0" title={isFromOthers(chat) ? `Shared by ${chat.sharing?.ownerName ?? 'someone else'}` : 'Shared with others'}>
            <Users size={12} className="text-accent" />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate" title={isFromOthers(chat) ? `Shared by ${chat.sharing?.ownerName ?? 'someone else'}` : undefined}>
          {chat.title}
        </span>
        {isFromOthers(chat) && chat.sharing?.ownerName && <span className="max-w-[72px] truncate text-[10px] text-muted group-hover:hidden">{chat.sharing.ownerName}</span>}
        <span className="text-[11px] text-muted group-hover:hidden">{relativeTime(chat.updatedAt)}</span>
        <button
          onClick={(e) => {
            e.stopPropagation()
            if (confirm(`Delete "${chat.title}" and its artifacts?`)) void removeChat(chat.id)
          }}
          className="hidden text-muted hover:text-red-600 group-hover:block"
          aria-label="Delete chat"
        >
          <Trash2 size={13} />
        </button>
      </div>
    )
  }

  function Section({ topic, list }: { topic: Topic | null; list: Chat[] }) {
    const key = topic?.id ?? '__none'
    const isCollapsed = !!collapsed[key]
    return (
      <div className="mb-2">
        <div className="group flex items-center gap-1 px-1 py-1 text-xs font-medium uppercase tracking-wide text-muted">
          <button onClick={() => setCollapsed((c) => ({ ...c, [key]: !isCollapsed }))} className="flex items-center gap-1">
            {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            <span className="truncate">{topic ? topic.name : 'No topic'}</span>
          </button>
          {topic?.archivedAt && (
            <span className="flex shrink-0" title="Archived">
              <Archive size={11} className="text-muted/70" />
            </span>
          )}
          <span className="ml-1 text-[10px] text-muted/70">{list.length}</span>
          <span className="flex-1" />
          {/* Faded rather than hidden, so the row never changes shape under the pointer. */}
          {topic && (
            <button
              onClick={() => void updateTopic(topic.id, { archived: !topic.archivedAt })}
              className="text-muted opacity-0 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
              title={topic.archivedAt ? 'Restore this topic to the open list' : 'Archive this topic: hide it and its chats from the sidebar'}
            >
              {topic.archivedAt ? <ArchiveRestore size={13} /> : <Archive size={13} />}
            </button>
          )}
          {topic && (
            <button
              onClick={() => openTopicDialog(topic.id)}
              className="text-muted opacity-0 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
              title="Topic settings"
            >
              <Settings2 size={13} />
            </button>
          )}
          <button
            onClick={() => newChat(topic?.id ?? null)}
            className="text-muted opacity-0 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
            title="New chat here"
          >
            <MessageSquarePlus size={13} />
          </button>
        </div>
        {!isCollapsed && (
          <div className="space-y-0.5">
            {list.map((c) => <ChatRow key={c.id} chat={c} />)}
            {list.length === 0 && <div className="px-2 py-1 text-xs text-muted/70">Empty</div>}
          </div>
        )}
      </div>
    )
  }

  return (
    <aside
      style={{ width }}
      className={cx('relative flex h-full shrink-0 flex-col border-r border-line bg-paper', dragging && 'select-none')}
    >
      <ResizeHandle edge="right" dragging={dragging} onStart={startDrag} onReset={reset} />
      <div className={cx('drag flex h-[52px] shrink-0 items-end px-3 pb-2', window.platform === 'darwin' && 'pl-[84px]')}>
        <span className="text-xs font-semibold tracking-wide text-muted">CHATS</span>
      </div>
      <div className="no-drag flex items-center gap-1 px-3 pb-2">
        <div className="flex flex-1 items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-1">
          <Search size={13} className="text-muted" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter by title or tag"
            className="w-full bg-transparent text-xs outline-none"
          />
        </div>
        <button onClick={() => newChat()} className="rounded-md p-1.5 text-muted hover:bg-black/[0.05] hover:text-ink" title="New chat">
          <MessageSquarePlus size={16} />
        </button>
        <button onClick={() => openTopicDialog('new')} className="rounded-md p-1.5 text-muted hover:bg-black/[0.05] hover:text-ink" title="New topic">
          <FolderPlus size={16} />
        </button>
      </div>
      {anyArchived && (
        <div className="no-drag px-3 pb-2">
          <div className="flex rounded-md border border-line bg-panel p-0.5 text-[11px]">
            {TOPIC_VIEWS.map((v) => (
              <button
                key={v.id}
                onClick={() => setTopicView(v.id)}
                title={v.title}
                className={cx('flex-1 rounded px-2 py-0.5', mode === v.id ? 'bg-ink text-white' : 'text-muted hover:text-ink')}
              >
                {v.label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="scroll-thin no-drag flex-1 overflow-y-auto px-2 pb-3">
        {fromOthers.length > 0 && (
          <div className="mb-2">
            <div className="flex items-center gap-1 px-1 py-1 text-xs font-medium uppercase tracking-wide text-muted">
              <button onClick={() => setCollapsed((c) => ({ ...c, __shared: !c.__shared }))} className="flex items-center gap-1">
                {collapsed.__shared ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                <span>Shared with me</span>
              </button>
              <span className="ml-1 text-[10px] text-muted/70">{fromOthers.length}</span>
            </div>
            {!collapsed.__shared && <div className="space-y-0.5">{fromOthers.map((c) => <ChatRow key={c.id} chat={c} />)}</div>}
          </div>
        )}
        {shownTopics.map((t) => <Section key={t.id} topic={t} list={byTopic.get(t.id) ?? []} />)}
        {showLoose && <Section topic={null} list={byTopic.get(null) ?? []} />}
        {mode === 'archived' && shownTopics.length === 0 && <div className="px-2 py-1 text-xs text-muted/70">No archived topics.</div>}
      </div>
      <div className="no-drag flex items-center gap-1 border-t border-line px-3 py-2">
        <button
          onClick={openSearch}
          className="flex flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted hover:bg-black/[0.05] hover:text-ink"
          title="Search chats and artifacts"
        >
          <Search size={14} />
          <span className="flex-1 text-left">Search</span>
          <span className={cx('h-1.5 w-1.5 rounded-full', searchStatus?.server === 'running' ? 'bg-emerald-500' : 'bg-line')} />
          <kbd className="rounded border border-line px-1 text-[10px]">⌘K</kbd>
        </button>
        <button
          onClick={() => setView(view === 'settings' ? 'chat' : 'settings')}
          className={cx('rounded-md p-1.5 hover:bg-black/[0.05]', view === 'settings' ? 'text-accent' : 'text-muted hover:text-ink')}
          title="Settings"
        >
          <Settings size={16} />
        </button>
      </div>
      {topicDialog !== null && (
        <TopicDialog
          key={topicDialog}
          topic={topicDialog === 'new' ? undefined : topics.find((t) => t.id === topicDialog)}
          onClose={() => openTopicDialog(null)}
        />
      )}
    </aside>
  )
}
