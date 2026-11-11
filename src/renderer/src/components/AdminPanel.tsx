import { useCallback, useEffect, useState } from 'react'
import { Copy, Plus, Trash2, UserPlus, Users, X } from 'lucide-react'
import type { AdminUserInfo, GroupInfo, UserInfo } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { cx } from '../lib/format'
import { useDates } from '../lib/dates'

const btn = 'inline-flex items-center gap-1.5 rounded-md border border-line bg-paper px-2.5 py-1 text-sm hover:border-accent hover:text-accent disabled:opacity-40'
const input = 'rounded-md border border-line bg-paper px-2 py-1 text-sm outline-none focus:border-accent'

/** Server administration for admins: people, invites, groups. Talks to the server through the app's session. */
export function AdminPanel() {
  const dates = useDates()
  const me = useStore((s) => s.syncStatus?.user)
  const setError = useStore((s) => s.setError)
  const setNotice = useStore((s) => s.setNotice)
  const [users, setUsers] = useState<AdminUserInfo[]>([])
  const [groups, setGroups] = useState<GroupInfo[]>([])
  const [members, setMembers] = useState<Record<string, UserInfo[]>>({})
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const [inviteEmail, setInviteEmail] = useState('')
  const [groupName, setGroupName] = useState('')
  const [busy, setBusy] = useState(false)

  const reload = useCallback(async () => {
    try {
      const [u, g] = await Promise.all([window.api.admin.users(), window.api.admin.groups()])
      setUsers(u)
      setGroups(g)
    } catch (err) {
      setError((err as Error).message)
    }
  }, [setError])

  useEffect(() => {
    void reload()
  }, [reload])

  async function run(fn: () => Promise<unknown>) {
    setBusy(true)
    try {
      await fn()
      await reload()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function loadMembers(groupId: string) {
    try {
      setMembers((m) => ({ ...m, [groupId]: [] }))
      const list = await window.api.admin.groupMembers(groupId)
      setMembers((m) => ({ ...m, [groupId]: list }))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  async function invite() {
    const email = inviteEmail.trim()
    if (!email) return
    await run(async () => {
      const inv = await window.api.admin.createInvite(email)
      await navigator.clipboard.writeText(inv.url).catch(() => {})
      setInviteEmail('')
      setNotice({ text: `Invite link for ${email} copied to the clipboard (valid 7 days)`, action: { label: 'Copy again', run: () => void navigator.clipboard.writeText(inv.url) } })
    })
  }

  const activeAdmins = users.filter((u) => u.role === 'admin' && !u.disabled).length

  return (
    <section className="mb-10 max-w-[640px]">
      <h2 className="mb-1 text-base font-semibold">Server administration</h2>
      <p className="mb-5 text-xs text-muted">
        You are an admin on this server. Admins see every shared chat, manage people and groups, and can hand out invite links.
      </p>

      <h3 className="mb-2 text-sm font-medium">People</h3>
      <div className="mb-3 overflow-hidden rounded-md border border-line">
        {users.map((u) => {
          const self = u.id === me?.id
          const lastAdmin = u.role === 'admin' && !u.disabled && activeAdmins <= 1
          return (
            <div key={u.id} className={cx('flex items-center gap-3 border-b border-line px-3 py-2 text-sm last:border-b-0', u.disabled && 'opacity-60')}>
              <div className="min-w-0 flex-1">
                <div className="truncate">
                  {u.name} {self && <span className="text-muted">(you)</span>}
                  {u.disabled && <span className="ml-2 rounded bg-line px-1.5 text-[10px] uppercase text-muted">disabled</span>}
                </div>
                <div className="truncate text-xs text-muted">
                  {u.email} · last sign-in {u.lastLoginAt ? dates.date(u.lastLoginAt) : 'never'}
                </div>
              </div>
              <select
                value={u.role}
                disabled={busy || lastAdmin}
                title={lastAdmin ? 'The last active admin cannot be demoted' : undefined}
                onChange={(e) => void run(() => window.api.admin.updateUser(u.id, { role: e.target.value as 'admin' | 'user' }))}
                className={input}
              >
                <option value="user">user</option>
                <option value="admin">admin</option>
              </select>
              <button
                disabled={busy || self || lastAdmin}
                onClick={() => void run(() => window.api.admin.updateUser(u.id, { disabled: !u.disabled }))}
                className={btn}
                title={u.disabled ? 'Let this person sign in again' : 'Sign this person out everywhere and block sign-in'}
              >
                {u.disabled ? 'Enable' : 'Disable'}
              </button>
            </div>
          )
        })}
        {users.length === 0 && <div className="px-3 py-2 text-xs text-muted">Loading…</div>}
      </div>
      <div className="mb-6 flex items-center gap-2">
        <input
          value={inviteEmail}
          onChange={(e) => setInviteEmail(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void invite()}
          placeholder="email to invite"
          className={cx(input, 'w-64')}
        />
        <button disabled={busy || !inviteEmail.trim()} onClick={() => void invite()} className={btn} title="Creates a one-time link where they set a name and password">
          <UserPlus size={14} /> Create invite link
        </button>
      </div>

      <h3 className="mb-2 text-sm font-medium">Groups</h3>
      <div className="mb-3 overflow-hidden rounded-md border border-line">
        {groups.map((g) => {
          const open = openGroup === g.id
          const list = members[g.id]
          const candidates = users.filter((u) => !u.disabled && !list?.some((m) => m.id === u.id))
          return (
            <div key={g.id} className="border-b border-line last:border-b-0">
              <div className="flex items-center gap-3 px-3 py-2 text-sm">
                <button
                  onClick={() => {
                    setOpenGroup(open ? null : g.id)
                    if (!open && !members[g.id]) void loadMembers(g.id)
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <Users size={14} className="shrink-0 text-muted" />
                  <span className="truncate">{g.name}</span>
                  <span className="text-xs text-muted">
                    {g.memberCount} member{g.memberCount === 1 ? '' : 's'}
                    {g.builtin && ' · built-in, everyone is a member'}
                  </span>
                </button>
                {!g.builtin && (
                  <button
                    disabled={busy}
                    onClick={() => confirm(`Delete group "${g.name}"? Chats shared with it lose that grant.`) && void run(() => window.api.admin.deleteGroup(g.id))}
                    className="text-muted hover:text-red-600"
                    aria-label={`Delete ${g.name}`}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
              {open && !g.builtin && (
                <div className="border-t border-line bg-paper/60 px-3 py-2">
                  <div className="mb-2 flex flex-wrap gap-1">
                    {list?.map((m) => (
                      <span key={m.id} className="inline-flex items-center gap-1 rounded-full border border-line bg-panel py-0.5 pl-2 pr-1 text-xs">
                        {m.name}
                        <button
                          disabled={busy}
                          onClick={() => void run(async () => {
                            await window.api.admin.removeGroupMember(g.id, m.id)
                            await loadMembers(g.id)
                          })}
                          className="rounded-full p-0.5 text-muted hover:text-red-600"
                          aria-label={`Remove ${m.name} from ${g.name}`}
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                    {list && list.length === 0 && <span className="text-xs text-muted">No members yet.</span>}
                  </div>
                  <select
                    value=""
                    disabled={busy || candidates.length === 0}
                    onChange={(e) => {
                      const userId = e.target.value
                      if (userId) void run(async () => {
                        await window.api.admin.addGroupMember(g.id, userId)
                        await loadMembers(g.id)
                      })
                    }}
                    className={input}
                  >
                    <option value="">{candidates.length ? 'Add a person…' : 'Everyone is already a member'}</option>
                    {candidates.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.email})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="flex items-center gap-2">
        <input
          value={groupName}
          onChange={(e) => setGroupName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && groupName.trim() && void run(() => window.api.admin.createGroup(groupName.trim()).then(() => setGroupName('')))}
          placeholder="new group name"
          className={cx(input, 'w-64')}
        />
        <button
          disabled={busy || !groupName.trim()}
          onClick={() => void run(() => window.api.admin.createGroup(groupName.trim()).then(() => setGroupName('')))}
          className={btn}
        >
          <Plus size={14} /> Create group
        </button>
      </div>
      <p className="mt-3 text-[11px] text-muted">
        <Copy size={11} className="mr-1 inline" />
        The same actions are available from the terminal: <code>pnpm --filter @ai-chat-tool/server admin</code>.
      </p>
    </section>
  )
}
