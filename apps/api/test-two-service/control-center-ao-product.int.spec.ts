import { createCtx, productHeaders, TestCtx } from '../test/harness';
import { activate, API as PAY_API, baseDoc, signed } from '../test/pay-orchestration-fixtures';
import { book, CC, marketplaceFixture, staff, V1 } from '../test/control-center-ao-helpers';

/**
 * Control Center A–O business acceptance (master prompt §38): product-continuity scenarios C and J.
 * Real HTTP through the full AppModule on a private per-run Postgres; the Clinic side is the in-process FakeKiorly. Synthetic data only.
 */
describe('Control Center A–O acceptance: product continuity (real API)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { delete process.env.CONTROL_CENTER_ENABLED; delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });
  beforeEach(async () => { await c.reset(); delete process.env.CONTROL_CENTER_ENABLED; });
  afterEach(() => { delete process.env.CONTROL_CENTER_ENABLED; delete process.env.KX_PAY_ORCHESTRATION; });

  const searchIds = async () => {
    const r = (await c.http().get(`${V1}/search/providers`).query({ market: 'EG' }).expect(200)).body;
    return JSON.stringify(r);
  };

  describe('Scenario C — Marketplace suspension keeps Business running', () => {
    it('C1: a listing suspended on the Marketplace disappears from search and is not bookable, while the same clinic keeps transacting on Business', async () => {
      const TENANT = 'org_ao_clinic';
      const { providerId, patient } = await marketplaceFixture(c, { tenantId: TENANT });
      expect(await searchIds()).toContain(providerId);
      expect((await c.http().get(`${V1}/providers/${providerId}`).expect(200)).body.bookable).toBe(true);

      // Kiorly (Clinic) reports the listing SUSPENDED on the Marketplace
      Object.assign(c.kiorly.providers[0], { status: 'SUSPENDED', updatedAt: new Date(Date.now() + 1000).toISOString() });
      expect((await c.webhook('LISTING_STATUS_CHANGED', {}, { aggregateId: providerId })).status).toBe(200); // the signed Clinic webhook makes the provider pull the changed listing (the catalogue is provider-owned)
      expect((await c.prisma.provider.findUniqueOrThrow({ where: { id: providerId } })).status).toBe('SUSPENDED');
      expect(await searchIds()).not.toContain(providerId);
      const prof = await c.http().get(`${V1}/providers/${providerId}`);
      if (prof.status === 200) expect(prof.body.bookable).toBe(false); else expect(prof.status).toBe(404);
      const hold = await c.http().post(`${V1}/bookings`).set(patient).send({ providerId, typeId: 'typ_1', ...c.kiorly.slots[0] });
      expect(hold.status).toBeGreaterThanOrEqual(400);
      expect(await c.prisma.bookingIntent.count({ where: { providerId } })).toBe(0);

      // Business side of the same tenant is untouched: Kiorly Pay for kiorly-clinic (STANDALONE) still creates payments
      process.env.KX_PAY_ORCHESTRATION = 'true';
      const d = baseDoc();
      d.merchants = [{ id: 'm_ao_clinic', tenantRef: TENANT, product: 'kiorly-clinic', country: 'EG', operatingModel: 'STANDALONE', status: 'ACTIVE', kybStatus: 'PROVIDER_MANAGED_PENDING', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] }];
      d.routing.rules = [{ id: 'synth_only', match: {}, order: ['acct_synth_eg'] }];
      await activate(c, d);
      const pay = await signed(c, 'kiorly-clinic', 'POST', `${PAY_API}/payment-intents`, { merchantRef: { orgId: TENANT }, subject: { type: 'appointment', id: 'apt_in_clinic_1' }, amount: { amountMinor: 30000, currency: 'EGP' }, method: 'card' });
      expect(pay.status).toBe(201);

      // Clinic → platform events for that tenant are still accepted (Business commission/settlement keeps flowing)
      const wh = await c.webhook('COMMISSION_CHARGE_CREATED', { chargeId: 'chg_ao_c1', appointmentId: 'apt_in_clinic_1', amount: '30.00', currency: 'EGP', status: 'PENDING', tenantId: TENANT, clinicId: TENANT, decisionAmount: '30.00', disputeDeadline: '2026-12-30T00:00:00Z', feeBasisMinor: 30000 }, { aggregateId: 'apt_in_clinic_1', eventId: 'e_ao_c1' });
      expect([200, 202]).toContain(wh.status);

      // the Business console still manages the suspended provider; the Marketplace console sees it only as not bookable
      const biz = await staff(c, 'biz_super', ['business_super_admin']);
      const list = (await c.http().get(`${V1}/admin/providers`).query({ status: 'SUSPENDED' }).set(biz).expect(200)).body;
      expect(JSON.stringify(list)).toContain(providerId);
    });

    it('C2: a suspension does not rewrite history — an existing booking and its row survive the status change', async () => {
      const { providerId, patient } = await marketplaceFixture(c);
      const bookingId = await book(c, patient, providerId);
      const before = await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: bookingId } });
      Object.assign(c.kiorly.providers[0], { status: 'SUSPENDED', updatedAt: new Date(Date.now() + 1000).toISOString() });
      expect((await c.webhook('LISTING_STATUS_CHANGED', {}, { aggregateId: providerId })).status).toBe(200); // the signed Clinic webhook makes the provider pull the changed listing (the catalogue is provider-owned)
      const after = await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: bookingId } });
      expect({ id: after.id, providerId: after.providerId, startsAt: after.startsAt, createdAt: after.createdAt }).toEqual({ id: before.id, providerId: before.providerId, startsAt: before.startsAt, createdAt: before.createdAt });
      expect(JSON.stringify((await c.http().get(`${V1}/bookings/${bookingId}`).set(patient).expect(200)).body)).toContain(bookingId);
    });
  });

  describe('Scenario J — Control Center outage does not stop product APIs', () => {
    it('J1: with CONTROL_CENTER_ENABLED=false the CC APIs refuse while patient, provider and partner APIs keep answering; switching back restores CC', async () => {
      const { providerId, patient } = await marketplaceFixture(c);
      const owner = await staff(c, 'owner_1', ['platform_owner']);
      const sup = await staff(c, 'sup_1', ['support']);
      process.env.CONTROL_CENTER_ENABLED = 'false';

      const ccCalls: Array<[string, string, unknown?]> = [
        ['GET', `${CC}/markets`], ['GET', `${CC}/support-tickets`], ['GET', `${CC}/approvals-inbox`],
        ['POST', `${CC}/commercial-simulate`, { currentMrrMinor: 1, proposedMrrMinor: 2 }], ['POST', `${CC}/support-tickets`, { subject: 'during outage', market: 'EG' }],
      ];
      for (const [m, path, body] of ccCalls) {
        const h = path.includes('support-tickets') ? sup : owner;
        const r = await (m === 'GET' ? c.http().get(path).set(h) : c.http().post(path).set(h).send(body as object));
        expect({ path, m, status: r.status, code: r.body?.code }).toEqual({ path, m, status: 403, code: 'FEATURE_DISABLED' });
      }
      expect(await c.prisma.controlCenterSupportTicket.count()).toBe(0);
      const me = (await c.http().get(`${V1}/admin/internal/me`).set(owner).expect(200)).body;
      expect(me.controlCenter?.enabled).toBe(false);

      // patient product
      await c.http().get(`${V1}/health/ready`).expect(200);
      expect(await searchIds()).toContain(providerId);
      await c.http().get(`${V1}/providers/${providerId}`).expect(200);
      const bookingId = await book(c, patient, providerId);
      expect(JSON.stringify((await c.http().get(`${V1}/bookings`).set(patient).expect(200)).body)).toContain(bookingId);
      // provider product (Clinic → platform webhook) and product flag snapshot (HMAC product key)
      const wh = await c.webhook('COMMISSION_CHARGE_CREATED', { chargeId: 'chg_ao_j1', appointmentId: 'apt_j1', amount: '10.00', currency: 'EGP', status: 'PENDING', tenantId: 'org_ao_clinic', clinicId: 'org_ao_clinic', decisionAmount: '10.00', disputeDeadline: '2026-12-30T00:00:00Z', feeBasisMinor: 10000 }, { aggregateId: 'apt_j1', eventId: 'e_ao_j1' });
      expect([200, 202]).toContain(wh.status);
      const snapPath = `${V1}/control/v1/flags/snapshot`;
      await c.http().get(snapPath).query({ product: 'kiorly-clinic' }).set(productHeaders('kiorly-clinic', snapPath)).expect(200);
      // non-CC ops work continues too (the kill switch is scoped to the Control Center programme)
      await c.http().get(`${V1}/admin/bookings`).set(owner).expect(200);

      process.env.CONTROL_CENTER_ENABLED = 'true';
      await c.http().get(`${CC}/markets`).set(owner).expect(200);
      expect((await c.http().get(`${V1}/admin/internal/me`).set(owner).expect(200)).body.controlCenter?.enabled).toBe(true);
    });
  });
});
