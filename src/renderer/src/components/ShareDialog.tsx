import { useEffect, useMemo, useRef, useState } from 'react'
import { Mail, Search, Trash2, User, Users, X } from 'lucide-react'
import type { ChatAccess, DirectoryResponse, Grant, GrantRole, Principal } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { cx } from '../lib/format'

const samePrincipal = (a: Principal, b: Principal) => a.type === b.type && a.id === b.id
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function PrincipalIcon({ type, size = 11 }: { type: Principal['type']; size?: number }) {
  const cls = 'text-muted'
  const label = type === 'group' ? 'Group' : type === 'email' ? 'Invited by email' : 'User'
  return (
    <span className="flex shrink-0" title={label}>
      {type === 'group' ? <Users size={size} className={cls} /> : type === 'email' ? <Mail size={size} className={cls} /> : <User size={size} className={cls} />}
    </span>
  )
}

function useEscape(onClose: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
}

function Chip({ grant, onRole, onRemove }: { grant: Grant; onRole?(role: GrantRole): void; onRemove?(): void }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper py-0.5 pl-2 pr-1 text-xs" title={grant.principal.type === 'email' ? 'No account yet; access starts when they sign in' : undefined}>
      <PrincipalIcon type={grant.principal.type} />
      {grant.label}
      {onRole ? (
        <select value={grant.role} onChange={(e) => onRole(e.target.value as GrantRole)} className="rounded bg-transparent text-[11px] text-muted outline-none">
          <option value="member">member</option>
          <option value="viewer">viewer</option>
        </select>
      ) : (
        <span className="text-[11px] text-muted">{grant.role}</span>
      )}
      {onRemove && (
        <button onClick={onRemove} className="rounded-full p-0.5 text-muted hover:bg-black/[0.06] hover:text-ink" aria-label={`Remove ${grant.label}`}>
          <X size={11} />
        </button>
      )}
    </span>
  )
}

/** Search users and groups, build a list of grants. */
function Picker({
  directory,
  selected,
  exclude,
  onChange
}: {
  directory: DirectoryResponse | null
  selected: Grant[]
  /** Principals that cannot be picked (already granted, or the owner). */
  exclude: Principal[]
  onChange(next: Grant[]): void
}) {
  const [q, setQ] = useState('')
  const options = useMemo(() => {
    if (!directory) return []
    const taken = [...selected.map((g) => g.principal), ...exclude]
    const text = q.trim().toLowerCase()
    const all: { principal: Principal; label: string; hint: string }[] = [
      ...directory.groups.map((g) => ({ principal: { type: 'group' as const, id: g.id }, label: g.name, hint: `group · ${g.memberCount} member${g.memberCount === 1 ? '' : 's'}` })),
      ...directory.users.map((u) => ({ principal: { type: 'user' as const, id: u.id }, label: u.name, hint: u.email }))
    ]
    const matches = all
      .filter((o) => !taken.some((p) => samePrincipal(p, o.principal)))
      .filter((o) => !text || o.label.toLowerCase().includes(text) || o.hint.toLowerCase().includes(text))
      .slice(0, 8)
    // An address nobody has yet: the grant waits until that person signs in.
    if (EMAIL.test(text) && !directory.users.some((u) => u.email.toLowerCase() === text) && !taken.some((p) => p.type === 'email' && p.id === text)) {
      matches.push({ principal: { type: 'email', id: text }, label: text, hint: 'no account yet · invite by email' })
    }
    return matches
  }, [directory, selected, exclude, q])

  return (
    <div>
      {selected.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {selected.map((g) => (
            <Chip
              key={g.principal.type + g.principal.id}
              grant={g}
              onRole={(role) => onChange(selected.map((x) => (samePrincipal(x.principal, g.principal) ? { ...x, role } : x)))}
              onRemove={() => onChange(selected.filter((x) => !samePrincipal(x.principal, g.principal)))}
            />
          ))}
        </div>
      )}
      <div className="flex items-center gap-1.5 rounded-md border border-line bg-paper px-2 py-1">
        <Search size={13} className="text-muted" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={directory ? 'Search people and groups, or type an email' : 'Loading directory…'}
          className="w-full bg-transparent text-sm outline-none"
        />
      </div>
      <div className="scroll-thin mt-1 max-h-48 overflow-y-auto rounded-md border border-line">
        {options.map((o) => (
          <button
            key={o.principal.type + o.principal.id}
            onClick={() => {
              onChange([...selected, { principal: o.principal, role: 'member', label: o.label }])
              setQ('')
            }}
            className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm hover:bg-black/[0.04]"
          >
            <PrincipalIcon type={o.principal.type} size={13} />
            <span className="flex-1 truncate">{o.label}</span>
            <span className="truncate text-xs text-muted">{o.hint}</span>
          </button>
        ))}
        {directory && options.length === 0 && <div className="px-2 py-2 text-xs text-muted">{q ? 'No matches' : 'Nobody else to add'}</div>}
      </div>
    </div>
  )
}

/** Standalone picker dialog, used for the default share list in Settings. */
export function PrincipalPicker({
  title,
  initial,
  confirmLabel,
  allowEmpty,
  onConfirm,
  onClose
}: {
  title: string
  initial: Grant[]
  confirmLabel: string
  allowEmpty?: boolean
  onConfirm(grants: Grant[]): Promise<void> | void
  onClose(): void
}) {
  const directory = useStore((s) => s.directory)
  const loadDirectory = useStore((s) => s.loadDirectory)
  const setError = useStore((s) => s.setError)
  const me = useStore((s) => s.syncStatus?.user?.id)
  const [selected, setSelected] = useState<Grant[]>(initial)
  useEscape(onClose)
  useEffect(() => {
    loadDirectory().catch((err) => setError((err as Error).message))
  }, [loadDirectory, setError])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20" onMouseDown={onClose}>
      <div className="w-[480px] rounded-xl border border-line bg-panel p-5 shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="mb-3 text-base font-semibold">{title}</h2>
        <Picker directory={directory} selected={selected} exclude={me ? [{ type: 'user', id: me }] : []} onChange={setSelected} />
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-muted hover:text-ink">
            Cancel
          </button>
          <button
            onClick={() => void onConfirm(selected)}
            disabled={!allowEmpty && selected.length === 0}
            className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Share an unshared chat, or see and change who has access to a shared one. */
export function ShareDialog({ chatId, onClose }: { chatId: string; onClose(): void }) {
  const chat = useStore((s) => s.chats.find((c) => c.id === chatId))
  const directory = useStore((s) => s.directory)
  const loadDirectory = useStore((s) => s.loadDirectory)
  const shareChat = useStore((s) => s.shareChat)
  const grantAccess = useStore((s) => s.grantAccess)
  const revokeAccess = useStore((s) => s.revokeAccess)
  const unshareChat = useStore((s) => s.unshareChat)
  const setError = useStore((s) => s.setError)
  const settings = useStore((s) => s.settings)
  const me = useStore((s) => s.syncStatus?.user)
  const [access, setAccess] = useState<ChatAccess | null>(null)
  const [pending, setPending] = useState<Grant[]>(() => (chat?.sharedAt ? [] : (settings?.server.defaultShareWith ?? [])))
  const [busy, setBusy] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const shared = !!chat?.sharedAt
  useEscape(onClose)

  useEffect(() => {
    loadDirectory().catch((err) => setError((err as Error).message))
  }, [loadDirectory, setError])

  // Live access list from the server; the local copy in chat.sharing is the fallback.
  // A failure here (access revoked while the dialog is open) is not worth a toast.
  useEffect(() => {
    if (!shared) return void setAccess(null)
    let cancelled = false
    window.api.sync
      .access(chatId)
      .then((a) => !cancelled && setAccess(a))
      .catch(() => !cancelled && setAccess(null))
    return () => {
      cancelled = true
    }
  }, [chatId, shared, chat?.sharing])

  // Our access was revoked while looking at it: nothing left to show.
  const wasShared = useRef(shared)
  useEffect(() => {
    if (wasShared.current && !shared) onClose()
    wasShared.current = shared
  }, [shared, onClose])

  if (!chat) return null
  const ownerName = access?.ownerName ?? chat.sharing?.ownerName ?? (shared ? null : me?.name)
  const ownerId = access?.ownerId ?? chat.sharing?.ownerId ?? me?.id ?? null
  const grants = access?.grants ?? chat.sharing?.grants ?? []
  const canManage = !shared || access?.role === 'owner' || (!access && ownerId === me?.id)
  const exclude: Principal[] = [...grants.map((g) => g.principal), ...(ownerId ? [{ type: 'user' as const, id: ownerId }] : [])]

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20" onMouseDown={onClose}>
      <div className="w-[520px] rounded-xl border border-line bg-panel p-5 shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="mb-1 text-base font-semibold">{shared ? 'Who has access' : 'Share chat'}</h2>
        <p className="mb-4 truncate text-xs text-muted">{chat.title}</p>

        <div className="mb-3 text-sm">
          <span className="text-muted">Owner:</span> {ownerName ?? 'nobody yet'}
          {ownerId === me?.id && <span className="text-muted"> (you)</span>}
        </div>

        {shared && (
          <div className="mb-4">
            {grants.length === 0 && <div className="text-xs text-muted">Nobody else has access yet.</div>}
            <div className="flex flex-wrap gap-1">
              {grants.map((g) => (
                <span
                  key={g.principal.type + g.principal.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper py-0.5 pl-2 pr-1 text-xs"
                  title={g.principal.type === 'email' ? 'No account yet; access starts when they sign in' : undefined}
                >
                  <PrincipalIcon type={g.principal.type} />
                  {g.label}
                  {g.principal.type === 'email' && <span className="text-[10px] uppercase text-muted">pending</span>}
                  {canManage ? (
                    <select
                      value={g.role}
                      disabled={busy}
                      onChange={(e) => void run(() => grantAccess(chatId, { ...g, role: e.target.value as GrantRole }))}
                      className="rounded bg-transparent text-[11px] text-muted outline-none"
                    >
                      <option value="member">member</option>
                      <option value="viewer">viewer</option>
                    </select>
                  ) : (
                    <span className="text-[11px] text-muted">{g.role}</span>
                  )}
                  {canManage && (
                    <button
                      disabled={busy}
                      onClick={() => void run(() => revokeAccess(chatId, g.principal))}
                      className="rounded-full p-0.5 text-muted hover:bg-black/[0.06] hover:text-red-600"
                      aria-label={`Remove ${g.label}`}
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>
        )}

        {canManage ? (
          <>
            <div className="mb-1 text-xs font-medium text-muted">{shared ? 'Add people or groups' : 'Share with'}</div>
            <Picker directory={directory} selected={pending} exclude={exclude} onChange={setPending} />
            <p className="mt-2 text-[11px] text-muted">Members can prompt and edit artifacts. Viewers only read.</p>
          </>
        ) : (
          <p className="text-xs text-muted">Only the owner can change who has access.</p>
        )}

        <div className="mt-4 flex items-center justify-between gap-2">
          <div>
            {shared && canManage && (confirmStop ? (
              <button
                disabled={busy}
                onClick={() => void run(async () => {
                  await unshareChat(chatId)
                  onClose()
                })}
                className="text-xs text-red-600 hover:underline"
              >
                Confirm: everyone else loses access
              </button>
            ) : (
              <button onClick={() => setConfirmStop(true)} className="text-xs text-muted hover:text-red-600" title="Unpublish the chat; you keep your copy and can share it again later">
                Stop sharing
              </button>
            ))}
          </div>
          <div className="flex gap-2">
          <button onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-muted hover:text-ink">
            {shared || !canManage ? 'Done' : 'Cancel'}
          </button>
          {canManage && (
            <button
              disabled={busy || (shared && pending.length === 0)}
              onClick={() =>
                void run(async () => {
                  if (shared) {
                    for (const g of pending) await grantAccess(chatId, g)
                    setPending([])
                  } else {
                    await shareChat(chatId, pending)
                    onClose()
                  }
                })
              }
              className={cx('rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40')}
            >
              {shared ? `Add${pending.length ? ` ${pending.length}` : ''}` : pending.length ? `Share with ${pending.length}` : 'Share with nobody yet'}
            </button>
          )}
          </div>
        </div>
      </div>
    </div>
  )
}
