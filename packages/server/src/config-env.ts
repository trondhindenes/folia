// Environment overlay for the server configuration. Variables named AI_CHAT_<PATH>
// set one setting each; `__` separates path segments and each segment is matched
// against the schema's camelCase keys with case and underscores ignored, so
// AI_CHAT_AUTH__PROVIDERS__MICROSOFT__CLIENT_SECRET sets auth.providers.microsoft.clientSecret.
// PORT and DATABASE_URL are accepted bare because hosting platforms set them.
// Values are coerced by the schema leaf they land on. Everything here is schema-driven
// and pure so it can be tested without a file or a database.
import type { z } from 'zod'

export const ENV_PREFIX = 'AI_CHAT_'
export const SEPARATOR = '__'
/** Bare names accepted without the prefix, mapped to their prefixed path. */
export const BARE_ALIASES: Record<string, string> = { PORT: 'PORT', DATABASE_URL: 'DATABASE_URL' }

type AnySchema = z.ZodType
// Zod 4 exposes the definition on `def`; typed loosely here so the walker can inspect any node.
interface Def {
  type: string
  innerType?: AnySchema
  in?: AnySchema
  shape?: Record<string, AnySchema>
  valueType?: AnySchema
  element?: AnySchema
}
const def = (s: AnySchema): Def => (s as unknown as { def: Def }).def

/** Strips optional/default/nullable wrappers. Metadata on any layer is collected. */
export function unwrap(schema: AnySchema): { core: AnySchema; type: string; meta: Record<string, unknown> } {
  let s = schema
  const meta: Record<string, unknown> = {}
  for (;;) {
    Object.assign(meta, (s as unknown as { meta(): Record<string, unknown> | undefined }).meta() ?? {})
    const d = def(s)
    if (['optional', 'default', 'nullable', 'nonoptional', 'readonly', 'catch', 'prefault'].includes(d.type) && d.innerType) s = d.innerType
    else if (d.type === 'pipe' && d.in) s = d.in
    else return { core: s, type: d.type, meta }
  }
}

const normalise = (s: string): string => s.toLowerCase().replace(/[-_]/g, '')

/** Finds the key in `keys` that an environment segment refers to. */
export function matchKey(keys: string[], segment: string): string | undefined {
  const wanted = normalise(segment)
  return keys.find((k) => normalise(k) === wanted)
}

/** Converts a string to the type the schema leaf expects. Throws with `what` in the message. */
export function coerce(leaf: AnySchema, value: string, what: string): unknown {
  const { core, type } = unwrap(leaf)
  switch (type) {
    case 'boolean': {
      const v = value.trim().toLowerCase()
      if (v === 'true' || v === '1') return true
      if (v === 'false' || v === '0') return false
      throw new Error(`${what}: expected true or false, got "${value}"`)
    }
    case 'number': {
      const n = Number(value.trim())
      if (!value.trim() || !Number.isFinite(n)) throw new Error(`${what}: expected a number, got "${value}"`)
      return n
    }
    case 'array': {
      const element = def(core).element
      const items = value.split(',').map((s) => s.trim()).filter(Boolean)
      return element ? items.map((item) => coerce(element, item, what)) : items
    }
    default:
      return value
  }
}

/**
 * Walks a parsed value alongside the schema and converts strings sitting in number,
 * boolean or list slots. Needed because `${VAR}` expansion in the file always yields
 * strings. Unknown keys are left untouched for the schema to reject.
 */
export function coerceStrings(schema: AnySchema, value: unknown, path: string[] = []): unknown {
  const { core, type } = unwrap(schema)
  const d = def(core)
  const isObj = value !== null && typeof value === 'object' && !Array.isArray(value)
  if (type === 'object' && d.shape && isObj) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = k in d.shape ? coerceStrings(d.shape[k], v, [...path, k]) : v
    return out
  }
  if (type === 'record' && d.valueType && isObj) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = coerceStrings(d.valueType, v, [...path, k])
    return out
  }
  if (type === 'array' && d.element && Array.isArray(value)) return value.map((v, i) => coerceStrings(d.element!, v, [...path, String(i)]))
  if (typeof value === 'string' && (type === 'boolean' || type === 'number' || type === 'array')) return coerce(schema, value, `config: ${path.join('.')}`)
  return value
}

export interface EnvEntry {
  /** Variable name as set, for error messages. */
  name: string
  segments: string[]
  value: string
}

/** Picks the configuration variables out of an environment. A prefixed name wins over its bare alias. */
export function collectEnv(env: NodeJS.ProcessEnv): EnvEntry[] {
  const entries: EnvEntry[] = []
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (name.startsWith(ENV_PREFIX) && name.length > ENV_PREFIX.length) {
      entries.push({ name, segments: name.slice(ENV_PREFIX.length).split(SEPARATOR), value })
    } else if (name in BARE_ALIASES && env[ENV_PREFIX + BARE_ALIASES[name]] === undefined) {
      entries.push({ name, segments: BARE_ALIASES[name].split(SEPARATOR), value })
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name))
}

/** Resolves an entry's segments to the schema path it addresses, using `current` to match record keys. */
export function resolvePath(schema: AnySchema, entry: EnvEntry, current: unknown): { path: string[]; leaf: AnySchema } {
  const where = `config: environment variable ${entry.name}`
  const path: string[] = []
  let node = schema
  let value = current
  for (let i = 0; i < entry.segments.length; i++) {
    const seg = entry.segments[i]
    const { core, type } = unwrap(node)
    const d = def(core)
    const here = path.join('.') || 'the top level'
    let key: string | undefined
    let next: AnySchema | undefined
    if (type === 'object' && d.shape) {
      key = matchKey(Object.keys(d.shape), seg)
      if (!key) throw new Error(`${where}: no setting "${seg}" under ${here}`)
      next = d.shape[key]
    } else if (type === 'record' && d.valueType) {
      const existing = value && typeof value === 'object' ? Object.keys(value as object) : []
      key = matchKey(existing, seg) ?? seg.toLowerCase()
      next = d.valueType
    } else {
      throw new Error(`${where}: ${here} is a value, not a section`)
    }
    path.push(key)
    node = next
    value = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined
  }
  const { type } = unwrap(node)
  if (type === 'object' || type === 'record') throw new Error(`${where}: ${path.join('.')} is a section; set one of its keys`)
  return { path, leaf: node }
}

function setPath(target: Record<string, unknown>, path: string[], value: unknown): void {
  let node = target
  for (const key of path.slice(0, -1)) {
    const existing = node[key]
    if (existing === null || typeof existing !== 'object' || Array.isArray(existing)) node[key] = {}
    else node[key] = { ...(existing as Record<string, unknown>) }
    node = node[key] as Record<string, unknown>
  }
  node[path[path.length - 1]] = value
}

export interface OverlayResult {
  value: Record<string, unknown>
  /** Top-level keys that at least one variable set. */
  topLevel: Set<string>
}

/** Applies the entries on top of `base` (not mutated). Throws on an unknown path or an unconvertible value. */
export function applyEnv(schema: AnySchema, base: Record<string, unknown>, entries: EnvEntry[]): OverlayResult {
  const value: Record<string, unknown> = { ...base }
  const topLevel = new Set<string>()
  for (const entry of entries) {
    const { path, leaf } = resolvePath(schema, entry, value)
    setPath(value, path, coerce(leaf, entry.value, `config: environment variable ${entry.name}`))
    topLevel.add(path[0])
  }
  return { value, topLevel }
}

/** Replaces values of leaves marked `.meta({ secret: true })` with `***`; `secret: 'url'` masks only the password in a URL. */
export function redact(schema: AnySchema, value: unknown): unknown {
  const { core, type, meta } = unwrap(schema)
  if (meta.secret === 'url' && typeof value === 'string') return value.replace(/\/\/([^:@/]*):[^@/]*@/, '//$1:***@')
  if (meta.secret && value !== undefined && value !== null && value !== '') return '***'
  const d = def(core)
  const isObj = value !== null && typeof value === 'object' && !Array.isArray(value)
  if (type === 'object' && d.shape && isObj) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, k in d.shape! ? redact(d.shape![k], v) : v]))
  }
  if (type === 'record' && d.valueType && isObj) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, redact(d.valueType!, v)]))
  }
  if (type === 'array' && d.element && Array.isArray(value)) return value.map((v) => redact(d.element!, v))
  return value
}
