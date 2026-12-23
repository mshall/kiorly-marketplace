import { signKiorlyRequest } from '@kiorly/contracts';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { PayReadsHandle } from '@kiorly/platform/pay/pay-public';
import { PassportCoverageService } from '../src/passport-finance/passport-coverage.service';
import { createCtx, TestCtx } from './harness';
import { activate, baseDoc } from './pay-orchestration-fixtures';

/**
 * PASSPORT_SCALE_01 s15/s16 phase 2 (ps-06), synthetic data only: the provider issues a plan for its own booking, the patient pays one instalment through a Kiorly Pay payment link
 * (sandbox adapter), and the provider records / the insurer verifies coverage. Hand calculation (EGP minor units): plan 100000 in 3 = 33334 + 33333 + 33333;
 * after instalment 1 is captured (33334) the remainder asked for on instalment 2 is 33333; after that the plan has 66667 paid and 33333 outstanding.
 */
describe('passport finance: provider issuing, instalment payment link, coverage writers', () => {
  let c: TestCtx;
  const CLINIC = { key: 'kx_dev_client', secret: 'kx_dev_webhook_secret' };
  const PF = '/api/v1/partner/passport'; const ME = '/api/v1/me/passport';
  const ORG = 'org_alpha'; const P = 'kiorex';
  const mfa = () => ({ acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) });
  const tok = async (sub: string, roles = ['patient'], claims: Record<string, unknown> = {}) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims })}` });
  const signed = (method: 'GET' | 'POST', path: string, body?: object, org = ORG) => {
    const raw = body ? JSON.stringify(body) : '';
    const s = signKiorlyRequest({ clientKey: CLINIC.key, clientSecret: CLINIC.secret, method, path, body: raw });
    const headers = { ...s.headers, 'X-Kiorly-Org-Ref': org, 'content-type': 'application/json' };
    return method === 'GET' ? c.http().get(path).set(headers) : c.http().post(path).set(headers).send(raw);
  };
  const due = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const plan = (o: Record<string, unknown> = {}) => ({ bookingId: 'bk_ps06', idempotencyKey: 'ps06-plan-0001', kind: 'INSTALLMENTS', totalMinor: 100000, sellerName: 'Al Noor Clinic', count: 3, firstDueAt: due(1), intervalDays: 30, serviceLabel: 'Orthodontic plan', ...o });

  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.KX_PASSPORT_PAYLINK_SPLIT = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); }, 120_000);
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.KX_PASSPORT_PAYLINK_SPLIT; delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; await c.app.close(); });
  beforeEach(async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true';
    await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate();
    const d = baseDoc();
    d.merchants.push({ id: 'm_ps06', tenantRef: ORG, product: P, country: 'EG', operatingModel: 'MARKETPLACE', status: 'ACTIVE', kybStatus: 'PROVIDER_MANAGED_PENDING', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] } as never);
    await activate(c, d);
    await c.prisma.bookingIntent.create({ data: { id: 'bk_ps06', sub: 'sub_patient', providerId: 'p1', clinicId: ORG, clinicianId: 'd1', typeId: 't1', startsAt: new Date(Date.now() + 5 * 86_400_000), endsAt: new Date(Date.now() + 5 * 86_400_000 + 1800_000), status: 'CONFIRMED', currency: 'EGP' } });
    await c.prisma.bookingIntent.create({ data: { id: 'bk_other', sub: 'sub_patient', providerId: 'p2', clinicId: 'org_beta', clinicianId: 'd2', typeId: 't1', startsAt: new Date(Date.now() + 5 * 86_400_000), endsAt: new Date(Date.now() + 5 * 86_400_000 + 1800_000), status: 'CONFIRMED', currency: 'EGP' } });
  });

  it('flag off: provider issuing answers 403 FEATURE_DISABLED', async () => {
    delete process.env.KX_PAY_ORCHESTRATION;
    expect((await signed('POST', `${PF}/finance/plans`, plan()).expect(403)).body.code).toBe('FEATURE_DISABLED');
  });

  it('issuing: exact schedule 33334/33333/33333, idempotent on the key, refused for another organisation\'s booking, invalid plans named', async () => {
    const r = (await signed('POST', `${PF}/finance/plans`, plan()).expect(201)).body;
    expect(r.installments.map((i: { amountMinor: number }) => i.amountMinor)).toEqual([33334, 33333, 33333]);
    expect(r.installments.reduce((s: number, i: { amountMinor: number }) => s + i.amountMinor, 0)).toBe(100000);
    const again = (await signed('POST', `${PF}/finance/plans`, plan()).expect(201)).body;
    expect(again.id).toBe(r.id);
    expect(await c.prisma.passportPaymentPlan.count()).toBe(1);
    expect((await signed('POST', `${PF}/finance/plans`, plan({ totalMinor: 99999 })).expect(409)).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await signed('POST', `${PF}/finance/plans`, plan({ bookingId: 'bk_other', idempotencyKey: 'ps06-plan-0002' })).expect(404)).body.code).toBe('BOOKING_NOT_FOUND');
    expect((await signed('POST', `${PF}/finance/plans`, plan({ idempotencyKey: 'ps06-plan-0003', firstDueAt: '2020-01-01' })).expect(400)).body.code).toBe('DUE_IN_PAST');
    expect((await signed('POST', `${PF}/finance/plans`, plan({ idempotencyKey: 'ps06-plan-0004', kind: 'INVOICE', count: 3 })).expect(400)).body.code).toBe('COUNT_KIND_MISMATCH');
    const view = (await signed('GET', `${PF}/finance/plans/${r.id}`).expect(200)).body;
    expect(view.totals).toMatchObject({ paidMinor: 0, outstandingMinor: 100000, state: 'UNPAID' });
    expect(JSON.stringify(view)).not.toContain('sub_patient'); // money and state only
    await signed('GET', `${PF}/finance/plans/${r.id}`, undefined, 'org_beta').expect(404);
  });

  it('payment link: remainder of one instalment, same link until it settles, bound to the instalment, then the next instalment asks 33333', async () => {
    const issued = (await signed('POST', `${PF}/finance/plans`, plan()).expect(201)).body;
    const me = await tok('sub_patient');
    const l1 = (await c.http().post(`${ME}/finance/plans/${issued.id}/installments/1/pay-link`).set(me).expect(201)).body;
    expect(l1).toMatchObject({ seq: 1, amountMinor: 33334, currency: 'EGP' });
    const l1b = (await c.http().post(`${ME}/finance/plans/${issued.id}/installments/1/pay-link`).set(me).expect(201)).body;
    expect(l1b.paymentId).toBe(l1.paymentId); // repeat is the same payment, never a second charge
    const bound = await c.prisma.passportPlanInstallment.findUnique({ where: { planId_seq: { planId: issued.id, seq: 1 } } });
    expect(bound?.paymentIntentIds).toEqual([l1.paymentId]);
    // delayed charge: created, not captured => nothing paid, the plan still owes everything, the charge shows as pending-free (CREATED is not yet a charge)
    let center = (await c.http().get(`${ME}/finance`).set(me).expect(200)).body;
    expect(center.plans[0].totals).toMatchObject({ paidMinor: 0, outstandingMinor: 100000 });
    await c.prisma.paymentIntent.update({ where: { id: l1.paymentId }, data: { status: 'CAPTURED', capturedAt: new Date() } });
    center = (await c.http().get(`${ME}/finance`).set(me).expect(200)).body;
    expect(center.plans[0].totals).toMatchObject({ paidMinor: 33334, outstandingMinor: 66666, state: 'PARTIAL' });
    expect(center.plans[0].reconciled).toBe(true);
    await c.http().post(`${ME}/finance/plans/${issued.id}/installments/1/pay-link`).set(me).expect(409); // instalment 1 is covered
    const l2 = (await c.http().post(`${ME}/finance/plans/${issued.id}/installments/2/pay-link`).set(me).expect(201)).body;
    expect(l2.amountMinor).toBe(33333);
    await c.prisma.paymentIntent.update({ where: { id: l2.paymentId }, data: { status: 'CAPTURED', capturedAt: new Date() } });
    center = (await c.http().get(`${ME}/finance`).set(me).expect(200)).body;
    expect(center.plans[0].totals).toMatchObject({ paidMinor: 66667, outstandingMinor: 33333 });
    expect(center.plans[0].installments.map((i: { paidMinor: number }) => i.paidMinor)).toEqual([33334, 33333, 0]);
    const prov = (await signed('GET', `${PF}/finance/plans/${issued.id}`).expect(200)).body;
    expect(prov.totals).toMatchObject({ paidMinor: 66667, outstandingMinor: 33333 });
  });

  describe('payer association with the Pay owner (split: fail closed)', () => {
    const link = (id: string, who: string) => c.http().post(`${ME}/finance/plans/${id}/installments/1/pay-link`);
    const issuedPlan = async () => {
      const issued = (await signed('POST', `${PF}/finance/plans`, plan()).expect(201)).body;
      await c.prisma.passportPaymentPlan.update({ where: { id: issued.id }, data: { payerSub: 'sub_family' } });
      return issued.id as string;
    };

    it('gated by default while Pay is owned by another service: 503 PASSPORT_PAYLINK_SPLIT_GATED and nothing is created', async () => {
      const id = await issuedPlan();
      delete process.env.KX_PASSPORT_PAYLINK_SPLIT;
      try {
        expect((await link(id, 'p').set(await tok('sub_patient')).expect(503)).body.code).toBe('PASSPORT_PAYLINK_SPLIT_GATED');
        expect(await c.prisma.paymentIntent.count()).toBe(0);
      } finally { process.env.KX_PASSPORT_PAYLINK_SPLIT = 'true'; }
    });

    it('the payer is attached to the payment the link opens; the same payer asking again is a success, not an error', async () => {
      const id = await issuedPlan();
      const l = (await link(id, 'p').set(await tok('sub_patient')).expect(201)).body;
      expect((await c.prisma.paymentIntent.findUnique({ where: { id: l.paymentId } }))?.sub).toBe('sub_patient');
      expect((await link(id, 'p').set(await tok('sub_patient')).expect(201)).body.paymentId).toBe(l.paymentId);
    });

    it('a conflicting payer is refused with 409 PASSPORT_PAYER_CONFLICT, gets no link, and never overwrites the payer who holds the payment', async () => {
      const id = await issuedPlan();
      const l = (await link(id, 'p').set(await tok('sub_patient')).expect(201)).body;
      const res = await link(id, 'f').set(await tok('sub_family')).expect(409); // same instalment, same open charge: it already belongs to sub_patient
      expect(res.body.code).toBe('PASSPORT_PAYER_CONFLICT');
      expect(res.body.url).toBeUndefined();
      expect(res.body.paymentId).toBeUndefined(); // never the first payer's link or payment id
      expect(await c.prisma.paymentIntent.count()).toBe(1); // and no second charge was opened for the instalment
      expect((await c.prisma.paymentIntent.findUnique({ where: { id: l.paymentId } }))?.sub).toBe('sub_patient');
      expect((await link(id, 'p').set(await tok('sub_patient')).expect(201)).body.paymentId).toBe(l.paymentId); // the first payer still has the same link
    });

    it('a payment the owner cannot find is unknown, not settled: the retry mints no second link', async () => {
      const id = await issuedPlan();
      const me = await tok('sub_patient');
      const l = (await link(id, 'p').set(me).expect(201)).body;
      await c.prisma.paymentIntent.delete({ where: { id: l.paymentId } }); // the owner no longer answers for the bound payment
      for (let i = 0; i < 2; i++) {
        const res = await link(id, 'p').set(me).expect(503);
        expect(res.body.code).toBe('PASSPORT_PAYMENT_STATE_UNKNOWN');
        expect(res.body.url).toBeUndefined();
      }
      expect(await c.prisma.paymentIntent.count()).toBe(0); // nothing new was opened
    });

    it('a failed claim returns no link, and the retry completes the association even though the intent id was already recorded on the instalment', async () => {
      const id = await issuedPlan();
      const spy = jest.spyOn(PayReadsHandle.prototype, 'claimSub').mockRejectedValue(Object.assign(new Error('owner down'), { status: 502 }));
      try {
        const down = await link(id, 'p').set(await tok('sub_patient')); expect(down.status).toBeGreaterThanOrEqual(500); expect(down.body.url).toBeUndefined();
      } finally { spy.mockRestore(); }
      const intent = await c.prisma.paymentIntent.findFirstOrThrow({});
      expect(intent.sub).toBeNull(); // the charge exists, nobody holds it yet
      // partial persistence from an older run: the id is recorded on the instalment but the claim never happened
      await c.prisma.passportPlanInstallment.update({ where: { planId_seq: { planId: id, seq: 1 } }, data: { paymentIntentIds: [intent.id] } });
      const l = (await link(id, 'p').set(await tok('sub_patient')).expect(201)).body;
      expect(l.paymentId).toBe(intent.id);
      expect((await c.prisma.paymentIntent.findUnique({ where: { id: intent.id } }))?.sub).toBe('sub_patient');
      expect(await c.prisma.paymentIntent.count()).toBe(1);
    });

    it('a payment the owner does not hold fails closed: 503 PASSPORT_PAYER_CLAIM_FAILED, no link', async () => {
      const id = await issuedPlan();
      const { notFound } = await import('@kiorly/platform/common/errors');
      const spy = jest.spyOn(PayReadsHandle.prototype, 'claimSub').mockRejectedValueOnce(notFound('PAY_CLAIM_NOT_FOUND', 'Payment not found'));
      try {
        const res = await link(id, 'p').set(await tok('sub_patient')).expect(503);
        expect(res.body.code).toBe('PASSPORT_PAYER_CLAIM_FAILED');
        expect(res.body.url).toBeUndefined();
      } finally { spy.mockRestore(); }
    });

    it('two concurrent requests for the same instalment open one payment and attach the payer once', async () => {
      const id = await issuedPlan();
      const me = await tok('sub_patient');
      const [a, b] = await Promise.all([link(id, 'p').set(me), link(id, 'p').set(me)]);
      const ok = [a, b].filter((r) => r.status === 201);
      expect(ok.length).toBeGreaterThanOrEqual(1); // the other is either the same link or refused while the first is in flight (409), never a second payment
      const again = (await link(id, 'p').set(me).expect(201)).body; // the retry converges on the same payment
      expect(again.paymentId).toBe(ok[0].body.paymentId);
      expect(await c.prisma.paymentIntent.count()).toBe(1);
      expect((await c.prisma.paymentIntent.findUnique({ where: { id: again.paymentId } }))?.sub).toBe('sub_patient');
      expect((await c.prisma.passportPlanInstallment.findUnique({ where: { planId_seq: { planId: id, seq: 1 } } }))?.paymentIntentIds).toEqual([again.paymentId]);
    });
  });

  it('a seller with no active Kiorly Pay merchant cannot be paid: 409, no payment created', async () => {
    const issued = (await signed('POST', `${PF}/finance/plans`, plan()).expect(201)).body;
    await c.prisma.passportPaymentPlan.update({ where: { id: issued.id }, data: { sellerOrgId: 'org_no_merchant' } });
    expect((await c.http().post(`${ME}/finance/plans/${issued.id}/installments/1/pay-link`).set(await tok('sub_patient')).expect(409)).body.code).toBe('SELLER_NOT_ENABLED_FOR_PAY');
    expect(await c.prisma.paymentIntent.count()).toBe(0);
  });

  it('a failed charge frees the instalment for a fresh link; a stranger and an unknown instalment get 404; a quote is not payable', async () => {
    const issued = (await signed('POST', `${PF}/finance/plans`, plan()).expect(201)).body;
    const me = await tok('sub_patient');
    const l1 = (await c.http().post(`${ME}/finance/plans/${issued.id}/installments/1/pay-link`).set(me).expect(201)).body;
    await c.prisma.paymentIntent.update({ where: { id: l1.paymentId }, data: { status: 'FAILED' } });
    const retry = (await c.http().post(`${ME}/finance/plans/${issued.id}/installments/1/pay-link`).set(me).expect(201)).body;
    expect(retry.paymentId).not.toBe(l1.paymentId);
    expect(retry.amountMinor).toBe(33334);
    await c.http().post(`${ME}/finance/plans/${issued.id}/installments/1/pay-link`).set(await tok('sub_other')).expect(404);
    await c.http().post(`${ME}/finance/plans/${issued.id}/installments/13/pay-link`).set(me).expect(400);
    await c.http().post(`${ME}/finance/plans/${issued.id}/installments/9/pay-link`).set(me).expect(404);
    const q = (await signed('POST', `${PF}/finance/plans`, plan({ idempotencyKey: 'ps06-quote-01', kind: 'QUOTE', count: 1 })).expect(201)).body;
    expect((await c.http().post(`${ME}/finance/plans/${q.id}/installments/1/pay-link`).set(me).expect(409)).body.code).toBe('PLAN_NOT_PAYABLE');
  });

  it('cancel: allowed with no payments, refused once a payment exists', async () => {
    const a = (await signed('POST', `${PF}/finance/plans`, plan()).expect(201)).body;
    expect((await signed('POST', `${PF}/finance/plans/${a.id}/cancel`, {}).expect(200)).body.status).toBe('CANCELLED');
    const b = (await signed('POST', `${PF}/finance/plans`, plan({ idempotencyKey: 'ps06-plan-0009' })).expect(201)).body;
    const l = (await c.http().post(`${ME}/finance/plans/${b.id}/installments/1/pay-link`).set(await tok('sub_patient')).expect(201)).body;
    await c.prisma.paymentIntent.update({ where: { id: l.paymentId }, data: { status: 'CAPTURED', capturedAt: new Date() } });
    expect((await signed('POST', `${PF}/finance/plans/${b.id}/cancel`, {}).expect(409)).body.code).toBe('PLAN_HAS_PAYMENTS');
  });

  describe('coverage writers', () => {
    beforeEach(async () => {
      const admin = await tok('root_1', ['super_admin'], mfa());
      await c.http().put('/api/v1/admin/flags/kiorly.patient_insurance/gate').set(admin).send({ gateId: 'PS06-TEST', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.invalid/test-fixture' });
      c.flags.invalidate();
    });
    const rec = (o: Record<string, unknown> = {}) => ({ bookingId: 'bk_ps06', insurerName: 'MedNet', networkName: 'MedNet Gold', validFrom: '2026-01-01', validUntil: '2027-12-31', benefits: [{ serviceCode: 'DENTAL_EXAM', covered: true, copayMinor: 15000 }], ...o });

    it('provider records PROVIDER_RECORDED for its own booking\'s patient; repeat updates the same row; another organisation\'s booking is 404', async () => {
      const r = (await signed('POST', `${PF}/coverage`, rec()).expect(200)).body;
      expect(r.source).toBe('PROVIDER_RECORDED');
      const again = (await signed('POST', `${PF}/coverage`, rec({ claimRefs: ['CLM-1'] })).expect(200)).body;
      expect(again.id).toBe(r.id);
      const row = await c.prisma.passportCoverage.findUniqueOrThrow({ where: { id: r.id } });
      expect(row).toMatchObject({ holderSub: 'sub_patient', source: 'PROVIDER_RECORDED', recordedBy: `org:${ORG}` });
      expect(row.claimRefs).toEqual(['CLM-1']);
      expect(await c.prisma.passportCoverage.count()).toBe(1);
      expect((await signed('POST', `${PF}/coverage`, rec({ bookingId: 'bk_other' })).expect(404)).body.code).toBe('BOOKING_NOT_FOUND');
      const e = (await c.http().get(`${ME}/coverage/${r.id}/eligibility?service=DENTAL_EXAM`).set(await tok('sub_patient')).expect(200)).body;
      expect(e).toMatchObject({ outcome: 'UNVERIFIED', basis: { source: 'PROVIDER_RECORDED' }, reimbursementPromised: false });
    });

    it('insurer verification makes it VERIFIED (approved, copay 15000); a provider change to the terms drops it back; a wrong insurer or future answer is refused', async () => {
      const r = (await signed('POST', `${PF}/coverage`, rec()).expect(200)).body;
      const svc = c.get(PassportCoverageService);
      await expect(svc.applyInsurerVerification(r.id, { insurerRef: 'MN-1', verifiedAt: new Date(Date.now() - 3600_000), insurerName: 'Axa', decision: 'ACTIVE' })).rejects.toMatchObject({ code: 'INSURER_MISMATCH' });
      await expect(svc.applyInsurerVerification(r.id, { insurerRef: 'MN-1', verifiedAt: new Date(Date.now() + 86_400_000), insurerName: 'MedNet', decision: 'ACTIVE' })).rejects.toMatchObject({ code: 'VERIFIED_IN_FUTURE' });
      await svc.applyInsurerVerification(r.id, { insurerRef: 'MN-1', verifiedAt: new Date(Date.now() - 3600_000), insurerName: 'MedNet', decision: 'ACTIVE' });
      const me = await tok('sub_patient');
      expect((await c.http().get(`${ME}/coverage/${r.id}/eligibility?service=DENTAL_EXAM`).set(me).expect(200)).body).toMatchObject({ outcome: 'APPROVED', expectedCopayMinor: 15000, basis: { source: 'VERIFIED' }, reimbursementPromised: false });
      const drop = (await signed('POST', `${PF}/coverage`, rec({ validUntil: '2028-12-31' })).expect(200)).body;
      expect(drop).toMatchObject({ source: 'PROVIDER_RECORDED', verificationReset: true });
      expect((await c.http().get(`${ME}/coverage/${r.id}/eligibility?service=DENTAL_EXAM`).set(me).expect(200)).body.outcome).toBe('UNVERIFIED');
      await svc.applyInsurerVerification(r.id, { insurerRef: 'MN-2', verifiedAt: new Date(Date.now() - 60_000), insurerName: 'MedNet', decision: 'INACTIVE' });
      expect((await c.http().get(`${ME}/coverage/${r.id}/eligibility?service=DENTAL_EXAM`).set(me).expect(200)).body.outcome).toBe('EXPIRED');
    });
  });
});
