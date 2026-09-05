import { safeStorage } from 'electron'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UserInfo } from '@ai-chat-tool/protocol'
import { dataRoot } from '../storage/paths'

export interface StoredSession {
  /** Server the token belongs to; a different URL in settings makes it unusable. */
  url: string
  token: string
  /** Last known profile, so the UI can show who we are before the server answers. */
  user: UserInfo
}

/**
 * Keeps the sync server session token outside settings.json, encrypted with the
 * OS keychain through Electron's safeStorage when that is available.
 */
export class TokenStore {
  private readonly file = join(dataRoot(), 'server-session.bin')
  private cached: StoredSession | null | undefined

  get(): StoredSession | null {
    if (this.cached !== undefined) return this.cached
    this.cached = null
    if (!existsSync(this.file)) return null
    try {
      const raw = readFileSync(this.file)
      const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8')
      const parsed = JSON.parse(text) as StoredSession
      if (parsed?.url && parsed?.token && parsed?.user) this.cached = parsed
    } catch (err) {
      console.warn('[auth] could not read stored session, ignoring it', err)
    }
    return this.cached
  }

  set(session: StoredSession): void {
    const text = JSON.stringify(session)
    if (safeStorage.isEncryptionAvailable()) {
      writeFileSync(this.file, safeStorage.encryptString(text), { mode: 0o600 })
    } else {
      console.warn('[auth] OS encryption unavailable; storing the session token unencrypted with owner-only permissions')
      writeFileSync(this.file, text, { mode: 0o600 })
    }
    this.cached = session
  }

  clear(): void {
    this.cached = null
    if (existsSync(this.file)) unlinkSync(this.file)
  }
}
