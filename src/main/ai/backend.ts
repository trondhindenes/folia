// Asks a custom endpoint what it actually serves. Both the OpenAI-compatible shape (vLLM, most
// gateways) and Anthropic's own /v1/models answer with `data[].id`, so one probe covers either.
import type { BackendProbe, BackendSettings } from '@ai-chat-tool/protocol'

const TIMEOUT_MS = 6000

/** Pull model ids out of whichever of the two shapes came back. */
function modelIds(payload: unknown): string[] {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as { data?: unknown })?.data)
      ? ((payload as { data: unknown[] }).data)
      : null
  if (!list) return []
  return list
    .map((entry) => (typeof entry === 'string' ? entry : typeof (entry as { id?: unknown })?.id === 'string' ? (entry as { id: string }).id : ''))
    .filter(Boolean)
}

export async function probeBackendModels(backend: BackendSettings): Promise<BackendProbe> {
  const base = backend.baseUrl.trim().replace(/\/+$/, '')
  if (!base) return { ok: false, url: '', models: [], status: null, error: 'Set a base URL first.' }
  const url = `${base}/v1/models`

  const headers: Record<string, string> = { accept: 'application/json', 'anthropic-version': '2023-06-01' }
  const key = backend.apiKey.trim()
  const token = backend.authToken.trim()
  // Send both conventions: OpenAI-compatible servers read the bearer, Anthropic reads x-api-key.
  if (key) {
    headers['x-api-key'] = key
    headers.authorization = `Bearer ${key}`
  }
  if (token) headers.authorization = `Bearer ${token}`

  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
    const text = await res.text()
    if (!res.ok) {
      const detail = text.trim().slice(0, 200)
      return { ok: false, url, models: [], status: res.status, error: `${res.status} ${res.statusText}${detail ? ` — ${detail}` : ''}` }
    }
    let payload: unknown
    try {
      payload = JSON.parse(text)
    } catch {
      return { ok: false, url, models: [], status: res.status, error: 'The endpoint answered, but not with JSON. Is this the API origin?' }
    }
    const models = modelIds(payload)
    if (models.length === 0) {
      return { ok: false, url, models: [], status: res.status, error: 'The endpoint listed no models.' }
    }
    return { ok: true, url, models, status: res.status, error: null }
  } catch (err) {
    const e = err as Error
    const reason = e.name === 'TimeoutError' ? `No answer within ${TIMEOUT_MS / 1000}s` : e.message
    return { ok: false, url, models: [], status: null, error: reason }
  }
}
