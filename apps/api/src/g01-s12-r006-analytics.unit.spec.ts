/**
 * G01 S12 R006 (lane W416), Marketplace half: Marketplace analytics ingest only a closed, classified set of data. Synthetic data only, no database, no network.
 * The Clinic half (closed set of production files that reach Kiorly) is Clinic PR 621. A new ingest path, a new table, a new route, a new key read from an event or a new
 * network call in the analytics code fails here until a reviewer classifies it (a reviewed boundary change). Every scanner has a red-first self-test.
 *
 *  1. inbound Clinic events: the set of event types any zone registers a handler for is closed and classified; the growth/analytics zone registers no clinical relay type;
 *  2. the keys each analytics-side event ingest reads are closed per file and none names a person's identity, contact or clinical content;
 *  3. the tables the analytics modules read and write are closed per module (reads of people-adjacent tables are field-limited);
 *  4. the HTTP routes that accept data into analytics are closed, and the analytics code makes no network call (no egress);
 *  5. seeded behaviour: both client ingest endpoints and the server-fact guard refuse a synthetic matrix of private keys and private values; the allow-lists are pinned.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { GROWTH_CLIENT_EVENT_NAMES, GROWTH_EVENT_NAMES } from '@kiorly/contracts';
import { ALLOWED_PROPS, AnalyticsService, CLIENT_EVENTS } from './analytics/analytics.service';
import { GROWTH_EVENT_PROP_KEYS, GROWTH_PROP_MAX, guardEventProps, parseEventsBody } from './growth/events/growth-phi-guard';

const SRC = __dirname;
/** Prisma delegate names (a model `FooBar` is `fooBar`): a call counts as a table access only when its owner is a model. */
const DELEGATES = new Set([...readFileSync(join(SRC, '../prisma/schema.prisma'), 'utf8').matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1][0].toLowerCase() + m[1].slice(1)));
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
type Src = { file: string; text: string };
const sourcesOf = (dir: string): Src[] => {
  const out: Src[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.ts') && !/\.(unit|int)\.spec\.ts$/.test(n)) out.push({ file: relative(SRC, p), text: strip(readFileSync(p, 'utf8')) }); } };
  walk(join(SRC, dir));
  return out.sort((a, b) => a.file.localeCompare(b.file));
};
const read = (file: string) => strip(readFileSync(join(SRC, file), 'utf8'));

/** The analytics modules: client event ingest, the growth analytics and metric rollups, funnel events, cohorts, attribution models, the cross-product continuity consumer. */
const ANALYTICS_DIRS = ['analytics', 'growth/analytics', 'growth/events', 'growth-metrics', 'growth/cohorts', 'growth/attribution-models', 'growth/cross-product'] as const;

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// 1. inbound Clinic events
// ---------------------------------------------------------------------------------------------------------------------------------------------------------
/** `registry.on(...)` and `registry.observe(...)` registrations: `file:TYPE` per type (string or array literal first argument). */
export function registrations(files: Src[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    for (const m of f.text.matchAll(/\b(?:registry|routes)\.(?:on|observe)\(\s*(\[[^\]]*\]|'[^']*'|"[^"]*")/g)) {
      for (const t of m[1].matchAll(/['"]([^'"]+)['"]/g)) out.push(`${f.file}:${t[1]}`);
    }
  }
  return out.sort();
}
type InboundClass = 'GROWTH_REFERENCE' | 'PUBLIC_CONTENT_TRIGGER' | 'REVIEWS' | 'CONSENTED_RELAY';
/** Every inbound event type a zone handles, with what it is for. GROWTH_REFERENCE and PUBLIC_CONTENT_TRIGGER are the only classes the growth/analytics zone may register. */
export const INBOUND_REGISTER: ReadonlyArray<{ file: string; types: readonly string[]; cls: InboundClass }> = [
  { file: 'growth/growth-webhook.routes.ts', types: ['ReferralLinkCreated', 'ReferralLinkRevoked'], cls: 'GROWTH_REFERENCE' },
  { file: 'growth/corporate/corporate-webhook.routes.ts', types: ['CorporateLeadReferred'], cls: 'GROWTH_REFERENCE' },
  { file: 'growth/promotions/promotion-webhook.routes.ts', types: ['PROVIDER_PROMOTION_UPDATED', 'SponsoredDiscountReserved', 'SponsoredDiscountDebited', 'SponsoredDiscountReleased', 'SponsoredDiscountReversed'], cls: 'GROWTH_REFERENCE' },
  { file: 'growth/seo-automation/seo-webhook.routes.ts', types: ['PROVIDER_PROFILE_UPDATED', 'LISTING_STATUS_CHANGED'], cls: 'PUBLIC_CONTENT_TRIGGER' },
  { file: 'public-site/public-site-webhook.routes.ts', types: ['PROVIDER_PROFILE_UPDATED', 'LISTING_STATUS_CHANGED'], cls: 'PUBLIC_CONTENT_TRIGGER' },
  { file: 'trust/trust-webhook.routes.ts', types: ['REVIEW_INVITATION_ELIGIBLE', 'REVIEW_REPLY_POSTED'], cls: 'REVIEWS' },
  { file: 'records/records-webhook.routes.ts', types: ['VISIT_SUMMARY_SHARED', 'PRESCRIPTION_SHARED', 'RECORD_SHARE_REVOKED'], cls: 'CONSENTED_RELAY' },
  { file: 'continuity/continuity-webhook.routes.ts', types: ['ResultReviewed', 'RecallInstructionIssued'], cls: 'CONSENTED_RELAY' },
  { file: 'rx-relay/rx-relay-webhook.routes.ts', types: ['PrescriptionIssued', 'PrescriptionCancelled', 'PrescriptionSuperseded', 'PrescriptionClarificationRequested', 'PrescriptionClarificationAnswered'], cls: 'CONSENTED_RELAY' },
  { file: 'diagnostics/diagnostics-webhook.routes.ts', types: ['LabStructuredResultsShared', 'LabReportRevoked', 'LabReportCorrected'], cls: 'CONSENTED_RELAY' },
];
const registerLines = () => INBOUND_REGISTER.flatMap((r) => r.types.map((t) => `${r.file}:${t}`)).sort();

describe('S12-R006 (Marketplace) the inbound Clinic event set is closed and classified', () => {
  const all = (() => { const out: Src[] = []; const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/-webhook\.routes\.ts$/.test(n)) out.push({ file: relative(SRC, p), text: strip(readFileSync(p, 'utf8')) }); } }; walk(SRC); return out; })();

  it('every registered inbound event type is in the classified register, and the register holds nothing that is not registered', () => {
    expect(registrations(all)).toEqual(registerLines());
  });
  it('the growth and analytics zone registers only growth-reference and public-content-trigger types, never a clinical relay type', () => {
    const growthFiles = new Set(registrations(all).map((l) => l.split(':')[0]).filter((f) => f.startsWith('growth/') || f.startsWith('analytics/') || f.startsWith('growth-metrics/')));
    expect(growthFiles.size).toBeGreaterThanOrEqual(3);
    for (const f of growthFiles) expect({ f, cls: INBOUND_REGISTER.find((r) => r.file === f)?.cls }).toEqual({ f, cls: expect.stringMatching(/^(GROWTH_REFERENCE|PUBLIC_CONTENT_TRIGGER)$/) });
  });
  it('red-first: a new inbound type, or a clinical type registered by growth code, is reported', () => {
    const synth: Src[] = [{ file: 'growth/new/new-webhook.routes.ts', text: "registry.on(['ResultReviewed', 'BrandNewEvent'], async () => 'APPLIED'); registry.observe('X_CHANGED', 'after', () => undefined);" }];
    expect(registrations(synth)).toEqual(['growth/new/new-webhook.routes.ts:BrandNewEvent', 'growth/new/new-webhook.routes.ts:ResultReviewed', 'growth/new/new-webhook.routes.ts:X_CHANGED']);
    expect(registrations(synth).some((l) => !registerLines().includes(l))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// 2. keys read from an inbound event by the analytics-side ingests
// ---------------------------------------------------------------------------------------------------------------------------------------------------------
/** `d.x`, `data.x`, `payload.x` reads of one source: the event keys it consumes. */
export const readKeys = (text: string): string[] => [...new Set([...text.matchAll(/\b(?:d|data|payload|input|ev)\.([a-zA-Z]+)\b/g)].map((m) => m[1]))].sort();
/** Keys that identify a person, give a contact or carry clinical or financial content. */
export const SENSITIVE_KEY = /^(?:items|soap|notes?|summary|payloadEnc|diagnos\w*|symptom\w*|medic\w*|prescri\w*|allerg\w*|phone|mobile|email|address|dob|birth\w*|national\w*|passport\w*|patientName|firstName|lastName|fullName)$/i;
/** Per ingest file: the event keys it may read, and why each is not a person or a clinical content. Opaque references only. */
export const INGEST_KEYS: Record<string, { keys: readonly string[]; kind: string; benign?: readonly string[] }> = {
  'growth/links/link-registry.service.ts': { keys: ['items', 'linkCode', 'nextCursor', 'orgRef', 'product', 'revokedAt', 'tenantId'], kind: 'referral link code to organisation reference', benign: ['items'] /* `items` is the page of link rows the registry returns, not a list of people */ },
  'growth/corporate/b2b-referral.service.ts': { keys: ['companyName', 'contactRef', 'orgRef', 'referralId', 'sizeBucket', 'tenantId'], kind: 'business lead: company name is a business, contact is an opaque reference' },
  'growth/promotions/sponsored-discount.service.ts': { keys: ['reservationRef'], kind: 'budget ledger reference' },
  'growth/analytics/revenue.service.ts': { keys: ['amount', 'appointmentId', 'chargeId', 'currency', 'origin', 'status'], kind: 'commission charge facts only (no booking value, no patient)' },
  'growth/cross-product/continuity.consumer.ts': { keys: ['appointmentId', 'clinicId', 'encounterId', 'orderId', 'orderedAt', 'originEdition', 'patientId', 'patientRef', 'signedAt', 'suggestedAt'], kind: 'opaque ids and times; patientId/patientRef only resolve a linked account, never stored' },
};

describe('S12-R006 (Marketplace) the keys the analytics ingests read from Clinic events are closed per file', () => {
  it('each ingest file reads exactly its registered keys', () => {
    for (const [file, e] of Object.entries(INGEST_KEYS)) expect({ file, keys: readKeys(read(file)) }).toEqual({ file, keys: [...e.keys].sort() });
  });
  it('no registered key names a person, a contact or clinical content', () => {
    for (const [file, e] of Object.entries(INGEST_KEYS)) expect({ file, bad: e.keys.filter((k) => SENSITIVE_KEY.test(k) && !(e.benign ?? []).includes(k)) }).toEqual({ file, bad: [] });
  });
  it('red-first: a new key read, and a sensitive key, are reported', () => {
    expect(readKeys('const a = d.clinicId; const b = d.diagnosis; const c = data.phone')).toEqual(['clinicId', 'diagnosis', 'phone']);
    expect(['clinicId', 'diagnosis', 'phone', 'items'].filter((k) => SENSITIVE_KEY.test(k))).toEqual(['diagnosis', 'phone', 'items']);
    expect(readKeys('const a = d.clinicId;').filter((k) => !['appointmentId', 'clinicId'].includes(k))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// 3. tables
// ---------------------------------------------------------------------------------------------------------------------------------------------------------
const WRITE = /^(?:create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)$/;
/** Tables a module reads only, and tables it writes (`prisma.x.op(`, `tx.x.op(`, `db.x.op(`). */
export function tableAccess(files: Src[]): { read: string[]; write: string[] } {
  const r = new Set<string>(); const w = new Set<string>();
  for (const f of files) for (const m of f.text.matchAll(/(?:\b(?:prisma|tx|db)|\((?:this\.)?(?:prisma|tx|db)(?:\s+as\s+[\w<>, ]+)?\))\s*\.([a-zA-Z]+)\.([a-zA-Z]+)\(/g)) if (DELEGATES.has(m[1])) (WRITE.test(m[2]) ? w : r).add(m[1]); // a cast `(this.prisma as any).x.` counts too
  return { read: [...r].filter((t) => !w.has(t)).sort(), write: [...w].sort() };
}
/** Closed per module. Everything is a growth table, the audit trail, the consent register, the reward ledger or one of the three people-adjacent reads below. */
export const TABLE_REGISTER: Record<(typeof ANALYTICS_DIRS)[number], { read: readonly string[]; write: readonly string[] }> = {
  analytics: { read: [], write: ['analyticsEvent'] },
  'growth/analytics': { read: ['growthCampaign', 'growthEvent', 'growthExternalMetricDaily', 'growthIntegrationRun', 'rewardLedgerEntry'], write: ['auditLog', 'growthMetricDaily', 'growthRevenueFact', 'growthSpendEntry', 'partnerIntakeNonce'] },
  'growth/events': { read: [], write: ['growthEvent'] },
  'growth-metrics': { read: [], write: ['growthMetricEvent'] },
  'growth/cohorts': { read: ['growthAttributionDecision', 'growthCampaign', 'growthEvent', 'growthRevenueFact', 'growthSpendEntry', 'growthTouchpoint', 'patientProfile', 'rewardLedgerEntry'], write: ['growthCohortMonthly', 'growthJobRun', 'growthLtvEstimate'] },
  'growth/attribution-models': { read: ['auditLog', 'consentRecord', 'growthCampaign', 'growthEvent', 'growthExperiment', 'growthExperimentDaily', 'growthRevenueFact', 'growthTouchpoint'], write: ['growthAttributionModelResult', 'growthJobRun', 'growthPathSnapshot'] },
  'growth/cross-product': { read: ['sharedRecord'], write: ['crossProductContinuity', 'crossProductEntryPoint'] },
};
/** The people-adjacent reads, each limited to these fields (no contact, no content): checked on every call. */
export const FIELD_LIMITED_READS: Record<string, readonly string[]> = {
  patientProfile: ['id', 'sub', 'createdAt', 'preferredLocale'],
  sharedRecord: ['id', 'sourceRef', 'clinicId', 'signedAt', 'createdAt'],
};
/** For one source: each call on a limited table and the keys inside its `select: { ... }` (null when the call has no select). */
export function limitedReads(text: string, tables = Object.keys(FIELD_LIMITED_READS)): Array<{ table: string; select: string[] | null }> {
  const out: Array<{ table: string; select: string[] | null }> = [];
  for (const t of tables) for (const m of text.matchAll(new RegExp(`(?:\\b(?:prisma|tx|db)|\\((?:this\\.)?(?:prisma|tx|db)(?:\\s+as\\s+[\\w<>, ]+)?\\))\\s*\\.${t}\\.(?:find\\w+|count|groupBy|aggregate)\\(`, 'g'))) {
    let depth = 1; let i = m.index! + m[0].length;
    while (i < text.length && depth > 0) { const c = text[i++]; if (c === '(') depth += 1; else if (c === ')') depth -= 1; }
    const call = text.slice(m.index!, i);
    const sel = call.match(/\bselect:\s*\{([^}]*)\}/);
    out.push({ table: t, select: sel ? [...sel[1].matchAll(/(\w+)\s*:\s*true/g)].map((x) => x[1]).sort() : null });
  }
  return out;
}

describe('S12-R006 (Marketplace) the tables the analytics modules touch are closed per module', () => {
  it('each analytics module reads and writes exactly its registered tables', () => {
    for (const d of ANALYTICS_DIRS) {
      const files = sourcesOf(d);
      expect(files.length).toBeGreaterThan(2);
      expect({ d, ...tableAccess(files) }).toEqual({ d, read: [...TABLE_REGISTER[d].read].sort(), write: [...TABLE_REGISTER[d].write].sort() });
    }
  });
  it('no analytics module touches a Clinic-owned clinical store, a person record other than the three registered reads, a dependant, a household grant or a booking', () => {
    const FORBIDDEN = ['dependant', 'sharedRecordGrant', 'recordShareGrant', 'recordAccessEvent', 'careFamilyGrant', 'bookingIntent', 'bookingEvent', 'kiorlyPatientLink', 'encounter', 'diagnosis', 'prescriptionSnapshot', 'visitRecord', 'appointment'];
    for (const d of ANALYTICS_DIRS) { const a = tableAccess(sourcesOf(d)); expect({ d, hit: [...a.read, ...a.write].filter((t) => FORBIDDEN.includes(t)) }).toEqual({ d, hit: [] }); }
  });
  it('every read of patientProfile or sharedRecord in an analytics module selects only the registered fields', () => {
    const calls = ANALYTICS_DIRS.flatMap((d) => sourcesOf(d).flatMap((s) => limitedReads(s.text).map((c) => ({ file: s.file, ...c }))));
    expect(calls.length).toBeGreaterThanOrEqual(4); // 5 before P12-11a: the cohort language read (R14) now goes through ZoneReads; the scan must still find the remaining direct reads, never an empty list
    for (const c of calls) expect({ file: c.file, table: c.table, ok: c.select !== null && c.select.every((k) => FIELD_LIMITED_READS[c.table].includes(k)) }).toEqual({ file: c.file, table: c.table, ok: true });
  });
  it('red-first: a new table, a write to a read-only table, a wide read and an unselected read are reported', () => {
    expect(tableAccess([{ file: 'x.ts', text: 'this.prisma.growthEvent.findMany({}); tx.growthRevenueFact.create({}); this.prisma.bookingIntent.count({})' }])).toEqual({ read: ['bookingIntent', 'growthEvent'], write: ['growthRevenueFact'] });
    expect(limitedReads("await this.prisma.patientProfile.findMany({ where: { market }, select: { sub: true, phone: true } })")).toEqual([{ table: 'patientProfile', select: ['phone', 'sub'] }]);
    expect(limitedReads("await this.prisma.sharedRecord.findFirst({ where: { id } })")).toEqual([{ table: 'sharedRecord', select: null }]);
    expect(['phone', 'sub'].every((k) => FIELD_LIMITED_READS.patientProfile.includes(k))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// 4. routes and egress
// ---------------------------------------------------------------------------------------------------------------------------------------------------------
/** Data-accepting routes of a controller: `METHOD base/path`. */
export function writeRoutes(file: string, text: string): string[] {
  const out: string[] = [];
  // split at each @Controller so a file holding two controllers (ops and provider) keeps each route under its own base
  for (const p of text.split(/(?=@Controller\()/).filter((x) => x.startsWith('@Controller('))) {
    const base = p.match(/^@Controller\(\s*'([^']*)'/)?.[1] ?? '';
    for (const m of p.matchAll(/@(Post|Put|Patch|Delete)\(\s*(?:'([^']*)')?\s*\)/g)) out.push(`${m[1].toUpperCase()} ${base}${m[2] ? `/${m[2]}` : ''}`);
  }
  return out.map((r) => `${file}: ${r}`).sort();
}
/** Network calls: none are allowed in the analytics code. */
export const NETWORK = /\b(?:fetch|axios|got)\s*\(|\bhttps?\.(?:request|get)\s*\(|\bnew\s+(?:WebSocket|XMLHttpRequest)\b|from\s+['"](?:axios|undici|node-fetch|got|node:https?|https?)['"]|\bHttpService\b/;
/** The only routes through which data enters the analytics tables from outside. Public ones carry only closed, whitelisted events. */
export const ROUTE_REGISTER = [
  'analytics/analytics.controller.ts: POST analytics/events',
  'growth/analytics/growth-analytics.controller.ts: POST ops/growth-analytics/rollup',
  'growth/analytics/growth-analytics.controller.ts: POST ops/growth-analytics/spend',
  'growth/analytics/growth-analytics.controller.ts: POST ops/growth-analytics/spend/:id/approve',
  'growth/analytics/growth-analytics.controller.ts: POST ops/growth-analytics/spend/:id/reject',
  'growth/events/growth-events.controller.ts: POST growth/v1/events',
  'growth/attribution-models/attribution-models.controller.ts: POST admin/growth/attribution-models/rollup',
  'growth/cohorts/cohorts.controller.ts: POST admin/growth/cohorts/rollup',
  'growth/cross-product/cross-product.controller.ts: POST growth/v1/continuity/cards/:id/dismiss',
  'growth/cross-product/cross-product.controller.ts: PUT growth/v1/continuity/consent',
].sort();

describe('S12-R006 (Marketplace) the routes that accept data into analytics are closed and the analytics code has no egress', () => {
  it('the data-accepting routes of the analytics modules are exactly the registered ones', () => {
    const found = ANALYTICS_DIRS.flatMap((d) => sourcesOf(d).filter((s) => /\.controller\.ts$/.test(s.file)).flatMap((s) => writeRoutes(s.file, s.text))).sort();
    expect(found).toEqual(ROUTE_REGISTER);
  });
  it('no analytics module makes a network call', () => {
    const hits = ANALYTICS_DIRS.flatMap((d) => sourcesOf(d).filter((s) => NETWORK.test(s.text)).map((s) => s.file));
    expect(hits).toEqual([]);
  });
  it('red-first: a new route and a network call are reported', () => {
    expect(writeRoutes('x.controller.ts', "@Controller('a') export class C { @Post('b') x() {} @Get('c') y() {} @Delete() z() {} }")).toEqual(['x.controller.ts: DELETE a', 'x.controller.ts: POST a/b']);
    expect(writeRoutes('x.controller.ts', "@Controller('a') class A { @Post('p') x() {} } @Controller('b') class B { @Put('q') y() {} }")).toEqual(['x.controller.ts: POST a/p', 'x.controller.ts: PUT b/q']);
    for (const t of ["await fetch('https://x.test')", "import axios from 'axios'", 'https.request(opts)', 'constructor(private readonly http: HttpService) {}']) expect(NETWORK.test(t)).toBe(true);
    expect(NETWORK.test('this.prisma.growthEvent.findMany({})')).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// 5. seeded behaviour of the ingest endpoints
// ---------------------------------------------------------------------------------------------------------------------------------------------------------
describe('S12-R006 (Marketplace) the ingest endpoints refuse private data and their allow-lists are pinned', () => {
  const svc = new AnalyticsService({} as never);
  const PRIVATE_KEYS = ['patientName', 'patientId', 'sub', 'phone', 'email', 'nationalId', 'diagnosis', 'symptoms', 'notes', 'address', 'dob', 'insurance', 'prescription', 'clinicId', 'bookingId'];
  // the first group is refused by the shape rules; the second has a token-like shape that only the personal-data detector refuses (an identity number, a phone without a plus sign, a birth date)
  const PRIVATE_VALUES = ['+201000000001', 'synthetic.person@example.test', 'Synthetic Person', '12 Synthetic Street, Cairo', 'synthetic diagnosis text', '29001011234567', '01000000001', '201000000001', '1990-01-01'];

  it('pins the allow-lists (a widened list is a reviewed change)', () => {
    expect([...CLIENT_EVENTS]).toEqual(['search_started', 'results_viewed', 'slot_viewed', 'booking_started', 'booking_failed', 'review_submitted', 'waitlist_joined', 'vault_opened', 'whatsapp_link_clicked', 'home_search_started', 'home_out_of_coverage', 'safety_card_viewed', 'family_share_started']);
    expect([...ALLOWED_PROPS]).toEqual(['specialtyCode', 'providerId', 'market', 'code', 'district', 'careType', 'serviceLocation']);
    expect([...GROWTH_EVENT_PROP_KEYS]).toEqual(['surface', 'platform', 'locale', 'step', 'variant', 'position', 'count', 'bucket', 'reason', 'sourceKind', 'market', 'appVersion', 'widgetId']);
    expect(GROWTH_PROP_MAX).toBe(8);
    expect([...GROWTH_CLIENT_EVENT_NAMES]).toEqual(['PageViewed', 'SearchStarted', 'ResultsViewed', 'ProviderViewed', 'AppInstalled', 'WidgetLoaded', 'WidgetBookingStarted', 'WhatsAppConversationStarted', 'ConsentGranted']);
    expect([...GROWTH_EVENT_NAMES]).toEqual([...GROWTH_CLIENT_EVENT_NAMES.slice(0, 4), 'SlotSelected', 'BookingInitiated', 'BookingConfirmed', 'BookingAttended', 'BookingCancelled', ...GROWTH_CLIENT_EVENT_NAMES.slice(4, 5), 'PatientRegistered', ...GROWTH_CLIENT_EVENT_NAMES.slice(5)]);
    expect(new Set([...CLIENT_EVENTS, ...GROWTH_EVENT_PROP_KEYS].filter((k) => /name|phone|email|national|diagnos|symptom|note|address|dob|sub$|patient/i.test(k)))).toEqual(new Set());
  });
  it('the app event endpoint refuses every private key and every private value placed under an allowed key', () => {
    for (const k of PRIVATE_KEYS) expect(() => svc.validate({ name: 'search_started', props: { [k]: 'x1' } })).toThrow();
    for (const k of ALLOWED_PROPS) for (const v of PRIVATE_VALUES) expect({ k, v, rejected: (() => { try { svc.validate({ name: 'search_started', props: { [k]: v } }); return false; } catch { return true; } })() }).toEqual({ k, v, rejected: true });
    expect(() => svc.validate({ name: 'a_name_nobody_listed', props: {} })).toThrow();
    expect(svc.validate({ name: 'search_started', props: { market: 'EG', careType: 'DOCTORS' } })).toEqual({ name: 'search_started', market: 'EG', careType: 'DOCTORS' });
  });
  it('the funnel event endpoint and the server-fact guard refuse every private key, value and field', () => {
    for (const k of PRIVATE_KEYS) expect(() => guardEventProps({ [k]: 'x1' })).toThrow();
    for (const k of GROWTH_EVENT_PROP_KEYS) for (const v of PRIVATE_VALUES) expect({ k, v, rejected: (() => { try { guardEventProps({ [k]: v }); return false; } catch { return true; } })() }).toEqual({ k, v, rejected: true });
    // a key that names identity or health data is refused as PHI (a different, louder answer than an unknown key)
    for (const k of ['patientName', 'patientId', 'sub', 'phone', 'email', 'nationalId', 'diagnosis', 'symptoms', 'notes', 'address', 'prescription', 'clinicId', 'bookingId']) expect(() => guardEventProps({ [k]: 'x1' })).toThrow(/names data that never enters the visitor stream/);
    for (const k of ['patientName', 'phone', 'sub', 'diagnosis', 'bookingId', 'clinicId']) expect(() => parseEventsBody({ events: [{ name: 'PageViewed', [k]: 'x1' }] })).toThrow();
    expect(() => parseEventsBody({ events: [{ name: 'BookingConfirmed' }] })).toThrow(); // a server fact cannot be reported by a client
    expect(parseEventsBody({ events: [{ name: 'PageViewed', props: { surface: 'home', platform: 'web' } }] })).toHaveLength(1);
  });
  it('red-first: the matrix is not vacuous (a clean event passes, a private one fails, through the same calls)', () => {
    expect(() => svc.validate({ name: 'search_started', props: { market: 'EG' } })).not.toThrow();
    expect(() => svc.validate({ name: 'search_started', props: { phone: '+201000000001' } })).toThrow();
    expect(() => guardEventProps({ surface: 'home' })).not.toThrow();
    expect(() => guardEventProps({ surface: '+201000000001' })).toThrow();
  });
});
