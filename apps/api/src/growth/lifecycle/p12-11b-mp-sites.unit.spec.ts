import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JourneyRunnerService } from './journey-runner.service';
import { LifecycleStateService } from './lifecycle-state.service';
import { PatientNoticeService } from '../../patient-trust/patient-notice.service';
import { SurgicalCareService } from '../../surgical-care/surgical-care.service';
import { ReferralQualificationService } from '../referral/referral-qualification.service';
import { profileUnavailable } from '../../common/ports/patient-profile-ops';

/**
 * AH-C2 P12-11b-mp: the converted `PatientProfile` sites of this repository read through the owner ops (N1 profileFacts, N6 scanProfiles) and never through a local delegate.
 * Synthetic subjects, no database. Every case ends in a typed refusal or the exact legacy answer, never a permissive default.
 */
const NOW = new Date('2026-12-27T00:00:00.000Z');
const facts = (o: Partial<{ exists: boolean; live: boolean; hasPhone: boolean; hasEmail: boolean; market: string }> = {}) => ({ exists: true, live: true, hasPhone: false, hasEmail: false, ...o });
const SRC = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

const runner = (profiles: unknown, prisma: unknown = {}) => new JourneyRunnerService(prisma as never, {} as never, {} as never, {} as never, { hasConsent: async () => false } as never, { count: async () => 0 } as never, { guardianSummary: async () => ({ count: 0, countSince: 0 }) } as never, profiles as never);

describe('journey runner enrol (indirect read of the profile market and liveness)', () => {
  const defs = (r: JourneyRunnerService) => { (r as unknown as { defFor: unknown }).defFor = async () => ({ key: 'J', custom: undefined, anchored: false }); return r; };
  it('an unknown or deleted person is NO_PERSON; a profile the owner cannot answer for is a typed 503, never an enrolment', async () => {
    for (const f of [facts({ exists: false, live: false }), facts({ live: false })]) {
      await expect(defs(runner({ profileFacts: async () => f })).enrol({ sub: 's', journeyKey: 'J', now: NOW })).resolves.toEqual({ enrolled: false, reason: 'NO_PERSON' });
    }
    const down = defs(runner({ profileFacts: async () => { throw profileUnavailable('TIMEOUT'); } }));
    await expect(down.enrol({ sub: 's', journeyKey: 'J', now: NOW })).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
  });
});

describe('journey runner stopFacts (R16)', () => {
  const prisma = { patientLifecycle: { findFirst: async () => null }, review: { count: async () => 0 } };
  it('accountDeleted is true for an absent or deleted profile and false for a live one; the raw delegate is never used', async () => {
    const forbidden = { patientProfile: { findUnique: () => { throw new Error('R16 must not read the PatientProfile delegate'); } } };
    const run = async (f: unknown) => (await runner({ profileFacts: async () => f }, { ...prisma, ...forbidden }).stopFacts('s', null, NOW)).accountDeleted;
    expect(await run(facts({ exists: false, live: false }))).toBe(true);
    expect(await run(facts({ live: false }))).toBe(true);
    expect(await run(facts())).toBe(false);
  });
  it('owner down rejects: accountDeleted is never guessed', async () => {
    const r = runner({ profileFacts: async () => { throw profileUnavailable('CIRCUIT_OPEN'); } }, prisma);
    await expect(r.stopFacts('s', null, NOW)).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
  });
});

describe('reconcileBatch (R18): N6 scanProfiles, page 100, `next` only when the page is full', () => {
  const build = (pages: string[][], calls: Array<[string | null, number]> = []) => {
    const profiles = { scanLiveSubs: async (after: string | null, limit: number) => { calls.push([after, limit]); const items = pages.shift() ?? []; return { items, next: items.length === limit ? items[items.length - 1]! : null }; } };
    const svc = new LifecycleStateService({} as never, {} as never, {} as never, profiles as never, {} as never);
    const refreshed: string[] = [];
    (svc as unknown as { refresh: unknown }).refresh = async (sub: string) => { refreshed.push(sub); return { changed: sub === 'b' }; };
    return { svc, refreshed, calls };
  };
  it('size boundary parity with the legacy rule: exactly size rows give a cursor, size - 1 and 0 rows end the pass', async () => {
    const full = build([['a', 'b']]);
    expect(await full.svc.reconcileBatch(null, 2, NOW)).toEqual({ processed: 2, changed: 1, next: 'b' });
    const part = build([['a']]);
    expect(await part.svc.reconcileBatch('x', 2, NOW)).toEqual({ processed: 1, changed: 0, next: null });
    const none = build([[]]);
    expect(await none.svc.reconcileBatch(null, 2, NOW)).toEqual({ processed: 0, changed: 0, next: null });
    expect(part.calls).toEqual([['x', 2]]);
  });
  it('the page size is capped at the owner limit (100) even when a caller still asks for 200', async () => {
    const h = build([[]]);
    await h.svc.reconcileBatch(null, 200, NOW);
    expect(h.calls).toEqual([[null, 100]]);
  });
  it('an owner that cannot answer rejects the batch (the job keeps its cursor), it never reads as a finished pass', async () => {
    const svc = new LifecycleStateService({} as never, {} as never, {} as never, { scanLiveSubs: async () => { throw profileUnavailable('TIMEOUT'); } } as never, {} as never);
    await expect(svc.reconcileBatch('a', 100, NOW)).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
  });
  it('a failing refresh of one subject is logged and skipped, the rest of the page is still processed (unchanged behaviour)', async () => {
    const h = build([['a', 'b']]);
    (h.svc as unknown as { refresh: unknown }).refresh = async (sub: string) => { if (sub === 'a') throw new Error('x'); return { changed: true }; };
    expect(await h.svc.reconcileBatch(null, 2, NOW)).toEqual({ processed: 2, changed: 1, next: 'b' });
  });
});

describe('patient notice outer channel (indirect read of the email presence)', () => {
  const notice = (profiles: unknown) => {
    const engagement = { registerDeliveryGuard: () => undefined, listDevices: async () => [] };
    const svc = new PatientNoticeService({} as never, engagement as never, profiles as never, {} as never, { listDevices: async () => [] } as never);
    return (svc as unknown as { profiles: { profileFacts: (s: string) => Promise<unknown> } }).profiles;
  };
  it('the service holds the ops client, not the platform PatientService', () => {
    expect(typeof notice({ profileFacts: async () => facts({ hasEmail: true }) }).profileFacts).toBe('function');
    expect(read('patient-trust/patient-notice.service.ts')).not.toMatch(/profileBySub|PatientService/);
  });
});

describe('converted sites hold no PatientProfile delegate read', () => {
  const FILES = ['growth/lifecycle/journey-runner.service.ts', 'growth/lifecycle/lifecycle-state.service.ts', 'surgical-care/surgical-care.service.ts', 'patient-trust/patient-notice.service.ts', 'growth/referral/referral-qualification.service.ts'];
  it('journey-runner, surgical-care (R28), lifecycle-state reconcile (R18) (R28) and patient-notice use no patientProfile or profileBySub; referral (R20) and lifecycle-state `factsFor` (R17) keep ONLY their createdAt read (class F candidate)', () => {
    for (const f of FILES) {
      const hits = read(f).split('\n').filter((l) => /patientProfile\.|profileBySub/.test(l) && !/^\s*(\/\/|\*)/.test(l));
      if (f.endsWith('referral-qualification.service.ts') || f.endsWith('lifecycle-state.service.ts')) {
        expect(hits).toHaveLength(1); // R20 (referrer age) and R17 (`factsFor`, registeredAt) wait for the createdAt class F decision
        expect(hits[0]).toMatch(/createdAt: true/);
      } else expect(hits).toEqual([]);
    }
  });
  it('referral phoneVerified comes from N1 hasPhone, not from a phone value', () => {
    const s = read('growth/referral/referral-qualification.service.ts');
    expect(s).toMatch(/phoneVerified: refereeHasPhone \|\|/);
    expect(s).not.toMatch(/select: \{ phone: true \}/);
  });
  it('surgical-care R28 asks the owner for the missing fields with the env-resolved list and no longer calls the local rule', () => {
    const s = read('surgical-care/surgical-care.service.ts');
    expect(s).toMatch(/this\.profiles\.surgicalIntakeMissing\(sub, surgicalIntakeRequiredFields\(\)\)/);
    expect(s).not.toMatch(/missingSurgicalIntakeFields\(/);
  });
  it('the job asks for pages of 100 (the owner cap)', () => {
    expect(read('growth/lifecycle/lifecycle.job.ts')).toMatch(/reconcileBatch\(this\.cursor, 100, now\)/);
  });
});

describe('R21 referral referee phone and R28 surgical intake: behaviour with a failing owner', () => {
  const referral = (profiles: unknown) => new ReferralQualificationService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, profiles as never) as unknown as { refereeHasPhone(s: string): Promise<boolean> };
  const surgical = (profiles: unknown) => { const svc = Object.create(SurgicalCareService.prototype) as { profiles: unknown; assertIntakeComplete(s: string): Promise<void> }; svc.profiles = profiles; return svc; };
  it('R21: hasPhone comes from the owner; an owner that cannot answer is a typed 503, never "no phone"', async () => {
    await expect(referral({ profileFacts: async () => facts({ hasPhone: true }) }).refereeHasPhone('s')).resolves.toBe(true);
    await expect(referral({ profileFacts: async () => facts({ hasPhone: false }) }).refereeHasPhone('s')).resolves.toBe(false);
    await expect(referral({ profileFacts: async () => { throw profileUnavailable('TIMEOUT'); } }).refereeHasPhone('s')).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
  });
  it('R28: missing fields refuse with REGISTRATION_INCOMPLETE and the owner list; nothing missing passes; owner down is a typed 503, never "complete"', async () => {
    await expect(surgical({ surgicalIntakeMissing: async () => ['dob'] }).assertIntakeComplete('s')).rejects.toMatchObject({ code: 'REGISTRATION_INCOMPLETE' });
    await expect(surgical({ surgicalIntakeMissing: async () => [] }).assertIntakeComplete('s')).resolves.toBeUndefined();
    await expect(surgical({ surgicalIntakeMissing: async () => { throw profileUnavailable('CIRCUIT_OPEN'); } }).assertIntakeComplete('s')).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
  });
});
