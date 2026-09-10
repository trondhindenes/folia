// Installs the packaged macOS bundle into the Applications folder.
//   pnpm install-mac              build, then install
//   pnpm install-mac --no-build   install whatever `pnpm package:dir` last left in dist/
// Unsigned builds install fine locally: copying never sets the quarantine flag.
import { execFileSync, spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const build = !process.argv.includes('--no-build')

function fail(msg) {
  console.error(msg)
  process.exit(1)
}

if (process.platform !== 'darwin') fail('install-mac only runs on macOS.')

const { productName } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const appId = /^appId:\s*(\S+)/m.exec(readFileSync(join(root, 'electron-builder.yml'), 'utf8'))?.[1]
if (!appId) fail('Could not read appId from electron-builder.yml.')

const bundleId = (app) => {
  try {
    return execFileSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')])
      .toString()
      .trim()
  } catch {
    return null
  }
}

if (build) {
  const res = spawnSync('pnpm', ['package:dir'], { cwd: root, stdio: 'inherit' })
  if (res.status !== 0) fail('Build failed; nothing was installed.')
}

// electron-builder names the unpacked directory after the arch: mac-arm64, mac-x64, or plain mac.
const source = [`mac-${process.arch}`, 'mac', 'mac-arm64', 'mac-x64']
  .map((dir) => join(root, 'dist', dir, `${productName}.app`))
  .find((app) => existsSync(app))
if (!source) fail(`No ${productName}.app in dist/. Run \`pnpm package:dir\` first.`)
if (bundleId(source) !== appId) fail(`${source} is not ${appId}; refusing to install it.`)

// Replacing a bundle that is running leaves the running copy broken.
if (spawnSync('pgrep', ['-x', productName]).status === 0) fail(`${productName} is running. Quit it and run this again.`)

const canWrite = (dir) => {
  try {
    accessSync(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}
const dir = canWrite('/Applications') ? '/Applications' : join(homedir(), 'Applications')
mkdirSync(dir, { recursive: true })
const dest = join(dir, `${productName}.app`)

if (existsSync(dest)) {
  if (!statSync(dest).isDirectory() || bundleId(dest) !== appId) fail(`${dest} exists and is not ${appId}; remove it yourself first.`)
  rmSync(dest, { recursive: true, force: true })
}

execFileSync('ditto', [source, dest])
console.log(`Installed ${productName} to ${dest}`)
