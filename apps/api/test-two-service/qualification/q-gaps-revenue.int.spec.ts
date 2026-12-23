import 'reflect-metadata';
import { createCtx, TestCtx } from '../../test/harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';
import { RaFinanceService } from '../../src/revenue-assurance/revenue-assurance-public';
import { providerPrisma } from '../../test/two-service';

/** Scenarios that had code and no test (S-060, S-069, S-078, S-088, S-139, I-109). Synthetic only. */
type H = { Authorization: string };
const SC = '/api/v1/surgical-care';
const RA = '/api/v1/revenue-assurance';
const HASH = 'a'.repeat(64);

describe('qualification gaps: fees, disputes, amendments, agency payments, lineage', () => {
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

  afterEach(() => { jest.restoreAllMocks(); delete process.env.KX_IDENTITY_MERGE_ENABLED; });

  it('[S-088] only the party that owes a fee can pay it, and only for the open amount', async () => {
    const { feeId } = await invoiced();
    await post(hp_b, `/partner/fac_a/fees/${feeId}/checkout`).expect(403);
    await post(hp_b, `/partner/fac_b/fees/${feeId}/checkout`).expect(404);
    await post(p1, `/partner/fac_a/fees/${feeId}/checkout`).expect(403);
    const r = (await post(hp_a, `/partner/fac_a/fees/${feeId}/checkout`).expect(201)).body;
    const fee = await c.prisma.raFee.findUniqueOrThrow({ where: { id: feeId } });
    expect(r).toMatchObject({ amountMinor: fee.amountMinor, currency: 'EGP' });
    expect(fee.collectedMinor).toBe(0); // opening a checkout collects nothing
    expect((await post(fin, `/fees/${feeId}/collections`, { amountMinor: fee.amountMinor, evidenceRef: 'bank-x', paymentId: r.paymentId }).expect(409)).body.code).toBe('RA_PAYMENT_NOT_FOR_FEE'); // not captured
  });

  it('[S-139] a payment provider outage leaves the fee open and a retry works', async () => {
    const { feeId } = await invoiced();
    // DEFECT-24: the payment is created by the Pay owner over the signed port, so the outage is the port to the provider being down
    const ra = c.get(RaFinanceService) as unknown as { payOrder: { createOrderIntent(i: unknown): Promise<unknown> } };
    const real = ra.payOrder; ra.payOrder = { ...real, createOrderIntent: async () => { throw new Error('synthetic provider outage'); } } as typeof real;
    try { expect((await post(hp_a, `/partner/fac_a/fees/${feeId}/checkout`)).status).toBeGreaterThanOrEqual(500); } finally { ra.payOrder = real; }
    expect(await c.prisma.raFee.findUniqueOrThrow({ where: { id: feeId } })).toMatchObject({ state: 'INVOICED', collectedMinor: 0 });
    expect(await c.prisma.auditLog.count({ where: { action: 'surgical.fee.checkout_opened' } })).toBe(0);
    expect(await providerPrisma().paymentIntent.count({ where: { orderRef: feeId } })).toBe(0); // no orphan payment anywhere
    await post(hp_a, `/partner/fac_a/fees/${feeId}/checkout`).expect(201);
    expect(await providerPrisma().paymentIntent.count({ where: { orderRef: feeId, purpose: 'SURGICAL_FEE' } })).toBe(1); // exactly one payment, on the Pay owner
  });

  it('[S-060] an attribution dispute holds the fee until a second person decides it, and leaves the attribution history as it was', async () => {
    const { id, feeId } = await invoiced();
    const d = (await post(hp_a, '/partner/disputes', { partnerRef: 'fac_a', kind: 'ATTRIBUTION', caseId: id, feeId, evidenceRef: 'reg-card', description: 'patient attended us first' }).expect(201)).body;
    expect((await c.prisma.raFee.findUniqueOrThrow({ where: { id: feeId } })).state).toBe('DISPUTED');
    await post(hp_a, `/disputes/${d.id}/decision`, { decision: 'UPHELD', note: 'own dispute' }).expect(403);
    await post(fin, `/disputes/${d.id}/decision`, { decision: 'UNDER_REVIEW', note: 'checking the register' }).expect(201);
    expect((await post(fin, `/disputes/${d.id}/decision`, { decision: 'REJECTED', note: 'attribution record predates the visit' }).expect(201)).body.state).toBe('REJECTED');
    expect((await c.prisma.raFee.findUniqueOrThrow({ where: { id: feeId } })).state).toBe('INVOICED');
    expect(await c.prisma.raAttribution.count({ where: { caseId: id } })).toBe(1);
  });

  it('[S-078] an agency reports a payment made to it, the patient confirms and finance verifies, with no ledger posting', async () => {
    await policy();
    const id = await acceptedCase();
    await attribute(id, { source: 'AGENCY_DIRECT', originatingOrgRef: 'org_agency_x' }).expect(201);
    const pay = { amountMinor: 20_000, currency: 'EGP', method: 'CASH', reference: 'ag-rcpt-1', paidOn: '2026-12-02' };
    await post(ag_y, `/partner/cases/${id}/direct-payments`, pay).expect(403);
    const row = (await post(ag_x, `/partner/cases/${id}/direct-payments`, pay).expect(201)).body;
    await post(p1, `/my/cases/${id}/direct-payments/${row.id}/answer`, { confirmed: true }).expect(201);
    await post(fin, `/direct-payments/${row.id}/decision`, { approve: true }).expect(201);
    expect((await get(p1, `/my/cases/${id}/payments`).expect(200)).body.directPayments).toEqual([expect.objectContaining({ state: 'VERIFIED' })]);
    expect(await c.prisma.ledgerTx.count()).toBe(0);
  });

  it('[S-069] an accepted amended quotation clears the invoice discrepancy', async () => {
    const { id } = await invoiced();
    const body = { partnerRef: 'fac_a', currency: 'EGP', periodStart: '2026-12-01', periodEnd: '2026-12-31', openingMinor: 0, closingMinor: 5_000,
      lines: [{ caseRef: await externalRef(id), serviceCompleted: true, completedOn: '2026-12-01', invoiceRef: 'H-1', invoiceAmountMinor: 120_000, feeMinor: 5_000 }] };
    const s = (await post(hp_a, '/partner/statements', body).expect(201)).body;
    await post(fin, `/statements/${s.id}/decision`, { approve: true }).expect(201);
    const open = async () => ((await get(fin, `/alerts?caseId=${id}`)).body as Array<{ ruleId: string; status: string }>).filter((a) => a.ruleId === 'INVOICE_DIFFERS_FROM_QUOTE' && !['RESOLVED', 'DISMISSED'].includes(a.status));
    await post(fin, '/scan').expect(201);
    expect(await open()).toHaveLength(1);
    const comp = (componentId: string, unitPriceMinor: number) => ({ componentId, kind: 'MEDICAL', description: componentId, responsibleProviderRef: 'fac_a', quantity: 1, unitPriceMinor, currency: 'EGP', inclusion: 'INCLUDED', refundTerms: 'x', cancellationTerms: 'y' });
    const pkg = (await sc(ops, '/packages', { templateId: 'pkg_knee_amended', operatingModel: 'COMPLETE_MEDICAL', market: 'EG', procedureId: 'proc_knee', currency: 'EGP', components: [comp('surg', 120_000)] }).expect(201)).body;
    await sc(ops2, `/packages/${pkg.id}/publish`).expect(201);
    const q = (await sc(co1, `/cases/${id}/quotations`, { templateDbId: pkg.id, depositRequiredMinor: 5_000, validUntil: '2999-12-31', amendmentReason: 'component removed after review' }).expect(201)).body;
    await sc(p1, `/quotations/${q.quotationId}/accept`).expect(201);
    await post(fin, '/scan').expect(201);
    expect(await open()).toHaveLength(0);
  });

  it('[I-109] merging the facility identity keeps the approved fee and its parties, and the trace follows the survivor', async () => {
    process.env.KX_IDENTITY_MERGE_ENABLED = 'true';
    const { id, feeId } = await invoiced();
    const ID = '/api/v1/identity';
    const idp = (h: H, path: string, body: unknown) => c.http().post(`${ID}${path}`).set(h).send(body as object);
    const mk = async (n: string) => (await idp(ops, '/facilities', { market: 'EG', kind: 'HOSPITAL', nameEn: `Synthetic Hospital ${n}`, nameAr: 'مستشفى تجريبي', licenceAuthority: `SYN_${n}`, licenceNumber: 'F-1' }).expect(201)).body.id as string;
    const source = await mk('OLD'); const target = await mk('NEW');
    await c.prisma.identityMapping.create({ data: { entityType: 'FACILITY', product: 'SURGICAL_CARE', sourceOrgRef: '', localId: 'fac_a', canonicalId: source, originalCanonicalId: source, status: 'ACTIVE', createdBy: 'seed' } });
    const trace = async () => (await get(fin, `/cases/${id}/trace`).expect(200)).body as { parties: Array<{ canonicalId: string }> };
    expect((await trace()).parties[0]!.canonicalId).toBe(source);
    const before = await c.prisma.raFee.findUniqueOrThrow({ where: { id: feeId } });
    const admin = await mfa('adm_other', ['super_admin']);
    const p = (await idp(ops, '/governance/proposals/merge', { entityType: 'FACILITY', sourceId: source, targetId: target, reason: 'same hospital', evidenceRefs: ['doc:licence-1'] }).expect(201)).body;
    await idp(admin, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(201);
    expect((await trace()).parties[0]!.canonicalId).toBe(target);
    expect(await c.prisma.raFee.findUniqueOrThrow({ where: { id: feeId } })).toEqual(before);
  });

  it('[S-050] an agency statement is limited to its own cases, balances, matches the fee it owes and is reconciled by a second person', async () => {
    await policy(); await agreement({ agreementKey: 'agr_agency_x', payerPartyRef: 'org_agency_x', partnerKind: 'AGENCY' });
    const id = await acceptedCase();
    await post(ops, `/cases/${id}`, { agencyRef: 'org_agency_x' }).expect(201);
    await attribute(id, { originatingOrgRef: 'org_agency_x' }).expect(201);
    await hospitalDone(id);
    const fee = (await post(fin, `/cases/${id}/fees`, { agreementKey: 'agr_agency_x' }).expect(201)).body;
    const body = { partnerRef: 'org_agency_x', currency: 'EGP', periodStart: '2026-12-01', periodEnd: '2026-12-31', openingMinor: 0, closingMinor: fee.amountMinor,
      lines: [{ caseRef: await externalRef(id), serviceCompleted: true, completedOn: '2026-12-01', invoiceRef: 'AG-1', invoiceAmountMinor: 140_000, feeMinor: fee.amountMinor }] };
    await post(ag_y, '/partner/statements', body).expect(403);
    await post(ag_x, '/partner/statements', { ...body, closingMinor: 1 }).expect(400);
    const st = (await post(ag_x, '/partner/statements', body).expect(201)).body;
    expect(st.rejectedLines).toBe(0);
    await post(ag_x, '/partner/statements', body).expect(409);
    const done = (await post(fin, `/statements/${st.id}/decision`, { approve: true }).expect(201)).body;
    expect(done.reconciliation.matches).toEqual([expect.objectContaining({ ledgerId: fee.id })]);
    expect(done.reconciliation.amountDiffers).toEqual([]);
    await get(ag_y, '/partner/org_agency_x/statements').expect(403);
  });
});
