import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_DIRECTORY_READS, type ProviderDirectoryReads } from '@kiorly/platform/common/ports/owner-reads.port';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { resolveResourceMarkets } from '@kiorly/platform/ops/ops-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  assertNoExactLocation, centroidOf, coarseCell, dashboardByUnit, findZoneOverlaps, GEO_LEVELS, GEO_RULES, GEO_SERVICES, impactOfZoneChange, pinExpiry, polygonWhere, resolveEligibleFacilities, TRAVEL_MODES, validateHierarchy, validatePolygon,
  type BookingPin, type CoverageZoneSnapshot, type FacilityRef, type GeoLevel, type GeoService, type GeoUnitSnapshot, type LatLng, type LocationInput, type Polygon, type ZoneDefinition,
} from './geo-core';

const SUPER = ['super_admin', 'platform_owner', 'marketplace_super_admin', 'business_super_admin'];
const audit = (prisma: PrismaService, actor: string, action: string, resourceId: string | null, metadata: Record<string, unknown>) =>
  prisma.auditLog.create({ data: { actor, action: `passport_v2_g6.${action}`, resource: 'geography', resourceId, metadata: metadata as never } });
const isPoint = (p: unknown): p is LatLng => !!p && typeof (p as LatLng).lat === 'number' && typeof (p as LatLng).lng === 'number' && Math.abs((p as LatLng).lat) <= 90 && Math.abs((p as LatLng).lng) <= 180;
const asDate = (v: unknown, d: Date): Date => { if (v === undefined || v === null || v === '') return d; const x = new Date(String(v)); if (Number.isNaN(x.getTime())) throw badRequest('DATE_INVALID', 'Date is not valid'); return x; };
const market2 = (v: unknown): string => { const m = String(v ?? '').trim().toUpperCase(); if (!/^[A-Z]{2}$/.test(m)) throw badRequest('MARKET_INVALID', 'market must be a 2 letter code'); return m; };

/** Validates a zone definition from an untrusted body. Everything not named here is dropped. */
export function parseZoneDefinition(b: Record<string, unknown>): ZoneDefinition {
  const kind = String(b.kind ?? '').toUpperCase(); const service = String(b.service ?? '').toUpperCase();
  if (!['UNITS', 'POLYGON', 'RADIUS', 'TRAVEL_TIME'].includes(kind)) throw badRequest('ZONE_KIND_INVALID', 'kind must be UNITS, POLYGON, RADIUS or TRAVEL_TIME');
  if (!(GEO_SERVICES as readonly string[]).includes(service)) throw badRequest('ZONE_SERVICE_INVALID', `service must be ${GEO_SERVICES.join(', ')}`);
  const feeMinor = Number(b.feeMinor ?? 0); const currency = String(b.currency ?? '').toUpperCase();
  if (!Number.isInteger(feeMinor) || feeMinor < 0 || feeMinor > 100_000_000) throw badRequest('ZONE_FEE_INVALID', 'feeMinor must be a non-negative integer in minor units');
  if (!/^[A-Z]{3}$/.test(currency)) throw badRequest('ZONE_CURRENCY_INVALID', 'currency must be a 3 letter code');
  const priority = Number(b.priority ?? 1); if (!Number.isInteger(priority) || priority < 0 || priority > 1000) throw badRequest('ZONE_PRIORITY_INVALID', 'priority must be 0..1000');
  const def: ZoneDefinition = { kind: kind as ZoneDefinition['kind'], service: service as GeoService, priority, feeMinor, currency, boundary: b.boundary === 'EXCLUSIVE' ? 'EXCLUSIVE' : 'INCLUSIVE' };
  if (Array.isArray(b.feeTiers)) {
    def.feeTiers = (b.feeTiers as Array<Record<string, unknown>>).slice(0, 10).map((t) => ({ uptoMinutes: Number(t.uptoMinutes), feeMinor: Number(t.feeMinor) }));
    if (def.feeTiers.some((t) => !Number.isFinite(t.uptoMinutes) || t.uptoMinutes <= 0 || !Number.isInteger(t.feeMinor) || t.feeMinor < 0)) throw badRequest('ZONE_FEE_TIER_INVALID', 'feeTiers need uptoMinutes > 0 and an integer feeMinor');
  }
  if (kind === 'UNITS') { const k = Array.isArray(b.unitKeys) ? (b.unitKeys as unknown[]).map(String).filter((x) => /^[a-z0-9][a-z0-9_-]{0,63}$/.test(x)) : []; if (!k.length || k.length > 200) throw badRequest('ZONE_UNITS_INVALID', 'unitKeys needs 1..200 unit keys'); def.unitKeys = k; }
  if (kind === 'POLYGON') { const poly = b.polygon as Polygon; const issues = validatePolygon(poly); if (issues.length) throw badRequest('ZONE_POLYGON_INVALID', 'The polygon is not valid', { issues }); def.polygon = { outer: poly.outer.map((p) => ({ lat: p.lat, lng: p.lng })), ...(poly.holes?.length ? { holes: poly.holes.map((h) => h.map((p) => ({ lat: p.lat, lng: p.lng }))) } : {}) }; }
  if (kind === 'RADIUS' || kind === 'TRAVEL_TIME') {
    if (!isPoint(b.center)) throw badRequest('ZONE_CENTER_INVALID', 'center needs lat and lng'); def.center = { lat: (b.center as LatLng).lat, lng: (b.center as LatLng).lng };
    if (kind === 'RADIUS') { const r = Number(b.radiusKm); if (!(r > 0 && r <= 100)) throw badRequest('ZONE_RADIUS_INVALID', 'radiusKm must be > 0 and at most 100'); def.radiusKm = r; }
    else {
      const m = Number(b.maxTravelMinutes); if (!(m > 0 && m <= 240)) throw badRequest('ZONE_TRAVEL_INVALID', 'maxTravelMinutes must be > 0 and at most 240'); def.maxTravelMinutes = m;
      const mode = String(b.travelMode ?? 'CAR').toUpperCase(); if (!(TRAVEL_MODES as readonly string[]).includes(mode)) throw badRequest('ZONE_TRAVEL_MODE_INVALID', `travelMode must be ${TRAVEL_MODES.join(', ')}`); def.travelMode = mode as ZoneDefinition['travelMode'];
    }
  }
  return def;
}
export function parseLocation(b: Record<string, unknown>): LocationInput {
  const precision = String(b.precision ?? '').toUpperCase(); const market = market2(b.market);
  if (!['EXACT', 'APPROXIMATE', 'MANUAL_UNIT'].includes(precision)) throw badRequest('PRECISION_INVALID', 'precision must be EXACT, APPROXIMATE or MANUAL_UNIT');
  const loc: LocationInput = { market, precision: precision as LocationInput['precision'] };
  if (b.point !== undefined) { if (!isPoint(b.point)) throw badRequest('POINT_INVALID', 'point needs lat and lng'); loc.point = { lat: (b.point as LatLng).lat, lng: (b.point as LatLng).lng }; }
  if (b.uncertaintyKm !== undefined) { const u = Number(b.uncertaintyKm); if (!(u > 0 && u <= 10)) throw badRequest('UNCERTAINTY_INVALID', 'uncertaintyKm must be > 0 and at most 10'); loc.uncertaintyKm = u; }
  if (b.unitKey !== undefined) { if (typeof b.unitKey !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(b.unitKey)) throw badRequest('UNIT_INVALID', 'unitKey is not valid'); loc.unitKey = b.unitKey; }
  if (precision !== 'MANUAL_UNIT' && !loc.point) throw badRequest('POINT_REQUIRED', 'EXACT and APPROXIMATE locations need a point');
  if (precision === 'MANUAL_UNIT' && !loc.unitKey) throw badRequest('UNIT_REQUIRED', 'MANUAL_UNIT needs unitKey');
  return loc;
}

/** s19 geography. Exact private locations are decision inputs only: never stored, never in a log, an audit row or a dashboard. */
@Injectable()
export class PassportGeoService {
  constructor(private readonly prisma: PrismaService, @Inject(PROVIDER_DIRECTORY_READS) private readonly providerReads: ProviderDirectoryReads) {}

  authorizedMarkets(u: AuthUser): string[] { return resolveResourceMarkets({ roles: u.roles, assignments: u.assignments }).map((m) => m.toUpperCase()); }
  private authorize(u: AuthUser, market: string): void { if (!this.authorizedMarkets(u).includes(market)) throw forbidden('MARKET_NOT_AUTHORIZED', 'Your seat does not cover this market'); }
  isSuper(u: AuthUser) { return u.roles.some((r) => SUPER.includes(r)); }

  // ───────────── units ─────────────

  async unitSnapshots(market: string, asOf: Date): Promise<GeoUnitSnapshot[]> {
    const units = await this.prisma.pv2G6GeoUnit.findMany({ where: { market }, include: { versions: { where: { validFrom: { lte: asOf }, OR: [{ validTo: null }, { validTo: { gt: asOf } }] }, orderBy: { version: 'desc' }, take: 1 } } });
    return units.filter((u) => u.versions.length).map((u): GeoUnitSnapshot => {
      const v = u.versions[0]!; const polygon = (v.polygon as unknown as Polygon | null) ?? null;
      return { key: u.key, market: u.market, level: u.level as GeoLevel, parentKey: u.parentKey, names: v.names as GeoUnitSnapshot['names'], postalCodes: v.postalCodes, polygon, centroid: v.centroidLat != null && v.centroidLng != null ? { lat: v.centroidLat, lng: v.centroidLng } : polygon ? centroidOf(polygon) : null, version: v.version, validFrom: v.validFrom, validTo: v.validTo };
    });
  }

  async listUnits(u: AuthUser, q: { market?: string; level?: string; asOf?: string }) {
    const market = market2(q.market); this.authorize(u, market); const asOf = asDate(q.asOf, new Date());
    const rows = (await this.unitSnapshots(market, asOf)).filter((x) => !q.level || x.level === q.level.toUpperCase());
    return { market, asOf: asOf.toISOString(), units: rows.map((x) => ({ key: x.key, level: x.level, parentKey: x.parentKey, names: x.names, postalCodes: x.postalCodes ?? [], hasPolygon: !!x.polygon, version: x.version, validFrom: x.validFrom, validTo: x.validTo })) };
  }
  /** Public directory: names and hierarchy only, no polygons. */
  async publicUnits(market: string, level?: string) {
    const m = market2(market); const rows = (await this.unitSnapshots(m, new Date())).filter((x) => !level || x.level === level.toUpperCase());
    return { market: m, units: rows.map((x) => ({ key: x.key, level: x.level, parentKey: x.parentKey, names: x.names })) };
  }

  async upsertUnit(u: AuthUser, b: Record<string, unknown>) {
    const market = market2(b.market); this.authorize(u, market);
    const key = String(b.key ?? ''); if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key)) throw badRequest('UNIT_KEY_INVALID', 'key is a lowercase slug');
    const level = String(b.level ?? '').toUpperCase() as GeoLevel; if (!GEO_LEVELS.includes(level)) throw badRequest('LEVEL_INVALID', `level must be ${GEO_LEVELS.join(', ')}`);
    const names = b.names as Record<string, unknown>; if (!names || typeof names.ar !== 'string' || typeof names.en !== 'string' || !names.ar.trim() || !names.en.trim()) throw badRequest('NAMES_REQUIRED', 'names needs ar and en (fr and es optional)');
    const reason = String(b.reason ?? '').trim(); if (reason.length < 5 || reason.length > 300) throw badRequest('REASON_REQUIRED', 'A reason of 5..300 characters is required');
    const polygon = b.polygon === undefined || b.polygon === null ? null : (b.polygon as Polygon); if (polygon) { const issues = validatePolygon(polygon); if (issues.length) throw badRequest('POLYGON_INVALID', 'The polygon is not valid', { issues }); }
    const parentKey = b.parentKey ? String(b.parentKey) : null; const validFrom = asDate(b.validFrom, new Date());
    const postal = Array.isArray(b.postalCodes) ? (b.postalCodes as unknown[]).map(String).filter((x) => /^[A-Za-z0-9 -]{2,12}$/.test(x)).slice(0, 200) : [];
    const current = await this.unitSnapshots(market, new Date());
    const next: GeoUnitSnapshot = { key, market, level, parentKey, names: { ar: String(names.ar), en: String(names.en), ...(typeof names.fr === 'string' ? { fr: names.fr } : {}), ...(typeof names.es === 'string' ? { es: names.es } : {}) }, postalCodes: postal, polygon, centroid: null, version: 0, validFrom, validTo: null };
    const issues = validateHierarchy([...current.filter((x) => x.key !== key), next]); if (issues.length) throw badRequest('HIERARCHY_INVALID', 'The change breaks the geography hierarchy', { issues });
    const children = current.filter((x) => x.parentKey === key); if (children.some((c) => LEVEL_OF(level) >= LEVEL_OF(c.level))) throw badRequest('HIERARCHY_INVALID', 'A child unit would be above or level with its parent');
    return this.prisma.$transaction(async (tx) => {
      const unit = await tx.pv2G6GeoUnit.upsert({ where: { market_key: { market, key } }, create: { market, key, level, parentKey }, update: { parentKey } });
      if (unit.level !== level) throw conflict('LEVEL_IMMUTABLE', 'A unit keeps its level; create a new unit and retire this one');
      const last = await tx.pv2G6GeoUnitVersion.findFirst({ where: { unitId: unit.id }, orderBy: { version: 'desc' } });
      if (last && validFrom.getTime() < last.validFrom.getTime()) throw conflict('VERSION_ORDER', 'validFrom must not precede the current version');
      if (last && !last.validTo) await tx.pv2G6GeoUnitVersion.update({ where: { id: last.id }, data: { validTo: validFrom } });
      const c = polygon ? centroidOf(polygon) : null;
      const v = await tx.pv2G6GeoUnitVersion.create({ data: { unitId: unit.id, version: (last?.version ?? 0) + 1, names: next.names as never, postalCodes: postal, polygon: (polygon ?? undefined) as never, centroidLat: c?.lat, centroidLng: c?.lng, validFrom, changeReason: reason, createdBy: u.sub } });
      await audit(tx as unknown as PrismaService, u.sub, 'unit_version', unit.id, { market, key, level, version: v.version, hasPolygon: !!polygon });
      return { key, market, level, version: v.version, validFrom, previousVersion: last?.version ?? null };
    });
  }

  // ───────────── zones ─────────────

  async zoneSnapshots(market: string, service?: GeoService, asOf?: Date): Promise<CoverageZoneSnapshot[]> {
    const rows = await this.prisma.pv2G6CoverageZone.findMany({ where: { market, ...(service ? { service } : {}) }, include: { versions: true } });
    const out: CoverageZoneSnapshot[] = [];
    for (const z of rows) for (const v of z.versions) { if (asOf && !(v.validFrom <= asOf && (v.validTo === null || asOf < v.validTo))) continue; out.push({ zoneId: z.id, facilityRef: z.facilityRef, market: z.market, version: v.version, validFrom: v.validFrom, validTo: v.validTo, def: v.def as unknown as ZoneDefinition }); }
    return out;
  }
  async listZones(u: AuthUser, q: { market?: string; service?: string }) {
    const market = market2(q.market); this.authorize(u, market); const service = q.service ? (q.service.toUpperCase() as GeoService) : undefined;
    const zones = await this.zoneSnapshots(market, service, new Date());
    return { market, zones: zones.map((z) => ({ zoneId: z.zoneId, facilityRef: z.facilityRef, version: z.version, validFrom: z.validFrom, def: { ...z.def, polygon: z.def.polygon ? { vertices: z.def.polygon.outer.length } : undefined } })), overlaps: findZoneOverlaps(zones) };
  }

  /** Create a zone or a new version of one. `dryRun` returns the overlap and booking impact without writing anything. */
  async saveZone(u: AuthUser, b: Record<string, unknown>) {
    const market = market2(b.market); this.authorize(u, market);
    const facilityRef = String(b.facilityRef ?? ''); if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(facilityRef)) throw badRequest('FACILITY_INVALID', 'facilityRef is not valid');
    const def = parseZoneDefinition(b); const reason = String(b.reason ?? '').trim(); if (reason.length < 5 || reason.length > 300) throw badRequest('REASON_REQUIRED', 'A reason of 5..300 characters is required');
    const validFrom = asDate(b.validFrom, new Date()); const dry = b.dryRun === true; const zoneId = b.zoneId ? String(b.zoneId) : null;
    let existing: Awaited<ReturnType<PassportGeoService['prisma']['pv2G6CoverageZone']['findUnique']>> = null;
    if (zoneId) { existing = await this.prisma.pv2G6CoverageZone.findUnique({ where: { id: zoneId } }); if (!existing || existing.market !== market || existing.facilityRef !== facilityRef) throw notFound('ZONE_NOT_FOUND', 'Zone not found for this facility and market'); if (existing.service !== def.service) throw conflict('SERVICE_IMMUTABLE', 'A zone keeps its service'); }
    const last = existing ? await this.prisma.pv2G6CoverageZoneVersion.findFirst({ where: { zoneId: existing.id }, orderBy: { version: 'desc' } }) : null;
    if (last && validFrom.getTime() < last.validFrom.getTime()) throw conflict('VERSION_ORDER', 'validFrom must not precede the current version');
    const candidate: CoverageZoneSnapshot = { zoneId: existing?.id ?? 'NEW', facilityRef, market, version: (last?.version ?? 0) + 1, validFrom, validTo: null, def };
    const others = (await this.zoneSnapshots(market, def.service, new Date())).filter((z) => z.zoneId !== candidate.zoneId);
    const overlaps = findZoneOverlaps([...others, candidate]).filter((o) => o.a === 'NEW' || o.b === 'NEW' || o.a === candidate.zoneId || o.b === candidate.zoneId);
    const impact = existing && last ? await this.impactFor(existing.id, last.version, candidate, market) : null;
    if (dry) return { dryRun: true, wouldBeVersion: candidate.version, overlaps, impact };
    const saved = await this.prisma.$transaction(async (tx) => {
      const zone = existing ?? await tx.pv2G6CoverageZone.create({ data: { market, facilityRef, service: def.service } });
      if (last && !last.validTo) await tx.pv2G6CoverageZoneVersion.update({ where: { id: last.id }, data: { validTo: validFrom } });
      const v = await tx.pv2G6CoverageZoneVersion.create({ data: { zoneId: zone.id, version: candidate.version, def: def as never, validFrom, changeReason: reason, createdBy: u.sub } });
      await audit(tx as unknown as PrismaService, u.sub, 'zone_version', zone.id, { market, facilityRef, service: def.service, kind: def.kind, version: v.version, overlaps: overlaps.length });
      return { zoneId: zone.id, version: v.version };
    });
    return { ...saved, validFrom, overlaps, impact, bookingPolicy: 'EXISTING_BOOKINGS_HONOURED_AT_BOOKED_VERSION' };
  }

  async retireZone(u: AuthUser, zoneId: string, reason: string) {
    const z = await this.prisma.pv2G6CoverageZone.findUnique({ where: { id: zoneId } }); if (!z) throw notFound('ZONE_NOT_FOUND', 'Zone not found'); this.authorize(u, z.market);
    if (!reason || reason.trim().length < 5) throw badRequest('REASON_REQUIRED', 'A reason is required');
    const last = await this.prisma.pv2G6CoverageZoneVersion.findFirst({ where: { zoneId }, orderBy: { version: 'desc' } });
    if (!last || last.validTo) throw conflict('ZONE_ALREADY_RETIRED', 'The zone has no version in force');
    const impact = await this.impactFor(zoneId, last.version, null, z.market);
    await this.prisma.pv2G6CoverageZoneVersion.update({ where: { id: last.id }, data: { validTo: new Date() } });
    await audit(this.prisma, u.sub, 'zone_retired', zoneId, { market: z.market, version: last.version, affected: impact.rows.length });
    return { zoneId, retiredVersion: last.version, impact };
  }

  private async impactFor(zoneId: string, version: number, next: CoverageZoneSnapshot | null, market: string) {
    const pins = await this.prisma.pv2G6BookingPin.findMany({ where: { zoneId, zoneVersion: version, purgedAt: null, expiresAt: { gt: new Date() } }, take: 5000 });
    const units = new Map((await this.unitSnapshots(market, new Date())).map((x) => [x.key, x]));
    const r = impactOfZoneChange(pins.map(pinOf), next, { units });
    return { fromVersion: version, bookingsPinned: pins.length, counts: r.counts, rows: r.rows.slice(0, 200), truncated: r.rows.length > 200 };
  }

  // ───────────── eligibility (public) ─────────────

  private async facilities(market: string, zones: CoverageZoneSnapshot[]): Promise<FacilityRef[]> {
    const map = new Map<string, FacilityRef>();
    const providers = await this.providerReads.findMany({ where: { market, status: 'LIVE' }, select: { clinicId: true, latitude: true, longitude: true, serviceLocations: true, area: true }, take: 20000 });
    for (const p of providers) {
      const f = map.get(p.clinicId) ?? { facilityRef: p.clinicId, market, point: null, unitKey: null, active: true, services: [] as GeoService[] };
      if (!f.point && p.latitude != null && p.longitude != null) f.point = { lat: p.latitude, lng: p.longitude };
      if ((p.serviceLocations.includes('IN_CLINIC') || !p.serviceLocations.length) && !f.services.includes('IN_CLINIC')) f.services.push('IN_CLINIC');
      if (p.serviceLocations.includes('HOME') && !f.services.includes('HOME_VISIT')) f.services.push('HOME_VISIT');
      map.set(p.clinicId, f);
    }
    for (const z of zones) { // lab collection and nurse zones belong to facilities that publish them, even when no provider row maps to the facility
      const f = map.get(z.facilityRef) ?? { facilityRef: z.facilityRef, market, point: null, unitKey: null, active: true, services: [] as GeoService[] };
      if (!f.services.includes(z.def.service)) f.services.push(z.def.service);
      if (!f.point) f.point = z.def.center ?? (z.def.polygon ? centroidOf(z.def.polygon) : null);
      map.set(z.facilityRef, f);
    }
    return [...map.values()];
  }

  async eligibility(b: Record<string, unknown>) {
    const location = parseLocation((b.location ?? {}) as Record<string, unknown>); const service = String(b.service ?? '').toUpperCase() as GeoService;
    if (!GEO_SERVICES.includes(service)) throw badRequest('SERVICE_INVALID', `service must be ${GEO_SERVICES.join(', ')}`);
    const asOf = new Date(); const units = await this.unitSnapshots(location.market, asOf); const zones = await this.zoneSnapshots(location.market, undefined, asOf);
    const r = resolveEligibleFacilities({ facilities: await this.facilities(location.market, zones), zones, units, location, service, asOf });
    const out = { ...r, nearest: r.nearest, eligible: r.eligible.slice(0, 20), excluded: r.excluded.map((e) => e.reason).reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {}), retention: GEO_RULES.retention };
    assertNoExactLocation(out); // the answer never echoes the location it was given
    return out;
  }

  // ───────────── booking pins ─────────────

  /** Called at booking confirmation (hook owner: booking module, see PROGRESS): keeps the version, fee and eligibility the person was promised. Idempotent per bookingRef. */
  async pinBooking(actor: string, b: Record<string, unknown>) {
    const bookingRef = String(b.bookingRef ?? ''); if (!/^[A-Za-z0-9_.:-]{6,80}$/.test(bookingRef)) throw badRequest('BOOKING_REF_INVALID', 'bookingRef is not valid');
    const existing = await this.prisma.pv2G6BookingPin.findUnique({ where: { bookingRef } }); if (existing) return { pinned: true, idempotent: true, bookingRef, zoneVersion: existing.zoneVersion, decision: existing.decision };
    const location = parseLocation((b.location ?? {}) as Record<string, unknown>); const service = String(b.service ?? '').toUpperCase() as GeoService; const facilityRef = String(b.facilityRef ?? '');
    const serviceDate = asDate(b.serviceDate, new Date());
    const asOf = new Date(); const units = await this.unitSnapshots(location.market, asOf); const zones = (await this.zoneSnapshots(location.market, service, asOf)).filter((z) => z.facilityRef === facilityRef);
    const r = resolveEligibleFacilities({ facilities: [{ facilityRef, market: location.market, point: null, active: true, services: [service] }], zones, units, location, service, asOf });
    if (!r.nearest || !r.nearest.zoneId) throw conflict('NOT_COVERED', 'The location is not covered by this facility for this service', { status: r.status });
    const unit = location.unitKey ?? (location.point ? (units.filter((x) => x.polygon && polygonWhere(location.point!, x.polygon) !== 'OUT').sort((a, c) => (a.level < c.level ? 1 : -1))[0]?.key ?? null) : null);
    const cell = location.point ? coarseCell(location.point) : null;
    const decision = { coverage: 'COVERED', feeMinor: r.nearest.feeMinor, currency: r.nearest.currency, travelMinutes: r.nearest.travelMinutes };
    try {
      await this.prisma.pv2G6BookingPin.create({ data: { bookingRef, market: location.market, service, facilityRef, zoneId: r.nearest.zoneId, zoneVersion: r.nearest.zoneVersion!, unitKey: unit, cellLat: cell?.lat, cellLng: cell?.lng, decision: decision as never, expiresAt: pinExpiry(serviceDate) } });
    } catch (e) { if ((e as { code?: string }).code === 'P2002') { const again = await this.prisma.pv2G6BookingPin.findUnique({ where: { bookingRef } }); return { pinned: true, idempotent: true, bookingRef, zoneVersion: again!.zoneVersion, decision: again!.decision }; } throw e; }
    await audit(this.prisma, actor, 'booking_pinned', bookingRef, { market: location.market, service, zoneVersion: r.nearest.zoneVersion, unitKey: unit });
    return { pinned: true, idempotent: false, bookingRef, zoneId: r.nearest.zoneId, zoneVersion: r.nearest.zoneVersion, decision };
  }

  /** Reschedule: a changed booking is evaluated under the CURRENT version. Nothing changes until the caller confirms with repin. */
  async recheck(u: AuthUser, bookingRef: string) {
    const pin = await this.prisma.pv2G6BookingPin.findUnique({ where: { bookingRef } }); if (!pin) throw notFound('PIN_NOT_FOUND', 'No pin for this booking'); this.authorize(u, pin.market);
    const zones = (await this.zoneSnapshots(pin.market, undefined, new Date())).filter((z) => z.zoneId === pin.zoneId);
    const units = new Map((await this.unitSnapshots(pin.market, new Date())).map((x) => [x.key, x]));
    const r = impactOfZoneChange([pinOf(pin)], zones[0] ?? null, { units });
    return { bookingRef, bookedVersion: pin.zoneVersion, currentVersion: zones[0]?.version ?? null, honoured: true, row: r.rows[0] };
  }

  async purgeExpiredPins(u: AuthUser) {
    const r = await this.prisma.pv2G6BookingPin.updateMany({ where: { expiresAt: { lt: new Date() }, purgedAt: null }, data: { cellLat: null, cellLng: null, unitKey: null, purgedAt: new Date() } });
    await audit(this.prisma, u.sub, 'pins_purged', null, { purged: r.count });
    return { purged: r.count };
  }

  // ───────────── dashboard ─────────────

  async coverageDashboard(u: AuthUser, q: { market?: string }) {
    const market = market2(q.market); this.authorize(u, market);
    const pins = await this.prisma.pv2G6BookingPin.findMany({ where: { market }, select: { unitKey: true, service: true }, take: 50000 });
    const byService: Record<string, ReturnType<typeof dashboardByUnit>> = {};
    for (const s of GEO_SERVICES) byService[s] = dashboardByUnit(pins.filter((p) => p.service === s).map((p) => ({ unitKey: p.unitKey })));
    const zones = await this.zoneSnapshots(market, undefined, new Date());
    const out = { market, rules: { dashboards: GEO_RULES.dashboards, inference: GEO_RULES.inference }, zonesInForce: zones.length, overlaps: findZoneOverlaps(zones).length, bookingsByUnit: byService };
    assertNoExactLocation(out);
    return out;
  }
}

const LEVEL_OF = (l: GeoLevel) => ({ COUNTRY: 0, GOVERNORATE: 1, CITY: 2, DISTRICT: 3, NEIGHBORHOOD: 4, POSTAL: 4 })[l];
function pinOf(p: { bookingRef: string; facilityRef: string; zoneId: string; zoneVersion: number; unitKey: string | null; cellLat: number | null; cellLng: number | null; decision: unknown; service: string; market: string; pinnedAt: Date; expiresAt: Date }): BookingPin {
  return { bookingRef: p.bookingRef, facilityRef: p.facilityRef, zoneId: p.zoneId, zoneVersion: p.zoneVersion, unitKey: p.unitKey, cell: p.cellLat != null && p.cellLng != null ? { lat: p.cellLat, lng: p.cellLng } : null, decision: p.decision as BookingPin['decision'], service: p.service as GeoService, market: p.market, pinnedAt: p.pinnedAt, expiresAt: p.expiresAt };
}
