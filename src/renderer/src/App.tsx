import { useEffect } from 'react'
import { X } from 'lucide-react'
import { useStore } from './store'
import { Sidebar } from './components/Sidebar'
import { ChatView } from './components/ChatView'
import { ArtifactPanel } from './components/ArtifactPanel'
import { SettingsPage } from './components/SettingsPage'
import { SearchOverlay } from './components/SearchOverlay'
import { ReadingView } from './components/ReadingView'
import { ShareDialog } from './components/ShareDialog'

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
  const notice = useStore((s) => s.notice)
  const setNotice = useStore((s) => s.setNotice)
  const shareDialog = useStore((s) => s.shareDialog)
  const openShareDialog = useStore((s) => s.openShareDialog)

  useEffect(() => {
    void init()
  }, [init])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && useStore.getState().readingMode) {
        e.preventDefault()
        exitReading()
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (useStore.getState().searchOpen) closeSearch()
        else openSearch()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openSearch, closeSearch, exitReading])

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
      {searchOpen && <SearchOverlay />}
      {shareDialog && <ShareDialog key={shareDialog} chatId={shareDialog} onClose={() => openShareDialog(null)} />}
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
