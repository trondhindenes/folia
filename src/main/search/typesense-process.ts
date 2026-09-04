import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { typesenseRoot } from './typesense-binary'

export interface RuntimeConfig {
  binaryPath: string
  port: number
  apiKey: string
}

/** Manages a locally spawned typesense-server ("binary" runtime). */
export class BinaryRuntime {
  private child: ChildProcess | null = null
  private ownsProcess = false
  private log: string[] = []

  constructor(private readonly config: RuntimeConfig) {}

  private get pidFile(): string {
    return join(typesenseRoot(), 'typesense.pid')
  }

  async isHealthy(): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${this.config.port}/health`, { signal: AbortSignal.timeout(1500) })
      if (!res.ok) return false
      const body = (await res.json()) as { ok?: boolean }
      return body.ok === true
    } catch {
      return false
    }
  }

  private async acceptsOurKey(): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${this.config.port}/collections`, {
        headers: { 'x-typesense-api-key': this.config.apiKey },
        signal: AbortSignal.timeout(1500)
      })
      return res.ok
    } catch {
      return false
    }
  }

  /** Start the server, or adopt one that is already listening on our port. */
  async start(): Promise<void> {
    if (await this.isHealthy()) {
      if (!(await this.acceptsOurKey())) {
        throw new Error(`Port ${this.config.port} is in use by a Typesense server that rejects our API key`)
      }
      // A previous run (crash or force quit) may have left our own server behind.
      // If its pid is recorded we own it and will stop it on exit.
      const pid = this.readPid()
      this.ownsProcess = pid !== null && this.isAlive(pid)
      return
    }

    const dataDir = join(typesenseRoot(), 'data')
    const logDir = join(typesenseRoot(), 'logs')
    mkdirSync(dataDir, { recursive: true })
    mkdirSync(logDir, { recursive: true })

    this.log = []
    const child = spawn(
      this.config.binaryPath,
      [
        `--data-dir=${dataDir}`,
        `--api-key=${this.config.apiKey}`,
        `--api-port=${this.config.port}`,
        '--api-address=127.0.0.1',
        `--log-dir=${logDir}`,
        '--enable-cors=false'
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], detached: false }
    )
    child.stdout?.on('data', (d: Buffer) => this.pushLog(d.toString()))
    child.stderr?.on('data', (d: Buffer) => this.pushLog(d.toString()))
    this.child = child
    this.ownsProcess = true
    if (child.pid) writeFileSync(this.pidFile, String(child.pid))

    const exited = new Promise<never>((_, reject) => {
      child.once('exit', (code, signal) => {
        this.child = null
        reject(new Error(`typesense-server exited (code ${code ?? 'null'}, signal ${signal ?? 'none'})\n${this.log.slice(-8).join('')}`))
      })
      child.once('error', (err) => reject(new Error(`Could not start typesense-server: ${err.message}`)))
    })

    const deadline = Date.now() + 30_000
    const healthy = (async () => {
      while (Date.now() < deadline) {
        if (await this.isHealthy()) return
        await new Promise((r) => setTimeout(r, 400))
      }
      throw new Error('typesense-server did not become healthy within 30s')
    })()
    await Promise.race([healthy, exited])
  }

  async stop(): Promise<void> {
    const child = this.child
    const pid = child?.pid ?? this.readPid()
    if (!this.ownsProcess || !pid) return
    if (!this.isAlive(pid)) {
      this.cleanupPid()
      return
    }
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      this.cleanupPid()
      return
    }
    const deadline = Date.now() + 4000
    while (Date.now() < deadline && this.isAlive(pid)) {
      await new Promise((r) => setTimeout(r, 100))
    }
    if (this.isAlive(pid)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already gone
      }
    }
    this.child = null
    this.ownsProcess = false
    this.cleanupPid()
  }

  private pushLog(s: string): void {
    this.log.push(s)
    if (this.log.length > 200) this.log.shift()
  }

  private readPid(): number | null {
    if (!existsSync(this.pidFile)) return null
    const n = Number(readFileSync(this.pidFile, 'utf8').trim())
    return Number.isFinite(n) && n > 0 ? n : null
  }

  private cleanupPid(): void {
    rmSync(this.pidFile, { force: true })
  }

  private isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
}
