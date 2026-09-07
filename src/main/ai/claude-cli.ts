// Finds the Claude Code CLI installed on this machine. The app does not bundle one:
// the SDK drives whatever `claude` the person already uses, so the login and updates
// are theirs. Lookup order: the path from settings, the native installer location,
// the usual package-manager bin directories, then PATH.
import { execFile } from 'node:child_process'
import { accessSync, constants, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { ClaudeCliInfo } from '@ai-chat-tool/protocol'

const exe = process.platform === 'win32' ? 'claude.exe' : 'claude'

function candidates(): string[] {
  const home = homedir()
  const fixed =
    process.platform === 'win32'
      ? [join(home, '.local', 'bin', exe), join(process.env.LOCALAPPDATA ?? '', 'Programs', 'claude', exe)]
      : [join(home, '.local', 'bin', exe), join(home, '.claude', 'local', exe), '/opt/homebrew/bin/claude', '/usr/local/bin/claude', join(home, '.npm-global', 'bin', 'claude')]
  const onPath = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, exe))
  return [...fixed, ...onPath]
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** The CLI version the installed SDK was built and tested with, from the manifest next to its entry module. */
export function sdkCliVersion(): string {
  try {
    // The package's exports map hides package.json, so resolve the entry module and look beside it.
    const entry = createRequire(__filename).resolve('@anthropic-ai/claude-agent-sdk')
    const manifest = JSON.parse(readFileSync(join(dirname(entry), 'manifest.json'), 'utf8')) as { version?: string }
    return manifest.version ?? ''
  } catch {
    return ''
  }
}

async function versionOf(path: string): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)(path, ['--version'], { timeout: 10_000 })
    return stdout.trim().split(/\s+/)[0] ?? ''
  } catch {
    return ''
  }
}

/** Numeric compare of dotted versions; 0 when equal or unparseable. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (Number.isNaN(d)) return 0
    if (d !== 0) return d
  }
  return 0
}

/** Locates the CLI. `override` is the path from settings; empty means search. Cached per path until the app restarts. */
export class ClaudeCli {
  private cache = new Map<string, Promise<ClaudeCliInfo>>()

  info(override: string): Promise<ClaudeCliInfo> {
    const key = override.trim()
    let cached = this.cache.get(key)
    if (!cached) {
      cached = this.locate(key)
      this.cache.set(key, cached)
    }
    return cached
  }

  /** Forget cached lookups, e.g. after the person installs the CLI. */
  reset(): void {
    this.cache.clear()
  }

  /** The executable path for the SDK, or throws with instructions. */
  async path(override: string): Promise<string> {
    const found = await this.info(override)
    if (!found.path) throw new Error(found.problem ?? 'Claude Code is not installed')
    return found.path
  }

  private async locate(override: string): Promise<ClaudeCliInfo> {
    const wanted = sdkCliVersion()
    if (override) {
      if (!executable(override)) return { path: '', version: '', sdkVersion: wanted, source: 'settings', problem: `Claude Code executable not found at ${override} (Settings → Assistant).` }
      return this.describe(override, 'settings', wanted)
    }
    const path = candidates().find(executable)
    if (!path) {
      return {
        path: '',
        version: '',
        sdkVersion: wanted,
        source: 'search',
        problem: 'Claude Code is not installed. Install it from https://claude.com/claude-code, sign in once with `claude`, then try again. If it lives somewhere unusual, set the path in Settings → Assistant.'
      }
    }
    return this.describe(path, 'search', wanted)
  }

  private async describe(path: string, source: ClaudeCliInfo['source'], sdkVersion: string): Promise<ClaudeCliInfo> {
    const version = await versionOf(path)
    const problem = !version
      ? `${path} did not report a version; is it the Claude Code CLI?`
      : sdkVersion && compareVersions(version, sdkVersion) < 0
        ? `Claude Code ${version} is older than the ${sdkVersion} this app was built against. Run \`claude update\` if replies fail.`
        : null
    return { path, version, sdkVersion, source, problem }
  }
}
