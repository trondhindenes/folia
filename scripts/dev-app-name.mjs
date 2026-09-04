// In development Electron runs from node_modules/electron/dist/Electron.app, so macOS shows
// "Electron" in the menu bar and Dock. Patch that bundle's Info.plist to use our product name.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

if (process.platform !== 'darwin') process.exit(0)

const { productName } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const electronDir = dirname(createRequire(import.meta.url).resolve('electron/package.json'))
const plist = join(electronDir, 'dist', 'Electron.app', 'Contents', 'Info.plist')
if (!existsSync(plist)) process.exit(0)

const current = execFileSync('plutil', ['-extract', 'CFBundleName', 'raw', '-o', '-', plist]).toString().trim()
if (current === productName) process.exit(0)

for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
  execFileSync('plutil', ['-replace', key, '-string', productName, plist])
}
console.log(`Renamed dev Electron bundle to "${productName}"`)
