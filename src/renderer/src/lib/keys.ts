// Keyboard shortcuts as strings like "Tab", "F9" or "Ctrl+Shift+R", the form the settings store.

const NAMES: Record<string, string> = { ' ': 'Space', Control: '', Shift: '', Alt: '', Meta: '' }

/** The pressed combination, or null for a lone modifier. Letters are upper-cased so "r" and "R" match. */
export function describeKey(e: KeyboardEvent | React.KeyboardEvent): string | null {
  const name = NAMES[e.key] ?? e.key
  if (!name) return null
  const parts: string[] = []
  if (e.ctrlKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey && name.length > 1) parts.push('Shift') // for characters the shift is already in the key
  if (e.metaKey) parts.push('Cmd')
  parts.push(name.length === 1 ? name.toUpperCase() : name)
  return parts.join('+')
}

export function matchesKey(e: KeyboardEvent, combo: string): boolean {
  return combo !== '' && describeKey(e) === combo
}

/** True for a combination that would type a character, which editable fields must keep. */
export function isTypingKey(combo: string): boolean {
  return combo.length === 1 || combo === 'Space' || combo === 'Enter' || combo === 'Backspace' || combo === 'Delete' || /^Shift\+.$/.test(combo)
}
