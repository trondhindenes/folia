import { useMemo } from 'react'
import type { DisplaySettings } from '@ai-chat-tool/protocol'
import { useStore } from '../store'
import { DEFAULT_DISPLAY, formatDate, formatDateTime, relativeTime } from './format'

/**
 * The date formatters with the person's chosen formats applied. A hook rather than plain
 * functions so that whatever is on screen re-renders when the setting changes.
 */
export function useDates() {
  const display: DisplaySettings = useStore((s) => s.settings?.display) ?? DEFAULT_DISPLAY
  return useMemo(
    () => ({
      date: (iso: string | Date) => formatDate(iso, display),
      dateTime: (iso: string | Date) => formatDateTime(iso, display),
      relativeTime: (iso: string) => relativeTime(iso, display)
    }),
    [display]
  )
}
