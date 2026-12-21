import { Injectable } from '@nestjs/common';
import { PortClients, PortUnavailableError, PortNotWiredError } from '@kiorly/platform/service-ports/service-ports-public';
import { DegradedCache } from './degraded-cache';

const KEYS = ['q', 'specialty', 'subSpecialty', 'governorate', 'area', 'gender', 'language', 'sort', 'careType', 'market'] as const;
const NUMS = ['page', 'pageSize', 'minFee', 'maxFee', 'minRating'] as const;

export interface SearchAnswer { source: 'live' | 'cache' | 'none'; degraded: boolean; reason?: string; cachedAt?: string; result: unknown }

/**
 * Marketplace provider search over the ProviderDirectoryPort (design section 8: "search and directory served from the read model, stale, marked").
 * Peer up: live answer, remembered. Peer down, timing out, circuit open or port not served: the last answer for the same query, marked degraded and stale;
 * with nothing remembered an empty, marked answer. A definitive refusal (4xx) is NOT degraded: it is returned as the error it is.
 */
@Injectable()
export class MarketplaceSearchService {
  private readonly cache = new DegradedCache<unknown>();
  constructor(private readonly ports: PortClients) {}

  static normalise(q: Record<string, unknown>): Record<string, string | number> {
    const out: Record<string, string | number> = {};
    for (const k of KEYS) { const v = q[k]; if (typeof v === 'string' && v.trim()) out[k] = v.trim().slice(0, 120); }
    for (const k of NUMS) { const n = Number(q[k]); if (q[k] !== undefined && Number.isFinite(n)) out[k] = n; }
    return out;
  }

  async search(raw: Record<string, unknown>): Promise<SearchAnswer> {
    const query = MarketplaceSearchService.normalise(raw);
    const key = JSON.stringify(Object.entries(query).sort());
    try {
      const result = await this.ports.get('provider-directory').search(query);
      this.cache.put(key, result);
      return { source: 'live', degraded: false, result };
    } catch (e) {
      if (!(e instanceof PortUnavailableError) && !(e instanceof PortNotWiredError)) throw e;
      const hit = this.cache.get(key);
      const reason = (e as { code?: string }).code ?? 'PORT_UNAVAILABLE';
      return hit ? { source: 'cache', degraded: true, reason, cachedAt: hit.cachedAt, result: hit.v } : { source: 'none', degraded: true, reason, result: { items: [], total: 0 } };
    }
  }
}
