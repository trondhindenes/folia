/** Fixed-window counter per key, in memory. Enough to blunt password guessing on one instance. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>()

  constructor(
    private readonly max: number,
    private readonly windowMs: number
  ) {}

  /** True when the key is over its budget. Counts the call. */
  hit(key: string): boolean {
    const now = Date.now()
    const h = this.hits.get(key)
    if (!h || h.resetAt < now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs })
      if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.resetAt < now) this.hits.delete(k)
      return false
    }
    h.count++
    return h.count > this.max
  }

  clear(key: string): void {
    this.hits.delete(key)
  }
}
