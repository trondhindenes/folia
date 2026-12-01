import { createSdkMcpServer, query, tool, type Options, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import type { BackendModelMap, BackendSettings, ImageAttachment, Message, ModelId } from '@ai-chat-tool/protocol'
import type { ArtifactBridge, ChatProvider, CompletionInput, FileBridge, ReadResult, ReferenceBridge, TurnEvents, TurnInput, TurnResult } from './provider'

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

const FILES_NOTE = `## Files on the user's computer

When the user points you to a file by its path, open it with read_file, or look for something in it with search_file. Text files, Word documents (.docx) and Excel workbooks (.xlsx, .xls) work; long ones come back a page at a time. When they point you to a folder, list_folder shows the files in it and its subfolders. The user is asked for permission the first time you open a file or folder, and may allow a whole folder at once, so only ask for what they have named, and never guess at paths.`

/**
 * The manifest names the documents but never carries their content: the model reads what it
 * needs through read_reference, so a large doc costs nothing on turns that do not touch it.
 */
function referenceNote(refs: { label: string; origin: string; available: boolean }[]): string {
  const lines = refs.map((r) => `- ${r.label} — ${r.origin}${r.available ? '' : ' (currently unavailable)'}`)
  return `## Reference documents

The user has attached documents from outside this chat as context. They are not part of this chat and you cannot change them; read them with read_reference when they bear on the question, and say which one you used. Long ones come back a page at a time; search_reference finds a specific part.

${lines.join('\n')}`
}

function systemPromptFor(
  instructions: string | undefined,
  group: boolean,
  web: boolean,
  refs: { label: string; origin: string; available: boolean }[] = []
): string {
  const parts = [SYSTEM_PROMPT, FILES_NOTE]
  if (web) parts.push(WEB_NOTE)
  if (group) parts.push(GROUP_NOTE)
  if (refs.length) parts.push(referenceNote(refs))
  const extra = instructions?.trim()
  if (extra) parts.push(`## Topic instructions\n\nThe user has placed this chat in a topic with the following standing instructions. Follow them in every reply:\n\n${extra}`)
  return parts.join('\n\n')
}

function attributed(author: string | undefined, text: string): string {
  return author ? `${author}: ${text}` : text
}

const PAGING = {
  sheet: z.string().optional().describe('For a workbook: only this sheet, by name'),
  offset: z.number().int().min(1).optional().describe('Line number to start from, as given by a previous read or a search'),
  limit: z.number().int().min(1).optional().describe('Most lines to return')
}

function toolResult(result: ReadResult) {
  return result.ok
    ? { content: [{ type: 'text' as const, text: result.text }] }
    : { content: [{ type: 'text' as const, text: result.error }], isError: true }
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

/**
 * Reference documents are addressed by label only. The bridge resolves a label against the
 * chat's stored list, so no path the model invents can reach the filesystem through here.
 */
function referenceServer(bridge: ReferenceBridge) {
  return createSdkMcpServer({
    name: 'references',
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'list_references',
        'List the reference documents attached to this chat: documents from other chats or from the user\'s computer that this chat can read but does not own.',
        {},
        async () => {
          const items = bridge.list()
          const text = items.length
            ? items.map((r) => `- ${r.label} (${r.origin})${r.available ? '' : ' — currently unavailable'}`).join('\n')
            : 'No reference documents attached.'
          return { content: [{ type: 'text', text }] }
        }
      ),
      tool(
        'read_reference',
        'Read the current content of one reference document by its name, as shown by list_references. Word and Excel files are returned as text. A long document comes back one page at a time, with the line number to continue from.',
        { name: z.string().describe('The reference name, e.g. summary.md'), ...PAGING },
        async ({ name, sheet, offset, limit }) => toolResult(await bridge.read(name, { sheet, offset, limit }))
      ),
      tool(
        'search_reference',
        'Find the lines of one reference document that contain some text, ignoring case. Returns line numbers to pass to read_reference as offset.',
        { name: z.string().describe('The reference name, e.g. summary.md'), query: z.string().describe('Text to look for'), sheet: PAGING.sheet },
        async ({ name, query, sheet }) => toolResult(await bridge.search(name, query, sheet))
      )
    ]
  })
}

/**
 * Files are named by path, so unlike references the model can ask for anything. The bridge is
 * what stands between that and the disk: it asks the user before a file is read the first time.
 */
function fileServer(bridge: FileBridge) {
  const path = z.string().describe('Absolute path of the file, e.g. /Users/me/Documents/quote.xlsx')
  return createSdkMcpServer({
    name: 'files',
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'list_folder',
        "List the files in a folder on the user's computer that they have pointed you to, including its subfolders, with their sizes. The user is asked for permission the first time. The paths returned can be passed to read_file.",
        { path: z.string().describe('Absolute path of the folder, e.g. /Users/me/Documents/quotes') },
        async ({ path }) => toolResult(await bridge.list(path))
      ),
      tool(
        'read_file',
        "Read a file on the user's computer that they have pointed you to: a text file, a Word document (.docx) or an Excel workbook (.xlsx, .xls). The user is asked for permission the first time. A workbook is returned as tab-separated rows per sheet, starting with a list of its sheets. A long file comes back one page at a time, with the line number to continue from.",
        { path, ...PAGING },
        async ({ path, sheet, offset, limit }) => toolResult(await bridge.read(path, { sheet, offset, limit }))
      ),
      tool(
        'search_file',
        "Find the lines of a file on the user's computer that contain some text, ignoring case. Same files and permission as read_file. Returns line numbers to pass to read_file as offset.",
        { path, query: z.string().describe('Text to look for'), sheet: PAGING.sheet },
        async ({ path, query, sheet }) => toolResult(await bridge.search(path, query, sheet))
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

/** Which of the CLI's internal model slots each model we offer belongs to. */
const SLOT: Record<ModelId, keyof BackendModelMap> = {
  'claude-fable-5-2': 'fable',
  'claude-fable-5-1': 'fable',
  'claude-opus-5-5': 'opus',
  'claude-opus-5': 'opus',
  'claude-sonnet-5-5': 'sonnet',
  'claude-sonnet-5': 'sonnet',
  'claude-haiku-5-5': 'haiku',
  'claude-haiku-4-5': 'haiku'
}

/**
 * The model name to put on the request. Every request we make names a concrete model, so the
 * CLI's own alias remapping never applies to it - with a custom backend the tier the user picked
 * has to be translated here.
 */
function modelName(model: ModelId, backend: BackendSettings | null): string {
  const mapped = backend?.enabled ? backend.models[SLOT[model]].trim() : ''
  return mapped || model
}

/**
 * Environment for the CLI subprocess, and only when a custom backend is switched on: otherwise
 * the CLI keeps using the login the person already has, which is the reason the app drives their
 * install rather than bundling one. The ANTHROPIC_DEFAULT_*_MODEL vars are for the CLI's own
 * background calls, which ask for a tier by alias instead of naming a model, so they would
 * otherwise reach for a model the endpoint does not serve.
 */
function backendEnv(backend: BackendSettings | null): Record<string, string | undefined> | undefined {
  if (!backend?.enabled) return undefined
  const env: Record<string, string | undefined> = { ...process.env }
  const set = (key: string, value: string) => {
    if (value.trim()) env[key] = value.trim()
  }
  set('ANTHROPIC_BASE_URL', backend.baseUrl)
  set('ANTHROPIC_API_KEY', backend.apiKey)
  set('ANTHROPIC_AUTH_TOKEN', backend.authToken)
  set('ANTHROPIC_DEFAULT_OPUS_MODEL', backend.models.opus)
  set('ANTHROPIC_DEFAULT_SONNET_MODEL', backend.models.sonnet)
  set('ANTHROPIC_DEFAULT_HAIKU_MODEL', backend.models.haiku)
  set('ANTHROPIC_DEFAULT_FABLE_MODEL', backend.models.fable)
  // The background slot answered to this name before the per-tier vars existed.
  set('ANTHROPIC_SMALL_FAST_MODEL', backend.models.haiku)
  // Keeps the CLI from calling Anthropic for anything that is not part of answering, which a
  // custom endpoint cannot serve and which would otherwise still leave the machine.
  if (backend.disableNonessentialTraffic) env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  // Both trim Anthropic-only shapes out of the request that a compatible endpoint has no reason
  // to understand: the first drops three beta opt-ins and the context_management field, the
  // second drops `thinking`.
  if (backend.disableExperimentalBetas) env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS = '1'
  if (backend.disableThinking) env.CLAUDE_CODE_DISABLE_THINKING = '1'
  return env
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
          // Our own tools are named for the document they touch; the web tools for what they look up.
          const detail = String(block.name.startsWith('mcp__') ? (input.name ?? input.path ?? '') : (input.query ?? input.url ?? ''))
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

  /**
   * `executable` resolves the installed Claude Code CLI (src/main/ai/claude-cli.ts); the app
   * bundles none. `backend` is read per turn so a settings change takes effect on the next reply.
   */
  constructor(
    private readonly executable: () => Promise<string>,
    private readonly backend: () => BackendSettings | null = () => null
  ) {}

  async runTurn(input: TurnInput, events: TurnEvents): Promise<TurnResult> {
    const server = artifactServer(input.artifacts, events.onArtifactWritten)
    // Only chats that actually reference something pay for the extra tool definitions.
    const refs = input.references.list()
    const backend = this.backend()
    const base: Options = {
      pathToClaudeCodeExecutable: await this.executable(),
      cwd: input.cwd,
      model: modelName(input.model, backend),
      ...(input.effort ? { effort: input.effort } : {}),
      env: backendEnv(backend),
      systemPrompt: { type: 'custom', prompt: systemPromptFor(input.instructions, !!input.author, !!input.webAccess, refs) },
      settingSources: [],
      // Only our MCP servers: without this the CLI also loads the user's claude.ai connectors.
      strictMcpConfig: true,
      tools: input.webAccess ? ['WebSearch', 'WebFetch'] : [],
      mcpServers: {
        artifacts: server,
        files: fileServer(input.files),
        ...(refs.length ? { references: referenceServer(input.references) } : {})
      },
      allowedTools: [
        'mcp__artifacts__list_artifacts',
        'mcp__artifacts__read_artifact',
        'mcp__artifacts__write_artifact',
        // Allowed outright because the permission that matters is asked per file, by the bridge.
        'mcp__files__list_folder',
        'mcp__files__read_file',
        'mcp__files__search_file',
        ...(refs.length
          ? ['mcp__references__list_references', 'mcp__references__read_reference', 'mcp__references__search_reference']
          : []),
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
    const backend = this.backend()
    const out = await run(
      input.prompt,
      {
        pathToClaudeCodeExecutable: await this.executable(),
        model: modelName(input.model, backend),
        env: backendEnv(backend),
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
