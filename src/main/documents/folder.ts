// What is in a folder, for the assistant to choose from. Names and sizes only: nothing here
// opens a file.
import { readdirSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { MAX_OFFICE_BYTES, MAX_TEXT_BYTES, documentKind } from './index'

const MAX_ENTRIES = 1000
const MAX_DEPTH = 8
/** Folders that are never what the person meant, and are large enough to drown the rest. */
const SKIP = new Set(['node_modules', '__pycache__'])
/** Common formats this cannot read; said in the listing so the assistant does not try them. */
const UNREADABLE = new Set(['.pdf', '.pptx', '.ppt', '.doc', '.zip', '.png', '.jpg', '.jpeg', '.gif', '.mp4', '.mov', '.dmg', '.exe'])

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Every file under the folder, subfolders included, as full paths ready to pass to read_file.
 * Hidden entries are left out, and symlinks are not followed: a link could lead outside the
 * folder the person agreed to.
 */
export function listFolder(root: string): string {
  const files: string[] = []
  let truncated = false
  const walk = (dir: string, depth: number): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    const folders: string[] = []
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.startsWith('~$') || e.isSymbolicLink()) continue
      const path = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) folders.push(path)
      } else if (e.isFile()) {
        if (files.length >= MAX_ENTRIES) {
          truncated = true
          return
        }
        let bytes = 0
        try {
          bytes = statSync(path).size
        } catch {
          continue
        }
        const ext = extname(e.name).toLowerCase()
        const limit = documentKind(path) === 'text' ? MAX_TEXT_BYTES : MAX_OFFICE_BYTES
        const note = UNREADABLE.has(ext) ? ', not a readable format' : bytes > limit ? ', too large to read' : ''
        files.push(`${path} (${size(bytes)}${note})`)
      }
    }
    for (const f of folders) {
      if (truncated) return
      if (depth < MAX_DEPTH) walk(f, depth + 1)
    }
  }
  walk(root, 0)
  if (!files.length) return `${basename(root)} has no files in it.`
  const head = `${files.length} file${files.length === 1 ? '' : 's'} in ${root}${truncated ? ` (stopped at ${MAX_ENTRIES}; list a subfolder for the rest)` : ''}:`
  return `${head}\n${files.join('\n')}`
}
