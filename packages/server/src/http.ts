// Small helpers over node:http; enough for this server, no framework.
import type { IncomingMessage, ServerResponse } from 'node:http'

export type Req = IncomingMessage
export type Res = ServerResponse

export function json(res: Res, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

export function html(res: Res, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(body)
}

export function redirect(res: Res, location: string): void {
  res.writeHead(303, { location })
  res.end()
}

export function readBody(req: Req, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        reject(new Error('Body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export async function readJson<T>(req: Req, limit = 1024 * 1024): Promise<T> {
  const text = (await readBody(req, limit)).toString('utf8')
  try {
    return JSON.parse(text) as T
  } catch {
    throw new HttpError(400, 'Invalid JSON body')
  }
}

/** application/x-www-form-urlencoded, values trimmed of nothing; keys limited to plain strings. */
export async function readForm(req: Req, limit = 64 * 1024): Promise<Record<string, string>> {
  const text = (await readBody(req, limit)).toString('utf8')
  const out: Record<string, string> = {}
  for (const [k, v] of new URLSearchParams(text)) out[k] = v
  return out
}

export function wantsHtml(req: Req): boolean {
  return (req.headers.accept ?? '').includes('text/html')
}

export function cookies(req: Req): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

export function setCookie(res: Res, name: string, value: string, opts: { path: string; maxAge: number; secure: boolean }): void {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${opts.path}`, `Max-Age=${opts.maxAge}`, 'HttpOnly', 'SameSite=Lax']
  if (opts.secure) parts.push('Secure')
  const prev = res.getHeader('set-cookie')
  const list = Array.isArray(prev) ? prev : prev ? [String(prev)] : []
  res.setHeader('set-cookie', [...list, parts.join('; ')])
}

/** Browser POSTs must come from this origin; blocks cross-site form posts against cookie sessions. */
export function sameOrigin(req: Req): boolean {
  const site = req.headers['sec-fetch-site']
  if (site) return site === 'same-origin' || site === 'none'
  const origin = req.headers.origin
  if (!origin) return false
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

export function bearer(req: Req): string | null {
  const h = req.headers.authorization
  if (!h) return null
  const m = /^Bearer\s+(.+)$/i.exec(h)
  return m ? m[1].trim() : null
}

export function clientIp(req: Req): string {
  const fwd = req.headers['x-forwarded-for']
  const first = Array.isArray(fwd) ? fwd[0] : fwd?.split(',')[0]
  return (first ?? req.socket.remoteAddress ?? '?').trim().replace(/^::ffff:/, '')
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}
