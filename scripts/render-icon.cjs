// Renders build/icon.svg to build/icon.png (1024 px, transparent) with Electron's own
// Chromium, then builds build/icon.icns with iconutil on macOS. Run with `pnpm icon`.
const { app, BrowserWindow } = require('electron')
const { execFileSync } = require('node:child_process')
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const buildDir = join(__dirname, '..', 'build')
const SIZE = 1024

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: SIZE, height: SIZE, transparent: true, frame: false, webPreferences: { offscreen: true } })
  const svg = readFileSync(join(buildDir, 'icon.svg'), 'utf8')
  const html = `<!doctype html><html><body style="margin:0;background:transparent;width:${SIZE}px;height:${SIZE}px;overflow:hidden">${svg}</body></html>`
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  await new Promise((r) => setTimeout(r, 300))
  // Retina displays capture at 2x; normalise to the nominal size.
  const image = (await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE })).resize({ width: SIZE, height: SIZE })
  writeFileSync(join(buildDir, 'icon.png'), image.toPNG())
  console.log('wrote build/icon.png', image.getSize())

  if (process.platform === 'darwin') {
    const set = join(buildDir, 'icon.iconset')
    rmSync(set, { recursive: true, force: true })
    mkdirSync(set)
    for (const [name, px] of [['16x16', 16], ['16x16@2x', 32], ['32x32', 32], ['32x32@2x', 64], ['128x128', 128], ['128x128@2x', 256], ['256x256', 256], ['256x256@2x', 512], ['512x512', 512], ['512x512@2x', 1024]]) {
      writeFileSync(join(set, `icon_${name}.png`), image.resize({ width: px, height: px }).toPNG())
    }
    execFileSync('iconutil', ['-c', 'icns', set, '-o', join(buildDir, 'icon.icns')])
    rmSync(set, { recursive: true, force: true })
    console.log('wrote build/icon.icns')
  }
  app.quit()
})
