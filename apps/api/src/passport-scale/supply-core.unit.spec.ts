import { authorizeReportQuery, buildSupplyReport, protectForExport, reportToCsv, type DemandFact, type GeoRef, type SupplyFact } from './supply-core';

// Hand-calculated fixtures. NOW is fixed; "fresh" means observed within 48 hours.
const NOW = new Date('2026-12-17T12:00:00Z');
const from = new Date('2026-11-19T00:00:00Z'); const to = new Date('2026-12-17T00:00:00Z');
let seq = 0;
const fact = (o: Partial<SupplyFact> & { providerId?: string }): SupplyFact => ({
  providerId: o.providerId ?? `p${++seq}`, resourceKey: o.resourceKey ?? `res${seq}`, market: 'EG', city: 'cairo', district: 'dense', specialty: 'dermatology', service: 'CONSULTATION', providerType: 'DOCTOR',
  verified: true, optedIn: true, bookable: true, availabilityConfirmed: true, slotCount: 10, priceMinMinor: 20000, priceMaxMinor: 40000, waitHours: 24, observedAt: new Date('2026-12-17T06:00:00Z'), integration: 'API', ...o,
});
const many = (n: number, o: Partial<SupplyFact>) => Array.from({ length: n }, () => fact(o));
const Q = (groupBy: ('market' | 'city' | 'district' | 'specialty' | 'service' | 'providerType')[], extra = {}) => ({ markets: ['EG'], groupBy, from, to, ...extra });
const geo: GeoRef[] = [{ market: 'EG', city: 'cairo', district: 'dense' }, { market: 'EG', city: 'cairo', district: 'dispersed' }, { market: 'EG', city: 'cairo', district: 'zero' }];
const demand: DemandFact[] = [{ market: 'EG', city: 'cairo', district: 'zero', service: 'DOCTOR_VISIT', count: 40 }, { market: 'EG', city: 'cairo', district: 'dense', service: 'DOCTOR_VISIT', count: 12 }, { market: 'EG', city: 'cairo', district: 'dispersed', service: 'DOCTOR_VISIT', count: 3 }];

describe('supply report (s22)', () => {
  // dense: 8 providers; dense2: 6 providers; dispersed: 2 providers (suppressed); zero: none.
  const facts = [...many(8, { district: 'dense' }), ...many(6, { district: 'dense2' }), ...many(2, { district: 'dispersed' })];
  const rep = buildSupplyReport({ facts, demand, geography: geo, query: Q(['city', 'district']), now: NOW });
  const cell = (d: string) => rep.cells.find((c) => c.key.district === d)!;

  it('dense district: exact counts, 8 providers all verified, opted in and bookable, 80 unique slots', () => {
    expect(cell('dense')).toMatchObject({ suppressed: false, providers: 8, verified: 8, optedIn: 8, bookable: 8, uniqueSlots: 80, unconfirmedAvailability: 0, gap: false, quality: 'HIGH' });
    expect(cell('dense').priceRange).toEqual({ min: 20000, max: 40000, currency: 'MINOR_UNITS' });
    expect(cell('dense').waitHoursMedian).toBe(24); expect(cell('dense').freshShare).toBe(1);
    expect(cell('dense').demand).toBe(12); expect(cell('dense').demandNote).toBe('PERMITTED_AGGREGATE');
  });
  it('dispersed district: 2 providers is below k=5 so it is suppressed; every number is null', () => {
    const c = cell('dispersed');
    expect(c).toMatchObject({ suppressed: true, suppressionReason: 'LOW_VOLUME', providers: null, bookable: null, uniqueSlots: null, demand: null });
  });
  it('zero-supply district is a visible gap with zero, not a suppression; its demand of 40 is shown as aggregate', () => {
    expect(cell('zero')).toMatchObject({ suppressed: false, providers: 0, bookable: 0, gap: true, demand: 40, demandNote: 'PERMITTED_AGGREGATE' });
    const r = rep.recommendations.find((x) => x.key.district === 'zero')!;
    expect(r).toMatchObject({ action: 'RECRUIT', reason: 'ZERO_BOOKABLE_SUPPLY', demand: 40 });
    expect(r.evidence.join(' ')).toContain('waitlist');
  });
  it('complementary suppression: the single suppressed sibling also hides the smallest visible non-zero sibling so a parent total cannot difference it back', () => {
    // dense2 (6) is the smallest visible non-zero sibling next to the suppressed dispersed (2): it is hidden too; dense (8) stays visible.
    expect(cell('dense2')).toMatchObject({ suppressed: true, suppressionReason: 'COMPLEMENTARY', providers: null });
    expect(cell('dense').suppressed).toBe(false);
    expect(rep.cells.filter((c) => c.suppressed)).toHaveLength(2);
  });
  it('without a suppressed sibling nothing extra is hidden (dense and a second dense district)', () => {
    const r = buildSupplyReport({ facts: [...many(8, { district: 'dense' }), ...many(6, { district: 'dense2' })], demand: [], geography: [], query: Q(['city', 'district']), now: NOW });
    expect(r.cells.every((c) => !c.suppressed)).toBe(true);
  });
  it('shows observation period, quality and what is missing', () => {
    const f = [...many(5, { slotCount: null, waitHours: null }), ...many(5, {})];
    const r = buildSupplyReport({ facts: f, demand: [], geography: [], query: Q(['market']), now: NOW });
    expect(r.observationPeriod).toEqual({ from: from.toISOString(), to: to.toISOString(), days: 28 });
    expect(r.missingData).toEqual(expect.arrayContaining([{ field: 'slotCount', factsMissing: 5, of: 10 }, { field: 'waitHours', factsMissing: 5, of: 10 }]));
    expect(r.cells[0].missing).toEqual(expect.arrayContaining(['slotCount', 'waitHours']));
  });
  it('shared resources are counted once: three listings of one clinician with 10, 10 and 7 slots give 10, not 27', () => {
    const f = [fact({ resourceKey: 'drA', slotCount: 10 }), fact({ resourceKey: 'drA', slotCount: 10 }), fact({ resourceKey: 'drA', slotCount: 7 }), fact({ resourceKey: 'drB', slotCount: 5 }), fact({ resourceKey: 'drC', slotCount: 5 })];
    const r = buildSupplyReport({ facts: f, demand: [], geography: [], query: Q(['market']), now: NOW });
    expect(r.cells[0]).toMatchObject({ providers: 5, resources: 3, uniqueSlots: 20 });
  });
  it('unconfirmed availability: null and false count, true does not; stale observations lower the fresh share', () => {
    const f = [...many(5, { availabilityConfirmed: null }), ...many(5, { availabilityConfirmed: true, observedAt: new Date('2026-12-10T00:00:00Z') })];
    const c = buildSupplyReport({ facts: f, demand: [], geography: [], query: Q(['market']), now: NOW }).cells[0];
    expect(c.unconfirmedAvailability).toBe(5); expect(c.freshShare).toBe(0.5);
  });
  it('demand is not available for specialty or provider type grouping (never inferred)', () => {
    const c = buildSupplyReport({ facts: many(6, {}), demand, geography: [], query: Q(['specialty']), now: NOW }).cells[0];
    expect(c.demand).toBeNull(); expect(c.demandNote).toBe('NOT_AVAILABLE_FOR_THIS_DIMENSION');
  });
  it('another market is invisible', () => {
    const r = buildSupplyReport({ facts: [...many(6, {}), ...many(6, { market: 'SA' })], demand: [], geography: [], query: Q(['market']), now: NOW });
    expect(r.cells).toHaveLength(1); expect(r.cells[0].providers).toBe(6);
  });
});

describe('drill-down and export protection (s22)', () => {
  const policy = { markets: ['EG'], maxDimensions: 2, canDrillToDistrict: false };
  it('refuses an unauthorized market, too many dimensions and district drill for a role without it', () => {
    expect(authorizeReportQuery(policy, { markets: ['SA'], groupBy: ['city'] })).toMatchObject({ ok: false, code: 'MARKET_NOT_AUTHORIZED' });
    expect(authorizeReportQuery(policy, { markets: ['EG'], groupBy: ['city', 'specialty', 'service'] })).toMatchObject({ ok: false, code: 'DRILL_DOWN_TOO_NARROW' });
    expect(authorizeReportQuery(policy, { markets: ['EG'], groupBy: ['district'] })).toMatchObject({ ok: false, code: 'DISTRICT_DRILL_NOT_ALLOWED' });
    expect(authorizeReportQuery(policy, { markets: ['EG'], groupBy: ['city'], filters: { specialty: 'x' } })).toEqual({ ok: true });
    expect(authorizeReportQuery({ ...policy, canDrillToDistrict: true }, { markets: ['EG'], groupBy: ['district'] })).toEqual({ ok: true });
    expect(authorizeReportQuery(policy, { markets: [], groupBy: ['city'] })).toMatchObject({ ok: false, code: 'MARKET_REQUIRED' });
  });
  it('export: k rises to 10, counts round to 5, zero stays zero, csv cannot carry a formula', () => {
    const f = [...many(7, { district: 'a' }), ...many(12, { district: 'b' })];
    const rep = buildSupplyReport({ facts: f, demand: [], geography: [{ market: 'EG', city: 'cairo', district: 'c' }], query: Q(['city', 'district']), now: NOW });
    const ex = protectForExport(rep);
    expect(ex.k).toBe(10);
    const a = ex.cells.find((c) => c.key.district === 'a')!; const b = ex.cells.find((c) => c.key.district === 'b')!; const c0 = ex.cells.find((c) => c.key.district === 'c')!;
    expect(a.suppressed).toBe(true); // 7 < 10
    expect(b).toMatchObject({ suppressed: false, providers: 10, bookable: 10, uniqueSlots: 120 }); // 12 -> 10, 120 -> 120
    expect(c0).toMatchObject({ providers: 0 });
    expect(JSON.stringify(ex)).not.toMatch(/"p\d+"/);
    const evil = protectForExport(buildSupplyReport({ facts: many(12, { district: '=CMD()' }), demand: [], geography: [], query: Q(['district']), now: NOW }));
    expect(reportToCsv(evil)).toContain("'=CMD()");
  });
});
