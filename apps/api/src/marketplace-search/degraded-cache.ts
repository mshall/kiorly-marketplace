/** Last-known-good answers of the provider directory, per query: what the marketplace shows (marked stale) while the provider service is down. In memory, bounded, per instance. */
export class DegradedCache<T> {
  private readonly m = new Map<string, { at: number; v: T }>();
  constructor(private readonly max = 200, private readonly ttlMs = 6 * 60 * 60 * 1000, private readonly now: () => number = Date.now) {}
  put(key: string, v: T) { this.m.delete(key); this.m.set(key, { at: this.now(), v }); if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string); }
  get(key: string): { v: T; cachedAt: string } | undefined {
    const e = this.m.get(key);
    if (!e) return undefined;
    if (this.now() - e.at > this.ttlMs) { this.m.delete(key); return undefined; }
    return { v: e.v, cachedAt: new Date(e.at).toISOString() };
  }
  get size() { return this.m.size; }
}
