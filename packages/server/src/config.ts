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

/** OpenID Connect, authorization code with PKCE. Microsoft 365 and Auth0 are presets that fill in the issuer. */
export interface OidcProviderConfig {
  kind: 'oidc'
  enabled: boolean
  label: string
  preset: 'microsoft' | 'auth0' | null
  issuer: string
  clientId: string
  clientSecret: string
  scopes: string
  /** Email domains whose users are created on first sign-in; others need an existing account or invite. */
  allowedDomains: string[]
  /** Allow an http issuer (local testing only). */
  insecure: boolean
}

/** Trusted headers from an authenticating reverse proxy in front of the login start path only. */
export interface ProxyProviderConfig {
  kind: 'proxy'
  enabled: boolean
  label: string
  emailHeader: string
  nameHeader: string
  allowedDomains: string[]
}

/** Passwordless sign-in: a one-time link is emailed. `transport: log` prints the link to the server log instead (development). */
export interface EmailProviderConfig {
  kind: 'email'
  enabled: boolean
  label: string
  from: string
  transport: 'smtp' | 'log'
  smtp: { host: string; port: number; secure: boolean; user: string; pass: string } | null
  allowedDomains: string[]
}

export type ProviderConfig = PasswordProviderConfig | DevProviderConfig | OidcProviderConfig | ProxyProviderConfig | EmailProviderConfig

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

function domains(v: unknown, fallback: string[]): string[] {
  if (v === undefined) return fallback
  if (!Array.isArray(v)) throw new Error('config: allowedDomains must be a list')
  return v.map((d) => String(d).trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
}

function parseProvider(id: string, raw: unknown, defaultDomains: string[]): ProviderConfig {
  const r = asRecord(raw, `auth.providers.${id}`)
  const where = `config: auth.providers.${id}`
  const kind = String(r.kind ?? (id === 'microsoft' || id === 'auth0' ? 'oidc' : id))
  const enabled = r.enabled === undefined ? true : Boolean(r.enabled)
  const need = (key: string): string => {
    const v = r[key]
    if (typeof v !== 'string' || !v.trim()) {
      if (!enabled) return ''
      throw new Error(`${where}: ${key} is required`)
    }
    return v.trim()
  }
  switch (kind) {
    case 'password':
      return { kind, enabled, allowSelfSignup: Boolean(r.allowSelfSignup ?? false) }
    case 'dev':
      return { kind, enabled }
    case 'oidc': {
      const preset = (r.preset ?? (id === 'microsoft' || id === 'auth0' ? id : null)) as OidcProviderConfig['preset']
      let issuer: string
      let label: string
      if (preset === 'microsoft') {
        const tenant = need('tenant')
        issuer = `https://login.microsoftonline.com/${tenant}/v2.0`
        label = 'Microsoft 365'
      } else if (preset === 'auth0') {
        const domain = need('domain').replace(/^https?:\/\//, '').replace(/\/$/, '')
        issuer = `https://${domain}/`
        label = 'Auth0'
      } else if (preset === null) {
        issuer = need('issuer')
        label = 'Single sign-on'
      } else {
        throw new Error(`${where}: preset must be microsoft or auth0`)
      }
      return {
        kind,
        enabled,
        label: String(r.label ?? label),
        preset,
        issuer,
        clientId: need('clientId'),
        clientSecret: need('clientSecret'),
        scopes: String(r.scopes ?? 'openid profile email'),
        allowedDomains: domains(r.allowedDomains, defaultDomains),
        insecure: Boolean(r.insecure ?? false)
      }
    }
    case 'email': {
      const transport = String(r.transport ?? 'smtp')
      if (transport !== 'smtp' && transport !== 'log') throw new Error(`${where}: transport must be smtp or log`)
      const smtpRaw = asRecord(r.smtp, `auth.providers.${id}.smtp`)
      const smtp =
        transport === 'smtp'
          ? {
              host: String(smtpRaw.host ?? ''),
              port: Number(smtpRaw.port ?? 587),
              secure: Boolean(smtpRaw.secure ?? false),
              user: String(smtpRaw.user ?? ''),
              pass: String(smtpRaw.pass ?? '')
            }
          : null
      if (enabled && smtp && !smtp.host) throw new Error(`${where}: smtp.host is required (or use transport: log)`)
      return {
        kind,
        enabled,
        label: String(r.label ?? 'Email me a sign-in link'),
        from: String(r.from ?? 'AI Chat Tool <no-reply@localhost>'),
        transport,
        smtp,
        allowedDomains: domains(r.allowedDomains, defaultDomains)
      }
    }
    case 'proxy':
      return {
        kind,
        enabled,
        label: String(r.label ?? 'Continue with your organisation account'),
        emailHeader: String(r.emailHeader ?? 'x-forwarded-email').toLowerCase(),
        nameHeader: String(r.nameHeader ?? 'x-forwarded-user').toLowerCase(),
        allowedDomains: domains(r.allowedDomains, defaultDomains)
      }
    default:
      throw new Error(`${where}: unknown kind "${kind}" (expected password, dev, oidc, proxy or email)`)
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
  const defaultDomains = domains(auth.allowedDomains, [])
  const providers: Record<string, ProviderConfig> = {}
  for (const [id, p] of Object.entries(providersRaw)) {
    if (!/^[a-z][a-z0-9_-]*$/i.test(id)) throw new Error(`config: provider id "${id}" must be alphanumeric`)
    providers[id] = parseProvider(id, p, defaultDomains)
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
