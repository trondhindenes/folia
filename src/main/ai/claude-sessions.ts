import { forkSession, getSessionMessages, listSessions, type SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import { existsSync } from 'node:fs'
import type { Chat, ClaudeSessionInfo, ImportClaudeSessionInput, MessageRole } from '@ai-chat-tool/protocol'
import type { Db } from '../db'
import * as chats from '../repos/chats'
import * as messages from '../repos/messages'
import { setTags } from '../repos/tags'
import { dataRoot } from '../storage/paths'

/** Sessions this app created itself (one per chat directory) are not import candidates. */
function isOwnSession(cwd: string | undefined): boolean {
  return !!cwd && cwd.startsWith(dataRoot())
}

function sessionTitle(s: { customTitle?: string; summary: string; firstPrompt?: string; sessionId: string }): string {
  return (s.customTitle || s.summary || s.firstPrompt || s.sessionId).replace(/\s+/g, ' ').trim()
}

/** Split a query into terms; "quoted phrases" stay together, stray quotes are ignored. */
export function parseTerms(q: string): string[] {
  const terms: string[] = []
  const re = /"([^"]*)"|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(q)) !== null) {
    const t = (m[1] ?? m[2]).replace(/"/g, '').trim().toLowerCase()
    if (t) terms.push(t)
  }
  return terms
}

/**
 * List sessions from the local Claude Code catalog, newest first. Every
 * whitespace-separated term in `q` must appear in the title, first prompt,
 * working directory, tag or session id (case-insensitive). The whole catalog
 * is scanned; `limit` only caps what is returned.
 */
export async function listClaudeSessions(input: { q?: string; limit?: number }): Promise<{ sessions: ClaudeSessionInfo[]; total: number }> {
  const all = (await listSessions()).filter((s) => !isOwnSession(s.cwd))
  const terms = parseTerms(input.q ?? '')
  const matches = all.filter((s) => {
    if (terms.length === 0) return true
    const hay = `${sessionTitle(s)} ${s.summary ?? ''} ${s.firstPrompt ?? ''} ${s.cwd ?? ''} ${s.tag ?? ''} ${s.sessionId}`.toLowerCase()
    return terms.every((t) => hay.includes(t))
  })
  const sessions = matches.slice(0, input.limit ?? 30).map((s) => ({
    id: s.sessionId,
    title: sessionTitle(s),
    cwd: s.cwd ?? null,
    lastModified: new Date(s.lastModified).toISOString(),
    createdAt: s.createdAt ? new Date(s.createdAt).toISOString() : null,
    sizeBytes: s.fileSize ?? null
  }))
  return { sessions, total: matches.length }
}

interface ContentBlock {
  type: string
  text?: string
  name?: string
  input?: Record<string, unknown>
}

interface ApiMessage {
  role?: string
  content?: string | ContentBlock[]
}

function stripReminders(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<command-message>[\s\S]*?<\/command-message>/g, '')
    .trim()
}

/** Compact one-line description of a tool call for the imported transcript. */
function describeToolUse(b: ContentBlock): string {
  const input = b.input ?? {}
  const pick = (input.description ?? input.command ?? input.file_path ?? input.pattern ?? input.query ?? input.prompt ?? input.url) as
    | string
    | undefined
  const detail = (pick ?? JSON.stringify(input)).replace(/\s+/g, ' ').trim()
  return `> 🔧 **${b.name ?? 'tool'}** ${detail.length > 140 ? detail.slice(0, 137) + '...' : detail}`
}

/**
 * Collapse a Claude Code transcript into user/assistant turns. Everything the
 * assistant produced between two user prompts (text, tool calls) becomes one
 * assistant message; thinking and tool results are dropped.
 */
export function collapseTranscript(items: SessionMessage[]): { role: MessageRole; content: string }[] {
  const out: { role: MessageRole; content: string }[] = []
  let assistant: string[] = []
  const flush = () => {
    const text = assistant.join('\n\n').trim()
    if (text) out.push({ role: 'assistant', content: text })
    assistant = []
  }
  for (const item of items) {
    if (item.parent_tool_use_id) continue
    const msg = item.message as ApiMessage | undefined
    const content = msg?.content
    if (item.type === 'user') {
      let text = ''
      if (typeof content === 'string') text = content
      else if (Array.isArray(content)) {
        text = content
          .filter((b) => b.type === 'text' && b.text)
          .map((b) => b.text!)
          .join('\n')
      }
      text = stripReminders(text)
      if (!text || text.startsWith('<local-command') || text.startsWith('<command-name>')) continue
      flush()
      out.push({ role: 'user', content: text })
    } else if (item.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) {
        if (b.type === 'text' && b.text?.trim()) assistant.push(b.text.trim())
        else if (b.type === 'tool_use') assistant.push(describeToolUse(b))
      }
    }
  }
  flush()
  return out
}

export async function importClaudeSession(db: Db, input: ImportClaudeSessionInput): Promise<Chat> {
  const [info] = (await listSessions()).filter((s) => s.sessionId === input.sessionId)
  if (!info) throw new Error('Session not found in the Claude Code catalog')
  const raw = await getSessionMessages(input.sessionId)
  const turns = collapseTranscript(raw)
  if (turns.length === 0) throw new Error('Session contains no importable messages')

  // Fork so that continuing the chat never writes into the original session file.
  let providerSessionId: string | null = null
  try {
    providerSessionId = (await forkSession(input.sessionId, { title: info.customTitle || info.summary })).sessionId
  } catch (err) {
    console.warn('[import] fork failed, chat will rebuild context from history', err)
  }

  const title = sessionTitle(info)
  const createdAt = new Date(info.createdAt ?? info.lastModified).toISOString()
  const workingDir = info.cwd && existsSync(info.cwd) ? info.cwd : null
  const metadata: Record<string, string> = { source: 'claude-code', 'claude-session': input.sessionId }
  if (info.cwd) metadata.cwd = info.cwd
  if (info.gitBranch) metadata.branch = info.gitBranch
  const chat = chats.createChat(db, {
    title: title.slice(0, 120),
    topicId: input.topicId ?? null,
    providerSessionId: workingDir ? providerSessionId : null,
    workingDir,
    metadata,
    createdAt
  })
  const base = new Date(createdAt).getTime()
  messages.importMessages(
    db,
    chat.id,
    turns.map((t, i) => ({ ...t, createdAt: new Date(base + i).toISOString() }))
  )
  setTags(db, 'chat', chat.id, [{ key: 'claude-code', value: '' }])
  return chats.getChat(db, chat.id)!
}
