import { contextBridge, ipcRenderer } from 'electron'
import type { Api, EventName, Events } from '@ai-chat-tool/protocol'

function ns<K extends keyof Api>(name: K, methods: (keyof Api[K])[]): Api[K] {
  const out: Record<string, unknown> = {}
  for (const m of methods) {
    out[m as string] = (...args: unknown[]) => ipcRenderer.invoke(`${name}:${String(m)}`, ...args)
  }
  return out as Api[K]
}

const api: Api = {
  app: ns('app', ['info', 'claudeCli', 'backendModels']),
  settings: ns('settings', ['get', 'update']),
  search: ns('search', ['status', 'download', 'reindex', 'query']),
  sync: ns('sync', ['status', 'directory', 'access', 'forgetServer']),
  auth: ns('auth', ['signIn', 'cancelSignIn', 'signOut']),
  admin: ns('admin', ['users', 'updateUser', 'createInvite', 'groups', 'createGroup', 'deleteGroup', 'groupMembers', 'addGroupMember', 'removeGroupMember']),
  topics: ns('topics', ['list', 'create', 'update', 'remove']),
  chats: ns('chats', ['list', 'get', 'create', 'update', 'remove', 'messages', 'send', 'retry', 'queue', 'dequeue', 'cancel', 'summarize', 'share', 'grant', 'revoke', 'unshare']),
  claudeSessions: ns('claudeSessions', ['list', 'import']),
  bookmarks: ns('bookmarks', ['list', 'toggle', 'clear']),
  references: ns('references', ['list', 'addFiles', 'addArtifact', 'addChat', 'remove']),
  approvals: ns('approvals', ['list', 'respond', 'grants', 'revoke']),
  publish: ns('publish', ['targets', 'links', 'push', 'update', 'link', 'refresh', 'resolveTarget', 'unlink', 'check', 'signIn', 'cancelSignIn', 'signOut']),
  artifacts: ns('artifacts', ['list', 'read', 'write', 'remove', 'revealInFinder'])
}

function on<E extends EventName>(event: E, handler: (payload: Events[E]) => void): () => void {
  const listener = (_e: unknown, payload: Events[E]) => handler(payload)
  ipcRenderer.on(event, listener)
  return () => ipcRenderer.removeListener(event, listener)
}

contextBridge.exposeInMainWorld('api', api)
contextBridge.exposeInMainWorld('platform', process.platform)
contextBridge.exposeInMainWorld('events', { on })
