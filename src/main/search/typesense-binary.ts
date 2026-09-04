import { execFile } from 'node:child_process'
import { chmodSync, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { dataRoot } from '../storage/paths'

export const TYPESENSE_VERSION = '30.2'

export function typesenseRoot(): string {
  const dir = join(dataRoot(), 'typesense')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function typesenseBinaryPath(version = TYPESENSE_VERSION): string {
  return join(typesenseRoot(), 'bin', `typesense-server-${version}`)
}

export function isBinaryInstalled(version = TYPESENSE_VERSION): boolean {
  return existsSync(typesenseBinaryPath(version))
}

function downloadUrl(version: string): string {
  const os = process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : null
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'amd64' : null
  if (!os || !arch) throw new Error(`No Typesense build for ${process.platform}/${process.arch}`)
  return `https://dl.typesense.org/releases/${version}/typesense-server-${version}-${os}-${arch}.tar.gz`
}

/** Download and unpack the Typesense server binary. Progress is reported as 0..1. */
export async function downloadBinary(
  onProgress: (fraction: number) => void,
  version = TYPESENSE_VERSION
): Promise<string> {
  const binDir = join(typesenseRoot(), 'bin')
  const tmpDir = join(typesenseRoot(), 'tmp')
  rmSync(tmpDir, { recursive: true, force: true })
  mkdirSync(binDir, { recursive: true })
  mkdirSync(tmpDir, { recursive: true })

  const url = downloadUrl(version)
  const res = await fetch(url)
  if (!res.ok || !res.body) throw new Error(`Download failed: ${res.status} ${res.statusText} (${url})`)
  const total = Number(res.headers.get('content-length') ?? 0)
  let received = 0
  let lastReported = -1
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength
      if (total > 0) {
        const f = Math.floor((received / total) * 50) / 50
        if (f !== lastReported) {
          lastReported = f
          onProgress(f)
        }
      }
      controller.enqueue(chunk)
    }
  })
  const archive = join(tmpDir, 'typesense.tar.gz')
  await pipeline(Readable.fromWeb(res.body.pipeThrough(counter) as never), createWriteStream(archive))

  await promisify(execFile)('tar', ['-xzf', archive, '-C', tmpDir])
  const extracted = join(tmpDir, 'typesense-server')
  if (!existsSync(extracted)) throw new Error('Archive did not contain typesense-server')
  const target = typesenseBinaryPath(version)
  renameSync(extracted, target)
  chmodSync(target, 0o755)
  rmSync(tmpDir, { recursive: true, force: true })
  onProgress(1)
  return target
}
