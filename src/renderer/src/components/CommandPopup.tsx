import { useEffect, useState } from 'react'
import { Download, Terminal } from 'lucide-react'
import type { ClaudeSessionInfo } from '@ai-chat-tool/protocol'
import { COMMANDS, type ParsedCommand } from '../lib/commands'
import { cx } from '../lib/format'
import { useDates } from '../lib/dates'

interface Props {
  parsed: ParsedCommand
  active: number
  onActiveChange(i: number): void
  onPickCommand(name: string): void
  onImport(session: ClaudeSessionInfo): void
  /** Exposes the current item count so the composer can bound arrow navigation. */
  onCount(n: number): void
  registerEnter(fn: () => boolean): void
}

export function CommandPopup({ parsed, active, onActiveChange, onPickCommand, onImport, onCount, registerEnter }: Props) {
  const { relativeTime } = useDates()
  const [sessions, setSessions] = useState<ClaudeSessionInfo[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isImport = parsed.command?.name === 'claude-import'
  // Commands that take an argument hand the popup over to their own picker once matched;
  // argument-less ones stay listed so Enter runs them.
  const matchingCommands = isImport ? [] : COMMANDS.filter((c) => c.name.startsWith(parsed.name))

  useEffect(() => {
    if (!isImport) return
    let alive = true
    setLoading(true)
    const handle = setTimeout(async () => {
      try {
        const res = await window.api.claudeSessions.list({ q: parsed.arg, limit: 30 })
        if (!alive) return
        setSessions(res.sessions)
        setTotal(res.total)
        setError(null)
      } catch (err) {
        if (alive) setError((err as Error).message)
      } finally {
        if (alive) setLoading(false)
      }
    }, 120)
    return () => {
      alive = false
      clearTimeout(handle)
    }
  }, [isImport, parsed.arg])

  const count = isImport ? sessions.length : matchingCommands.length
  useEffect(() => onCount(count), [count, onCount])

  useEffect(() => {
    registerEnter(() => {
      if (isImport) {
        const s = sessions[active]
        if (s) onImport(s)
        return !!s
      }
      const c = matchingCommands[active]
      if (c) onPickCommand(c.name)
      return !!c
    })
  })

  return (
    <div className="mx-auto mb-2 flex max-h-[50vh] max-w-[760px] flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-lg">
      {isImport ? (
        <>
          <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2 text-xs text-muted">
            <Download size={13} /> Import a Claude Code session
            <span className="ml-auto">
              {loading ? 'Loading…' : total > sessions.length ? `Showing ${sessions.length} of ${total} matches, keep typing to narrow` : `${total} match${total === 1 ? '' : 'es'}`}
            </span>
          </div>
          {error && <div className="px-3 py-2 text-xs text-red-700">{error}</div>}
          {!loading && sessions.length === 0 && !error && (
            <div className="px-3 py-3 text-xs text-muted">No local Claude Code session matches "{parsed.arg}". Words match titles, first prompts, paths and session ids. Only sessions stored on this machine under ~/.claude/projects can be imported, not claude.ai conversations.</div>
          )}
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
          {sessions.map((s, i) => (
            <button
              key={s.id}
              ref={i === active ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              onMouseEnter={() => onActiveChange(i)}
              onClick={() => onImport(s)}
              className={cx('flex w-full items-center gap-3 px-3 py-2 text-left', i === active ? 'bg-accent-soft' : 'hover:bg-paper')}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px]">{s.title}</div>
                <div className="truncate text-[11px] text-muted">{s.cwd ?? 'no working directory'}</div>
              </div>
              <div className="shrink-0 text-right text-[11px] text-muted">
                <div>{relativeTime(s.lastModified)}</div>
                {s.sizeBytes !== null && <div>{Math.max(1, Math.round(s.sizeBytes / 1024))} KB</div>}
              </div>
            </button>
          ))}
          </div>
        </>
      ) : (
        <>
          {matchingCommands.length === 0 && <div className="px-3 py-3 text-xs text-muted">No such command.</div>}
          {matchingCommands.map((c, i) => (
            <button
              key={c.name}
              onMouseEnter={() => onActiveChange(i)}
              onClick={() => onPickCommand(c.name)}
              className={cx('flex w-full items-center gap-3 px-3 py-2 text-left', i === active ? 'bg-accent-soft' : 'hover:bg-paper')}
            >
              <Terminal size={14} className="text-muted" />
              <span className="font-mono text-[13px]">
                /{c.name} <span className="text-muted">{c.argHint}</span>
              </span>
              <span className="ml-auto text-xs text-muted">{c.description}</span>
            </button>
          ))}
        </>
      )}
    </div>
  )
}
