/** Widths of the two resizable chrome panes, and the room the chat itself must keep. */
export const SIDEBAR_DEFAULT_WIDTH = 260
export const SIDEBAR_MIN_WIDTH = 180
export const SIDEBAR_MAX_WIDTH = 520
export const PANEL_DEFAULT_WIDTH = 420
export const PANEL_MIN_WIDTH = 320
export const MIN_CHAT_WIDTH = 480

export const SIDEBAR_WIDTH_KEY = 'sidebarWidth'
export const PANEL_WIDTH_KEY = 'artifactPanelWidth'

/** Keeps the sidebar wide enough to read and narrow enough to leave the chat its room. */
export function clampSidebarWidth(width: number, panelWidth: number): number {
  const max = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, window.innerWidth - MIN_CHAT_WIDTH - panelWidth))
  return Math.min(Math.max(width, SIDEBAR_MIN_WIDTH), max)
}

export function clampPanelWidth(width: number, sidebarWidth: number): number {
  const max = Math.max(PANEL_MIN_WIDTH, window.innerWidth - sidebarWidth - MIN_CHAT_WIDTH)
  return Math.min(Math.max(width, PANEL_MIN_WIDTH), max)
}
