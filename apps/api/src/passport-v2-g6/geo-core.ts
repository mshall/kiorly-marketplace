/**
 * PASSPORT V2 section 19 (g6): versioned geography, coverage zones, nearest eligible facility, boundary change after booking, privacy of locations.
 * Pure functions: no database, no clock except the `asOf` argument. Everything here is deterministic so a decision can be replayed from a stored version.
 */

export const GEO_LEVELS = ['COUNTRY', 'GOVERNORATE', 'CITY', 'DISTRICT', 'NEIGHBORHOOD', 'POSTAL'] as const;
export type GeoLevel = (typeof GEO_LEVELS)[number];
export const LEVEL_RANK: Record<GeoLevel, number> = { COUNTRY: 0, GOVERNORATE: 1, CITY: 2, DISTRICT: 3, NEIGHBORHOOD: 4, POSTAL: 4 };

export interface LatLng { lat: number; lng: number }
export interface Polygon { outer: LatLng[]; holes?: LatLng[][] }

export interface GeoUnitSnapshot {
  key: string; market: string; level: GeoLevel; parentKey: string | null;
  names: { ar: string; en: string; fr?: string; es?: string };
  postalCodes?: string[]; polygon?: Polygon | null; centroid?: LatLng | null;
  version: number; validFrom: Date; validTo: Date | null;
}

export const GEO_SERVICES = ['IN_CLINIC', 'HOME_VISIT', 'LAB_COLLECTION', 'NURSE_VISIT'] as const;
export type GeoService = (typeof GEO_SERVICES)[number];
export const TRAVEL_MODES = ['CAR', 'MOTORBIKE', 'TRANSIT', 'WALK'] as const;
export type TravelMode = (typeof TRAVEL_MODES)[number];

export type ZoneKind = 'UNITS' | 'POLYGON' | 'RADIUS' | 'TRAVEL_TIME';
export interface FeeTier { uptoMinutes: number; feeMinor: number }
export interface ZoneDefinition {
  kind: ZoneKind; service: GeoService;
  unitKeys?: string[]; polygon?: Polygon; center?: LatLng; radiusKm?: number; maxTravelMinutes?: number; travelMode?: TravelMode;
  priority: number; feeMinor: number; currency: string; feeTiers?: FeeTier[]; boundary?: 'INCLUSIVE' | 'EXCLUSIVE';
}
export interface CoverageZoneSnapshot { zoneId: string; facilityRef: string; market: string; version: number; validFrom: Date; validTo: Date | null; def: ZoneDefinition }

export interface FacilityRef { facilityRef: string; market: string; point: LatLng | null; unitKey?: string | null; active: boolean; services: GeoService[] }

/** What the patient or staff supplied. An exact point is used for the decision only; it is not part of anything stored or shown on a dashboard. */
export interface LocationInput {
  market: string;
  precision: 'EXACT' | 'APPROXIMATE' | 'MANUAL_UNIT';
  point?: LatLng; uncertaintyKm?: number; unitKey?: string; postalCode?: string;
}

// ───────────── geometry ─────────────

const EARTH_KM = 6371.0088;
const rad = (d: number) => (d * Math.PI) / 180;
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
const validPoint = (p: LatLng | undefined | null): p is LatLng => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

const EPS = 1e-9;
function onSegment(p: LatLng, a: LatLng, b: LatLng): boolean {
  const cross = (p.lng - a.lng) * (b.lat - a.lat) - (p.lat - a.lat) * (b.lng - a.lng);
  if (Math.abs(cross) > EPS) return false;
  return p.lng >= Math.min(a.lng, b.lng) - EPS && p.lng <= Math.max(a.lng, b.lng) + EPS && p.lat >= Math.min(a.lat, b.lat) - EPS && p.lat <= Math.max(a.lat, b.lat) + EPS;
}
type Where = 'IN' | 'OUT' | 'EDGE';
function ringWhere(p: LatLng, ring: LatLng[]): Where {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if (onSegment(p, a, b)) return 'EDGE';
    if ((a.lat > p.lat) !== (b.lat > p.lat) && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) inside = !inside;
  }
  return inside ? 'IN' : 'OUT';
}
/** Where a point lies against a polygon with holes. A point on any edge (outer or hole) is EDGE: the zone's `boundary` setting decides what that means. */
export function polygonWhere(p: LatLng, poly: Polygon): Where {
  const o = ringWhere(p, poly.outer);
  if (o !== 'IN') return o;
  for (const h of poly.holes ?? []) { const w = ringWhere(p, h); if (w === 'EDGE') return 'EDGE'; if (w === 'IN') return 'OUT'; }
  return 'IN';
}

function segmentsCross(a: LatLng, b: LatLng, c: LatLng, d: LatLng): boolean {
  const o = (p: LatLng, q: LatLng, r: LatLng) => Math.sign((q.lng - p.lng) * (r.lat - p.lat) - (q.lat - p.lat) * (r.lng - p.lng));
  const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
  return o1 !== o2 && o3 !== o4 && o1 * o2 < 0 && o3 * o4 < 0;
}
export function validatePolygon(poly: Polygon | null | undefined): string[] {
  const issues: string[] = [];
  if (!poly || !Array.isArray(poly.outer)) return ['POLYGON_MISSING'];
  const rings = [poly.outer, ...(poly.holes ?? [])];
  for (const [ri, ring] of rings.entries()) {
    if (ring.length < 3 || ring.length > 5000) { issues.push(`RING_${ri}_VERTEX_COUNT`); continue; }
    if (!ring.every(validPoint)) { issues.push(`RING_${ri}_COORDINATE_INVALID`); continue; }
    const distinct = new Set(ring.map((p) => `${p.lat},${p.lng}`));
    if (distinct.size < 3) issues.push(`RING_${ri}_DEGENERATE`);
    let area = 0; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) area += (ring[j]!.lng + ring[i]!.lng) * (ring[j]!.lat - ring[i]!.lat);
    if (Math.abs(area) < 1e-12) issues.push(`RING_${ri}_ZERO_AREA`);
    for (let i = 0; i < ring.length; i++) for (let k = i + 2; k < ring.length; k++) {
      if (i === 0 && k === ring.length - 1) continue;
      if (segmentsCross(ring[i]!, ring[(i + 1) % ring.length]!, ring[k]!, ring[(k + 1) % ring.length]!)) { issues.push(`RING_${ri}_SELF_INTERSECTION`); i = ring.length; break; }
    }
  }
  return [...new Set(issues)];
}
const bbox = (poly: Polygon) => { const xs = poly.outer.map((p) => p.lng), ys = poly.outer.map((p) => p.lat); return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }; };
/** Two polygons overlap when a vertex of one lies inside the other, or any edges cross. Used to ask a human to review overlapping zones of one facility. */
export function polygonsOverlap(a: Polygon, b: Polygon): boolean {
  const A = bbox(a), B = bbox(b);
  if (A.x1 < B.x0 || B.x1 < A.x0 || A.y1 < B.y0 || B.y1 < A.y0) return false;
  if (a.outer.some((p) => polygonWhere(p, b) === 'IN') || b.outer.some((p) => polygonWhere(p, a) === 'IN')) return true;
  for (let i = 0; i < a.outer.length; i++) for (let k = 0; k < b.outer.length; k++) if (segmentsCross(a.outer[i]!, a.outer[(i + 1) % a.outer.length]!, b.outer[k]!, b.outer[(k + 1) % b.outer.length]!)) return true;
  return false;
}

// ───────────── hierarchy and versions ─────────────

export function validateHierarchy(units: GeoUnitSnapshot[]): string[] {
  const issues: string[] = []; const byKey = new Map(units.map((u) => [u.key, u]));
  for (const u of units) {
    if (u.parentKey) {
      const p = byKey.get(u.parentKey);
      if (!p) { issues.push(`PARENT_MISSING:${u.key}`); continue; }
      if (p.market !== u.market) issues.push(`PARENT_OTHER_MARKET:${u.key}`);
      if (LEVEL_RANK[p.level] >= LEVEL_RANK[u.level]) issues.push(`PARENT_LEVEL_ORDER:${u.key}`);
    } else if (u.level !== 'COUNTRY' && u.level !== 'GOVERNORATE') issues.push(`ROOT_LEVEL:${u.key}`);
    let hops = 0, cur: GeoUnitSnapshot | undefined = u; while (cur?.parentKey && hops++ < 10) cur = byKey.get(cur.parentKey);
    if (hops >= 10) issues.push(`CYCLE:${u.key}`);
  }
  return issues;
}
export function ancestorsOf(key: string, byKey: Map<string, GeoUnitSnapshot>): string[] {
  const out: string[] = []; let cur = byKey.get(key); let n = 0;
  while (cur && n++ < 10) { out.push(cur.key); cur = cur.parentKey ? byKey.get(cur.parentKey) : undefined; }
  return out;
}
/** The version that was in force at `asOf` (validFrom inclusive, validTo exclusive). Versions never overlap for one key, so the answer is unique. */
export function activeAt<T extends { validFrom: Date; validTo: Date | null; version: number }>(versions: T[], asOf: Date): T | null {
  const hit = versions.filter((v) => v.validFrom.getTime() <= asOf.getTime() && (v.validTo === null || asOf.getTime() < v.validTo.getTime())).sort((a, b) => b.version - a.version);
  return hit[0] ?? null;
}
/** A unit containing the point: the deepest level whose polygon holds it (ties by key, so overlapping polygons never give two answers). */
export function unitContaining(p: LatLng, units: GeoUnitSnapshot[], boundary: 'INCLUSIVE' | 'EXCLUSIVE' = 'INCLUSIVE'): GeoUnitSnapshot | null {
  const hits = units.filter((u) => u.polygon && (() => { const w = polygonWhere(p, u.polygon!); return w === 'IN' || (w === 'EDGE' && boundary === 'INCLUSIVE'); })());
  hits.sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || (a.key < b.key ? -1 : 1));
  return hits[0] ?? null;
}

// ───────────── travel time ─────────────

export const TRAVEL_MODEL = { id: 'travel-model/2026-12-1', detourFactor: 1.35, kmh: { CAR: 24, MOTORBIKE: 28, TRANSIT: 16, WALK: 5 } as Record<TravelMode, number> } as const;
export interface TravelEstimate { minutes: number; source: 'MODEL_ESTIMATE' | 'ROUTING_OVERRIDE'; distanceKm: number }
/** Straight-line distance with a documented detour factor and urban speeds. A routing provider can override per origin/destination pair with a labelled source: the estimate never claims to be live traffic. */
export function estimateTravel(from: LatLng, to: LatLng, mode: TravelMode = 'CAR', override?: number | null): TravelEstimate {
  const km = haversineKm(from, to);
  if (override != null && Number.isFinite(override) && override >= 0) return { minutes: Math.round(override), source: 'ROUTING_OVERRIDE', distanceKm: round2(km) };
  return { minutes: Math.ceil(((km * TRAVEL_MODEL.detourFactor) / TRAVEL_MODEL.kmh[mode]) * 60), source: 'MODEL_ESTIMATE', distanceKm: round2(km) };
}
const round2 = (n: number) => Math.round(n * 100) / 100;

// ───────────── zone evaluation ─────────────

export type Coverage = 'COVERED' | 'NOT_COVERED' | 'BOUNDARY_REVIEW';
export interface ZoneDecision { coverage: Coverage; reason: string; feeMinor: number | null; currency: string; travel: TravelEstimate | null; zoneId: string; zoneVersion: number }
export interface EvalCtx { units: Map<string, GeoUnitSnapshot>; origin?: LatLng | null; travelOverrides?: Map<string, number> }

const COMPASS: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, 0.7071], [-0.7071, -0.7071]];
function probes(p: LatLng, km: number): LatLng[] {
  const dLat = km / 111.32; const dLng = km / (111.32 * Math.max(0.01, Math.cos(rad(p.lat))));
  return COMPASS.map(([x, y]) => ({ lat: p.lat + y * dLat, lng: p.lng + x * dLng }));
}
/** Resolve which point(s) represent the person. A manual unit uses the unit centroid with the unit's own size as uncertainty; an approximate point carries its stated uncertainty. */
function representation(loc: LocationInput, ctx: EvalCtx): { point: LatLng | null; uncertaintyKm: number; unitKey: string | null } {
  if (loc.precision === 'MANUAL_UNIT') {
    const u = loc.unitKey ? ctx.units.get(loc.unitKey) : undefined;
    const c = u?.centroid ?? (u?.polygon ? centroidOf(u.polygon) : null);
    const unc = u?.polygon ? Math.min(5, maxRadiusKm(u.polygon, c)) : 1;
    return { point: c, uncertaintyKm: unc, unitKey: loc.unitKey ?? null };
  }
  if (!validPoint(loc.point)) return { point: null, uncertaintyKm: 0, unitKey: loc.unitKey ?? null };
  const unc = loc.precision === 'APPROXIMATE' ? Math.max(0.1, Math.min(10, loc.uncertaintyKm ?? 1)) : 0;
  return { point: loc.point, uncertaintyKm: unc, unitKey: loc.unitKey ?? null };
}
export function centroidOf(poly: Polygon): LatLng { const n = poly.outer.length; return { lat: poly.outer.reduce((s, p) => s + p.lat, 0) / n, lng: poly.outer.reduce((s, p) => s + p.lng, 0) / n }; }
const maxRadiusKm = (poly: Polygon, c: LatLng | null) => (c ? Math.max(...poly.outer.map((p) => haversineKm(c, p))) : 1);

const feeFor = (def: ZoneDefinition, minutes: number | null): number => {
  const tiers = [...(def.feeTiers ?? [])].sort((a, b) => a.uptoMinutes - b.uptoMinutes);
  if (minutes !== null) for (const t of tiers) if (minutes <= t.uptoMinutes) return t.feeMinor;
  return def.feeMinor;
};

export function evaluateZone(z: CoverageZoneSnapshot, loc: LocationInput, ctx: EvalCtx): ZoneDecision {
  const d = z.def; const base = { zoneId: z.zoneId, zoneVersion: z.version, currency: d.currency };
  const no = (reason: string): ZoneDecision => ({ ...base, coverage: 'NOT_COVERED', reason, feeMinor: null, travel: null });
  if (loc.market.toUpperCase() !== z.market.toUpperCase()) return no('OTHER_MARKET');
  const rep = representation(loc, ctx);
  if (d.kind === 'UNITS') {
    const key = rep.unitKey; if (!key) return no('UNIT_REQUIRED');
    const anc = ancestorsOf(key, ctx.units);
    if (!anc.length) return no('UNIT_UNKNOWN');
    const hit = (d.unitKeys ?? []).some((k) => anc.includes(k));
    return hit ? { ...base, coverage: 'COVERED', reason: 'UNIT_MATCH', feeMinor: feeFor(d, null), travel: null } : no('UNIT_NOT_IN_ZONE');
  }
  if (!rep.point) return no('LOCATION_REQUIRED');
  const boundaryOk = (w: Where) => w === 'IN' || (w === 'EDGE' && (d.boundary ?? 'INCLUSIVE') === 'INCLUSIVE');
  const finish = (inside: (p: LatLng) => boolean, travelFor: ((p: LatLng) => TravelEstimate | null) | null, edgeReason: string): ZoneDecision => {
    const centre = inside(rep.point!);
    const ring = rep.uncertaintyKm > 0 ? probes(rep.point!, rep.uncertaintyKm).map(inside) : [];
    const some = centre || ring.some(Boolean), all = centre && ring.every(Boolean);
    if (all) { const t = travelFor ? travelFor(rep.point!) : null; return { ...base, coverage: 'COVERED', reason: rep.uncertaintyKm > 0 ? 'COVERED_WITH_UNCERTAINTY' : 'COVERED', feeMinor: feeFor(d, t?.minutes ?? null), travel: t }; }
    if (some) return { ...base, coverage: 'BOUNDARY_REVIEW', reason: edgeReason, feeMinor: null, travel: null };
    return no('OUTSIDE_ZONE');
  };
  if (d.kind === 'POLYGON') { if (!d.polygon) return no('POLYGON_MISSING'); return finish((p) => boundaryOk(polygonWhere(p, d.polygon!)), null, 'LOCATION_NEAR_POLYGON_BOUNDARY'); }
  if (d.kind === 'RADIUS') { if (!d.center || !d.radiusKm) return no('RADIUS_MISSING'); return finish((p) => { const km = haversineKm(p, d.center!); return km < d.radiusKm! - EPS || (km <= d.radiusKm! + EPS && (d.boundary ?? 'INCLUSIVE') === 'INCLUSIVE'); }, null, 'LOCATION_NEAR_RADIUS_EDGE'); }
  if (!d.center || !d.maxTravelMinutes) return no('TRAVEL_ORIGIN_MISSING');
  const mode = d.travelMode ?? 'CAR';
  const travel = (p: LatLng) => estimateTravel(d.center!, p, mode, ctx.travelOverrides?.get(`${z.zoneId}|${rep.unitKey ?? ''}`) ?? null);
  return finish((p) => travel(p).minutes <= d.maxTravelMinutes!, travel, 'TRAVEL_TIME_NEAR_LIMIT');
}

/** Same facility, overlapping zones for one service: one deterministic winner. Higher priority, then the more specific kind, then the lower id. */
const SPECIFICITY: Record<ZoneKind, number> = { UNITS: 0, POLYGON: 1, RADIUS: 2, TRAVEL_TIME: 3 };
export function pickZone(decisions: Array<{ zone: CoverageZoneSnapshot; decision: ZoneDecision }>) {
  const covered = decisions.filter((d) => d.decision.coverage === 'COVERED');
  covered.sort((a, b) => b.zone.def.priority - a.zone.def.priority || SPECIFICITY[a.zone.def.kind] - SPECIFICITY[b.zone.def.kind] || (a.zone.zoneId < b.zone.zoneId ? -1 : 1));
  return covered[0] ?? null;
}

export interface FacilityMatch { facilityRef: string; zoneId: string | null; zoneVersion: number | null; distanceKm: number | null; travelMinutes: number | null; travelSource: string | null; feeMinor: number | null; currency: string | null; reason: string }
export interface EligibilityResult {
  service: GeoService; market: string; asOf: string; geoModel: string;
  nearest: FacilityMatch | null; eligible: FacilityMatch[]; boundaryReview: string[];
  excluded: Array<{ facilityRef: string; reason: string }>; status: 'ELIGIBLE' | 'UNSUPPORTED_ADDRESS' | 'BOUNDARY_REVIEW' | 'LOCATION_INSUFFICIENT';
}
export const GEO_MODEL = 'geo-eligibility/2026-12-1';

/** In-clinic reach limit when the facility has no zone of its own: a documented default, never silent. */
export const DEFAULT_IN_CLINIC_RADIUS_KM = 25;

export function resolveEligibleFacilities(input: { facilities: FacilityRef[]; zones: CoverageZoneSnapshot[]; units: GeoUnitSnapshot[]; location: LocationInput; service: GeoService; asOf: Date; travelOverrides?: Map<string, number> }): EligibilityResult {
  const { location, service, asOf } = input; const market = location.market.toUpperCase();
  const unitsMap = new Map(input.units.filter((u) => u.market.toUpperCase() === market).map((u) => [u.key, u]));
  const ctx: EvalCtx = { units: unitsMap, travelOverrides: input.travelOverrides };
  const rep = representation(location, ctx);
  const result: EligibilityResult = { service, market, asOf: asOf.toISOString(), geoModel: GEO_MODEL, nearest: null, eligible: [], boundaryReview: [], excluded: [], status: 'UNSUPPORTED_ADDRESS' };
  if (!rep.point && !rep.unitKey) return { ...result, status: 'LOCATION_INSUFFICIENT' };
  const zonesBy = new Map<string, CoverageZoneSnapshot[]>();
  for (const z of input.zones) if (z.def.service === service && z.validFrom <= asOf && (z.validTo === null || asOf < z.validTo)) (zonesBy.get(z.facilityRef) ?? zonesBy.set(z.facilityRef, []).get(z.facilityRef)!).push(z);
  // only the highest version in force for each zone
  for (const [k, list] of zonesBy) { const latest = new Map<string, CoverageZoneSnapshot>(); for (const z of list) { const c = latest.get(z.zoneId); if (!c || z.version > c.version) latest.set(z.zoneId, z); } zonesBy.set(k, [...latest.values()]); }
  const sorted = [...input.facilities].sort((a, b) => (a.facilityRef < b.facilityRef ? -1 : 1));
  for (const f of sorted) {
    if (f.market.toUpperCase() !== market) { result.excluded.push({ facilityRef: f.facilityRef, reason: 'OTHER_MARKET' }); continue; }
    if (!f.active) { result.excluded.push({ facilityRef: f.facilityRef, reason: 'FACILITY_INACTIVE' }); continue; }
    if (!f.services.includes(service)) { result.excluded.push({ facilityRef: f.facilityRef, reason: 'SERVICE_NOT_OFFERED' }); continue; }
    const dist = rep.point && f.point ? round2(haversineKm(rep.point, f.point)) : null;
    const zs = zonesBy.get(f.facilityRef) ?? [];
    if (zs.length) {
      const decisions = zs.map((zone) => ({ zone, decision: evaluateZone(zone, location, { ...ctx, origin: f.point }) }));
      const win = pickZone(decisions);
      if (win) { result.eligible.push({ facilityRef: f.facilityRef, zoneId: win.zone.zoneId, zoneVersion: win.zone.version, distanceKm: dist, travelMinutes: win.decision.travel?.minutes ?? null, travelSource: win.decision.travel?.source ?? null, feeMinor: win.decision.feeMinor, currency: win.decision.currency, reason: win.decision.reason }); continue; }
      if (decisions.some((d) => d.decision.coverage === 'BOUNDARY_REVIEW')) { result.boundaryReview.push(f.facilityRef); continue; }
      result.excluded.push({ facilityRef: f.facilityRef, reason: decisions[0]!.decision.reason }); continue;
    }
    if (service === 'IN_CLINIC') {
      if (dist === null) { result.excluded.push({ facilityRef: f.facilityRef, reason: 'DISTANCE_UNKNOWN' }); continue; }
      if (dist <= DEFAULT_IN_CLINIC_RADIUS_KM) result.eligible.push({ facilityRef: f.facilityRef, zoneId: null, zoneVersion: null, distanceKm: dist, travelMinutes: null, travelSource: null, feeMinor: null, currency: null, reason: 'DEFAULT_IN_CLINIC_RADIUS' });
      else result.excluded.push({ facilityRef: f.facilityRef, reason: 'BEYOND_DEFAULT_RADIUS' });
    } else result.excluded.push({ facilityRef: f.facilityRef, reason: 'NO_ZONE_DEFINED' });
  }
  // nearest eligible: travel time when known for every candidate, otherwise straight-line distance; then fee, then facility ref (a total order)
  const useTravel = result.eligible.length > 0 && result.eligible.every((e) => e.travelMinutes !== null);
  result.eligible.sort((a, b) => (useTravel ? a.travelMinutes! - b.travelMinutes! : (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity)) || (a.feeMinor ?? 0) - (b.feeMinor ?? 0) || (a.facilityRef < b.facilityRef ? -1 : 1));
  result.nearest = result.eligible[0] ?? null;
  result.status = result.nearest ? 'ELIGIBLE' : result.boundaryReview.length ? 'BOUNDARY_REVIEW' : 'UNSUPPORTED_ADDRESS';
  return result;
}

// ───────────── overlaps (admin review) ─────────────

export function findZoneOverlaps(zones: CoverageZoneSnapshot[]): Array<{ a: string; b: string; facilityRef: string | null; kind: 'SAME_FACILITY' | 'CROSS_FACILITY'; note: string }> {
  const out: Array<{ a: string; b: string; facilityRef: string | null; kind: 'SAME_FACILITY' | 'CROSS_FACILITY'; note: string }> = [];
  const polys = zones.filter((z) => z.def.kind === 'POLYGON' && z.def.polygon);
  for (let i = 0; i < polys.length; i++) for (let k = i + 1; k < polys.length; k++) {
    const x = polys[i]!, y = polys[k]!;
    if (x.market !== y.market || x.def.service !== y.def.service) continue;
    if (polygonsOverlap(x.def.polygon!, y.def.polygon!)) {
      const same = x.facilityRef === y.facilityRef;
      out.push({ a: x.zoneId, b: y.zoneId, facilityRef: same ? x.facilityRef : null, kind: same ? 'SAME_FACILITY' : 'CROSS_FACILITY', note: same ? 'Deterministic winner: priority, then specificity, then zone id' : 'Allowed: patients may be eligible at both facilities; ranked by travel time or distance' });
    }
  }
  return out;
}

// ───────────── boundary change after booking ─────────────

export interface BookingPin {
  bookingRef: string; facilityRef: string; zoneId: string; zoneVersion: number; unitKey: string | null;
  cell: LatLng | null; decision: { coverage: Coverage; feeMinor: number | null; currency: string | null; travelMinutes: number | null };
  service: GeoService; market: string; pinnedAt: Date; expiresAt: Date;
}
/** Stored location is a ~1.1 km grid cell centre, never the exact point. */
export const GRID_DEG = 0.01;
export const coarseCell = (p: LatLng): LatLng => ({ lat: Math.round(p.lat / GRID_DEG) * GRID_DEG, lng: Math.round(p.lng / GRID_DEG) * GRID_DEG });
export const CELL_UNCERTAINTY_KM = 0.8;
export const RETENTION_DAYS = { PIN_AFTER_SERVICE: 30 } as const;
export function pinExpiry(serviceDate: Date): Date { return new Date(serviceDate.getTime() + RETENTION_DAYS.PIN_AFTER_SERVICE * 86_400_000); }

export type ImpactKind = 'UNCHANGED' | 'FEE_CHANGED' | 'NO_LONGER_COVERED' | 'BOUNDARY_REVIEW' | 'ZONE_RETIRED';
export interface ImpactRow { bookingRef: string; kind: ImpactKind; honoured: true; before: { feeMinor: number | null }; after: { feeMinor: number | null; coverage: Coverage | 'RETIRED' }; action: 'NONE' | 'HONOUR_BOOKING_REVIEW_ON_RESCHEDULE' | 'OPS_REVIEW' }
/**
 * Policy: a booking keeps the zone version, fee and eligibility it was confirmed under (grandfathered). A rescheduled booking is evaluated again under the current version.
 * This report only lists what a boundary change would mean for existing bookings, from the stored coarse cell, so an operator can contact people through the normal channels.
 */
export function impactOfZoneChange(pins: BookingPin[], newZone: CoverageZoneSnapshot | null, ctx: EvalCtx): { rows: ImpactRow[]; counts: Record<ImpactKind, number> } {
  const counts: Record<ImpactKind, number> = { UNCHANGED: 0, FEE_CHANGED: 0, NO_LONGER_COVERED: 0, BOUNDARY_REVIEW: 0, ZONE_RETIRED: 0 };
  const rows = [...pins].sort((a, b) => (a.bookingRef < b.bookingRef ? -1 : 1)).map((p): ImpactRow => {
    const before = { feeMinor: p.decision.feeMinor };
    let kind: ImpactKind; let after: ImpactRow['after'];
    if (!newZone) { kind = 'ZONE_RETIRED'; after = { feeMinor: null, coverage: 'RETIRED' }; }
    else {
      const loc: LocationInput = p.cell ? { market: p.market, precision: 'APPROXIMATE', point: p.cell, uncertaintyKm: CELL_UNCERTAINTY_KM, unitKey: p.unitKey ?? undefined } : { market: p.market, precision: 'MANUAL_UNIT', unitKey: p.unitKey ?? undefined };
      const d = evaluateZone(newZone, loc, ctx);
      after = { feeMinor: d.feeMinor, coverage: d.coverage };
      kind = d.coverage === 'NOT_COVERED' ? 'NO_LONGER_COVERED' : d.coverage === 'BOUNDARY_REVIEW' ? 'BOUNDARY_REVIEW' : d.feeMinor !== p.decision.feeMinor ? 'FEE_CHANGED' : 'UNCHANGED';
    }
    counts[kind]++;
    return { bookingRef: p.bookingRef, kind, honoured: true, before, after, action: kind === 'UNCHANGED' ? 'NONE' : kind === 'NO_LONGER_COVERED' || kind === 'ZONE_RETIRED' ? 'OPS_REVIEW' : 'HONOUR_BOOKING_REVIEW_ON_RESCHEDULE' };
  });
  return { rows, counts };
}

// ───────────── dashboards: no exact private locations, no inferred sensitive demand ─────────────

export const DASHBOARD_K = 5;
export interface DemandCell { unitKey: string; count: number | null; suppressed: boolean }
/** Counts per administrative unit only. Cells below k are suppressed; a single hidden cell hides the smallest visible sibling so a total cannot reveal it. No coordinates are ever returned. */
export function dashboardByUnit(items: Array<{ unitKey: string | null }>, k = DASHBOARD_K): DemandCell[] {
  const m = new Map<string, number>(); for (const i of items) m.set(i.unitKey ?? 'UNKNOWN', (m.get(i.unitKey ?? 'UNKNOWN') ?? 0) + 1);
  const cells: DemandCell[] = [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([unitKey, n]) => ({ unitKey, count: n >= k ? n : null, suppressed: n < k }));
  const hidden = cells.filter((c) => c.suppressed).length;
  if (hidden === 1) { const vis = cells.filter((c) => !c.suppressed).sort((a, b) => a.count! - b.count! || (a.unitKey < b.unitKey ? -1 : 1))[0]; if (vis) { vis.count = null; vis.suppressed = true; } }
  return cells;
}
/** Guard used by every dashboard payload: no key that carries a coordinate and no number with coordinate-like precision. Throws so a leak is a test failure, not a silent field. */
export function assertNoExactLocation(payload: unknown, path = '$'): void {
  if (Array.isArray(payload)) { payload.forEach((v, i) => assertNoExactLocation(v, `${path}[${i}]`)); return; }
  if (payload && typeof payload === 'object') {
    for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
      if (/^(lat|lng|lon|latitude|longitude|point|coords?|coordinates|polygon|address|street|building|geohash)$/i.test(k)) throw new Error(`EXACT_LOCATION_FIELD ${path}.${k}`);
      assertNoExactLocation(v, `${path}.${k}`);
    }
    return;
  }
  if (typeof payload === 'number' && !Number.isInteger(payload) && /\.\d{4,}$/.test(String(payload)) && Math.abs(payload) <= 180) throw new Error(`EXACT_LOCATION_NUMBER ${path}`);
}

export const GEO_RULES = { retention: 'Exact points are used for one decision and not stored. Booking pins keep a ~1.1 km grid cell and the unit, and expire 30 days after the service date.', dashboards: `District-level counts, k=${DASHBOARD_K}, complementary suppression, no coordinates.`, inference: 'Demand is counted from searches the person made or bookings they made, by administrative unit. Records, diagnoses and visit reasons never feed geography.' } as const;
