import 'reflect-metadata';
import { createCtx, TestCtx } from '../test/harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { providerPrisma } from '../test/two-service';
import { staff } from '../test/control-center-ao-helpers';

/**
 * Surgical V2 wave 4: the twelve revenue assurance layers on the REAL database. Synthetic fixtures only: no PHI, no real partner, no money movement.
 * The launch-locked flags are opened only through the fixture gate.
 */
type H = { Authorization: string };
const SC = '/api/v1/surgical-care';
const RA = '/api/v1/revenue-assurance';
const HASH = 'a'.repeat(64);

describe('revenue assurance', () => {
  let c: TestCtx;
  let p1: H, p2: H, cl1: H, co1: H, ops: H, ops2: H, fin: H, fin2: H, hp_a: H, hp_b: H, ag_x: H, ag_y: H;
  let pkgId: string;
  const get = (h: H, path: string) => c.http().get(`${RA}${path}`).set(h);
  const post = (h: H, path: string, body: unknown = {}) => c.http().post(`${RA}${path}`).set(h).send(body as object);
  const sc = (h: H, path: string, body: unknown = {}) => c.http().post(`${SC}${path}`).set(h).send(body as object);
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  const gate = async (key: string) => { await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200); };

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });

  beforeEach(async () => {
    await c.reset();
    p1 = await c.as('sub_p1'); p2 = await c.as('sub_p2');
    cl1 = await c.as('sub_cl1', { roles: ['clinician'] });
    co1 = await c.as('sub_co1', { roles: ['coordinator'] });
    ops = await mfa('adm1', ['super_admin', 'ops_admin']); ops2 = await mfa('adm2', ['ops_admin']);
    fin = await mfa('fin1', ['finance']); fin2 = await mfa('fin2', ['finance']);
    hp_a = await mfa('sub_hp_a', ['hospital_partner']); hp_b = await mfa('sub_hp_b', ['hospital_partner']);
    ag_x = await mfa('sub_ag_x', ['agency_partner']); ag_y = await mfa('sub_ag_y', ['agency_partner']);
    for (const sub of ['sub_p1', 'sub_p2']) await c.http().put('/api/v1/me/profile').set(await c.as(sub)).send({ nameEn: 'Synthetic Person', dateOfBirth: '1980-01-01', gender: 'FEMALE' }).expect(200);
    await gate('kiorly.surgical_care'); await gate('kiorly.revenue_assurance');
    await seedEligibility(c, ['sub_cl1'], ['fac_a', 'fac_b'], ['proc_knee']);
    await sc(ops, '/ops/scopes', { sub: 'sub_hp_a', kind: 'FACILITY', ref: 'fac_a' }).expect(201);
    await sc(ops, '/ops/scopes', { sub: 'sub_hp_b', kind: 'FACILITY', ref: 'fac_b' }).expect(201);
    await post(ops, '/access/agency', { sub: 'sub_ag_x', agencyRef: 'org_agency_x' }).expect(201);
    await post(ops, '/access/agency', { sub: 'sub_ag_y', agencyRef: 'org_agency_y' }).expect(201);
    await sc(ops, '/procedures/draft', { procedureId: 'proc_knee', specialty: 'ORTHOPAEDICS', nameEn: 'Knee arthroscopy', nameAr: 'منظار ركبة' }).expect(201);
    await sc(cl1, '/procedures/proc_knee/publish', { market: 'EG' }).expect(201);
    const comp = (componentId: string, kind: string, unitPriceMinor: number, recipient: string) => ({ componentId, kind, description: componentId, responsibleProviderRef: recipient, quantity: 1, unitPriceMinor, currency: 'EGP', inclusion: 'INCLUDED', clinicallyNecessary: kind === 'MEDICAL', mandatory: true, settlementRecipientRef: recipient, availability: 'AVAILABLE' });
    const pkg = await sc(ops, '/packages', { templateId: 'pkg_knee', operatingModel: 'COMPLETE_MEDICAL', market: 'EG', procedureId: 'proc_knee', currency: 'EGP', components: [comp('surg', 'MEDICAL', 100_000, 'fac_a'), comp('hotel', 'NON_MEDICAL', 40_000, 'org_agency_x')] }).expect(201);
    pkgId = pkg.body.id;
    await sc(ops2, `/packages/${pkgId}/publish`).expect(201);
  });

  /** The capture is reported by the provider's outbox to the marketplace: wait until the fee shows the collection (bounded). */
  const settled = async (feeId: string) => {
    for (let i = 0; i < 40; i++) { await c.get(OutboxService).processBatch(); if ((await c.prisma.raFee.findUniqueOrThrow({ where: { id: feeId } })).state === 'COLLECTED') return; await new Promise((r) => setTimeout(r, 500)); }
  };

  /** A synthetic surgical case with an accepted quotation. */
  const acceptedCase = async (patient: H = p1) => {
    const id = (await sc(patient, '/cases', { market: 'EG', procedureId: 'proc_knee', preferredLanguage: 'en' }).expect(201)).body.id as string;
    await sc(ops, `/cases/${id}/coordinator`, { coordinatorRef: 'sub_co1' }).expect(201);
    await sc(ops, `/cases/${id}/clinician`, { clinicianRef: 'sub_cl1', reason: 'initial assignment' }).expect(201);
    await sc(ops, `/cases/${id}/facility`, { facilityRef: 'fac_a', orgRef: 'org_a' }).expect(201);
    await sc(cl1, `/cases/${id}/assessment`, { state: 'COMPLETED' }).expect(201);
    const q = (await sc(co1, `/cases/${id}/quotations`, { templateDbId: pkgId, depositRequiredMinor: 5_000, validUntil: '2999-12-31' }).expect(201)).body;
    await sc(patient, `/quotations/${q.quotationId}/accept`).expect(201);
    return id;
  };
  const policy = async () => {
    const r = await post(fin, '/attribution/policies', { market: 'EG', windowDays: 180, effectiveFrom: '2026-01-01' }).expect(201);
    await post(fin, `/attribution/policies/${r.body.id}/approve`, { legalApprovalRef: 'LEGAL-1' }).expect(403); // maker cannot check
    await post(fin2, `/attribution/policies/${r.body.id}/approve`, { legalApprovalRef: 'LEGAL-1' }).expect(201);
  };
  const agreement = async (over: Record<string, unknown> = {}) => {
    const r = await post(fin, '/agreements', {
      agreementKey: 'agr_hosp_a', providerPartyRef: 'KIOREX', payerPartyRef: 'fac_a', partnerKind: 'HOSPITAL', market: 'EG', currency: 'EGP', feeType: 'PERCENT',
      coveredSources: ['KIOREX_MARKETPLACE'], basisComponents: ['MEDICAL'], terms: { rateBps: 500, existingPatientExcluded: true, settlementDays: 30, reportingDays: 1, remedies: ['PAYMENT_REMINDER'] },
      signedDocumentRef: 'doc-1', signedDocumentHash: HASH, legalApprovalRef: 'LEGAL-1', effectiveFrom: '2026-01-01', ...over,
    }).expect(201);
    await post(fin2, `/agreements/${r.body.id}/approve`).expect(201);
    return r.body as { id: string; agreementKey: string };
  };
  const attribute = (caseId: string, over: Record<string, unknown> = {}) => post(ops, `/cases/${caseId}/attribution`, { source: 'KIOREX_MARKETPLACE', authoritativeAt: new Date(Date.now() - 86_400_000).toISOString(), evidenceSource: 'BOOKING_SYSTEM', evidenceRef: 'inq-1', ...over });
  const hospitalDone = (caseId: string, originRef = 'adm-1') => post(hp_a, `/partner/cases/${caseId}/evidence`, { category: 'PROCEDURE_COMPLETED', originRef, occurredAt: '2026-12-01T10:00:00Z', evidenceRef: 'ward-record' }).expect(201);
  const externalRef = async (caseId: string) => (await c.prisma.raCase.findUniqueOrThrow({ where: { caseId } })).externalRef;
  const invoiced = async () => {
    await policy(); await agreement();
    const id = await acceptedCase();
    await attribute(id).expect(201);
    await hospitalDone(id);
    const fee = (await post(fin, `/cases/${id}/fees`, { agreementKey: 'agr_hosp_a' }).expect(201)).body;
    await post(fin, `/fees/${fee.id}/invoice`, { invoiceRef: 'INV-1' }).expect(201);
    await post(fin, `/fees/${fee.id}/invoice/approve`).expect(403);
    await post(fin2, `/fees/${fee.id}/invoice/approve`).expect(201);
    return { id, feeId: fee.id as string };
  };

  it('is OFF until the launch gate is recorded, and gives no role access it should not have', async () => {
    await c.flags.revokeGate('t', 'kiorly.revenue_assurance', 'test');
    expect((await get(fin, '/agreements').expect(403)).body.code).toBe('FEATURE_DISABLED');
    await gate('kiorly.revenue_assurance');
    for (const h of [p1, cl1, co1, hp_a, ag_x]) await get(h, '/workspace').expect(403);
    const noStepUp = await c.as('fin3', { roles: ['finance'] });
    expect((await post(noStepUp, '/agreements/x/approve').expect(401)).body.code).toBe('STEP_UP_REQUIRED');
  });

  it('51/54/55/57-61: attribution is recorded once, corrected only by a second person, and never rewritten or deleted', async () => {
    await policy();
    const id = await acceptedCase();
    const a = (await attribute(id).expect(201)).body;
    expect(a).toMatchObject({ version: 1, source: 'KIOREX_MARKETPLACE', windowDays: 180 });
    expect((await attribute(id, { source: 'HOSPITAL_DIRECT' }).expect(409)).body.code).toBe('RA_ATTRIBUTION_EXISTS');
    await expect(c.prisma.raAttribution.update({ where: { id: a.id }, data: { source: 'HOSPITAL_DIRECT' } })).rejects.toThrow(/append-only/);
    await expect(c.prisma.raAttribution.delete({ where: { id: a.id } })).rejects.toThrow(/append-only/);
    await hospitalDone(id);
    const req = (await post(hp_a, `/partner/cases/${id}/attribution/corrections`, { proposedSource: 'HOSPITAL_DIRECT', proposedOrgRef: 'fac_a', reason: 'patient attended the hospital first', evidenceRef: 'reg-card' }).expect(201)).body;
    await post(hp_b, `/partner/cases/${id}/attribution/corrections`, { proposedSource: 'HOSPITAL_DIRECT', reason: 'not my case at all', evidenceRef: 'x-1' }).expect(403);
    await post(fin, `/attribution/corrections/${req.id}/decision`, { approve: true }).expect(201);
    const history = (await get(fin, `/cases/${id}/attribution`).expect(200)).body;
    expect(history.map((h: { version: number; source: string }) => [h.version, h.source])).toEqual([[1, 'KIOREX_MARKETPLACE'], [2, 'HOSPITAL_DIRECT']]);
    const own = (await post(fin, `/cases/${id}/attribution/corrections`, { proposedSource: 'KIOREX_MARKETPLACE', reason: 'revert for testing', evidenceRef: 'e-2' }).expect(201)).body;
    expect((await post(fin, `/attribution/corrections/${own.id}/decision`, { approve: true }).expect(403)).body.code).toBe('RA_MAKER_CANNOT_CHECK');
  });

  it('52/53: an agency-direct customer keeps agency attribution and the platform cannot charge it', async () => {
    await policy(); await agreement();
    await post(fin, '/agreements', { agreementKey: 'agr_bad', providerPartyRef: 'KIOREX', payerPartyRef: 'org_agency_x', partnerKind: 'AGENCY', market: 'EG', currency: 'EGP', feeType: 'FIXED', coveredSources: ['AGENCY_DIRECT'], terms: { fixedMinor: 100 }, signedDocumentRef: 'doc-2', signedDocumentHash: HASH, effectiveFrom: '2026-01-01' })
      .expect(400).expect((r) => expect(r.body.code).toBe('RA_PARTNER_OWNED_CHANNEL'));
    const id = await acceptedCase();
    await attribute(id, { source: 'AGENCY_DIRECT', originatingOrgRef: 'org_agency_x' }).expect(201);
    await hospitalDone(id);
    const preview = (await get(fin, `/cases/${id}/entitlement`).expect(200)).body;
    expect(preview.results[0].entitlement).toEqual({ status: 'NOT_ELIGIBLE', reason: 'SOURCE_NOT_COVERED' });
    expect((await post(fin, `/cases/${id}/fees`, { agreementKey: 'agr_hosp_a' }).expect(409)).body.reason).toBe('SOURCE_NOT_COVERED');
    expect(await c.prisma.raFee.count()).toBe(0);
  });

  it('56/61: an existing patient is excluded on minimum evidence; an expired window owes nothing', async () => {
    await policy(); await agreement();
    const id = await acceptedCase();
    await attribute(id).expect(201);
    await hospitalDone(id);
    const claim = (await post(hp_a, `/partner/cases/${id}/existing-patient`, { claimantOrgRef: 'fac_a', relationshipSince: '2024-05-01', evidenceKind: 'REGISTRATION', evidenceRef: 'mrn-registration-date' }).expect(201)).body;
    expect((await get(fin, `/cases/${id}/entitlement`)).body.results[0].entitlement.reason).toBe('EXISTING_PATIENT_UNDER_REVIEW');
    await post(fin, `/existing-patient/${claim.id}/decision`, { approve: true }).expect(201);
    expect((await get(fin, `/cases/${id}/entitlement`)).body.results[0].entitlement.reason).toBe('EXISTING_PATIENT_EXCLUDED');
    const old = await acceptedCase(p2);
    await attribute(old, { authoritativeAt: '2024-01-01T00:00:00Z' }).expect(201);
    await hospitalDone(old, 'adm-2');
    const r = (await get(fin, `/cases/${old}/entitlement`)).body.results[0].entitlement;
    expect(['ATTRIBUTION_WINDOW_EXPIRED', 'NO_ATTRIBUTION_WINDOW']).toContain(r.reason);
  });

  it('63/66/67: cancellation, a patient report, a hotel stay or an admission never create a liability', async () => {
    await policy(); await agreement();
    const id = await acceptedCase();
    await attribute(id).expect(201);
    await post(p1, `/my/cases/${id}/confirmation`, { category: 'PROCEDURE_COMPLETED', provided: true }).expect(201);
    await post(p2, `/my/cases/${id}/confirmation`, { category: 'PROCEDURE_COMPLETED', provided: true }).expect(403);
    for (const category of ['HOTEL_STAY', 'HOSPITAL_ADMISSION']) await post(ops, `/cases/${id}/evidence`, { category, sourceKind: 'BOOKING_SYSTEM', originRef: category, occurredAt: '2026-12-01', evidenceRef: 'r-1' }).expect(201);
    expect((await post(fin, `/cases/${id}/fees`, { agreementKey: 'agr_hosp_a' }).expect(409)).body.reason).toBe('MILESTONE_NOT_CONFIRMED');
    await c.prisma.surgicalCase.update({ where: { id }, data: { journeyStatus: 'CANCELLED' } });
    expect((await post(fin, `/cases/${id}/fees`, { agreementKey: 'agr_hosp_a' }).expect(409)).body.reason).toBe('LEGITIMATE_CANCELLATION');
    await post(fin, '/scan').expect(201);
    expect(await c.prisma.raAlert.count({ where: { status: 'CONFIRMED' } })).toBe(0);
    expect((await get(p1, `/my/cases/${id}/payments`).expect(200)).body.payments).toEqual([]);
    const journey = (await get(p1, `/my/cases/${id}/journey`).expect(200)).body;
    expect(journey).toMatchObject({ confirmationRecorded: true });
    expect(journey.package.lines.map((l: { inclusion: string }) => l.inclusion)).toContain('INCLUDED');
    expect(JSON.stringify(journey)).not.toMatch(/agreement|payer|rateBps|settlementRecipient/i);
    await get(p2, `/my/cases/${id}/journey`).expect(403);
  });

  it('layers 3/8/15: one fee per case and agreement, snapshot immutable, two-person invoice, no overcollection, idempotent replay, reversal', async () => {
    const { id, feeId } = await invoiced();
    const fee = (await get(fin, `/fees?caseId=${id}`).expect(200)).body[0];
    expect(fee).toMatchObject({ amountMinor: 5_000, basisMinor: 100_000, currency: 'EGP', state: 'INVOICED' }); // 5% of the medical component only, never the hotel
    expect((await post(fin, `/cases/${id}/fees`, { agreementKey: 'agr_hosp_a' }).expect(201)).body.id).toBe(feeId);
    const snap = await c.prisma.raContractSnapshot.findFirstOrThrow({ where: { caseId: id } });
    await expect(c.prisma.raContractSnapshot.update({ where: { id: snap.id }, data: { hash: 'x' } })).rejects.toThrow(/append-only/);
    await expect(c.prisma.raAgreement.updateMany({ where: { agreementKey: 'agr_hosp_a' }, data: { terms: { rateBps: 900 } } })).rejects.toThrow(/immutable/);
    await expect(post(fin, '/agreements', { agreementKey: 'agr_hosp_a', providerPartyRef: 'KIOREX', payerPartyRef: 'fac_a', partnerKind: 'HOSPITAL', market: 'EG', currency: 'EGP', feeType: 'FIXED', coveredSources: ['KIOREX_MARKETPLACE'], terms: { fixedMinor: 1 }, signedDocumentRef: 'd2', signedDocumentHash: HASH, effectiveFrom: '2025-01-01' }).then((r) => post(fin2, `/agreements/${r.body.id}/approve`)).then((r) => r.body.code)).resolves.toBe('RA_BACKDATED_REVISION');
    await post(fin, `/fees/${feeId}/collections`, { amountMinor: 6_000, evidenceRef: 'bank-1' }).expect(400);
    await post(fin, `/fees/${feeId}/collections`, { amountMinor: 2_000, evidenceRef: 'bank-1' }).expect(201);
    expect((await post(fin, `/fees/${feeId}/collections`, { amountMinor: 2_000, evidenceRef: 'bank-1' }).expect(201)).body.collectedMinor).toBe(2_000);
    await post(fin, `/fees/${feeId}/collections`, { amountMinor: 1_000, evidenceRef: 'bank-1' }).expect(409);
    await post(fin, `/fees/${feeId}/collections`, { amountMinor: 3_000, evidenceRef: 'bank-2', paymentId: 'pay_none' }).expect(409);

    // the paying hospital opens a Kiorly Pay checkout. DEFECT-24: the payment is created by the Pay owner (the provider), so fake-checkout, intents, receipts and webhooks all reach the same owner
    await post(hp_b, `/partner/fac_a/fees/${feeId}/checkout`).expect(403);
    const co = (await post(hp_a, `/partner/fac_a/fees/${feeId}/checkout`).expect(201)).body;
    expect(co).toMatchObject({ amountMinor: 3_000, currency: 'EGP', status: 'CREATED' });
    expect(co.checkoutUrl).toContain(`/pay/fake-checkout/${co.paymentId}`);
    expect((await post(hp_a, `/partner/fac_a/fees/${feeId}/checkout`).expect(201)).body.paymentId).toBe(co.paymentId); // one open checkout per fee
    const pv = providerPrisma();
    expect(await pv.paymentIntent.findUniqueOrThrow({ where: { id: co.paymentId } })).toMatchObject({ purpose: 'SURGICAL_FEE', orderRef: feeId, amountMinor: 3_000, currency: 'EGP', status: 'CREATED', sub: 'sub_hp_a' });
    expect(await c.get(PrismaService).paymentIntent.count()).toBe(0); // the marketplace database holds no payment at all
    expect((await c.http().get(`/api/v1/pay/intents/${co.paymentId}`).set(hp_a).expect(200)).body).toMatchObject({ id: co.paymentId, status: 'CREATED', amountMinor: 3_000 });
    await c.http().get(`/api/v1/pay/intents/${co.paymentId}`).set(hp_b).expect(404);
    await c.http().get(`/api/v1/pay/intents/${co.paymentId}/receipt.pdf`).set(hp_a).expect(409); // not captured yet: no receipt
    await c.http().post(`/api/v1/pay/fake-checkout/${co.paymentId}/complete`).send({ outcome: 'pay' }).expect(200);
    await settled(feeId);
    expect((await pv.paymentIntent.findUniqueOrThrow({ where: { id: co.paymentId } })).status).toBe('CAPTURED');
    expect((await c.prisma.raFee.findUniqueOrThrow({ where: { id: feeId } })).state).toBe('COLLECTED');
    expect(await c.get(PrismaService).raFeeEvent.count({ where: { feeId, kind: 'COLLECTED', entryKey: `collect:${co.paymentId}` } })).toBe(1);
    const net = async (account: string) => { const r = (await pv.ledgerEntry.aggregate({ where: { account }, _sum: { debitMinor: true, creditMinor: true } }))._sum; return (r.creditMinor ?? 0) - (r.debitMinor ?? 0); };
    expect([await net('SURGICAL_SERVICE_FEES'), await net(`HELD:ra:${feeId}`)]).toEqual([3_000, 0]); // on the Pay owner's ledger; the marketplace ledger stays empty
    expect(await c.get(PrismaService).ledgerEntry.count()).toBe(0);
    const entries = () => pv.ledgerEntry.findMany({ where: { account: 'SURGICAL_SERVICE_FEES' } });
    expect((await entries()).reduce((a, e) => a + e.creditMinor - e.debitMinor, 0)).toBe(3_000);
    const pdf = await c.http().get(`/api/v1/pay/intents/${co.paymentId}/receipt.pdf`).set(hp_a).buffer(true).parse((res, cb) => { const d: Buffer[] = []; res.on('data', (x: Buffer) => d.push(x)); res.on('end', () => cb(null, Buffer.concat(d))); }).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf'); expect(Buffer.from(pdf.body).subarray(0, 4).toString()).toBe('%PDF');
    await c.http().get(`/api/v1/pay/intents/${co.paymentId}/receipt.pdf`).set(hp_b).expect(404);
    await c.http().post(`/api/v1/pay/fake-checkout/${co.paymentId}/complete`).send({ outcome: 'pay' }).expect(200); // a replay is a no-op
    await settled(feeId);
    expect(await net('SURGICAL_SERVICE_FEES')).toBe(3_000);

    await post(fin, `/fees/${feeId}/adjustments`, { kind: 'REVERSE', reason: 'synthetic refund of the service' }).expect(201);
    await post(fin, `/fees/${feeId}/adjustments/approve`).expect(403);
    expect((await post(fin2, `/fees/${feeId}/adjustments/approve`).expect(201)).body.state).toBe('REVERSED');
    expect((await entries()).reduce((a, e) => a + e.creditMinor - e.debitMinor, 0)).toBe(0);
    await post(fin2, `/fees/${feeId}/adjustments/approve`).expect(409);
  });

  it('D-QUAL-06: a commercial write and its audit row commit together or not at all', async () => {
    await policy();
    const id = await acceptedCase();
    await c.prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION ra_test_no_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit down'; END $$`);
    await c.prisma.$executeRawUnsafe(`CREATE TRIGGER ra_test_no_audit BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION ra_test_no_audit()`);
    try {
      await post(hp_a, `/partner/cases/${id}/evidence`, { category: 'PROCEDURE_COMPLETED', originRef: 'adm-1', occurredAt: '2026-12-01T10:00:00Z', evidenceRef: 'ward-record' }).expect(500);
      await post(p1, `/my/cases/${id}/confirmation`, { category: 'PROCEDURE_COMPLETED', provided: true }).expect(500);
      expect(await c.prisma.raEvidence.count({ where: { caseId: id } })).toBe(0);
      expect(await c.prisma.raCase.count({ where: { caseId: id } })).toBe(0);
      await post(fin, '/scan').expect(500);
      expect(await c.prisma.raAlert.count({ where: { caseId: id } })).toBe(0);
    } finally {
      await c.prisma.$executeRawUnsafe(`DROP TRIGGER ra_test_no_audit ON "AuditLog"`);
      await c.prisma.$executeRawUnsafe('DROP FUNCTION ra_test_no_audit()');
    }
  });
  it('DEFECT-24: a fee payment is refunded where it was created: the refund, the receipt and the ledger all live with the Pay owner', async () => {
    const { feeId } = await invoiced();
    const co = (await post(hp_a, `/partner/fac_a/fees/${feeId}/checkout`).expect(201)).body;
    expect(co).toMatchObject({ amountMinor: 5_000, status: 'CREATED' });
    await c.http().post(`/api/v1/pay/fake-checkout/${co.paymentId}/complete`).send({ outcome: 'pay' }).expect(200);
    await settled(feeId);
    expect((await c.prisma.raFee.findUniqueOrThrow({ where: { id: feeId } })).state).toBe('COLLECTED');
    const pv = providerPrisma();
    // the ops refund route reaches the Pay owner, which holds the payment (before this change it answered PAYMENT_NOT_FOUND for a marketplace-created payment)
    const opsRef = await staff(c, 'ops_eg', ['ops_admin'], { market: 'EG' });
    const r1 = await c.http().post('/api/v1/admin/payments/refund').set(opsRef).send({ paymentId: co.paymentId, amountMinor: 1_500, reason: 'synthetic service credit' }).expect(200);
    const r1b = await c.http().post('/api/v1/admin/payments/refund').set(opsRef).send({ paymentId: co.paymentId, amountMinor: 1_500, reason: 'synthetic service credit' }).expect(200);
    expect(r1b.body.id).toBe(r1.body.id); // idempotent
    expect(await pv.refund.count({ where: { paymentId: co.paymentId } })).toBe(1);
    expect(await pv.refund.findFirstOrThrow({ where: { paymentId: co.paymentId } })).toMatchObject({ amountMinor: 1_500 });
    expect((await c.http().post('/api/v1/admin/payments/refund').set(opsRef).send({ paymentId: co.paymentId, amountMinor: 9_000, reason: 'too much' })).status).toBeGreaterThanOrEqual(400); // capped at the capture
    for (let i = 0; i < 4; i++) await c.get(OutboxService).processBatch(200);
    expect((await pv.paymentIntent.findUniqueOrThrow({ where: { id: co.paymentId } })).refundedMinor).toBe(1_500);
    expect(await c.get(PrismaService).refund.count()).toBe(0); // nothing of this payment exists on the marketplace database
    const unbalanced = await pv.$queryRaw<{ txId: string }[]>`SELECT "txId" FROM "LedgerEntry" GROUP BY "txId" HAVING SUM("debitMinor") <> SUM("creditMinor")`;
    expect(unbalanced).toEqual([]);
  });

  it('S-077/078: a direct payment is reported by the partner, answered by the patient and verified by a second person, with no ledger posting', async () => {
    await policy();
    const id = await acceptedCase();
    const pay = { amountMinor: 20_000, currency: 'EGP', method: 'CASH', reference: 'rcpt-1', paidOn: '2026-12-02' };
    const row = (await post(hp_a, `/partner/cases/${id}/direct-payments`, pay).expect(201)).body;
    expect((await post(hp_a, `/partner/cases/${id}/direct-payments`, pay).expect(201)).body.id).toBe(row.id);
    await post(hp_a, `/partner/cases/${id}/direct-payments`, { ...pay, amountMinor: 1 }).expect(409);
    await post(hp_b, `/partner/cases/${id}/direct-payments`, { ...pay, reference: 'rcpt-2' }).expect(403);
    await post(p2, `/my/cases/${id}/direct-payments/${row.id}/answer`, { confirmed: true }).expect(403);
    await post(p1, `/my/cases/${id}/direct-payments/${row.id}/answer`, { confirmed: true }).expect(201);
    await post(p1, `/my/cases/${id}/direct-payments/${row.id}/answer`, { confirmed: false }).expect(409);
    await post(fin, `/direct-payments/${row.id}/decision`, { approve: true }).expect(201);
    expect((await get(p1, `/my/cases/${id}/payments`).expect(200)).body.directPayments).toEqual([expect.objectContaining({ state: 'VERIFIED', patientAnswer: 'CONFIRMED' })]);
    expect(await c.prisma.ledgerTx.count()).toBe(0);
    expect((await get(fin, `/cases/${id}/trace`).expect(200)).body.parties).toEqual([{ ref: 'fac_a', kind: 'FACILITY', canonicalId: null }]);
  });
  it('62: a cancelled case keeps its attribution and money history', async () => {
    const { id } = await invoiced();
    await c.prisma.surgicalCase.update({ where: { id }, data: { journeyStatus: 'CANCELLED' } });
    expect(await c.prisma.raAttribution.count({ where: { caseId: id } })).toBe(1);
    await expect(c.prisma.raCase.delete({ where: { caseId: id } })).rejects.toThrow(/append-only/);
  });

  it('64/65/68/69: detection raises explainable exceptions, conflicting reports open review, and a cleared condition closes itself', async () => {
    await policy(); await agreement();
    const id = await acceptedCase();
    await attribute(id).expect(201);
    await hospitalDone(id);
    await post(fin, '/scan').expect(201);
    let alerts = (await get(fin, `/alerts?caseId=${id}`).expect(200)).body as Array<{ ruleId: string; status: string; evidence: unknown; exposureMinor: number | null }>;
    expect(alerts.find((a) => a.ruleId === 'COMPLETION_WITHOUT_FEE')).toMatchObject({ status: 'SUSPECTED', exposureMinor: 5_000 });
    expect(alerts.map((a) => a.ruleId)).toContain('MISSING_PARTNER_REPORT');
    expect(alerts.every((a) => !!a.evidence)).toBe(true);
    await post(fin, '/scan').expect(201);
    expect(await c.prisma.raAlert.count({ where: { caseId: id } })).toBe(alerts.length); // idempotent
    await post(fin, `/cases/${id}/fees`, { agreementKey: 'agr_hosp_a' }).expect(201);
    await post(fin, '/scan').expect(201);
    alerts = (await get(fin, `/alerts?caseId=${id}`)).body;
    expect(alerts.find((a) => a.ruleId === 'COMPLETION_WITHOUT_FEE')!.status).toBe('DISMISSED');
    await post(cl1, `/clinician/cases/${id}/evidence`, { category: 'PROCEDURE_COMPLETED', originRef: 'surgeon-note', claim: 'DID_NOT_OCCUR', occurredAt: '2026-12-02', evidenceRef: 'note' }).expect(201);
    await post(fin, '/scan').expect(201);
    expect((await get(fin, `/alerts?caseId=${id}`)).body.map((a: { ruleId: string }) => a.ruleId)).toContain('CONFLICTING_REPORTS');
    expect((await get(fin, `/cases/${id}/summary`).expect(200)).body).toMatchObject({ basis: 'RULE_BASED_SUMMARY_NOT_AI', completion: { confidence: 'CONTRADICTED' } });
    // advisor: rules only while its model flag is off; it writes no business row
    const before = await c.prisma.raAlert.count();
    const advice = (await get(fin, `/cases/${id}/advisor?lang=ar`).expect(200)).body;
    expect(advice).toMatchObject({ basis: 'RULE_BASED_SUMMARY_NOT_AI', narrative: null, decides: false });
    expect(advice.steps).toContain('REQUEST_FACILITY_CONFIRMATION');
    const q = (await get(fin, '/advisor/queue').expect(200)).body;
    expect(q.queue[0]).toMatchObject({ suggestedStep: expect.any(String) });
    expect(q.openCount).toBeGreaterThan(0);
    expect(await c.prisma.raAlert.count()).toBe(before);
    await get(hp_a, `/cases/${id}/advisor`).expect(403);
    expect((await get(fin, '/partners/fac_a/indicators').expect(200)).body.patterns.every((x: { status: string }) => x.status !== 'REVIEW')).toBe(true);
    expect((await get(fin, '/workspace').expect(200)).body.detectionQuality.map((x: { ruleId: string }) => x.ruleId)).toContain('CONFLICTING_REPORTS');
  });

  it('layer 7: statements keep only the partner own covered cases, balance, refuse duplicates and reconcile under a second person', async () => {
    const { id } = await invoiced();
    const other = (await sc(p2, '/cases', { market: 'EG', procedureId: 'proc_knee', preferredLanguage: 'en' }).expect(201)).body.id as string;
    await post(ops, `/cases/${other}`).expect(201);
    await sc(ops, `/cases/${other}/facility`, { facilityRef: 'fac_b', orgRef: 'org_b' }).expect(201);
    const body = {
      partnerRef: 'fac_a', currency: 'EGP', periodStart: '2026-12-01', periodEnd: '2026-12-31', openingMinor: 0, closingMinor: 5_000,
      lines: [
        { caseRef: await externalRef(id), serviceCompleted: true, completedOn: '2026-12-01', invoiceRef: 'H-1', invoiceAmountMinor: 120_000, feeMinor: 5_000 },
        { caseRef: await externalRef(other), serviceCompleted: true, feeMinor: 0 },
      ],
    };
    await post(hp_b, '/partner/statements', body).expect(403);
    await post(hp_a, '/partner/statements', { ...body, closingMinor: 1 }).expect(400);
    const s = (await post(hp_a, '/partner/statements', body).expect(201)).body;
    expect(s).toMatchObject({ version: 1, rejectedLines: 1 });
    expect((await post(hp_a, '/partner/statements', body).expect(409)).body.code).toBe('RA_DUPLICATE_STATEMENT');
    const done = (await post(fin, `/statements/${s.id}/decision`, { approve: true }).expect(201)).body;
    expect(done.reconciliation.matches).toHaveLength(1);
    expect(done.reconciliation.unmatchedLedger).toHaveLength(0);
    await post(fin, '/scan').expect(201);
    // the invoice is 20,000 below the accepted total of 140,000
    expect((await get(fin, `/alerts?caseId=${id}`)).body.find((a: { ruleId: string }) => a.ruleId === 'INVOICE_DIFFERS_FROM_QUOTE')).toMatchObject({ category: 'UNDERREPORTED_INVOICE' });
    expect((await get(hp_a, '/partner/fac_a/statements').expect(200)).body).toHaveLength(1);
    await get(hp_b, '/partner/fac_a/statements').expect(403);
  });

  it('layers 10 and 77: investigations run in order with independent approval; disputes hold the fee; remedies need the contract', async () => {
    await policy(); await agreement();
    const id = await acceptedCase();
    await attribute(id).expect(201);
    await hospitalDone(id);
    await post(fin, '/scan').expect(201);
    const alert = (await get(fin, `/alerts?caseId=${id}`)).body.find((a: { ruleId: string }) => a.ruleId === 'COMPLETION_WITHOUT_FEE');
    const inv = (await post(fin, `/alerts/${alert.id}/investigation`, { note: 'opened from the queue' }).expect(201)).body;
    const step = (h: H, to: string, extra: object = {}) => post(h, `/investigations/${inv.id}/advance`, { to, note: `step ${to}`, ...extra });
    await step(fin, 'ASSESSED').expect(409);
    for (const to of ['EVIDENCE_COLLECTION', 'ASSIGNED', 'ENTITLEMENT_REVIEW', 'PARTIES_CONTACTED', 'EXPLANATION_RECEIVED', 'ASSESSED']) await step(fin, to).expect(201);
    await step(fin, 'RESOLUTION_PROPOSED', { outcome: 'CONFIRMED', category: 'MISSING_FEE_POSTING' }).expect(201);
    await step(fin, 'APPROVED').expect(409);
    await post(fin, `/investigations/${inv.id}/approve`, { note: 'self approval' }).expect(403);
    await post(fin2, `/investigations/${inv.id}/approve`, { note: 'independent approval' }).expect(201);
    await step(fin, 'CORRECTION_EXECUTED', { recoveryMinor: 5_000 }).expect(400);
    await step(fin, 'CORRECTION_EXECUTED', { recoveryMinor: 5_000, recoveryCostMinor: 100, evidenceRef: 'posting' }).expect(201);
    await step(fin, 'OUTCOME_VERIFIED').expect(201);
    await step(fin, 'CLOSED').expect(201);
    await step(fin, 'REOPENED').expect(409);
    await step(fin, 'REOPENED', { evidenceRef: 'new material' }).expect(201);
    expect((await get(fin, `/investigations/${inv.id}/history`).expect(200)).body.length).toBe(13);

    await post(fin, '/remedies', { agreementKey: 'agr_hosp_a', partnerRef: 'fac_a', kind: 'PAYMENT_REMINDER', investigationId: inv.id }).expect(409); // reopened: approval cleared
    const fee = (await post(fin, `/cases/${id}/fees`, { agreementKey: 'agr_hosp_a' }).expect(201)).body;
    const d = (await post(hp_a, '/partner/disputes', { partnerRef: 'fac_a', kind: 'FEE_CALCULATION', caseId: id, feeId: fee.id, evidenceRef: 'calc', description: 'component was discounted' }).expect(201)).body;
    await post(hp_b, '/partner/disputes', { partnerRef: 'fac_b', kind: 'FEE_CALCULATION', caseId: id, evidenceRef: 'calc', description: 'not our case' }).expect(403);
    expect((await get(fin, `/fees?caseId=${id}`)).body[0].state).toBe('DISPUTED');
    await post(fin, `/disputes/${d.id}/decision`, { decision: 'REJECTED', note: 'calculation verified' }).expect(201);
    expect((await get(fin, `/fees?caseId=${id}`)).body[0].state).toBe('ELIGIBLE');
  });

  it('part 23: workspace totals are per currency, traceable, and state no rate they cannot support', async () => {
    const { id } = await invoiced();
    await acceptedCase(p2);
    const w = (await get(fin, '/workspace?market=EG').expect(200)).body;
    expect(w.cases.total).toBe(2);
    expect(w.cases.bySource).toMatchObject({ KIOREX_MARKETPLACE: 1, NOT_RECORDED: 1 });
    expect(w.money).toHaveLength(1);
    expect(w.money[0]).toMatchObject({ currency: 'EGP', eligibleFeeMinor: 5_000, outstandingMinor: 5_000, quotationValueMinor: 280_000, confirmedLeakageRateBps: null });
    expect(w.queues.settlementDeadlines).toHaveLength(1);
    expect((await get(fin, '/workspace?source=AGENCY_DIRECT')).body.cases.total).toBe(0);
    const t = (await get(fin, `/cases/${id}/trace`).expect(200)).body;
    expect(t.fees).toHaveLength(1);
    expect(t.snapshots).toHaveLength(1);
    expect(t.feeEvents.map((e: { kind: string }) => e.kind)).toEqual(['POSTED', 'INVOICE_PROPOSED', 'INVOICED']);
    expect((await get(fin, '/partners/fac_a/indicators').expect(200)).body).toMatchObject({ confidence: 'INSUFFICIENT_SAMPLE', automaticPenalty: false });
  });

  it('layers 11, 12 and part 24: an agency sees only its own business; unknown stays unknown; actions need a verified outcome', async () => {
    await policy();
    const id = await acceptedCase();
    await attribute(id, { source: 'AGENCY_DIRECT', originatingOrgRef: 'org_agency_x' }).expect(201);
    for (const h of [ag_y, fin, hp_a]) await get(h, '/agency/org_agency_x/command-center').expect(403);
    await post(ag_y, '/agency/org_agency_y/costs', { caseId: id, kind: 'HOSPITAL', amountMinor: 1, currency: 'EGP', basis: 'ACTUAL', sourceRef: 'x1' }).expect(403);
    let cc = (await get(ag_x, '/agency/org_agency_x/command-center').expect(200)).body;
    expect(cc.money[0]).toMatchObject({ grossPackageValueMinor: 140_000, agencyRevenueMinor: 40_000, contributionMarginMinor: null, supplierLiabilitiesMinor: null });
    for (const [kind, amountMinor] of [['HOSPITAL', 30_000], ['SURGEON', 10_000], ['ACCOMMODATION', 5_000], ['TRANSPORT', 2_000], ['COORDINATOR_LABOUR', 1_000]] as const) await post(ag_x, '/agency/org_agency_x/costs', { caseId: id, kind, amountMinor, currency: 'EGP', basis: 'ACTUAL', sourceRef: `inv-${kind}` }).expect(201);
    cc = (await get(ag_x, '/agency/org_agency_x/command-center')).body;
    expect(cc.money[0].contributionMarginMinor).toBe(-8_000);
    expect((await get(ag_y, '/agency/org_agency_y/command-center')).body.leads).toBe(0);
    const sup = await c.prisma.travelSupplier.create({ data: { agencyId: 'org_agency_x', kind: 'HOTEL', name: 'Synthetic Stay' } });
    for (const [version, unitPriceMinor] of [[1, 1000], [2, 1200]] as const) await c.prisma.travelSupplierContract.create({ data: { agencyId: 'org_agency_x', supplierId: sup.id, version, serviceScope: 'rooms', ratesJson: [{ key: 'double', unitPriceMinor, currency: 'EGP' }], validFrom: new Date('2026-01-01'), createdBy: 'sub_x' } });
    await post(ag_x, '/agency/org_agency_x/actions/refresh').expect(201);
    expect((await post(ag_x, '/agency/org_agency_x/actions/refresh').expect(201)).body.created).toBe(0);
    const action = (await get(ag_x, '/agency/org_agency_x/actions').expect(200)).body.find((a: { ruleId: string }) => a.ruleId === 'UNPROFITABLE_PACKAGE');
    expect((await get(ag_x, '/agency/org_agency_x/actions')).body.map((a: { ruleId: string }) => a.ruleId)).toContain('SUPPLIER_PRICE_INCREASE');
    const move = (to: string, extra: object = {}) => post(ag_x, `/agency/org_agency_x/actions/${action.id}/transition`, { to, ...extra });
    await move('VERIFIED').expect(409);
    await move('UNDER_REVIEW').expect(201); await move('ASSIGNED').expect(201); await move('IN_PROGRESS').expect(201); await move('COMPLETED').expect(201);
    expect((await move('VERIFIED', { measuredOutcome: 'margin positive next month' }).expect(403)).body.code).toBe('RA_MAKER_CANNOT_CHECK');
    const sim = (await post(ag_x, '/agency/org_agency_x/twin', { baseline: { currency: 'EGP', casesPerMonth: 4, avgRevenueMinor: 40_000, avgHotelCostMinor: 5_000, avgTransportCostMinor: 2_000, avgOtherVariableCostMinor: 0, coordinators: 1, casesPerCoordinator: 10, coordinatorMonthlyCostMinor: 20_000 }, change: { hotelCostDeltaBps: 2000 } }).expect(201)).body;
    expect(sim).toMatchObject({ basis: 'SIMULATION', contributionDeltaMinor: -4_000 });
  });
});
