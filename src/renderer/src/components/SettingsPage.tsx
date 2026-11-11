import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, Download, LogIn, LogOut, RefreshCw, Users } from 'lucide-react'
import { PrincipalPicker } from './ShareDialog'
import { AdminPanel } from './AdminPanel'
import type { BackendModelMap, BackendProbe, ClaudeCliInfo, ClockFormat, DateFormat, DeviceCodePrompt, PublishCheck, SearchServerState } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { cx, formatDateTime } from '../lib/format'
import { describeKey } from '../lib/keys'

const STATE_LABEL: Record<SearchServerState, string> = {
  disabled: 'Disabled',
  'not-installed': 'Binary not installed',
  stopped: 'Stopped',
  starting: 'Starting…',
  running: 'Running',
  error: 'Error'
}

const STATE_COLOR: Record<SearchServerState, string> = {
  disabled: 'bg-gray-300',
  'not-installed': 'bg-amber-400',
  stopped: 'bg-gray-400',
  starting: 'bg-amber-400 animate-pulse',
  running: 'bg-emerald-500',
  error: 'bg-red-500'
}

export function SettingsPage() {
  const settings = useStore((s) => s.settings)
  const status = useStore((s) => s.searchStatus)
  const sync = useStore((s) => s.syncStatus)
  const updateSettings = useStore((s) => s.updateSettings)
  const setView = useStore((s) => s.setView)
  const setError = useStore((s) => s.setError)
  const [port, setPort] = useState(String(settings?.search.port ?? 8108))
  const [serverUrl, setServerUrl] = useState(settings?.server.url ?? '')
  const [busy, setBusy] = useState<'download' | 'reindex' | null>(null)
  const [editDefaults, setEditDefaults] = useState(false)
  const [claudePath, setClaudePath] = useState(settings?.assistant.claudePath ?? '')
  const [cli, setCli] = useState<ClaudeCliInfo | null>(null)

  useEffect(() => setClaudePath(settings?.assistant.claudePath ?? ''), [settings?.assistant.claudePath])
  useEffect(() => {
    let alive = true
    setCli(null)
    void window.api.app.claudeCli().then((info) => alive && setCli(info))
    return () => {
      alive = false
    }
  }, [settings?.assistant.claudePath])

  useEffect(() => setPort(String(settings?.search.port ?? 8108)), [settings?.search.port])
  useEffect(() => setServerUrl(settings?.server.url ?? ''), [settings?.server.url])

  if (!settings || !status) return null
  const s = settings.search

  async function auth(fn: () => Promise<unknown>) {
    try {
      await fn()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  async function run(kind: 'download' | 'reindex', fn: () => Promise<void>) {
    setBusy(kind)
    try {
      await fn()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-panel">
      <div className="drag flex h-[52px] items-center gap-3 border-b border-line px-5">
        <button onClick={() => setView('chat')} className="no-drag rounded-md p-1 text-muted hover:bg-paper hover:text-ink" title="Back">
          <ArrowLeft size={16} />
        </button>
        <h1 className="text-[15px] font-semibold">Settings</h1>
      </div>
      <div className="scroll-thin flex-1 overflow-y-auto px-8 py-6">
        <section className="mb-10 max-w-[640px]">
          <h2 className="mb-1 text-base font-semibold">Assistant</h2>
          <p className="mb-5 text-xs text-muted">What the assistant is allowed to do beyond replying and writing artifacts.</p>
          <Row label="Web access" hint="Lets the assistant search the web and read pages when a question needs current information. Searches show up under the reply.">
            <Toggle checked={settings.assistant.webAccess} onChange={(webAccess) => updateSettings({ assistant: { webAccess } })} />
          </Row>
          <Row
            label="Claude Code"
            hint={
              !cli
                ? 'Checking…'
                : cli.path
                  ? `Version ${cli.version} at ${cli.path}${cli.source === 'settings' ? ' (from the path below)' : ''}. Replies run through this install and its sign-in.`
                  : 'The app runs the Claude Code CLI installed on this machine and does not bundle one.'
            }
          >
            <input
              value={claudePath}
              onChange={(e) => setClaudePath(e.target.value)}
              onBlur={() => claudePath.trim() !== settings.assistant.claudePath && void updateSettings({ assistant: { claudePath: claudePath.trim() } })}
              placeholder="Found automatically"
              title="Path to the claude executable; leave empty to find it automatically"
              className="w-64 rounded-md border border-line bg-paper px-2 py-1 font-mono text-xs outline-none focus:border-accent"
            />
          </Row>
          {cli?.problem && <Note tone={cli.path ? 'info' : 'error'}>{cli.problem}</Note>}
        </section>

        <BackendSection />

        <section className="mb-10 max-w-[640px]">
          <h2 className="mb-1 text-base font-semibold">Reading mode</h2>
          <p className="mb-5 text-xs text-muted">The distraction-free view of a chat or artifact. Esc always leaves it.</p>
          <Row label="Reading mode toggle" hint="A key that enters and leaves reading mode from anywhere in a chat, for example Tab or Ctrl+Shift+R. Click the field and press the key; Backspace clears it.">
            <KeyCapture value={settings.reading.toggleKey} onChange={(toggleKey) => void updateSettings({ reading: { toggleKey } })} />
          </Row>
        </section>

        <section className="mb-10 max-w-[640px]">
          <h2 className="mb-1 text-base font-semibold">Date and time</h2>
          <p className="mb-5 text-xs text-muted">How dates and times are written across the app. Ages in lists, such as "5m" in the sidebar, stay as they are.</p>
          <Row label="Date format">
            <select
              value={settings.display.dateFormat}
              onChange={(e) => void updateSettings({ display: { dateFormat: e.target.value as DateFormat } })}
              className="rounded-md border border-line bg-paper px-2 py-1 text-sm outline-none"
            >
              <option value="system">System default</option>
              <option value="iso8601">ISO 8601 (2026-02-17)</option>
              <option value="us">US (2/17/2026)</option>
              <option value="eu">EU (17/02/2026)</option>
              <option value="dot">Dot (17.02.2026)</option>
              <option value="friendly">Friendly (5m ago)</option>
            </select>
          </Row>
          <Row label="Time format" hint={settings.display.dateFormat === 'friendly' ? 'Not used with the friendly date format, which gives an age or a date.' : undefined}>
            <select
              value={settings.display.clockFormat}
              onChange={(e) => void updateSettings({ display: { clockFormat: e.target.value as ClockFormat } })}
              className="rounded-md border border-line bg-paper px-2 py-1 text-sm outline-none"
            >
              <option value="system">System default</option>
              <option value="24h">24-hour (14:30)</option>
              <option value="12h">12-hour (2:30 PM)</option>
            </select>
          </Row>
          <Row label="Preview">
            <span className="font-mono text-xs text-muted">{formatDateTime(new Date(), settings.display)}</span>
          </Row>
        </section>

        <PublishSection />

        <section className="mb-10 max-w-[640px]">
          <h2 className="mb-1 text-base font-semibold">Collaboration server</h2>
          <p className="mb-5 text-xs text-muted">
            Sign in to share chats with other people on the same server. Every shared chat is still visible to everyone signed in;
            per-person sharing is coming. Models keep running on each person's own machine.
          </p>
          <Row label="Server URL" hint="Leave empty to work purely locally. Run one with `pnpm server` (http://localhost:8787). Changing it unshares every chat here and clears default share lists; the chats stay.">
            <input
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              onBlur={() => serverUrl.trim() !== (settings.server.url ?? '') && void updateSettings({ server: { url: serverUrl.trim() } })}
              placeholder="http://localhost:8787"
              className="w-64 rounded-md border border-line bg-paper px-2 py-1 font-mono text-xs outline-none focus:border-accent"
            />
          </Row>
          <Row
            label="Account"
            hint={
              sync?.user
                ? `${sync.user.email} · ${sync.user.role === 'admin' ? 'server admin' : 'user'}`
                : 'Sign-in opens in your browser. The first person to sign in on a new server becomes its admin.'
            }
          >
            {sync?.user ? (
              <div className="flex items-center gap-3 text-sm">
                <span className="font-medium">{sync.user.name}</span>
                <button
                  onClick={() => void auth(() => window.api.auth.signOut())}
                  className="inline-flex items-center gap-1.5 rounded-md border border-line bg-paper px-2.5 py-1 text-sm hover:border-accent hover:text-accent"
                >
                  <LogOut size={14} /> Sign out
                </button>
              </div>
            ) : sync?.signingIn ? (
              <div className="flex items-center gap-3 text-sm text-muted">
                Waiting for the browser…
                <button
                  onClick={() => void auth(() => window.api.auth.cancelSignIn())}
                  className="rounded-md border border-line bg-paper px-2.5 py-1 text-sm hover:border-accent hover:text-accent"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => void auth(() => window.api.auth.signIn())}
                disabled={!sync?.configured}
                className="inline-flex items-center gap-1.5 rounded-md border border-line bg-paper px-2.5 py-1 text-sm hover:border-accent hover:text-accent disabled:opacity-40"
              >
                <LogIn size={14} /> Sign in
              </button>
            )}
          </Row>
          <Row
            label="Default share with"
            hint={
              settings.server.defaultShareWith.length
                ? 'Share hands a chat to these people straight away. Use the … button next to Share to pick others.'
                : 'Pick people or groups so Share is one click. Without defaults, Share opens the picker.'
            }
          >
            <div className="flex max-w-[320px] flex-col items-end gap-2">
              <div className="flex flex-wrap justify-end gap-1">
                {settings.server.defaultShareWith.map((g) => (
                  <span key={g.principal.type + g.principal.id} className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2 py-0.5 text-xs">
                    <Users size={11} className="text-muted" /> {g.label}
                    <span className="text-muted">· {g.role}</span>
                  </span>
                ))}
              </div>
              <button
                onClick={() => setEditDefaults(true)}
                disabled={!sync?.user}
                className="rounded-md border border-line bg-paper px-2.5 py-1 text-sm hover:border-accent hover:text-accent disabled:opacity-40"
                title={sync?.user ? undefined : 'Sign in first'}
              >
                {settings.server.defaultShareWith.length ? 'Change…' : 'Choose…'}
              </button>
            </div>
          </Row>
          {settings.server.defaultShareWith.length > 0 && (
            <Row label="Ask before sharing" hint="Open the picker on Share even though defaults are set.">
              <Toggle checked={settings.server.askBeforeShare} onChange={(v) => void updateSettings({ server: { askBeforeShare: v } })} />
            </Row>
          )}
          {editDefaults && (
            <PrincipalPicker
              title="Default share with"
              initial={settings.server.defaultShareWith}
              confirmLabel="Save defaults"
              allowEmpty
              onClose={() => setEditDefaults(false)}
              onConfirm={async (grants) => {
                await updateSettings({ server: { defaultShareWith: grants } })
                setEditDefaults(false)
              }}
            />
          )}
          <Row label="Connection">
            <div className="flex items-center gap-2 text-sm">
              <span
                className={cx(
                  'inline-block h-2.5 w-2.5 rounded-full',
                  !sync?.configured || !sync.user ? 'bg-gray-300' : sync.connected ? 'bg-emerald-500' : 'bg-amber-400 animate-pulse'
                )}
              />
              {!sync?.configured ? 'Not configured' : !sync.user ? 'Signed out' : sync.connected ? 'Connected' : 'Connecting…'}
            </div>
          </Row>
          {sync?.error && <Note tone="error">{sync.error}</Note>}
          {sync?.configured && (
            <Row label="Forget this server" hint="Breakglass for a server that is gone: clears the URL, your session, every shared badge and the default share lists. Your chats stay.">
              <button
                onClick={() => {
                  if (confirm('Forget this server? Chats stay, but nothing will show as shared until you sign in somewhere again.')) {
                    void auth(async () => {
                      await window.api.sync.forgetServer()
                      setServerUrl('')
                    })
                  }
                }}
                className="rounded-md border border-line bg-paper px-2.5 py-1 text-sm text-muted hover:border-red-400 hover:text-red-600"
              >
                Forget server…
              </button>
            </Row>
          )}
        </section>

        {sync?.user?.role === 'admin' && sync.connected && <AdminPanel />}

        <section className="max-w-[640px]">
          <h2 className="mb-1 text-base font-semibold">Search and indexing</h2>
          <p className="mb-5 text-xs text-muted">
            Full-text search across chats and artifacts, powered by a local Typesense server. Tags from chats and topics are
            indexed alongside the content.
          </p>

          <Row label="Enable search and indexing" hint="Starts Typesense with the app and indexes every new turn and artifact.">
            <Toggle checked={s.enabled} onChange={(enabled) => updateSettings({ search: { enabled } })} />
          </Row>

          <Row label="Runtime" hint="How the Typesense server is run.">
            <select
              value={s.runtime}
              onChange={(e) => updateSettings({ search: { runtime: e.target.value as 'binary' } })}
              className="rounded-md border border-line bg-paper px-2 py-1 text-sm outline-none"
            >
              <option value="binary">Binary (downloaded by the app)</option>
              <option value="docker" disabled>
                Docker (coming later)
              </option>
            </select>
          </Row>

          <Row
            label="Typesense binary"
            hint={status.binary.installed ? `Version ${status.binary.version} installed at ${status.binary.path}` : `Version ${status.binary.version} will be downloaded from dl.typesense.org.`}
          >
            {status.download.active ? (
              <div className="w-40">
                <div className="h-2 w-full overflow-hidden rounded-full bg-line">
                  <div className="h-full bg-accent transition-all" style={{ width: `${Math.round(status.download.progress * 100)}%` }} />
                </div>
                <div className="mt-1 text-right text-[11px] text-muted">{Math.round(status.download.progress * 100)}%</div>
              </div>
            ) : (
              <button
                onClick={() => run('download', () => window.api.search.download())}
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 rounded-md border border-line bg-paper px-2.5 py-1 text-sm hover:border-accent hover:text-accent disabled:opacity-40"
              >
                <Download size={14} /> {status.binary.installed ? 'Re-download' : 'Download'}
              </button>
            )}
          </Row>
          {status.download.error && <Note tone="error">{status.download.error}</Note>}

          <Row label="Port" hint="Local port for the Typesense API. Change it if 8108 is taken.">
            <input
              value={port}
              onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))}
              onBlur={() => {
                const n = Number(port)
                if (n >= 1024 && n <= 65535 && n !== s.port) void updateSettings({ search: { port: n } })
                else setPort(String(s.port))
              }}
              className="w-24 rounded-md border border-line bg-paper px-2 py-1 text-sm outline-none focus:border-accent"
            />
          </Row>

          <Row label="Server status">
            <div className="flex items-center gap-2 text-sm">
              <span className={cx('inline-block h-2.5 w-2.5 rounded-full', STATE_COLOR[status.server])} />
              {STATE_LABEL[status.server]}
              {status.server === 'running' && <span className="text-muted">· {status.documents} documents indexed</span>}
            </div>
          </Row>
          {status.error && <Note tone="error">{status.error}</Note>}

          <Row label="Reindex everything" hint="Rebuilds the index from the database and artifact files. Use after enabling search on existing chats.">
            <button
              onClick={() => run('reindex', () => window.api.search.reindex())}
              disabled={status.server !== 'running' || busy !== null || status.indexing}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-paper px-2.5 py-1 text-sm hover:border-accent hover:text-accent disabled:opacity-40"
            >
              <RefreshCw size={14} className={cx(status.indexing && 'animate-spin')} /> {status.indexing ? 'Indexing…' : 'Reindex'}
            </button>
          </Row>
        </section>
      </div>
    </main>
  )
}

const SLOTS: { key: keyof BackendModelMap; label: string; hint: string }[] = [
  { key: 'opus', label: 'Opus slot', hint: 'Used by the Opus 5 choice in a chat.' },
  { key: 'sonnet', label: 'Sonnet slot', hint: 'Used by the Sonnet 5 choice in a chat.' },
  { key: 'haiku', label: 'Haiku slot', hint: 'Used by the Haiku choice and by background work: chat titles, and the CLI\'s own page summarisation.' },
  { key: 'fable', label: 'Fable slot', hint: 'A fourth slot recent CLI versions added. Fill it in too if your endpoint serves one model.' }
]

/** Verified against CLI 2.1.265 by diffing the outgoing request with each variable set. */
const COMPAT: { key: 'disableNonessentialTraffic' | 'disableExperimentalBetas' | 'disableThinking'; label: string; hint: string }[] = [
  {
    key: 'disableNonessentialTraffic',
    label: 'Suppress non-essential traffic',
    hint: 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1. Stops the calls to Anthropic that are not part of answering — telemetry, error reporting, the update check — which a custom endpoint cannot serve anyway.'
  },
  {
    key: 'disableExperimentalBetas',
    label: 'Drop experimental betas',
    hint: 'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1. Removes three beta opt-ins (thinking token count, context management, prompt-caching scope) and the context_management field from the request body.'
  },
  {
    key: 'disableThinking',
    label: 'Drop the thinking field',
    hint: 'CLAUDE_CODE_DISABLE_THINKING=1. Stops sending thinking: adaptive, which is an Anthropic-model feature a compatible endpoint is unlikely to accept.'
  }
]

/**
 * Runs replies against a compatible endpoint instead of Anthropic's API. Every slot needs a name
 * the endpoint serves, not just the one the chat picker shows: the CLI reaches for the other tiers
 * by itself for background work.
 */
function BackendSection() {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const backend = settings?.assistant.backend
  const [draft, setDraft] = useState(backend)
  const [probe, setProbe] = useState<BackendProbe | null>(null)
  const [probing, setProbing] = useState(false)

  useEffect(() => setDraft(backend), [backend])

  const savedUrl = backend?.baseUrl ?? ''
  const ask = useCallback(async () => {
    setProbing(true)
    try {
      setProbe(await window.api.app.backendModels())
    } finally {
      setProbing(false)
    }
  }, [])

  // Ask once when there is somewhere to ask, and again whenever the saved URL changes.
  useEffect(() => {
    setProbe(null)
    if (savedUrl.trim()) void ask()
  }, [savedUrl, ask])

  if (!settings || !backend || !draft) return null

  const commit = (patch: Parameters<typeof updateSettings>[0]) => void updateSettings(patch)
  const field = (key: 'baseUrl' | 'apiKey' | 'authToken', placeholder: string, type = 'text') => (
    <input
      type={type}
      value={draft[key]}
      onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
      onBlur={() => draft[key].trim() !== backend[key] && commit({ assistant: { backend: { [key]: draft[key].trim() } } })}
      placeholder={placeholder}
      spellCheck={false}
      className="w-64 rounded-md border border-line bg-paper px-2 py-1 font-mono text-xs outline-none focus:border-accent"
    />
  )

  const blanks = SLOTS.filter((slot) => !draft.models[slot.key].trim())
  const offCompat = COMPAT.filter((c) => !draft[c.key])
  const unserved =
    probe?.ok && probe.models.length
      ? SLOTS.filter((slot) => {
          const v = draft.models[slot.key].trim()
          return v && !probe.models.includes(v)
        })
      : []

  return (
    <section className="mb-10 max-w-[640px]">
      <h2 className="mb-1 text-base font-semibold">Model backend</h2>
      <p className="mb-5 text-xs text-muted">
        By default replies run through Anthropic&apos;s API using the Claude Code login on this machine. Point this at a
        compatible endpoint instead — a local vLLM server, a gateway, a proxy — and every reply, chat title and summary
        goes there.
      </p>
      <Row
        label="Use a custom endpoint"
        hint="While this is off nothing below is applied, and the CLI keeps using its own sign-in."
      >
        <Toggle checked={backend.enabled} onChange={(enabled) => commit({ assistant: { backend: { enabled } } })} />
      </Row>

      {backend.enabled && (
        <>
          <Row label="Base URL" hint="Origin only, no /v1 suffix. Sent as ANTHROPIC_BASE_URL.">
            {field('baseUrl', 'http://localhost:8000')}
          </Row>
          <Row label="API key" hint="Sent as ANTHROPIC_API_KEY, and it overrides the Claude Code login. Local servers usually accept any non-empty value.">
            {field('apiKey', 'dummy', 'password')}
          </Row>
          <Row label="Auth token" hint="Optional. Sent as ANTHROPIC_AUTH_TOKEN for gateways that want a bearer credential instead of a key.">
            {field('authToken', 'Not set', 'password')}
          </Row>

          <div className="mt-6 mb-1 text-sm font-medium">Compatibility</div>
          <p className="mb-1 text-xs text-muted">
            All three belong on with a custom endpoint, and they are on by default. Each one keeps something out of the
            request that only Anthropic serves — turn one off only if your endpoint wants it back.
          </p>
          {COMPAT.map((c) => (
            <Row key={c.key} label={c.label} hint={c.hint}>
              <Toggle checked={backend[c.key]} onChange={(v) => commit({ assistant: { backend: { [c.key]: v } } })} />
            </Row>
          ))}
          {offCompat.length > 0 && (
            <Note tone="error">
              <div className="flex items-start justify-between gap-3">
                <span>
                  {offCompat.map((c) => c.label).join(', ')} {offCompat.length === 1 ? 'is' : 'are'} off. That is not the
                  recommended setting for a custom endpoint.
                </span>
                <button
                  onClick={() => commit({ assistant: { backend: { disableNonessentialTraffic: true, disableExperimentalBetas: true, disableThinking: true } } })}
                  className="shrink-0 rounded-md border border-red-200 bg-white px-2 py-0.5 text-[11px] hover:border-accent hover:text-accent"
                >
                  Restore recommended
                </button>
              </div>
            </Note>
          )}

          <Row
            label="Available models"
            hint={
              probing
                ? 'Asking the endpoint…'
                : probe
                  ? probe.ok
                    ? `${probe.models.length} model${probe.models.length === 1 ? '' : 's'} from ${probe.url}`
                    : `Could not list models from ${probe.url || 'the endpoint'}`
                  : 'Set a base URL and the endpoint will be asked what it serves.'
            }
          >
            <button
              onClick={() => void ask()}
              disabled={probing || !backend.baseUrl.trim()}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-paper px-2.5 py-1 text-sm hover:border-accent hover:text-accent disabled:opacity-40"
            >
              <RefreshCw size={14} className={cx(probing && 'animate-spin')} /> {probing ? 'Checking…' : 'Refresh'}
            </button>
          </Row>
          {probe && !probe.ok && !probing && <Note tone="error">{probe.error}</Note>}
          {probe?.ok && (
            <div className="my-2 flex flex-wrap items-center gap-1.5">
              {probe.models.map((m) => (
                <span key={m} className="rounded-md border border-line bg-paper px-2 py-0.5 font-mono text-[11px] text-muted">
                  {m}
                </span>
              ))}
              <button
                onClick={() => commit({ assistant: { backend: { models: { opus: probe.models[0], sonnet: probe.models[0], haiku: probe.models[0], fable: probe.models[0] } } } })}
                className="rounded-md border border-line bg-paper px-2 py-0.5 text-[11px] hover:border-accent hover:text-accent"
              >
                Use {probe.models[0]} for all slots
              </button>
            </div>
          )}

          <div className="mt-6 mb-1 text-sm font-medium">Model names</div>
          <p className="mb-1 text-xs text-muted">
            What to send for each slot the CLI knows. A blank slot keeps that tier&apos;s real Anthropic name, which an
            endpoint that does not serve it will reject — so if you have one model, put it in all four.
          </p>
          {SLOTS.map((slot) => (
            <Row key={slot.key} label={slot.label} hint={slot.hint}>
              {probe?.ok && probe.models.length ? (
                <select
                  value={draft.models[slot.key]}
                  onChange={(e) => commit({ assistant: { backend: { models: { [slot.key]: e.target.value } } } })}
                  className="w-64 rounded-md border border-line bg-paper px-2 py-1 font-mono text-xs outline-none focus:border-accent"
                >
                  <option value="">Anthropic default</option>
                  {probe.models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                  {/* A name saved earlier that the endpoint no longer lists must stay selectable, not vanish. */}
                  {draft.models[slot.key].trim() && !probe.models.includes(draft.models[slot.key].trim()) && (
                    <option value={draft.models[slot.key].trim()}>{draft.models[slot.key].trim()} (not listed)</option>
                  )}
                </select>
              ) : (
                <input
                  value={draft.models[slot.key]}
                  onChange={(e) => setDraft({ ...draft, models: { ...draft.models, [slot.key]: e.target.value } })}
                  onBlur={() =>
                    draft.models[slot.key].trim() !== backend.models[slot.key] &&
                    commit({ assistant: { backend: { models: { [slot.key]: draft.models[slot.key].trim() } } } })
                  }
                  placeholder="Anthropic default"
                  spellCheck={false}
                  className="w-64 rounded-md border border-line bg-paper px-2 py-1 font-mono text-xs outline-none focus:border-accent"
                />
              )}
            </Row>
          ))}
          {!draft.baseUrl.trim() && <Note tone="error">Set a base URL, or turn this off — with none set, requests still go to Anthropic.</Note>}
          {blanks.length > 0 && blanks.length < SLOTS.length && (
            <Note tone="info">
              {blanks.map((b) => b.label.replace(' slot', '')).join(', ')} still send Anthropic&apos;s model names. Background work can
              land on the Haiku slot, so leaving that one blank breaks chat titles even when replies work.
            </Note>
          )}
          {unserved.length > 0 && (
            <Note tone="error">
              {unserved.map((u) => `${u.label.replace(' slot', '')} (${draft.models[u.key].trim()})`).join(', ')} — the endpoint
              did not list {unserved.length === 1 ? 'this model' : 'these models'}, so those requests will fail.
            </Note>
          )}
          <Note tone="info">
            The key is stored in plain text in settings.json alongside the rest of your settings.
          </Note>
        </>
      )}
    </section>
  )
}

/** Where artifacts can be pushed. Outline for now; OneDrive joins it once its sign-in exists. */
function PublishSection() {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const [url, setUrl] = useState(settings?.publish.outline.url ?? '')
  const [token, setToken] = useState(settings?.publish.outline.token ?? '')
  const [check, setCheck] = useState<PublishCheck | 'checking' | null>(null)

  useEffect(() => setUrl(settings?.publish.outline.url ?? ''), [settings?.publish.outline.url])
  useEffect(() => setToken(settings?.publish.outline.token ?? ''), [settings?.publish.outline.token])
  if (!settings) return null
  const outline = settings.publish.outline

  async function commitOutline(patch: Partial<typeof outline>) {
    setCheck(null)
    await updateSettings({ publish: { outline: patch } })
  }

  async function runCheck() {
    setCheck('checking')
    setCheck(await window.api.publish.check('outline'))
  }

  return (
    <section className="mb-10 max-w-[640px]">
      <h2 className="mb-1 text-base font-semibold">Publishing</h2>
      <p className="mb-5 text-xs text-muted">
        Push an artifact to a wiki or a drive from the artifact panel. The app remembers where each one went, so later pushes update the same page.
      </p>
      <Row label="Outline URL" hint="The address of your Outline workspace, for example https://team.getoutline.com.">
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => url.trim() !== outline.url && void commitOutline({ url: url.trim() })}
          placeholder="https://…"
          className="w-64 rounded-md border border-line bg-paper px-2 py-1 font-mono text-xs outline-none focus:border-accent"
        />
      </Row>
      <Row label="Outline API token" hint="A personal token from Outline's Settings → API. Stored on this computer only.">
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          onBlur={() => token.trim() !== outline.token && void commitOutline({ token: token.trim() })}
          placeholder="ol_api_…"
          className="w-64 rounded-md border border-line bg-paper px-2 py-1 font-mono text-xs outline-none focus:border-accent"
        />
      </Row>
      <Row label="Connection" hint={check === 'checking' ? 'Checking…' : check?.ok ? `Signed in as ${check.account}` : check ? check.error : 'Try the URL and token.'}>
        <button
          onClick={() => void runCheck()}
          disabled={!outline.url || !outline.token || check === 'checking'}
          className="rounded-md border border-line px-3 py-1 text-xs hover:border-accent hover:text-accent disabled:opacity-40"
        >
          Check
        </button>
      </Row>
      <OneDriveRows />
    </section>
  )
}

/**
 * OneDrive needs an Entra app registration (its id and tenant) and a sign-in. The sign-in is the
 * device-code flow: the code arrives as an event while the IPC call waits for the browser side.
 */
function OneDriveRows() {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const [clientId, setClientId] = useState(settings?.publish.onedrive.clientId ?? '')
  const [tenantId, setTenantId] = useState(settings?.publish.onedrive.tenantId ?? 'common')
  const [state, setState] = useState<PublishCheck | 'checking' | 'signing-in' | null>(null)
  const [code, setCode] = useState<DeviceCodePrompt | null>(null)

  useEffect(() => setClientId(settings?.publish.onedrive.clientId ?? ''), [settings?.publish.onedrive.clientId])
  useEffect(() => setTenantId(settings?.publish.onedrive.tenantId ?? 'common'), [settings?.publish.onedrive.tenantId])
  useEffect(() => window.events.on('publish:deviceCode', (p) => p.provider === 'onedrive' && setCode(p)), [])
  // Say who is signed in as soon as the registration is filled in.
  const configured = !!settings?.publish.onedrive.clientId
  useEffect(() => {
    if (!configured) return
    let alive = true
    setState('checking')
    void window.api.publish.check('onedrive').then((r) => alive && setState(r))
    return () => {
      alive = false
    }
  }, [configured])
  if (!settings) return null
  const od = settings.publish.onedrive

  async function signIn() {
    setState('signing-in')
    setCode(null)
    const result = await window.api.publish.signIn('onedrive')
    setCode(null)
    setState(result)
  }

  async function signOut() {
    await window.api.publish.signOut('onedrive')
    setState({ ok: false, error: 'Signed out.' })
  }

  const signedIn = typeof state === 'object' && state !== null && state.ok
  const hint =
    state === 'checking'
      ? 'Checking…'
      : state === 'signing-in'
        ? code
          ? `Enter the code ${code.userCode} in the browser window that opened, then sign in.`
          : 'Starting sign-in…'
        : state?.ok
          ? `Signed in as ${state.account}`
          : state
            ? state.error
            : 'Fill in the registration, then sign in.'

  return (
    <>
      <div className="mt-6 mb-1 text-sm font-semibold">OneDrive</div>
      <p className="mb-2 text-xs text-muted">
        Files go to your own OneDrive (Files.ReadWrite, which needs no admin consent). Needs an Entra app registration set up as a public client with the device code flow enabled.
      </p>
      <Row label="Application (client) id" hint="From the app registration's overview page.">
        <input
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          onBlur={() => clientId.trim() !== od.clientId && void updateSettings({ publish: { onedrive: { clientId: clientId.trim() } } })}
          placeholder="00000000-0000-…"
          className="w-64 rounded-md border border-line bg-paper px-2 py-1 font-mono text-xs outline-none focus:border-accent"
        />
      </Row>
      <Row label="Directory (tenant) id" hint='Your tenant id, or "common" if the registration is multi-tenant.'>
        <input
          value={tenantId}
          onChange={(e) => setTenantId(e.target.value)}
          onBlur={() => tenantId.trim() !== od.tenantId && void updateSettings({ publish: { onedrive: { tenantId: tenantId.trim() || 'common' } } })}
          className="w-64 rounded-md border border-line bg-paper px-2 py-1 font-mono text-xs outline-none focus:border-accent"
        />
      </Row>
      <Row
        label="Shared and team folders"
        hint={
          od.sharedAccess
            ? 'Asks for Files.ReadWrite.All: folders shared with you, and team libraries by pasted link. Sign in again after changing this.'
            : 'Off: your own OneDrive only (Files.ReadWrite, no admin consent). On: also folders shared with you and team libraries — Files.ReadWrite.All, which some tenants make an admin approve.'
        }
      >
        <Toggle
          checked={od.sharedAccess}
          onChange={(sharedAccess) => {
            void updateSettings({ publish: { onedrive: { sharedAccess } } })
            if (signedIn) setState({ ok: false, error: 'Permissions changed: sign in again.' })
          }}
        />
      </Row>
      <Row label="Account" hint={hint}>
        <div className="flex items-center gap-2">
          {code && state === 'signing-in' && (
            <code className="rounded-md border border-line bg-paper px-2 py-1 text-xs tracking-widest select-all" title="Click to select, then copy">
              {code.userCode}
            </code>
          )}
          {state === 'signing-in' ? (
            <button onClick={() => void window.api.publish.cancelSignIn('onedrive')} className="rounded-md border border-line px-3 py-1 text-xs hover:border-accent hover:text-accent">
              Cancel
            </button>
          ) : signedIn ? (
            <button onClick={() => void signOut()} className="inline-flex items-center gap-1.5 rounded-md border border-line px-3 py-1 text-xs hover:border-accent hover:text-accent">
              <LogOut size={13} /> Sign out
            </button>
          ) : (
            <button
              onClick={() => void signIn()}
              disabled={!od.clientId || state === 'checking'}
              className="inline-flex items-center gap-1.5 rounded-md border border-line px-3 py-1 text-xs hover:border-accent hover:text-accent disabled:opacity-40"
            >
              <LogIn size={13} /> Sign in
            </button>
          )}
        </div>
      </Row>
    </>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6 border-b border-line py-3.5">
      <div className="min-w-0">
        <div className="text-sm font-medium">{label}</div>
        {hint && <div className="mt-0.5 break-all text-xs text-muted">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function Note({ tone, children }: { tone: 'error' | 'info'; children: React.ReactNode }) {
  return (
    <div
      className={cx(
        'my-2 whitespace-pre-wrap rounded-md border px-3 py-2 text-xs',
        tone === 'error' ? 'border-red-200 bg-red-50 text-red-700' : 'border-line bg-paper text-muted'
      )}
    >
      {children}
    </div>
  )
}

/** Shows a shortcut and records the next key pressed while focused. */
function KeyCapture({ value, onChange }: { value: string; onChange(v: string): void }) {
  const [focused, setFocused] = useState(false)
  return (
    <button
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onKeyDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') return e.currentTarget.blur()
        if (e.key === 'Backspace' || e.key === 'Delete') {
          onChange('')
          return e.currentTarget.blur()
        }
        const combo = describeKey(e)
        if (!combo) return
        onChange(combo)
        e.currentTarget.blur()
      }}
      className={cx('min-w-[8rem] rounded-md border bg-paper px-2 py-1 text-xs outline-none', focused ? 'border-accent' : 'border-line', value ? 'font-mono' : 'text-muted')}
    >
      {focused ? 'Press a key…' : value || 'Not set'}
    </button>
  )
}

function Toggle({ checked, onChange }: { checked: boolean; onChange(v: boolean): void }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cx('relative h-6 w-11 rounded-full transition-colors', checked ? 'bg-accent' : 'bg-line')}
    >
      <span className={cx('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all', checked ? 'left-[22px]' : 'left-0.5')} />
    </button>
  )
}
