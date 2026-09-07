// Find on this page: plain, case-insensitive substring search over the text of the
// elements marked data-find-scope, painted with the CSS Custom Highlight API so the
// DOM is never rewritten. Typesense is not involved; this is the reader's Ctrl-F.

const ALL = 'find-match'
const CURRENT = 'find-current'

// The ::highlight() rules live here rather than in styles.css because the CSS pipeline
// (Lightning CSS via Tailwind) does not know the pseudo-element yet and warns on every build.
let styled = false
function ensureStyles(): void {
  if (styled) return
  styled = true
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(`::highlight(${ALL}) { background: #fde68a; color: inherit; } ::highlight(${CURRENT}) { background: #f59e0b; color: #1c1917; }`)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
}

/** Visible elements whose text is searchable. The reading view covers everything, so it is the only scope while open. */
export function findScopes(): Element[] {
  const all = [...document.querySelectorAll<HTMLElement>('[data-find-scope]')].filter((el) => el.offsetParent !== null || el.getClientRects().length > 0)
  const reading = all.filter((el) => el.dataset.findScope === 'reading')
  return reading.length ? reading : all
}

export function collectMatches(scopes: Element[], query: string): Range[] {
  const needle = query.toLowerCase()
  if (!needle) return []
  const ranges: Range[] = []
  for (const scope of scopes) {
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        const parent = node.parentElement
        if (!parent || parent.closest('script,style,textarea,[data-find-ignore]')) return NodeFilter.FILTER_REJECT
        return NodeFilter.FILTER_ACCEPT
      }
    })
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? '').toLowerCase()
      let from = 0
      for (;;) {
        const at = text.indexOf(needle, from)
        if (at === -1) break
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + needle.length)
        ranges.push(range)
        from = at + needle.length
      }
    }
  }
  return ranges
}

export function paint(ranges: Range[], current: number): void {
  if (!('highlights' in CSS)) return
  ensureStyles()
  CSS.highlights.set(ALL, new Highlight(...ranges))
  CSS.highlights.set(CURRENT, new Highlight(...(ranges[current] ? [ranges[current]] : [])))
}

export function clearPaint(): void {
  if (!('highlights' in CSS)) return
  CSS.highlights.delete(ALL)
  CSS.highlights.delete(CURRENT)
}

/** Scrolls the nearest scrollable ancestor so the range sits mid-view; no-op when already visible. */
export function reveal(range: Range): void {
  let el = range.startContainer.parentElement
  while (el && !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) el = el.parentElement
  if (!el) return
  const box = el.getBoundingClientRect()
  const rect = range.getBoundingClientRect()
  if (rect.top >= box.top + 8 && rect.bottom <= box.bottom - 8) return
  el.scrollTop += rect.top - box.top - box.height / 2
}
