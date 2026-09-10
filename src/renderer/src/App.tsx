import { useEffect } from 'react'
import { X } from 'lucide-react'
import { useStore } from './store'
import { isTypingKey, matchesKey } from './lib/keys'
import { Sidebar } from './components/Sidebar'
import { ChatView } from './components/ChatView'
import { ArtifactPanel } from './components/ArtifactPanel'
import { SettingsPage } from './components/SettingsPage'
import { SearchOverlay } from './components/SearchOverlay'
import { ReadingView } from './components/ReadingView'
import { FindBar } from './components/FindBar'
import { ShareDialog } from './components/ShareDialog'
import { ReferencePicker } from './components/ReferencePicker'

function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
}

export default function App() {
  const init = useStore((s) => s.init)
  const ready = useStore((s) => s.ready)
  const error = useStore((s) => s.error)
  const setError = useStore((s) => s.setError)
  const panelOpen = useStore((s) => s.artifactPanelOpen)
  const view = useStore((s) => s.view)
  const searchOpen = useStore((s) => s.searchOpen)
  const openSearch = useStore((s) => s.openSearch)
  const closeSearch = useStore((s) => s.closeSearch)
  const readingMode = useStore((s) => s.readingMode)
  const exitReading = useStore((s) => s.exitReading)
  const findOpen = useStore((s) => s.findOpen)
  const openFind = useStore((s) => s.openFind)
  const closeFind = useStore((s) => s.closeFind)
  const notice = useStore((s) => s.notice)
  const setNotice = useStore((s) => s.setNotice)
  const shareDialog = useStore((s) => s.shareDialog)
  const openShareDialog = useStore((s) => s.openShareDialog)
  const referencePicker = useStore((s) => s.referencePicker)
  const openReferencePicker = useStore((s) => s.openReferencePicker)

  useEffect(() => {
    void init()
  }, [init])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const state = useStore.getState()
      const toggle = state.settings?.reading.toggleKey ?? ''
      if (toggle && matchesKey(e, toggle) && state.view === 'chat' && !(isTypingKey(toggle) && isEditable(e.target))) {
        e.preventDefault()
        if (state.readingMode) exitReading()
        else if (state.selectedChatId && (state.messages[state.selectedChatId]?.length ?? 0) > 0) state.enterReading({ kind: 'chat' })
        return
      }
      // Find on this page uses the OS convention: Cmd-F on macOS, Ctrl-F elsewhere.
      const findKey = window.platform === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (findKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f' && state.view === 'chat') {
        e.preventDefault()
        openFind()
        return
      }
      if (e.key === 'Escape' && state.findOpen) {
        e.preventDefault()
        closeFind()
        return
      }
      if (e.key === 'Escape' && state.readingMode) {
        e.preventDefault()
        exitReading()
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (state.searchOpen) closeSearch()
        else openSearch()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openSearch, closeSearch, exitReading, openFind, closeFind])

  if (!ready) return <div className="drag h-full" />

  return (
    <div className="flex h-full">
      <Sidebar />
      {view === 'settings' ? (
        <SettingsPage />
      ) : (
        <>
          <ChatView />
          {panelOpen && <ArtifactPanel />}
        </>
      )}
      {readingMode && <ReadingView />}
      {findOpen && view === 'chat' && <FindBar />}
      {searchOpen && <SearchOverlay />}
      {shareDialog && <ShareDialog key={shareDialog} chatId={shareDialog} onClose={() => openShareDialog(null)} />}
      {referencePicker && (
        <ReferencePicker key={referencePicker} chatId={referencePicker} onClose={() => openReferencePicker(null)} />
      )}
      {notice && !error && (
        <div className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-line bg-panel px-4 py-2 text-sm shadow-lg">
          <span>{notice.text}</span>
          {notice.action && (
            <button onClick={notice.action.run} className="font-medium text-accent hover:underline">
              {notice.action.label}
            </button>
          )}
          <button onClick={() => setNotice(null)} aria-label="Dismiss" className="text-muted hover:text-ink">
            <X size={14} />
          </button>
        </div>
      )}
      {error && (
        <div className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700 shadow-lg">
          <span>{error}</span>
          <button onClick={() => setError(null)} aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  )
}
