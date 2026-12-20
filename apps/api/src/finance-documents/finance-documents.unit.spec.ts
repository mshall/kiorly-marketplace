import {
  commissionInvoicePdf, commissionInvoiceSection, commissionInvoicesCsv, commissionInvoiceTotals, csvCell, DEFAULT_ISSUER, INVOICE_EXPORT_HEADER, formatMinor, invoiceIssuerFor, MAX_INVOICE_LINES, paymentReceiptPdf, paymentReceiptSection, percentOfBps, receiptTotals, taxOf,
  type CommissionInvoiceData, type PaymentReceiptData,
} from '@kiorly/platform/finance-documents/finance-documents';
import { FinanceDocumentsService } from '@kiorly/platform/finance-documents/finance-documents.service';
import { findSecretViolations } from '../growth/admin/config-guardrails';

const receipt = (o: Partial<PaymentReceiptData> = {}): PaymentReceiptData => ({
  paymentId: 'pay_t1', status: 'CAPTURED', purpose: 'DEPOSIT', currency: 'EGP', cardMinor: 15_000, creditMinor: 2_000, sponsoredMinor: 3_000, corporateMinor: 0, refundedMinor: 0,
  paidAt: new Date('2026-12-01T10:00:00Z'), issuedAt: new Date('2026-12-03T10:00:00Z'), bookingRef: 'bk_1', cardBrand: 'VISA', cardLast4: '4242', ...o,
});
const invoice = (o: Partial<CommissionInvoiceData> = {}): CommissionInvoiceData => ({
  invoiceNo: 'KXC-20261201-ABC123', runId: 'crn_1', orgRef: 'org_abc123', periodKey: '2026-12-01', currency: 'EGP', issuedAt: new Date('2026-12-02T00:00:00Z'), dueAt: new Date('2026-12-16T00:00:00Z'),
  claimsCount: 2, claimsMinor: 10_000, collectedMinor: 0, deductedMinor: 4_000, invoicedMinor: 6_000, paidMinor: 1_000,
  lines: [{ date: new Date('2026-11-20T00:00:00Z'), reference: 'apt_1', amountMinor: 5_000 }, { date: null, reference: 'apt_2', amountMinor: 5_000 }],
  tax: null, issuer: { nameEn: 'Kiorly', nameAr: 'كيورلي' }, ...o,
});
const texts = (rows: { kind: string }[]) => rows.flatMap((r: any) => [r.text, r.label, r.value, ...(r.cells ?? [])].filter(Boolean)).join('\n');
describe('money formatting (ISO 4217 exponent, integers only)', () => {
  it('formats 2-, 3- and 0-decimal currencies exactly', () => {
    expect(formatMinor(123_456, 'EGP')).toBe('1234.56');
    expect(formatMinor(5, 'EGP')).toBe('0.05');
    expect(formatMinor(-1_005, 'SAR')).toBe('-10.05');
    expect(formatMinor(1_234_567, 'KWD')).toBe('1234.567');
    expect(formatMinor(1_500, 'JPY')).toBe('1500');
  });
  it('refuses a non-integer amount instead of rounding a float', () => { expect(() => formatMinor(10.5, 'EGP')).toThrow(); });
  it('tax is integer, half-up, deterministic', () => {
    expect(taxOf(10_000, 1_400)).toBe(1_400);
    expect(taxOf(333, 1_400)).toBe(47); // 46.62 -> 47
    expect(taxOf(25, 2_000)).toBe(5);
    expect(taxOf(-333, 1_400)).toBe(-47);
    expect(() => taxOf(100, 10_001)).toThrow();
    expect(percentOfBps(1_400)).toBe('14%');
    expect(percentOfBps(1_250)).toBe('12.5%');
    expect(percentOfBps(5)).toBe('0.05%');
  });
});

describe('payment receipt', () => {
  it('totals: gross includes benefits, net paid is card + credit - refunds', () => {
    expect(receiptTotals(receipt())).toEqual({ grossMinor: 20_000, paidMinor: 17_000, netPaidMinor: 17_000 });
    expect(receiptTotals(receipt({ status: 'PARTIALLY_REFUNDED', refundedMinor: 5_000 })).netPaidMinor).toBe(12_000);
    expect(receiptTotals(receipt({ status: 'REFUNDED', refundedMinor: 99_000 })).netPaidMinor).toBe(0);
    expect(() => receiptTotals(receipt({ cardMinor: -1 }))).toThrow();
  });
  it('English section is left-to-right with English labels', () => {
    const s = paymentReceiptSection(receipt(), 'en');
    expect(s.direction).toBe('ltr');
    const t = texts(s.rows);
    expect(t).toContain('Payment receipt'); expect(t).toContain('pay_t1'); expect(t).toContain('170.00 EGP'); expect(t).toContain('VISA **** 4242'); expect(t).toContain('Booking deposit');
    expect(t).not.toContain('Refunded');
  });
  it('Arabic section is right-to-left with Arabic labels and the same figures', () => {
    const s = paymentReceiptSection(receipt({ status: 'PARTIALLY_REFUNDED', refundedMinor: 5_000 }), 'ar');
    expect(s.direction).toBe('rtl');
    const t = texts(s.rows);
    expect(t).toContain('إيصال دفع'); expect(t).toContain('مسترد جزئياً'); expect(t).toContain('-50.00 EGP'); expect(t).toContain('120.00 EGP'); expect(t).toContain('عربون حجز');
  });
  it('never prints a full card number or clinical content', () => {
    const t = texts(paymentReceiptSection(receipt(), 'en').rows) + texts(paymentReceiptSection(receipt(), 'ar').rows);
    expect(t).not.toMatch(/\d{12,}/);
    expect(t).not.toMatch(/diagnos|prescri|تشخيص|وصفة/i);
  });
  it('renders a PDF with two pages and the embedded Arabic font', () => {
    const pdf = paymentReceiptPdf(receipt());
    const s = pdf.toString('latin1');
    expect(s.startsWith('%PDF-')).toBe(true);
    expect(s).toMatch(/\/Type\s*\/Pages[\s\S]*?\/Count 2/);
    expect(s).toContain('NotoNaskhArabic');
    expect(s).toContain('/FontFile2');
    expect(pdf.length).toBeGreaterThan(5_000); // the subset Arabic font is embedded, not referenced
  });
  it('one language on request', () => {
    expect(paymentReceiptPdf(receipt(), 'ar').toString('latin1')).toMatch(/\/Count 1/);
  });
});

describe('commission invoice', () => {
  it('without a configured tax: no tax added, the document says not configured', () => {
    expect(commissionInvoiceTotals(invoice())).toEqual({ taxMinor: 0, totalMinor: 6_000, openMinor: 5_000 });
    const en = texts(commissionInvoiceSection(invoice(), 'en').rows);
    expect(en).toContain('Commission invoice'); expect(en).toContain('KXC-20261201-ABC123'); expect(en).toContain('Not configured'); expect(en).toContain('2026-12-16'); expect(en).toContain('50.00 EGP');
    expect(texts(commissionInvoiceSection(invoice(), 'ar').rows)).toContain('غير مُعدّة');
  });
  it('with a configured tax: tax on the invoiced amount, label and registration in each language', () => {
    const d = invoice({ tax: { rateBps: 1_400, labelEn: 'VAT', labelAr: 'ضريبة القيمة المضافة' }, issuer: { nameEn: 'Kiorly Test LLC', nameAr: 'كيورلي تجربة', registrationNo: 'REG-TEST-1' } });
    expect(commissionInvoiceTotals(d)).toEqual({ taxMinor: 840, totalMinor: 6_840, openMinor: 5_840 });
    const en = texts(commissionInvoiceSection(d, 'en').rows); const ar = texts(commissionInvoiceSection(d, 'ar').rows);
    expect(en).toContain('VAT (14%)'); expect(en).toContain('8.40 EGP'); expect(en).toContain('REG-TEST-1');
    expect(ar).toContain('ضريبة القيمة المضافة (14%)'); expect(ar).toContain('كيورلي تجربة'); expect(ar).toContain('REG-TEST-1'); expect(en).toContain('Kiorly Test LLC'); expect(commissionInvoiceSection(d, 'ar').direction).toBe('rtl');
  });
  it('open balance never goes below zero (overpaid)', () => { expect(commissionInvoiceTotals(invoice({ paidMinor: 9_000 })).openMinor).toBe(0); });
  it('caps the printed lines and points to the CSV export for the rest', () => {
    const lines = Array.from({ length: MAX_INVOICE_LINES + 7 }, (_, i) => ({ date: null, reference: `apt_${i}`, amountMinor: 100 }));
    const t = texts(commissionInvoiceSection(invoice({ lines }), 'en').rows);
    expect(t).toContain(`apt_${MAX_INVOICE_LINES - 1}`); expect(t).not.toContain(`apt_${MAX_INVOICE_LINES}\n`); expect(t).toContain('+7 more lines');
  });
  it('3-decimal currency keeps its precision', () => {
    expect(texts(commissionInvoiceSection(invoice({ currency: 'KWD', invoicedMinor: 1_234, paidMinor: 0 }), 'en').rows)).toContain('1.234 KWD');
  });
  it('renders the bilingual PDF', () => {
    const s = commissionInvoicePdf(invoice()).toString('latin1');
    expect(s).toMatch(/\/Count 2/); expect(s).toContain('/FontFile2');
  });
});

describe('invoice issuer from the control plane (WS2 legal entities)', () => {
  const le = { id: 'le_eg', name: 'Kiorly Test LLC', nameAr: 'كيورلي تجربة', country: 'EG', taxRegistrationRef: 'REG-TEST-1', commissionInvoiceTax: { rateBps: 1_400, labelEn: 'VAT', labelAr: 'ضريبة القيمة المضافة' } };
  const doc = (o: { le?: object; cp?: object } = {}) => ({ legalEntities: [{ ...le, ...o.le }], countryProfiles: [{ country: 'EG', platformLegalEntityId: 'le_eg', ...o.cp }] }) as any;
  it('market profile -> platform legal entity -> issuer, registration and tax', () => {
    expect(invoiceIssuerFor(doc(), 'eg')).toEqual({ issuer: { nameEn: 'Kiorly Test LLC', nameAr: 'كيورلي تجربة', legalEntityId: 'le_eg', registrationNo: 'REG-TEST-1' }, tax: { rateBps: 1_400, labelEn: 'VAT', labelAr: 'ضريبة القيمة المضافة' } });
  });
  it('no document, no profile for the market, or no named entity: plain Kiorly, no tax line', () => {
    expect(invoiceIssuerFor(null, 'EG')).toEqual({ issuer: DEFAULT_ISSUER, tax: null });
    expect(invoiceIssuerFor(doc(), 'SA')).toEqual({ issuer: DEFAULT_ISSUER, tax: null });
    expect(invoiceIssuerFor(doc({ cp: { platformLegalEntityId: undefined } }), 'EG')).toEqual({ issuer: DEFAULT_ISSUER, tax: null });
    expect(invoiceIssuerFor(doc({ cp: { platformLegalEntityId: 'le_missing' } }), 'EG')).toEqual({ issuer: DEFAULT_ISSUER, tax: null });
  });
  it('an entity of another country is never used as issuer', () => {
    expect(invoiceIssuerFor(doc({ le: { country: 'AE' } }), 'EG')).toEqual({ issuer: DEFAULT_ISSUER, tax: null });
  });
  it('tax null or malformed = not configured; the entity still issues', () => {
    const r = invoiceIssuerFor(doc({ le: { commissionInvoiceTax: null } }), 'EG');
    expect(r.tax).toBeNull(); expect(r.issuer.legalEntityId).toBe('le_eg');
    expect(invoiceIssuerFor(doc({ le: { commissionInvoiceTax: { rateBps: 14.5, labelEn: 'VAT', labelAr: 'ض' } } }), 'EG').tax).toBeNull();
    expect(invoiceIssuerFor(doc({ le: { commissionInvoiceTax: { rateBps: 1_400, labelEn: 'VAT', labelAr: '' } } }), 'EG').tax).toBeNull();
  });
  it('no Arabic name falls back to the legal name', () => {
    expect(invoiceIssuerFor(doc({ le: { nameAr: undefined } }), 'EG').issuer.nameAr).toBe('Kiorly Test LLC');
  });
});

describe('accountant CSV of commission invoices', () => {
  const row = (o: object = {}) => ({ invoiceNo: 'KXC-1', issuedAt: new Date('2026-12-02T00:00:00Z'), dueAt: new Date('2026-12-16T00:00:00Z'), orgRef: 'org_a', market: 'EG', periodKey: '2026-12-01', currency: 'EGP', invoicedMinor: 6_000, paidMinor: 1_000, tax: null, issuer: DEFAULT_ISSUER, runId: 'crn_1', ...o }) as any;
  const parse = (csv: string) => csv.replace(/^\uFEFF/, '').trim().split('\r\n');
  it('header plus one row per invoice; BOM and CRLF for spreadsheet tools', () => {
    const csv = commissionInvoicesCsv([row(), row({ invoiceNo: 'KXC-2', runId: 'crn_2' })]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = parse(csv);
    expect(lines[0]).toBe(INVOICE_EXPORT_HEADER.join(','));
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('"KXC-1","2026-12-02","2026-12-16","org_a","EG","2026-12-01","EGP",60.00,"",,0.00,60.00,10.00,50.00,"","Kiorly","كيورلي","","crn_1"');
  });
  it('VAT as configured, with issuer and registration', () => {
    const l = parse(commissionInvoicesCsv([row({ tax: { rateBps: 1_400, labelEn: 'VAT', labelAr: 'ض' }, issuer: { nameEn: 'Kiorly Test LLC', nameAr: 'كيورلي تجربة', legalEntityId: 'le_eg', registrationNo: 'REG-TEST-1' } })]))[1];
    expect(l).toContain('60.00,"VAT",14,8.40,68.40,10.00,58.40,"le_eg","Kiorly Test LLC","كيورلي تجربة","REG-TEST-1"');
  });
  it('3-decimal currency keeps its precision', () => {
    expect(parse(commissionInvoicesCsv([row({ currency: 'KWD', invoicedMinor: 1_234, paidMinor: 0 })]))[1]).toContain(',1.234,');
  });
  it('cells: quotes doubled, formula-looking text neutralised, numbers untouched', () => {
    expect(csvCell('a"b')).toBe('"a""b"');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
    expect(csvCell('-12.50')).toBe('"-12.50"');
    expect(csvCell(-3)).toBe('-3');
    expect(csvCell(null)).toBe('');
  });
  it('an empty export is just the header', () => { expect(parse(commissionInvoicesCsv([]))).toEqual([INVOICE_EXPORT_HEADER.join(',')]); });
});

describe('FinanceDocumentsService (access and audit)', () => {
  const ISSUED = new Date('2026-12-02T09:00:00Z');
  const pay = { id: 'pay_t1', sub: 'pat_1', status: 'CAPTURED', purpose: 'DEPOSIT', currency: 'EGP', amountMinor: 15_000, rewardMinor: 0, sponsoredMinor: 0, corporateMinor: 0, refundedMinor: 0, capturedAt: new Date(), bookingId: 'bk_1', orderRef: null, cardBrand: null, cardLast4: null };
  const run = { id: 'crn_1', orgRef: 'org_a', market: 'EG', periodKey: '2026-12-01', currency: 'EGP', invoiceNo: 'KXC-1', invoiceDueAt: new Date(), status: 'INVOICE_OPEN', claimsCount: 1, claimsMinor: 1_000, collectedMinor: 0, deductedMinor: 0, invoicedMinor: 1_000, paidMinor: 0 };
  function make(over: { pay?: object | null; run?: object | null; cp?: object } = {}) {
    const audit: any[] = []; const runWheres: any[] = []; const asOf: (Date | undefined)[] = [];
    const prisma: any = {
      paymentIntent: { findUnique: async () => ('pay' in over ? over.pay : pay) },
      commissionRun: { findUnique: async () => ('run' in over ? over.run : run), findMany: async (a: any) => { runWheres.push(a.where); return [run, { ...run, id: 'crn_2', invoiceNo: 'KXC-2' }]; } },
      commissionClaim: { findMany: async () => [{ appointmentId: 'apt_1', attendedAt: new Date(), confirmedAt: null, amountMinor: 1_000 }] },
      commissionAttempt: { findFirst: async () => ({ executedAt: ISSUED, createdAt: ISSUED }), findMany: async () => [{ runId: 'crn_1', executedAt: ISSUED, createdAt: ISSUED }] },
      auditLog: { create: async (a: any) => { audit.push(a.data); return a.data; } },
    };
    const controlPlane: any = { inForce: async (at?: Date) => { asOf.push(at); return { doc: 'cp' in over ? over.cp : { legalEntities: [], countryProfiles: [] } }; } };
    return { svc: new FinanceDocumentsService(prisma, controlPlane), audit, runWheres, asOf };
  }
  it('a patient gets their own receipt, audited', async () => {
    const { svc, audit } = make();
    const r = await svc.paymentReceipt('pay_t1', 'pat_1');
    expect(r.filename).toBe('kiorly-receipt-pay_t1.pdf'); expect(r.pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(audit).toEqual([expect.objectContaining({ actor: 'patient:pat_1', action: 'finance.document.receipt', resourceId: 'pay_t1' })]);
  });
  it("another patient's payment is 404, not 403 (no existence leak), and nothing is audited as served", async () => {
    const { svc, audit } = make();
    await expect(svc.paymentReceipt('pay_t1', 'pat_2')).rejects.toMatchObject({ code: 'PAYMENT_NOT_FOUND' });
    expect(audit).toEqual([]);
  });
  it('a payment with no owner is never served', async () => {
    await expect(make({ pay: { ...pay, sub: null } }).svc.paymentReceipt('pay_t1', '')).rejects.toMatchObject({ code: 'PAYMENT_NOT_FOUND' });
  });
  it('an unpaid payment has no receipt (409)', async () => {
    await expect(make({ pay: { ...pay, status: 'CREATED' } }).svc.paymentReceipt('pay_t1', 'pat_1')).rejects.toMatchObject({ code: 'RECEIPT_NOT_AVAILABLE' });
    await expect(make({ pay: { ...pay, status: 'FAILED' } }).svc.paymentReceipt('pay_t1', 'pat_1')).rejects.toMatchObject({ code: 'RECEIPT_NOT_AVAILABLE' });
  });
  it('finance gets any invoice; a partner only its own organisation (other org = 404)', async () => {
    const { svc, audit } = make();
    expect((await svc.commissionInvoice('crn_1', { kind: 'OPS', id: 'u1' })).filename).toBe('kiorly-commission-invoice-KXC-1.pdf');
    expect((await svc.commissionInvoice('crn_1', { kind: 'PARTNER', id: 'CLINIC:org_a' }, { orgRef: 'org_a' })).pdf.length).toBeGreaterThan(1000);
    await expect(svc.commissionInvoice('crn_1', { kind: 'PARTNER', id: 'CLINIC:org_b' }, { orgRef: 'org_b' })).rejects.toMatchObject({ code: 'COMMISSION_RUN_NOT_FOUND' });
    expect(audit.map((a) => a.actor)).toEqual(['ops:u1', 'partner:CLINIC:org_a']);
  });
  it('the configured issuer and tax reach the invoice and the audit record', async () => {
    const cp = { legalEntities: [{ id: 'le_eg', name: 'Kiorly Test LLC', country: 'EG', commissionInvoiceTax: { rateBps: 1_400, labelEn: 'VAT', labelAr: 'ض' } }], countryProfiles: [{ country: 'EG', platformLegalEntityId: 'le_eg' }] };
    const { svc, audit } = make({ cp });
    await svc.commissionInvoice('crn_1', { kind: 'OPS', id: 'u1' });
    expect(audit[0].metadata).toMatchObject({ issuer: 'le_eg', taxBps: 1_400 });
    const { svc: plain, audit: a2 } = make();
    await plain.commissionInvoice('crn_1', { kind: 'OPS', id: 'u1' });
    expect(a2[0].metadata).toMatchObject({ issuer: 'DEFAULT', taxBps: null });
  });
  it('the invoice reads the configuration in force at its issue time, not today', async () => {
    const { svc, asOf } = make();
    await svc.commissionInvoice('crn_1', { kind: 'OPS', id: 'u1' });
    expect(asOf).toEqual([ISSUED]);
  });
  it('accountant export: filters, issue-time configuration per run, audit; a run without an issue attempt uses today', async () => {
    const { svc, audit, runWheres, asOf } = make();
    const r = await svc.commissionInvoicesCsv({ kind: 'OPS', id: 'u1' }, { from: '2026-11-01', to: '2026-12-31', market: 'eg' });
    expect(r.rows).toBe(2); expect(r.csv).toContain('"KXC-2"');
    expect(runWheres[0]).toMatchObject({ invoiceNo: { not: null }, invoicedMinor: { gt: 0 }, market: 'EG', periodKey: { gte: '2026-11-01', lte: '2026-12-31' } });
    expect(runWheres[0].orgRef).toBeUndefined();
    expect(asOf).toEqual([ISSUED, undefined]);
    expect(audit[0]).toMatchObject({ actor: 'ops:u1', action: 'finance.document.invoice_export', resourceId: 'ALL', metadata: { rows: 2 } });
  });
  it('partner export is scoped to its own organisation', async () => {
    const { svc, runWheres, audit } = make();
    await svc.commissionInvoicesCsv({ kind: 'PARTNER', id: 'CLINIC:org_a' }, { orgRef: 'org_a' });
    expect(runWheres[0].orgRef).toBe('org_a'); expect(audit[0].resourceId).toBe('org_a');
  });
  it('a malformed period is 400 and nothing is read', async () => {
    const { svc, runWheres } = make();
    await expect(svc.commissionInvoicesCsv({ kind: 'OPS', id: 'u1' }, { from: '2026/11/01' })).rejects.toMatchObject({ code: 'INVALID_PERIOD' });
    expect(runWheres).toEqual([]);
  });
  it('a run with no issued invoice is 409', async () => {
    await expect(make({ run: { ...run, invoiceNo: null, invoicedMinor: 0, status: 'COLLECTED' } }).svc.commissionInvoice('crn_1', { kind: 'OPS', id: 'u1' })).rejects.toMatchObject({ code: 'INVOICE_NOT_ISSUED' });
  });
});

describe('control-plane identifiers used by finance documents pass the secret guard', () => {
  it('a tax registration number and onboarding document references are identifiers, not secret references; credential shapes are still refused', () => {
    expect(findSecretViolations({ legalEntities: [{ taxRegistrationRef: 'REG-SYN-001' }, { taxRegistrationRef: '123-456-789' }] })).toEqual([]);
    expect(findSecretViolations({ merchants: [{ onboarding: { businessRegistrationRef: 'doc:cr_1', feeScheduleRef: 'doc:fs_1', commercialAgreementRef: 'doc:ca_1', commissionAgreementRef: 'doc:cm_1' } }] })).toEqual([]);
    expect(findSecretViolations({ legalEntities: [{ taxRegistrationRef: ['sk', 'live', 'x'.repeat(24)].join('_') }] }).join()).toContain('raw secret');
    expect(findSecretViolations({ providerAccounts: [{ secretRefs: { apiKey: 'Not A Ref' } }], x: { apiKeyRef: 'Not A Ref' } }).join()).toContain('secretRef');
  });
});
