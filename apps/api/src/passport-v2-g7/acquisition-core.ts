/**
 * PASSPORT V2 s24 (g7): acquisition economics. PURE. Extends the ps-07 growth measurement (passport-scale/growth-core) with product, facility, branch, channel and cohort
 * dimensions. It does not replace it: the V1 metrics stay as they are.
 *
 * Counting rules (documented in the progress file):
 * - Units never mix: invitations are messages, eligible recipients are distinct identities, activated / verified / active are distinct people, first bookings are people.
 * - Deduplication happens ONLY through a permitted, verified person mapping (personKey). A record without one is its own identity and is never merged by phone, name or guess.
 * - Channel counts are per product; their SUM is not unique growth. `overlap = sum of channel counts - unique people` is reported next to every total.
 * - Synthetic and staff events never reach the COMMERCIAL view.
 */
export const PRODUCTS = ['CLINIC', 'PHARMACY', 'LAB', 'DENTAL', 'RADIOLOGY', 'NURSING'] as const;
export type Product = (typeof PRODUCTS)[number];
export const STAGES = ['INVITED', 'ELIGIBLE', 'ACTIVATED', 'VERIFIED', 'ACTIVE', 'FIRST_MARKETPLACE_BOOKING'] as const;
export type Stage = (typeof STAGES)[number];
export const TOUCHES = ['FIRST_TOUCH', 'ASSIST', 'CONVERSION'] as const;
export type Touch = (typeof TOUCHES)[number];
export type AcqView = 'COMMERCIAL' | 'TEST_SYNTHETIC';

export interface AcqEvent {
  eventKey: string; stage: Stage; product: string; facility: string; branch: string; channel: string; cohort: string;
  /** Verified-mapping person reference, only when a permitted verified link exists. */
  personKey: string | null;
  /** Product-local record reference (pseudonymous). */
  recordKey: string;
  touch: Touch | null; occurredAt: Date; synthetic: boolean; staff: boolean;
}
export const identityOf = (e: Pick<AcqEvent, 'personKey' | 'product' | 'recordKey'>): string => e.personKey ? `P:${e.personKey}` : `R:${e.product}:${e.recordKey}`;
export const selectView = (ev: readonly AcqEvent[], v: AcqView): AcqEvent[] => ev.filter((e) => !e.staff && (v === 'COMMERCIAL' ? !e.synthetic : e.synthetic));

export const DIMENSIONS = ['product', 'facility', 'branch', 'channel', 'cohort'] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export const K_ANON = 10;
export interface Window { from: Date; to: Date }
const inW = (e: AcqEvent, w: Window) => e.occurredAt >= w.from && e.occurredAt < w.to;
const distinct = (xs: Iterable<string>): number => new Set(xs).size;

export interface FunnelRow {
  key: Record<string, string>;
  invitations: number; uniqueEligibleRecipients: number; activatedPeople: number; verifiedIdentities: number; activePatients: number; firstMarketplaceBookings: number;
  rates: { activation: number | null; verification: number | null; firstBooking: number | null };
  suppressed: boolean;
}
export function funnel(all: readonly AcqEvent[], w: Window, view: AcqView, groupBy: readonly Dimension[]): { rows: FunnelRow[]; total: Omit<FunnelRow, 'key' | 'suppressed'>; channelSums: { eligible: number; activated: number }; unique: { eligible: number; activated: number }; overlap: { eligible: number; activated: number }; unmappedRecordShare: number | null; label: string } {
  const ev = selectView(all, view).filter((e) => inW(e, w));
  const groups = new Map<string, AcqEvent[]>();
  for (const e of ev) { const k = groupBy.map((d) => (e as unknown as Record<string, string>)[d]).join('|'); (groups.get(k) ?? groups.set(k, []).get(k)!).push(e); }
  const calc = (xs: AcqEvent[]) => {
    const f = (s: Stage) => xs.filter((e) => e.stage === s);
    const invitations = f('INVITED').length, elig = distinct(f('ELIGIBLE').map(identityOf)), act = distinct(f('ACTIVATED').map(identityOf)), ver = distinct(f('VERIFIED').map(identityOf)), active = distinct(f('ACTIVE').map(identityOf)), fb = distinct(f('FIRST_MARKETPLACE_BOOKING').map(identityOf));
    const r = (n: number, d: number) => (d > 0 ? n / d : null);
    return { invitations, uniqueEligibleRecipients: elig, activatedPeople: act, verifiedIdentities: ver, activePatients: active, firstMarketplaceBookings: fb, rates: { activation: r(act, elig), verification: r(ver, act), firstBooking: r(fb, act) } };
  };
  const rows: FunnelRow[] = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, xs]) => {
    const key = Object.fromEntries(groupBy.map((d, i) => [d, k.split('|')[i]!])); const c = calc(xs);
    const small = [c.uniqueEligibleRecipients, c.activatedPeople].some((n) => n > 0 && n < K_ANON);
    return small ? { key, invitations: 0, uniqueEligibleRecipients: 0, activatedPeople: 0, verifiedIdentities: 0, activePatients: 0, firstMarketplaceBookings: 0, rates: { activation: null, verification: null, firstBooking: null }, suppressed: true } : { key, ...c, suppressed: false };
  });
  const total = calc(ev);
  const channelSum = (s: Stage) => rows.reduce((n, r) => n + (s === 'ELIGIBLE' ? r.uniqueEligibleRecipients : r.activatedPeople), 0);
  const prod = (s: Stage) => { const m = new Map<string, Set<string>>(); for (const e of ev.filter((x) => x.stage === s)) { (m.get(e.product) ?? m.set(e.product, new Set()).get(e.product)!).add(identityOf(e)); } return [...m.values()].reduce((n, x) => n + x.size, 0); };
  const eligChannel = prod('ELIGIBLE'), actChannel = prod('ACTIVATED');
  const unique = { eligible: total.uniqueEligibleRecipients, activated: total.activatedPeople };
  const act = ev.filter((e) => e.stage === 'ACTIVATED');
  return {
    rows, total, channelSums: { eligible: eligChannel, activated: actChannel }, unique, overlap: { eligible: eligChannel - unique.eligible, activated: actChannel - unique.activated },
    unmappedRecordShare: act.length ? distinct(act.filter((e) => !e.personKey).map(identityOf)) / distinct(act.map(identityOf)) : null,
    label: view === 'COMMERCIAL' ? 'COMMERCIAL' : 'TEST_SYNTHETIC_NOT_COMMERCIAL',
  };
}

// ───────────── attribution ─────────────
export const ATTRIBUTION_NOTE = 'First-touch credits the earliest touch inside the lag window; assist credits every other touch in the window (once per channel); conversion credits the channel of the first marketplace booking. A person is counted once per model. Touches older than the window are not credited.';
export function attribution(all: readonly AcqEvent[], w: Window, view: AcqView, lagDays = 30) {
  const ev = selectView(all, view);
  const conversions = ev.filter((e) => e.stage === 'FIRST_MARKETPLACE_BOOKING' && inW(e, w));
  const byPerson = new Map<string, AcqEvent[]>(); for (const e of ev.filter((x) => x.touch)) (byPerson.get(identityOf(e)) ?? byPerson.set(identityOf(e), []).get(identityOf(e))!).push(e);
  const firstTouch: Record<string, number> = {}, assist: Record<string, number> = {}, conversion: Record<string, number> = {}; let converted = 0, noTouch = 0;
  const seen = new Set<string>();
  for (const c of conversions.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())) {
    const id = identityOf(c); if (seen.has(id)) continue; seen.add(id); converted += 1;
    conversion[c.channel] = (conversion[c.channel] ?? 0) + 1;
    const lo = c.occurredAt.getTime() - lagDays * 86_400_000;
    const touches = (byPerson.get(id) ?? []).filter((t) => t.occurredAt.getTime() >= lo && t.occurredAt <= c.occurredAt).sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    if (!touches.length) { noTouch += 1; continue; }
    firstTouch[touches[0]!.channel] = (firstTouch[touches[0]!.channel] ?? 0) + 1;
    for (const ch of new Set(touches.slice(1).map((t) => t.channel))) assist[ch] = (assist[ch] ?? 0) + 1;
  }
  return { lagDays, converted, withoutTouchInWindow: noTouch, firstTouch, assist, conversion, note: ATTRIBUTION_NOTE };
}

// ───────────── unit costs ─────────────
export const COST_KINDS = ['MESSAGING', 'SUPPORT', 'ATTRIBUTABLE_OPEX'] as const;
export interface CostLine { kind: string; amountMinor: number; product: string; channel: string; synthetic: boolean; occurredAt: Date }
export interface UnitCost { id: string; label: string; numeratorMinor: number; denominator: number; valueMinor: number | null; reason?: string }
export function unitCosts(all: readonly AcqEvent[], costs: readonly CostLine[], w: Window, view: AcqView, product?: string): { currency: string; unitCosts: UnitCost[]; totals: Record<string, number>; note: string } {
  const f = funnel(all.filter((e) => !product || e.product === product), w, view, []);
  const lines = costs.filter((c) => (view === 'COMMERCIAL' ? !c.synthetic : c.synthetic) && c.occurredAt >= w.from && c.occurredAt < w.to && (!product || c.product === product));
  const sum = (kinds: readonly string[]) => lines.filter((l) => kinds.includes(l.kind)).reduce((n, l) => n + l.amountMinor, 0);
  const all3 = sum(COST_KINDS), msg = sum(['MESSAGING']);
  const mk = (id: string, label: string, num: number, den: number, why: string): UnitCost => den > 0 ? { id, label, numeratorMinor: num, denominator: den, valueMinor: Math.round(num / den) } : { id, label, numeratorMinor: num, denominator: 0, valueMinor: null, reason: why };
  return {
    currency: 'EGP',
    unitCosts: [
      mk('cost_per_invitation', 'Messaging cost per invitation', msg, f.total.invitations, 'no invitations in the window'),
      mk('cost_per_activation', 'All attributable cost per activated person', all3, f.total.activatedPeople, 'no activations in the window'),
      mk('cost_per_active_patient', 'All attributable cost per active patient', all3, f.total.activePatients, 'no active patients in the window'),
      mk('cost_per_first_booking', 'All attributable cost per first completed marketplace booking', all3, f.total.firstMarketplaceBookings, 'no first marketplace bookings in the window (booking lag or marketplace not open)'),
    ],
    totals: { MESSAGING: msg, SUPPORT: sum(['SUPPORT']), ATTRIBUTABLE_OPEX: sum(['ATTRIBUTABLE_OPEX']), ALL: all3 },
    note: 'Costs are those attributed to the product and window; shared overhead is not allocated. A null value means the denominator is missing, not zero cost.',
  };
}

// ───────────── retention and multi-product use (aggregate, suppressed below K) ─────────────
export function multiProductUse(all: readonly AcqEvent[], w: Window, view: AcqView) {
  const ev = selectView(all, view).filter((e) => e.stage === 'ACTIVE' && inW(e, w) && e.personKey);
  const m = new Map<string, Set<string>>(); for (const e of ev) (m.get(e.personKey!) ?? m.set(e.personKey!, new Set()).get(e.personKey!)!).add(e.product);
  const dist: Record<string, number> = {}; for (const s of m.values()) { const k = s.size >= 3 ? '3+' : String(s.size); dist[k] = (dist[k] ?? 0) + 1; }
  const out: Record<string, number | 'SUPPRESSED'> = {}; for (const [k, v] of Object.entries(dist)) out[k] = v < K_ANON ? 'SUPPRESSED' : v;
  return { activePeopleWithVerifiedMapping: m.size < K_ANON ? ('SUPPRESSED' as const) : m.size, productsPerPerson: out, note: 'Only people with a verified mapping can be counted across products; individual trails are never returned.' };
}
export function retention(all: readonly AcqEvent[], cohortMonth: Date, view: AcqView) {
  const start = new Date(Date.UTC(cohortMonth.getUTCFullYear(), cohortMonth.getUTCMonth(), 1)), next = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)), after = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 2, 1));
  const ev = selectView(all, view);
  const cohort = new Set(ev.filter((e) => e.stage === 'ACTIVATED' && e.occurredAt >= start && e.occurredAt < next).map(identityOf));
  const retained = new Set(ev.filter((e) => e.stage === 'ACTIVE' && e.occurredAt >= next && e.occurredAt < after && cohort.has(identityOf(e))).map(identityOf));
  if (cohort.size < K_ANON) return { cohortSize: 'SUPPRESSED' as const, retained: 'SUPPRESSED' as const, rate: null, note: 'Cohort below the reporting minimum' };
  return { cohortSize: cohort.size, retained: retained.size, rate: retained.size / cohort.size, note: 'Active in the month after activation; later months are not yet observable for recent cohorts (right-censored).' };
}

// ───────────── fixture ─────────────
export const FIXTURE_COUNTS: Record<Product, { eligible: number; activated: number; expectedRate: number }> = {
  CLINIC: { eligible: 10000, activated: 5500, expectedRate: 0.55 }, PHARMACY: { eligible: 30000, activated: 6000, expectedRate: 0.20 },
  LAB: { eligible: 8000, activated: 5600, expectedRate: 0.70 }, DENTAL: { eligible: 4000, activated: 2400, expectedRate: 0.60 },
  RADIOLOGY: { eligible: 3000, activated: 2100, expectedRate: 0.70 }, NURSING: { eligible: 2000, activated: 1300, expectedRate: 0.65 },
};
/** Verified people who activated in more than one product. */
export const FIXTURE_OVERLAP: readonly { products: readonly Product[]; people: number }[] = [
  { products: ['CLINIC', 'PHARMACY'], people: 1200 }, { products: ['CLINIC', 'LAB'], people: 900 }, { products: ['CLINIC', 'LAB', 'RADIOLOGY'], people: 400 },
  { products: ['PHARMACY', 'LAB'], people: 700 }, { products: ['CLINIC', 'DENTAL'], people: 300 }, { products: ['CLINIC', 'NURSING'], people: 250 },
];
export const fixtureTotals = () => {
  const channelSum = PRODUCTS.reduce((n, p) => n + FIXTURE_COUNTS[p].activated, 0);
  const eligibleSum = PRODUCTS.reduce((n, p) => n + FIXTURE_COUNTS[p].eligible, 0);
  const duplicates = FIXTURE_OVERLAP.reduce((n, g) => n + g.people * (g.products.length - 1), 0);
  return { eligibleChannelSum: eligibleSum, activatedChannelSum: channelSum, injectedDuplicateIdentities: duplicates, expectedUniqueActivated: channelSum - duplicates };
};
/** Deterministic, synthetic only. Eligible recipients are all product-local records; overlap people carry a verified person mapping in every product they activated in. */
export function buildFixture(base = new Date('2027-01-05T09:00:00Z')): AcqEvent[] {
  const out: AcqEvent[] = []; let n = 0;
  const mk = (stage: Stage, product: string, rec: string, person: string | null, channel: string, touch: Touch | null, dayOffset: number): AcqEvent => ({ eventKey: `fx-${n++}`, stage, product, facility: `fx-fac-${product}`, branch: `fx-br-${product}-1`, channel, cohort: 'TREATED', personKey: person, recordKey: rec, touch, occurredAt: new Date(base.getTime() + dayOffset * 86_400_000), synthetic: true, staff: false });
  const sharedByProduct = new Map<Product, string[]>();
  FIXTURE_OVERLAP.forEach((g, gi) => { for (let i = 0; i < g.people; i++) for (const p of g.products) (sharedByProduct.get(p) ?? sharedByProduct.set(p, []).get(p)!).push(`fx-shared-${gi}-${i}`); });
  const channels = ['SMS', 'RECEPTION_QR', 'EMAIL'];
  for (const p of PRODUCTS) {
    const c = FIXTURE_COUNTS[p]; const shared = sharedByProduct.get(p) ?? [];
    for (let i = 0; i < c.eligible; i++) {
      const rec = `${p}-rec-${i}`; const ch = channels[i % 3]!;
      out.push(mk('INVITED', p, rec, null, ch, 'FIRST_TOUCH', 0)); out.push(mk('ELIGIBLE', p, rec, null, ch, null, 0));
    }
    for (let i = 0; i < c.activated; i++) {
      const person = i < shared.length ? shared[i]! : null; const rec = `${p}-rec-${i}`;
      out.push(mk('ACTIVATED', p, rec, person, channels[i % 3]!, null, 2)); 
    }
  }
  return out;
}
