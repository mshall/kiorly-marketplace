import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * AH-C2 P12-11a (shrink only): the Marketplace files whose PatientProfile reads were converted to ZoneReads must hold 0 direct delegate uses and 0 raw SQL on the table.
 * The BLOCKED list is every Marketplace file that still reads the table directly after this change: each needs an op that is not merged (bc PR 210, P12-11b-mp) or a class F decision (P12-11c);
 * it may only shrink. A new direct use anywhere else fails the T2-style scan below.
 */
const SRC = join(__dirname);
const read = (f: string) => readFileSync(join(SRC, f), 'utf8');
const CONVERTED = [
  'common/patient-market-signal.ts', 'continuity/recall.service.ts', 'diagnostics/diagnostics.service.ts', 'diagnostics/lab-identity.service.ts', 'diagnostics/lab-orders.service.ts',
  'diagnostics/wallet.service.ts', 'records/records.service.ts', 'growth/fraud/calibration.job.ts', 'passport-v3-g3/app-control.service.ts',
];
const BLOCKED_ON_PR_210_OR_CLASS_F = [
  'channels/whatsapp-booking.service.ts', 'continuity/continuity.service.ts', 'feedback/feedback.controller.ts', 'growth/automation/automation-triggers.service.ts', 'growth/cohorts/cohort-data.service.ts', 
  'growth/lifecycle/lifecycle-state.service.ts', 'growth/lifecycle/lifecycle-triggers.service.ts', 'growth/referral/referral-qualification.service.ts', 'medical-travel/coordination.service.ts',
  'medical-travel/inquiry.service.ts',
];
const DIRECT = /\.patientProfile\b|"PatientProfile"/;

describe('P12-11a converted PatientProfile sites', () => {
  it.each(CONVERTED)('%s has no direct PatientProfile delegate or raw SQL', (f) => {
    expect(read(f)).not.toMatch(DIRECT);
  });
  it('app-control holds no direct PatientProfile read: market through ZoneReads and R26 identity through N1 profileFacts (Q-534 S3d)', () => {
    const src = read('passport-v3-g3/app-control.service.ts');
    expect(src).not.toMatch(/\.patientProfile\b/);
    expect(src).toMatch(/profiles\.marketOf\(/);
    expect(src).toMatch(/profileOps\.profileFacts\(/);
  });
  it('cohort-data keeps exactly one direct read (R15 `createdAt` keyset scan, blocked on N6 and class F `createdAt`); the language read (R14) is converted', () => {
    const src = read('growth/cohorts/cohort-data.service.ts');
    expect(src.match(/\.patientProfile\b/g)?.length).toBe(1);
    expect(src).toMatch(/profiles\.localesOf\(/);
  });
  it('the profileBySub reads at send-gate (decision row + evaluate via N1/N7) and records are converted; the others stay blocked', () => {
    expect(read('records/records.service.ts')).not.toMatch(/profileBySub/);
    const gate = read('growth/lifecycle/send-gate.service.ts');
    expect(gate).not.toMatch(/profileBySub/);
    expect(gate).toMatch(/profiles\.marketOf\(/);
    expect(gate).toMatch(/profileOps\.profileFacts\(/);
    expect(gate).toMatch(/profileOps\.contactChannels\(/);
  });
  it('the blocked list is exactly the set of other files that still use the delegate (T2-style scan, shrink only)', () => {
    const walk = (d: string): string[] => readdirSync(join(SRC, d)).flatMap((n) => { const rel = d ? `${d}/${n}` : n; if (d === 'prisma' && n.startsWith('generated')) return []; /* gitignored Prisma client, present after pretest:unit */ return statSync(join(SRC, rel)).isDirectory() ? walk(rel) : [rel]; });
    const out = walk('').filter((f) => f.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(f) && f !== 'common/patient-profile-reads.ts' && /\.patientProfile\b/.test(read(f))).sort();
    expect(out).toEqual([...BLOCKED_ON_PR_210_OR_CLASS_F].sort());
  });
});
