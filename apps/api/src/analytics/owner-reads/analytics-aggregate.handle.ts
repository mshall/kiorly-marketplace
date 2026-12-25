import { Injectable } from '@nestjs/common';
import { badRequest } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { AnalyticsAggregateAnswer, AnalyticsAggregateInput, AnalyticsAggregatePort } from '@kiorly/platform/common/ports/analytics-aggregate.port';

/** The closed event-name list of `analytics.event.v1` (the same set as the `analytics.event.recorded.v1` action enum). */
export const ANALYTICS_EVENT_NAMES = ['results_viewed', 'slot_viewed', 'booking_confirmed', 'booking_failed', 'visit_checked_in', 'visit_attended', 'no_show', 'aborted_unsafe', 'home_out_of_coverage', 'emergency_guidance_shown', 'home_visit_safety_alert'] as const;
export const ANALYTICS_DEFAULT_NAMES = ['results_viewed', 'booking_confirmed', 'visit_attended', 'no_show', 'aborted_unsafe', 'home_visit_safety_alert'] as const;
export const ANALYTICS_AGGREGATE_LIMIT = { windowDays: 366, markets: 50, providerIds: 50, groups: 500 } as const;
const MARKET = /^[A-Z]{2}$/;
const CARE_TYPES = ['DOCTORS', 'PHYSIOTHERAPY', 'HOME_NURSING'];
const LOCATIONS = ['IN_CLINIC', 'HOME'];
const bad = (m: string) => badRequest('ANALYTICS_INVALID_REQUEST', m);
const asDate = (v: unknown, what: string): Date => { const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(v) : null; if (!d || Number.isNaN(d.getTime())) throw bad(`Malformed ${what}`); return d; };
const list = (v: unknown, what: string, max: number, ok: (x: unknown) => boolean): string[] | undefined => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length < 1 || v.length > max || v.some((x) => !ok(x))) throw bad(`Malformed ${what}`);
  return [...new Set(v as string[])];
};

/**
 * The MARKETPLACE side of SVC.analyticsAggregate (contract `analytics.event.v1`, @kiorly/contracts 2.3.0; provider handle-reads wave 3). The marketplace owns the analytics event rows; the
 * provider liquidity dashboard reads COUNTS (per event name, and per name x care type x visit location) over the signed port instead of the table. One read; counts only (never a row, an event
 * key, a provider, a district or an account reference). Scoped by market (the tenant boundary) and optionally by provider; the window may not exceed 366 days. Fail closed on any error.
 */
@Injectable()
export class AnalyticsAggregateHandle implements AnalyticsAggregatePort {
  constructor(private readonly prisma: PrismaService) {}

  async aggregate(input: AnalyticsAggregateInput): Promise<AnalyticsAggregateAnswer> {
    const i = input ?? ({} as AnalyticsAggregateInput);
    const since = asDate(i.since, 'since');
    const until = i.until === undefined ? new Date() : asDate(i.until, 'until');
    if (until <= since) throw bad('until must be after since');
    if (until.getTime() - since.getTime() > ANALYTICS_AGGREGATE_LIMIT.windowDays * 86_400_000) throw bad('Window exceeds 366 days');
    const markets = list(i.markets, 'markets', ANALYTICS_AGGREGATE_LIMIT.markets, (x) => typeof x === 'string' && MARKET.test(x));
    const providerIds = list(i.providerIds, 'providerIds', ANALYTICS_AGGREGATE_LIMIT.providerIds, (x) => typeof x === 'string' && x.length >= 1 && x.length <= 64);
    const names = list(i.names, 'names', ANALYTICS_EVENT_NAMES.length, (x) => (ANALYTICS_EVENT_NAMES as readonly string[]).includes(x as string)) ?? [...ANALYTICS_DEFAULT_NAMES];
    const rows = await this.prisma.analyticsEvent.groupBy({
      by: ['name', 'careType', 'serviceLocation'], _count: { _all: true },
      where: { createdAt: { gte: since, lt: until }, name: { in: names }, ...(markets ? { market: { in: markets } } : {}), ...(providerIds ? { providerId: { in: providerIds } } : {}) },
    });
    // Closed enums only: a value outside the contract (a legacy row) is reported as null, never echoed.
    const groups = new Map<string, { name: string; careType: string | null; serviceLocation: string | null; count: number }>();
    const totals = new Map<string, number>();
    for (const r of rows) {
      const count = r._count._all; if (count < 1) continue;
      const careType = r.careType && CARE_TYPES.includes(r.careType) ? r.careType : null;
      const serviceLocation = r.serviceLocation && LOCATIONS.includes(r.serviceLocation) ? r.serviceLocation : null;
      const key = `${r.name}|${careType}|${serviceLocation}`;
      const g = groups.get(key); if (g) g.count += count; else groups.set(key, { name: r.name, careType, serviceLocation, count });
      totals.set(r.name, (totals.get(r.name) ?? 0) + count);
    }
    return {
      totals: [...totals].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)),
      groups: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name) || String(a.careType).localeCompare(String(b.careType)) || String(a.serviceLocation).localeCompare(String(b.serviceLocation))).slice(0, ANALYTICS_AGGREGATE_LIMIT.groups),
      asOf: new Date().toISOString(),
    };
  }
}
