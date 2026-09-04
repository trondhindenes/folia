import { app, BrowserWindow, net, protocol, shell } from 'electron'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerIpc } from './ipc'
import { attachmentsDir } from './storage/paths'
import { openDb } from './db'
import { SettingsStore } from './settings'
import { SearchService } from './search/service'
import { SyncService } from './sync/service'

const APP_NAME = 'AI Chat Tool'

// Keep a stable data directory regardless of the display name or dev/packaged mode.
app.setName(APP_NAME)
// AI_CHAT_DATA_DIR lets a second instance run with its own data (handy for testing sharing).
app.setPath('userData', process.env['AI_CHAT_DATA_DIR'] || join(app.getPath('appData'), 'ai-chat-tool'))

// attachment://<chatId>/<file> serves images stored with messages.
protocol.registerSchemesAsPrivileged([{ scheme: 'attachment', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

let win: BrowserWindow | null = null
let search: SearchService | null = null
let sync: SyncService | null = null
let quitting = false

function createWindow(): void {
  win = new BrowserWindow({
    title: APP_NAME,
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    show: false,
    // Frameless with inset traffic lights on macOS; the normal system frame elsewhere.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } } : {}),
    backgroundColor: '#f7f7f5',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true
    }
  })

  win.on('ready-to-show', () => win?.show())
  win.on('closed', () => (win = null))
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  protocol.handle('attachment', (request) => {
    const url = new URL(request.url)
    const chatId = url.hostname
    const file = basename(decodeURIComponent(url.pathname))
    if (!/^[0-9a-f-]{36}$/i.test(chatId) || !file) return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(join(attachmentsDir(chatId), file)).toString())
  })

  const settings = new SettingsStore()
  const db = openDb()
  search = new SearchService(db, settings, (status) => win?.webContents.send('search:status', { status }))
  sync = new SyncService(db, settings, search, (event, payload) => win?.webContents.send(event, payload))
  registerIpc({ getWindow: () => win, settings, search, sync })
  sync.apply()
  createWindow()
  // Typesense starts in the background; the UI follows along via search:status events.
  void search.apply()
})

app.on('will-quit', (e) => {
  if (quitting || !search) return
  quitting = true
  e.preventDefault()
  sync?.stop()
  void search.stop().finally(() => app.quit())
})

// Quit when the last window closes, also on macOS. This is a single-window
// app and there is nothing useful to do while hidden in the Dock.
app.on('window-all-closed', () => {
  app.quit()
})
