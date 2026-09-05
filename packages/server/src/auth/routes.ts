// HTTP routes for sign-in, sessions, invites and admin user management.
import type { ClaimLoginBody, LoginPollResponse, MeResponse, ServerRole, StartLoginBody, StartLoginResponse } from '@ai-chat-tool/protocol'
import type { ServerConfig } from '../config.ts'
import { HttpError, bearer, clientIp, cookies, html, json, readForm, readJson, redirect, setCookie, wantsHtml, type Req, type Res } from '../http.ts'
import { donePage, invitePage, loginPage, messagePage } from './pages.ts'
import { MIN_PASSWORD_LENGTH } from './password.ts'
import type { IdentityProvider } from './providers.ts'
import { RateLimiter } from './ratelimit.ts'
import { AuthError, type AuthService, type LoginAttempt, type Session, type User, sha256, toUserInfo } from './service.ts'

export interface Principal {
  user: User
  session: Session
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const ADMIN_COOKIE = 'admin_session'

export class AuthRoutes {
  /** Login form submissions per ip: 20 per 15 minutes. */
  private readonly formLimiter = new RateLimiter(20, 15 * 60 * 1000)
  /** Claim attempts per login id, so a verifier cannot be brute forced. */
  private readonly claimLimiter = new RateLimiter(5, 10 * 60 * 1000)

  constructor(
    private readonly auth: AuthService,
    private readonly providers: IdentityProvider[],
    private readonly config: ServerConfig,
    private readonly log: (msg: string) => void
  ) {}

  /** Paths that need no session. */
  isPublic(parts: string[]): boolean {
    return parts[0] === 'auth' || parts[0] === 'invite'
  }

  /** Resolves the bearer token on a request; null when absent or invalid. Only the admin pages may use the cookie. */
  principal(req: Req, allowCookie = false): Promise<Principal | null> {
    const token = bearer(req) ?? (allowCookie ? cookies(req)[ADMIN_COOKIE] : undefined)
    return token ? this.auth.authenticate(token) : Promise.resolve(null)
  }

  /** Session cookie for the admin pages, scoped to /admin so the API never sees it. */
  setAdminCookie(res: Res, token: string | null): void {
    setCookie(res, ADMIN_COOKIE, token ?? '', { path: '/admin', maxAge: token ? this.config.sessionDays * 24 * 60 * 60 : 0, secure: this.config.publicUrl.startsWith('https://') })
  }

  /** A person signed in on the login page: give the app its token to claim, or the browser its cookie. */
  private async finish(attempt: LoginAttempt, user: User, provider: IdentityProvider, res: Res): Promise<boolean> {
    await this.auth.completeLogin(attempt, user, provider.id)
    this.log(`browser sign-in via ${provider.id}: ${user.email}${this.auth.isBrowserLogin(attempt) ? ' (admin pages)' : ''}`)
    if (this.auth.isBrowserLogin(attempt)) {
      this.setAdminCookie(res, await this.auth.takeBrowserToken(attempt.id))
      redirect(res, '/admin')
      return true
    }
    return html(res, 200, donePage(user.displayName)), true
  }

  /** Returns true when the request was handled. */
  async handle(req: Req, res: Res, url: URL, parts: string[], principal: Principal | null): Promise<boolean> {
    const method = req.method ?? 'GET'
    try {
      if (parts[0] === 'auth') return await this.handleAuth(req, res, url, parts, method, principal)
      if (parts[0] === 'invite' && parts[1]) return await this.handleInvite(req, res, parts[1], method)
      if (parts[0] === 'me' && method === 'GET' && parts.length === 1) {
        const p = this.require(principal)
        const body: MeResponse = {
          user: toUserInfo(p.user),
          session: {
            id: p.session.id,
            clientId: p.session.clientId,
            clientName: p.session.clientName,
            createdAt: p.session.createdAt.toISOString(),
            lastSeenAt: p.session.lastSeenAt.toISOString()
          }
        }
        return json(res, 200, body), true
      }
      if (parts[0] === 'sessions') {
        const p = this.require(principal)
        if (method === 'GET' && parts.length === 1) return json(res, 200, await this.auth.listSessions(p.user.id)), true
        if (method === 'DELETE' && parts[1] && UUID.test(parts[1])) {
          await this.auth.revokeSession(p.user.id, parts[1])
          return json(res, 200, { ok: true }), true
        }
      }
      if (parts[0] === 'directory' && method === 'GET' && parts.length === 1) {
        this.require(principal)
        return json(res, 200, await this.auth.directory()), true
      }
      if (parts[0] === 'groups' && method === 'GET' && parts[1] && UUID.test(parts[1]) && parts[2] === 'members') {
        this.require(principal)
        return json(res, 200, await this.auth.groupMembers(parts[1])), true
      }
      if (parts[0] === 'admin') return await this.handleAdmin(req, res, parts, method, principal)
      return false
    } catch (err) {
      if (err instanceof AuthError || err instanceof HttpError) {
        if (wantsHtml(req)) html(res, err.status, messagePage('Sign-in problem', err.message))
        else json(res, err.status, { error: err.message })
        return true
      }
      throw err
    }
  }

  private require(principal: Principal | null): Principal {
    if (!principal) throw new HttpError(401, 'Sign in required')
    return principal
  }

  private requireAdmin(principal: Principal | null): Principal {
    const p = this.require(principal)
    if (p.user.role !== 'admin') throw new HttpError(403, 'Admin only')
    return p
  }

  /** Every provider's section; posted values and the error go only to the provider that produced them. */
  private forms(loginId: string, values: Record<string, string>, error: string | null, from?: IdentityProvider): Promise<string[]> {
    return Promise.all(this.providers.map((p) => p.form(loginId, !from || p === from ? values : {}, p === from ? error : null)))
  }

  private provider(id: string): IdentityProvider {
    const p = this.providers.find((x) => x.id === id)
    if (!p) throw new HttpError(404, 'Unknown sign-in method')
    return p
  }

  // ---- /auth ------------------------------------------------------------

  private async handleAuth(req: Req, res: Res, url: URL, parts: string[], method: string, principal: Principal | null): Promise<boolean> {
    // POST /auth/login: the app registers a login attempt.
    if (parts.length === 2 && parts[1] === 'login' && method === 'POST') {
      const body = await readJson<StartLoginBody>(req)
      if (!UUID.test(body.loginId ?? '') || !/^[0-9a-f]{64}$/.test(body.verifierHash ?? '') || !body.clientId) {
        throw new HttpError(400, 'loginId (uuid), verifierHash (sha256 hex) and clientId required')
      }
      const attempt = await this.auth.startLogin({
        loginId: body.loginId,
        verifierHash: body.verifierHash,
        clientId: String(body.clientId).slice(0, 80),
        clientName: String(body.clientName ?? 'app')
      })
      const out: StartLoginResponse = { url: `${this.config.publicUrl}/auth/login/${attempt.id}`, expiresAt: attempt.expiresAt.toISOString() }
      return json(res, 201, out), true
    }

    // GET /auth/magic/:provider/:token: an emailed sign-in link was opened.
    if (parts.length === 4 && parts[1] === 'magic' && method === 'GET') {
      const provider = this.provider(parts[2])
      if (!provider.magic) throw new HttpError(404, 'Not found')
      if (this.claimLimiter.hit('magic:' + clientIp(req))) throw new HttpError(429, 'Too many attempts')
      const { attempt, user } = await provider.magic(parts[3])
      return this.finish(attempt, user, provider, res)
    }

    // GET /auth/callback/:provider: the OIDC return leg (state identifies the attempt).
    if (parts.length === 3 && parts[1] === 'callback' && method === 'GET') {
      const provider = this.provider(parts[2])
      if (!provider.callback) throw new HttpError(404, 'Not found')
      const oidcError = url.searchParams.get('error')
      if (oidcError) throw new AuthError(`${provider.label}: ${url.searchParams.get('error_description') ?? oidcError}`, 401)
      const { attempt, user } = await provider.callback(req, url)
      return this.finish(attempt, user, provider, res)
    }

    if (parts[1] === 'logout' && method === 'POST') {
      const p = this.require(principal)
      await this.auth.revokeSession(p.user.id, p.session.id)
      this.log(`signed out ${p.user.displayName} (${p.session.clientName})`)
      return json(res, 200, { ok: true }), true
    }

    const loginId = parts[1] === 'login' ? parts[2] : undefined
    if (!loginId || !UUID.test(loginId)) return false
    const attempt = await this.auth.getLogin(loginId)

    // GET /auth/login/:id: browser gets the page, the app polls for status.
    if (parts.length === 3 && method === 'GET') {
      if (!wantsHtml(req)) {
        const out: LoginPollResponse = { status: attempt?.status ?? 'claimed' }
        return json(res, attempt ? 200 : 404, attempt ? out : { ...out, error: 'Unknown or expired sign-in' }), true
      }
      if (!attempt) return html(res, 404, messagePage('Sign-in expired', 'Start again from the app.')), true
      if (attempt.status !== 'pending') return html(res, 200, donePage('this device')), true
      const values = Object.fromEntries(url.searchParams)
      return html(res, 200, loginPage(attempt.clientName, await this.forms(loginId, values, null))), true
    }

    // POST /auth/login/:id/claim: the app collects the token.
    if (parts.length === 4 && parts[3] === 'claim' && method === 'POST') {
      if (this.claimLimiter.hit(loginId)) throw new HttpError(429, 'Too many claim attempts')
      const body = await readJson<ClaimLoginBody>(req)
      const { token, user } = await this.auth.claimLogin(loginId, String(body.verifier ?? ''))
      this.log(`signed in ${user.displayName} <${user.email}> (${attempt?.clientName ?? 'app'})`)
      return json(res, 200, { token, user: toUserInfo(user) }), true
    }

    // GET /auth/login/:id/:provider/start: redirect providers (oidc, proxy).
    if (parts.length === 5 && parts[4] === 'start' && method === 'GET') {
      const provider = this.provider(parts[3])
      if (!provider.start) throw new HttpError(404, 'Not found')
      if (!attempt) return html(res, 404, messagePage('Sign-in expired', 'Start again from the app.')), true
      if (attempt.status !== 'pending') return html(res, 200, donePage('this device')), true
      try {
        const user = await provider.start(attempt, req, res)
        if (!user) return true // redirected away
        return await this.finish(attempt, user, provider, res)
      } catch (err) {
        if (!(err instanceof AuthError)) throw err
        this.log(`sign-in refused via ${provider.id} from ${clientIp(req)}: ${err.message}`)
        return html(res, err.status, loginPage(attempt.clientName, await this.forms(loginId, {}, err.message, provider))), true
      }
    }

    // POST /auth/login/:id/:provider: a form on the login page.
    if (parts.length === 4 && method === 'POST') {
      const provider = this.provider(parts[3])
      if (!provider.submit) throw new HttpError(405, 'This sign-in method does not take a form')
      if (!attempt) return html(res, 404, messagePage('Sign-in expired', 'Start again from the app.')), true
      if (attempt.status !== 'pending') return html(res, 200, donePage('this device')), true
      const ip = clientIp(req)
      if (this.formLimiter.hit(ip)) return html(res, 429, messagePage('Slow down', 'Too many attempts, try again in a few minutes.')), true
      const fields = await readForm(req)
      try {
        const result = await provider.submit(attempt, fields)
        if ('message' in result) return html(res, 200, messagePage('Check your inbox', result.message)), true
        this.formLimiter.clear(ip)
        return await this.finish(attempt, result, provider, res)
      } catch (err) {
        if (!(err instanceof AuthError)) throw err
        this.log(`sign-in refused via ${provider.id} from ${ip}: ${err.message}`)
        const { password: _drop, ...values } = fields
        return html(res, err.status, loginPage(attempt.clientName, await this.forms(loginId, values, err.message, provider))), true
      }
    }
    return false
  }

  // ---- /invite/:id ------------------------------------------------------

  private async handleInvite(req: Req, res: Res, id: string, method: string): Promise<boolean> {
    if (!UUID.test(id)) return false
    const inv = await this.auth.getInvite(id)
    if (!inv) return html(res, 404, messagePage('Invite not valid', 'This invite link has expired or was already used.')), true
    if (method === 'GET') return html(res, 200, invitePage(id, inv.email, {}, null)), true
    if (method === 'POST') {
      if (this.formLimiter.hit(clientIp(req))) return html(res, 429, messagePage('Slow down', 'Too many attempts, try again in a few minutes.')), true
      const f = await readForm(req)
      if ((f.password ?? '').length < MIN_PASSWORD_LENGTH) return html(res, 400, invitePage(id, inv.email, f, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)), true
      try {
        const user = await this.auth.acceptInvite(id, f.name ?? '', f.password)
        this.log(`invite accepted by ${user.email}`)
        return html(res, 200, messagePage('Account ready', `${user.displayName}, your account is set up. Open the app and choose Sign in.`)), true
      } catch (err) {
        if (!(err instanceof AuthError)) throw err
        return html(res, err.status, invitePage(id, inv.email, f, err.message)), true
      }
    }
    return false
  }

  // ---- /admin -----------------------------------------------------------

  private async handleAdmin(req: Req, res: Res, parts: string[], method: string, principal: Principal | null): Promise<boolean> {
    const admin = this.requireAdmin(principal)
    if (parts[1] === 'users') {
      if (method === 'GET' && parts.length === 2) {
        const list = await this.auth.listUsers()
        return json(res, 200, list.map((u) => ({ ...toUserInfo(u), disabled: u.disabled, createdAt: u.createdAt.toISOString(), lastLoginAt: u.lastLoginAt?.toISOString() ?? null }))), true
      }
      if (method === 'POST' && parts.length === 2) {
        const b = await readJson<{ email: string; name?: string; role?: ServerRole; password?: string }>(req)
        if (b.password !== undefined && b.password.length < MIN_PASSWORD_LENGTH) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
        const u = await this.auth.createUser({ email: String(b.email ?? ''), name: String(b.name ?? ''), role: b.role === 'admin' ? 'admin' : 'user', password: b.password })
        this.log(`admin ${admin.user.email} created user ${u.email}`)
        return json(res, 201, toUserInfo(u)), true
      }
      if (parts[2] && UUID.test(parts[2]) && parts.length === 3 && method === 'PATCH') {
        const b = await readJson<{ name?: string; role?: ServerRole; disabled?: boolean }>(req)
        if (b.role !== undefined && b.role !== 'admin' && b.role !== 'user') throw new HttpError(400, 'role must be admin or user')
        const u = await this.auth.updateUser(parts[2], { name: b.name, role: b.role, disabled: b.disabled })
        this.log(`admin ${admin.user.email} updated user ${u.email}: ${JSON.stringify(b)}`)
        return json(res, 200, toUserInfo(u)), true
      }
      if (parts[2] && UUID.test(parts[2]) && parts[3] === 'password' && method === 'POST') {
        const b = await readJson<{ password: string }>(req)
        if ((b.password ?? '').length < MIN_PASSWORD_LENGTH) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
        await this.auth.setPassword(parts[2], b.password)
        return json(res, 200, { ok: true }), true
      }
    }
    if (parts[1] === 'groups') {
      if (method === 'GET' && parts.length === 2) return json(res, 200, await this.auth.listGroups()), true
      if (method === 'POST' && parts.length === 2) {
        const b = await readJson<{ name: string }>(req)
        const g = await this.auth.createGroup(String(b.name ?? ''))
        this.log(`admin ${admin.user.email} created group "${g.name}"`)
        return json(res, 201, { id: g.id, name: g.name, builtin: g.builtin, memberCount: 0 }), true
      }
      const groupId = parts[2]
      if (!groupId || !UUID.test(groupId)) return false
      if (method === 'PATCH' && parts.length === 3) {
        const b = await readJson<{ name: string }>(req)
        await this.auth.renameGroup(groupId, String(b.name ?? ''))
        return json(res, 200, { ok: true }), true
      }
      if (method === 'DELETE' && parts.length === 3) {
        await this.auth.deleteGroup(groupId)
        this.log(`admin ${admin.user.email} deleted group ${groupId}`)
        return json(res, 200, { ok: true }), true
      }
      if (parts[3] === 'members' && method === 'POST' && parts.length === 4) {
        const b = await readJson<{ userId?: string; email?: string }>(req)
        const user = b.userId ? await this.auth.getUser(b.userId) : b.email ? await this.auth.findUserByEmail(b.email) : null
        if (!user) throw new HttpError(404, 'User not found')
        await this.auth.addGroupMember(groupId, user.id)
        this.log(`admin ${admin.user.email} added ${user.email} to group ${groupId}`)
        return json(res, 200, { ok: true }), true
      }
      if (parts[3] === 'members' && method === 'DELETE' && parts[4] && UUID.test(parts[4])) {
        await this.auth.removeGroupMember(groupId, parts[4])
        return json(res, 200, { ok: true }), true
      }
    }
    if (parts[1] === 'invites' && method === 'POST' && parts.length === 2) {
      const b = await readJson<{ email: string }>(req)
      if (!b.email) throw new HttpError(400, 'email required')
      const inv = await this.auth.createInvite(b.email, admin.user.id)
      this.log(`admin ${admin.user.email} invited ${b.email}`)
      return json(res, 201, inv), true
    }
    return false
  }
}

/** Constant-time-ish comparison helper exported for tests of the verifier flow. */
export function verifierHash(verifier: string): string {
  return sha256(verifier)
}
