/**
 * G01 lane marketplace-boundary (S12): campaign audiences enforce the boundary. Synthetic data only, no database.
 *
 * A campaign is a plan over growth tables and a non-clinical eligibility allowlist. The guard is structural: no campaign source file reads a table that
 * holds patients, providers, bookings, consent or records, no file exposes an audience or recipient list, and the facts a delivery path evaluates for ONE
 * person carry no identifier or clinical field. Red-first: the scanner is shown to fail on synthetic violations.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isEligible, validateEligibility, type EligibilityFacts } from './campaign-eligibility';

const DIR = __dirname;
const sources = () => readdirSync(DIR).filter((f) => f.endsWith('.ts') && !/\.(unit|int)\.spec\.ts$/.test(f)).map((f) => ({ file: f, text: readFileSync(join(DIR, f), 'utf8') }));

/** Prisma delegates a source reads or writes (`this.prisma.x.` / `prisma.x.` / `tx.x.`). */
export const delegatesIn = (text: string): string[] => [...new Set([...text.matchAll(/\b(?:prisma|tx)\.([a-zA-Z]+)\.[a-zA-Z]+\(/g)].map((m) => m[1]))].sort();
/** The growth tables plus the audit trail: the only tables a campaign may touch. Adding to this list is a reviewed boundary change. */
export const ALLOWED_NON_GROWTH = ['auditLog'];
export const foreignDelegates = (text: string): string[] => delegatesIn(text).filter((d) => !d.startsWith('growth') && !ALLOWED_NON_GROWTH.includes(d));
const AUDIENCE_NAME = /(?:audience|recipientList|patientList|buildSegment|lookalike)/i;

describe('S12 campaign audiences enforce the boundary', () => {
  it('no campaign source reads or writes a table outside the growth tables', () => {
    const found = sources().flatMap((s) => foreignDelegates(s.text).map((d) => `${s.file}:${d}`));
    expect(found).toEqual([]);
  });
  it('no campaign source defines or exports an audience, recipient list or look-alike builder', () => {
    const found = sources().filter((s) => AUDIENCE_NAME.test(s.text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))).map((s) => s.file);
    expect(found).toEqual([]);
  });
  it('the campaign sources are present (the scan is not vacuous)', () => {
    const files = sources().map((s) => s.file);
    expect(files).toEqual(expect.arrayContaining(['campaign.service.ts', 'campaign-eligibility.ts', 'campaign-report.service.ts']));
    expect(sources().reduce((n, s) => n + delegatesIn(s.text).length, 0)).toBeGreaterThan(8);
  });
  it('red-first: the scanners report a synthetic patient-table read and a synthetic audience export', () => {
    expect(foreignDelegates('const p = await this.prisma.patientProfile.findMany({}); await this.prisma.growthCampaign.findMany({})')).toEqual(['patientProfile']);
    expect(foreignDelegates('tx.bookingIntent.count({})')).toEqual(['bookingIntent']);
    expect(AUDIENCE_NAME.test('export function buildCustomAudience(rows)')).toBe(true);
  });
  it('the allowlist refuses every identifier and clinical key, so a rule can never select people by who they are', () => {
    for (const k of ['sub', 'patientId', 'phone', 'email', 'nationalId', 'providerId', 'clinicId', 'specialty', 'diagnosis', 'medication', 'visitReason', 'consent', 'audience', 'segmentIds', 'userIds', 'list']) {
      expect(validateEligibility({ [k]: ['x'] }).valid).toBe(false);
    }
  });
  it('the per-person facts hold no identifier: a fact outside the closed set changes nothing about eligibility', () => {
    const facts = { market: 'EG', city: 'Cairo', sub: 'user-1', phone: '+200000000', email: 'a@example.test', patientId: 'p1' } as unknown as EligibilityFacts;
    const plain: EligibilityFacts = { market: 'EG', city: 'Cairo' };
    const now = new Date('2027-01-10T10:00:00Z');
    for (const rule of [{}, { cities: ['Cairo'] }, { cities: ['Giza'] }, { markets: ['SA'] }]) expect(isEligible(rule, facts, now)).toBe(isEligible(rule, plain, now));
  });
});
