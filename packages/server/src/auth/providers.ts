// Identity providers plug in here. Form providers (password, dev) render a form on
// the login page and handle its POST. Redirect providers (oidc, proxy) render a
// button that starts at /auth/login/:id/:provider/start; OIDC then returns through
// /auth/callback/:provider.
import { randomBytes } from 'node:crypto'
import * as oidc from 'openid-client'
import nodemailer, { type Transporter } from 'nodemailer'
import type { EmailProviderConfig, OidcProviderConfig, ProviderConfig, ProxyProviderConfig } from '../config.ts'
import type { Req, Res } from '../http.ts'
import { AuthError, type AuthService, normalizeEmail, sha256, type LoginAttempt, type User } from './service.ts'
import { RateLimiter } from './ratelimit.ts'
import { MIN_PASSWORD_LENGTH } from './password.ts'
import { escapeHtml as h } from './pages.ts'

export interface IdentityProvider {
  id: string
  kind: ProviderConfig['kind']
  label: string
  /** HTML fragment for the login page; `values` are the previously posted fields on error. */
  form(loginId: string, values: Record<string, string>, error: string | null): Promise<string> | string
  /** Form providers: handle the POST. Return the signed-in user, or a message to show while something else finishes (an emailed link). */
  submit?(attempt: LoginAttempt, fields: Record<string, string>): Promise<User | { message: string }>
  /** Magic-link providers: the emailed link was opened. */
  magic?(token: string): Promise<{ attempt: LoginAttempt; user: User }>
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

  async form(loginId: string, v: Record<string, string>, error: string | null): Promise<string> {
    // A server with no accounts yet opens on the create-account form, so the
    // first person does not bounce off "wrong email or password".
    const fresh = (await this.auth.countUsers()) === 0
    const signup = this.allowSelfSignup && (v.mode === 'signup' || (fresh && v.mode !== 'signin'))
    const action = `/auth/login/${loginId}/${this.id}`
    const freshHint = fresh
      ? this.allowSelfSignup
        ? '<p class="hint">This server has no accounts yet. The first account becomes the admin.</p>'
        : '<p class="hint">This server has no accounts yet. Create the first one with the admin CLI (<code>admin users add</code>) or an invite link.</p>'
      : ''
    return `
      <form method="post" action="${action}" class="card">
        <h2>${signup ? 'Create account' : 'Sign in'}</h2>
        ${freshHint}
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
    if (!user) {
      // With open sign-up anyone can create accounts, so pointing out a missing one gives nothing away.
      if (this.allowSelfSignup && !(await this.auth.findUserByEmail(email))) {
        throw new AuthError('No account with that email yet. Use "Create an account" below.', 401)
      }
      throw new AuthError('Wrong email or password', 401)
    }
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

/** Passwordless: emails a one-time link bound to the login attempt. */
class EmailProvider implements IdentityProvider {
  readonly kind = 'email' as const
  readonly label: string
  private readonly transport: Transporter
  /** Links per address: 3 per 15 minutes. */
  private readonly perAddress = new RateLimiter(3, 15 * 60 * 1000)

  constructor(
    readonly id: string,
    private readonly auth: AuthService,
    private readonly cfg: EmailProviderConfig,
    private readonly publicUrl: string,
    private readonly log: (msg: string) => void
  ) {
    this.label = cfg.label
    this.transport =
      cfg.transport === 'log' || !cfg.smtp
        ? nodemailer.createTransport({ jsonTransport: true })
        : nodemailer.createTransport({ host: cfg.smtp.host, port: cfg.smtp.port, secure: cfg.smtp.secure, auth: cfg.smtp.user ? { user: cfg.smtp.user, pass: cfg.smtp.pass } : undefined })
  }

  form(loginId: string, v: Record<string, string>, error: string | null): string {
    return `
      <form method="post" action="/auth/login/${loginId}/${this.id}" class="card">
        <h2>${h(this.label)}</h2>
        <p class="hint">No password. We email you a link that signs this device in.</p>
        ${error ? `<p class="error">${h(error)}</p>` : ''}
        <label>Email <input name="email" type="email" required value="${h(v.email ?? '')}"></label>
        <button type="submit">Send link</button>
      </form>`
  }

  async submit(attempt: LoginAttempt, f: Record<string, string>): Promise<{ message: string }> {
    const email = normalizeEmail(f.email ?? '')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AuthError('Enter a valid email address')
    if (this.perAddress.hit(email)) throw new AuthError('A link was sent recently; check your inbox or try again in a few minutes', 429)
    // Only people who may sign in get mail; others get the same message, so addresses cannot be probed.
    const known = await this.auth.findUserByEmail(email)
    const allowed = !!known || allowedDomain(email, this.cfg.allowedDomains)
    if (allowed && !known?.disabled) {
      const token = randomBytes(32).toString('base64url')
      await this.auth.setLoginMagic(attempt.id, sha256(token), email, this.id)
      const link = `${this.publicUrl}/auth/magic/${this.id}/${token}`
      const info = await this.transport.sendMail({
        from: this.cfg.from,
        to: email,
        subject: 'Your sign-in link',
        text: `Open this link to sign in ${attempt.clientName}:\n\n${link}\n\nIt works once and expires in 10 minutes. If you did not ask for it, ignore this email.`
      })
      if (this.cfg.transport === 'log') this.log(`magic link for ${email}: ${link}`)
      else this.log(`magic link sent to ${email} (${String(info.messageId ?? '')})`)
    } else {
      this.log(`magic link not sent to ${email}: ${known?.disabled ? 'account disabled' : 'domain not allowed and no account'}`)
    }
    return { message: `If ${email} can sign in here, a link is on its way. Open it on any device; this one signs in.` }
  }

  async magic(token: string): Promise<{ attempt: LoginAttempt; user: User }> {
    const attempt = await this.auth.getLoginByMagicToken(token)
    if (!attempt || !attempt.magicEmail) throw new AuthError('This link is invalid or has expired; start again from the app', 404)
    if (attempt.status !== 'pending') throw new AuthError('This link was already used', 409)
    const email = attempt.magicEmail
    const user = await this.auth.resolveIdentity(this.id, email, { email, name: email.split('@')[0] }, allowedDomain(email, this.cfg.allowedDomains))
    return { attempt, user }
  }
}

export function buildProviders(configs: Record<string, ProviderConfig>, auth: AuthService, publicUrl: string, log: (msg: string) => void = () => {}): IdentityProvider[] {
  const out: IdentityProvider[] = []
  for (const [id, c] of Object.entries(configs)) {
    if (!c.enabled) continue
    if (c.kind === 'password') out.push(new PasswordProvider(id, auth, c.allowSelfSignup))
    else if (c.kind === 'dev') out.push(new DevProvider(id, auth))
    else if (c.kind === 'oidc') out.push(new OidcProvider(id, auth, c, publicUrl))
    else if (c.kind === 'proxy') out.push(new ProxyProvider(id, auth, c))
    else if (c.kind === 'email') out.push(new EmailProvider(id, auth, c, publicUrl, log))
  }
  return out
}
