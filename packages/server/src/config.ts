// Server configuration. Precedence, lowest first: built-in defaults, config.yml (path
// in CONFIG, default packages/server/config.yml), then AI_CHAT_* environment variables
// (see config-env.ts for the naming rules). Every setting lives in RawConfigSchema;
// nothing else in the server reads process.env. `${VAR}` and `${VAR:-default}` in the
// file read the environment. Without a file and without any non-runtime AI_CHAT_*
// variable the server runs on development defaults and says so on startup.
import { existsSync, readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { z } from 'zod'
import { applyEnv, coerceStrings, collectEnv, matchKey, redact } from './config-env.ts'

const DEFAULT_FILE = new URL('../config.yml', import.meta.url).pathname
const DEFAULT_DATA_DIR = new URL('../data', import.meta.url).pathname
/** Matches docker-compose.yml at the repo root. */
export const DEFAULT_DATABASE_URL = 'postgres://ai_chat:ai_chat@localhost:5432/ai_chat'
export const DEFAULT_PORT = 8787

// ---- file / environment shape --------------------------------------------------

const str = z.string()
const domainList = z.array(str).optional()

const ProviderRawSchema = z
  .object({
    kind: z.enum(['password', 'dev', 'oidc', 'proxy', 'email']).optional(),
    enabled: z.boolean().optional(),
    label: str.optional(),
    allowedDomains: domainList,
    // password
    allowSelfSignup: z.boolean().optional(),
    // oidc
    preset: z.enum(['microsoft', 'auth0']).nullable().optional(),
    tenant: str.optional(),
    domain: str.optional(),
    issuer: str.optional(),
    clientId: str.optional(),
    clientSecret: str.meta({ secret: true }).optional(),
    scopes: str.optional(),
    insecure: z.boolean().optional(),
    // email
    transport: z.enum(['smtp', 'log']).optional(),
    from: str.optional(),
    smtp: z
      .object({
        host: str.optional(),
        port: z.number().int().positive().optional(),
        secure: z.boolean().optional(),
        user: str.optional(),
        pass: str.meta({ secret: true }).optional()
      })
      .strict()
      .nullable()
      .optional(),
    // proxy
    emailHeader: str.optional(),
    nameHeader: str.optional()
  })
  .strict()

/** Shape of config.yml and of the environment overlay. Keys a provider kind does not use are rejected in parseProvider. */
export const RawConfigSchema = z
  .object({
    port: z.number().int().positive().optional(),
    dataDir: str.optional(),
    databaseUrl: str.meta({ secret: 'url' }).optional(),
    publicUrl: str.optional(),
    admins: z.array(str).optional(),
    allowInsecure: z.boolean().optional(),
    sessionDays: z.number().positive().optional(),
    auth: z
      .object({
        allowedDomains: domainList,
        providers: z.record(str, ProviderRawSchema).optional()
      })
      .strict()
      .optional()
  })
  .strict()

export type RawConfig = z.infer<typeof RawConfigSchema>
type ProviderRaw = z.infer<typeof ProviderRawSchema>

/** Top-level keys that never switch the base away from development defaults. */
const RUNTIME_KEYS = new Set(['port', 'dataDir', 'databaseUrl'])

const PROVIDER_KEYS: Record<NonNullable<ProviderRaw['kind']>, (keyof ProviderRaw)[]> = {
  password: ['kind', 'enabled', 'allowSelfSignup'],
  dev: ['kind', 'enabled'],
  oidc: ['kind', 'enabled', 'label', 'preset', 'tenant', 'domain', 'issuer', 'clientId', 'clientSecret', 'scopes', 'insecure', 'allowedDomains'],
  email: ['kind', 'enabled', 'label', 'from', 'transport', 'smtp', 'allowedDomains'],
  proxy: ['kind', 'enabled', 'label', 'emailHeader', 'nameHeader', 'allowedDomains']
}

// ---- effective shape ------------------------------------------------------------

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

export type ConfigSource = 'default' | 'file' | 'env'

export interface ServerConfig {
  port: number
  /** Blob files live under it. */
  dataDir: string
  databaseUrl: string
  /** Where browsers reach this server; login links are built from it. */
  publicUrl: string
  /** Emails that are always admins. */
  admins: string[]
  /** Allow a non-https publicUrl with real providers. */
  allowInsecure: boolean
  /** Session lifetime, sliding. */
  sessionDays: number
  providers: Record<string, ProviderConfig>
  /** Null when no config.yml was read. */
  file: string | null
  /** `development` means no file and no non-runtime AI_CHAT_* variable: password sign-in with open self-signup. */
  base: 'development' | 'production'
  /** Where each top-level key came from, for `admin config`. */
  sources: Record<string, ConfigSource>
}

// ---- helpers --------------------------------------------------------------------

/** `${VAR}` reads the environment and fails when unset; `${VAR:-default}` falls back instead. */
export function expandEnv(value: unknown, env: NodeJS.ProcessEnv = process.env): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Z0-9_]+)(?::-([^}]*))?\}/gi, (_, name: string, fallback: string | undefined) => {
      const v = env[name]
      if (v !== undefined) return v
      if (fallback !== undefined) return fallback
      throw new Error(`config: environment variable ${name} is not set`)
    })
  }
  if (Array.isArray(value)) return value.map((v) => expandEnv(v, env))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v, env)]))
  return value
}

function asRecord(v: unknown, what: string): Record<string, unknown> {
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error(`config: ${what} must be a mapping`)
  return v as Record<string, unknown>
}

function formatIssues(issues: z.core.$ZodIssue[]): string {
  return issues
    .map((issue) => {
      const path = issue.path.map(String).join('.') || 'top level'
      if (issue.code === 'unrecognized_keys') return `config: ${path}: unknown key ${issue.keys.map((k) => `"${k}"`).join(', ')}`
      return `config: ${path}: ${issue.message}`
    })
    .join('\n')
}

/** Validates a merged raw object, converting expanded strings first. Throws with one line per problem. */
export function parseRaw(value: unknown): RawConfig {
  const result = RawConfigSchema.safeParse(coerceStrings(RawConfigSchema, value))
  if (!result.success) throw new Error(formatIssues(result.error.issues))
  return result.data
}

function domains(v: string[] | undefined, fallback: string[]): string[] {
  if (v === undefined) return fallback
  return v.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
}

export function parseProvider(id: string, r: ProviderRaw, defaultDomains: string[]): ProviderConfig {
  const where = `config: auth.providers.${id}`
  const kindRaw = r.kind ?? (id === 'microsoft' || id === 'auth0' ? 'oidc' : id)
  if (!(kindRaw in PROVIDER_KEYS)) throw new Error(`${where}: unknown kind "${kindRaw}" (expected password, dev, oidc, proxy or email)`)
  const kind = kindRaw as keyof typeof PROVIDER_KEYS
  const allowed = PROVIDER_KEYS[kind]
  for (const key of Object.keys(r) as (keyof ProviderRaw)[]) {
    if (r[key] !== undefined && !allowed.includes(key)) throw new Error(`${where}: "${key}" does not apply to kind ${kind}`)
  }
  const enabled = r.enabled ?? true
  const need = (key: 'tenant' | 'domain' | 'issuer' | 'clientId' | 'clientSecret'): string => {
    const v = r[key]
    if (typeof v !== 'string' || !v.trim()) {
      if (!enabled) return ''
      throw new Error(`${where}: ${key} is required`)
    }
    return v.trim()
  }
  switch (kind) {
    case 'password':
      return { kind, enabled, allowSelfSignup: r.allowSelfSignup ?? false }
    case 'dev':
      return { kind, enabled }
    case 'oidc': {
      const preset = r.preset === undefined ? (id === 'microsoft' || id === 'auth0' ? id : null) : r.preset
      let issuer: string
      let label: string
      if (preset === 'microsoft') {
        issuer = `https://login.microsoftonline.com/${need('tenant')}/v2.0`
        label = 'Microsoft 365'
      } else if (preset === 'auth0') {
        const domain = need('domain').replace(/^https?:\/\//, '').replace(/\/$/, '')
        issuer = `https://${domain}/`
        label = 'Auth0'
      } else {
        issuer = need('issuer')
        label = 'Single sign-on'
      }
      return {
        kind,
        enabled,
        label: r.label ?? label,
        preset,
        issuer,
        clientId: need('clientId'),
        clientSecret: need('clientSecret'),
        scopes: r.scopes ?? 'openid profile email',
        allowedDomains: domains(r.allowedDomains, defaultDomains),
        insecure: r.insecure ?? false
      }
    }
    case 'email': {
      const transport = r.transport ?? 'smtp'
      const smtpRaw: Partial<NonNullable<ProviderRaw['smtp']>> = r.smtp ?? {}
      const smtp =
        transport === 'smtp'
          ? { host: smtpRaw.host ?? '', port: smtpRaw.port ?? 587, secure: smtpRaw.secure ?? false, user: smtpRaw.user ?? '', pass: smtpRaw.pass ?? '' }
          : null
      if (enabled && smtp && !smtp.host) throw new Error(`${where}: smtp.host is required (or use transport: log)`)
      return {
        kind,
        enabled,
        label: r.label ?? 'Email me a sign-in link',
        from: r.from ?? 'Folia <no-reply@localhost>',
        transport,
        smtp,
        allowedDomains: domains(r.allowedDomains, defaultDomains)
      }
    }
    default:
      return {
        kind: 'proxy',
        enabled,
        label: r.label ?? 'Continue with your organisation account',
        emailHeader: (r.emailHeader ?? 'x-forwarded-email').toLowerCase(),
        nameHeader: (r.nameHeader ?? 'x-forwarded-user').toLowerCase(),
        allowedDomains: domains(r.allowedDomains, defaultDomains)
      }
  }
}

/** What the server runs on with no file and no configuration in the environment. */
export function developmentDefaults(): RawConfig {
  return { allowInsecure: true, auth: { providers: { password: { enabled: true, allowSelfSignup: true } } } }
}

/** Turns validated raw settings into the effective configuration. */
export function buildConfig(raw: RawConfig, meta: Pick<ServerConfig, 'file' | 'base' | 'sources'>): ServerConfig {
  const port = raw.port ?? DEFAULT_PORT
  const defaultDomains = domains(raw.auth?.allowedDomains, [])
  const providers: Record<string, ProviderConfig> = {}
  for (const [id, p] of Object.entries(raw.auth?.providers ?? {})) {
    if (!/^[a-z][a-z0-9_-]*$/i.test(id)) throw new Error(`config: provider id "${id}" must be alphanumeric`)
    providers[id] = parseProvider(id, p, defaultDomains)
  }
  if (!Object.values(providers).some((p) => p.enabled)) throw new Error('config: no auth provider is enabled')
  const publicUrl = (raw.publicUrl ?? `http://localhost:${port}`).replace(/\/$/, '')
  const admins = (raw.admins ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean)
  const allowInsecure = raw.allowInsecure ?? false
  const onlyDev = Object.values(providers).every((p) => !p.enabled || p.kind === 'dev')
  if (!publicUrl.startsWith('https://') && !allowInsecure && !onlyDev) {
    throw new Error(`config: publicUrl ${publicUrl} is not https. Terminate TLS in front of the server, or set allowInsecure: true for local use.`)
  }
  return {
    port,
    dataDir: raw.dataDir ?? DEFAULT_DATA_DIR,
    databaseUrl: raw.databaseUrl ?? DEFAULT_DATABASE_URL,
    publicUrl,
    admins,
    allowInsecure,
    sessionDays: raw.sessionDays ?? 30,
    providers,
    ...meta
  }
}

/** Reads the file (if any), applies the environment and validates. `env` defaults to the process environment. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, fileContents?: string | null): ServerConfig {
  const file = env.CONFIG ?? DEFAULT_FILE
  let text: string | null
  if (fileContents !== undefined) text = fileContents
  else if (existsSync(file)) text = readFileSync(file, 'utf8')
  else if (env.CONFIG) throw new Error(`config: ${file} does not exist`)
  else text = null

  const fromFile = text === null ? null : asRecord(expandEnv(parse(text) ?? {}, env), 'config')
  const entries = collectEnv(env)
  const topKeys = Object.keys(RawConfigSchema.def.shape)
  const configuresFromEnv = entries.some((e) => {
    const key = matchKey(topKeys, e.segments[0])
    return key !== undefined && !RUNTIME_KEYS.has(key)
  })
  const base: ServerConfig['base'] = fromFile !== null || configuresFromEnv ? 'production' : 'development'
  const { value, topLevel } = applyEnv(RawConfigSchema, fromFile ?? (base === 'development' ? developmentDefaults() : {}), entries)
  const raw = parseRaw(value)
  const sources: Record<string, ConfigSource> = {}
  for (const key of topKeys) sources[key] = topLevel.has(key) ? 'env' : fromFile && key in fromFile ? 'file' : 'default'
  return buildConfig(raw, { file: text === null ? null : file, base, sources })
}

/** The effective configuration in the file's shape with secrets masked, for `admin config`. */
export function describeConfig(config: ServerConfig): Record<string, unknown> {
  const { port, dataDir, databaseUrl, publicUrl, admins, allowInsecure, sessionDays, providers } = config
  const raw = { port, dataDir, databaseUrl, publicUrl, admins, allowInsecure, sessionDays, auth: { providers } }
  return redact(RawConfigSchema, raw) as Record<string, unknown>
}
