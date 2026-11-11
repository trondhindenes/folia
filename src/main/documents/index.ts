// Turns a file on disk into lines of text the assistant can page through and search: plain text
// as it is, Word documents as markdown, Excel workbooks as one tab-separated block per sheet.
// Everything that reads a user's file for the model goes through here, so the size limits and
// the output cap live in one place.
import { readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import mammoth from 'mammoth'
import TurndownService from 'turndown'
import { gfm } from '@joplin/turndown-plugin-gfm'
import * as XLSX from 'xlsx'

export type DocumentKind = 'text' | 'word' | 'workbook'

/** Text files above this are refused: they belong in the chat, not in a turn's context. */
export const MAX_TEXT_BYTES = 512 * 1024
/** Office files are mostly markup and formatting, so their size says little about their text. */
export const MAX_OFFICE_BYTES = 25 * 1024 * 1024
/** Most text one call returns. Longer documents are read a page at a time. */
const PAGE_CHARS = 40_000
const MAX_MATCHES = 50
const MATCH_CHARS = 300

const WORD = new Set(['.docx'])
const WORKBOOK = new Set(['.xlsx', '.xlsm', '.xlsb', '.xls', '.ods'])

export function documentKind(path: string): DocumentKind {
  const ext = extname(path).toLowerCase()
  if (WORD.has(ext)) return 'word'
  if (WORKBOOK.has(ext)) return 'workbook'
  return 'text'
}

/** A NUL byte early in the file is the usual cheap signal that this is not text. */
function isBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8192).includes(0)
}

const mb = (bytes: number): string => `${Math.round(bytes / (1024 * 1024))} MB`
const kb = (bytes: number): string => `${Math.round(bytes / 1024)} KB`

/** Throws, with a sentence fit to show the user or the model, when the file cannot be read as a document. */
export function checkReadable(path: string): void {
  const name = basename(path)
  const stat = statSync(path)
  if (!stat.isFile()) throw new Error(`${name} is not a file`)
  if (documentKind(path) === 'text') {
    if (stat.size > MAX_TEXT_BYTES) throw new Error(`${name} is larger than ${kb(MAX_TEXT_BYTES)}`)
    if (isBinary(readFileSync(path)))
      throw new Error(`${name} is not a text file, a Word document (.docx) or an Excel workbook (.xlsx, .xls)`)
  } else if (stat.size > MAX_OFFICE_BYTES) {
    throw new Error(`${name} is larger than ${mb(MAX_OFFICE_BYTES)}`)
  }
}

/** A named run of lines: a sheet of a workbook. `start` is 1-based, `end` inclusive. */
export interface Section {
  name: string
  start: number
  end: number
}

export interface RenderedDocument {
  kind: DocumentKind
  lines: string[]
  sections: Section[]
}

export function renderText(text: string): RenderedDocument {
  return { kind: 'text', lines: text.split(/\r?\n/), sections: [] }
}

async function renderWord(buf: Buffer): Promise<RenderedDocument> {
  // Pictures would arrive as base64 data URIs, which are all cost and no content here.
  const { value: html } = await mammoth.convertToHtml(
    { buffer: buf },
    { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) }
  )
  const turndown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' })
  turndown.use(gfm)
  turndown.remove('img')
  return { kind: 'word', lines: turndown.turndown(html).split('\n'), sections: [] }
}

const oneLine = (s: string): string => s.replace(/[\t\r\n]+/g, ' ').trim()

/** What the cell shows in Excel: the formatted text when the file carries one, else the value. */
function cellText(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.t === 'z') return ''
  if (cell.w !== undefined) return oneLine(cell.w)
  if (cell.v instanceof Date) return cell.v.toISOString().slice(0, 10)
  return cell.v === undefined ? '' : oneLine(String(cell.v))
}

/**
 * One block per sheet: a heading, a line of column letters, then a line per row that has data,
 * led by its row number, so every value can be traced back to a cell. Formulas appear as the
 * values Excel last calculated for them.
 */
function renderWorkbook(buf: Buffer): RenderedDocument {
  const wb = XLSX.read(buf, { type: 'buffer', dense: true, cellDates: true, dateNF: 'yyyy-mm-dd', cellFormula: false, cellHTML: false })
  const blocks = wb.SheetNames.map((name) => {
    const data = ((wb.Sheets[name] as XLSX.DenseWorkSheet)['!data'] ?? []) as (XLSX.CellObject | undefined)[][]
    // Sparse on both axes: forEach visits only rows and cells that exist.
    const rows: { r: number; cells: string[] }[] = []
    let minCol = Infinity
    let maxCol = -1
    data.forEach((row, r) => {
      const cells: string[] = []
      row.forEach((cell, c) => {
        const text = cellText(cell)
        if (!text) return
        cells[c] = text
        minCol = Math.min(minCol, c)
        maxCol = Math.max(maxCol, c)
      })
      if (cells.length) rows.push({ r, cells })
    })
    if (!rows.length) return { name, rows: 0, lines: [`## Sheet "${name}" (empty)`] }
    const letters: string[] = []
    for (let c = minCol; c <= maxCol; c++) letters.push(XLSX.utils.encode_col(c))
    const lines = [
      `## Sheet "${name}" (${rows.length} rows, columns ${letters[0]}-${letters[letters.length - 1]})`,
      `row\t${letters.join('\t')}`
    ]
    for (const { r, cells } of rows) {
      const out: string[] = []
      for (let c = minCol; c < cells.length; c++) out.push(cells[c] ?? '')
      lines.push(`${r + 1}\t${out.join('\t')}`)
    }
    return { name, rows: rows.length, lines }
  })

  // The overview comes first, so the first page of any workbook says what else is in it.
  const overview = blocks.length + 2
  const sections: Section[] = []
  let at = overview + 1
  for (const b of blocks) {
    sections.push({ name: b.name, start: at, end: at + b.lines.length - 1 })
    at += b.lines.length + 1
  }
  const lines = [
    `Workbook with ${blocks.length} sheet${blocks.length === 1 ? '' : 's'}. Columns are tab-separated; each row starts with its row number.`,
    ...blocks.map((b, i) => `- "${b.name}": ${b.rows} rows, lines ${sections[i].start}-${sections[i].end}`),
    ''
  ]
  blocks.forEach((b, i) => {
    lines.push(...b.lines)
    if (i < blocks.length - 1) lines.push('')
  })
  return { kind: 'workbook', lines, sections }
}

/** Paging and searching one document means several calls in a row; parse it once. */
const cache = new Map<string, { mtimeMs: number; size: number; doc: RenderedDocument }>()
const CACHE_ENTRIES = 4

/** Throws when the file is missing, too large or not a kind of document this can read. */
export async function renderDocument(path: string): Promise<RenderedDocument> {
  checkReadable(path)
  const stat = statSync(path)
  const hit = cache.get(path)
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.doc
  const buf = readFileSync(path)
  const kind = documentKind(path)
  let doc: RenderedDocument
  try {
    doc = kind === 'word' ? await renderWord(buf) : kind === 'workbook' ? renderWorkbook(buf) : renderText(buf.toString('utf8'))
  } catch (err) {
    throw new Error(`${basename(path)} could not be opened as ${kind === 'word' ? 'a Word document' : 'a workbook'}: ${(err as Error).message}`)
  }
  cache.delete(path)
  cache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, doc })
  if (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!)
  return doc
}

export interface PageOptions {
  /** Restrict to one sheet of a workbook, by name. */
  sheet?: string
  /** First line to return, 1-based, counted over the whole document. */
  offset?: number
  /** Most lines to return. */
  limit?: number
}

export type DocumentText = { ok: true; text: string } | { ok: false; error: string }

function sectionOf(doc: RenderedDocument, label: string, sheet: string | undefined): { ok: true; section: Section | null } | { ok: false; error: string } {
  const wanted = sheet?.trim()
  if (!wanted) return { ok: true, section: null }
  const section = doc.sections.find((s) => s.name.toLowerCase() === wanted.toLowerCase())
  if (section) return { ok: true, section }
  const names = doc.sections.map((s) => `"${s.name}"`).join(', ')
  return { ok: false, error: names ? `${label} has no sheet named "${wanted}". Sheets: ${names}` : `${label} is not a workbook, so it has no sheets.` }
}

/** One page of the document: as many whole lines from `offset` as fit, and where to continue. */
export function pageOf(doc: RenderedDocument, label: string, opts: PageOptions = {}): DocumentText {
  const found = sectionOf(doc, label, opts.sheet)
  if (!found.ok) return found
  const first = found.section?.start ?? 1
  const last = found.section?.end ?? doc.lines.length
  const from = Math.max(first, Math.floor(opts.offset ?? first))
  if (from > last) return { ok: false, error: `${label} ends at line ${last}; there is nothing at line ${from}.` }
  const until = opts.limit ? Math.min(last, from + Math.max(1, Math.floor(opts.limit)) - 1) : last

  const out: string[] = []
  let chars = 0
  let to = from - 1
  for (let n = from; n <= until; n++) {
    const line = doc.lines[n - 1]
    // Always return at least one line, cut short if it alone is over the cap.
    if (out.length && chars + line.length + 1 > PAGE_CHARS) break
    out.push(line.length > PAGE_CHARS ? `${line.slice(0, PAGE_CHARS)} [line cut short]` : line)
    chars += line.length + 1
    to = n
  }
  const whole = from === 1 && to === doc.lines.length
  const header = whole ? '' : `[${label}: lines ${from}-${to} of ${doc.lines.length}]\n`
  const more = to < last ? `\n[More follows. Continue with offset=${to + 1}${found.section ? ` and the same sheet` : ''}, or use the search tool to find a specific part.]` : ''
  return { ok: true, text: `${header}${out.join('\n')}${more}` }
}

/**
 * Lines containing the query, ignoring case. When the phrase as a whole is nowhere, lines that
 * contain every word of it count instead, which is what a search for "rack power" usually means.
 */
export function searchIn(doc: RenderedDocument, label: string, query: string, sheet?: string): DocumentText {
  const found = sectionOf(doc, label, sheet)
  if (!found.ok) return found
  const q = query.trim().toLowerCase()
  if (!q) return { ok: false, error: 'Give some text to search for.' }
  const first = found.section?.start ?? 1
  const last = found.section?.end ?? doc.lines.length
  const scan = (test: (line: string) => boolean): number[] => {
    const hits: number[] = []
    for (let n = first; n <= last; n++) if (test(doc.lines[n - 1].toLowerCase())) hits.push(n)
    return hits
  }
  let hits = scan((line) => line.includes(q))
  const words = q.split(/\s+/)
  if (!hits.length && words.length > 1) hits = scan((line) => words.every((w) => line.includes(w)))
  if (!hits.length) return { ok: true, text: `No lines in ${label}${found.section ? `, sheet "${found.section.name}",` : ''} contain "${query.trim()}".` }

  const shown = hits.slice(0, MAX_MATCHES).map((n) => {
    const line = doc.lines[n - 1]
    const where = found.section ? '' : doc.sections.find((s) => n >= s.start && n <= s.end)
    const text = line.length > MATCH_CHARS ? `${line.slice(0, MATCH_CHARS)}…` : line
    return `line ${n}${where ? ` (sheet "${where.name}")` : ''}: ${text}`
  })
  const head = `${hits.length} matching line${hits.length === 1 ? '' : 's'} in ${label}${hits.length > MAX_MATCHES ? `, first ${MAX_MATCHES} shown` : ''}. Read around one by passing its line number as offset.`
  return { ok: true, text: `${head}\n${shown.join('\n')}` }
}
