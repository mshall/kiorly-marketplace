import { createCtx, TestCtx } from './harness';

/**
 * Flag-OFF contract for the Rev 2.3 flags (ADR-023/024): OFF => 403 FEATURE_DISABLED {key, scope} for NEW actions only; reversible.
 * Launch-locked flags use DEV-ONLY-NOT-A-REAL-GATE:<GATE> fixture evidence (application code never records gates).
 */
describe('flag-OFF contract: kiorly.home_visits, kiorly.category.*, kiorly.visit_tracking, nurse.care_plans', () => {
  let c: TestCtx; let auth: { Authorization: string }; let admin: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  const gate = async (key: string, ...ids: string[]) => { for (const g of ids) await c.flags.recordGate('TEST_FIXTURE', key, { gateId: `DEV-ONLY-NOT-A-REAL-GATE:${g}`, approver: 'fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/f' }); };
  beforeEach(async () => {
    await c.reset();
    auth = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    await gate('clinic.home_visits', 'GHV1', 'GHV2'); await gate('kiorly.home_visits', 'GHV1', 'GHV2'); await gate('kiorly.category.physiotherapy', 'GPR1'); await gate('nurse.care_plans', 'GKN1');
  });
  const set = (key: string, value: 'ON' | 'OFF') => c.http().put(`/api/v1/admin/flags/${key}/values`).set(admin).send({ scope: 'GLOBAL', value, reason: 'contract', ticket: 'T-9', emergency: true }).expect(200);

  // Stage 4: search, booking and care-plan routes of these flags are served by the provider service (route-level contract parked in
  // test-two-service/flag-off.home-visits.contract.int.spec.ts, moving to kiorly-provider-services). Here the shared flag service answers what the route guard turns into 403.
  const keys = ['kiorly.home_visits', 'kiorly.category.physiotherapy', 'kiorly.category.nursing', 'nurse.care_plans', 'kiorly.visit_tracking'];
  it.each(keys)('%s OFF evaluates OFF with a scope and is reversible (new actions only; data stays readable at the provider)', async (key) => {
    c.flags.invalidate();
    expect((await c.flags.evaluate(key, { market: 'EG' })).effective).toBe(true);
    await set(key, 'OFF'); c.flags.invalidate();
    expect(await c.flags.evaluate(key, { market: 'EG' })).toMatchObject({ effective: false, scope: expect.any(String) });
    await set(key, 'ON'); c.flags.invalidate();
    expect((await c.flags.evaluate(key, { market: 'EG' })).effective).toBe(true);
  });

  it('launch-locked Rev 2.3 flags are AWAITING_GATE (scope GATE) without evidence, and the evidence is only ever a human action', async () => {
    await c.reset();
    const flags = (await c.http().get('/api/v1/flags/effective').expect(200)).body.flags;
    for (const k of ['kiorly.home_visits', 'kiorly.category.physiotherapy']) expect(flags[k]).toMatchObject({ enabled: false, reason: 'AWAITING_GATE' });
    expect(flags['kiorly.category.nursing'].enabled).toBe(false); // depends on kiorly.home_visits
    expect(await c.prisma.flagGateEvidence.count({ where: { gateId: { not: { startsWith: 'DEV-' } } } })).toBe(0);
  });
});
