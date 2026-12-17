/**
 * PASSPORT_SCALE_01 s22: supply and demand intelligence. PURE: facts in, aggregated cells out.
 *
 * Rules built in (each has a test):
 * - A shared resource (the same clinician, room or device behind several listings) is counted once for slots: slots of one resourceKey take the MAX over its facts, never the sum.
 * - A cohort with fewer than `k` distinct providers is suppressed (all numbers null). One suppressed sibling also suppresses the next smallest sibling so a parent total cannot be differenced back.
 * - Zero supply is a real answer (a known gap), not a suppression: it carries no individual.
 * - Demand comes only from the voluntary waitlist aggregates (city, area, broad service). It is never inferred from diagnoses, appointments, results or provider lists.
 * - Every report carries its observation period, what is missing and a data-quality label.
 */
export const DIMENSIONS = ['market', 'city', 'district', 'specialty', 'service', 'providerType'] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export const SUPPRESSION_K = 5;
export const EXPORT_SUPPRESSION_K = 10;
export const EXPORT_ROUNDING = 5;
export const FRESH_HOURS = 48;
export const SUPPLY_REPORT_VERSION = 'supply-report/1';

export interface SupplyFact {
  providerId: string;
  resourceKey: string;
  market: string;
  city: string | null;
  district: string | null;
  specialty: string | null;
  service: string | null;
  providerType: string | null;
  verified: boolean;
  optedIn: boolean;
  /** Listed, verified, and a live slot within the horizon was observed (never inferred from a calendar nobody confirmed). */
  bookable: boolean;
  /** null = nobody confirmed availability (counted as unconfirmed). */
  availabilityConfirmed: boolean | null;
  /** Unique open slots in the observation window for this resource; null = not measured. */
  slotCount: number | null;
  priceMinMinor: number | null;
  priceMaxMinor: number | null;
  waitHours: number | null;
  observedAt: Date | null;
  integration: string | null;
}
export interface DemandFact { market: string; city: string | null; district: string | null; service: string | null; count: number }
export interface GeoRef { market: string; city: string; district: string | null }
export interface ReportQuery { markets: string[]; groupBy: Dimension[]; from: Date; to: Date; filters?: Partial<Record<Dimension, string>>; k?: number }
export type Quality = 'HIGH' | 'MEDIUM' | 'LOW' | 'NO_DATA';

export interface Cell {
  key: Record<string, string>;
  suppressed: boolean;
  suppressionReason?: 'LOW_VOLUME' | 'COMPLEMENTARY';
  /** Distinct providers behind the cell, shown only when not suppressed. */
  providers: number | null;
  verified: number | null;
  optedIn: number | null;
  bookable: number | null;
  resources: number | null;
  uniqueSlots: number | null;
  unconfirmedAvailability: number | null;
  priceRange: { min: number; max: number; currency: 'MINOR_UNITS' } | null;
  waitHoursMedian: number | null;
  freshShare: number | null;
  integrations: Record<string, number> | null;
  demand: number | null;
  demandNote: 'PERMITTED_AGGREGATE' | 'SUPPRESSED' | 'NOT_AVAILABLE_FOR_THIS_DIMENSION' | 'NONE_RECORDED';
  gap: boolean;
  missing: string[];
  quality: Quality;
}
export interface Recommendation { key: Record<string, string>; action: 'RECRUIT'; reason: 'ZERO_BOOKABLE_SUPPLY' | 'DEMAND_EXCEEDS_SUPPLY'; evidence: string[]; demand: number | null }
export interface SupplyReport {
  version: string;
  observationPeriod: { from: string; to: string; days: number };
  groupBy: Dimension[];
  k: number;
  cells: Cell[];
  missingData: { field: string; factsMissing: number; of: number }[];
  quality: Quality;
  recommendations: Recommendation[];
  notes: string[];
}

const median = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const dimVal = (f: SupplyFact, d: Dimension): string | null => f[d === 'providerType' ? 'providerType' : d] as string | null;
const UNKNOWN = 'UNKNOWN';

function qualityOf(coverage: number, freshShare: number | null, n: number): Quality {
  if (n === 0) return 'NO_DATA';
  const f = freshShare ?? 0;
  const score = (coverage + f) / 2;
  return score >= 0.8 ? 'HIGH' : score >= 0.5 ? 'MEDIUM' : 'LOW';
}

const MISSING_FIELDS: { field: string; has: (f: SupplyFact) => boolean }[] = [
  { field: 'slotCount', has: (f) => f.slotCount !== null },
  { field: 'availabilityConfirmed', has: (f) => f.availabilityConfirmed !== null },
  { field: 'price', has: (f) => f.priceMinMinor !== null },
  { field: 'waitHours', has: (f) => f.waitHours !== null },
  { field: 'observedAt', has: (f) => f.observedAt !== null },
  { field: 'integration', has: (f) => f.integration !== null },
  { field: 'city', has: (f) => f.city !== null },
  { field: 'district', has: (f) => f.district !== null },
];

function buildCell(key: Record<string, string>, facts: SupplyFact[], demand: DemandFact[], groupBy: Dimension[], k: number, now: Date): Cell {
  const providers = new Set(facts.map((f) => f.providerId));
  const bookableP = new Set(facts.filter((f) => f.bookable).map((f) => f.providerId));
  const base = { key, providers: providers.size };
  const missing = MISSING_FIELDS.filter((m) => facts.some((f) => !m.has(f))).map((m) => m.field);
  const demandDims = groupBy.every((d) => d === 'market' || d === 'city' || d === 'district' || d === 'service');
  let demandCount: number | null = null; let demandNote: Cell['demandNote'] = 'NONE_RECORDED';
  if (!demandDims) demandNote = 'NOT_AVAILABLE_FOR_THIS_DIMENSION';
  else {
    const rows = demand.filter((d) => (!key.market || d.market === key.market) && (!key.city || d.city === key.city) && (!key.district || d.district === key.district) && (!key.service || d.service === key.service));
    const total = rows.reduce((s, r) => s + r.count, 0);
    if (total === 0) demandNote = 'NONE_RECORDED';
    else if (total < k) demandNote = 'SUPPRESSED';
    else { demandCount = total; demandNote = 'PERMITTED_AGGREGATE'; }
  }
  if (providers.size > 0 && providers.size < k) {
    return { ...base, suppressed: true, suppressionReason: 'LOW_VOLUME', providers: null, verified: null, optedIn: null, bookable: null, resources: null, uniqueSlots: null, unconfirmedAvailability: null, priceRange: null, waitHoursMedian: null, freshShare: null, integrations: null, demand: null, demandNote: demandNote === 'PERMITTED_AGGREGATE' ? 'SUPPRESSED' : demandNote, gap: false, missing: [], quality: 'NO_DATA' };
  }
  // Slots: one count per shared resource (max over the facts that share it).
  const slotByResource = new Map<string, number>();
  for (const f of facts) if (f.slotCount !== null) slotByResource.set(f.resourceKey, Math.max(slotByResource.get(f.resourceKey) ?? 0, f.slotCount));
  const fresh = facts.filter((f) => f.observedAt && now.getTime() - f.observedAt.getTime() <= FRESH_HOURS * 3_600_000);
  const withObs = facts.filter((f) => f.observedAt);
  const freshShare = withObs.length ? fresh.length / withObs.length : null;
  const mins = facts.map((f) => f.priceMinMinor).filter((x): x is number => x !== null);
  const maxs = facts.map((f) => f.priceMaxMinor).filter((x): x is number => x !== null);
  const integrations: Record<string, number> = {};
  const seenIntegration = new Set<string>();
  for (const f of facts) { const i = f.integration; if (!i) continue; const id = `${f.providerId}:${i}`; if (seenIntegration.has(id)) continue; seenIntegration.add(id); integrations[i] = (integrations[i] ?? 0) + 1; }
  const coverage = facts.length ? 1 - missing.length / MISSING_FIELDS.length : 0;
  const bookable = bookableP.size;
  const gap = bookable === 0 || (demandCount !== null && demandCount > bookable * 10);
  return {
    ...base, suppressed: false,
    verified: new Set(facts.filter((f) => f.verified).map((f) => f.providerId)).size,
    optedIn: new Set(facts.filter((f) => f.optedIn).map((f) => f.providerId)).size,
    bookable,
    resources: new Set(facts.map((f) => f.resourceKey)).size,
    uniqueSlots: slotByResource.size ? [...slotByResource.values()].reduce((s, x) => s + x, 0) : null,
    unconfirmedAvailability: new Set(facts.filter((f) => f.availabilityConfirmed !== true).map((f) => f.providerId)).size,
    priceRange: mins.length && maxs.length ? { min: Math.min(...mins), max: Math.max(...maxs), currency: 'MINOR_UNITS' } : null,
    waitHoursMedian: median(facts.map((f) => f.waitHours).filter((x): x is number => x !== null)),
    freshShare,
    integrations: Object.keys(integrations).length ? integrations : null,
    demand: demandCount, demandNote, gap, missing,
    quality: qualityOf(coverage, freshShare, facts.length),
  };
}

/** Parent key (all group dimensions except the last) for complementary suppression. */
const parentKey = (c: Cell, groupBy: Dimension[]): string => groupBy.slice(0, -1).map((d) => c.key[d]).join('|');

export function buildSupplyReport(input: { facts: SupplyFact[]; demand: DemandFact[]; geography: GeoRef[]; query: ReportQuery; now: Date }): SupplyReport {
  const { query, now } = input;
  const k = query.k ?? SUPPRESSION_K;
  const gb = query.groupBy.length ? query.groupBy : (['market'] as Dimension[]);
  const allowed = new Set(query.markets.map((m) => m.toUpperCase()));
  const facts = input.facts.filter((f) => allowed.has(f.market.toUpperCase()) && Object.entries(query.filters ?? {}).every(([d, v]) => dimVal(f, d as Dimension) === v));
  const groups = new Map<string, { key: Record<string, string>; facts: SupplyFact[] }>();
  const keyOf = (rec: Record<string, string | null>) => { const key: Record<string, string> = {}; for (const d of gb) key[d] = rec[d] ?? UNKNOWN; return key; };
  for (const f of facts) {
    const key = keyOf({ market: f.market, city: f.city, district: f.district, specialty: f.specialty, service: f.service, providerType: f.providerType });
    const id = gb.map((d) => key[d]).join('|');
    (groups.get(id) ?? groups.set(id, { key, facts: [] }).get(id)!).facts.push(f);
  }
  // Geography the market knows about but with no supply at all: a zero-supply district is shown as a gap, not hidden.
  const geoDims = gb.every((d) => d === 'market' || d === 'city' || d === 'district');
  if (geoDims) {
    for (const g of input.geography.filter((x) => allowed.has(x.market.toUpperCase()))) {
      const rec: Record<string, string | null> = { market: g.market, city: g.city, district: g.district };
      if (gb.includes('district') && g.district === null) continue;
      const key = keyOf(rec); const id = gb.map((d) => key[d]).join('|');
      if (!groups.has(id)) groups.set(id, { key, facts: [] });
    }
  }
  const cells = [...groups.values()].map((g) => buildCell(g.key, g.facts, input.demand.filter((d) => allowed.has(d.market.toUpperCase())), gb, k, now));
  // Complementary suppression: within one parent, exactly one suppressed non-zero cell would be recoverable from the parent total; also suppress the smallest visible non-zero sibling.
  const byParent = new Map<string, Cell[]>();
  for (const c of cells) (byParent.get(parentKey(c, gb)) ?? byParent.set(parentKey(c, gb), []).get(parentKey(c, gb))!).push(c);
  for (const sibs of byParent.values()) {
    const sup = sibs.filter((c) => c.suppressed);
    if (sup.length === 1) {
      const visible = sibs.filter((c) => !c.suppressed && (c.providers ?? 0) > 0).sort((a, b) => (a.providers ?? 0) - (b.providers ?? 0))[0];
      if (visible) Object.assign(visible, { suppressed: true, suppressionReason: 'COMPLEMENTARY', providers: null, verified: null, optedIn: null, bookable: null, resources: null, uniqueSlots: null, unconfirmedAvailability: null, priceRange: null, waitHoursMedian: null, freshShare: null, integrations: null, demand: null, gap: false, missing: [], quality: 'NO_DATA' });
    }
  }
  cells.sort((a, b) => JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));
  const missingData = MISSING_FIELDS.map((m) => ({ field: m.field, factsMissing: facts.filter((f) => !m.has(f)).length, of: facts.length })).filter((m) => m.factsMissing > 0);
  const obs = facts.filter((f) => f.observedAt);
  const freshAll = obs.length ? obs.filter((f) => now.getTime() - f.observedAt!.getTime() <= FRESH_HOURS * 3_600_000).length / obs.length : null;
  const cov = facts.length ? 1 - missingData.reduce((s, m) => s + m.factsMissing, 0) / (facts.length * MISSING_FIELDS.length) : 0;
  const recommendations: Recommendation[] = [];
  for (const c of cells) {
    if (c.suppressed || !c.gap) continue;
    const dem = c.demand;
    const reason = (c.bookable ?? 0) === 0 ? 'ZERO_BOOKABLE_SUPPLY' as const : 'DEMAND_EXCEEDS_SUPPLY' as const;
    const evidence = [`bookable providers: ${c.bookable}`];
    if (dem !== null) evidence.push(`voluntary waitlist interest (aggregate): ${dem}`);
    else evidence.push(`demand ${c.demandNote}`);
    recommendations.push({ key: c.key, action: 'RECRUIT', reason, evidence, demand: dem });
  }
  recommendations.sort((a, b) => (b.demand ?? -1) - (a.demand ?? -1));
  const days = Math.max(1, Math.round((query.to.getTime() - query.from.getTime()) / 86_400_000));
  return {
    version: SUPPLY_REPORT_VERSION, observationPeriod: { from: query.from.toISOString(), to: query.to.toISOString(), days }, groupBy: gb, k, cells, missingData,
    quality: qualityOf(cov, freshAll, facts.length), recommendations,
    notes: ['Demand is the voluntary waitlist aggregate only; it is never inferred from diagnoses, appointments, results or provider lists.', `Cohorts with fewer than ${k} providers are suppressed.`, 'Slots of a shared resource are counted once.'],
  };
}

export interface DrillPolicy { markets: string[]; maxDimensions: number; canDrillToDistrict: boolean }
/** Who may ask for what: markets limited to the caller's seats, at most `maxDimensions` combined dimensions, district level only for roles allowed to. */
export function authorizeReportQuery(policy: DrillPolicy, q: { markets: string[]; groupBy: Dimension[]; filters?: Partial<Record<Dimension, string>> }): { ok: true } | { ok: false; code: string; message: string } {
  const allowed = new Set(policy.markets.map((m) => m.toUpperCase()));
  if (!q.markets.length) return { ok: false, code: 'MARKET_REQUIRED', message: 'Pick at least one authorized market' };
  for (const m of q.markets) if (!allowed.has(m.toUpperCase())) return { ok: false, code: 'MARKET_NOT_AUTHORIZED', message: `Market ${m} is not in your seats` };
  const dims = new Set<Dimension>([...q.groupBy, ...(Object.keys(q.filters ?? {}) as Dimension[])]);
  dims.delete('market');
  if (dims.size > policy.maxDimensions) return { ok: false, code: 'DRILL_DOWN_TOO_NARROW', message: `At most ${policy.maxDimensions} dimensions can be combined` };
  if (dims.has('district') && !policy.canDrillToDistrict) return { ok: false, code: 'DISTRICT_DRILL_NOT_ALLOWED', message: 'District level is not available to your role' };
  return { ok: true };
}

/** Exported aggregates are protected: stricter k, counts rounded to 5, no provider identifiers, a header that says so. Zero stays zero. */
export function protectForExport(report: SupplyReport): SupplyReport {
  const kx = Math.max(EXPORT_SUPPRESSION_K, report.k);
  const r5 = (n: number | null) => (n === null ? null : n === 0 ? 0 : Math.max(EXPORT_ROUNDING, Math.round(n / EXPORT_ROUNDING) * EXPORT_ROUNDING));
  const cells = report.cells.map((c): Cell => {
    if (c.suppressed) return c;
    if ((c.providers ?? 0) > 0 && (c.providers ?? 0) < kx) return { ...c, suppressed: true, suppressionReason: 'LOW_VOLUME', providers: null, verified: null, optedIn: null, bookable: null, resources: null, uniqueSlots: null, unconfirmedAvailability: null, priceRange: null, waitHoursMedian: null, freshShare: null, integrations: null, demand: null, gap: false, missing: [], quality: 'NO_DATA' };
    return { ...c, providers: r5(c.providers), verified: r5(c.verified), optedIn: r5(c.optedIn), bookable: r5(c.bookable), resources: r5(c.resources), uniqueSlots: r5(c.uniqueSlots), unconfirmedAvailability: r5(c.unconfirmedAvailability), demand: r5(c.demand), integrations: c.integrations ? Object.fromEntries(Object.entries(c.integrations).map(([a, b]) => [a, r5(b)!])) : null };
  });
  return { ...report, k: kx, cells, notes: [...report.notes, `Export protection: cohorts under ${kx} suppressed, counts rounded to ${EXPORT_ROUNDING}, no provider identifiers.`] };
}

const csvCell = (v: unknown): string => { const s = v === null || v === undefined ? '' : String(v); const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
export function reportToCsv(report: SupplyReport): string {
  const head = [...report.groupBy, 'suppressed', 'providers', 'verified', 'optedIn', 'bookable', 'resources', 'uniqueSlots', 'unconfirmedAvailability', 'priceMinMinor', 'priceMaxMinor', 'waitHoursMedian', 'demand', 'demandNote', 'gap', 'quality'];
  const lines = [`# ${report.version} period ${report.observationPeriod.from} to ${report.observationPeriod.to} k=${report.k} quality=${report.quality}`, head.join(',')];
  for (const c of report.cells) lines.push([...report.groupBy.map((d) => c.key[d]), c.suppressed, c.providers, c.verified, c.optedIn, c.bookable, c.resources, c.uniqueSlots, c.unconfirmedAvailability, c.priceRange?.min ?? null, c.priceRange?.max ?? null, c.waitHoursMedian, c.demand, c.demandNote, c.gap, c.quality].map(csvCell).join(','));
  return lines.join('\n') + '\n';
}
