import { createCtx, TestCtx } from './harness';
import { AppControlService } from '../src/passport-v3-g3/passport-v3-g3-public';
import { EG_OVERLAY_RULES } from '../src/passport-v3-g3/activation-core';
import { seal } from '../src/passport-v3-g3/config-core';
import type { AuthUser } from '@kiorly/platform/common/auth';

/** PASSPORT V3 g3 (s07 app control, s08 marketplace participation) on a real database. Synthetic data only. */
describe('passport v3 g3 (app control and marketplace participation)', () => {
  let c: TestCtx; let svc: AppControlService;
  const NOW = new Date();
  const user = (sub: string, o: Partial<AuthUser> = {}): AuthUser => ({ sub, roles: ['ops_admin'], sid: `sid-${sub}`, emailVerified: true, ...o });
  beforeAll(async () => { process.env.SITE_ENVIRONMENT = 'test'; process.env.PASSPORT_V3_APP_CONTROL_ENABLED = 'true'; c = await createCtx(); svc = c.get(AppControlService); });
  afterAll(async () => { await c.app.close(); });
  beforeEach(async () => { await c.reset(); });

  const overlay = (version: number, o: Partial<Parameters<typeof seal>[0]> = {}) => seal({ schema: 1, version, env: 'test', issuedAt: NOW.toISOString(), effectiveAt: NOW.toISOString(), expiresAt: new Date(NOW.getTime() + 86_400_000).toISOString(), rules: EG_OVERLAY_RULES, kill: null, ...o });
  /** Opens Egypt doctors in Nasr City through the existing launch ladder rows (fixture rows, applied). */
  const openDoctorScope = async () => {
    const s = await c.prisma.passportLaunchScope.create({ data: { scopeKey: `EG|||nasr-city||doctor|`, country: 'EG', area: 'nasr-city', providerType: 'doctor', synthetic: true, createdBy: 'fixture' } });
    await c.prisma.passportLaunchTransition.create({ data: { scopeId: s.id, kind: 'TRANSITION', fromState: 'NOT_READY', toState: 'SOFT_LAUNCH', status: 'APPLIED', effectiveAt: new Date(0), makerSub: 'fixture', reason: 'fixture', appliedAt: new Date(), decidedAt: new Date() } });
    return s;
  };
  const patient = async (sub: string, market = 'EG') => { await c.prisma.patientProfile.create({ data: { sub, phone: '+20000000001', market } }); return user(sub, { roles: [] }); };

  it('widening needs a second person; the maker cannot approve; the approved version becomes current', async () => {
    const maker = user('ops-1'); const approver = user('ops-2');
    const p = await svc.propose(maker, { config: overlay(1), reason: 'open Egyptian TEST overlay' });
    expect(p).toMatchObject({ status: 'PENDING_APPROVAL', needsSecondApprover: true });
    expect(await svc.current()).toBeNull();
    await expect(svc.decide(maker, p.id, 'APPROVE', undefined)).rejects.toMatchObject({ response: { code: 'SECOND_PERSON_REQUIRED' } });
    await svc.decide(approver, p.id, 'APPROVE', undefined);
    expect((await svc.current())?.version).toBe(1);
    await expect(svc.decide(approver, p.id, 'APPROVE', undefined)).rejects.toMatchObject({ response: { code: 'NOT_PENDING' } });
  });
  it('an invalid, conflicting or wrong environment configuration is refused and nothing is stored', async () => {
    const bad = { ...overlay(1), rules: [...EG_OVERLAY_RULES, { ...EG_OVERLAY_RULES[0], id: 'dup', visibility: 'PAUSED' as const }] };
    await expect(svc.propose(user('ops-1'), { config: bad, reason: 'conflicting rules test' })).rejects.toMatchObject({ response: { code: 'CONFIG_INVALID' } });
    await expect(svc.propose(user('ops-1'), { config: overlay(1, { env: 'prod' }), reason: 'wrong environment test' })).rejects.toMatchObject({ response: { code: 'CONFIG_ENV_MISMATCH' } });
    expect(await c.prisma.passportV3ConfigVersion.count()).toBe(0);
  });
  it('kill switch applies at once without a second person; core access stays; rollback restores as a new higher version', async () => {
    const p = await svc.propose(user('ops-1'), { config: overlay(1), reason: 'open Egyptian TEST overlay' }); await svc.decide(user('ops-2'), p.id, 'APPROVE', undefined);
    await openDoctorScope(); const me = await patient('pat-1');
    const q = { platform: 'ios', build: '120', district: 'nasr-city', vertical: 'doctor' };
    const before = await svc.clientConfig(me, q);
    expect(before.modules.DISCOVER).toMatchObject({ visibility: 'ACTIVE', allowNewCommerce: true, entitled: false });
    const k = await svc.kill(user('ops-1'), { modules: ['DISCOVER'], reason: 'incident drill, stop new commerce' });
    expect(k).toMatchObject({ status: 'APPROVED', version: 2 });
    const during = await svc.clientConfig(me, q);
    expect(during.modules.DISCOVER).toMatchObject({ visibility: 'PAUSED', allowNewCommerce: false }); expect(during.modules.PASSPORT.visibility).toBe('ACTIVE'); expect(during.modules.APPOINTMENTS.visibility).toBe('ACTIVE');
    const rb = await svc.rollback(user('ops-1'), 1, 'incident closed, restore v1');
    expect(rb).toMatchObject({ version: 3, rollbackOf: 1, status: 'PENDING_APPROVAL' }); // releasing a kill widens: second person needed
    await svc.decide(user('ops-2'), rb.id, 'APPROVE', undefined);
    expect((await svc.clientConfig(me, q)).modules.DISCOVER.visibility).toBe('ACTIVE');
    const audit = (await svc.audit()).map((a) => a.action); expect(audit).toEqual(expect.arrayContaining(['PROPOSED', 'APPROVE', 'KILL', 'ROLLBACK']));
  });
  it('the server derives market and audience; a client claim cannot widen; cross market and old nothing-configured states are closed', async () => {
    const p = await svc.propose(user('ops-1'), { config: overlay(1), reason: 'open Egyptian TEST overlay' }); await svc.decide(user('ops-2'), p.id, 'APPROVE', undefined);
    await openDoctorScope(); const eg = await patient('pat-eg'); const trav = await patient('pat-trav', 'EG');
    expect((await svc.clientConfig(eg, { district: 'nasr-city', vertical: 'doctor', internal: true, invited: true, cohorts: ['x'] })).modules.DISCOVER.visibility).toBe('ACTIVE');
    expect((await svc.clientConfig(trav, { country: 'AE', vertical: 'doctor' })).modules.DISCOVER).toMatchObject({ visibility: 'HIDDEN', allowNewCommerce: false });
    expect((await svc.clientConfig(eg, { district: 'maadi', vertical: 'doctor' })).modules.DISCOVER.visibility).toBe('HIDDEN');
    expect((await svc.clientConfig(eg, { district: 'nasr-city', vertical: 'lab' })).modules.DISCOVER.visibility).toBe('HIDDEN'); // lab is invite only and this person is not invited
  });
  it('with no configuration at all the app gets the safe default: core open, discovery hidden, commerce stopped', async () => {
    const me = await patient('pat-1'); const r = await svc.clientConfig(me, { platform: 'android', build: '100' });
    expect(r).toMatchObject({ status: 'MISSING', confidence: 'UNCERTAIN', configVersion: 0 });
    expect(r.modules.DISCOVER).toMatchObject({ visibility: 'HIDDEN', allowNewCommerce: false }); expect(r.modules.PASSPORT.visibility).toBe('ACTIVE');
  });
  it('recheck says no for commerce when closed, never performs the action, and keeps obligations open', async () => {
    const me = await patient('pat-1');
    const pay = await svc.recheck(me, { module: 'PAY', action: 'PAY', district: 'nasr-city', vertical: 'doctor' }); expect(pay).toMatchObject({ allowed: false, sideEffects: 'NONE' });
    expect((await svc.recheck(me, { module: 'DISCOVER', action: 'REFUND' })).allowed).toBe(true);
    await expect(svc.recheck(me, { module: 'NOPE', action: 'PAY' })).rejects.toMatchObject({ response: { code: 'MODULE_INVALID' } });
  });
  it('participation is the person\'s own choice: automatic basis is refused, terms must be shown, withdrawal keeps direct care', async () => {
    const p = await svc.propose(user('ops-1'), { config: overlay(1), reason: 'open Egyptian TEST overlay' }); await svc.decide(user('ops-2'), p.id, 'APPROVE', undefined);
    await openDoctorScope(); const me = await patient('pat-1');
    await expect(svc.optIn(me, { region: 'EG', service: 'doctor', basis: 'AUTOMATIC', acceptedTermsVersion: 'terms-2026-12' })).rejects.toMatchObject({ response: { code: 'OPT_IN_REFUSED' } });
    await svc.showTerms(me, 'EG', 'doctor', 'nasr-city');
    expect(await svc.optIn(me, { region: 'EG', service: 'doctor', basis: 'USER_CHOICE', district: 'nasr-city', acceptedTermsVersion: 'terms-2026-12' })).toMatchObject({ state: 'OPTED_IN', directCareUnaffected: true });
    expect(await svc.withdraw(me, 'EG', 'doctor')).toMatchObject({ state: 'WITHDRAWN', existingBookingsUnaffected: true });
    expect((await svc.myParticipation(me))[0]).toMatchObject({ region: 'EG', service: 'doctor', state: 'WITHDRAWN' });
    expect(JSON.stringify(await c.prisma.passportV3Participation.findMany())).not.toContain('pat-1'); // pseudonymous
  });
  it('participation is refused where the service is not open for this person (lab, other district, other country)', async () => {
    const p = await svc.propose(user('ops-1'), { config: overlay(1), reason: 'open Egyptian TEST overlay' }); await svc.decide(user('ops-2'), p.id, 'APPROVE', undefined);
    const me = await patient('pat-1');
    await svc.showTerms(me, 'EG', 'lab');
    await expect(svc.optIn(me, { region: 'EG', service: 'lab', basis: 'USER_CHOICE', acceptedTermsVersion: 'terms-2026-12' })).rejects.toMatchObject({ response: { code: 'OPT_IN_REFUSED' } });
    await svc.showTerms(me, 'AE', 'doctor');
    await expect(svc.optIn(me, { region: 'AE', service: 'doctor', basis: 'USER_CHOICE', acceptedTermsVersion: 'terms-2026-12' })).rejects.toMatchObject({ response: { code: 'OPT_IN_REFUSED' } });
  });
  it('reservation source and agreement are stored once per booking and Discover needs an agreement', async () => {
    await svc.recordReservationSource('bk-1', 'DISCOVER', 'terms-2026-12', 3); await svc.recordReservationSource('bk-1', 'DISCOVER', 'terms-2026-12', 3);
    expect(await c.prisma.passportV3ReservationSource.count()).toBe(1);
    await expect(svc.recordReservationSource('bk-2', 'DISCOVER', null, 3)).rejects.toThrow();
    await svc.recordReservationSource('bk-3', 'DIRECT', null, 3); expect((await c.prisma.passportV3ReservationSource.findUnique({ where: { bookingRef: 'bk-3' } }))?.agreementVersion).toBeNull();
  });
});
