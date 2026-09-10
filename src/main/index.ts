import { app, BrowserWindow, clipboard, Menu, net, protocol, shell } from 'electron'
import { existsSync, renameSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerIpc, type IpcHandle } from './ipc'
import { attachmentsDir } from './storage/paths'
import { openDb } from './db'
import { interruptStreaming } from './repos/messages'
import { SettingsStore } from './settings'
import { SearchService } from './search/service'
import { SyncService } from './sync/service'

const APP_NAME = 'Folia'

// Keep a stable data directory regardless of the display name or dev/packaged mode.
app.setName(APP_NAME)
// AI_CHAT_DATA_DIR lets a second instance run with its own data (handy for testing sharing).
app.setPath('userData', process.env['AI_CHAT_DATA_DIR'] || defaultUserData())

/** The app was called "AI Chat Tool" before it became Folia; move that data directory once, before anything opens it. */
function defaultUserData(): string {
  const appData = app.getPath('appData')
  const current = join(appData, 'folia')
  const legacy = join(appData, 'ai-chat-tool')
  if (!existsSync(current) && existsSync(legacy)) {
    renameSync(legacy, current)
    console.log(`[app] moved data directory from ${legacy} to ${current}`)
  }
  return current
}

// attachment://<chatId>/<file> serves images stored with messages.
protocol.registerSchemesAsPrivileged([{ scheme: 'attachment', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

let win: BrowserWindow | null = null
let search: SearchService | null = null
let sync: SyncService | null = null
let ipc: IpcHandle | null = null
let quitting = false

/** http(s) or mailto, and not the dev server that hosts the renderer itself. */
function isWebUrl(url: string): boolean {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev && url.startsWith(dev)) return false
  return /^(https?:|mailto:)/i.test(url)
}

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
  // Web links open in the default browser, never inside the app: target=_blank goes
  // through the window-open handler, a plain click through will-navigate.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!isWebUrl(url)) return
    event.preventDefault()
    void shell.openExternal(url)
  })
  // Right-click on a web link: copy or open it.
  win.webContents.on('context-menu', (_event, params) => {
    const url = params.linkURL
    if (!url || !isWebUrl(url)) return
    Menu.buildFromTemplate([
      { label: 'Copy Link', click: () => clipboard.writeText(url) },
      { label: 'Open in Browser', click: () => void shell.openExternal(url) }
    ]).popup({ window: win ?? undefined })
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  // Packaged builds carry the icon in the bundle; in development show it in the Dock too.
  if (!app.isPackaged && process.platform === 'darwin') app.dock?.setIcon(join(__dirname, '../../build/icon.png'))
  protocol.handle('attachment', (request) => {
    const url = new URL(request.url)
    const chatId = url.hostname
    const file = basename(decodeURIComponent(url.pathname))
    if (!/^[0-9a-f-]{36}$/i.test(chatId) || !file) return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(join(attachmentsDir(chatId), file)).toString())
  })

  const settings = new SettingsStore()
  const db = openDb()
  // A crash or a force-quit can leave a reply marked 'streaming' with no turn behind it; that
  // chat would look busy forever. Nothing can be resumed, so end them before the UI loads.
  const stuck = interruptStreaming(db)
  if (stuck.length) console.log(`[app] ended ${stuck.length} reply(s) left streaming by a previous run`)
  search = new SearchService(db, settings, (status) => win?.webContents.send('search:status', { status }))
  sync = new SyncService(db, settings, search, (event, payload) => win?.webContents.send(event, payload))
  ipc = registerIpc({ getWindow: () => win, settings, search, sync })
  sync.apply()
  createWindow()
  // Typesense starts in the background; the UI follows along via search:status events.
  void search.apply()
})

app.on('will-quit', (e) => {
  if (quitting || !search) return
  quitting = true
  e.preventDefault()
  // End the in-flight turns first: telling viewers the reply was interrupted needs the sync
  // client, so it closes only once that is done. Quit when search has stopped too.
  const turns = (ipc?.shutdown() ?? Promise.resolve()).then(() => sync?.stop())
  void Promise.all([turns, search.stop()]).finally(() => app.quit())
})

// Quit when the last window closes, also on macOS. This is a single-window
// app and there is nothing useful to do while hidden in the Dock.
app.on('window-all-closed', () => {
  app.quit()
})
