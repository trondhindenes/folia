// Who may see and change a shared chat. Grants come from share.grant /
// share.revoke events and are materialised into chat_access; everything the
// server enforces reads from that table plus chats.owner_id.
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { ChatAccess, Grant, GrantRole, Principal, ShareRole, SharedChatListing } from '@ai-chat-tool/protocol'
import type { Db } from './db/index.ts'
import { chatAccess, chats, groupMembers, groups, pendingGrants, users } from './db/schema.ts'
import { EVERYONE_GROUP, normalizeEmail } from './auth/service.ts'

export interface Actor {
  id: string
  role: 'admin' | 'user'
}

const RANK: Record<ShareRole, number> = { viewer: 1, member: 2, owner: 3 }

export function atLeast(role: ShareRole | null, needed: ShareRole): boolean {
  return role !== null && RANK[role] >= RANK[needed]
}

export class AccessService {
  constructor(private readonly db: Db) {}

  private async everyoneId(): Promise<string> {
    const [g] = await this.db.select({ id: groups.id }).from(groups).where(eq(groups.name, EVERYONE_GROUP))
    if (!g) throw new Error('everyone group missing')
    return g.id
  }

  /** Chats from before ownership existed stay visible to everyone. Idempotent. */
  async backfillLegacy(): Promise<number> {
    const everyone = await this.everyoneId()
    const legacy = await this.db
      .select({ chatId: chats.chatId })
      .from(chats)
      .where(and(sql`${chats.ownerId} IS NULL`, sql`NOT EXISTS (SELECT 1 FROM ${chatAccess} a WHERE a.chat_id = ${chats.chatId})`))
    if (!legacy.length) return 0
    await this.db
      .insert(chatAccess)
      .values(legacy.map((c) => ({ chatId: c.chatId, principalType: 'group' as const, principalId: everyone, role: 'member' as const, grantedBy: null })))
      .onConflictDoNothing()
    return legacy.length
  }

  private async groupIds(userId: string): Promise<string[]> {
    const rows = await this.db.select({ id: groupMembers.groupId }).from(groupMembers).where(eq(groupMembers.userId, userId))
    return rows.map((r) => r.id)
  }

  /** Grants that apply to this user, directly or through a group. */
  private async grantsFor(userId: string, chatId?: string): Promise<{ chatId: string; role: GrantRole }[]> {
    const gids = await this.groupIds(userId)
    const principal = gids.length
      ? sql`((${chatAccess.principalType} = 'user' AND ${chatAccess.principalId} = ${userId}) OR (${chatAccess.principalType} = 'group' AND ${chatAccess.principalId} IN ${gids}))`
      : sql`(${chatAccess.principalType} = 'user' AND ${chatAccess.principalId} = ${userId})`
    return this.db
      .select({ chatId: chatAccess.chatId, role: chatAccess.role })
      .from(chatAccess)
      .where(chatId ? and(eq(chatAccess.chatId, chatId), principal) : principal)
  }

  async roleFor(chatId: string, actor: Actor): Promise<ShareRole | null> {
    if (actor.role === 'admin') return 'owner'
    const [chat] = await this.db.select({ ownerId: chats.ownerId, closedAt: chats.closedAt }).from(chats).where(eq(chats.chatId, chatId))
    if (!chat) return null
    if (chat.ownerId === actor.id) return 'owner'
    if (chat.closedAt) return null
    let best: ShareRole | null = null
    for (const g of await this.grantsFor(actor.id, chatId)) if (!best || RANK[g.role] > RANK[best]) best = g.role
    return best
  }

  /** Every chat the actor can see, newest first, with their role on each. */
  async listFor(actor: Actor): Promise<SharedChatListing[]> {
    const rows = await this.db
      .select({ chat: chats, ownerName: users.displayName })
      .from(chats)
      .leftJoin(users, eq(users.id, chats.ownerId))
      .orderBy(desc(chats.updatedAt))
    const roles = new Map<string, ShareRole>()
    if (actor.role !== 'admin') {
      for (const g of await this.grantsFor(actor.id)) {
        const cur = roles.get(g.chatId)
        if (!cur || RANK[g.role] > RANK[cur]) roles.set(g.chatId, g.role)
      }
    }
    const out: SharedChatListing[] = []
    for (const { chat, ownerName } of rows) {
      const owner = actor.role === 'admin' || chat.ownerId === actor.id
      const role: ShareRole | null = owner ? 'owner' : chat.closedAt ? null : (roles.get(chat.chatId) ?? null)
      if (!role) continue
      out.push({ chatId: chat.chatId, title: chat.title, seq: chat.seq, updatedAt: chat.updatedAt.toISOString(), ownerId: chat.ownerId, ownerName: ownerName ?? null, role, closed: !!chat.closedAt })
    }
    return out
  }

  async listing(chatId: string, actor: Actor): Promise<SharedChatListing | null> {
    const role = await this.roleFor(chatId, actor)
    if (!role) return null
    const [row] = await this.db
      .select({ chat: chats, ownerName: users.displayName })
      .from(chats)
      .leftJoin(users, eq(users.id, chats.ownerId))
      .where(eq(chats.chatId, chatId))
    if (!row) return null
    return { chatId, title: row.chat.title, seq: row.chat.seq, updatedAt: row.chat.updatedAt.toISOString(), ownerId: row.chat.ownerId, ownerName: row.ownerName ?? null, role, closed: !!row.chat.closedAt }
  }

  /** Ids of every user who can currently see the chat (owner, direct grants, group members). Admins are not included. */
  async usersWithAccess(chatId: string): Promise<Set<string>> {
    const out = new Set<string>()
    const [chat] = await this.db.select({ ownerId: chats.ownerId, closedAt: chats.closedAt }).from(chats).where(eq(chats.chatId, chatId))
    if (chat?.ownerId) out.add(chat.ownerId)
    if (chat?.closedAt) return out
    const rows = await this.db.select().from(chatAccess).where(eq(chatAccess.chatId, chatId))
    const groupIds = rows.filter((r) => r.principalType === 'group').map((r) => r.principalId)
    for (const r of rows) if (r.principalType === 'user') out.add(r.principalId)
    if (groupIds.length) {
      const members = await this.db.select({ userId: groupMembers.userId }).from(groupMembers).where(inArray(groupMembers.groupId, groupIds))
      for (const m of members) out.add(m.userId)
    }
    return out
  }

  async grants(chatId: string): Promise<Grant[]> {
    const rows = await this.db
      .select({ row: chatAccess, userName: users.displayName, groupName: groups.name })
      .from(chatAccess)
      .leftJoin(users, and(eq(chatAccess.principalType, 'user'), eq(users.id, chatAccess.principalId)))
      .leftJoin(groups, and(eq(chatAccess.principalType, 'group'), eq(groups.id, chatAccess.principalId)))
      .where(eq(chatAccess.chatId, chatId))
      .orderBy(chatAccess.grantedAt)
    const pending = await this.db.select().from(pendingGrants).where(eq(pendingGrants.chatId, chatId)).orderBy(pendingGrants.grantedAt)
    return [
      ...rows.map(({ row, userName, groupName }) => ({
        principal: { type: row.principalType, id: row.principalId },
        role: row.role,
        label: userName ?? groupName ?? '(removed)'
      })),
      ...pending.map((p) => ({ principal: { type: 'email' as const, id: p.email }, role: p.role, label: p.email }))
    ]
  }

  async access(chatId: string, actor: Actor): Promise<ChatAccess | null> {
    const [row] = await this.db
      .select({ ownerId: chats.ownerId, ownerName: users.displayName })
      .from(chats)
      .leftJoin(users, eq(users.id, chats.ownerId))
      .where(eq(chats.chatId, chatId))
    if (!row) return null
    return { chatId, ownerId: row.ownerId, ownerName: row.ownerName ?? null, role: await this.roleFor(chatId, actor), grants: await this.grants(chatId) }
  }

  /** Display name for a principal, or null when it does not exist. Email principals resolve to themselves. */
  async resolvePrincipal(p: Principal): Promise<string | null> {
    if (p.type === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.id) ? normalizeEmail(p.id) : null
    if (p.type === 'user') {
      const [u] = await this.db.select({ name: users.displayName }).from(users).where(and(eq(users.id, p.id), eq(users.disabled, false)))
      return u?.name ?? null
    }
    const [g] = await this.db.select({ name: groups.name }).from(groups).where(eq(groups.id, p.id))
    return g?.name ?? null
  }

  async applyGrant(chatId: string, p: Principal, role: GrantRole, grantedBy: string | null): Promise<void> {
    if (p.type === 'email') {
      const email = normalizeEmail(p.id)
      await this.db
        .insert(pendingGrants)
        .values({ chatId, email, role, grantedBy })
        .onConflictDoUpdate({ target: [pendingGrants.chatId, pendingGrants.email], set: { role, grantedBy, grantedAt: new Date() } })
      return
    }
    await this.db
      .insert(chatAccess)
      .values({ chatId, principalType: p.type, principalId: p.id, role, grantedBy })
      .onConflictDoUpdate({ target: [chatAccess.chatId, chatAccess.principalType, chatAccess.principalId], set: { role, grantedBy, grantedAt: new Date() } })
  }

  async applyRevoke(chatId: string, p: Principal): Promise<void> {
    if (p.type === 'email') {
      await this.db.delete(pendingGrants).where(and(eq(pendingGrants.chatId, chatId), eq(pendingGrants.email, normalizeEmail(p.id))))
      return
    }
    await this.db
      .delete(chatAccess)
      .where(and(eq(chatAccess.chatId, chatId), eq(chatAccess.principalType, p.type), eq(chatAccess.principalId, p.id)))
  }

  /** A person just got an account: hand back the grants that were waiting for their email, removing the pending rows. */
  async takePendingGrants(email: string): Promise<{ chatId: string; role: GrantRole; grantedBy: string | null }[]> {
    return this.db.delete(pendingGrants).where(eq(pendingGrants.email, normalizeEmail(email))).returning()
  }

  /** Owner stopped sharing: drop every grant, keep the log. */
  async close(chatId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.update(chats).set({ closedAt: new Date() }).where(eq(chats.chatId, chatId))
      await tx.delete(chatAccess).where(eq(chatAccess.chatId, chatId))
      await tx.delete(pendingGrants).where(eq(pendingGrants.chatId, chatId))
    })
  }

  async reopen(chatId: string): Promise<void> {
    await this.db.update(chats).set({ closedAt: null }).where(eq(chats.chatId, chatId))
  }

  /** Admin: take or hand over ownership (used for chats from before ownership existed). */
  async setOwner(chatId: string, ownerId: string): Promise<void> {
    await this.db.update(chats).set({ ownerId }).where(eq(chats.chatId, chatId))
  }
}
