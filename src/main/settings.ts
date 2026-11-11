import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AssistantSettings, AssistantSettingsPatch, PublishSettings, PublishSettingsPatch, Settings, SettingsPatch } from '@ai-chat-tool/protocol'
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
      clientId: randomUUID(),
      defaultShareWith: [],
      askBeforeShare: false
    },
    assistant: {
      webAccess: true,
      claudePath: '',
      backend: {
        enabled: false,
        baseUrl: '',
        apiKey: '',
        authToken: '',
        models: { opus: '', sonnet: '', haiku: '', fable: '' },
        disableNonessentialTraffic: true,
        disableExperimentalBetas: true,
        disableThinking: true
      }
    },
    reading: {
      toggleKey: ''
    },
    display: {
      dateFormat: 'system',
      clockFormat: 'system'
    },
    publish: {
      outline: { url: '', token: '' },
      onedrive: { clientId: '', tenantId: 'common', sharedAccess: false }
    }
  }
}

/** One nested object per provider, each merged field by field. */
function mergePublish(current: PublishSettings, patch: PublishSettingsPatch | undefined): PublishSettings {
  return {
    outline: { ...current.outline, ...(patch?.outline ?? {}) },
    onedrive: { ...current.onedrive, ...(patch?.onedrive ?? {}) }
  }
}

/** `backend` and its model map are nested, so a patch has to merge into them rather than replace them. */
function mergeAssistant(current: AssistantSettings, patch: AssistantSettingsPatch | undefined): AssistantSettings {
  const { backend, ...rest } = patch ?? {}
  return {
    ...current,
    ...rest,
    backend: {
      ...current.backend,
      ...(backend ?? {}),
      models: { ...current.backend.models, ...(backend?.models ?? {}) }
    }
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
        // Older files carried a display name; the server profile owns that now.
        const { url, clientId, defaultShareWith, askBeforeShare } = { ...this.value.server, ...(stored.server ?? {}) }
        this.value = {
          search: { ...this.value.search, ...(stored.search ?? {}) },
          server: { url, clientId, defaultShareWith: Array.isArray(defaultShareWith) ? defaultShareWith : [], askBeforeShare: !!askBeforeShare },
          assistant: mergeAssistant(this.value.assistant, stored.assistant),
          reading: { ...this.value.reading, ...(stored.reading ?? {}) },
          display: { ...this.value.display, ...(stored.display ?? {}) },
          publish: mergePublish(this.value.publish, stored.publish)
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

  update(patch: SettingsPatch): Settings {
    this.value = {
      search: { ...this.value.search, ...(patch.search ?? {}) },
      server: { ...this.value.server, ...(patch.server ?? {}) },
      assistant: mergeAssistant(this.value.assistant, patch.assistant),
      reading: { ...this.value.reading, ...(patch.reading ?? {}) },
      display: { ...this.value.display, ...(patch.display ?? {}) },
      publish: mergePublish(this.value.publish, patch.publish)
    }
    this.save()
    return this.get()
  }

  private save(): void {
    writeFileSync(this.file, JSON.stringify(this.value, null, 2) + '\n', 'utf8')
  }
}
