import { SERVICE_HANDLE_EXPOSURE } from '@kiorly/platform/service-ports/owner-port-catalogue';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { fixture, schemaOf } from '../../served-handles/d09-contract';
import { ANALYTICS_DEFAULT_NAMES, AnalyticsAggregateHandle } from './analytics-aggregate.handle';

/** analytics.event.v1 (kiorly-contracts 2.3.0): the marketplace-served aggregate read, answered against the contract schemas and the provider's fixtures. */
type E = { name: string; market: string; providerId: string | null; careType: string | null; serviceLocation: string | null; createdAt: Date; district?: string | null };
const T0 = new Date('2026-12-01T00:00:00.000Z');
const ev = (o: Partial<E> = {}): E => ({ name: 'results_viewed', market: 'EG', providerId: null, careType: null, serviceLocation: null, createdAt: new Date(T0.getTime() + 3_600_000), ...o });
function mk(rows: E[]) {
  const groupBy = jest.fn(async (q: any) => {
    const w = q.where; const m = new Map<string, any>();
    for (const r of rows) {
      if (r.createdAt < w.createdAt.gte || r.createdAt >= w.createdAt.lt || !w.name.in.includes(r.name) || (w.market && !w.market.in.includes(r.market)) || (w.providerId && !w.providerId.in.includes(r.providerId))) continue;
      const k = `${r.name}|${r.careType}|${r.serviceLocation}`; const g = m.get(k) ?? { name: r.name, careType: r.careType, serviceLocation: r.serviceLocation, _count: { _all: 0 } }; g._count._all++; m.set(k, g);
    }
    return [...m.values()];
  });
  return { h: new AnalyticsAggregateHandle({ analyticsEvent: { groupBy } } as never), groupBy };
}
const schema = schemaOf('kiorly-analytics-event.v1.openapi.json', 'Aggregate');
const since = T0.toISOString();
const bad = { status: 400, response: expect.objectContaining({ code: 'ANALYTICS_INVALID_REQUEST' }) };

// The handle defaults `until` to the real clock, and the fixtures are dated in Dec 2026: with the wall clock more than 366 days past `since` every default-window call would be rejected (Window exceeds 366 days). Pin only Date (timers stay real).
const NOW = new Date('2026-12-15T00:00:00.000Z');
beforeAll(() => { jest.useFakeTimers({ now: NOW, doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] }); });
afterAll(() => { jest.useRealTimers(); });

describe('analyticsAggregate.aggregate', () => {
  it('counts per name and per name x care type x visit location over the window; only the default names unless names is given', async () => {
    const { h } = mk([ev(), ev(), ev({ careType: 'HOME_NURSING', serviceLocation: 'HOME' }), ev({ name: 'booking_confirmed' }), ev({ name: 'slot_viewed' })]);
    const a = await h.aggregate({ since });
    expect(a.totals).toEqual([{ name: 'booking_confirmed', count: 1 }, { name: 'results_viewed', count: 3 }]);
    expect(a.groups).toEqual([{ name: 'booking_confirmed', careType: null, serviceLocation: null, count: 1 }, { name: 'results_viewed', careType: 'HOME_NURSING', serviceLocation: 'HOME', count: 1 }, { name: 'results_viewed', careType: null, serviceLocation: null, count: 2 }]);
    const b = await h.aggregate({ since, names: ['slot_viewed'] });
    expect(b.totals).toEqual([{ name: 'slot_viewed', count: 1 }]);
    expect([...ANALYTICS_DEFAULT_NAMES]).toEqual(['results_viewed', 'booking_confirmed', 'visit_attended', 'no_show', 'aborted_unsafe', 'home_visit_safety_alert']);
  });
  it('is scoped by market and by provider; a window is [since, until)', async () => {
    const { h } = mk([ev({ market: 'EG' }), ev({ market: 'AE' }), ev({ providerId: 'prv_A' }), ev({ createdAt: new Date(T0.getTime() - 1) }), ev({ createdAt: new Date('2026-12-02T00:00:00.000Z') })]);
    expect((await h.aggregate({ since, until: '2026-12-02T00:00:00.000Z', markets: ['EG'] })).totals).toEqual([{ name: 'results_viewed', count: 2 }]);
    expect((await h.aggregate({ since, until: '2026-12-03T00:00:00.000Z', markets: ['AE'] })).totals).toEqual([{ name: 'results_viewed', count: 1 }]);
    expect((await h.aggregate({ since, until: '2026-12-03T00:00:00.000Z', providerIds: ['prv_A'] })).totals).toEqual([{ name: 'results_viewed', count: 1 }]);
  });
  it('returns counts only: no row, event key, provider, district or account reference, and a legacy value outside the closed enums is reported as null', async () => {
    const { h } = mk([ev({ providerId: 'prv_secret', district: 'nasr-city', careType: 'LEGACY_VALUE', serviceLocation: 'ELSEWHERE' })]);
    const a = await h.aggregate({ since }); const wire = JSON.stringify(a);
    expect(wire).not.toMatch(/prv_secret|nasr-city|LEGACY_VALUE|ELSEWHERE|eventKey|sub/);
    expect(a.groups).toEqual([{ name: 'results_viewed', careType: null, serviceLocation: null, count: 1 }]);
  });
  it('the answer validates against the contract schema and an empty window matches the provider fixture shape', async () => {
    const { h } = mk([ev({ careType: 'DOCTORS', serviceLocation: 'IN_CLINIC' }), ev({ name: 'no_show' })]);
    expect(schema(await h.aggregate({ since }))).toEqual({ ok: true, errors: [] });
    const empty = await mk([]).h.aggregate({ since });
    expect({ ...empty, asOf: 'x' }).toEqual({ ...fixture('analytics-event-v1', 'aggregate-empty'), asOf: 'x' });
    expect(schema(fixture('analytics-event-v1', 'aggregate')).ok).toBe(true);
  });
  it.each([
    ['no since', {}], ['since not a date', { since: 'yesterday' }], ['until before since', { since, until: '2026-11-01T00:00:00.000Z' }], ['window over 366 days', { since, until: '2027-12-03T00:00:00.000Z' }],
    ['markets empty', { since, markets: [] }], ['market lower case', { since, markets: ['eg'] }], ['51 markets', { since, markets: Array.from({ length: 51 }, () => 'EG') }],
    ['providerIds empty', { since, providerIds: [] }], ['providerId too long', { since, providerIds: ['x'.repeat(65)] }], ['unknown name', { since, names: ['search_started'] }], ['names empty', { since, names: [] }],
  ])('rejects %s with a typed 400 before any read', async (_n, input) => {
    const { h, groupBy } = mk([]);
    await expect(h.aggregate(input as never)).rejects.toMatchObject(bad); expect(groupBy).not.toHaveBeenCalled();
  });
  it('accepts exactly 366 days and a database failure is not swallowed (typed 503 at the port, the caller shows degraded zeros)', async () => {
    const { h } = mk([]);
    await expect(h.aggregate({ since, until: '2027-12-02T00:00:00.000Z' })).resolves.toMatchObject({ totals: [] });
    const failing = new AnalyticsAggregateHandle({ analyticsEvent: { groupBy: async () => { throw new Error('db down'); } } } as never);
    await expect(failing.aggregate({ since })).rejects.toThrow('db down');
  });
});

describe('analyticsAggregate exposure (platform catalogue) matches this implementation', () => {
  it('the catalogue exposes exactly the one method this handle implements, as a read, on the marketplace', () => {
    const ex = SERVICE_HANDLE_EXPOSURE.analyticsAggregate;
    expect(ex.zone).toBe('MARKETPLACE'); expect(ex.command).toEqual([]); expect([...ex.read]).toEqual(['aggregate']);
    expect(Object.getOwnPropertyNames(AnalyticsAggregateHandle.prototype).sort()).toEqual(['aggregate', 'constructor']);
    expect(typeof (SVC as Record<string, unknown>).analyticsAggregate).toBe('symbol');
  });
});
