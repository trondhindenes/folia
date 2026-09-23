// OneDrive through Microsoft Graph. The artifact is written as a plain .md file, so it round-trips
// and Word or a browser can open it; the folder it lands in is the "target". Sign-in is MSAL's
// device-code flow: no loopback server, works in locked-down tenants, and only asks for
// Files.ReadWrite (the user's own drive), which needs no admin consent.
import { safeStorage, shell } from 'electron'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PublicClientApplication, type AccountInfo, type ICachePlugin, type TokenCacheContext } from '@azure/msal-node'
import type { OneDriveSettings, PublishTarget } from '@ai-chat-tool/protocol'
import { dataRoot } from '../storage/paths'
import type { PublishDoc, Publisher, RemoteDoc } from './publisher'

const GRAPH = 'https://graph.microsoft.com/v1.0'
/** Simple upload is fine up to 4 MB; markdown never gets near that. */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024

interface DriveItem {
  id: string
  name: string
  webUrl: string
  eTag: string
  folder?: { childCount: number }
  file?: { mimeType: string }
  parentReference?: { driveId?: string; id?: string; path?: string; name?: string }
  /** Set on sharedWithMe entries: the real item, which lives in someone else's drive. */
  remoteItem?: DriveItem & { shared?: { sharedBy?: { user?: { displayName?: string } } } }
}

/**
 * Items are addressed as "driveId/itemId" everywhere the app stores or hands out an id, because a
 * file in a shared or team folder is not in the user's own drive and /me/drive cannot reach it.
 */
const ITEM_SELECT = '$select=id,name,webUrl,eTag,file,folder,parentReference'

function itemRef(item: DriveItem): string {
  const driveId = item.parentReference?.driveId
  if (!driveId) throw new Error(`OneDrive did not say which drive ${item.name} is in`)
  return `${driveId}/${item.id}`
}

function itemPath(ref: string): string {
  const i = ref.indexOf('/')
  if (i <= 0) throw new Error('Malformed OneDrive item reference')
  return `/drives/${encodeURIComponent(ref.slice(0, i))}/items/${encodeURIComponent(ref.slice(i + 1))}`
}

/** The shares endpoint takes a base64url "u!" token built from any sharing link or webUrl. */
function shareToken(url: string): string {
  return 'u!' + Buffer.from(url).toString('base64').replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-')
}

/** MSAL's token cache persisted next to the database, encrypted with the OS keychain when possible. */
class EncryptedCache implements ICachePlugin {
  private readonly file = join(dataRoot(), 'onedrive-tokens.bin')

  async beforeCacheAccess(ctx: TokenCacheContext): Promise<void> {
    if (!existsSync(this.file)) return
    try {
      const raw = readFileSync(this.file)
      ctx.tokenCache.deserialize(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8'))
    } catch (err) {
      console.warn('[onedrive] could not read the token cache, starting over', err)
    }
  }

  async afterCacheAccess(ctx: TokenCacheContext): Promise<void> {
    if (!ctx.cacheHasChanged) return
    const text = ctx.tokenCache.serialize()
    if (safeStorage.isEncryptionAvailable()) {
      writeFileSync(this.file, safeStorage.encryptString(text), { mode: 0o600 })
    } else {
      console.warn('[onedrive] OS encryption unavailable; storing tokens unencrypted with owner-only permissions')
      writeFileSync(this.file, text, { mode: 0o600 })
    }
  }

  clear(): void {
    if (existsSync(this.file)) unlinkSync(this.file)
  }
}

export class OneDrivePublisher implements Publisher {
  readonly provider = 'onedrive' as const
  private readonly cache = new EncryptedCache()
  private app: { key: string; pca: PublicClientApplication } | null = null
  private pending: { cancel: boolean } | null = null

  constructor(private readonly settings: () => OneDriveSettings) {}

  configured(): boolean {
    return !!this.settings().clientId.trim()
  }

  /** Shared and team folders need the .All permission; without that wish, ask for the least. */
  private scopes(): string[] {
    return [this.settings().sharedAccess ? 'Files.ReadWrite.All' : 'Files.ReadWrite']
  }

  /** One MSAL client per (clientId, tenant); a settings change gets a fresh one. */
  private client(): PublicClientApplication {
    const s = this.settings()
    const clientId = s.clientId.trim()
    if (!clientId) throw new Error('OneDrive is not configured: set the app registration in Settings')
    const tenant = s.tenantId.trim() || 'common'
    const key = `${clientId}@${tenant}`
    if (this.app?.key !== key) {
      this.app = {
        key,
        pca: new PublicClientApplication({
          auth: { clientId, authority: `https://login.microsoftonline.com/${tenant}` },
          cache: { cachePlugin: this.cache }
        })
      }
    }
    return this.app.pca
  }

  private async account(): Promise<AccountInfo | null> {
    const accounts = await this.client().getTokenCache().getAllAccounts()
    return accounts[0] ?? null
  }

  private async token(): Promise<string> {
    const account = await this.account()
    if (!account) throw new Error('Not signed in to OneDrive: sign in from Settings → Publishing')
    try {
      const result = await this.client().acquireTokenSilent({ account, scopes: this.scopes() })
      return result.accessToken
    } catch (err) {
      throw new Error(`OneDrive needs a fresh sign-in from Settings → Publishing (${(err as Error).message})`)
    }
  }

  async signIn(onCode: (code: { userCode: string; verificationUri: string }) => void): Promise<void> {
    this.pending?.cancel === false && (this.pending.cancel = true)
    const request = {
      scopes: this.scopes(),
      cancel: false,
      deviceCodeCallback: (res: { userCode: string; verificationUri: string }) => {
        onCode({ userCode: res.userCode, verificationUri: res.verificationUri })
        void shell.openExternal(res.verificationUri)
      }
    }
    this.pending = request
    try {
      const result = await this.client().acquireTokenByDeviceCode(request)
      if (!result) throw new Error('Sign-in did not complete')
    } finally {
      if (this.pending === request) this.pending = null
    }
  }

  cancelSignIn(): void {
    if (this.pending) this.pending.cancel = true
  }

  async signOut(): Promise<void> {
    const account = await this.account()
    if (account) await this.client().getTokenCache().removeAccount(account)
    this.cache.clear()
  }

  async check(): Promise<{ account: string }> {
    await this.token()
    const account = await this.account()
    return { account: account?.name ? `${account.name} (${account.username})` : (account?.username ?? 'unknown account') }
  }

  private async graph<T>(method: 'GET' | 'PUT', path: string, body?: string, headers: Record<string, string> = {}): Promise<T> {
    const token = await this.token()
    let res: Response
    try {
      res = await fetch(`${GRAPH}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, body })
    } catch (err) {
      throw new Error(`Could not reach Microsoft Graph: ${(err as Error).message}`)
    }
    const payload = (await res.json().catch(() => ({}))) as T & { error?: { code?: string; message?: string } }
    if (!res.ok) {
      const e = payload.error
      throw new Error(`OneDrive: ${e?.message ?? `HTTP ${res.status}`}${e?.code ? ` (${e.code})` : ''}`)
    }
    return payload
  }

  /**
   * The user's own top level and its folders, then folders other people shared with them when
   * shared access is on. Anything deeper, or a team library, is reached by pasting its link.
   */
  async targets(): Promise<PublishTarget[]> {
    const root = await this.graph<DriveItem>('GET', `/me/drive/root?${ITEM_SELECT}`)
    const page = await this.graph<{ value: DriveItem[] }>('GET', `/me/drive/root/children?${ITEM_SELECT}&$top=999`)
    const folders = page.value.filter((i) => i.folder).sort((a, b) => a.name.localeCompare(b.name))
    const out: PublishTarget[] = [
      { provider: this.provider, id: itemRef(root), label: 'OneDrive (top level)' },
      ...folders.map((f) => ({ provider: this.provider, id: itemRef(f), label: f.name }))
    ]
    if (this.settings().sharedAccess) {
      const shared = await this.graph<{ value: DriveItem[] }>('GET', '/me/drive/sharedWithMe').catch(() => ({ value: [] }))
      for (const entry of shared.value) {
        const item = entry.remoteItem
        if (!item?.folder || !item.parentReference?.driveId) continue
        const by = item.shared?.sharedBy?.user?.displayName
        out.push({ provider: this.provider, id: itemRef(item), label: by ? `${item.name} (shared by ${by})` : `${item.name} (shared)` })
      }
    }
    return out
  }

  /** "/drives/…/root:/Documents/Notes" → "Documents/Notes"; a drive's root reads as OneDrive. */
  private folderLabel(item: DriveItem): string {
    const path = item.parentReference?.path ?? ''
    const rel = decodeURIComponent(path.replace(/^\/drives\/[^/]+\/root:?|^\/drive\/root:?/, '')).replace(/^\/+/, '')
    return rel || 'OneDrive'
  }

  /** A folder from a pasted link: a shared folder, a Teams channel's Files, a deep folder anywhere. */
  async resolveTarget(ref: string): Promise<PublishTarget> {
    const r = ref.trim()
    if (!/^https?:\/\//i.test(r)) throw new Error('Paste the folder link from OneDrive, SharePoint or Teams')
    const item = await this.graph<DriveItem>('GET', `/shares/${shareToken(r)}/driveItem?${ITEM_SELECT}`)
    if (!item.folder) throw new Error(`${item.name} is a file; paste a folder link, or link the file itself below`)
    const parent = this.folderLabel(item)
    return { provider: this.provider, id: itemRef(item), label: parent === 'OneDrive' ? item.name : `${parent}/${item.name}` }
  }

  private remote(item: DriveItem): RemoteDoc {
    return { id: itemRef(item), url: item.webUrl, version: item.eTag, title: item.name, targetLabel: this.folderLabel(item) }
  }

  private upload(path: string, doc: PublishDoc): Promise<DriveItem> {
    const bytes = Buffer.byteLength(doc.raw, 'utf8')
    if (bytes > MAX_UPLOAD_BYTES) throw new Error(`${doc.name} is ${Math.round(bytes / 1024 / 1024)} MB; OneDrive uploads from Folia stop at 4 MB`)
    return this.graph<DriveItem>('PUT', path, doc.raw, { 'Content-Type': 'text/markdown; charset=utf-8' })
  }

  async create(doc: PublishDoc, target: PublishTarget): Promise<RemoteDoc> {
    // Refuse rather than overwrite a file that is already there: link to it instead.
    const item = await this.upload(`${itemPath(target.id)}:/${encodeURIComponent(doc.name)}:/content?@microsoft.graph.conflictBehavior=fail`, doc).catch(
      (err: Error) => {
        if (/nameAlreadyExists/i.test(err.message)) throw new Error(`${doc.name} already exists in ${target.label}. Paste its link to attach to it instead.`)
        throw err
      }
    )
    return this.remote(item)
  }

  async update(doc: PublishDoc, remoteId: string): Promise<RemoteDoc> {
    return this.remote(await this.upload(`${itemPath(remoteId)}/content`, doc))
  }

  /**
   * A web or sharing URL goes through the shares endpoint, which resolves anything the signed-in
   * user can reach; a path like /Documents/notes.md is looked up in the drive; anything else is an item id.
   */
  async resolve(ref: string): Promise<RemoteDoc> {
    const r = ref.trim()
    if (!r) throw new Error('Paste the file link or its path in OneDrive')
    let item: DriveItem
    if (/^https?:\/\//i.test(r)) {
      item = await this.graph<DriveItem>('GET', `/shares/${shareToken(r)}/driveItem?${ITEM_SELECT}`)
    } else if (r.startsWith('/')) {
      item = await this.graph<DriveItem>('GET', `/me/drive/root:${r.split('/').map(encodeURIComponent).join('/')}?${ITEM_SELECT}`)
    } else if (r.includes('/')) {
      item = await this.graph<DriveItem>('GET', `${itemPath(r)}?${ITEM_SELECT}`)
    } else {
      item = await this.graph<DriveItem>('GET', `/me/drive/items/${encodeURIComponent(r)}?${ITEM_SELECT}`)
    }
    if (item.folder) throw new Error(`${item.name} is a folder; link to a file`)
    return this.remote(item)
  }
}
