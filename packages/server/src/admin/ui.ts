// Server-rendered admin pages for a browser: people, invites, groups, shared chats.
// Signed in with the same providers as the app, held in a cookie scoped to /admin.
// Plain forms, no JavaScript; every POST must come from this origin.
import type { ServerRole } from '@ai-chat-tool/protocol'
import type { AccessService } from '../access.ts'
import type { ServerConfig } from '../config.ts'
import { HttpError, html, readForm, redirect, sameOrigin, type Req, type Res } from '../http.ts'
import { escapeHtml as h, page } from '../auth/pages.ts'
import type { AuthRoutes, Principal } from '../auth/routes.ts'
import { AuthError, type AuthService } from '../auth/service.ts'
import type { Store } from '../store.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const CSS = `
  body { display: block; padding: 0 0 40px; }
  main { width: min(960px, 94vw); margin: 0 auto; }
  nav { display: flex; gap: 18px; align-items: center; padding: 14px 0; border-bottom: 1px solid #e7e5e4; margin-bottom: 22px; font-size: 14px; }
  nav a { color: inherit; text-decoration: none; opacity: .8; }
  nav a.on { font-weight: 600; opacity: 1; }
  nav .who { margin-left: auto; opacity: .7; font-size: 13px; }
  nav form { margin: 0; }
  nav button, .inline button { width: auto; margin: 0; padding: 4px 10px; font-size: 13px; font-weight: 500; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #e7e5e4; vertical-align: middle; }
  th { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; opacity: .7; }
  td.actions { white-space: nowrap; text-align: right; }
  td.actions form { display: inline; margin-left: 6px; }
  .muted { opacity: .65; font-size: 13px; }
  .pill { display: inline-block; padding: 1px 8px; border-radius: 999px; background: #e7e5e4; font-size: 12px; }
  .danger { background: #fee2e2; color: #991b1b; }
  .row { display: flex; gap: 8px; align-items: center; margin: 14px 0; }
  .row input, .row select { width: auto; min-width: 260px; margin: 0; }
  .row button { width: auto; margin: 0; }
  .card { margin: 0 0 18px; }
  .card h2 { margin-bottom: 6px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
  .stat { font-size: 28px; font-weight: 600; }
  .flash { background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; padding: 10px 14px; border-radius: 8px; margin-bottom: 16px; font-size: 14px; word-break: break-all; }
  @media (prefers-color-scheme: dark) { th, td, nav { border-color: #44403c; } .pill { background: #44403c; } .danger { background: #451a1a; color: #fca5a5; } }
`

export class AdminUi {
  constructor(
    private readonly auth: AuthService,
    private readonly access: AccessService,
    private readonly store: Store,
    private readonly routes: AuthRoutes,
    private readonly config: ServerConfig,
    private readonly log: (msg: string) => void
  ) {}

  private layout(title: string, section: string, viewer: Principal, body: string, flash?: string): string {
    const tab = (href: string, label: string, key: string) => `<a href="${href}" class="${section === key ? 'on' : ''}">${label}</a>`
    return page(
      `${title} · admin`,
      `<style>${CSS}</style>
       <nav>${tab('/admin', 'Overview', 'home')}${tab('/admin/users', 'People', 'users')}${tab('/admin/groups', 'Groups', 'groups')}${tab('/admin/chats', 'Shared chats', 'chats')}
         <span class="who">${h(viewer.user.displayName)}</span>
         <form method="post" action="/admin/logout"><button type="submit">Sign out</button></form>
       </nav>
       ${flash ? `<div class="flash">${flash}</div>` : ''}
       <h1>${h(title)}</h1>
       ${body}`
    )
  }

  /** Returns true when handled. Caller only sends /admin paths that want HTML. */
  async handle(req: Req, res: Res, url: URL, parts: string[], viewer: Principal | null): Promise<boolean> {
    const method = req.method ?? 'GET'
    const sub = parts.slice(1)
    try {
      // Sign-in for the browser: a login attempt without an app, finished by a cookie.
      if (sub[0] === 'login' && method === 'GET') {
        const attempt = await this.auth.startBrowserLogin()
        return redirect(res, `/auth/login/${attempt.id}`), true
      }
      if (sub[0] === 'logout' && method === 'POST') {
        if (viewer) await this.auth.revokeSession(viewer.user.id, viewer.session.id)
        this.routes.setAdminCookie(res, null)
        return html(res, 200, page('Signed out', `<div class="card"><h2>Signed out</h2><p class="hint"><a href="/admin/login">Sign in again</a></p></div>`)), true
      }
      if (!viewer) return redirect(res, '/admin/login'), true
      if (viewer.user.role !== 'admin') {
        return html(res, 403, page('Admin only', `<div class="card"><h2>Admin only</h2><p class="hint">${h(viewer.user.displayName)}, these pages are for server admins. <a href="/admin/login">Sign in as someone else</a>.</p></div>`)), true
      }
      if (method === 'POST' && !sameOrigin(req)) throw new HttpError(403, 'Cross-site form post refused')

      if (sub.length === 0 && method === 'GET') return html(res, 200, await this.overview(viewer)), true
      if (sub[0] === 'users') return this.users(req, res, url, sub.slice(1), method, viewer)
      if (sub[0] === 'invites' && method === 'POST') {
        const f = await readForm(req)
        const inv = await this.auth.createInvite(String(f.email ?? ''), viewer.user.id)
        this.log(`admin ${viewer.user.email} invited ${f.email} (admin pages)`)
        return redirect(res, `/admin/users?invite=${encodeURIComponent(inv.url)}`), true
      }
      if (sub[0] === 'groups') return this.groups(req, res, url, sub.slice(1), method, viewer)
      if (sub[0] === 'chats') return this.chats(req, res, url, sub.slice(1), method, viewer)
      return false
    } catch (err) {
      if (err instanceof AuthError || err instanceof HttpError) {
        return html(res, err.status, page('Problem', `<div class="card"><h2>That did not work</h2><p class="error">${h(err.message)}</p><p class="hint"><a href="/admin">Back</a></p></div>`)), true
      }
      throw err
    }
  }

  private async overview(viewer: Principal): Promise<string> {
    const users = await this.auth.listUsers()
    const groups = await this.auth.listGroups()
    const chats = await this.store.countChats()
    const providers = Object.entries(this.config.providers).filter(([, p]) => p.enabled).map(([id]) => id)
    return this.layout(
      'Overview',
      'home',
      viewer,
      `<div class="grid">
         <div class="card"><div class="stat">${users.length}</div><div class="muted">people, ${users.filter((u) => u.role === 'admin').length} admin(s)</div></div>
         <div class="card"><div class="stat">${groups.length}</div><div class="muted">groups</div></div>
         <div class="card"><div class="stat">${chats}</div><div class="muted">shared chats</div></div>
       </div>
       <div class="card"><h2>This server</h2>
         <p class="muted">Public URL ${h(this.config.publicUrl)} · sign-in providers: ${providers.map(h).join(', ') || 'none'} · sessions last ${this.config.sessionDays} days${this.config.base === 'development' ? ' · running on development defaults (no config.yml)' : ''}</p>
       </div>`
    )
  }

  // ---- people ------------------------------------------------------------

  private async users(req: Req, res: Res, url: URL, sub: string[], method: string, viewer: Principal): Promise<boolean> {
    if (method === 'POST' && sub[0] && UUID.test(sub[0]) && sub[1]) {
      const id = sub[0]
      const target = await this.auth.getUser(id)
      if (!target) throw new HttpError(404, 'No such user')
      const patch: { role?: ServerRole; disabled?: boolean } =
        sub[1] === 'promote' ? { role: 'admin' } : sub[1] === 'demote' ? { role: 'user' } : sub[1] === 'disable' ? { disabled: true } : sub[1] === 'enable' ? { disabled: false } : {}
      if (!Object.keys(patch).length) return false
      if (target.id === viewer.user.id && (patch.disabled || patch.role === 'user')) throw new HttpError(409, 'Change your own role or status from another admin account')
      await this.auth.updateUser(id, patch)
      this.log(`admin ${viewer.user.email} ${sub[1]}d ${target.email} (admin pages)`)
      return redirect(res, '/admin/users'), true
    }
    if (method !== 'GET' || sub.length) return false
    const list = await this.auth.listUsers()
    const admins = list.filter((u) => u.role === 'admin' && !u.disabled).length
    const invite = url.searchParams.get('invite')
    const rows = list
      .map((u) => {
        const self = u.id === viewer.user.id
        const lastAdmin = u.role === 'admin' && !u.disabled && admins <= 1
        const act = (action: string, label: string) => `<form method="post" action="/admin/users/${u.id}/${action}"><button type="submit">${label}</button></form>`
        return `<tr>
          <td>${h(u.displayName)}${self ? ' <span class="muted">(you)</span>' : ''}<br><span class="muted">${h(u.email)}</span></td>
          <td><span class="pill">${u.role}</span>${u.disabled ? ' <span class="pill danger">disabled</span>' : ''}</td>
          <td class="muted">${u.lastLoginAt ? u.lastLoginAt.toISOString().slice(0, 16).replace('T', ' ') : 'never'}</td>
          <td class="actions">
            ${self || lastAdmin ? '' : u.role === 'admin' ? act('demote', 'Make user') : act('promote', 'Make admin')}
            ${self || lastAdmin ? '' : u.disabled ? act('enable', 'Enable') : act('disable', 'Disable')}
          </td></tr>`
      })
      .join('')
    return html(
      res,
      200,
      this.layout(
        'People',
        'users',
        viewer,
        `<table><tr><th>Person</th><th>Role</th><th>Last sign-in</th><th></th></tr>${rows}</table>
         <form method="post" action="/admin/invites" class="row">
           <input name="email" type="email" required placeholder="email to invite">
           <button type="submit">Create invite link</button>
           <span class="muted">One-time link, valid 7 days; they set a name and password.</span>
         </form>`,
        invite ? `Invite link (copy and send it): <code>${h(invite)}</code>` : undefined
      )
    ), true
  }

  // ---- groups ------------------------------------------------------------

  private async groups(req: Req, res: Res, _url: URL, sub: string[], method: string, viewer: Principal): Promise<boolean> {
    if (method === 'POST' && sub.length === 0) {
      const f = await readForm(req)
      const g = await this.auth.createGroup(String(f.name ?? ''))
      this.log(`admin ${viewer.user.email} created group "${g.name}" (admin pages)`)
      return redirect(res, `/admin/groups/${g.id}`), true
    }
    if (method === 'GET' && sub.length === 0) {
      const list = await this.auth.listGroups()
      const rows = list
        .map((g) => `<tr><td><a href="/admin/groups/${g.id}">${h(g.name)}</a>${g.builtin ? ' <span class="pill">built-in</span>' : ''}</td><td class="muted">${g.memberCount} member${g.memberCount === 1 ? '' : 's'}</td></tr>`)
        .join('')
      return html(
        res,
        200,
        this.layout(
          'Groups',
          'groups',
          viewer,
          `<table><tr><th>Group</th><th>Members</th></tr>${rows}</table>
           <form method="post" action="/admin/groups" class="row"><input name="name" required placeholder="new group name"><button type="submit">Create group</button></form>`
        )
      ), true
    }
    const id = sub[0]
    if (!id || !UUID.test(id)) return false
    const g = await this.auth.getGroup(id)
    if (!g) throw new HttpError(404, 'No such group')
    if (method === 'POST' && sub[1] === 'delete') {
      await this.auth.deleteGroup(id)
      this.log(`admin ${viewer.user.email} deleted group "${g.name}" (admin pages)`)
      return redirect(res, '/admin/groups'), true
    }
    if (method === 'POST' && sub[1] === 'members' && sub.length === 2) {
      const f = await readForm(req)
      await this.auth.addGroupMember(id, String(f.userId ?? ''))
      return redirect(res, `/admin/groups/${id}`), true
    }
    if (method === 'POST' && sub[1] === 'members' && sub[2] && UUID.test(sub[2]) && sub[3] === 'remove') {
      await this.auth.removeGroupMember(id, sub[2])
      return redirect(res, `/admin/groups/${id}`), true
    }
    if (method !== 'GET' || sub.length !== 1) return false
    const members = await this.auth.groupMembers(id)
    const candidates = (await this.auth.listUsers()).filter((u) => !u.disabled && !members.some((m) => m.id === u.id))
    const rows = members
      .map(
        (m) =>
          `<tr><td>${h(m.name)}<br><span class="muted">${h(m.email)}</span></td><td class="actions">${g.builtin ? '' : `<form method="post" action="/admin/groups/${id}/members/${m.id}/remove"><button type="submit">Remove</button></form>`}</td></tr>`
      )
      .join('')
    return html(
      res,
      200,
      this.layout(
        g.name,
        'groups',
        viewer,
        `<p class="muted"><a href="/admin/groups">All groups</a>${g.builtin ? ' · built-in: everyone with an account is a member' : ''}</p>
         <table><tr><th>Member</th><th></th></tr>${rows || '<tr><td class="muted" colspan="2">No members yet.</td></tr>'}</table>
         ${
           g.builtin
             ? ''
             : `<form method="post" action="/admin/groups/${id}/members" class="row">
                  <select name="userId" required><option value="">Add a person…</option>${candidates.map((u) => `<option value="${u.id}">${h(u.displayName)} (${h(u.email)})</option>`).join('')}</select>
                  <button type="submit">Add</button>
                </form>
                <form method="post" action="/admin/groups/${id}/delete" class="row" onsubmit="return confirm('Delete this group? Chats shared with it lose that grant.')"><button type="submit">Delete group</button></form>`
         }`
      )
    ), true
  }

  // ---- shared chats --------------------------------------------------------

  private async chats(req: Req, res: Res, _url: URL, sub: string[], method: string, viewer: Principal): Promise<boolean> {
    const actor = { id: viewer.user.id, role: viewer.user.role }
    if (method === 'GET' && sub.length === 0) {
      const list = await this.access.listFor(actor)
      const rows = list
        .map(
          (c) =>
            `<tr><td><a href="/admin/chats/${c.chatId}">${h(c.title)}</a>${c.closed ? ' <span class="pill">sharing stopped</span>' : ''}</td><td>${c.ownerName ? h(c.ownerName) : '<span class="pill danger">no owner</span>'}</td><td class="muted">${c.seq} events · ${c.updatedAt.slice(0, 16).replace('T', ' ')}</td></tr>`
        )
        .join('')
      return html(res, 200, this.layout('Shared chats', 'chats', viewer, `<table><tr><th>Chat</th><th>Owner</th><th>Activity</th></tr>${rows || '<tr><td class="muted" colspan="3">Nothing shared yet.</td></tr>'}</table>`)), true
    }
    const id = sub[0]
    if (!id || !UUID.test(id)) return false
    const chat = await this.store.getChat(id)
    if (!chat) throw new HttpError(404, 'No such chat')
    if (method === 'POST' && sub[1] === 'owner') {
      const f = await readForm(req)
      const target = await this.auth.getUser(String(f.userId ?? ''))
      if (!target) throw new HttpError(404, 'No such user')
      await this.access.setOwner(id, target.id)
      this.log(`owner "${chat.title}": set to ${target.displayName} by ${viewer.user.email} (admin pages)`)
      return redirect(res, `/admin/chats/${id}`), true
    }
    if (method !== 'GET' || sub.length !== 1) return false
    const acc = await this.access.access(id, actor)
    const users = (await this.auth.listUsers()).filter((u) => !u.disabled)
    const grants = (acc?.grants ?? [])
      .map((g) => `<tr><td>${h(g.label)}</td><td><span class="pill">${g.principal.type}</span></td><td>${g.role}</td></tr>`)
      .join('')
    return html(
      res,
      200,
      this.layout(
        chat.title,
        'chats',
        viewer,
        `<p class="muted"><a href="/admin/chats">All shared chats</a> · ${chat.seq} events${chat.closedAt ? ' · sharing stopped' : ''}</p>
         <div class="card"><h2>Owner: ${acc?.ownerName ? h(acc.ownerName) : 'nobody (shared before ownership existed)'}</h2>
           <form method="post" action="/admin/chats/${id}/owner" class="row">
             <select name="userId" required><option value="">Hand over to…</option>${users.map((u) => `<option value="${u.id}">${h(u.displayName)} (${h(u.email)})</option>`).join('')}</select>
             <button type="submit">Set owner</button>
           </form>
         </div>
         <table><tr><th>Has access</th><th>Kind</th><th>Role</th></tr>${grants || '<tr><td class="muted" colspan="3">No grants; only the owner and admins.</td></tr>'}</table>
         <p class="muted">Grants are changed by the owner from the app; the server keeps them as events in the chat's log.</p>`
      )
    ), true
  }
}
