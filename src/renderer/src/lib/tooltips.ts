// App-wide tooltips drawn by us instead of the platform. Electron on macOS hands every `title`
// to one native view, and macOS will not show a second tooltip while the pointer stays inside
// that view - so only the first icon in a row ever gets one. Here the `title` is lifted into
// `data-tip` on first hover (which also silences the native tooltip) and shown from a single
// fixed element after a short rest. Components keep writing plain `title` attributes.

const DELAY_MS = 450
const GAP = 6
const MARGIN = 8

let tip: HTMLDivElement | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let anchor: Element | null = null

function element(): HTMLDivElement {
  if (tip) return tip
  tip = document.createElement('div')
  tip.className =
    'pointer-events-none fixed z-[100] max-w-[320px] rounded-md bg-ink px-2 py-1 text-[11px] leading-snug text-white shadow-lg'
  tip.hidden = true
  document.body.appendChild(tip)
  return tip
}

/** Below the anchor, centred, unless that would leave the window; then above it. */
function place(el: HTMLDivElement, target: Element): void {
  const r = target.getBoundingClientRect()
  const w = el.offsetWidth
  const h = el.offsetHeight
  const left = Math.min(Math.max(r.left + r.width / 2 - w / 2, MARGIN), window.innerWidth - w - MARGIN)
  const below = r.bottom + GAP
  const top = below + h + MARGIN <= window.innerHeight ? below : r.top - GAP - h
  el.style.left = `${Math.round(left)}px`
  el.style.top = `${Math.round(top)}px`
}

function show(target: Element): void {
  const text = target.getAttribute('data-tip')
  if (!text) return
  const el = element()
  el.textContent = text
  el.hidden = false
  place(el, target)
}

function hide(): void {
  if (timer) clearTimeout(timer)
  timer = null
  anchor = null
  if (tip) tip.hidden = true
}

function onOver(e: Event): void {
  const start = e.target as Element | null
  const target = start?.closest?.('[title], [data-tip]') ?? null
  if (!target || target === anchor) return
  hide()
  // React only rewrites `title` when the prop changes, so the moved value stays current.
  const title = target.getAttribute('title')
  if (title !== null) {
    target.setAttribute('data-tip', title)
    target.removeAttribute('title')
  }
  if (!target.getAttribute('data-tip')) return
  anchor = target
  timer = setTimeout(() => {
    timer = null
    if (anchor === target && target.isConnected) show(target)
  }, DELAY_MS)
}

function onOut(e: MouseEvent): void {
  if (!anchor) return
  const to = e.relatedTarget as Node | null
  if (to && anchor.contains(to)) return
  hide()
}

/** Call once at startup. */
export function installTooltips(): void {
  document.addEventListener('mouseover', onOver)
  document.addEventListener('mouseout', onOut)
  // Anything that moves the page under the pointer, or takes the pointer away, drops the tip.
  document.addEventListener('mousedown', hide, true)
  document.addEventListener('keydown', hide, true)
  document.addEventListener('scroll', hide, true)
  window.addEventListener('blur', hide)
}
