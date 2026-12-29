import { ApiError } from '@kiorly/platform/common/errors';
import { resolveActing } from '../../continuity/acting.core';
import { ContinuityService } from '../../continuity/continuity.service';
import { WalletService } from '../../diagnostics/wallet.service';
import { JourneyRunnerService } from '../../growth/lifecycle/journey-runner.service';
import { LifecycleStateService } from '../../growth/lifecycle/lifecycle-state.service';
import { RewardExpiryJob } from '../../growth/rewards/reward-expiry.job';
import { RewardHouseholdService } from '../../growth/rewards/reward-household.service';
import { RewardRedemptionService } from '../../growth/rewards/reward-redemption.service';
import { PassportCoverageService } from '../../passport-finance/passport-coverage.service';
import { PatientAcquisitionService } from '../../patient-acquisition/patient-acquisition.service';
import { PatientExpensesService } from '../../patient-expenses/patient-expenses.service';
import { PatientOrganizerService } from '../../patient-organizer/patient-organizer.service';
import { CareHubService } from '../../care-hub/care-hub.service';

/**
 * AH-C2 P12-12b: the Marketplace sites converted to the owner's guardian read ops (P12-12a G1 `guardianFacts`, G2 `guardianSummary`, G3 `dependantsLive`,
 * G4 `guardianDependantIds`, existing `guardianCheck`). Synthetic ids only, no database: each service is driven over a fake GuardianReads (and a Prisma fake
 * that THROWS if the old `dependant` delegate is touched) so the test pins both "the owner answers the decision" and the fail-closed line: owner down =
 * typed 503 refusal, never access, never a guessed zero, never a partial list, never a silently ended household member.
 * Class F sites stay untouched on purpose: D1's `indicator.expiresAt` (F1) and D6/D10/D14/D15/D7-view/D16-subjects (F5) keep their existing reads.
 */
const NOW = new Date('2026-12-27T00:00:00.000Z');
const D503 = () => new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'The guardian source did not answer; try again later', { port: 'patient-identity', reason: 'PORT_TIMEOUT' });
const refusal = async (p: Promise<unknown>) => {
  try { await p; throw new Error('expected a refusal'); } catch (e) {
    const ae = e as ApiError;
    return { status: typeof ae.getStatus === 'function' ? ae.getStatus() : undefined, code: (ae as { code?: string }).code };
  }
};
type Ops = 'guardianCheck' | 'guardianFacts' | 'guardianSummary' | 'dependantsLive' | 'guardianDependantIds';
const guardian = (over: Partial<Record<Ops, jest.Mock>> = {}) => ({
  guardianCheck: jest.fn(async () => ({ allowed: true })),
  guardianFacts: jest.fn(async () => ({ linked: true, expired: false, code: 'OK' })),
  guardianSummary: jest.fn(async (): Promise<{ count: number; countSince?: number }> => ({ count: 1, countSince: 1 })),
  dependantsLive: jest.fn(async (ids: string[]) => ids.map((id) => ({ id, live: !id.startsWith('gone') }))),
  guardianDependantIds: jest.fn(async () => [{ id: 'dep_1', expired: false }, { id: 'dep_old', expired: true }]),
  ...over,
});
const noDelegate = (name = 'dependant') => ({ get: (_t: object, k: string) => { if (k === name) throw new Error(`the ${name} delegate must not be read by a converted site`); return undefined; } });

// ───────────────────────── D1: continuity (decision part) ─────────────────────────
describe('D1 continuity: the guardian decision is the owner G1 answer, the history code stays D1', () => {
  it('resolveActing takes linked/expired from the owner facts: live, unknown, expired and the indicator from the F1-free field', () => {
    const expiry = new Date('2030-01-01T00:00:00.000Z');
    const live = resolveActing('sub_mum', { dependantId: 'dep_1' }, { guardian: { linked: true, expired: false }, indicatorExpiresAt: expiry, grants: [] }, NOW);
    expect(live).toMatchObject({ allowed: true, code: 'OK', relation: 'GUARDIAN', person: 'dep:dep_1', indicator: { relation: 'GUARDIAN', person: 'dep:dep_1', expiresAt: expiry.toISOString() } });
    expect(resolveActing('sub_mum', { dependantId: 'dep_1' }, { guardian: { linked: false, expired: false }, indicatorExpiresAt: null, grants: [] }, NOW)).toMatchObject({ allowed: false, code: 'NOT_GUARDIAN', indicator: null });
    expect(resolveActing('sub_mum', { dependantId: 'dep_1' }, { guardian: { linked: true, expired: true }, indicatorExpiresAt: null, grants: [] }, NOW)).toMatchObject({ allowed: false, code: 'DEPENDANT_AGE_OF_MAJORITY' });
  });

  const build = (g = guardian()) => {
    const record = jest.fn(async () => ({}));
    const prisma = {
      dependant: { findFirst: jest.fn(async () => ({ expiresAt: new Date('2030-01-01T00:00:00.000Z') })), findMany: jest.fn(async () => { throw new Error('D1 decision must not read the dependant rows'); }) },
      careFamilyGrant: { findMany: jest.fn(async () => []) },
      recordAccessEvent: { create: record },
    };
    const patients = { registerExport: jest.fn(), registerAnonymizer: jest.fn() };
    const svc = new ContinuityService(prisma as never, { assertEnabled: async () => undefined } as never, patients as never, { findMany: async () => [] } as never, g as never, { listBySubject: async () => ({ items: [] }) } as never);
    return { svc, g, prisma, record };
  };

  it('acting asks guardianFacts for the decision; the F1 indicator expiry is the only dependant-row read left', async () => {
    const t = build();
    const r = await t.svc.acting('sub_mum', { dependantId: 'dep_1' }, NOW);
    expect(r).toMatchObject({ allowed: true, code: 'OK', relation: 'GUARDIAN', indicator: { relation: 'GUARDIAN', person: 'dep:dep_1', expiresAt: '2030-01-01T00:00:00.000Z' } });
    expect(t.g.guardianFacts).toHaveBeenCalledWith('sub_mum', 'dep_1');
    expect(t.prisma.dependant.findMany).not.toHaveBeenCalled();
    expect(t.prisma.dependant.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'dep_1', guardianSub: 'sub_mum', deletedAt: null }, select: { expiresAt: true } }));
  });

  it('expired: DEPENDANT_AGE_OF_MAJORITY goes to the access history behind the same uniform 404; another person is NOT_GUARDIAN', async () => {
    const expired = build(guardian({ guardianFacts: jest.fn(async () => ({ linked: true, expired: true, code: 'GUARDIAN_ACCESS_EXPIRED' })) }));
    expect(await refusal(expired.svc.acting('sub_mum', { dependantId: 'dep_1' }, NOW))).toMatchObject({ status: 404, code: 'PERSON_NOT_AVAILABLE' });
    expect(expired.record).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ outcome: 'DENIED', code: 'DEPENDANT_AGE_OF_MAJORITY' }) }));
    const stranger = build(guardian({ guardianFacts: jest.fn(async () => ({ linked: false, expired: false, code: 'NOT_GUARDIAN' })) }));
    expect(await refusal(stranger.svc.acting('sub_other', { dependantId: 'dep_1' }, NOW))).toMatchObject({ status: 404, code: 'PERSON_NOT_AVAILABLE' });
    expect(stranger.record).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ outcome: 'DENIED', code: 'NOT_GUARDIAN' }) }));
  });

  it('fail closed: owner down = typed 503, no decision and no access-history write (never allowed)', async () => {
    const t = build(guardian({ guardianFacts: jest.fn(async () => { throw D503(); }) }));
    expect(await refusal(t.svc.acting('sub_mum', { dependantId: 'dep_1' }, NOW))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(t.record).not.toHaveBeenCalled();
  });
});

// ───────────────────────── D2: diagnostics wallet ─────────────────────────
describe('D2 diagnostics wallet access: G1 keeps the 404 / 403 split', () => {
  const build = (g: ReturnType<typeof guardian>) => {
    const prev = process.env.RATE_LIMIT_STORE; process.env.RATE_LIMIT_STORE = 'memory';
    const svc = new WalletService({ dependant: { findFirst: jest.fn(async () => { throw new Error('D2 must not read dependant rows'); }) } } as never, {} as never, {} as never, {} as never, g as never, {} as never);
    if (prev === undefined) delete process.env.RATE_LIMIT_STORE; else process.env.RATE_LIMIT_STORE = prev;
    return svc;
  };
  it('live link = GUARDIAN access with the owner id; expired = 403 GUARDIAN_ACCESS_EXPIRED; not linked = 404 DEPENDANT_NOT_FOUND', async () => {
    const live = build(guardian());
    await expect(live.access('sub_mum', { dependantId: 'dep_1' })).resolves.toEqual({ ownerSub: 'sub_mum', dependantId: 'dep_1', via: 'GUARDIAN' });
    const expired = build(guardian({ guardianFacts: jest.fn(async () => ({ linked: true, expired: true, code: 'GUARDIAN_ACCESS_EXPIRED' })) }));
    await expect(expired.access('sub_mum', { dependantId: 'dep_1' })).rejects.toMatchObject({ code: 'GUARDIAN_ACCESS_EXPIRED' });
    const other = build(guardian({ guardianFacts: jest.fn(async () => ({ linked: false, expired: false, code: 'NOT_GUARDIAN' })) }));
    await expect(other.access('sub_other', { dependantId: 'dep_1' })).rejects.toMatchObject({ code: 'DEPENDANT_NOT_FOUND' });
  });
  it('fail closed: owner down = typed 503, never a wallet access grant (and never a wrong 404)', async () => {
    const svc = build(guardian({ guardianFacts: jest.fn(async () => { throw D503(); }) }));
    expect(await refusal(svc.access('sub_mum', { dependantId: 'dep_1' }))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });
});

/** P12-11b-mp: the N1 `profileFacts` answer of a live profile (the owner op that replaced the raw `deletedAt` read at R16). */
const LIVE = { profileFacts: jest.fn(async () => ({ exists: true, live: true, hasPhone: true, hasEmail: true, market: 'EG' })) };

// ───────────────────────── D3 / D4: growth lifecycle counts ─────────────────────────
describe('D3/D4 growth lifecycle: the dependant counts are G2 guardianSummary', () => {
  it('D4 factsFor: hasDependants from count > 0 (all rows of the guardian, soft-deleted included = parity)', async () => {
    const g = guardian({ guardianSummary: jest.fn(async () => ({ count: 2 })) });
    const prisma = { patientProfile: { findUnique: jest.fn(async () => ({ createdAt: NOW, market: 'EG', preferredLocale: 'en', deletedAt: null })) }, deviceToken: { findFirst: jest.fn(async () => null) }, dependant: { count: jest.fn(async () => { throw new Error('D4 must not count dependant rows'); }) } };
    const svc = new LifecycleStateService(prisma as never, { findMany: jest.fn(async () => []) } as never, g as never, {} as never, { activeDevices: async () => [] } as never);
    expect((await svc.factsFor('sub_1', NOW))?.hasDependants).toBe(true);
    expect(g.guardianSummary).toHaveBeenCalledWith('sub_1');
    g.guardianSummary.mockResolvedValueOnce({ count: 0 });
    expect((await svc.factsFor('sub_1', NOW))?.hasDependants).toBe(false);
  });
  it('D4 fail closed: owner down rejects factsFor (no stage is derived from a guessed false count)', async () => {
    const prisma = { patientProfile: { findUnique: jest.fn(async () => ({ createdAt: NOW, market: 'EG', preferredLocale: 'en', deletedAt: null })) }, deviceToken: { findFirst: jest.fn(async () => null) } };
    const svc = new LifecycleStateService(prisma as never, { findMany: jest.fn(async () => []) } as never, guardian({ guardianSummary: jest.fn(async () => { throw D503(); }) }) as never, {} as never, { activeDevices: async () => [] } as never);
    expect(await refusal(svc.factsFor('sub_1', NOW))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });
  it('D3 stopFacts: dependantAdded from guardianSummary(sub, anchorAt).countSince (created strictly after the anchor)', async () => {
    const at = new Date('2026-12-01T00:00:00.000Z');
    const g = guardian({ guardianSummary: jest.fn(async () => ({ count: 4, countSince: 1 })) });
    const prisma = { patientProfile: { findUnique: jest.fn(async () => ({ deletedAt: null })) }, patientLifecycle: { findFirst: jest.fn(async () => null) }, review: { count: jest.fn(async () => 0) }, dependant: { count: jest.fn(async () => { throw new Error('D3 must not count dependant rows'); }) } };
    const svc = new JourneyRunnerService(prisma as never, {} as never, {} as never, {} as never, { hasConsent: async () => false } as never, { count: jest.fn(async () => 0) } as never, g as never, LIVE as never);
    const anchor = { id: 'self', at: at.getTime(), params: {} };
    const f = await svc.stopFacts('sub_1', anchor, NOW);
    expect(f.dependantAdded).toBe(true);
    expect(g.guardianSummary).toHaveBeenCalledWith('sub_1', at);
    g.guardianSummary.mockResolvedValueOnce({ count: 4, countSince: 0 });
    expect((await svc.stopFacts('sub_1', anchor, NOW)).dependantAdded).toBe(false);
  });
  it('D3 fail closed: owner down rejects stopFacts instead of treating dependantAdded as false', async () => {
    const prisma = { patientProfile: { findUnique: jest.fn(async () => ({ deletedAt: null })) }, patientLifecycle: { findFirst: jest.fn(async () => null) }, review: { count: jest.fn(async () => 0) } };
    const svc = new JourneyRunnerService(prisma as never, {} as never, {} as never, {} as never, { hasConsent: async () => false } as never, { count: jest.fn(async () => 0) } as never, guardian({ guardianSummary: jest.fn(async () => { throw D503(); }) }) as never, LIVE as never);
    expect(await refusal(svc.stopFacts('sub_1', null, NOW))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });
});

// ───────────────────────── D5: reward expiry household-member sweep ─────────────────────────
describe('D5 reward expiry endLeftMembers: G3 dependantsLive in batches of 100; an unavailable owner skips the sweep', () => {
  const build = (g: ReturnType<typeof guardian>, members: Array<{ householdId: string; memberSub: string }>) => {
    const prisma = { rewardHouseholdMember: { findMany: jest.fn(async () => members), update: jest.fn(async () => ({ count: 1 })) } };
    const svc = new RewardExpiryJob(prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, g as never);
    return { svc, prisma, g };
  };
  it('250 members = 3 calls (100 + 100 + 50); every member not live is ended and every live one is kept', async () => {
    const members = Array.from({ length: 250 }, (_, i) => ({ householdId: 'h' + (i % 5), memberSub: `dep:${i < 150 ? 'live' : 'gone'}_${i}` }));
    const t = build(guardian(), members);
    expect(await t.svc.endLeftMembers(NOW)).toBe(100);
    expect(t.g.dependantsLive).toHaveBeenCalledTimes(3);
    expect(t.g.dependantsLive.mock.calls.map((c) => (c[0] as string[]).length)).toEqual([100, 100, 50]);
    expect(t.prisma.rewardHouseholdMember.update).toHaveBeenCalledTimes(100);
    expect(t.prisma.rewardHouseholdMember.update).toHaveBeenCalledWith({ where: { householdId_memberSub: { householdId: 'h0', memberSub: 'dep:gone_150' } }, data: { endedAt: expect.any(Date) } });
  });
  it('fail closed by skipping: when a batch cannot be answered, NO member is ended (never treat unknown as left, never update from a partial read)', async () => {
    const members = Array.from({ length: 250 }, (_, i) => ({ householdId: 'h', memberSub: `dep:gone_${i}` }));
    const g = guardian({ dependantsLive: jest.fn().mockResolvedValueOnce(members.slice(0, 100).map((m) => ({ id: m.memberSub.slice(4), live: false }))).mockRejectedValueOnce(D503()) });
    const t = build(g, members);
    expect(await t.svc.endLeftMembers(NOW)).toBe(0);
    expect(g.dependantsLive).toHaveBeenCalledTimes(2);
    expect(t.prisma.rewardHouseholdMember.update).not.toHaveBeenCalled();
  });
  it('no member = no owner call; a live answer of true keeps the member', async () => {
    const none = build(guardian(), []);
    expect(await none.svc.endLeftMembers(NOW)).toBe(0);
    expect(none.g.dependantsLive).not.toHaveBeenCalled();
    const live = build(guardian({ dependantsLive: jest.fn(async (ids: string[]) => ids.map((id) => ({ id, live: true }))) }), [{ householdId: 'h', memberSub: 'dep:dep_1' }]);
    expect(await live.svc.endLeftMembers(NOW)).toBe(0);
    expect(live.prisma.rewardHouseholdMember.update).not.toHaveBeenCalled();
  });
});

// ───────────────────────── D7: reward household add ─────────────────────────
describe('D7 reward household add uses guardianCheck (the household view stays on its F5 labels read)', () => {
  const build = (g: ReturnType<typeof guardian>) => {
    const prisma = {
      rewardHousehold: { findFirst: jest.fn(async () => ({ id: 'h1', members: [{ memberSub: 'dep:dep_1', addedAt: NOW }] })), create: jest.fn() },
      rewardHouseholdMember: { upsert: jest.fn(async () => ({})) },
      rewardLot: { updateMany: jest.fn(async () => ({ count: 0 })) },
      dependant: { findFirst: jest.fn(async () => { throw new Error('D7 must use guardianCheck, not the dependant row'); }), findMany: jest.fn(async () => [{ id: 'dep_1', nameEn: 'Child', nameAr: null, relationship: 'CHILD' }]) },
    };
    const svc = new RewardHouseholdService(prisma as never, { familyAvailable: jest.fn(async () => true) } as never, g as never);
    return { svc, prisma, g };
  };
  it('a live link passes guardianCheck and the member row is enabled; not allowed = 404 DEPENDANT_NOT_FOUND and no write', async () => {
    const ok = build(guardian());
    const view = await ok.svc.add('sub_mum', 'dep_1');
    expect(ok.g.guardianCheck).toHaveBeenCalledWith('sub_mum', 'dep_1');
    expect(ok.prisma.rewardHouseholdMember.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { householdId_memberSub: { householdId: 'h1', memberSub: 'dep:dep_1' } } }));
    expect(view.members).toEqual([{ dependantId: 'dep_1', addedAt: NOW, id: 'dep_1', nameEn: 'Child', nameAr: null, relationship: 'CHILD' }]);
    const no = build(guardian({ guardianCheck: jest.fn(async () => ({ allowed: false })) }));
    expect(await refusal(no.svc.add('sub_stranger', 'dep_1'))).toMatchObject({ status: 404, code: 'DEPENDANT_NOT_FOUND' });
    expect(no.prisma.rewardHouseholdMember.upsert).not.toHaveBeenCalled();
  });
  it('fail closed: owner down = typed 503 and no household member is enabled', async () => {
    const t = build(guardian({ guardianCheck: jest.fn(async () => { throw D503(); }) }));
    expect(await refusal(t.svc.add('sub_mum', 'dep_1'))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(t.prisma.rewardHouseholdMember.upsert).not.toHaveBeenCalled();
  });
});

// ───────────────────────── D8: reward redemption plan / reserve (guardian check before the transaction) ─────────────────────────
describe('D8 reward redemption: guardianCheck runs before the transaction; never inside an open transaction', () => {
  const rules = { redemptionMaxBp: 10000, minPayableMinor: 0 } as never;
  const input = { sub: 'sub_mum', bookingId: 'bk1', amountMinor: 10000, currency: 'EGP', serviceKind: 'IN_CLINIC', dependantId: 'dep_1' } as never;
  const build = (g: ReturnType<typeof guardian>, onTransaction?: () => void) => {
    const tx = { $executeRaw: jest.fn(async () => 0), rewardHouseholdMember: { findFirst: jest.fn(async () => null) } };
    const prisma = { $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => { onTransaction?.(); return fn(tx); }), rewardHouseholdMember: { findFirst: jest.fn(async (): Promise<unknown> => null) } };
    const ledger = { openLots: jest.fn(async () => []), openReservations: jest.fn(async () => []), lock: jest.fn(), append: jest.fn(), refreshStatus: jest.fn() };
    const policy = { rewardRules: jest.fn(async () => ({ rules, versionId: 'v1' })), rewardsOn: jest.fn(async () => true), creditOn: jest.fn(async () => true), familyAvailable: jest.fn(async () => true) };
    const svc = new RewardRedemptionService(prisma as never, ledger as never, policy as never, {} as never, {} as never, g as never);
    return { svc, prisma, ledger, policy, tx };
  };
  it('reserveForDeposit answers the guardian check first, then opens the transaction (order pinned)', async () => {
    const order: string[] = [];
    const g = guardian({ guardianCheck: jest.fn(async () => { order.push('guardianCheck'); return { allowed: true }; }) });
    const t = build(g, () => order.push('transaction'));
    const r = await t.svc.reserveForDeposit(input);
    expect(order).toEqual(['guardianCheck', 'transaction']);
    expect(g.guardianCheck).toHaveBeenCalledWith('sub_mum', 'dep_1');
    expect(r.appliedMinor).toBe(0);
    expect(t.tx.rewardHouseholdMember.findFirst).toHaveBeenCalled();
  });
  it('fail closed: owner down = typed 503 and the transaction is NEVER opened (no reservation, no lock)', async () => {
    const g = guardian({ guardianCheck: jest.fn(async () => { throw D503(); }) });
    const t = build(g);
    expect(await refusal(t.svc.reserveForDeposit(input))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
    expect(t.ledger.lock).not.toHaveBeenCalled();
  });
  it('inside a transaction a missing precomputed guardian answer is fail-closed (no owner call under the transaction); outside it the owner is asked only after a member exists', async () => {
    const g = guardian({ guardianCheck: jest.fn(async () => ({ allowed: false })) });
    const t = build(g);
    const tx = { rewardHouseholdMember: { findFirst: jest.fn(async () => ({ memberSub: 'dep:dep_1' })) } };
    const pre = { rewardsOn: true, creditOn: true, familyAvailable: true, rules, versionId: 'v1' };
    const inTx = await t.svc.plan({ sub: 'sub_mum', amountMinor: 10000, serviceKind: 'IN_CLINIC', dependantId: 'dep_1' }, tx as never, pre);
    expect(inTx.notApplicable).toEqual(['DEPENDANT_NOT_ENABLED']);
    expect(g.guardianCheck).not.toHaveBeenCalled();
    t.prisma.rewardHouseholdMember.findFirst.mockResolvedValueOnce({ memberSub: 'dep:dep_1' });
    const outside = await t.svc.plan({ sub: 'sub_mum', amountMinor: 10000, serviceKind: 'IN_CLINIC', dependantId: 'dep_1' }, undefined, pre);
    expect(outside.notApplicable).toEqual(['DEPENDANT_NOT_ENABLED']);
    expect(g.guardianCheck).toHaveBeenCalledWith('sub_mum', 'dep_1');
    g.guardianCheck.mockResolvedValueOnce({ allowed: true });
    t.prisma.rewardHouseholdMember.findFirst.mockResolvedValueOnce({ memberSub: 'dep:dep_1' });
    const allowed = await t.svc.plan({ sub: 'sub_mum', amountMinor: 10000, serviceKind: 'IN_CLINIC', dependantId: 'dep_1' }, undefined, pre);
    expect(allowed.notApplicable).toBeUndefined();
    expect(t.ledger.openLots).toHaveBeenCalled();
  });
});

// ───────────────────────── D9: passport coverage add ─────────────────────────
describe('D9 passport coverage add: guardianFacts linked only (no expiry rule today)', () => {
  const build = (g: ReturnType<typeof guardian>) => {
    const prisma = { passportCoverage: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cov1', source: 'PATIENT_ENTERED', recordedAt: NOW, ...data })) } };
    const svc = new PassportCoverageService(prisma as never, { assertEnabled: async () => undefined } as never, {} as never, g as never);
    return { svc, prisma, g };
  };
  const body = (dependantId: string) => ({ insurerName: 'Synthetic Insurer', dependantId }) as never;
  it('a linked but expired dependant is still accepted (parity: D9 has no expiry rule); not linked = 404 DEPENDANT_NOT_FOUND and no row', async () => {
    const expired = build(guardian({ guardianFacts: jest.fn(async () => ({ linked: true, expired: true, code: 'GUARDIAN_ACCESS_EXPIRED' })) }));
    await expect(expired.svc.add('sub_mum', body('dep_1'))).resolves.toMatchObject({ id: 'cov1' });
    expect(expired.prisma.passportCoverage.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ holderSub: 'sub_mum', dependantId: 'dep_1' }) }));
    const no = build(guardian({ guardianFacts: jest.fn(async () => ({ linked: false, expired: false, code: 'NOT_GUARDIAN' })) }));
    expect(await refusal(no.svc.add('sub_other', body('dep_1')))).toMatchObject({ status: 404, code: 'DEPENDANT_NOT_FOUND' });
    expect(no.prisma.passportCoverage.create).not.toHaveBeenCalled();
  });
  it('fail closed: owner down = typed 503 and no coverage row is created', async () => {
    const t = build(guardian({ guardianFacts: jest.fn(async () => { throw D503(); }) }));
    expect(await refusal(t.svc.add('sub_mum', body('dep_1')))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(t.prisma.passportCoverage.create).not.toHaveBeenCalled();
  });
});

// ───────────────────────── D11: patient acquisition redeem delegation ─────────────────────────
describe('D11 patient acquisition assertDependant uses guardianCheck', () => {
  const svc = (g: ReturnType<typeof guardian>) => new PatientAcquisitionService({} as never, {} as never, g as never) as unknown as { assertDependant: (sub: string, dependantId: string | null) => Promise<void> };
  it('live = allowed; not allowed/expired = 403 DEPENDANT_NOT_ALLOWED; no dependant = no owner call', async () => {
    const g = guardian();
    await expect(svc(g).assertDependant('sub_mum', 'dep_1')).resolves.toBeUndefined();
    expect(g.guardianCheck).toHaveBeenCalledWith('sub_mum', 'dep_1');
    await expect(svc(guardian()).assertDependant('sub_mum', null)).resolves.toBeUndefined();
    const g2 = guardian(); await svc(g2).assertDependant('sub_mum', null); expect(g2.guardianCheck).not.toHaveBeenCalled();
    expect(await refusal(svc(guardian({ guardianCheck: jest.fn(async () => ({ allowed: false })) })).assertDependant('sub_mum', 'dep_1'))).toMatchObject({ status: 403, code: 'DEPENDANT_NOT_ALLOWED' });
  });
  it('fail closed: owner down = typed 503, the redemption does not continue', async () => {
    expect(await refusal(svc(guardian({ guardianCheck: jest.fn(async () => { throw D503(); }) })).assertDependant('sub_mum', 'dep_1'))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });
});

// ───────────────────────── D12 / D13: patient expenses ─────────────────────────
describe('D12/D13 patient expenses: G1 for one person, G4 for the visible list', () => {
  const svc = (g: ReturnType<typeof guardian>) => new PatientExpensesService({ dependant: noDelegate() } as never, {} as never, {} as never, g as never) as unknown as { person: (sub: string, d?: string | null) => Promise<string>; visiblePersons: (sub: string) => Promise<Set<string>> };
  it('D12 person: linked (even expired: no expiry rule today) = dep:<id>; not linked = 404 PERSON_NOT_FOUND; self never asks the owner', async () => {
    const g = guardian({ guardianFacts: jest.fn(async () => ({ linked: true, expired: true, code: 'GUARDIAN_ACCESS_EXPIRED' })) });
    await expect(svc(g).person('sub_mum', 'dep_1')).resolves.toBe('dep:dep_1');
    expect(g.guardianFacts).toHaveBeenCalledWith('sub_mum', 'dep_1');
    await expect(svc(g).person('sub_mum', null)).resolves.toBe('sub:sub_mum');
    expect(await refusal(svc(guardian({ guardianFacts: jest.fn(async () => ({ linked: false, expired: false, code: 'NOT_GUARDIAN' })) })).person('sub_other', 'dep_1'))).toMatchObject({ status: 404, code: 'PERSON_NOT_FOUND' });
  });
  it('D13 visiblePersons: self plus every non-deleted link (expired included) from G4; more than 100 = the owner 413, never a shortened list', async () => {
    const g = guardian();
    expect(await svc(g).visiblePersons('sub_mum')).toEqual(new Set(['sub:sub_mum', 'dep:dep_1', 'dep:dep_old']));
    expect(g.guardianDependantIds).toHaveBeenCalledWith('sub_mum');
    const capped = svc(guardian({ guardianDependantIds: jest.fn(async () => { throw new ApiError(413, 'GUARDIAN_DEPENDANTS_CAP_EXCEEDED', 'more than 100 dependants'); }) }));
    expect(await refusal(capped.visiblePersons('sub_mum'))).toEqual({ status: 413, code: 'GUARDIAN_DEPENDANTS_CAP_EXCEEDED' });
  });
  it('fail closed: owner down = typed 503 for both the single-person check and the visible list (no self-only or empty list)', async () => {
    const down = svc(guardian({ guardianFacts: jest.fn(async () => { throw D503(); }), guardianDependantIds: jest.fn(async () => { throw D503(); }) }));
    expect(await refusal(down.person('sub_mum', 'dep_1'))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(await refusal(down.visiblePersons('sub_mum'))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });
});

// ───────────────────────── D16: patient organizer subject check ─────────────────────────
describe('D16 patient organizer requireSubject uses G1 linked only (the label list stays on its F5 read)', () => {
  const svc = (g: ReturnType<typeof guardian>) => new PatientOrganizerService({ dependant: noDelegate() } as never, {} as never, {} as never, g as never) as unknown as { requireSubject: (sub: string, ref: unknown) => Promise<string> };
  it('linked (even expired: no expiry rule today) = the ref; SELF never asks the owner; not linked = 403 SUBJECT_NOT_AUTHORISED', async () => {
    const g = guardian({ guardianFacts: jest.fn(async () => ({ linked: true, expired: true, code: 'GUARDIAN_ACCESS_EXPIRED' })) });
    await expect(svc(g).requireSubject('sub_mum', 'dep_1')).resolves.toBe('dep_1');
    expect(g.guardianFacts).toHaveBeenCalledWith('sub_mum', 'dep_1');
    await expect(svc(g).requireSubject('sub_mum', 'SELF')).resolves.toBe('SELF');
    expect(await refusal(svc(guardian({ guardianFacts: jest.fn(async () => ({ linked: false, expired: false, code: 'NOT_GUARDIAN' })) })).requireSubject('sub_other', 'dep_1'))).toMatchObject({ status: 403, code: 'SUBJECT_NOT_AUTHORISED' });
  });
  it('fail closed: owner down = typed 503, no item is created under an unverified subject', async () => {
    expect(await refusal(svc(guardian({ guardianFacts: jest.fn(async () => { throw D503(); }) })).requireSubject('sub_mum', 'dep_1'))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });
});

// ───────────────────────── care-hub:57 medication reminder ─────────────────────────
describe('care-hub:57 addReminder: G1 with the exact NOT_GUARDIAN / GUARDIAN_ACCESS_EXPIRED refusals of assertGuardian', () => {
  const build = (g: ReturnType<typeof guardian>) => {
    const prisma = { medicationReminder: { count: jest.fn(async () => 0), create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, id: 'rem1', active: true })) } };
    const svc = new CareHubService(prisma as never, { assertEnabled: async () => undefined } as never, {} as never, {} as never, g as never, {} as never);
    (svc as unknown as { reminder: (r: unknown) => unknown }).reminder = (r) => r;
    return { svc, prisma, g };
  };
  const input = { name: 'Synthetic medicine', times: ['08:00'], startsOn: '2027-01-01', dependantId: 'dep_1' };
  it('live = reminder created; not linked = 403 NOT_GUARDIAN; expired = 403 GUARDIAN_ACCESS_EXPIRED (both before any write)', async () => {
    const ok = build(guardian());
    await expect(ok.svc.addReminder('sub_mum', input)).resolves.toMatchObject({ id: 'rem1', dependantId: 'dep_1' });
    expect(ok.g.guardianFacts).toHaveBeenCalledWith('sub_mum', 'dep_1');
    const no = build(guardian({ guardianFacts: jest.fn(async () => ({ linked: false, expired: false, code: 'NOT_GUARDIAN' })) }));
    expect(await refusal(no.svc.addReminder('sub_other', input))).toMatchObject({ status: 403, code: 'NOT_GUARDIAN' });
    expect(no.prisma.medicationReminder.create).not.toHaveBeenCalled();
    const exp = build(guardian({ guardianFacts: jest.fn(async () => ({ linked: true, expired: true, code: 'GUARDIAN_ACCESS_EXPIRED' })) }));
    expect(await refusal(exp.svc.addReminder('sub_mum', input))).toMatchObject({ status: 403, code: 'GUARDIAN_ACCESS_EXPIRED' });
    expect(exp.prisma.medicationReminder.create).not.toHaveBeenCalled();
    const self = build(guardian());
    await expect(self.svc.addReminder('sub_mum', { ...input, dependantId: undefined })).resolves.toMatchObject({ id: 'rem1' });
    expect(self.g.guardianFacts).not.toHaveBeenCalled();
  });
  it('fail closed: owner down = typed 503 and no reminder is created', async () => {
    const t = build(guardian({ guardianFacts: jest.fn(async () => { throw D503(); }) }));
    expect(await refusal(t.svc.addReminder('sub_mum', input))).toEqual({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(t.prisma.medicationReminder.create).not.toHaveBeenCalled();
  });
});
