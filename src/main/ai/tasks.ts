import type { Message, ModelId } from '@ai-chat-tool/protocol'
import type { ChatProvider } from './provider'

export async function generateTitle(provider: ChatProvider, userText: string, assistantText: string): Promise<string> {
  const title = await provider.complete({
    model: 'claude-haiku-5-5',
    system:
      'You name chat conversations. Reply with only a title of at most 6 words, no quotes, no trailing punctuation.',
    prompt: `User:\n${userText.slice(0, 2000)}\n\nAssistant:\n${assistantText.slice(0, 2000)}`
  })
  return title.split('\n')[0].replace(/^["']|["']$/g, '').trim().slice(0, 80) || fallbackTitle(userText)
}

export function fallbackTitle(userText: string): string {
  const t = userText.trim().replace(/\s+/g, ' ')
  return t.length > 60 ? t.slice(0, 57) + '...' : t || 'New chat'
}

export async function summarizeChat(
  provider: ChatProvider,
  model: ModelId,
  title: string,
  messages: Message[]
): Promise<string> {
  const body = messages
    .filter((m) => m.status === 'complete' && m.content.trim())
    .map((m) => `## ${m.role === 'user' ? 'User' : 'Assistant'}\n\n${m.content}`)
    .join('\n\n')
  const summary = await provider.complete({
    model,
    system: `You write concise summaries of research conversations as markdown documents.
Structure: a one-paragraph overview, then "## Key points" as bullets, then "## Decisions and conclusions", then "## Open questions" if any.
Return only the markdown document body, no preamble.`,
    prompt: `Conversation title: ${title}\n\n${body}`
  })
  return `# Summary: ${title}\n\n_Generated ${new Date().toISOString().slice(0, 10)}_\n\n${summary}\n`
}
