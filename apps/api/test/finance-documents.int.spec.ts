import { signKiorlyRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { GrowthConfigService } from '../src/growth/growth-public';
import { activate, baseDoc } from './pay-orchestration-fixtures';
import type { PayControlPlaneDoc } from '@kiorly/platform/pay/orchestration/types';

/**
 * G22 (Kiorly Pay WS3) against a private per-run Postgres database (test/db-url.ts): bilingual receipts and commission invoices, issuer, tax registration and VAT
 * from the Pay control plane as in force when the invoice was issued, the accountant CSV, access scoping and audit. Synthetic data only; no real entity, number or rate.
 * Founder decision ADR-011: nothing here reports to any tax authority.
 */
describe('finance documents (G22) on a real database', () => {
  let c: TestCtx;
  const ORG = 'org_fd_a'; const OTHER = 'org_fd_b';
  const pdf = (r: { body: Buffer }) => Buffer.from(r.body).toString('latin1');
  const binary = (req: any) => req.buffer(true).parse((res: any, cb: (e: unknown, b: Buffer) => void) => { const parts: Buffer[] = []; res.on('data', (d: Buffer) => parts.push(d)); res.on('end', () => cb(null, Buffer.concat(parts))); });
  const pages = (s: string) => Number(/\/Type\s*\/Pages[\s\S]*?\/Count (\d+)/.exec(s)?.[1] ?? 0);
  /** The control plane with an EG platform legal entity: Arabic name, registration reference and a VAT line (synthetic values). */
  const docWith = (tax: { rateBps: number; labelEn: string; labelAr: string } | null): PayControlPlaneDoc => {
    const d = baseDoc();
    d.legalEntities = [{ id: 'le_eg', name: 'Kiorly Synthetic LLC', nameAr: 'كيورلي التجريبية', country: 'EG', taxRegistrationRef: 'REG-SYN-001', commissionInvoiceTax: tax }];
    d.countryProfiles[0].platformLegalEntityId = 'le_eg';
    return d;
  };
  const VAT14 = { rateBps: 1_400, labelEn: 'VAT', labelAr: 'ضريبة القيمة المضافة' };

  async function issueInvoice(id: string, org: string, periodKey: string, invoicedMinor: number, paidMinor = 0) {
    const now = new Date();
    await c.prisma.commissionRun.create({ data: { id, orgRef: org, market: 'EG', periodKey, cutoffAt: now, collectAt: now, mode: 'INVOICE_AND_COLLECT', status: 'INVOICE_OPEN', currency: 'EGP', claimsCount: 2, claimsMinor: invoicedMinor, invoicedMinor, paidMinor, settingsJson: {}, invoiceNo: `KXC-${periodKey.replace(/-/g, '')}-${id.toUpperCase()}`, invoiceDueAt: new Date(now.getTime() + 14 * 86_400_000), idempotencyKey: `run:${id}` } });
    for (const [i, amt] of [Math.floor(invoicedMinor / 2), invoicedMinor - Math.floor(invoicedMinor / 2)].entries()) {
      await c.prisma.commissionClaim.create({ data: { id: `ccl_${id}_${i}`, orgRef: org, chargeId: `chg_${id}_${i}`, appointmentId: `apt_${id}_${i}`, amountMinor: amt, chargeStatus: 'CONFIRMED', attendedAt: now, collectionStatus: 'INVOICED', runId: id } });
    }
    await c.prisma.commissionAttempt.create({ data: { id: `cat_${id}`, runId: id, orgRef: org, attemptNo: 1, kind: 'INVOICE', amountMinor: invoicedMinor, status: 'SUCCEEDED', executedAt: now, idempotencyKey: `inv:${id}` } });
  }

  beforeAll(async () => { process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); });
  afterAll(async () => { delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; await c.close(); });
  beforeEach(async () => { await c.reset(); c.get(GrowthConfigService).invalidate(); });

  it('patient receipt: own payment only, English then Arabic with the embedded Arabic font, one language on request, audited', async () => {
    await c.prisma.paymentIntent.create({ data: { id: 'pay_fd1', sub: 'sub_fd_amira', clinicId: 'cl_fd', bookingId: 'bk_fd1', amountMinor: 15_000, rewardMinor: 2_000, sponsoredMinor: 3_000, refundedMinor: 5_000, currency: 'EGP', psp: 'paymob', pspRef: 'r_fd1', status: 'PARTIALLY_REFUNDED', capturedAt: new Date('2026-12-01T10:00:00Z'), cardBrand: 'VISA', cardLast4: '4242' } });
    await c.prisma.paymentIntent.create({ data: { id: 'pay_fd2', sub: 'sub_fd_amira', clinicId: 'cl_fd', amountMinor: 9_000, currency: 'EGP', psp: 'paymob', status: 'CREATED' } });
    const me = await c.as('sub_fd_amira');
    const r = await binary(c.http().get('/api/v1/pay/intents/pay_fd1/receipt.pdf').set(me)).expect(200);
    expect(r.headers['content-type']).toMatch(/application\/pdf/);
    expect(r.headers['content-disposition']).toContain('kiorly-receipt-pay_fd1.pdf');
    const s = pdf(r);
    expect(s.startsWith('%PDF-')).toBe(true);
    expect(pages(s)).toBe(2);
    expect(s).toContain('/FontFile2'); expect(s).toContain('NotoNaskhArabic');
    for (const t of ['(Payment receipt)', '(pay_fd1)', '(Partly refunded)', '(200.00 EGP)', '(-50.00 EGP)', '(120.00 EGP)', '(VISA **** 4242)']) expect(s).toContain(t);
    const ar = pdf(await binary(c.http().get('/api/v1/pay/intents/pay_fd1/receipt.pdf?lang=ar').set(me)).expect(200));
    expect(pages(ar)).toBe(1); expect(ar).toContain('/F2 '); expect(ar).not.toContain('(Payment receipt)');
    await c.http().get('/api/v1/pay/intents/pay_fd1/receipt.pdf?lang=fr').set(me).expect(400);
    // another patient: 404 (no existence leak); an unpaid payment: 409
    await c.http().get('/api/v1/pay/intents/pay_fd1/receipt.pdf').set(await c.as('sub_fd_other')).expect(404);
    const unpaid = await c.http().get('/api/v1/pay/intents/pay_fd2/receipt.pdf').set(me).expect(409);
    expect(unpaid.headers['content-type']).toMatch(/application\/json/); expect(unpaid.body.code).toBe('RECEIPT_NOT_AVAILABLE');
    const audit = await c.prisma.auditLog.findMany({ where: { action: 'finance.document.receipt' } });
    expect(audit.map((a) => a.actor)).toEqual(['patient:sub_fd_amira', 'patient:sub_fd_amira']);
  });

  it('commission invoice: issuer, Arabic name, registration and VAT from the control plane in force at issue; a later change never alters the reprint', async () => {
    await activate(c, docWith(VAT14));
    await issueInvoice('crn_fd1', ORG, '2026-11-30', 6_000, 1_000);
    const fin = await c.as('fd_fin', { roles: ['finance', 'ops_admin'] });
    const r = await binary(c.http().get('/api/v1/admin/commissions/runs/crn_fd1/invoice.pdf').set(fin)).expect(200);
    const s = pdf(r);
    expect(pages(s)).toBe(2); expect(s).toContain('/FontFile2');
    for (const t of ['(Commission invoice)', '(KXC-20261130-CRN_FD1)', '(Kiorly Synthetic LLC)', '(REG-SYN-001)', '(VAT \\(14%\\))', '(8.40 EGP)', '(68.40 EGP)', '(58.40 EGP)', '(apt_crn_fd1_0)']) expect(s).toContain(t);
    // finance changes the rate and the issuer name later: the old invoice still prints what was in force when it was issued
    await new Promise((res) => setTimeout(res, 20));
    await activate(c, (() => { const d = docWith({ ...VAT14, rateBps: 500 }); d.legalEntities[0].name = 'Renamed Synthetic LLC'; return d; })());
    const again = pdf(await binary(c.http().get('/api/v1/admin/commissions/runs/crn_fd1/invoice.pdf').set(fin)).expect(200));
    expect(again).toContain('(VAT \\(14%\\))'); expect(again).toContain('(Kiorly Synthetic LLC)'); expect(again).not.toContain('Renamed');
    // an invoice issued after the change carries the new values
    await issueInvoice('crn_fd2', ORG, '2026-12-31', 10_000);
    const next = pdf(await binary(c.http().get('/api/v1/admin/commissions/runs/crn_fd2/invoice.pdf').set(fin)).expect(200));
    expect(next).toContain('(VAT \\(5%\\))'); expect(next).toContain('(Renamed Synthetic LLC)'); expect(next).toContain('(105.00 EGP)');
    const audit = await c.prisma.auditLog.findMany({ where: { action: 'finance.document.commission_invoice' }, orderBy: { createdAt: 'asc' } });
    expect(audit[0].metadata).toMatchObject({ issuer: 'le_eg', taxBps: 1_400, invoiceNo: 'KXC-20261130-CRN_FD1' });
    expect(audit[2].metadata).toMatchObject({ taxBps: 500 });
  });

  it('without a platform legal entity: plain Kiorly and "not configured"; no issued invoice is 409; a patient cannot use the finance route', async () => {
    await activate(c, baseDoc());
    await issueInvoice('crn_fd3', ORG, '2026-11-30', 4_000);
    const fin = await c.as('fd_fin', { roles: ['finance', 'ops_admin'] });
    const s = pdf(await binary(c.http().get('/api/v1/admin/commissions/runs/crn_fd3/invoice.pdf?lang=en').set(fin)).expect(200));
    expect(pages(s)).toBe(1); expect(s).toContain('(Kiorly)'); expect(s).toContain('(Not configured)'); expect(s).toContain('(40.00 EGP)'); expect(s).not.toContain('Tax registration');
    await c.prisma.commissionRun.create({ data: { id: 'crn_fd4', orgRef: ORG, market: 'EG', periodKey: '2026-10-31', cutoffAt: new Date(), collectAt: new Date(), mode: 'NET_FROM_PAYOUT', status: 'COLLECTED', settingsJson: {}, idempotencyKey: 'run:crn_fd4' } });
    expect((await c.http().get('/api/v1/admin/commissions/runs/crn_fd4/invoice.pdf').set(fin).expect(409)).body.code).toBe('INVOICE_NOT_ISSUED');
    await c.http().get('/api/v1/admin/commissions/runs/crn_fd3/invoice.pdf').set(await c.as('sub_fd_amira')).expect(403);
  });

  it('accountant CSV: one row per issued invoice with VAT as issued, period filter, BOM; audited', async () => {
    await activate(c, docWith(VAT14));
    await issueInvoice('crn_fd5', ORG, '2026-11-30', 6_000, 1_000);
    await issueInvoice('crn_fd6', OTHER, '2026-11-30', 3_333);
    await issueInvoice('crn_fd7', ORG, '2026-09-30', 1_000);
    const fin = await c.as('fd_fin', { roles: ['finance', 'ops_admin'] });
    const r = await c.http().get('/api/v1/admin/commissions/invoices.csv').query({ from: '2026-11-01', to: '2026-11-30' }).set(fin).expect(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.text.startsWith('﻿')).toBe(true);
    const lines = r.text.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0].startsWith('invoice_no,issue_date,due_date,organisation_ref')).toBe(true);
    expect(lines).toHaveLength(3); // crn_fd7 is outside the period
    const a = lines.find((l) => l.includes('KXC-20261130-CRN_FD5'))!;
    expect(a).toContain(`"${ORG}","EG","2026-11-30","EGP",60.00,"VAT",14,8.40,68.40,10.00,58.40,"le_eg","Kiorly Synthetic LLC","كيورلي التجريبية","REG-SYN-001","crn_fd5"`);
    expect(lines.find((l) => l.includes('CRN_FD6'))).toContain(',33.33,"VAT",14,4.67,38.00,'); // 466.62 minor rounds half-up to 467
    await c.http().get('/api/v1/admin/commissions/invoices.csv').query({ from: '2026/11/01' }).set(fin).expect(400);
    const audit = await c.prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.document.invoice_export' } });
    expect(audit).toMatchObject({ actor: 'ops:fd_fin', resourceId: 'ALL' });
    expect(audit.metadata).toMatchObject({ rows: 2, from: '2026-11-01', to: '2026-11-30' });
  });

  it('signed partner (Clinic): its own invoice and CSV only; another organisation\'s run is 404', async () => {
    await activate(c, docWith(VAT14));
    await issueInvoice('crn_fd8', ORG, '2026-11-30', 6_000);
    await issueInvoice('crn_fd9', OTHER, '2026-11-30', 2_000);
    const sign = (path: string) => ({ ...signKiorlyRequest({ clientKey: 'kx_dev_client', clientSecret: 'kx_dev_webhook_secret', method: 'GET', path }).headers, 'X-Kiorly-Org-Ref': ORG }) as Record<string, string>;
    const own = '/api/v1/partner/commissions/invoices/crn_fd8';
    const s = pdf(await binary(c.http().get(own).set(sign(own))).expect(200));
    expect(s).toContain('(KXC-20261130-CRN_FD8)'); expect(s).toContain('(REG-SYN-001)');
    const other = '/api/v1/partner/commissions/invoices/crn_fd9';
    await c.http().get(other).set(sign(other)).expect(404);
    await c.http().get(own).expect(401);
    const csvPath = '/api/v1/partner/commissions/invoices.csv';
    const csv = await c.http().get(csvPath).set(sign(csvPath)).expect(200);
    expect(csv.text).toContain('CRN_FD8'); expect(csv.text).not.toContain('CRN_FD9');
    const audit = await c.prisma.auditLog.findMany({ where: { action: { in: ['finance.document.commission_invoice', 'finance.document.invoice_export'] } } });
    expect(audit.map((a) => a.actor)).toEqual(expect.arrayContaining([`partner:CLINIC:${ORG}`]));
  });
});
