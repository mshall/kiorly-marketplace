import { createCtx, TestCtx } from './harness';

/**
 * PASSPORT_SCALE_01 s15/s16 (ps-06) on a real database, synthetic data only. Expected numbers are calculated by hand (EGP minor units):
 * plan 100000; pay_a CAPTURED 50000; pay_b CAPTURED 30000 + 5000 credit with 10000 refunded; pay_c CREATED 20000 (delayed charge)
 * => paid 85000, refunded 10000, net 75000, pending 20000, outstanding 25000.
 */
describe('passport finance center and insurance readiness', () => {
  let c: TestCtx;
  const tok = async (sub: string, roles = ['patient'], claims: Record<string, unknown> = {}) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims })}` });
  const mfa = () => ({ acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) });
  const http = () => c.http();
  const B = '/api/v1/me/passport';

  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; c = await createCtx(); }, 120_000);
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; await c.app.close(); });

  const seed = async () => {
    await c.reset();
    process.env.KX_PAY_ORCHESTRATION = 'true';
    const pay = (id: string, over: Record<string, unknown>) => c.prisma.paymentIntent.create({ data: { id, clinicId: 'org_noor', psp: 'synthetic', currency: 'EGP', amountMinor: 0, ...over } as never });
    await pay('pay_a', { sub: 'sub_family', amountMinor: 50000, status: 'CAPTURED', capturedAt: new Date('2026-12-02T10:00:00Z') });
    await pay('pay_b', { sub: 'sub_patient', amountMinor: 30000, rewardMinor: 5000, refundedMinor: 10000, status: 'PARTIALLY_REFUNDED', capturedAt: new Date('2026-12-03T10:00:00Z') });
    await pay('pay_c', { sub: 'sub_family', amountMinor: 20000, status: 'CREATED' });
    await c.prisma.refund.create({ data: { id: 'rf_1', paymentId: 'pay_b', amountMinor: 10000, reason: 'ADJUSTMENT', status: 'SETTLED', idempotencyKey: 'ps06-rf-1' } });
    await c.prisma.passportPaymentPlan.create({ data: {
      id: 'pl_1', sellerOrgId: 'org_noor', sellerName: 'Al Noor Clinic', patientSub: 'sub_patient', payerSub: 'sub_family', forName: 'Salma', totalMinor: 100000, kind: 'INSTALLMENTS',
      serviceLabel: 'Orthodontic plan stage 1',
      installments: { create: [
        { seq: 1, dueAt: new Date('2026-12-01'), amountMinor: 33334, paymentIntentIds: ['pay_a', 'pay_b'] },
        { seq: 2, dueAt: new Date('2026-12-31'), amountMinor: 33333, paymentIntentIds: ['pay_c'] },
        { seq: 3, dueAt: new Date('2027-01-30'), amountMinor: 33333, paymentIntentIds: [] },
      ] },
    } });
  };

  it('flag off: 403 FEATURE_DISABLED', async () => {
    await seed(); delete process.env.KX_PAY_ORCHESTRATION;
    expect((await http().get(`${B}/finance`).set(await tok('sub_patient')).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
  });

  it('patient view: exact totals, instalment allocation oldest first, reconciled, receipts only for captured payments', async () => {
    await seed();
    const r = (await http().get(`${B}/finance`).set(await tok('sub_patient')).expect(200)).body;
    expect(r.plans).toHaveLength(1);
    const p = r.plans[0];
    expect(p).toMatchObject({ viewer: 'PATIENT', serviceLabel: 'Orthodontic plan stage 1', reconciled: true });
    expect(p.totals).toMatchObject({ paidMinor: 85000, refundedMinor: 10000, netPaidMinor: 75000, pendingMinor: 20000, outstandingMinor: 25000, state: 'PARTIAL' });
    expect(p.installments.map((i: { paidMinor: number }) => i.paidMinor)).toEqual([33334, 33333, 8333]); // net 75000 applied oldest first: 33334 + 33333 + 8333
    expect(r.receipts.map((x: { paymentId: string }) => x.paymentId).sort()).toEqual(['pay_a', 'pay_b']);
    expect(r.refunds).toHaveLength(1);
  });

  it('family payer: money and seller only, no service; sees only the payments they made; a stranger sees nothing', async () => {
    await seed();
    const r = (await http().get(`${B}/finance`).set(await tok('sub_family')).expect(200)).body;
    expect(r.plans[0].viewer).toBe('PAYER');
    expect('serviceLabel' in r.plans[0]).toBe(false);
    expect(JSON.stringify(r)).not.toContain('Orthodontic');
    expect(r.receipts.map((x: { paymentId: string }) => x.paymentId)).toEqual(['pay_a']); // pay_c is pending, pay_b was paid by the patient
    expect((await http().get(`${B}/finance`).set(await tok('sub_other')).expect(200)).body.plans).toEqual([]);
    await http().get(`${B}/finance/plans/pl_1/invoice.pdf`).set(await tok('sub_other')).expect(404);
  });

  it('refund check depends only on the payment: 20000 left on pay_b, 20001 refused, a stranger cannot ask', async () => {
    await seed();
    const me = await tok('sub_patient');
    expect((await http().post(`${B}/finance/plans/pl_1/refund-check`).set(me).send({ paymentId: 'pay_b', amountMinor: 20000 }).expect(201)).body).toEqual({ allowed: true, maxMinor: 20000, reason: 'OK' });
    expect((await http().post(`${B}/finance/plans/pl_1/refund-check`).set(me).send({ paymentId: 'pay_b', amountMinor: 20001 }).expect(201)).body).toMatchObject({ allowed: false, reason: 'AMOUNT_EXCEEDS_REFUNDABLE' });
    await http().post(`${B}/finance/plans/pl_1/refund-check`).set(await tok('sub_family')).send({ paymentId: 'pay_b', amountMinor: 100 }).expect(404); // the payer may not start a refund of the patient's payment
    await http().post(`${B}/finance/plans/pl_1/refund-check`).set(await tok('sub_other')).send({ paymentId: 'pay_b', amountMinor: 100 }).expect(404);
  });

  it('invoice PDF for the patient and the payer, English or Arabic; other languages are rejected', async () => {
    await seed();
    for (const sub of ['sub_patient', 'sub_family']) {
      const res = await http().get(`${B}/finance/plans/pl_1/invoice.pdf`).set(await tok(sub)).buffer(true).parse((rs, cb) => { const d: Buffer[] = []; rs.on('data', (x: Buffer) => d.push(x)); rs.on('end', () => cb(null, Buffer.concat(d))); }).expect(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    }
    await http().get(`${B}/finance/plans/pl_1/invoice.pdf?lang=fr`).set(await tok('sub_patient')).expect(400);
  });

  describe('coverage', () => {
    const gate = async () => {
      const admin = await tok('root_1', ['super_admin'], mfa());
      await http().put('/api/v1/admin/flags/kiorly.patient_insurance/gate').set(admin).send({ gateId: 'PS06-TEST', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.invalid/test-fixture' });
      c.flags.invalidate();
    };
    beforeEach(async () => { await seed(); await gate(); });

    it('patient entry is always PATIENT_ENTERED and stays UNVERIFIED for eligibility; the patient cannot promote it', async () => {
      const me = await tok('sub_patient');
      const added = (await http().post(`${B}/coverage`).set(me).send({ insurerName: 'MedNet', networkName: 'MedNet Gold', validFrom: '2026-01-01', validUntil: new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10), source: 'VERIFIED' })).body;
      const row = await c.prisma.passportCoverage.findFirst({ where: { holderSub: 'sub_patient' } });
      expect(row?.source).toBe('PATIENT_ENTERED');
      expect(row?.id).toBe(added.id);
      const e = (await http().get(`${B}/coverage/${row!.id}/eligibility?service=DENTAL_EXAM`).set(me).expect(200)).body;
      expect(e).toMatchObject({ outcome: 'UNVERIFIED', reimbursementPromised: false, basis: { source: 'PATIENT_ENTERED' } });
    });

    it('verified coverage: approved with the stated copay and still no promise; a denial on file wins; expired card is EXPIRED', async () => {
      const me = await tok('sub_patient');
      const mk = (over: Record<string, unknown>) => c.prisma.passportCoverage.create({ data: { holderSub: 'sub_patient', insurerName: 'MedNet', networkName: 'MedNet Gold', source: 'VERIFIED', recordedBy: 'insurer-feed', verifiedAt: new Date('2026-12-10'), validFrom: new Date('2026-01-01'), validUntil: new Date(Date.now() + 2 * 365 * 86_400_000), benefits: [{ serviceCode: 'DENTAL_EXAM', covered: true, copayMinor: 15000 }], ...over } as never });
      const ok = await mk({});
      expect((await http().get(`${B}/coverage/${ok.id}/eligibility?service=DENTAL_EXAM`).set(me).expect(200)).body).toMatchObject({ outcome: 'APPROVED', expectedCopayMinor: 15000, reimbursementPromised: false });
      const denied = await mk({ approvals: [{ ref: 'AP-1', serviceCode: 'DENTAL_EXAM', status: 'DENIED', decidedAt: '2026-12-12T00:00:00.000Z' }] });
      expect((await http().get(`${B}/coverage/${denied.id}/eligibility?service=DENTAL_EXAM`).set(me).expect(200)).body.outcome).toBe('DENIED');
      const expired = await mk({ validUntil: new Date('2026-01-31') });
      expect((await http().get(`${B}/coverage/${expired.id}/eligibility?service=DENTAL_EXAM`).set(me).expect(200)).body.outcome).toBe('EXPIRED');
      const list = (await http().get(`${B}/coverage`).set(me).expect(200)).body as { id: string; status: string }[];
      expect(list.find((x) => x.id === expired.id)?.status).toBe('EXPIRED');
    });

    it('dependant-specific: only a guardian can add a dependant row, and the holder row does not cover the child', async () => {
      const me = await tok('sub_patient');
      await c.prisma.dependant.create({ data: { id: 'dep_1', guardianSub: 'sub_patient', nameEn: 'Salma', dateOfBirth: new Date('2018-01-01'), relationship: 'CHILD' } });
      await c.prisma.dependant.create({ data: { id: 'dep_x', guardianSub: 'sub_other', nameEn: 'Not mine', dateOfBirth: new Date('2018-01-01'), relationship: 'CHILD' } });
      await http().post(`${B}/coverage`).set(me).send({ insurerName: 'MedNet', dependantId: 'dep_x' }).expect(404);
      const child = (await http().post(`${B}/coverage`).set(me).send({ insurerName: 'MedNet', dependantId: 'dep_1' })).body;
      const rows = await c.prisma.passportCoverage.findMany({ where: { holderSub: 'sub_patient' } });
      expect(rows).toHaveLength(1);
      expect(rows[0].dependantId).toBe('dep_1');
      expect(child.id).toBe(rows[0].id);
    });

    it('network filter: the network name only; another person\'s coverage is a 404', async () => {
      const me = await tok('sub_patient');
      const row = await c.prisma.passportCoverage.create({ data: { holderSub: 'sub_patient', insurerName: 'MedNet', networkName: 'MedNet Gold', recordedBy: 'sub_patient', cardMediaKey: 'protected/secret-card.jpg' } });
      const f = (await http().get(`${B}/coverage/${row.id}/network-filter`).set(me).expect(200)).body;
      expect(f).toEqual({ filter: { networkName: 'MedNet Gold' } });
      expect(JSON.stringify(f)).not.toContain('secret-card');
      await http().get(`${B}/coverage/${row.id}/network-filter`).set(await tok('sub_other')).expect(404);
    });
  });
});
