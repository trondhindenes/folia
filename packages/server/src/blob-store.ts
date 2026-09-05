import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import type { Db } from './db/index.ts'
import { blobs } from './db/schema.ts'

export interface Blob {
  bytes: Buffer
  mediaType: string
}

/** Content-addressed bytes. Metadata is in Postgres, bytes live wherever the implementation keeps them. */
export interface BlobStore {
  put(bytes: Buffer, mediaType: string): Promise<string>
  get(hash: string): Promise<Blob | null>
}

const HASH = /^[0-9a-f]{64}$/

export class FileBlobStore implements BlobStore {
  constructor(
    private readonly db: Db,
    private readonly dir: string
  ) {
    mkdirSync(dir, { recursive: true })
  }

  async put(bytes: Buffer, mediaType: string): Promise<string> {
    const hash = createHash('sha256').update(bytes).digest('hex')
    const file = join(this.dir, hash)
    if (!existsSync(file)) writeFileSync(file, bytes)
    await this.db
      .insert(blobs)
      .values({ hash, mediaType, size: bytes.byteLength, createdAt: new Date() })
      .onConflictDoNothing()
    return hash
  }

  async get(hash: string): Promise<Blob | null> {
    if (!HASH.test(hash)) return null
    const [row] = await this.db.select({ mediaType: blobs.mediaType }).from(blobs).where(eq(blobs.hash, hash))
    const file = join(this.dir, hash)
    if (!row || !existsSync(file)) return null
    return { bytes: readFileSync(file), mediaType: row.mediaType }
  }
}
