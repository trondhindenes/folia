// Identity providers plug in here. Each renders its part of the login page and
// handles the form it posted. Providers that start with a redirect (OIDC, proxy)
// will extend this interface with start/callback handlers.
import type { ProviderConfig } from '../config.ts'
import { AuthError, type AuthService, normalizeEmail, type LoginAttempt, type User } from './service.ts'
import { MIN_PASSWORD_LENGTH } from './password.ts'
import { escapeHtml as h } from './pages.ts'

export interface IdentityProvider {
  id: string
  kind: ProviderConfig['kind']
  label: string
  /** HTML fragment for the login page; `values` are the previously posted fields on error. */
  form(loginId: string, values: Record<string, string>, error: string | null): string
  /** Handles the form POST. Returns the signed-in user or throws AuthError. */
  submit(attempt: LoginAttempt, fields: Record<string, string>): Promise<User>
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

export function buildProviders(configs: Record<string, ProviderConfig>, auth: AuthService): IdentityProvider[] {
  const out: IdentityProvider[] = []
  for (const [id, c] of Object.entries(configs)) {
    if (!c.enabled) continue
    if (c.kind === 'password') out.push(new PasswordProvider(id, auth, c.allowSelfSignup))
    else if (c.kind === 'dev') out.push(new DevProvider(id, auth))
  }
  return out
}
