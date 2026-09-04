import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

/** All persistent data lives under one root so it can be moved or synced later. */
export function dataRoot(): string {
  const root = join(app.getPath('userData'), 'data')
  mkdirSync(root, { recursive: true })
  return root
}

export function dbPath(): string {
  return join(dataRoot(), 'app.db')
}

export function chatDir(chatId: string): string {
  const dir = join(dataRoot(), 'chats', chatId)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function attachmentsDir(chatId: string): string {
  const dir = join(chatDir(chatId), 'attachments')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function artifactsDir(chatId: string): string {
  const dir = join(chatDir(chatId), 'artifacts')
  mkdirSync(dir, { recursive: true })
  return dir
}
