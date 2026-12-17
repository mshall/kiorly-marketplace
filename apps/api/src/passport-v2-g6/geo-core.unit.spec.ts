import { activeAt, assertNoExactLocation, coarseCell, dashboardByUnit, estimateTravel, evaluateZone, findZoneOverlaps, haversineKm, impactOfZoneChange, pinExpiry, polygonWhere, resolveEligibleFacilities, unitContaining, validateHierarchy, validatePolygon, type BookingPin, type CoverageZoneSnapshot, type FacilityRef, type GeoUnitSnapshot, type LocationInput, type Polygon, type ZoneDefinition } from './geo-core';

const T0 = new Date('2026-12-01T00:00:00Z'), T1 = new Date('2026-12-10T00:00:00Z'), NOW = new Date('2026-12-18T09:00:00Z');
const sq = (lat: number, lng: number, d: number): Polygon => ({ outer: [{ lat, lng }, { lat, lng: lng + d }, { lat: lat + d, lng: lng + d }, { lat: lat + d, lng }] });
const unit = (key: string, level: GeoUnitSnapshot['level'], parentKey: string | null, polygon?: Polygon): GeoUnitSnapshot => ({ key, level, parentKey, market: 'EG', names: { ar: key, en: key }, polygon, version: 1, validFrom: T0, validTo: null });
const UNITS = [unit('eg', 'COUNTRY', null), unit('cairo', 'CITY', 'eg', sq(29.9, 31.1, 0.3)), unit('maadi', 'DISTRICT', 'cairo', sq(29.95, 31.2, 0.05)), unit('nasr', 'DISTRICT', 'cairo', sq(30.05, 31.3, 0.05)), unit('zamalek', 'DISTRICT', 'cairo')];
const zone = (zoneId: string, facilityRef: string, def: Partial<ZoneDefinition>, version = 1, market = 'EG'): CoverageZoneSnapshot => ({ zoneId, facilityRef, market, version, validFrom: T0, validTo: null, def: { kind: 'POLYGON', service: 'HOME_VISIT', priority: 1, feeMinor: 5000, currency: 'EGP', ...def } });
const fac = (facilityRef: string, lat: number, lng: number, services: FacilityRef['services'] = ['HOME_VISIT'], over: Partial<FacilityRef> = {}): FacilityRef => ({ facilityRef, market: 'EG', point: { lat, lng }, active: true, services, ...over });
const inMaadi: LocationInput = { market: 'EG', precision: 'EXACT', point: { lat: 29.975, lng: 31.225 } };

describe('g6 geography: polygons and hierarchy', () => {
  it('point in polygon: inside, outside, edge, hole', () => {
    const p: Polygon = { ...sq(0, 0, 10), holes: [sq(4, 4, 2).outer] };
    expect(polygonWhere({ lat: 1, lng: 1 }, p)).toBe('IN'); expect(polygonWhere({ lat: 11, lng: 1 }, p)).toBe('OUT');
    expect(polygonWhere({ lat: 0, lng: 5 }, p)).toBe('EDGE'); expect(polygonWhere({ lat: 5, lng: 5 }, p)).toBe('OUT'); expect(polygonWhere({ lat: 4, lng: 5 }, p)).toBe('EDGE');
  });
  it('rejects bow-ties, degenerate rings and bad coordinates', () => {
    expect(validatePolygon({ outer: [{ lat: 0, lng: 0 }, { lat: 1, lng: 1 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }] })).toContain('RING_0_SELF_INTERSECTION');
    expect(validatePolygon({ outer: [{ lat: 0, lng: 0 }, { lat: 1, lng: 1 }, { lat: 2, lng: 2 }] })).toContain('RING_0_ZERO_AREA');
    expect(validatePolygon({ outer: [{ lat: 95, lng: 0 }, { lat: 1, lng: 1 }, { lat: 2, lng: 0 }] })).toContain('RING_0_COORDINATE_INVALID');
    expect(validatePolygon(sq(0, 0, 1))).toEqual([]);
  });
  it('hierarchy: parent must exist, be higher and in the same market', () => {
    expect(validateHierarchy(UNITS)).toEqual([]);
    expect(validateHierarchy([...UNITS, unit('x', 'DISTRICT', 'nope')])).toContain('PARENT_MISSING:x');
    expect(validateHierarchy([...UNITS, unit('y', 'CITY', 'maadi')])).toContain('PARENT_LEVEL_ORDER:y');
    expect(validateHierarchy([...UNITS, { ...unit('z', 'DISTRICT', 'cairo'), market: 'SA' }])).toContain('PARENT_OTHER_MARKET:z');
  });
  it('deepest containing unit wins, overlap ties break by key', () => {
    expect(unitContaining({ lat: 29.975, lng: 31.225 }, UNITS)!.key).toBe('maadi');
    expect(unitContaining({ lat: 29.92, lng: 31.12 }, UNITS)!.key).toBe('cairo');
    expect(unitContaining({ lat: 10, lng: 10 }, UNITS)).toBeNull();
  });
  it('versions: the version in force at a date is unique; the old version stays answerable', () => {
    const v1 = { ...unit('maadi', 'DISTRICT', 'cairo'), version: 1, validFrom: T0, validTo: T1 }, v2 = { ...v1, version: 2, validFrom: T1, validTo: null };
    expect(activeAt([v1, v2], new Date('2026-12-05T00:00:00Z'))!.version).toBe(1); expect(activeAt([v1, v2], T1)!.version).toBe(2); expect(activeAt([v1, v2], new Date('2026-11-01T00:00:00Z'))).toBeNull();
  });
});

describe('g6 geography: zone decisions', () => {
  it('polygon, radius, travel-time and unit zones', () => {
    const poly = zone('z1', 'f1', { polygon: sq(29.95, 31.2, 0.05) });
    expect(evaluateZone(poly, inMaadi, { units: new Map() }).coverage).toBe('COVERED');
    expect(evaluateZone(poly, { ...inMaadi, point: { lat: 30.5, lng: 31.5 } }, { units: new Map() })).toMatchObject({ coverage: 'NOT_COVERED', reason: 'OUTSIDE_ZONE' });
    const rad = zone('z2', 'f1', { kind: 'RADIUS', center: { lat: 29.975, lng: 31.225 }, radiusKm: 3 });
    expect(evaluateZone(rad, { ...inMaadi, point: { lat: 29.985, lng: 31.225 } }, { units: new Map() }).coverage).toBe('COVERED');
    const trav = zone('z3', 'f1', { kind: 'TRAVEL_TIME', center: { lat: 29.975, lng: 31.225 }, maxTravelMinutes: 20, travelMode: 'CAR', feeTiers: [{ uptoMinutes: 10, feeMinor: 3000 }, { uptoMinutes: 20, feeMinor: 6000 }] });
    const near = evaluateZone(trav, { ...inMaadi, point: { lat: 29.98, lng: 31.225 } }, { units: new Map() }); expect(near).toMatchObject({ coverage: 'COVERED', feeMinor: 3000 }); expect(near.travel!.source).toBe('MODEL_ESTIMATE');
    expect(evaluateZone(trav, { ...inMaadi, point: { lat: 30.1, lng: 31.225 } }, { units: new Map() }).coverage).toBe('NOT_COVERED');
    const override = evaluateZone(trav, { ...inMaadi, point: { lat: 29.98, lng: 31.225 }, unitKey: 'u' }, { units: new Map(), travelOverrides: new Map([['z3|u', 18]]) }); expect(override.travel).toMatchObject({ minutes: 18, source: 'ROUTING_OVERRIDE' }); expect(override.feeMinor).toBe(6000);
    const units = zone('z4', 'f1', { kind: 'UNITS', unitKeys: ['cairo'] });
    const map = new Map(UNITS.map((u) => [u.key, u]));
    expect(evaluateZone(units, { market: 'EG', precision: 'MANUAL_UNIT', unitKey: 'maadi' }, { units: map }).coverage).toBe('COVERED');
    expect(evaluateZone(units, { market: 'EG', precision: 'MANUAL_UNIT' }, { units: map }).reason).toBe('UNIT_REQUIRED');
  });
  it('boundary: edge follows the zone setting; approximate locations near an edge go to review, never silently in or out', () => {
    const edge = { ...inMaadi, point: { lat: 29.95, lng: 31.225 } };
    expect(evaluateZone(zone('a', 'f', { polygon: sq(29.95, 31.2, 0.05) }), edge, { units: new Map() }).coverage).toBe('COVERED');
    expect(evaluateZone(zone('a', 'f', { polygon: sq(29.95, 31.2, 0.05), boundary: 'EXCLUSIVE' }), edge, { units: new Map() }).coverage).not.toBe('COVERED');
    const approx = { market: 'EG', precision: 'APPROXIMATE' as const, point: { lat: 29.951, lng: 31.225 }, uncertaintyKm: 1 };
    expect(evaluateZone(zone('a', 'f', { polygon: sq(29.95, 31.2, 0.05) }), approx, { units: new Map() }).coverage).toBe('BOUNDARY_REVIEW');
    expect(evaluateZone(zone('a', 'f', { polygon: sq(29.95, 31.2, 0.05) }), { ...approx, point: inMaadi.point, uncertaintyKm: 0.3 }, { units: new Map() })).toMatchObject({ coverage: 'COVERED', reason: 'COVERED_WITH_UNCERTAINTY' });
  });
  it('another market never covers', () => { expect(evaluateZone(zone('a', 'f', { polygon: sq(29.95, 31.2, 0.05) }, 1, 'SA'), inMaadi, { units: new Map() }).reason).toBe('OTHER_MARKET'); });
  it('travel estimate is labelled as a model and is monotonic in distance', () => {
    const a = estimateTravel({ lat: 30, lng: 31 }, { lat: 30.01, lng: 31 }), b = estimateTravel({ lat: 30, lng: 31 }, { lat: 30.1, lng: 31 });
    expect(a.source).toBe('MODEL_ESTIMATE'); expect(b.minutes).toBeGreaterThan(a.minutes); expect(haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111.2, 0);
  });
});

describe('g6 geography: nearest eligible facility', () => {
  const zones = [
    zone('zA', 'A', { polygon: sq(29.95, 31.2, 0.05), feeMinor: 5000 }), zone('zB', 'B', { polygon: sq(29.96, 31.21, 0.05), feeMinor: 4000 }),
    zone('zC-lab', 'C', { service: 'LAB_COLLECTION', kind: 'RADIUS', center: { lat: 29.97, lng: 31.22 }, radiusKm: 5, feeMinor: 2500 }),
    zone('zN', 'N', { service: 'NURSE_VISIT', kind: 'TRAVEL_TIME', center: { lat: 29.99, lng: 31.23 }, maxTravelMinutes: 15, travelMode: 'MOTORBIKE', feeMinor: 7000 }),
  ];
  const facilities = [fac('A', 29.96, 31.21), fac('B', 29.995, 31.245), fac('C', 29.97, 31.22, ['LAB_COLLECTION']), fac('N', 29.99, 31.23, ['NURSE_VISIT']), fac('Z', 29.97, 31.22, ['HOME_VISIT'], { active: false }), fac('S', 24.7, 46.7, ['HOME_VISIT'], { market: 'SA' })];
  const run = (service: Parameters<typeof resolveEligibleFacilities>[0]['service'], location = inMaadi, zs = zones, fs = facilities) => resolveEligibleFacilities({ facilities: fs, zones: zs, units: UNITS, location, service, asOf: NOW });
  it('overlapping polygons of two facilities: both eligible, nearest first, with reasons for the rest', () => {
    const r = run('HOME_VISIT'); expect(r.status).toBe('ELIGIBLE'); expect(r.eligible.map((e) => e.facilityRef)).toEqual(['A', 'B']); expect(r.nearest!.facilityRef).toBe('A');
    expect(r.excluded).toEqual(expect.arrayContaining([{ facilityRef: 'Z', reason: 'FACILITY_INACTIVE' }, { facilityRef: 'S', reason: 'OTHER_MARKET' }, { facilityRef: 'C', reason: 'SERVICE_NOT_OFFERED' }]));
    expect(r.nearest).toMatchObject({ zoneId: 'zA', zoneVersion: 1, feeMinor: 5000, currency: 'EGP' });
  });
  it('overlapping zones of one facility: one deterministic winner by priority, then specificity, then id', () => {
    const two = [zone('z-low', 'A', { polygon: sq(29.95, 31.2, 0.05), priority: 1, feeMinor: 5000 }), zone('z-high', 'A', { kind: 'RADIUS', center: { lat: 29.975, lng: 31.225 }, radiusKm: 4, priority: 5, feeMinor: 3000 })];
    expect(run('HOME_VISIT', inMaadi, two, [facilities[0]!]).nearest).toMatchObject({ zoneId: 'z-high', feeMinor: 3000 });
    expect(findZoneOverlaps(zones.filter((z) => z.def.kind === 'POLYGON'))).toEqual([expect.objectContaining({ kind: 'CROSS_FACILITY' })]);
    expect(findZoneOverlaps([...two.filter((z) => z.def.kind === 'POLYGON'), zone('z-b', 'A', { polygon: sq(29.96, 31.21, 0.05) })])[0]!.kind).toBe('SAME_FACILITY');
  });
  it('unsupported address: explicit status, never a silent nearest-anywhere', () => {
    const r = run('HOME_VISIT', { market: 'EG', precision: 'EXACT', point: { lat: 31.2, lng: 29.9 } }); expect(r.status).toBe('UNSUPPORTED_ADDRESS'); expect(r.nearest).toBeNull(); expect(r.eligible).toEqual([]);
    expect(run('HOME_VISIT', { market: 'EG', precision: 'MANUAL_UNIT' }).status).toBe('LOCATION_INSUFFICIENT');
  });
  it('lab collection and nurse travel use their own zones; nurse picks travel time', () => {
    expect(run('LAB_COLLECTION').nearest).toMatchObject({ facilityRef: 'C', feeMinor: 2500 });
    const n = run('NURSE_VISIT', { ...inMaadi, point: { lat: 29.99, lng: 31.235 } }); expect(n.nearest).toMatchObject({ facilityRef: 'N', travelSource: 'MODEL_ESTIMATE' }); expect(n.nearest!.travelMinutes).toBeLessThanOrEqual(15);
    expect(run('NURSE_VISIT', { ...inMaadi, point: { lat: 30.3, lng: 31.5 } }).status).toBe('UNSUPPORTED_ADDRESS');
  });
  it('travel time ranks above straight distance when every candidate has it', () => {
    const t = [zone('t1', 'A', { kind: 'TRAVEL_TIME', center: { lat: 29.96, lng: 31.21 }, maxTravelMinutes: 40 }), zone('t2', 'B', { kind: 'TRAVEL_TIME', center: { lat: 29.99, lng: 31.24 }, maxTravelMinutes: 40 })];
    const r = run('HOME_VISIT', inMaadi, t); expect(r.eligible.every((e) => e.travelMinutes !== null)).toBe(true); expect(r.nearest!.facilityRef).toBe('A');
  });
  it('a zone version in force at asOf is the one used; retired versions are ignored', () => {
    const v1 = zone('zA', 'A', { polygon: sq(29.95, 31.2, 0.05), feeMinor: 5000 }, 1); v1.validTo = T1;
    const v2 = zone('zA', 'A', { polygon: sq(29.95, 31.2, 0.05), feeMinor: 6500 }, 2); v2.validFrom = T1;
    expect(run('HOME_VISIT', inMaadi, [v1, v2], [facilities[0]!]).nearest).toMatchObject({ zoneVersion: 2, feeMinor: 6500 });
    expect(resolveEligibleFacilities({ facilities: [facilities[0]!], zones: [v1, v2], units: UNITS, location: inMaadi, service: 'HOME_VISIT', asOf: new Date('2026-12-05T00:00:00Z') }).nearest).toMatchObject({ zoneVersion: 1, feeMinor: 5000 });
  });
  it('in-clinic without zones uses the documented default radius', () => {
    const r = run('IN_CLINIC', inMaadi, [], [fac('A', 29.96, 31.21, ['IN_CLINIC']), fac('F', 31.2, 29.9, ['IN_CLINIC'])]); expect(r.eligible.map((e) => e.facilityRef)).toEqual(['A']); expect(r.excluded).toContainEqual({ facilityRef: 'F', reason: 'BEYOND_DEFAULT_RADIUS' });
  });
});

describe('g6 geography: boundary change after a booking', () => {
  const old = zone('zA', 'A', { polygon: sq(29.95, 31.2, 0.05), feeMinor: 5000 });
  const pin = (ref: string, p: { lat: number; lng: number }, fee = 5000): BookingPin => ({ bookingRef: ref, facilityRef: 'A', zoneId: 'zA', zoneVersion: 1, unitKey: 'maadi', cell: coarseCell(p), decision: { coverage: 'COVERED', feeMinor: fee, currency: 'EGP', travelMinutes: null }, service: 'HOME_VISIT', market: 'EG', pinnedAt: T0, expiresAt: pinExpiry(NOW) });
  const pins = [pin('b1', { lat: 29.975, lng: 31.225 }), pin('b2', { lat: 29.951, lng: 31.201 }), pin('b3', { lat: 29.99, lng: 31.245 })];
  it('shrinking the zone: existing bookings are honoured and listed for review; fee changes are reported', () => {
    const shrunk = zone('zA', 'A', { polygon: sq(29.95, 31.2, 0.03), feeMinor: 5000 }, 2);
    const r = impactOfZoneChange(pins, shrunk, { units: new Map() });
    expect(r.rows.every((x) => x.honoured)).toBe(true); expect(r.counts.NO_LONGER_COVERED + r.counts.BOUNDARY_REVIEW).toBeGreaterThan(0);
    expect(r.rows.find((x) => x.bookingRef === 'b3')).toMatchObject({ kind: 'NO_LONGER_COVERED', action: 'OPS_REVIEW' });
    const dearer = impactOfZoneChange([pins[0]!], zone('zA', 'A', { polygon: sq(29.9, 31.1, 0.3), feeMinor: 8000 }, 2), { units: new Map() }); expect(dearer.rows[0]).toMatchObject({ kind: 'FEE_CHANGED', after: { feeMinor: 8000 } });
    expect(impactOfZoneChange([pins[0]!], old, { units: new Map() }).rows[0]!.kind).toBe('UNCHANGED');
    expect(impactOfZoneChange(pins, null, { units: new Map() }).counts.ZONE_RETIRED).toBe(3);
  });
  it('the stored pin holds a ~1 km cell, never the exact point, and expires', () => {
    const c = coarseCell({ lat: 29.97512345, lng: 31.22598765 }); expect(c).toEqual({ lat: 29.98, lng: 31.23 }); expect(pinExpiry(NOW).getTime() - NOW.getTime()).toBe(30 * 86_400_000);
  });
});

describe('g6 geography: dashboards never expose exact locations', () => {
  it('counts by unit with k-suppression and complementary suppression', () => {
    const items = [...Array(7).fill({ unitKey: 'maadi' }), ...Array(6).fill({ unitKey: 'nasr' }), ...Array(2).fill({ unitKey: 'zamalek' })];
    const cells = dashboardByUnit(items); const by = Object.fromEntries(cells.map((c) => [c.unitKey, c]));
    expect(by.maadi).toMatchObject({ count: 7, suppressed: false }); expect(by.zamalek).toMatchObject({ count: null, suppressed: true }); expect(by.nasr).toMatchObject({ count: null, suppressed: true });
  });
  it('payload guard refuses coordinates and coordinate-like numbers', () => {
    expect(() => assertNoExactLocation({ cells: [{ unitKey: 'maadi', count: 7 }] })).not.toThrow();
    expect(() => assertNoExactLocation({ a: { lat: 1 } })).toThrow('EXACT_LOCATION_FIELD'); expect(() => assertNoExactLocation({ x: 29.97512 })).toThrow('EXACT_LOCATION_NUMBER'); expect(() => assertNoExactLocation({ address: 'x' })).toThrow();
  });
});
