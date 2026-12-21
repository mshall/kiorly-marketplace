import { signKiorlyRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from '../test/harness';
import { FakePartner } from '../test/fake-partner';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { activate, API as PAY_API, baseDoc, signed } from '../test/pay-orchestration-fixtures';
import { Auth, CC, capturedDeposit, marketplaceFixture, PHI_MARKER, sharedClinicalRecord, staff, V1 } from '../test/control-center-ao-helpers';

/**
 * Control Center A–O business acceptance (master prompt §38): money and export scenarios B, E, F, G, N, O.
 * Money runs ONLY on the sandbox: PSP_MODE=sandbox-fake (test/env-setup.ts) and the synthetic orchestration adapter. Gate D / live PSP stays closed and is never touched.
 */
describe('Control Center A–O acceptance: money and exports (real API, sandbox PSP)', () => {
  let c: TestCtx;
  const flush = async () => { for (let i = 0; i < 4; i++) await c.get(OutboxService).processBatch(200); };
  const PAY = `${V1}/admin/payments`;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); });
  afterEach(() => { delete process.env.KX_PAY_ORCHESTRATION; });

  const unbalanced = () => c.prisma.$queryRaw<{ txId: string }[]>`SELECT "txId" FROM "LedgerEntry" GROUP BY "txId" HAVING SUM("debitMinor") <> SUM("creditMinor")`;
  const refund = (h: Auth, paymentId: string, amountMinor: number | undefined, reason: string) => c.http().post(`${PAY}/refund`).set(h).send({ paymentId, reason, ...(amountMinor ? { amountMinor } : {}) });

  describe('Scenario F — Financial refund (sandbox; Gate D stays closed)', () => {
    // #158 landed @StepUp on POST admin/payments/refund. F2 asserts STEP_UP_REQUIRED for missing/stale MFA.
    // Live PSP / Gate D remains closed (PSP_MODE=sandbox-fake); Control Center does not flip Gate D.
    it('F1: only authorized ops roles execute a refund; it is idempotent, capped at the capture, audited, ledger-balanced, and visible to finance', async () => {
      expect(process.env.PSP_MODE).toBe('sandbox-fake');
      const { providerId, patient } = await marketplaceFixture(c, { depositAmount: 150 });
      const { paymentId, checkoutUrl } = await capturedDeposit(c, patient, providerId);
      expect(checkoutUrl).toContain('/pay/fake-checkout/');
      expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe('CAPTURED');

      // refused principals: no refund row, no money moved
      const refused: Array<[string, string[], string?]> = [
        ['fin_1', ['finance']], ['mkt_1', ['marketing']], ['sup_1', ['support']], ['kfin_1', ['kiorly_finance']],
        ['mx_super', ['marketplace_super_admin']], ['biz_super', ['business_super_admin']], ['ops_sa', ['ops_admin'], 'SA'],
      ];
      for (const [sub, roles, market] of refused) {
        const r = await refund(await staff(c, sub, roles, { market }), paymentId, 5000, 'scenario F refused');
        expect({ roles, market, status: r.status }).toEqual({ roles, market, status: 403 });
      }
      expect((await refund(await c.as('sub_ao_patient'), paymentId, 5000, 'patient self refund')).status).toBe(403);
      expect(await c.prisma.refund.count()).toBe(0);

      const ops = await staff(c, 'ops_eg', ['ops_admin'], { market: 'EG' });
      const r1 = await refund(ops, paymentId, 5000, 'goodwill partial').expect(200);
      const r1b = await refund(ops, paymentId, 5000, 'goodwill partial').expect(200);
      expect(r1b.body.id).toBe(r1.body.id);
      expect(await c.prisma.refund.count({ where: { paymentId } })).toBe(1);
      const over = await refund(ops, paymentId, 20000, 'too much');
      expect(over.status).toBeGreaterThanOrEqual(400);
      expect(await c.prisma.refund.count({ where: { paymentId } })).toBe(1);
      await flush();
      await refund(ops, paymentId, 10000, 'rest of deposit').expect(200);
      await flush();
      const again = await refund(ops, paymentId, undefined, 'nothing left');
      expect(again.status).toBeGreaterThanOrEqual(400);
      expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: paymentId } })).refundedMinor).toBe(15000);

      const audits = await c.prisma.auditLog.findMany({ where: { action: 'pay.ops_refund', resourceId: paymentId } });
      expect(audits.length).toBeGreaterThanOrEqual(3);
      expect(new Set(audits.map((a) => a.actor))).toEqual(new Set(['ops_eg']));
      expect(await unbalanced()).toEqual([]);

      const fin = await staff(c, 'fin_1', ['finance']);
      const list = (await c.http().get(`${PAY}/refunds`).set(fin).expect(200)).body;
      expect(list.items.map((x: { paymentId: string }) => x.paymentId)).toEqual([paymentId, paymentId]);
      const det = (await c.http().get(`${PAY}/transactions/${paymentId}`).set(fin).expect(200)).body;
      expect(det.payment).toMatchObject({ refundedMinor: 15000 });
      expect(JSON.stringify({ list, det })).not.toMatch(/sub_ao_patient|Synthetic Patient/);
    });

    it('F2: POST admin/payments/refund requires a fresh MFA step-up; missing or stale MFA yields 401 STEP_UP_REQUIRED and moves no money (sandbox only)', async () => {
      expect(process.env.PSP_MODE).toBe('sandbox-fake');
      const { providerId, patient } = await marketplaceFixture(c, { depositAmount: 150 });
      const { paymentId, checkoutUrl } = await capturedDeposit(c, patient, providerId);
      expect(checkoutUrl).toContain('/pay/fake-checkout/');

      const noMfa = await staff(c, 'ops_eg', ['ops_admin'], { market: 'EG', mfa: false });
      const deniedNoMfa = await refund(noMfa, paymentId, 5000, 'scenario F no step-up');
      expect({ status: deniedNoMfa.status, code: deniedNoMfa.body?.code }).toEqual({ status: 401, code: 'STEP_UP_REQUIRED' });

      // auth_time older than STEP_UP_MAX_AGE_S (300s) — still MFA-shaped, but not fresh
      const stale = await staff(c, 'ops_eg', ['ops_admin'], { market: 'EG', authAgeSeconds: 900 });
      const deniedStale = await refund(stale, paymentId, 5000, 'scenario F stale step-up');
      expect({ status: deniedStale.status, code: deniedStale.body?.code }).toEqual({ status: 401, code: 'STEP_UP_REQUIRED' });

      expect(await c.prisma.refund.count({ where: { paymentId } })).toBe(0);
      expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: paymentId } })).refundedMinor).toBe(0);

      const fresh = await staff(c, 'ops_eg', ['ops_admin'], { market: 'EG' });
      await refund(fresh, paymentId, 5000, 'scenario F after step-up').expect(200);
      expect(await c.prisma.refund.count({ where: { paymentId } })).toBe(1);
      expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: paymentId } })).refundedMinor).toBe(5000);
      expect(await unbalanced()).toEqual([]);
    });
  });

  describe('Scenario G — Global executive view', () => {
    it('G1: the executive payment summary combines Marketplace deposits and Business (Kiorly Pay) captures once each; refunds are separate; no clinical data', async () => {
      const { providerId, patient } = await marketplaceFixture(c, { depositAmount: 150 });
      await sharedClinicalRecord(c, patient);
      const a = await capturedDeposit(c, patient, providerId, 0);
      await capturedDeposit(c, patient, providerId, 1);
      await refund(await staff(c, 'ops_eg', ['ops_admin']), a.paymentId, 5000, 'executive scenario').expect(200);
      await flush();

      process.env.KX_PAY_ORCHESTRATION = 'true';
      const d = baseDoc(); d.routing.rules = [{ id: 'synth_first', match: {}, order: ['acct_synth_eg'] }];
      await activate(c, d);
      const r = await signed(c, 'kiorly-clinic', 'POST', `${PAY_API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: 'apt_ao_g1' }, amount: { amountMinor: 20000, currency: 'EGP' }, method: 'card' }).expect(201);
      const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: r.body.id } });
      const ev = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: 20000, currency: 'EGP', occurredAt: new Date().toISOString() });
      await c.http().post(`${V1}/pay/webhooks/synth`).set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(ev)).send(ev).expect(200);
      await flush();

      for (const h of [await staff(c, 'owner_1', ['platform_owner']), await staff(c, 'ops_eg', ['ops_admin']), await staff(c, 'fin_1', ['finance'])]) {
        const s = (await c.http().get(`${PAY}/control-center/summary?days=7`).set(h).expect(200)).body;
        const egp = s.volume.find((v: { currency: string }) => v.currency === 'EGP');
        expect(egp).toMatchObject({ capturedMinor: 15000 + 15000 + 20000, intents: 3 });
        expect(s.refundsTotal).toMatchObject({ count: 1, amountMinor: 5000 });
        expect(JSON.stringify(s)).not.toContain(PHI_MARKER);
      }
      // product supers do not see the cross-product (Global) aggregate
      for (const roles of [['marketplace_super_admin'], ['business_super_admin']]) {
        expect((await c.http().get(`${PAY}/control-center/summary?days=7`).set(await staff(c, 'x', roles))).status).toBe(403);
      }
    });
  });

  describe('Scenarios E and N — Pricing configuration and rollback through the Control Center', () => {
    it('E1/N1: CC commercial simulation is SIMULATED, deterministic and writes no price, proposal, commission or outbox row', async () => {
      const owner = await staff(c, 'owner_1', ['platform_owner']);
      const count = async () => ({
        proposals: await c.prisma.kiorlyPlanPriceProposal.count(),
        commissionPolicy: await c.prisma.commissionPolicy.count(),
        outbox: await c.prisma.outboxEvent.count(),
      });
      const before = await count();
      const body = { currentMrrMinor: 100000, proposedMrrMinor: 125000, commissionBps: 300, bookingsPerMonth: 40 };
      const a = (await c.http().post(`${CC}/commercial-simulate`).set(owner).send(body).expect(200)).body;
      const b = (await c.http().post(`${CC}/commercial-simulate`).set(owner).send(body).expect(200)).body;
      expect(a).toEqual(b);
      expect(a).toMatchObject({ mode: 'SIMULATED', deltaMrrMinor: 25000 });
      expect(await count()).toEqual(before);
      for (const roles of [['marketing'], ['support'], ['kiorly_finance'], ['marketplace_super_admin']]) {
        expect((await c.http().post(`${CC}/commercial-simulate`).set(await staff(c, 'x', roles)).send(body)).status).toBe(403);
      }
    });

    it('R-13: commercial-simulate stays up when CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED=false', async () => {
      const owner = await staff(c, 'owner_1', ['platform_owner']);
      const prev = process.env.CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED;
      process.env.CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED = 'false';
      try {
        const r = await c.http().post(`${CC}/commercial-simulate`).set(owner).send({
          currentMrrMinor: 1000, proposedMrrMinor: 1100,
        }).expect(200);
        expect(r.body).toMatchObject({ mode: 'SIMULATED' });
        // Live stub apply is refused (financialMutations gate) without enabling Gate D.
        const apply = await c.http().post(`${CC}/commercial/apply`).set(owner).send({ reason: 'r13' });
        expect(apply.status).toBe(403);
        expect(apply.body).toMatchObject({ code: 'FEATURE_DISABLED', capability: 'financialMutations' });
      } finally {
        if (prev === undefined) delete process.env.CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED;
        else process.env.CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED = prev;
      }
    });

    it('N2: approved commercial rate rollback restores live terms while historical confirmed claims keep their original snapshots', async () => {
      const R = `${V1}/admin/commissions/rates`;
      const ORG = 'org_ao_n2';
      const PCT = { feeType: 'PERCENT', percentBps: 1000, minMinor: 500, maxMinor: 9000 };
      const FLAT = { feeType: 'FLAT', flatMinor: 4000, mode: 'INVOICE_AND_COLLECT' };
      const sa1 = await staff(c, 'sa1', ['super_admin', 'ops_admin']);
      const sa2 = await staff(c, 'sa2', ['super_admin', 'ops_admin']);
      const decide = (id: string) => c.http().post(`${R}/${id}/decide`).set(sa2).send({ approve: true });
      const charge = async (n: number, amount = '100.00') => {
        const r = await c.webhook('COMMISSION_CHARGE_CREATED', {
          chargeId: `chg_ao_n2_${n}`, appointmentId: `apt_ao_n2_${n}`, amount, currency: 'EGP', status: 'PENDING',
          tenantId: ORG, clinicId: ORG, feeBasisMinor: 100000,
        }, { aggregateId: `apt_ao_n2_${n}`, eventId: `e_ao_n2_${n}` });
        expect([200, 202]).toContain(r.status);
        const conf = await c.webhook('COMMISSION_CHARGE_STATUS_CHANGED', {
          chargeId: `chg_ao_n2_${n}`, appointmentId: `apt_ao_n2_${n}`, amount, currency: 'EGP', status: 'CONFIRMED',
          tenantId: ORG, clinicId: ORG, decisionAmount: amount, confirmedAt: '2026-11-10T00:00:00Z',
          disputeDeadline: '2026-11-20T00:00:00Z', feeBasisMinor: 100000, tender: 'CASH',
        }, { aggregateId: `apt_ao_n2_${n}`, eventId: `e_ao_n2_${n}_b` });
        expect([200, 202]).toContain(conf.status);
      };

      // v1 commercial terms (approved maker-checker)
      const v1 = (await c.http().post(`${R}/defaults`).set(sa1).send({ product: 'CLINIC', spec: PCT }).expect(200)).body;
      await decide(v1.id).expect(200);
      await charge(1);
      const hist = await c.prisma.commissionClaim.findUniqueOrThrow({ where: { chargeId: 'chg_ao_n2_1' } });
      expect(hist).toMatchObject({
        chargeStatus: 'CONFIRMED',
        feeBasisMinor: 100000,
        rateSource: 'DEFAULT',
        rateSnapshot: { spec: { percentBps: 1000 }, expectedMinor: 9000 },
      });
      const histSnap = hist.rateSnapshot;

      // v2 different live terms
      const v2 = (await c.http().post(`${R}/defaults`).set(sa1).send({ product: 'CLINIC', spec: FLAT }).expect(200)).body;
      await decide(v2.id).expect(200);
      await charge(2);
      const underV2 = await c.prisma.commissionClaim.findUniqueOrThrow({ where: { chargeId: 'chg_ao_n2_2' } });
      expect(underV2.rateSnapshot).toMatchObject({ spec: { flatMinor: 4000 }, expectedMinor: 4000 });

      // Approved rollback path: re-propose the original PCT terms through maker-checker (append-only; never edits prior rows)
      const rb = (await c.http().post(`${R}/defaults`).set(sa1).send({ product: 'CLINIC', spec: PCT }).expect(200)).body;
      await decide(rb.id).expect(200);
      const live = (await c.http().get(`${R}/defaults`).set(sa1).expect(200)).body.find((x: { product: string }) => x.product === 'CLINIC');
      expect(live.effective).toMatchObject({ state: 'SET', source: 'DEFAULT', spec: { percentBps: 1000 } });

      // Historical confirmed claim retains the original snapshotted terms; v2 claim unchanged too
      const histAfter = await c.prisma.commissionClaim.findUniqueOrThrow({ where: { chargeId: 'chg_ao_n2_1' } });
      expect(histAfter.rateSnapshot).toEqual(histSnap);
      expect(histAfter).toMatchObject({ amountMinor: hist.amountMinor, feeBasisMinor: hist.feeBasisMinor, chargeStatus: 'CONFIRMED', rateSource: 'DEFAULT' });
      expect((await c.prisma.commissionClaim.findUniqueOrThrow({ where: { chargeId: 'chg_ao_n2_2' } })).rateSnapshot).toMatchObject({ spec: { flatMinor: 4000 } });
      expect(await c.prisma.commissionRatePolicy.count({ where: { product: 'CLINIC', status: 'ACTIVE' } })).toBeGreaterThanOrEqual(3);
    });
  });

  describe('Scenarios O and B — Provider data export scoping; one org identity across Business and Marketplace', () => {
    let ph: FakePartner;
    const ORG = 'org_ao_alpha'; const OTHER = 'org_ao_beta';
    const A = `${V1}/admin/commissions`; const P = `${V1}/partner/commissions/settlement-statement`;
    const range = { from: '2026-11-01T00:00:00Z', to: '2099-01-01T00:00:00Z' };
    let n = 0;
    const charge = async (org: string, amount: string) => {
      const i = ++n;
      for (const [type, status, suffix] of [['COMMISSION_CHARGE_CREATED', 'PENDING', 'a'], ['COMMISSION_CHARGE_STATUS_CHANGED', 'CONFIRMED', 'b']] as const) {
        const r = await c.webhook(type, { chargeId: `chg_ao${i}`, appointmentId: `apt_ao${i}`, amount, currency: 'EGP', status, tenantId: org, clinicId: org, decisionAmount: amount, confirmedAt: '2026-11-10T00:00:00Z', disputeDeadline: '2026-11-20T00:00:00Z', feeBasisMinor: 100000, tender: 'CASH' }, { aggregateId: `apt_ao${i}`, eventId: `e_ao_${i}_${suffix}` });
        expect([200, 202]).toContain(r.status);
      }
    };
    const partnerSign = (path: string, key: string, secret: string, org?: string) => ({ ...signKiorlyRequest({ clientKey: key, clientSecret: secret, method: 'GET', path }).headers, ...(org ? { 'X-Kiorly-Org-Ref': org } : {}) }) as Record<string, string>;

    beforeAll(async () => { ph = await new FakePartner('pharmacy').start(); });
    afterAll(async () => { await ph.stop(); });

    it('O1: org-scoped exports carry only that org, are audited per actor, and are refused to non-finance, product-super and out-of-country principals', async () => {
      n = 0;
      const sa1 = await staff(c, 'sa1', ['super_admin', 'ops_admin']); const sa2 = await staff(c, 'sa2', ['super_admin', 'ops_admin']);
      const p = (await c.http().post(`${A}/config`).set(sa1).send({ scope: 'MARKET', scopeRef: 'EG', settings: { mode: 'NET_FROM_PAYOUT', cycle: 'MONTHLY', cutoffDay: 5, graceDays: 1, retryDays: [2, 4], minCollectMinor: 0, invoiceDueDays: 10 } }).expect(200)).body;
      await c.http().post(`${A}/config/${p.id}/decide`).set(sa2).send({ approve: true }).expect(200);
      await charge(ORG, '40.00'); await charge(OTHER, '90.00');

      const fin = await staff(c, 'fin_1', ['finance'], { market: 'EG' });
      const csv = await c.http().get(`${A}/export/claims`).query({ org: ORG }).set(fin).expect(200);
      expect(csv.headers['content-type']).toMatch(/text\/csv/);
      expect(csv.text).toContain(ORG);
      expect(csv.text).not.toContain(OTHER);
      expect(csv.text).not.toMatch(/sub_|\+20\d{6,}/);
      const audits = await c.prisma.commissionExportAudit.findMany();
      expect(audits).toHaveLength(1);
      expect(JSON.stringify(audits[0])).toContain('fin_1');
      expect(JSON.stringify(audits[0])).toContain(ORG);

      const stmt = await c.http().get(`${A}/settlement-statement/${ORG}/export`).query(range).set(fin).expect(200);
      expect(stmt.text).not.toContain(OTHER);

      const refused: Array<[string[], string?]> = [[['ops_admin']], [['marketing']], [['support']], [['kiorly_finance']], [['marketplace_super_admin']], [['business_super_admin']], [['finance'], 'SA']];
      for (const [roles, market] of refused) {
        const h = await staff(c, `o_${roles[0]}`, roles, { market });
        for (const path of [`${A}/export/claims?org=${ORG}`, `${A}/settlement-statement/${ORG}/export`]) {
          const r = await c.http().get(path).set(h);
          expect({ roles, market, path, status: r.status }).toEqual({ roles, market, path, status: 403 });
        }
      }
      expect(await c.prisma.commissionExportAudit.count()).toBe(1);
    });

    it('B1/O2: one pharmacy registration is the single org identity for Business settlement and its own signed export; it can never export another org', async () => {
      const sa1 = await staff(c, 'sa1', ['super_admin', 'ops_admin']);
      const reg = (await c.http().post(`${V1}/admin/partners/pharmacy`).set(sa1).send({ name: 'Synthetic Pharmacy AO', baseUrl: ph.url, clientKey: ph.cfg.clientKey, clientSecret: ph.cfg.clientSecret, webhookSecret: ph.cfg.webhookSecret }).expect(201)).body.id as string;
      await c.prisma.payout.create({ data: { id: 'po_ao_ph', payoutRef: 'po_ao_ph_ref', clinicId: reg, amountMinor: 5500, commissionDeductedMinor: 0, currency: 'EGP', periodKey: '2026-W50', paymentRefs: [] } });
      await c.prisma.payout.create({ data: { id: 'po_ao_other', payoutRef: 'po_ao_other_ref', clinicId: OTHER, amountMinor: 77700, commissionDeductedMinor: 0, currency: 'EGP', periodKey: '2026-W50', paymentRefs: [] } });

      const fin = await staff(c, 'fin_1', ['finance']);
      const opsView = (await c.http().get(`${A}/settlement-statement/${reg}`).query(range).set(fin).expect(200)).body;
      const own = (await c.http().get(P).query(range).set(partnerSign(P, ph.cfg.clientKey, ph.cfg.webhookSecret)).expect(200)).body;
      expect(own).toEqual(opsView);
      expect(own).toMatchObject({ orgRef: reg, paidByBankTransferMinor: 5500 });
      const ownCsv = await c.http().get(`${P}/export`).query(range).set(partnerSign(`${P}/export`, ph.cfg.clientKey, ph.cfg.webhookSecret)).expect(200);
      expect(ownCsv.text).not.toContain(OTHER);
      expect(ownCsv.text).not.toContain('po_ao_other');

      const cross = await c.http().get(`${P}/export`).query(range).set(partnerSign(`${P}/export`, ph.cfg.clientKey, ph.cfg.webhookSecret, OTHER));
      expect({ status: cross.status, mismatch: (cross.text ?? '').includes('PARTNER_ORG_MISMATCH') }).toEqual({ status: 403, mismatch: true });
      const forged = await c.http().get(`${P}/export`).query(range).set(partnerSign(`${P}/export`, ph.cfg.clientKey, 'wrong-secret'));
      expect(forged.status).toBe(401);
      expect(await c.prisma.partnerRegistration.count({ where: { kind: 'PHARMACY' } })).toBe(1);
      const actor = `partner:${ph.cfg.clientKey}`;
      expect(await c.prisma.auditLog.count({ where: { actor, action: 'commission.partner_statement_export', resourceId: reg } })).toBe(1);
      expect(await c.prisma.auditLog.count({ where: { actor, action: 'commission.partner_statement_denied' } })).toBe(1);
    });
  });
});
