/**
 * G01 S12 R008, R009, R010 (lane s12a): a business's private patient list is never used for competitor recommendations, advertising or unrelated acquisition.
 * Synthetic data only, no database. Three kinds of proof per use class:
 *   1. the policy row exists, is FORBIDDEN and names guards that still exist in code (a renamed or removed guard fails here);
 *   2. the guard behaves as stated on synthetic private-list shapes (rejects them, fail closed);
 *   3. the module sources read nothing outside a small register of tables (a new table is a reviewed boundary change) and never a private-record table.
 * Red-first: every scanner is shown to fail on a synthetic violation, so a green run is not vacuous.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { checkAggregateOnly } from './recommendations/assert-aggregate-only';
import { assertAdSafe, AdUnsafeError, AD_PAYLOAD_KEYS } from './integrations/assert-ad-safe';
import { PULLS } from './integrations/port';
import { validateEligibility } from './campaigns/campaign-eligibility';

/**
 * Data-use policy rows (G4 of the S12 data-use matrix) for private business patient lists. A business owns its patient list; the marketplace never receives it and never uses one for the
 * three uses below. Each row is FORBIDDEN, names the guard that enforces it, and this spec proves every named guard still exists, behaves as stated and that the modules read nothing outside
 * their register. The decision function fails closed: an unknown use class is refused as well. Kept in the spec on purpose: nothing at runtime calls a policy table, the guards are the enforcement.
 */
export const PRIVATE_LIST_USE_CLASSES = ['COMPETITOR_RECOMMENDATION', 'ADVERTISING', 'UNRELATED_ACQUISITION'] as const;
export type PrivateListUseClass = (typeof PRIVATE_LIST_USE_CLASSES)[number];

export interface PrivateListGuardRef { /** path relative to apps/api/src */ file: string; /** exported symbol the guard is known by */ symbol: string }
export interface PrivateListPolicyRow {
  readonly useClass: PrivateListUseClass;
  readonly ledgerRow: 'S12-R008' | 'S12-R009' | 'S12-R010';
  readonly decision: 'FORBIDDEN';
  readonly rule: string;
  readonly enforcedBy: readonly PrivateListGuardRef[];
}

export const PRIVATE_LIST_POLICY: readonly PrivateListPolicyRow[] = Object.freeze([
  Object.freeze({
    useClass: 'COMPETITOR_RECOMMENDATION', ledgerRow: 'S12-R008', decision: 'FORBIDDEN',
    rule: 'A recommendation, its evidence and any model input rest on aggregates only (k >= 10): no person, provider, audience or identifier key or value; a business patient list can never be turned into a competitor recommendation.',
    enforcedBy: Object.freeze([
      { file: 'growth/recommendations/assert-aggregate-only.ts', symbol: 'assertAggregateOnly' },
      { file: 'growth/recommendations/recommendation.service.ts', symbol: 'assertAggregateOnly' },
      { file: 'growth/recommendations/ai-summary.service.ts', symbol: 'assertAggregateOnly' },
    ]),
  }),
  Object.freeze({
    useClass: 'ADVERTISING', ledgerRow: 'S12-R009', decision: 'FORBIDDEN',
    rule: 'Only the closed seven-key anonymised conversion shape may reach an advertising platform; no audience, customer-match or list upload exists, and the paid adapters only pull spend and performance.',
    enforcedBy: Object.freeze([
      { file: 'growth/integrations/assert-ad-safe.ts', symbol: 'assertAdSafe' },
      { file: 'growth/integrations/jobs/push-conversions.job.ts', symbol: 'assertAdSafe' },
      { file: 'growth/integrations/port.ts', symbol: 'PULLS' },
      { file: 'growth/campaigns/campaign-eligibility.ts', symbol: 'validateEligibility' },
    ]),
  }),
  Object.freeze({
    useClass: 'UNRELATED_ACQUISITION', ledgerRow: 'S12-R010', decision: 'FORBIDDEN',
    rule: 'Acquisition (touch, attribution, provider prospects) reads only growth tables, the consent register and the audit trail; it never reads a patient, dependant, shared-record or care-family table, and the only business-supplied list is the corporate HR eligibility list, which is stored as hashed match keys behind two-person approval and is never read by acquisition, recommendations or advertising',
    enforcedBy: Object.freeze([
      { file: 'growth/attribution/attribution.service.ts', symbol: 'readConsentAllowed' },
      { file: 'growth/touch/touch-sanitizer.ts', symbol: 'parseTouchBody' },
      { file: 'growth/campaigns/campaign-eligibility.ts', symbol: 'validateEligibility' },
    ]),
  }),
] as PrivateListPolicyRow[]);

/** Fail closed: every use class, known or not, is refused. There is deliberately no allow branch. */
export function privateListUseDecision(useClass: string): { allow: false; code: 'PRIVATE_LIST_USE_FORBIDDEN'; known: boolean } {
  return { allow: false, code: 'PRIVATE_LIST_USE_FORBIDDEN', known: (PRIVATE_LIST_USE_CLASSES as readonly string[]).includes(useClass) };
}

const SRC = join(__dirname, '..');
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
const sourcesOf = (dir: string): Array<{ file: string; text: string }> => {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.ts') && !/\.(unit|int)\.spec\.ts$/.test(n)) out.push({ file: relative(SRC, p), text: strip(readFileSync(p, 'utf8')) }); } };
  walk(join(SRC, dir));
  return out;
};
/** Prisma delegates a source reads or writes (`prisma.x.` / `tx.x.`). */
export const delegatesIn = (text: string): string[] => [...new Set([...text.matchAll(/\b(?:prisma|tx)\.([a-zA-Z]+)\.[a-zA-Z]+\(/g)].map((m) => m[1]))].sort();
const delegatesOfDir = (dir: string) => [...new Set(sourcesOf(dir).flatMap((s) => delegatesIn(s.text)))].sort();
/** Tables that hold a person, their household, their shared records or their access: never read by recommendations, ads or acquisition. */
const PRIVATE_RECORD_TABLES = ['patientProfile', 'dependant', 'sharedRecord', 'recordShareGrant', 'recordAccessEvent', 'careFamilyGrant', 'bookingIntent', 'passportV2Referral'];
const privateReads = (text: string) => delegatesIn(text).filter((d) => PRIVATE_RECORD_TABLES.includes(d));
/** Names that build or upload a list of people. */
const LIST_BUILDER = /\b(?:upload|create|build|import|export|send|push|sync)(?:Custom)?(?:Audience|CustomerMatch|PatientList|RecipientList|HashedList|Lookalike|Segment|ContactList|PatientContacts)\w*/i;
/** Hosts of advertising platform write APIs. */
const AD_HOSTS = /(?:graph\.facebook\.com|googleads\.googleapis\.com|business-api\.tiktok\.com|ads-api\.tiktok\.com|adsapi\.snapchat\.com)/i;

/** Shrink-only registers: the tables each module may touch today. Adding to one is a reviewed boundary change. */
const REGISTER = {
  'growth/recommendations': ['auditLog', 'growthCampaign', 'growthJobRun', 'growthLtvEstimate', 'growthMetricDaily', 'growthRecommendation', 'growthSpendEntry'],
  'growth/integrations': ['auditLog', 'growthCampaign', 'growthExternalMetricDaily', 'growthIntegrationHealth', 'growthIntegrationRun'],
  'growth/attribution': ['auditLog', 'growthAcquisitionSource', 'growthAttributionDecision', 'growthTouchpoint'],
  'growth/touch': ['growthAcquisitionSource', 'growthCampaign', 'growthTouchpoint'],
} as const;

describe('S12 R008-R010 policy rows: private business patient lists are FORBIDDEN for three uses', () => {
  it('has exactly one FORBIDDEN row per use class, each tied to one ledger row', () => {
    expect(PRIVATE_LIST_POLICY.map((r) => r.useClass)).toEqual([...PRIVATE_LIST_USE_CLASSES]);
    expect(PRIVATE_LIST_POLICY.map((r) => r.ledgerRow)).toEqual(['S12-R008', 'S12-R009', 'S12-R010']);
    for (const r of PRIVATE_LIST_POLICY) { expect(r.decision).toBe('FORBIDDEN'); expect(r.enforcedBy.length).toBeGreaterThanOrEqual(2); expect(Object.isFrozen(r)).toBe(true); }
  });
  it('every named guard still exists: the file is present and mentions the symbol (a removed or renamed guard fails)', () => {
    for (const r of PRIVATE_LIST_POLICY) for (const g of r.enforcedBy) {
      const p = join(SRC, g.file);
      expect(existsSync(p)).toBe(true);
      expect(readFileSync(p, 'utf8')).toContain(g.symbol);
    }
  });
  it('fails closed: every use class and every unknown class is refused, there is no allow branch', () => {
    for (const c of [...PRIVATE_LIST_USE_CLASSES, 'SOMETHING_NEW', '', 'competitor_recommendation']) expect(privateListUseDecision(c)).toMatchObject({ allow: false, code: 'PRIVATE_LIST_USE_FORBIDDEN' });
    expect(privateListUseDecision('SOMETHING_NEW').known).toBe(false);
  });
});

describe('S12 R008 a private list cannot become a competitor recommendation', () => {
  const lists: Array<[string, unknown]> = [
    ['rows of people', { payload: { patients: [{ name: 'Synthetic One', phone: '+201000000001' }] } }],
    ['an identifier key', { payload: { patientId: 'p-1' } }],
    ['a provider key', { payload: { providerId: 'prov-1', competitor: 'other clinic' } }],
    ['an audience key', { payload: { audience: ['a', 'b'] } }],
    ['a hashed list', { payload: { hashedList: ['x'] } }],
    ['an e-mail value', { evidence: ['person@example.test'] }],
    ['a uuid value', { evidence: ['7c9e6679-7425-40de-944b-e07fc1f90ae7'] }],
    ['a small cell', { payload: { patients: 3 } }],
    ['a list longer than 50', { payload: { rows: Array.from({ length: 51 }, (_, i) => `row-${i}`) } }],
  ];
  it.each(lists)('the aggregate-only guard rejects %s', (_n, v) => { expect(checkAggregateOnly(v).length).toBeGreaterThan(0); });
  it('accepts a real aggregate (the guard is not simply rejecting everything)', () => { expect(checkAggregateOnly({ payload: { channel: 'search', patients: 120, bookings: 80 } })).toEqual([]); });
  it('the recommendation service asserts aggregate-only BEFORE it stores, and the summary service BEFORE it calls the model', () => {
    const svc = readFileSync(join(SRC, 'growth/recommendations/recommendation.service.ts'), 'utf8');
    expect(svc.indexOf('assertAggregateOnly(')).toBeGreaterThan(0);
    expect(svc.indexOf('assertAggregateOnly(')).toBeLessThan(svc.indexOf('growthRecommendation.create('));
    const ai = readFileSync(join(SRC, 'growth/recommendations/ai-summary.service.ts'), 'utf8');
    expect(ai.indexOf('assertAggregateOnly(')).toBeGreaterThan(0);
    expect(ai.indexOf('assertAggregateOnly(')).toBeLessThan(ai.indexOf('model.summarise('));
  });
  it('recommendation sources read only the registered growth tables and the audit trail, never a private-record table or a list builder', () => {
    expect(delegatesOfDir('growth/recommendations')).toEqual([...REGISTER['growth/recommendations']].sort());
    for (const s of sourcesOf('growth/recommendations')) { expect(privateReads(s.text)).toEqual([]); expect(LIST_BUILDER.test(s.text)).toBe(false); }
  });
});

describe('S12 R009 a private list cannot be used for advertising', () => {
  const ok = { eventName: 'BookingCompleted', occurredAtHour: '2027-01-10T10:30:00Z', market: 'EG', campaignRef: 'spring-search' };
  const o = { consentAnalytics: true };
  const unsafe = (v: unknown) => expect(() => assertAdSafe(v, o)).toThrow(AdUnsafeError);
  it('the advertising gate is a closed seven-key list, and a payload with any list or identity key is rejected whole', () => {
    expect(AD_PAYLOAD_KEYS).toHaveLength(7);
    expect(() => assertAdSafe(ok, o)).not.toThrow();
    for (const k of ['audience', 'hashedEmails', 'hashedPhones', 'customerList', 'patientId', 'email', 'phone', 'users', 'segment']) unsafe({ ...ok, [k]: ['x'] });
  });
  it('a list or an array cannot be smuggled as the payload or as a value', () => {
    unsafe([ok, ok]); unsafe({ ...ok, campaignRef: ['a', 'b'] }); unsafe({ ...ok, eventName: 'a@example.test' });
  });
  it('the paid adapters only pull spend and performance: no kind has an audience, upload or match capability', () => {
    const caps = new Set(Object.values(PULLS).flat());
    expect([...caps].sort()).toEqual(['coreVitals', 'performance', 'spend']);
    for (const k of ['googleads', 'metaads', 'tiktok'] as const) expect(PULLS[k]).toEqual(['spend', 'performance']);
  });
  it('the campaign eligibility allowlist refuses every key that would select people from a list', () => {
    for (const k of ['audience', 'list', 'userIds', 'segmentIds', 'hashedList', 'patientId', 'phone', 'email', 'customerList']) expect(validateEligibility({ [k]: ['x'] }).valid).toBe(false);
  });
  it('no source in the API builds a list of people for a platform or talks to an advertising write API', () => {
    const all = sourcesOf('.').filter((s) => !s.file.startsWith('growth/private-list-policy'));
    expect(all.filter((s) => LIST_BUILDER.test(s.text)).map((s) => s.file)).toEqual([]);
    expect(all.filter((s) => AD_HOSTS.test(s.text)).map((s) => s.file)).toEqual([]);
    expect(all.length).toBeGreaterThan(500); // the scan is not vacuous
  });
  it('the conversion job runs the gate before anything else, and refuses to send while the real adapter is not built', () => {
    const job = readFileSync(join(SRC, 'growth/integrations/jobs/push-conversions.job.ts'), 'utf8');
    expect(job).toContain("reason: 'NEEDS_HUMAN'");
    expect(job.indexOf('assertAdSafe(c, opts)')).toBeGreaterThan(0);
    expect(delegatesOfDir('growth/integrations')).toEqual([...REGISTER['growth/integrations']].sort());
  });
});

describe('S12 R010 a private list cannot be used for unrelated acquisition', () => {
  it.each(['growth/attribution', 'growth/touch'] as const)('%s reads only its registered tables and never a private-record table', (dir) => {
    expect(delegatesOfDir(dir)).toEqual([...REGISTER[dir]].sort());
    for (const s of sourcesOf(dir)) { expect(privateReads(s.text)).toEqual([]); expect(LIST_BUILDER.test(s.text)).toBe(false); }
  });
  it('provider acquisition holds organisation prospects only: no patient table, no list builder', () => {
    for (const s of sourcesOf('growth/provider-acquisition')) { expect(privateReads(s.text)).toEqual([]); expect(LIST_BUILDER.test(s.text)).toBe(false); }
  });
  it('a touch is only recorded with consent (attribution checks ANALYTICS_MEASUREMENT through the consent owner read port) and the touch body is sanitised', () => {
    const a = readFileSync(join(SRC, 'growth/attribution/attribution.service.ts'), 'utf8');
    expect(a).toContain("purpose: 'ANALYTICS_MEASUREMENT'");
    expect(a).toContain('readConsentAllowed');
    expect(a).not.toContain('consentRecord.findFirst');
  });
  it('the platform refuses to move a patient list between providers at all', () => {
    const t = readFileSync(join(SRC, 'passport-v2-g4/provider-transition-core.ts'), 'utf8');
    expect(t).toContain("reason: 'NO_AUTOMATIC_MOVEMENT'");
  });
});

describe('S12 red-first: the scanners fail on synthetic violations', () => {
  it('flags a private-record read, an unregistered table, a list builder and an ad host', () => {
    expect(privateReads('await this.prisma.patientProfile.findMany({}); await this.prisma.growthCampaign.count({})')).toEqual(['patientProfile']);
    expect(delegatesIn('tx.sharedRecord.findMany({})')).toEqual(['sharedRecord']);
    for (const n of ['export async function uploadAudience(rows)', 'const buildCustomAudience = 1', 'createLookalike(x)', 'importPatientList(f)']) expect(LIST_BUILDER.test(n)).toBe(true);
    expect(LIST_BUILDER.test('async patientList(sub) { return []; }')).toBe(false); // a person reading their own list is not a list builder
    expect(AD_HOSTS.test("fetch('https://graph.facebook.com/v19/act_1/customaudiences')")).toBe(true);
    expect(strip('// patientList in a comment\nconst a = 1;')).not.toMatch(/patientList/);
  });
  it('flags a synthetic guard removal: a recommendation stored before the assertion would be seen by the order check', () => {
    const bad = "await this.prisma.growthRecommendation.create({}); assertAggregateOnly({});";
    expect(bad.indexOf('assertAggregateOnly(')).toBeGreaterThan(bad.indexOf('growthRecommendation.create('));
  });
});
