import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { applyEnv, coerce, coerceStrings, collectEnv, matchKey, redact, resolvePath } from './config-env.ts'
import { DEFAULT_DATABASE_URL, DEFAULT_PORT, RawConfigSchema, describeConfig, expandEnv, loadConfig, type OidcProviderConfig } from './config.ts'

const microsoftFile = `
publicUrl: https://chat.example.com
admins: [Admin@Example.com]
auth:
  allowedDomains: [example.com]
  providers:
    microsoft:
      tenant: t1
      clientId: cid
      clientSecret: \${MS_CLIENT_SECRET}
`

/** loadConfig against an in-memory file so tests never touch config.yml on disk. */
const load = (env: Record<string, string>, file: string | null = null) => loadConfig(env, file)

describe('expandEnv', () => {
  it('substitutes ${VAR} and fails when unset', () => {
    assert.equal(expandEnv('a-${X}-b', { X: '1' }), 'a-1-b')
    assert.throws(() => expandEnv('${MISSING}', {}), /environment variable MISSING is not set/)
  })
  it('uses ${VAR:-default} when unset, including an empty default', () => {
    assert.equal(expandEnv('${X:-fallback}', {}), 'fallback')
    assert.equal(expandEnv('${X:-}', {}), '')
    assert.equal(expandEnv('${X:-fallback}', { X: 'set' }), 'set')
  })
  it('walks lists and mappings', () => {
    assert.deepEqual(expandEnv({ a: ['${X}'], b: { c: '${X}' } }, { X: 'v' }), { a: ['v'], b: { c: 'v' } })
  })
})

describe('environment naming', () => {
  it('matches segments to camelCase keys ignoring case and underscores', () => {
    assert.equal(matchKey(['clientSecret', 'clientId'], 'CLIENT_SECRET'), 'clientSecret')
    assert.equal(matchKey(['allowedDomains'], 'alloweddomains'), 'allowedDomains')
    assert.equal(matchKey(['my-sso'], 'MY_SSO'), 'my-sso')
    assert.equal(matchKey(['clientId'], 'CLIENT'), undefined)
  })
  it('collects prefixed variables and bare aliases, prefixed winning', () => {
    const entries = collectEnv({ AI_CHAT_PORT: '1', PORT: '2', DATABASE_URL: 'db', HOME: '/x', AI_CHAT_: 'ignored' })
    assert.deepEqual(
      entries.map((e) => [e.name, e.segments, e.value]),
      [
        ['AI_CHAT_PORT', ['PORT'], '1'],
        ['DATABASE_URL', ['DATABASE_URL'], 'db']
      ]
    )
  })
  it('resolves nested paths and creates provider ids lowercased', () => {
    const entry = { name: 'AI_CHAT_AUTH__PROVIDERS__MICROSOFT__CLIENT_SECRET', segments: ['AUTH', 'PROVIDERS', 'MICROSOFT', 'CLIENT_SECRET'], value: 's' }
    assert.deepEqual(resolvePath(RawConfigSchema, entry, {}).path, ['auth', 'providers', 'microsoft', 'clientSecret'])
  })
  it('matches an existing provider id by normalisation', () => {
    const entry = { name: 'AI_CHAT_AUTH__PROVIDERS__MY_SSO__ENABLED', segments: ['AUTH', 'PROVIDERS', 'MY_SSO', 'ENABLED'], value: 'false' }
    const current = { auth: { providers: { 'my-sso': { kind: 'oidc' } } } }
    assert.deepEqual(resolvePath(RawConfigSchema, entry, current).path, ['auth', 'providers', 'my-sso', 'enabled'])
  })
  it('rejects unknown keys, sections used as values and values used as sections', () => {
    const at = (name: string, value = 'x') => ({ name, segments: name.slice('AI_CHAT_'.length).split('__'), value })
    assert.throws(() => resolvePath(RawConfigSchema, at('AI_CHAT_PUBLICURL_TYPO'), {}), /no setting "PUBLICURL_TYPO" under the top level/)
    assert.throws(() => resolvePath(RawConfigSchema, at('AI_CHAT_AUTH'), {}), /auth is a section; set one of its keys/)
    assert.throws(() => resolvePath(RawConfigSchema, at('AI_CHAT_PORT__X'), {}), /port is a value, not a section/)
    assert.throws(() => resolvePath(RawConfigSchema, at('AI_CHAT_AUTH__PROVIDERS__X__NOPE'), {}), /no setting "NOPE" under auth.providers.x/)
  })
})

describe('coercion', () => {
  it('converts by leaf type', () => {
    assert.equal(coerce(z.boolean(), 'TRUE', 'w'), true)
    assert.equal(coerce(z.boolean().optional(), '0', 'w'), false)
    assert.equal(coerce(z.number().optional(), '42', 'w'), 42)
    assert.deepEqual(coerce(z.array(z.string()).optional(), 'a, b,,c ', 'w'), ['a', 'b', 'c'])
    assert.equal(coerce(z.string(), ' keep ', 'w'), ' keep ')
    assert.equal(coerce(z.enum(['smtp', 'log']), 'log', 'w'), 'log')
  })
  it('reports unconvertible values with the variable name', () => {
    assert.throws(() => coerce(z.boolean(), 'yes', 'config: environment variable X'), /environment variable X: expected true or false, got "yes"/)
    assert.throws(() => coerce(z.number(), 'abc', 'w'), /expected a number, got "abc"/)
    assert.throws(() => coerce(z.number(), '', 'w'), /expected a number/)
  })
  it('converts strings left by ${VAR} expansion in the file', () => {
    const out = coerceStrings(RawConfigSchema, { port: '9000', allowInsecure: 'true', admins: 'a@x.com, b@x.com', auth: { providers: { email: { smtp: { port: '25', secure: 'false' } } } } })
    assert.deepEqual(out, { port: 9000, allowInsecure: true, admins: ['a@x.com', 'b@x.com'], auth: { providers: { email: { smtp: { port: 25, secure: false } } } } })
  })
})

describe('applyEnv', () => {
  it('overlays without mutating the base and reports touched top-level keys', () => {
    const base = { publicUrl: 'https://a', auth: { providers: { microsoft: { tenant: 't' } } } }
    const { value, topLevel } = applyEnv(RawConfigSchema, base, collectEnv({ AI_CHAT_AUTH__PROVIDERS__MICROSOFT__CLIENT_ID: 'cid', AI_CHAT_SESSION_DAYS: '7' }))
    assert.deepEqual(value, { publicUrl: 'https://a', sessionDays: 7, auth: { providers: { microsoft: { tenant: 't', clientId: 'cid' } } } })
    assert.deepEqual([...topLevel].sort(), ['auth', 'sessionDays'])
    assert.deepEqual(base.auth.providers.microsoft, { tenant: 't' })
  })
})

describe('loadConfig', () => {
  it('runs on development defaults with no file and only runtime variables', () => {
    const c = load({ AI_CHAT_PORT: '9000', DATABASE_URL: 'postgres://u:p@h/db', AI_CHAT_DATA_DIR: '/data' })
    assert.equal(c.base, 'development')
    assert.equal(c.file, null)
    assert.equal(c.port, 9000)
    assert.equal(c.publicUrl, 'http://localhost:9000')
    assert.equal(c.databaseUrl, 'postgres://u:p@h/db')
    assert.equal(c.dataDir, '/data')
    assert.equal(c.allowInsecure, true)
    assert.deepEqual(c.providers.password, { kind: 'password', enabled: true, allowSelfSignup: true })
    assert.equal(c.sources.port, 'env')
    assert.equal(c.sources.databaseUrl, 'env')
    assert.equal(c.sources.publicUrl, 'default')
  })
  it('falls back to the built-in port and database', () => {
    const c = load({})
    assert.equal(c.port, DEFAULT_PORT)
    assert.equal(c.databaseUrl, DEFAULT_DATABASE_URL)
  })
  it('switches to production defaults as soon as a non-runtime variable is set', () => {
    assert.throws(() => load({ AI_CHAT_PUBLIC_URL: 'https://chat.example.com' }), /no auth provider is enabled/)
  })
  it('configures a provider from the environment alone', () => {
    const c = load({
      AI_CHAT_PUBLIC_URL: 'https://chat.example.com',
      AI_CHAT_AUTH__ALLOWED_DOMAINS: 'Example.com',
      AI_CHAT_AUTH__PROVIDERS__MICROSOFT__TENANT: 't1',
      AI_CHAT_AUTH__PROVIDERS__MICROSOFT__CLIENT_ID: 'cid',
      AI_CHAT_AUTH__PROVIDERS__MICROSOFT__CLIENT_SECRET: 'sec'
    })
    assert.equal(c.base, 'production')
    const ms = c.providers.microsoft as OidcProviderConfig
    assert.equal(ms.kind, 'oidc')
    assert.equal(ms.preset, 'microsoft')
    assert.equal(ms.issuer, 'https://login.microsoftonline.com/t1/v2.0')
    assert.deepEqual(ms.allowedDomains, ['example.com'])
    assert.equal(c.sources.auth, 'env')
  })
  it('lets the environment override and extend the file', () => {
    const c = load(
      { MS_CLIENT_SECRET: 'from-file-var', AI_CHAT_AUTH__PROVIDERS__MICROSOFT__CLIENT_SECRET: 'from-env', AI_CHAT_AUTH__PROVIDERS__DEV__ENABLED: 'true', AI_CHAT_SESSION_DAYS: '1' },
      microsoftFile
    )
    assert.equal(c.base, 'production')
    assert.equal((c.providers.microsoft as OidcProviderConfig).clientSecret, 'from-env')
    assert.deepEqual(c.providers.dev, { kind: 'dev', enabled: true })
    assert.equal(c.sessionDays, 1)
    assert.deepEqual(c.admins, ['admin@example.com'])
    assert.equal(c.sources.publicUrl, 'file')
    assert.equal(c.sources.sessionDays, 'env')
    assert.equal(c.sources.allowInsecure, 'default')
  })
  it('turns a file provider off from the environment', () => {
    const c = load({ MS_CLIENT_SECRET: 's', AI_CHAT_AUTH__PROVIDERS__MICROSOFT__ENABLED: 'false', AI_CHAT_AUTH__PROVIDERS__PASSWORD__ENABLED: 'true' }, microsoftFile)
    assert.equal(c.providers.microsoft.enabled, false)
    assert.equal(c.providers.password.enabled, true)
  })
  it('rejects unknown keys in the file and keys that do not apply to a provider kind', () => {
    assert.throws(() => load({}, 'publicUrl: https://x\nsessionDay: 3\nauth: { providers: { dev: {} } }'), /config: top level: unknown key "sessionDay"/)
    assert.throws(() => load({}, 'auth: { providers: { password: { tenant: t } } }'), /auth.providers.password: "tenant" does not apply to kind password/)
  })
  it('keeps the existing validation messages', () => {
    assert.throws(() => load({}, 'auth: { providers: { microsoft: { tenant: t, clientId: c } } }'), /auth.providers.microsoft: clientSecret is required/)
    assert.throws(() => load({}, 'publicUrl: http://x\nauth: { providers: { password: {} } }'), /publicUrl http:\/\/x is not https/)
    assert.throws(() => load({}, 'sessionDays: -1\nallowInsecure: true\nauth: { providers: { password: {} } }'), /config: sessionDays:/)
    assert.throws(() => load({}, 'auth: { providers: { weird: { kind: nope } } }'), /auth.providers.weird.kind: Invalid option/)
  })
  it('accepts a number or boolean written as a string in the file, as ${VAR} produces', () => {
    const c = load({ SMTP_PORT: '2525' }, 'allowInsecure: "true"\nauth: { providers: { email: { transport: smtp, smtp: { host: h, port: "${SMTP_PORT}" } } } }')
    assert.equal(c.allowInsecure, true)
    assert.equal(c.providers.email.kind === 'email' && c.providers.email.smtp?.port, 2525)
  })
  it('fails when CONFIG points at a missing file', () => {
    assert.throws(() => loadConfig({ CONFIG: '/nonexistent/config.yml' }), /does not exist/)
  })
})

describe('describeConfig', () => {
  it('masks secrets and the database password only', () => {
    const c = load(
      { MS_CLIENT_SECRET: 'sec', DATABASE_URL: 'postgres://user:pw@host:5432/db', AI_CHAT_AUTH__PROVIDERS__EMAIL__TRANSPORT: 'smtp', AI_CHAT_AUTH__PROVIDERS__EMAIL__SMTP__HOST: 'h', AI_CHAT_AUTH__PROVIDERS__EMAIL__SMTP__PASS: 'pw2' },
      microsoftFile
    )
    const d = describeConfig(c) as { databaseUrl: string; auth: { providers: Record<string, Record<string, unknown>> } }
    assert.equal(d.databaseUrl, 'postgres://user:***@host:5432/db')
    assert.equal(d.auth.providers.microsoft.clientSecret, '***')
    assert.equal(d.auth.providers.microsoft.clientId, 'cid')
    assert.equal((d.auth.providers.email.smtp as { pass: string }).pass, '***')
    assert.deepEqual(redact(RawConfigSchema, { databaseUrl: 'postgres://h/db' }), { databaseUrl: 'postgres://h/db' })
  })
})
