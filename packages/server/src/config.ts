// Server configuration from config.yml (path in CONFIG, default packages/server/config.yml).
// Without a file the server runs with development defaults and says so on startup.
import { existsSync, readFileSync } from 'node:fs'
import { parse } from 'yaml'

export interface PasswordProviderConfig {
  kind: 'password'
  enabled: boolean
  /** Anyone reaching the login page may create an account. Off unless explicitly enabled. */
  allowSelfSignup: boolean
}

export interface DevProviderConfig {
  kind: 'dev'
  enabled: boolean
}

export type ProviderConfig = PasswordProviderConfig | DevProviderConfig

export interface ServerConfig {
  /** Where browsers reach this server; login links are built from it. */
  publicUrl: string
  /** Emails that are always admins. */
  admins: string[]
  /** Allow a non-https publicUrl with real providers. */
  allowInsecure: boolean
  /** Session lifetime, sliding. */
  sessionDays: number
  providers: Record<string, ProviderConfig>
  /** Null when running on defaults. */
  file: string | null
}

const DEFAULT_FILE = new URL('../config.yml', import.meta.url).pathname

function expandEnv(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Z0-9_]+)\}/gi, (_, name: string) => {
      const v = process.env[name]
      if (v === undefined) throw new Error(`config: environment variable ${name} is not set`)
      return v
    })
  }
  if (Array.isArray(value)) return value.map(expandEnv)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v)]))
  return value
}

function asRecord(v: unknown, what: string): Record<string, unknown> {
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error(`config: ${what} must be a mapping`)
  return v as Record<string, unknown>
}

function parseProvider(id: string, raw: unknown): ProviderConfig {
  const r = asRecord(raw, `auth.providers.${id}`)
  const kind = String(r.kind ?? id)
  const enabled = r.enabled === undefined ? true : Boolean(r.enabled)
  switch (kind) {
    case 'password':
      return { kind, enabled, allowSelfSignup: Boolean(r.allowSelfSignup ?? false) }
    case 'dev':
      return { kind, enabled }
    default:
      throw new Error(`config: auth.providers.${id}: unknown kind "${kind}" (expected password or dev)`)
  }
}

export function loadConfig(port: number): ServerConfig {
  const file = process.env.CONFIG ?? DEFAULT_FILE
  if (!existsSync(file)) {
    if (process.env.CONFIG) throw new Error(`config: ${file} does not exist`)
    return {
      publicUrl: `http://localhost:${port}`,
      admins: [],
      allowInsecure: true,
      sessionDays: 30,
      providers: { password: { kind: 'password', enabled: true, allowSelfSignup: true } },
      file: null
    }
  }
  const raw = asRecord(expandEnv(parse(readFileSync(file, 'utf8')) ?? {}), 'config')
  const auth = asRecord(raw.auth, 'auth')
  const providersRaw = asRecord(auth.providers, 'auth.providers')
  const providers: Record<string, ProviderConfig> = {}
  for (const [id, p] of Object.entries(providersRaw)) {
    if (!/^[a-z][a-z0-9_-]*$/i.test(id)) throw new Error(`config: provider id "${id}" must be alphanumeric`)
    providers[id] = parseProvider(id, p)
  }
  if (!Object.values(providers).some((p) => p.enabled)) throw new Error('config: no auth provider is enabled')
  const publicUrl = String(raw.publicUrl ?? `http://localhost:${port}`).replace(/\/$/, '')
  const admins = (Array.isArray(raw.admins) ? raw.admins : []).map((a) => String(a).trim().toLowerCase()).filter(Boolean)
  const allowInsecure = Boolean(raw.allowInsecure ?? false) || process.env.ALLOW_INSECURE === '1'
  const onlyDev = Object.values(providers).every((p) => !p.enabled || p.kind === 'dev')
  if (!publicUrl.startsWith('https://') && !allowInsecure && !onlyDev) {
    throw new Error(`config: publicUrl ${publicUrl} is not https. Terminate TLS in front of the server, or set allowInsecure: true for local use.`)
  }
  const sessionDays = Number(raw.sessionDays ?? 30)
  if (!Number.isFinite(sessionDays) || sessionDays <= 0) throw new Error('config: sessionDays must be a positive number')
  return { publicUrl, admins, allowInsecure, sessionDays, providers, file }
}
