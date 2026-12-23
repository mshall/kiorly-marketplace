import { Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PassportLaunchService, passportScaleOn } from '../passport-scale/passport-scale-public';
import { PortClients, PortUnavailableError, PortNotWiredError } from '@kiorly/platform/service-ports/service-ports-public';
import { DegradedCache } from './degraded-cache';

const KEYS = ['q', 'specialty', 'subSpecialty', 'governorate', 'area', 'gender', 'language', 'sort', 'careType', 'market'] as const;
const NUMS = ['page', 'pageSize', 'minFee', 'maxFee', 'minRating'] as const;

export interface SearchAnswer { source: 'live' | 'cache' | 'none'; degraded: boolean; reason?: string; cachedAt?: string; result: unknown; /** PASSPORT_SCALE_01 s23: true when the launch gate closed discovery for this scope (an empty answer, not an error). */ gated?: boolean }

/**
 * Marketplace provider search over the ProviderDirectoryPort (design section 8: "search and directory served from the read model, stale, marked").
 * Peer up: live answer, remembered. Peer down, timing out, circuit open or port not served: the last answer for the same query, marked degraded and stale;
 * with nothing remembered an empty, marked answer. A definitive refusal (4xx) is NOT degraded: it is returned as the error it is.
 */
@Injectable()
export class MarketplaceSearchService {
  private readonly cache = new DegradedCache<unknown>();
  /** The launch service is resolved lazily from the running app (no module import, so the module graph and the generated OpenAPI order do not change); a test may pass it directly. */
  constructor(private readonly ports: PortClients, @Optional() private readonly refOrGate?: ModuleRef | { gate: PassportLaunchService['gate'] }) {}
  private launchGate(): { gate: PassportLaunchService['gate'] } | undefined {
    const r = this.refOrGate as { get?: (t: unknown, o: unknown) => unknown; gate?: unknown } | undefined;
    if (!r) return undefined;
    if (typeof r.gate === 'function') return r as { gate: PassportLaunchService['gate'] };
    try { return r.get?.(PassportLaunchService, { strict: false }) as { gate: PassportLaunchService['gate'] } | undefined; } catch { return undefined; }
  }

  static normalise(q: Record<string, unknown>): Record<string, string | number> {
    const out: Record<string, string | number> = {};
    for (const k of KEYS) { const v = q[k]; if (typeof v === 'string' && v.trim()) out[k] = v.trim().slice(0, 120); }
    for (const k of NUMS) { const n = Number(q[k]); if (q[k] !== undefined && Number.isFinite(n)) out[k] = n; }
    return out;
  }

  async search(raw: Record<string, unknown>): Promise<SearchAnswer> {
    const query = MarketplaceSearchService.normalise(raw);
    /**
     * PASSPORT_SCALE_01 s23 (closes gap G2): public discovery obeys the launch gate. A scope that is not open for LISTING_DISCOVERY answers an empty, marked result and never reaches the
     * directory or the degraded cache. The gate epoch is part of the cache key, so a pause (which bumps the epoch) makes every earlier remembered answer unreachable. Unmanaged scopes and an
     * OFF switch keep today's behaviour. If the gate cannot be read the search fails closed (no listings), because showing a paused market is the worse error.
     */
    let epoch = 0;
    const launch = passportScaleOn('LAUNCH') ? this.launchGate() : undefined;
    if (launch) {
      try {
        const g = await launch.gate({ country: String(query.market ?? 'EG').toUpperCase(), governorate: query.governorate as string | undefined, area: query.area as string | undefined, specialty: query.specialty as string | undefined }, 'LISTING_DISCOVERY', 'PUBLIC');
        if (!g.allowed) return { source: 'none', degraded: false, gated: true, reason: 'LAUNCH_GATE_CLOSED', result: { items: [], total: 0 } };
        epoch = g.epoch;
      } catch { return { source: 'none', degraded: true, gated: true, reason: 'LAUNCH_GATE_UNREADABLE', result: { items: [], total: 0 } }; }
    }
    const key = JSON.stringify([...Object.entries(query).sort(), ['epoch', epoch]]);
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
