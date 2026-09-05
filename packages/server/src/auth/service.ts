import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gt, isNull, lt, ne, sql } from 'drizzle-orm'
import type { ServerRole, SessionInfo, UserInfo } from '@ai-chat-tool/protocol'
import type { Db } from '../db/index.ts'
import { credentials, groupMembers, groups, identities, invites, loginAttempts, sessions, users } from '../db/schema.ts'
import type { ServerConfig } from '../config.ts'
import { DUMMY_HASH, hashPassword, verifyPassword } from './password.ts'

export type User = typeof users.$inferSelect
export type Session = typeof sessions.$inferSelect
export type LoginAttempt = typeof loginAttempts.$inferSelect

export const EVERYONE_GROUP = 'everyone'
const LOGIN_TTL_MS = 10 * 60 * 1000
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** Sliding expiry is only written back this often, so reads stay reads. */
const TOUCH_INTERVAL_MS = 60 * 60 * 1000

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function toUserInfo(u: User): UserInfo {
  return { id: u.id, email: u.email, name: u.displayName, role: u.role }
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message)
  }
}

export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly config: ServerConfig
  ) {}

  // ---- users -----------------------------------------------------------

  async ensureEveryoneGroup(): Promise<void> {
    await this.db.insert(groups).values({ name: EVERYONE_GROUP, builtin: true }).onConflictDoNothing()
  }

  listUsers(): Promise<User[]> {
    return this.db.select().from(users).orderBy(asc(users.createdAt))
  }

  async getUser(id: string): Promise<User | null> {
    const [u] = await this.db.select().from(users).where(eq(users.id, id))
    return u ?? null
  }

  async findUserByEmail(email: string): Promise<User | null> {
    const [u] = await this.db.select().from(users).where(eq(users.email, normalizeEmail(email)))
    return u ?? null
  }

  /**
   * Creates a user. The first user on the server becomes admin, as does anyone
   * listed under `admins` in config. Runs in one transaction with the users
   * table locked, so two concurrent first sign-ins cannot both become admin.
   */
  async createUser(input: { email: string; name: string; role?: ServerRole; password?: string }): Promise<User> {
    const email = normalizeEmail(input.email)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AuthError('Invalid email address')
    const name = input.name.trim() || email.split('@')[0]
    const passwordHash = input.password ? await hashPassword(input.password) : null
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE ${users} IN SHARE ROW EXCLUSIVE MODE`)
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(users)
      const role: ServerRole = input.role ?? (n === 0 || this.config.admins.includes(email) ? 'admin' : 'user')
      const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email))
      if (existing) throw new AuthError('A user with that email already exists', 409)
      const [u] = await tx.insert(users).values({ email, displayName: name, role }).returning()
      if (passwordHash) await tx.insert(credentials).values({ userId: u.id, passwordHash })
      const [everyone] = await tx.select({ id: groups.id }).from(groups).where(eq(groups.name, EVERYONE_GROUP))
      if (everyone) await tx.insert(groupMembers).values({ groupId: everyone.id, userId: u.id }).onConflictDoNothing()
      return u
    })
  }

  async updateUser(id: string, patch: { name?: string; role?: ServerRole; disabled?: boolean }): Promise<User> {
    const set: Partial<typeof users.$inferInsert> = {}
    if (patch.name !== undefined) set.displayName = patch.name.trim()
    if (patch.role !== undefined) set.role = patch.role
    if (patch.disabled !== undefined) set.disabled = patch.disabled
    if (patch.role === 'user' || patch.disabled) {
      const [{ n }] = await this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(users)
        .where(and(eq(users.role, 'admin'), eq(users.disabled, false), ne(users.id, id)))
      if (n === 0) throw new AuthError('Cannot remove the last active admin', 409)
    }
    const [u] = await this.db.update(users).set(set).where(eq(users.id, id)).returning()
    if (!u) throw new AuthError('User not found', 404)
    if (patch.disabled) {
      await this.db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt)))
    }
    return u
  }

  async setPassword(userId: string, password: string): Promise<void> {
    const passwordHash = await hashPassword(password)
    await this.db
      .insert(credentials)
      .values({ userId, passwordHash })
      .onConflictDoUpdate({ target: credentials.userId, set: { passwordHash, updatedAt: new Date() } })
  }

  async verifyPassword(email: string, password: string): Promise<User | null> {
    const user = await this.findUserByEmail(email)
    const [cred] = user ? await this.db.select().from(credentials).where(eq(credentials.userId, user.id)) : []
    const ok = await verifyPassword(password, cred?.passwordHash ?? DUMMY_HASH)
    return ok && user && cred ? user : null
  }

  /** Resolve an external identity to a user, creating both on first sight when allowed. */
  async resolveIdentity(provider: string, subject: string, claims: { email: string; name: string }, allowCreate: boolean): Promise<User> {
    const [link] = await this.db.select().from(identities).where(and(eq(identities.provider, provider), eq(identities.subject, subject)))
    if (link) {
      const u = await this.getUser(link.userId)
      if (!u) throw new AuthError('Identity points at a missing user', 500)
      return u
    }
    let user = await this.findUserByEmail(claims.email)
    if (!user) {
      if (!allowCreate) throw new AuthError('No account for this email; ask an admin for an invite', 403)
      user = await this.createUser({ email: claims.email, name: claims.name })
    }
    await this.db.insert(identities).values({ provider, subject, userId: user.id }).onConflictDoNothing()
    return user
  }

  // ---- sessions --------------------------------------------------------

  async createSession(userId: string, clientId: string, clientName: string): Promise<{ token: string; session: Session }> {
    const token = randomBytes(32).toString('base64url')
    const [session] = await this.db
      .insert(sessions)
      .values({ userId, tokenHash: sha256(token), clientId, clientName, expiresAt: this.expiry() })
      .returning()
    await this.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId))
    return { token, session }
  }

  private expiry(): Date {
    return new Date(Date.now() + this.config.sessionDays * 24 * 60 * 60 * 1000)
  }

  /** Bearer token to user and session, or null. Slides the expiry at most hourly. */
  async authenticate(token: string): Promise<{ user: User; session: Session } | null> {
    if (!token) return null
    const [row] = await this.db
      .select({ session: sessions, user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.tokenHash, sha256(token)))
    if (!row) return null
    const { session, user } = row
    const now = Date.now()
    if (session.revokedAt || session.expiresAt.getTime() < now || user.disabled) return null
    if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await this.db.update(sessions).set({ lastSeenAt: new Date(), expiresAt: this.expiry() }).where(eq(sessions.id, session.id))
    }
    return { user, session }
  }

  async listSessions(userId: string): Promise<SessionInfo[]> {
    const rows = await this.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
      .orderBy(desc(sessions.lastSeenAt))
    return rows.map((s) => ({
      id: s.id,
      clientId: s.clientId,
      clientName: s.clientName,
      createdAt: s.createdAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString()
    }))
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    await this.db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
  }

  // ---- login attempts (browser hand-off) --------------------------------

  async startLogin(input: { loginId: string; verifierHash: string; clientId: string; clientName: string }): Promise<LoginAttempt> {
    await this.db.delete(loginAttempts).where(lt(loginAttempts.expiresAt, new Date()))
    const [attempt] = await this.db
      .insert(loginAttempts)
      .values({
        id: input.loginId,
        verifierHash: input.verifierHash,
        clientId: input.clientId,
        clientName: input.clientName.slice(0, 120),
        expiresAt: new Date(Date.now() + LOGIN_TTL_MS)
      })
      .returning()
    return attempt
  }

  async getLogin(loginId: string): Promise<LoginAttempt | null> {
    const [a] = await this.db.select().from(loginAttempts).where(eq(loginAttempts.id, loginId))
    if (!a || a.expiresAt.getTime() < Date.now()) return null
    return a
  }

  /** Called by a provider once the person in the browser is known. */
  async completeLogin(attempt: LoginAttempt, user: User, provider: string): Promise<void> {
    if (attempt.status !== 'pending') throw new AuthError('This sign-in link was already used', 409)
    if (user.disabled) throw new AuthError('This account is disabled', 403)
    const { token, session } = await this.createSession(user.id, attempt.clientId, attempt.clientName)
    await this.db
      .update(loginAttempts)
      .set({ status: 'complete', sessionId: session.id, pendingToken: token, provider })
      .where(and(eq(loginAttempts.id, attempt.id), eq(loginAttempts.status, 'pending')))
  }

  async claimLogin(loginId: string, verifier: string): Promise<{ token: string; user: User }> {
    const attempt = await this.getLogin(loginId)
    if (!attempt) throw new AuthError('Unknown or expired sign-in', 404)
    if (attempt.verifierHash !== sha256(verifier)) throw new AuthError('Verifier mismatch', 403)
    if (attempt.status !== 'complete' || !attempt.pendingToken || !attempt.sessionId) throw new AuthError('Sign-in not completed yet', 409)
    const [session] = await this.db.select().from(sessions).where(eq(sessions.id, attempt.sessionId))
    const user = session ? await this.getUser(session.userId) : null
    if (!user) throw new AuthError('Session vanished', 500)
    await this.db.delete(loginAttempts).where(eq(loginAttempts.id, loginId))
    return { token: attempt.pendingToken, user }
  }

  // ---- invites ---------------------------------------------------------

  async createInvite(email: string, createdBy: string | null): Promise<{ id: string; url: string }> {
    const [inv] = await this.db
      .insert(invites)
      .values({ id: randomUUID(), email: normalizeEmail(email), createdBy, expiresAt: new Date(Date.now() + INVITE_TTL_MS) })
      .returning()
    return { id: inv.id, url: `${this.config.publicUrl}/invite/${inv.id}` }
  }

  async getInvite(id: string): Promise<typeof invites.$inferSelect | null> {
    const [inv] = await this.db.select().from(invites).where(eq(invites.id, id))
    if (!inv || inv.usedAt || inv.expiresAt.getTime() < Date.now()) return null
    return inv
  }

  /** Creates the invited account, or resets the password if the email already has one. */
  async acceptInvite(id: string, name: string, password: string): Promise<User> {
    const inv = await this.getInvite(id)
    if (!inv) throw new AuthError('This invite is invalid or has expired', 404)
    const existing = await this.findUserByEmail(inv.email)
    let user: User
    if (existing) {
      await this.setPassword(existing.id, password)
      user = existing
    } else {
      user = await this.createUser({ email: inv.email, name, password })
    }
    await this.db.update(invites).set({ usedAt: new Date() }).where(eq(invites.id, id))
    return user
  }
}
