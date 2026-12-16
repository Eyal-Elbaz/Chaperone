export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
  remaining: number;
}

export class RateLimiter {
  private readonly timestamps = new Map<string, number[]>();

  check(key: string, max: number, windowMs: number, now = Date.now()): RateLimitResult {
    const windowStart = now - windowMs;
    const entries = (this.timestamps.get(key) ?? []).filter((timestamp) => timestamp > windowStart);
    if (entries.length >= max) {
      const oldest = entries[0] ?? now;
      this.timestamps.set(key, entries);
      return { allowed: false, retryAfterMs: oldest + windowMs - now, remaining: 0 };
    }
    entries.push(now);
    this.timestamps.set(key, entries);
    return { allowed: true, retryAfterMs: 0, remaining: max - entries.length };
  }

  reset(key?: string): void {
    if (key === undefined) this.timestamps.clear();
    else this.timestamps.delete(key);
  }
}
