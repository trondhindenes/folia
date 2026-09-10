/** Slash commands available in the composer. */
export interface SlashCommand {
  name: string
  argHint: string
  description: string
}

export const COMMANDS: SlashCommand[] = [
  {
    name: 'claude-import',
    argHint: '<name>',
    description: 'Import a session from the Claude Code session catalog as a new chat'
  },
  {
    name: 'attach',
    argHint: '',
    description: "Add a document this chat can read: another chat's artifact, or a file on this computer"
  }
]

export interface ParsedCommand {
  command: SlashCommand | null
  /** Text typed so far after the slash, before the first space. */
  name: string
  arg: string
}

export function parseCommand(text: string): ParsedCommand | null {
  if (!text.startsWith('/') || /^\/\s/.test(text)) return null
  const m = /^\/(\S*)(?:\s+([\s\S]*))?$/.exec(text)
  if (!m) return null
  const name = m[1]
  const arg = m[2] ?? ''
  const command = COMMANDS.find((c) => c.name === name) ?? null
  return { command, name, arg }
}
