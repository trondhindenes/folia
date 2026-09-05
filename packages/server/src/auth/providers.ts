// Identity providers plug in here. Form providers (password, dev) render a form on
// the login page and handle its POST. Redirect providers (oidc, proxy) render a
// button that starts at /auth/login/:id/:provider/start; OIDC then returns through
// /auth/callback/:provider.
import * as oidc from 'openid-client'
import type { OidcProviderConfig, ProviderConfig, ProxyProviderConfig } from '../config.ts'
import type { Req, Res } from '../http.ts'
import { AuthError, type AuthService, normalizeEmail, type LoginAttempt, type User } from './service.ts'
import { MIN_PASSWORD_LENGTH } from './password.ts'
import { escapeHtml as h } from './pages.ts'

export interface IdentityProvider {
  id: string
  kind: ProviderConfig['kind']
  label: string
  /** HTML fragment for the login page; `values` are the previously posted fields on error. */
  form(loginId: string, values: Record<string, string>, error: string | null): string
  /** Form providers: handle the POST, return the signed-in user or throw AuthError. */
  submit?(attempt: LoginAttempt, fields: Record<string, string>): Promise<User>
  /** Redirect providers: either redirect the browser away or return the user straight away. */
  start?(attempt: LoginAttempt, req: Req, res: Res): Promise<User | null>
  /** OIDC: handle the return leg. */
  callback?(req: Req, url: URL): Promise<{ attempt: LoginAttempt; user: User }>
}

function allowedDomain(email: string, domains: string[]): boolean {
  const domain = email.split('@')[1]?.toLowerCase() ?? ''
  return domains.includes('*') || domains.includes(domain)
}

function buttonForm(loginId: string, id: string, label: string, error: string | null): string {
  return `
      <div class="card">
        ${error ? `<p class="error">${h(error)}</p>` : ''}
        <a class="button" href="/auth/login/${loginId}/${id}/start">${h(label)}</a>
      </div>`
}

class PasswordProvider implements IdentityProvider {
  readonly kind = 'password' as const
  readonly label = 'Email and password'

  constructor(
    readonly id: string,
    private readonly auth: AuthService,
    private readonly allowSelfSignup: boolean
  ) {}

  form(loginId: string, v: Record<string, string>, error: string | null): string {
    const signup = v.mode === 'signup' && this.allowSelfSignup
    const action = `/auth/login/${loginId}/${this.id}`
    return `
      <form method="post" action="${action}" class="card">
        <h2>${signup ? 'Create account' : 'Sign in'}</h2>
        ${error ? `<p class="error">${h(error)}</p>` : ''}
        <input type="hidden" name="mode" value="${signup ? 'signup' : 'signin'}">
        <label>Email <input name="email" type="email" required autofocus value="${h(v.email ?? '')}"></label>
        ${signup ? `<label>Name <input name="name" type="text" required value="${h(v.name ?? '')}"></label>` : ''}
        <label>Password <input name="password" type="password" required minlength="${signup ? MIN_PASSWORD_LENGTH : 1}"></label>
        <button type="submit">${signup ? 'Create account and sign in' : 'Sign in'}</button>
        ${
          this.allowSelfSignup
            ? `<p class="alt"><a href="/auth/login/${loginId}?mode=${signup ? 'signin' : 'signup'}">${signup ? 'I already have an account' : 'Create an account'}</a></p>`
            : ''
        }
      </form>`
  }

  async submit(_attempt: LoginAttempt, f: Record<string, string>): Promise<User> {
    const email = normalizeEmail(f.email ?? '')
    const password = f.password ?? ''
    if (f.mode === 'signup') {
      if (!this.allowSelfSignup) throw new AuthError('Self sign-up is disabled on this server', 403)
      if (password.length < MIN_PASSWORD_LENGTH) throw new AuthError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
      return this.auth.createUser({ email, name: f.name ?? '', password })
    }
    const user = await this.auth.verifyPassword(email, password)
    if (!user) throw new AuthError('Wrong email or password', 401)
    return user
  }
}

class DevProvider implements IdentityProvider {
  readonly kind = 'dev' as const
  readonly label = 'Development sign-in'

  constructor(
    readonly id: string,
    private readonly auth: AuthService
  ) {}

  form(loginId: string, v: Record<string, string>, error: string | null): string {
    return `
      <form method="post" action="/auth/login/${loginId}/${this.id}" class="card">
        <h2>Development sign-in</h2>
        <p class="hint">No secret. Any name signs in as <code>name@dev.local</code>.</p>
        ${error ? `<p class="error">${h(error)}</p>` : ''}
        <label>Name <input name="name" type="text" required autofocus value="${h(v.name ?? '')}"></label>
        <button type="submit">Sign in</button>
      </form>`
  }

  submit(_attempt: LoginAttempt, f: Record<string, string>): Promise<User> {
    const name = (f.name ?? '').trim()
    if (!/^[a-z0-9 ._-]{1,40}$/i.test(name)) throw new AuthError('Name may contain letters, digits, spaces, dots, dashes and underscores')
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    return this.auth.resolveIdentity(this.id, slug, { email: `${slug}@dev.local`, name }, true)
  }
}

/** Authorization code + PKCE against any OpenID Connect issuer. Discovery is lazy and cached. */
class OidcProvider implements IdentityProvider {
  readonly kind = 'oidc' as const
  readonly label: string
  private discovered: Promise<oidc.Configuration> | null = null

  constructor(
    readonly id: string,
    private readonly auth: AuthService,
    private readonly cfg: OidcProviderConfig,
    private readonly publicUrl: string
  ) {
    this.label = cfg.label
  }

  private get redirectUri(): string {
    return `${this.publicUrl}/auth/callback/${this.id}`
  }

  private configuration(): Promise<oidc.Configuration> {
    this.discovered ??= oidc
      .discovery(new URL(this.cfg.issuer), this.cfg.clientId, this.cfg.clientSecret, undefined, this.cfg.insecure ? { execute: [oidc.allowInsecureRequests] } : undefined)
      .catch((err: Error) => {
        this.discovered = null
        throw new AuthError(`${this.label} is not reachable right now (${err.message})`, 502)
      })
    return this.discovered
  }

  form(loginId: string, _v: Record<string, string>, error: string | null): string {
    return buttonForm(loginId, this.id, `Sign in with ${this.label}`, error)
  }

  async start(attempt: LoginAttempt, _req: Req, res: Res): Promise<User | null> {
    const config = await this.configuration()
    const verifier = oidc.randomPKCECodeVerifier()
    const state = oidc.randomState()
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: this.redirectUri,
      scope: this.cfg.scopes,
      state,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256'
    })
    await this.auth.setLoginOidc(attempt.id, state, verifier, this.id)
    res.writeHead(303, { location: url.href, 'cache-control': 'no-store' })
    res.end()
    return null
  }

  async callback(_req: Req, url: URL): Promise<{ attempt: LoginAttempt; user: User }> {
    const state = url.searchParams.get('state') ?? ''
    const attempt = await this.auth.getLoginByState(state)
    if (!attempt || !attempt.oidcVerifier) throw new AuthError('Unknown or expired sign-in; start again from the app', 404)
    if (attempt.status !== 'pending') throw new AuthError('This sign-in link was already used', 409)
    const config = await this.configuration()
    // The issuer may have redirected to http behind TLS termination; rebuild from publicUrl.
    const current = new URL(this.redirectUri)
    current.search = url.search
    let tokens: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>
    try {
      tokens = await oidc.authorizationCodeGrant(config, current, { pkceCodeVerifier: attempt.oidcVerifier, expectedState: state, idTokenExpected: true })
    } catch (err) {
      throw new AuthError(`${this.label} rejected the sign-in: ${(err as Error).message}`, 401)
    }
    const claims = tokens.claims()
    if (!claims?.sub) throw new AuthError(`${this.label} returned no identity`, 502)
    let email = pickEmail(claims)
    let name = typeof claims.name === 'string' ? claims.name : ''
    if (!email && tokens.access_token) {
      const info = await oidc.fetchUserInfo(config, tokens.access_token, claims.sub).catch(() => null)
      if (info) {
        email = pickEmail(info)
        name ||= typeof info.name === 'string' ? info.name : ''
      }
    }
    if (!email) throw new AuthError(`${this.label} did not provide an email address; add the email scope or claim`, 502)
    email = normalizeEmail(email)
    const user = await this.auth.resolveIdentity(this.id, claims.sub, { email, name: name || email.split('@')[0] }, allowedDomain(email, this.cfg.allowedDomains))
    return { attempt, user }
  }
}

function pickEmail(claims: Record<string, unknown>): string {
  for (const key of ['email', 'preferred_username', 'upn']) {
    const v = claims[key]
    if (typeof v === 'string' && v.includes('@')) return v
  }
  return ''
}

/** Trusts identity headers set by an authenticating reverse proxy on the start path. */
class ProxyProvider implements IdentityProvider {
  readonly kind = 'proxy' as const
  readonly label: string

  constructor(
    readonly id: string,
    private readonly auth: AuthService,
    private readonly cfg: ProxyProviderConfig
  ) {
    this.label = cfg.label
  }

  form(loginId: string, _v: Record<string, string>, error: string | null): string {
    return buttonForm(loginId, this.id, this.label, error)
  }

  async start(_attempt: LoginAttempt, req: Req): Promise<User | null> {
    const header = (name: string): string => {
      const v = req.headers[name]
      return (Array.isArray(v) ? v[0] : v)?.trim() ?? ''
    }
    const email = normalizeEmail(header(this.cfg.emailHeader))
    if (!email.includes('@')) {
      throw new AuthError(`No ${this.cfg.emailHeader} header: this path must be reached through the authenticating proxy`, 401)
    }
    const name = header(this.cfg.nameHeader) || email.split('@')[0]
    return this.auth.resolveIdentity(this.id, email, { email, name }, allowedDomain(email, this.cfg.allowedDomains))
  }
}

export function buildProviders(configs: Record<string, ProviderConfig>, auth: AuthService, publicUrl: string): IdentityProvider[] {
  const out: IdentityProvider[] = []
  for (const [id, c] of Object.entries(configs)) {
    if (!c.enabled) continue
    if (c.kind === 'password') out.push(new PasswordProvider(id, auth, c.allowSelfSignup))
    else if (c.kind === 'dev') out.push(new DevProvider(id, auth))
    else if (c.kind === 'oidc') out.push(new OidcProvider(id, auth, c, publicUrl))
    else if (c.kind === 'proxy') out.push(new ProxyProvider(id, auth, c))
  }
  return out
}
