import { createSdkMcpServer, query, tool, type Options, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import type { ImageAttachment, Message } from '@ai-chat-tool/protocol'
import type { ArtifactBridge, ChatProvider, CompletionInput, TurnEvents, TurnInput, TurnResult } from './provider'

const SYSTEM_PROMPT = `You are the assistant inside a personal desktop research client.
Each conversation is a "chat" that can hold markdown artifacts (documents that live alongside the chat).

Guidelines:
- Answer conversationally in the chat for discussion, questions and short results.
- When the user asks you to write, draft, save or update a document, note, report, plan or similar, use the write_artifact tool and then briefly tell the user what you wrote. Prefer a short descriptive file name such as "research-notes.md".
- Use read_artifact / list_artifacts to look at existing artifacts before editing them, and write the complete updated file when you change one.
- Use markdown formatting in replies.`

const WEB_NOTE = `## Web access

You can search the web with WebSearch and read pages with WebFetch. Use them when the question concerns current events, versions, prices, documentation, or anything you are not certain about. Cite sources as markdown links.`

const GROUP_NOTE = `## Shared chat

Several people take part in this chat. Each user turn starts with the author's name followed by a colon. Address the person who asked the latest question, and use the names when referring to what others said.`

function systemPromptFor(instructions: string | undefined, group: boolean, web: boolean): string {
  const parts = [SYSTEM_PROMPT]
  if (web) parts.push(WEB_NOTE)
  if (group) parts.push(GROUP_NOTE)
  const extra = instructions?.trim()
  if (extra) parts.push(`## Topic instructions\n\nThe user has placed this chat in a topic with the following standing instructions. Follow them in every reply:\n\n${extra}`)
  return parts.join('\n\n')
}

function attributed(author: string | undefined, text: string): string {
  return author ? `${author}: ${text}` : text
}

function artifactServer(bridge: ArtifactBridge, onWritten: (name: string) => void) {
  return createSdkMcpServer({
    name: 'artifacts',
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'list_artifacts',
        'List the markdown artifacts attached to this chat.',
        {},
        async () => {
          const items = bridge.list()
          const text = items.length
            ? items.map((a) => `- ${a.name} (updated ${a.updatedAt})`).join('\n')
            : 'No artifacts yet.'
          return { content: [{ type: 'text', text }] }
        }
      ),
      tool(
        'read_artifact',
        'Read the full content of one artifact by file name.',
        { name: z.string().describe('File name, e.g. notes.md') },
        async ({ name }) => {
          const content = bridge.read(name)
          if (content === null) {
            return { content: [{ type: 'text', text: `No artifact named ${name}` }], isError: true }
          }
          return { content: [{ type: 'text', text: content }] }
        }
      ),
      tool(
        'write_artifact',
        'Create or completely overwrite a markdown artifact attached to this chat. Always pass the full file content.',
        {
          name: z.string().describe('File name ending in .md, e.g. research-notes.md'),
          content: z.string().describe('Complete markdown content of the file')
        },
        async ({ name, content }) => {
          bridge.write(name, content)
          onWritten(name)
          return { content: [{ type: 'text', text: `Wrote ${name} (${content.length} chars)` }] }
        }
      )
    ]
  })
}

function transcript(history: Message[], selfName: string | undefined): string {
  return history
    .filter((m) => m.status === 'complete' && (m.content.trim() || m.meta.images?.length))
    .map((m) => {
      const author = m.role === 'user' && selfName ? (m.meta.author ?? selfName) : undefined
      const imgs = m.meta.images?.length ? `\n[${m.meta.images.length} image(s) attached: ${m.meta.images.map((i) => i.name).join(', ')}]` : ''
      return `### ${m.role === 'user' ? 'User' : 'Assistant'}\n${attributed(author, m.content)}${imgs}`
    })
    .join('\n\n')
}

type Prompt = string | AsyncIterable<SDKUserMessage>

/** A plain string prompt, or a single user message with image blocks when images are attached. */
function buildPrompt(text: string, images: ImageAttachment[] | undefined): Prompt {
  if (!images || images.length === 0) return text
  const content: SDKUserMessage['message']['content'] = [
    ...images.map((i) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mediaType, data: i.data } })),
    { type: 'text' as const, text: text.trim() || 'See the attached image(s).' }
  ]
  async function* one(): AsyncGenerator<SDKUserMessage> {
    yield { type: 'user', session_id: '', parent_tool_use_id: null, message: { role: 'user', content } }
  }
  return one()
}

interface RunOutcome {
  text: string
  sessionId: string | null
  costUsd: number
  error: string | null
}

/** Join two text blocks with a paragraph break unless one already provides one. */
function joinBlocks(a: string, b: string): string {
  if (!a) return b
  if (!b) return a
  return /\n$/.test(a) || /^\n/.test(b) ? a + b : a + '\n\n' + b
}

async function run(prompt: Prompt, options: Options, events: Partial<TurnEvents>): Promise<RunOutcome> {
  // Deltas are for live display only. The authoritative reply is assembled from
  // the completed text blocks the SDK emits as `assistant` messages: when the CLI
  // retries a dropped API response it re-streams the text from the start, and
  // appending every delta would duplicate it. Each new API response (message_start)
  // resets the live text back to what has been committed so far.
  let committed = ''
  let live = ''
  let sessionId: string | null = null
  let costUsd = 0
  let error: string | null = null
  for await (const m of query({ prompt, options }) as AsyncIterable<SDKMessage>) {
    if (m.type === 'system' && m.subtype === 'init') {
      sessionId = m.session_id
      events.onSessionId?.(m.session_id)
    } else if (m.type === 'assistant' && m.parent_tool_use_id === null) {
      let changed = false
      for (const block of m.message.content) {
        if (block.type === 'tool_use') {
          const input = block.input as Record<string, unknown>
          const detail = String(input.query ?? input.url ?? input.name ?? '')
          events.onToolUse?.(block.name, detail)
        } else if (block.type === 'text' && block.text) {
          committed = joinBlocks(committed, block.text)
          changed = true
        }
      }
      if (changed) {
        live = ''
        events.onReplace?.(committed)
      }
    } else if (m.type === 'stream_event' && m.parent_tool_use_id === null) {
      const ev = m.event
      if (ev.type === 'message_start') {
        // A new API response (first request, follow-up after a tool call, or a retry).
        if (live) {
          live = ''
          events.onReplace?.(committed)
        }
      } else if (ev.type === 'content_block_start' && ev.content_block.type === 'text') {
        if (committed && !live && !/\n$/.test(committed)) {
          live = '\n\n'
          events.onDelta?.('\n\n')
        }
      } else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
        live += ev.delta.text
        events.onDelta?.(ev.delta.text)
      }
    } else if (m.type === 'result') {
      costUsd = m.total_cost_usd
      if (m.subtype === 'success') {
        // Prefer committed blocks; fall back to whatever streamed, then the result summary.
        if (!committed) committed = live.trim() || m.result
      } else {
        const details = m.errors.join("; ")
        error = details || `Model run failed (${m.subtype})`
      }
    }
  }
  return { text: committed || live, sessionId, costUsd, error }
}

export class ClaudeAgentProvider implements ChatProvider {
  readonly id = 'claude-agent-sdk'

  /** `executable` resolves the installed Claude Code CLI (src/main/ai/claude-cli.ts); the app bundles none. */
  constructor(private readonly executable: () => Promise<string>) {}

  async runTurn(input: TurnInput, events: TurnEvents): Promise<TurnResult> {
    const server = artifactServer(input.artifacts, events.onArtifactWritten)
    const base: Options = {
      pathToClaudeCodeExecutable: await this.executable(),
      cwd: input.cwd,
      model: input.model,
      systemPrompt: { type: 'custom', prompt: systemPromptFor(input.instructions, !!input.author, !!input.webAccess) },
      settingSources: [],
      // Only our MCP server: without this the CLI also loads the user's claude.ai connectors.
      strictMcpConfig: true,
      tools: input.webAccess ? ['WebSearch', 'WebFetch'] : [],
      mcpServers: { artifacts: server },
      allowedTools: [
        'mcp__artifacts__list_artifacts',
        'mcp__artifacts__read_artifact',
        'mcp__artifacts__write_artifact',
        ...(input.webAccess ? ['WebSearch', 'WebFetch'] : [])
      ],
      permissionMode: 'dontAsk',
      includePartialMessages: true,
      abortController: abortControllerFrom(input.signal)
    }

    if (input.sessionId) {
      const resumed = await run(buildPrompt(attributed(input.author, input.userText), input.images), { ...base, resume: input.sessionId }, events)
      if (!resumed.error) return { text: resumed.text, sessionId: resumed.sessionId, costUsd: resumed.costUsd }
      if (input.signal.aborted) throw new Error('Cancelled')
      console.warn('[agent] resume failed, rebuilding context from history:', resumed.error)
      // Session could not be resumed (expired, moved, corrupt). Fall through and
      // rebuild the context from our own stored history.
    }

    const prior = transcript(input.history, input.author)
    const current = attributed(input.author, input.userText)
    const text = prior ? `Earlier in this conversation:\n\n${prior}\n\n---\n\nThe user now says:\n\n${current}` : current
    const fresh = await run(buildPrompt(text, input.images), base, events)
    if (fresh.error) throw new Error(fresh.error)
    return { text: fresh.text, sessionId: fresh.sessionId, costUsd: fresh.costUsd }
  }

  async complete(input: CompletionInput): Promise<string> {
    const out = await run(
      input.prompt,
      {
        pathToClaudeCodeExecutable: await this.executable(),
        model: input.model,
        systemPrompt: { type: 'custom', prompt: input.system },
        settingSources: [],
        strictMcpConfig: true,
        tools: [],
        maxTurns: 1,
        persistSession: false,
        permissionMode: 'dontAsk',
        abortController: input.signal ? abortControllerFrom(input.signal) : undefined
      },
      {}
    )
    if (out.error) throw new Error(out.error)
    return out.text.trim()
  }
}

function abortControllerFrom(signal: AbortSignal): AbortController {
  const ac = new AbortController()
  if (signal.aborted) ac.abort()
  else signal.addEventListener('abort', () => ac.abort(), { once: true })
  return ac
}
