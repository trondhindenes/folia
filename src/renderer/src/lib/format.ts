import type { DisplaySettings } from '@ai-chat-tool/protocol'

/** What dates look like before settings have loaded, and for anything stored before they existed. */
export const DEFAULT_DISPLAY: DisplaySettings = { dateFormat: 'system', clockFormat: 'system' }

const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`)

const friendlyDate = (d: Date): string => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/** A calendar date in the chosen format. "Friendly" has no numeric form, so it spells the month. */
export function formatDate(iso: string | Date, display: DisplaySettings = DEFAULT_DISPLAY): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  if (Number.isNaN(d.getTime())) return '-'
  const y = d.getFullYear()
  const m = d.getMonth() + 1
  const day = d.getDate()
  switch (display.dateFormat) {
    case 'iso8601':
      return `${y}-${pad(m)}-${pad(day)}`
    case 'us':
      return `${m}/${day}/${y}`
    case 'eu':
      return `${pad(day)}/${pad(m)}/${y}`
    case 'dot':
      return `${pad(day)}.${pad(m)}.${y}`
    case 'friendly':
      return friendlyDate(d)
    default:
      return d.toLocaleDateString()
  }
}

export function formatTime(iso: string | Date, display: DisplaySettings = DEFAULT_DISPLAY): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  if (Number.isNaN(d.getTime())) return '-'
  const h = d.getHours()
  const min = pad(d.getMinutes())
  if (display.clockFormat === '24h') return `${pad(h)}:${min}`
  if (display.clockFormat === '12h') return `${h % 12 || 12}:${min} ${h >= 12 ? 'PM' : 'AM'}`
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

/**
 * A moment, as date and time. With the friendly format a recent moment is given as its age
 * ("5m ago") and an older one as a date, since the time of day stops mattering.
 */
export function formatDateTime(iso: string | Date, display: DisplaySettings = DEFAULT_DISPLAY): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  if (Number.isNaN(d.getTime())) return '-'
  if (display.dateFormat === 'friendly') {
    const min = Math.floor((Date.now() - d.getTime()) / 60000)
    if (min < 1) return 'just now'
    if (min < 60) return `${min}m ago`
    if (min < 24 * 60) return `${Math.floor(min / 60)}h ago`
    const days = Math.floor(min / (24 * 60))
    return days < 60 ? `${days}d ago` : friendlyDate(d)
  }
  return `${formatDate(d, display)} ${formatTime(d, display)}`
}

/**
 * How long ago, in the shortest form, for lists where only the age matters. It reads the same
 * whatever date format is chosen, until the thing is old enough that a date says more.
 */
export function relativeTime(iso: string, display: DisplaySettings = DEFAULT_DISPLAY): string {
  const diff = Date.now() - new Date(iso).getTime()
  const m = Math.round(diff / 60000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h`
  const d = Math.round(h / 24)
  if (d < 30) return `${d}d`
  return formatDate(iso, display)
}

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}
