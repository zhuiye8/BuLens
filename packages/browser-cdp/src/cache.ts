/**
 * Bounded in-memory TTL cache for sub-millisecond repeat reads of live browser snapshots.
 * Callers can always pass `forceRefresh: true` to bypass cache.
 */
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  cachedAt: string;
}

export class TtlCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();

  constructor(
    private readonly defaultTtlMs: number,
    private readonly maxEntries = 64,
  ) {}

  get(key: string): { value: T; cachedAt: string; ttlRemainingMs: number } | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    const rem = entry.expiresAt - Date.now();
    if (rem <= 0) {
      this.store.delete(key);
      return null;
    }
    return { value: entry.value, cachedAt: entry.cachedAt, ttlRemainingMs: rem };
  }

  set(key: string, value: T, ttlMs = this.defaultTtlMs): void {
    if (this.maxEntries <= 0) return;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      this.store.delete(key);
      return;
    }
    const now = Date.now();
    if (this.store.has(key)) {
      // Refresh insertion order on overwrite
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      // Purge already-expired entries before evicting a live entry
      for (const [k, entry] of this.store) {
        if (entry.expiresAt <= now) {
          this.store.delete(k);
        }
      }
      if (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey !== undefined) {
          this.store.delete(oldestKey);
        }
      }
    }
    this.store.set(key, {
      value,
      expiresAt: now + ttlMs,
      cachedAt: new Date(now).toISOString(),
    });
  }

  invalidate(key?: string): void {
    if (key) this.store.delete(key);
    else this.store.clear();
  }
}
