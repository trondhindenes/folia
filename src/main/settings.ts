import { randomBytes, randomUUID } from 'node:crypto'
import { userInfo } from 'node:os'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AssistantSettings, SearchSettings, ServerSettings, Settings } from '@ai-chat-tool/protocol'
import { dataRoot } from './storage/paths'

function defaults(): Settings {
  return {
    search: {
      enabled: false,
      runtime: 'binary',
      port: 8108,
      apiKey: randomBytes(24).toString('hex')
    },
    server: {
      url: '',
      name: safeUserName(),
      clientId: randomUUID()
    },
    assistant: {
      webAccess: true
    }
  }
}

function safeUserName(): string {
  try {
    return userInfo().username || 'me'
  } catch {
    return 'me'
  }
}

export class SettingsStore {
  private value: Settings
  private readonly file: string

  constructor() {
    this.file = join(dataRoot(), 'settings.json')
    this.value = defaults()
    if (existsSync(this.file)) {
      try {
        const stored = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Settings>
        this.value = {
          search: { ...this.value.search, ...(stored.search ?? {}) },
          server: { ...this.value.server, ...(stored.server ?? {}) },
          assistant: { ...this.value.assistant, ...(stored.assistant ?? {}) }
        }
      } catch {
        // Corrupt settings file: fall back to defaults and overwrite on next save.
      }
    }
    this.save()
  }

  get(): Settings {
    return structuredClone(this.value)
  }

  update(patch: { search?: Partial<SearchSettings>; server?: Partial<ServerSettings>; assistant?: Partial<AssistantSettings> }): Settings {
    this.value = {
      search: { ...this.value.search, ...(patch.search ?? {}) },
      server: { ...this.value.server, ...(patch.server ?? {}) },
      assistant: { ...this.value.assistant, ...(patch.assistant ?? {}) }
    }
    this.save()
    return this.get()
  }

  private save(): void {
    writeFileSync(this.file, JSON.stringify(this.value, null, 2) + '\n', 'utf8')
  }
}
