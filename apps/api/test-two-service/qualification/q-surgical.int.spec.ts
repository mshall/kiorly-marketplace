import 'reflect-metadata';
import { createCtx, TestCtx } from '../../test/harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';

/**
 * Independent qualification, Surgical & Medical Tourism V2.0 (PART 32), scenarios the owners' suites do not cover.
 * `[S-nnn]` in a test name is the scenario it records. Real database, synthetic data only; nothing books, sends or pays.
 */
type H = { Authorization: string };
const SC = '/api/v1/surgical-care';
const D = `${SC}/discovery`;
const MT = '/api/v1/medical-travel';
const RA = '/api/v1/revenue-assurance';
const HASH = 'a'.repeat(64);

describe('qualification: surgical V2 gaps', () => {
  let c: TestCtx;
  let pat: H, pat2: H, ops: H, ops2: H, fin: H, fin2: H, hpA: H, hpB: H, hpC: H, surgeon: H, surgeon2: H, co1: H, owner: H, other: H, coord: H, agX: H;
  let surgeonId: string, surgeon2Id: string, affA: string;
  const post = (h: H, url: string, body: unknown = {}) => c.http().post(url).set(h).send(body as object);
  const put = (h: H, url: string, body: unknown = {}) => c.http().put(url).set(h).send(body as object);
  const patch = (h: H, url: string, body: unknown = {}) => c.http().patch(url).set(h).send(body as object);
  const get = (h: H, url: string) => c.http().get(url).set(h);
  const mfa = async (sub: string, roles: string[], authAge = 0) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) - authAge } })}` });
  const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const gate = (key: string) => put(ops, `/api/v1/admin/flags/${key}/gate`, { gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  const facility = (id: string, extra: object = {}) => c.prisma.registryFacility.create({ data: { id, market: 'EG', kind: 'HOSPITAL', nameEn: `Synthetic ${id}`, nameAr: 'منشأة تجريبية', licenceAuthority: 'SYN', licenceNumber: id, procedureCapabilities: ['proc_knee'], status: 'VERIFIED', createdBy: 'seed', verifiedBy: 'seed2', ...extra } });

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });

  beforeEach(async () => {
    await c.reset();
    pat = await c.as('sub_p1'); pat2 = await c.as('sub_p2');
    ops = await mfa('adm1', ['super_admin', 'ops_admin']); ops2 = await mfa('adm2', ['ops_admin']);
    fin = await mfa('fin1', ['finance']); fin2 = await mfa('fin2', ['finance']);
    hpA = await mfa('sub_hp_a', ['hospital_partner']); hpB = await mfa('sub_hp_b', ['hospital_partner']); hpC = await mfa('sub_hp_c', ['hospital_partner']);
    surgeon = await c.as('sub_cl1', { roles: ['clinician'] }); surgeon2 = await c.as('sub_cl2', { roles: ['clinician'] });
    co1 = await c.as('sub_co1', { roles: ['coordinator'] });
    owner = await c.as('sub_owner'); other = await c.as('sub_other_owner'); coord = await c.as('sub_coord');
    agX = await mfa('sub_ag_x', ['agency_partner']);
    for (const sub of ['sub_p1', 'sub_p2']) await put(await c.as(sub), '/api/v1/me/profile', { nameEn: 'Synthetic Person', dateOfBirth: '1980-01-01', gender: 'FEMALE' }).expect(200);
    for (const k of ['kiorly.surgical_care', 'kiorly.surgical_travel', 'kiorly.revenue_assurance']) await gate(k);
    // surgeon 1 at hospitals A and C, surgeon 2 at hospital A; B has no surgeon
    await seedEligibility(c, ['sub_cl1'], ['fac_a', 'fac_c'], ['proc_knee']);
    await seedEligibility(c, ['sub_cl2'], ['fac_a'], ['proc_knee']);
    await facility('fac_b');
    surgeonId = (await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_cl1' } })).id;
    surgeon2Id = (await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_cl2' } })).id;
    affA = (await c.prisma.registryAffiliation.findFirstOrThrow({ where: { practitionerId: surgeonId, facilityId: 'fac_a' } })).id;
    await c.prisma.surgicalProcedure.create({ data: { procedureId: 'proc_knee', specialty: 'ORTHOPAEDICS', nameEn: 'Knee arthroscopy', nameAr: 'منظار ركبة', publicationStatus: 'PUBLISHED', marketsEnabled: ['EG'], categoryApprovedByMarket: { EG: true }, clinicalReviewBy: 'x', clinicalReviewedAt: new Date() } });
    for (const [sub, ref] of [['sub_hp_a', 'fac_a'], ['sub_hp_b', 'fac_b'], ['sub_hp_c', 'fac_c']]) await post(ops, `${SC}/ops/scopes`, { sub, kind: 'FACILITY', ref }).expect(201);
  });

  const direct = (h: H, facilityId: string, practitionerId = surgeonId) => post(h, `${D}/bookings`, { practitionerId, facilityId, procedureId: 'proc_knee', market: 'EG' });
  const eligibility = async (facilityId: string, practitionerId = surgeonId) => (await get(ops, `${SC}/registry/eligibility?practitionerId=${practitionerId}&facilityId=${facilityId}&procedureId=proc_knee`).expect(200)).body as { eligible: boolean; reasons: string[] };

  // ───────── domestic ─────────
  it('[S-002][S-003][S-004][S-005][S-006] surgeon and hospital discovery: one surgeon at two hospitals, one hospital with two surgeons, same surgeon compared', async () => {
    const surgeons = (await get(pat, `${D}/surgeons?market=EG`).expect(200)).body;
    expect(JSON.stringify(surgeons)).toContain(surgeonId);
    expect(JSON.stringify(surgeons)).toContain(surgeon2Id);
    const hospitals = JSON.stringify((await get(pat, `${D}/hospitals?market=EG`).expect(200)).body);
    expect(hospitals).toContain('fac_a'); expect(hospitals).toContain('fac_c');
    const one = JSON.stringify((await get(pat, `${D}/surgeons/${surgeonId}?market=EG`).expect(200)).body);
    expect(one).toContain('fac_a'); expect(one).toContain('fac_c'); expect(one).not.toContain('fac_b');
    const proc = (await get(pat, `${D}/procedures/proc_knee?market=EG`).expect(200)).body.combinations as Array<{ facility: { id: string } }>;
    expect(proc.filter((x) => x.facility.id === 'fac_a')).toHaveLength(2);
    expect(proc.filter((x) => x.facility.id === 'fac_c')).toHaveLength(1);
  });

  it('[S-007] different hospital-specific prices for the same surgeon stay attached to their hospital', async () => {
    const offer = { practitionerId: surgeonId, procedureId: 'proc_knee', market: 'EG', currency: 'EGP' };
    await put(hpA, `${D}/facilities/fac_a/offers`, { ...offer, priceFromMinor: 90_000 }).expect(200);
    await put(hpC, `${D}/facilities/fac_c/offers`, { ...offer, priceFromMinor: 120_000 }).expect(200);
    const rows = (await get(pat, `${D}/procedures/proc_knee?market=EG`).expect(200)).body.combinations as Array<{ facility: { id: string }; practitioner?: { id: string } }>;
    const price = (f: string) => JSON.stringify(rows.filter((r) => r.facility.id === f));
    expect(price('fac_a')).toContain('90000'); expect(price('fac_a')).not.toContain('120000');
    expect(price('fac_c')).toContain('120000');
    await put(hpA, `${D}/facilities/fac_c/offers`, { ...offer, priceFromMinor: 1 }).expect(403);
  });

  it('[S-009] a privilege at the main site does not extend to a branch of it', async () => {
    await facility('fac_a_branch', { parentId: 'fac_a' });
    const r = await eligibility('fac_a_branch');
    expect(r.eligible).toBe(false);
    expect(r.reasons).toEqual(expect.arrayContaining(['AFFILIATION_NOT_ACTIVE', 'PRIVILEGE_NOT_ACTIVE']));
    await direct(pat, 'fac_a_branch').expect(400);
  });

  it('[S-010] an expired professional licence is rejected at eligibility, discovery and booking; historical cases stay intact', async () => {
    // Confirm a case while the licence is still valid — this is the historical transaction Scenario K must preserve.
    const caseId = (await direct(pat, 'fac_a').expect(201)).body.caseId as string;
    const before = await c.prisma.surgicalCase.findUniqueOrThrow({ where: { id: caseId } });
    expect(before).toMatchObject({ id: caseId, procedureId: 'proc_knee', market: 'EG' });
    const bookingBefore = await c.prisma.surgicalBookingRequest.findUnique({ where: { caseId } });
    expect(bookingBefore).toMatchObject({ caseId, facilityId: 'fac_a', practitionerId: surgeonId, procedureId: 'proc_knee' });

    await c.prisma.registryPractitioner.update({ where: { id: surgeonId }, data: { licenceValidTo: new Date(Date.now() - 1000) } });
    expect((await eligibility('fac_a')).reasons).toContain('PRACTITIONER_LICENCE_EXPIRED');
    await direct(pat, 'fac_a').expect(400);
    expect(JSON.stringify((await get(pat, `${D}/procedures/proc_knee?market=EG`).expect(200)).body.combinations)).not.toContain(surgeonId);

    // Expiry processing must not rewrite or delete the pre-expiry case / booking rows.
    const after = await c.prisma.surgicalCase.findUniqueOrThrow({ where: { id: caseId } });
    expect(after).toMatchObject({
      id: before.id,
      procedureId: before.procedureId,
      market: before.market,
      journeyStatus: before.journeyStatus,
      patientSub: before.patientSub,
      facilityRef: before.facilityRef,
      clinicianRef: before.clinicianRef,
      createdAt: before.createdAt,
    });
    const bookingAfter = await c.prisma.surgicalBookingRequest.findUniqueOrThrow({ where: { caseId } });
    expect(bookingAfter).toMatchObject({
      id: bookingBefore!.id,
      caseId,
      status: bookingBefore!.status,
      facilityId: bookingBefore!.facilityId,
      practitionerId: bookingBefore!.practitionerId,
      procedureId: bookingBefore!.procedureId,
    });
    expect(await c.prisma.surgicalCase.count({ where: { id: caseId } })).toBe(1);
  });

  it('[S-011][S-013] an expired affiliation and a facility without the capability are rejected', async () => {
    await c.prisma.registryAffiliation.update({ where: { id: affA }, data: { validTo: new Date(Date.now() - 1000) } });
    expect((await eligibility('fac_a')).reasons).toContain('AFFILIATION_NOT_ACTIVE');
    await direct(pat, 'fac_a').expect(400);
    await c.prisma.registryFacility.update({ where: { id: 'fac_c' }, data: { procedureCapabilities: [] } });
    expect((await eligibility('fac_c')).reasons).toContain('FACILITY_PROCEDURE_NOT_SUPPORTED');
    await direct(pat, 'fac_c').expect(400);
  });

  it('[S-021][S-022][S-023][S-024] readiness, procedure completion, discharge, return home and follow-up run as one journey', async () => {
    const caseId = (await direct(pat, 'fac_a').expect(201)).body.caseId as string;
    const bookingId = (await get(hpA, `${D}/facilities/fac_a/bookings`).expect(200)).body[0].id;
    await post(hpA, `${D}/facilities/fac_a/bookings/${bookingId}/decision`, { decision: 'ACCEPTED' }).expect(201);
    await post(ops, `${SC}/cases/${caseId}/coordinator`, { coordinatorRef: 'sub_co1' }).expect(201);
    await post(surgeon, `${SC}/cases/${caseId}/assessment`, { state: 'COMPLETED' }).expect(201);
    const pkg = (await post(ops, `${SC}/packages`, { templateId: 'pkg_q', operatingModel: 'MEDICAL_ONLY', market: 'EG', procedureId: 'proc_knee', currency: 'EGP', components: [{ componentId: 'surg', kind: 'MEDICAL', description: 'Surgeon fee', responsibleProviderRef: 'fac_a', quantity: 1, unitPriceMinor: 50_000, currency: 'EGP', inclusion: 'INCLUDED', clinicallyNecessary: true, mandatory: true, settlementRecipientRef: 'fac_a', availability: 'AVAILABLE' }] }).expect(201)).body;
    await post(ops2, `${SC}/packages/${pkg.id}/publish`).expect(201);
    const q = (await post(co1, `${SC}/cases/${caseId}/quotations`, { templateDbId: pkg.id, depositRequiredMinor: 5_000, validUntil: '2999-12-31' }).expect(201)).body;
    await post(pat, `${SC}/quotations/${q.quotationId}/accept`).expect(201);
    process.env.SURGICAL_FIXTURE_PAYMENT = 'synthetic';
    try { await post(ops, `${SC}/cases/${caseId}/payment-fixture`, { paymentRef: 'syn-1' }).expect(201); } finally { delete process.env.SURGICAL_FIXTURE_PAYMENT; }
    // procedure cannot start before readiness
    expect((await post(surgeon, `${SC}/cases/${caseId}/procedure-phase`, { phase: 'IN_PROGRESS' })).status).toBeGreaterThanOrEqual(400);
    const orgRef = (await c.prisma.surgicalCase.findUniqueOrThrow({ where: { id: caseId } })).orgRef!;
    await post(surgeon, `${SC}/cases/${caseId}/clinical-evidence`, {
      credentials: [{ credentialId: 'c1', orgRef, staffRef: 'sub_cl1', kind: 'PROFESSIONAL_LICENCE', issuer: 'SYN', number: 'X1', status: 'VERIFIED', expiresOn: '2999-01-01' }],
      privilegeRight: { right: 'PERFORM_SURGERY', requires: [{ anyOf: ['PROFESSIONAL_LICENCE'] }] },
      facilityPrivilege: { facilityRef: 'fac_a', procedureRef: 'proc_knee', staffRef: 'sub_cl1', status: 'ACTIVE', validFrom: '2020-01-01', provenance: 'DOCUMENT_VERIFIED' },
      facilityEligibility: { facilityRef: 'fac_a', procedureCategory: 'ORTHOPAEDICS', status: 'APPROVED', provenance: 'DOCUMENT_VERIFIED' },
      checklist: [{ id: 'anaesthesia', kind: 'ANESTHESIA', required: true, completed: true, completedByRole: 'CLINICIAN' }], emergencyArrangementConfirmed: true,
    }).expect(201);
    await post(ops2, `${SC}/cases/${caseId}/clinical-evidence/verify`, { identityVerified: true }).expect(201);
    await post(surgeon, `${SC}/cases/${caseId}/clinical-consent`, { docVersion: 'v1' }).expect(201);
    await post(surgeon, `${SC}/cases/${caseId}/readiness/approve`, {}).expect(201);
    await post(ops, `${SC}/ops/facility-resources`, { facilityRef: 'fac_a', resourceKey: 'or1', kind: 'THEATRE' }).expect(201);
    const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    await post(co1, `${SC}/cases/${caseId}/facility-hold`, { resourceKey: 'or1', startsAt: at(24), endsAt: at(26), ttlMinutes: 30 }).expect(201);
    await post(co1, `${SC}/cases/${caseId}/facility-hold/confirm`, {}).expect(201);
    for (const phase of ['PRE_OPERATIVE', 'IN_PROGRESS', 'COMPLETED']) await post(surgeon, `${SC}/cases/${caseId}/procedure-phase`, { phase }).expect(201);
    await post(surgeon, `${SC}/cases/${caseId}/discharge-plan`, { plan: { summary: 'synthetic discharge', instructions: ['rest'] } }).expect(201);
    await post(surgeon, `${SC}/cases/${caseId}/return-home`, { approve: true }).expect(201);
    await post(surgeon, `${SC}/cases/${caseId}/follow-up/start`, {}).expect(201);
    await post(surgeon, `${SC}/cases/${caseId}/follow-up/complete`, {}).expect(201);
  });

  // ───────── medical tourism ─────────
  const profile = { country: 'EG', legalName: 'Synthetic Travel LLC', nameEn: 'Synthetic Travel', nameAr: 'سفر تجريبي', licenceAuthority: 'SYN-TOURISM', licenceNumber: 'T-1', licenceValidTo: '2999-01-01', insuranceEvidenceRef: 'ins-1', languages: ['ar', 'en'], destinations: ['EG'], services: ['TRANSPORT'], supportContact: '+20000000000', operatingMode: 'MARKETPLACE' };
  const approvedAgency = async (h: H, licenceNumber: string) => {
    const id = (await post(h, `${MT}/agencies`, { ...profile, licenceNumber }).expect(201)).body.id as string;
    await post(h, `${MT}/agencies/${id}/submit`).expect(201);
    await post(ops, `${MT}/review/agencies/${id}`, { decision: 'APPROVED', reason: 'verified', agreementRef: `kx-${licenceNumber}` }).expect(201);
    return id;
  };
  const agree = async (h: H, agencyId: string, body: object) => (await post(h, `${MT}/agencies/${agencyId}/agreements`, { validFrom: later(-1), ...body }).expect(201)).body.id as string;
  const facilityAccepts = (hp: H, f: string, id: string) => post(hp, `${MT}/facilities/${f}/agreements/${id}/decision`, { decision: 'ACTIVE' }).expect(201);
  const surgeonAccepts = (h: H, id: string) => post(h, `${MT}/practitioner/agreements/${id}/decision`, { decision: 'ACTIVE' }).expect(201);
  const comps = (price: number) => [{ componentId: 'surg', kind: 'PROCEDURE', description: 'Procedure', responsibleKind: 'FACILITY', responsibleRef: 'fac_a', inclusion: 'INCLUDED', unitPriceMinor: price }];
  const pkgBody = (price: number, pairs: Array<{ practitionerId: string; facilityId: string }>) => ({ procedureId: 'proc_knee', titleEn: 'Knee package', titleAr: 'باقة', currency: 'EGP', options: pairs, components: comps(price), priceValidTo: later(60), cancellationTerms: 'x', refundTerms: 'y' });
  const publish = async (h: H, agencyId: string, price: number, pairs: Array<{ practitionerId: string; facilityId: string }>) => {
    const id = (await post(h, `${MT}/agencies/${agencyId}/packages`, pkgBody(price, pairs)).expect(201)).body.id as string;
    await post(h, `${MT}/agencies/${agencyId}/packages/${id}/submit`).expect(201);
    await post(ops, `${MT}/review/packages/${id}`, { decision: 'PUBLISHED' }).expect(201);
    return id;
  };
  /** Two approved agencies, each with its own agreements with hospital A and surgeon 1; agency 1 also with surgeon 2 and hospital C. */
  const twoAgencies = async () => {
    const a = await approvedAgency(owner, 'T-1');
    const b = await approvedAgency(other, 'T-2');
    for (const [h, id] of [[owner, a], [other, b]] as Array<[H, string]>) {
      await facilityAccepts(hpA, 'fac_a', await agree(h, id, { counterpartyKind: 'FACILITY', counterpartyId: 'fac_a' }));
      await surgeonAccepts(surgeon, await agree(h, id, { counterpartyKind: 'PRACTITIONER', counterpartyId: surgeonId }));
    }
    await surgeonAccepts(surgeon2, await agree(owner, a, { counterpartyKind: 'PRACTITIONER', counterpartyId: surgeon2Id }));
    await facilityAccepts(hpC, 'fac_c', await agree(owner, a, { counterpartyKind: 'FACILITY', counterpartyId: 'fac_c' }));
    return { a, b };
  };

  it('[S-028][S-029][S-030][S-031][S-036][S-037][S-038] many-to-many agencies, surgeons and hospitals; patients compare the same surgeon and hospital across agencies', async () => {
    const { a, b } = await twoAgencies();
    const pa = await publish(owner, a, 100_000, [{ practitionerId: surgeonId, facilityId: 'fac_a' }, { practitionerId: surgeon2Id, facilityId: 'fac_a' }, { practitionerId: surgeonId, facilityId: 'fac_c' }]);
    const pb = await publish(other, b, 130_000, [{ practitionerId: surgeonId, facilityId: 'fac_a' }]);
    const list = (await get(pat, `${MT}/packages?market=EG&procedureId=proc_knee`).expect(200)).body as Array<{ totalMinor: number }>;
    expect(list.map((p) => p.totalMinor).sort()).toEqual([100_000, 130_000]);
    const cmp = JSON.stringify((await get(pat, `${MT}/packages/compare?ids=${pa},${pb}`).expect(200)).body);
    expect(cmp).toContain('100000'); expect(cmp).toContain('130000');
  });

  it('[S-032] a hospital agreement that covers practitioner services is enough for its surgeon', async () => {
    const a = await approvedAgency(owner, 'T-1');
    await facilityAccepts(hpA, 'fac_a', await agree(owner, a, { counterpartyKind: 'FACILITY', counterpartyId: 'fac_a', coversPractitionerServices: true }));
    await publish(owner, a, 100_000, [{ practitionerId: surgeonId, facilityId: 'fac_a' }]);
  });

  it('[S-027][S-033] no publication without verification, and no package for a combination the surgeon is not privileged for', async () => {
    const raw = (await post(owner, `${MT}/agencies`, profile).expect(201)).body.id as string;
    expect((await post(owner, `${MT}/agencies/${raw}/packages/${(await post(owner, `${MT}/agencies/${raw}/packages`, pkgBody(1, [{ practitionerId: surgeonId, facilityId: 'fac_a' }]))).body.id ?? 'none'}/submit`)).status).toBeGreaterThanOrEqual(400);
    const a = await approvedAgency(other, 'T-2');
    await facilityAccepts(hpB, 'fac_b', await agree(other, a, { counterpartyKind: 'FACILITY', counterpartyId: 'fac_b', coversPractitionerServices: true }));
    const id = (await post(other, `${MT}/agencies/${a}/packages`, pkgBody(1_000, [{ practitionerId: surgeonId, facilityId: 'fac_b' }])).expect(201)).body.id as string;
    expect(JSON.stringify((await post(other, `${MT}/agencies/${a}/packages/${id}/submit`).expect(400)).body.problems)).toContain(surgeonId);
  });

  const quote = (price: number) => ({ practitionerId: surgeonId, facilityId: 'fac_a', currency: 'EGP', lines: [{ description: 'All', kind: 'PROCEDURE', responsibleKind: 'AGENCY', quantity: 1, unitPriceMinor: price }], validUntil: later(10), cancellationTerms: 'x', refundTerms: 'y' });
  const quoted = async () => {
    const { a, b } = await twoAgencies();
    const inquiries = (await post(pat, `${MT}/inquiries`, { agencyIds: [a, b], procedureId: 'proc_knee', sourceCountry: 'DE' }).expect(201)).body as Array<{ id: string; agencyId?: string }>;
    const rows = await c.prisma.travelInquiry.findMany();
    const iq = (agencyId: string) => rows.find((r) => r.agencyId === agencyId)!.id;
    expect(inquiries).toHaveLength(2);
    const qa = (await post(owner, `${MT}/agencies/${a}/inquiries/${iq(a)}/quotations`, quote(100_000)).expect(201)).body;
    const qb = (await post(other, `${MT}/agencies/${b}/inquiries/${iq(b)}/quotations`, quote(130_000)).expect(201)).body;
    return { a, b, qa, qb, iq };
  };

  it('[S-041][S-112] unselected quotations stay separate and unaccepted, and the patient may change agency while an offer is open', async () => {
    const { a, b, qa, qb, iq } = await quoted();
    // neither agency sees the other's quotation
    expect(JSON.stringify((await get(owner, `${MT}/agencies/${a}/inquiries`).expect(200)).body)).not.toContain('130000');
    expect(JSON.stringify((await get(other, `${MT}/agencies/${b}/inquiries`).expect(200)).body)).not.toContain('100000');
    await post(pat, `${MT}/inquiries/${iq(a)}/cancel`).expect(201);
    await post(pat, `${MT}/quotations/${qb.id}/accept`).expect(201);
    expect(await c.prisma.travelQuotation.count({ where: { id: qa.id, status: 'ACCEPTED' } })).toBe(0);
    expect(await c.prisma.surgicalCase.count()).toBe(1);
  });

  it('[S-125] concurrent acceptance of one travel quotation opens one case', async () => {
    const { qa } = await quoted();
    const out = await Promise.all(Array.from({ length: 6 }, () => post(pat, `${MT}/quotations/${qa.id}/accept`)));
    const ok = out.filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(out.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    expect(new Set(ok.map((r) => r.body.surgicalCaseId)).size).toBe(1);
    expect(await c.prisma.surgicalCase.count()).toBe(1);
    // a retry while the first call is still opening the case (claimed, no case id yet) must not report success
    await c.prisma.travelInquiry.updateMany({ where: { status: 'ACCEPTED' }, data: { surgicalCaseId: null } });
    expect((await post(pat, `${MT}/quotations/${qa.id}/accept`).expect(409)).body.code).toBe('QUOTATION_ACCEPT_IN_PROGRESS');
  });

  it('[S-044][S-047] transport by a contracted supplier and an accommodation change', async () => {
    const a = await approvedAgency(owner, 'T-1');
    const base = `${MT}/agencies/${a}`;
    await put(owner, `${base}/members`, { sub: 'sub_coord', role: 'COORDINATOR' }).expect(200);
    const supplier = async (kind: string, name: string) => {
      const id = (await post(coord, `${base}/suppliers`, { kind, name }).expect(201)).body.id as string;
      await post(owner, `${base}/suppliers/${id}/contracts`, { serviceScope: 'x', validFrom: later(-1), rates: [{ key: 'std', label: 'Standard', unitPriceMinor: 900, currency: 'EGP' }] }).expect(201);
      return id;
    };
    const transport = await supplier('TRANSPORT', 'Synthetic Cars');
    const hotel = await supplier('HOTEL', 'Synthetic Inn');
    const trip = (await post(coord, `${base}/trips`, { travellerName: 'Synthetic' }).expect(201)).body.id as string;
    await post(coord, `${base}/trips/${trip}/dispatch`, { kind: 'AIRPORT_PICKUP', pickup: 'CAI', dropoff: 'Hotel', startsAt: later(5), endsAt: later(5.1), supplierId: transport }).expect(201);
    const stay = (await post(coord, `${base}/trips/${trip}/accommodation`, { supplierId: hotel, roomCategory: 'STD', checkIn: later(5), checkOut: later(8) }).expect(201)).body.id as string;
    const out = later(10);
    await patch(coord, `${base}/accommodation/${stay}`, { checkOut: out }).expect(200);
    expect((await get(coord, `${base}/trips/${trip}`).expect(200)).body.accommodation[0].checkOut).toBe(out);
  });

  it('[S-113][S-111] terminating an agency agreement leaves the accepted case and the patient’s own booking untouched', async () => {
    const { a, qa } = await quoted();
    const accepted = (await post(pat, `${MT}/quotations/${qa.id}/accept`).expect(201)).body;
    for (const g of await c.prisma.travelAgreement.findMany({ where: { agencyId: a } })) await post(owner, `${MT}/agencies/${a}/agreements/${g.id}/terminate`, { reason: 'synthetic termination' }).expect(201);
    const row = await c.prisma.surgicalCase.findUniqueOrThrow({ where: { id: accepted.surgicalCaseId } });
    expect(row.journeyStatus).not.toBe('CANCELLED');
    await get(pat, `${SC}/cases/${accepted.surgicalCaseId}`).expect(200);
    await direct(pat, 'fac_a').expect(201); // the same patient books another provider directly
  });

  // ───────── eligibility changes and security ─────────
  it('[S-115][S-116] a suspended surgeon or a revoked affiliation takes no new booking', async () => {
    await post(ops, `${SC}/registry/practitioners/${surgeon2Id}/status`, { status: 'SUSPENDED', reason: 'regulator inquiry' }).expect(201);
    await direct(pat, 'fac_a', surgeon2Id).expect(400);
    await post(ops, `${SC}/registry/affiliations/${affA}/end`, { status: 'REVOKED', reason: 'contract ended' }).expect(201);
    await direct(pat, 'fac_a').expect(400);
    await direct(pat, 'fac_c').expect(201);
  });

  it('[S-124] revocation racing bookings never leaves a booking accepted after the revocation', async () => {
    const patients = await Promise.all(Array.from({ length: 6 }, async (_, i) => { const h = await c.as(`sub_r${i}`); await put(h, '/api/v1/me/profile', { nameEn: 'Synthetic Person', dateOfBirth: '1980-01-01', gender: 'FEMALE' }).expect(200); return h; }));
    const [rev, ...books] = await Promise.all([post(ops, `${SC}/registry/affiliations/${affA}/end`, { status: 'REVOKED', reason: 'race' }), ...patients.map((h) => direct(h, 'fac_a'))]);
    expect(rev.status).toBe(201);
    expect(books.every((r) => r.status === 201 || r.status === 400 || r.status === 409)).toBe(true);
    // whatever was requested before, the facility cannot confirm it now
    for (const b of books.filter((r) => r.status === 201)) {
      expect((await post(hpA, `${D}/facilities/fac_a/bookings/${b.body.id}/decision`, { decision: 'ACCEPTED' })).status).toBeGreaterThanOrEqual(400);
    }
    await direct(patients[0]!, 'fac_a').expect(400);
  });

  it('[S-121][S-123] concurrent provider registration and affiliation approval each succeed once', async () => {
    const body = { market: 'EG', nameEn: 'Synthetic New', nameAr: 'جديد', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'NEW-1' };
    const reg = await Promise.all(Array.from({ length: 8 }, () => post(ops, `${SC}/registry/practitioners`, body)));
    expect(reg.filter((r) => r.status === 201)).toHaveLength(1);
    expect(reg.filter((r) => r.status === 409)).toHaveLength(7);
    const aff = (await post(ops, `${SC}/registry/affiliations`, { practitionerId: surgeon2Id, facilityId: 'fac_b' }).expect(201)).body;
    const dec = await Promise.all(Array.from({ length: 6 }, () => post(hpB, `${SC}/partners/hospital/fac_b/affiliations/${aff.id}/decision`, { decision: 'ACTIVE' })));
    expect(dec.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await c.prisma.registryAffiliation.count({ where: { practitionerId: surgeon2Id, facilityId: 'fac_b', status: 'ACTIVE' } })).toBe(1);
  });

  it('[S-105] only the facility itself grants a privilege at its site', async () => {
    const body = { procedureId: 'proc_knee', evidenceRef: 'committee-1' };
    await post(hpB, `${SC}/partners/hospital/fac_a/affiliations/${affA}/privileges`, body).expect(403);
    await post(hpB, `${SC}/partners/hospital/fac_b/affiliations/${affA}/privileges`, body).expect(404);
    await post(surgeon, `${SC}/partners/hospital/fac_a/affiliations/${affA}/privileges`, body).expect(403);
  });

  it('[S-109] a booking cannot cross markets', async () => {
    expect((await post(pat, `${D}/bookings`, { practitionerId: surgeonId, facilityId: 'fac_a', procedureId: 'proc_knee', market: 'SA' })).status).toBeGreaterThanOrEqual(400);
  });

  it('[S-118] a step-up claim that is stale or dated in the future is refused', async () => {
    const body = { status: 'SUSPENDED', reason: 'stale step-up' };
    for (const age of [3_600 * 24, -3_600]) expect((await post(await mfa('adm3', ['ops_admin'], age), `${SC}/registry/practitioners/${surgeonId}/status`, body)).status).toBe(401);
  });

  // ───────── revenue assurance ─────────
  const raPost = (h: H, path: string, body: unknown = {}) => post(h, `${RA}${path}`, body);
  const policy = async () => {
    const r = await raPost(fin, '/attribution/policies', { market: 'EG', windowDays: 180, effectiveFrom: '2026-01-01' }).expect(201);
    await raPost(fin2, `/attribution/policies/${r.body.id}/approve`, { legalApprovalRef: 'LEGAL-1' }).expect(201);
  };
  const agreementBody = (over: Record<string, unknown> = {}) => ({ agreementKey: 'agr_q', providerPartyRef: 'KIOREX', payerPartyRef: 'fac_a', partnerKind: 'HOSPITAL', market: 'EG', currency: 'EGP', feeType: 'PERCENT', coveredSources: ['KIOREX_MARKETPLACE'], basisComponents: ['MEDICAL'], terms: { rateBps: 500, settlementDays: 30, reportingDays: 1 }, signedDocumentRef: 'doc-1', signedDocumentHash: HASH, legalApprovalRef: 'LEGAL-1', effectiveFrom: '2026-01-01', ...over });
  const agreement = async (over: Record<string, unknown> = {}) => { const r = await raPost(fin, '/agreements', agreementBody(over)).expect(201); await raPost(fin2, `/agreements/${r.body.id}/approve`).expect(201); return r.body; };
  const attributedDoneCase = async (n = 1, patient: H = pat) => {
    for (const s of [['sub_hp_a', 'fac_a']]) await c.prisma.surgicalActorScope.findFirstOrThrow({ where: { sub: s[0] } });
    const id = (await post(patient, `${SC}/cases`, { market: 'EG', procedureId: 'proc_knee', preferredLanguage: 'en' }).expect(201)).body.id as string;
    await post(ops, `${SC}/cases/${id}/coordinator`, { coordinatorRef: 'sub_co1' }).expect(201);
    await post(ops, `${SC}/cases/${id}/clinician`, { clinicianRef: 'sub_cl1', reason: 'initial assignment' }).expect(201);
    await post(ops, `${SC}/cases/${id}/facility`, { facilityRef: 'fac_a', orgRef: 'org_a' }).expect(201);
    await post(surgeon, `${SC}/cases/${id}/assessment`, { state: 'COMPLETED' }).expect(201);
    let pkg = await c.prisma.surgicalPackageTemplate.findFirst({ where: { templateId: 'pkg_ra', status: 'PUBLISHED' } });
    if (!pkg) {
      const made = (await post(ops, `${SC}/packages`, { templateId: 'pkg_ra', operatingModel: 'MEDICAL_ONLY', market: 'EG', procedureId: 'proc_knee', currency: 'EGP', components: [{ componentId: 'surg', kind: 'MEDICAL', description: 'Surgeon fee', responsibleProviderRef: 'fac_a', quantity: 1, unitPriceMinor: 100_000, currency: 'EGP', inclusion: 'INCLUDED', clinicallyNecessary: true, mandatory: true, settlementRecipientRef: 'fac_a', availability: 'AVAILABLE' }] }).expect(201)).body;
      await post(ops2, `${SC}/packages/${made.id}/publish`).expect(201);
      pkg = await c.prisma.surgicalPackageTemplate.findUniqueOrThrow({ where: { id: made.id } });
    }
    const q = (await post(co1, `${SC}/cases/${id}/quotations`, { templateDbId: pkg.id, depositRequiredMinor: 5_000, validUntil: '2999-12-31' }).expect(201)).body;
    await post(patient, `${SC}/quotations/${q.quotationId}/accept`).expect(201);
    await raPost(ops, `/cases/${id}/attribution`, { source: 'KIOREX_MARKETPLACE', authoritativeAt: later(-1), evidenceSource: 'BOOKING_SYSTEM', evidenceRef: `inq-${n}` }).expect(201);
    await raPost(hpA, `/partner/cases/${id}/evidence`, { category: 'PROCEDURE_COMPLETED', originRef: `adm-${n}`, occurredAt: '2026-12-01T10:00:00Z', evidenceRef: 'ward' }).expect(201);
    return id;
  };
  const fee = async (caseId: string) => (await raPost(fin, `/cases/${caseId}/fees`, { agreementKey: 'agr_q' }).expect(201)).body as { id: string };
  const invoice = async (feeId: string) => { await raPost(fin, `/fees/${feeId}/invoice`, { invoiceRef: 'INV-1' }).expect(201); await raPost(fin2, `/fees/${feeId}/invoice/approve`).expect(201); };

  const crash = async (table: string, fn: () => Promise<unknown>) => {
    await c.prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION q_crash() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''qualification crash''; END'`);
    await c.prisma.$executeRawUnsafe(`CREATE TRIGGER q_crash_t BEFORE INSERT ON "${table}" FOR EACH ROW EXECUTE FUNCTION q_crash()`);
    try { await fn(); } finally { await c.prisma.$executeRawUnsafe(`DROP TRIGGER q_crash_t ON "${table}"`); }
  };
  it('[S-054][S-055] hospital-direct and practitioner-direct patients carry no platform fee', async () => {
    await policy(); await agreement();
    for (const [i, source, org, p] of [[1, 'HOSPITAL_DIRECT', 'fac_a', pat], [2, 'PRACTITIONER_DIRECT', 'sub_cl1', pat2]] as Array<[number, string, string, H]>) {
      const id = (await post(p, `${SC}/cases`, { market: 'EG', procedureId: 'proc_knee', preferredLanguage: 'en' }).expect(201)).body.id as string;
      await post(ops, `${SC}/cases/${id}/facility`, { facilityRef: 'fac_a', orgRef: 'org_a' }).expect(201);
      await raPost(ops, `/cases/${id}/attribution`, { source, originatingOrgRef: org, authoritativeAt: later(-1), evidenceSource: 'REGISTRATION', evidenceRef: `reg-${i}` }).expect(201);
      expect((await get(fin, `${RA}/cases/${id}/entitlement`).expect(200)).body.results[0].entitlement.status).toBe('NOT_ELIGIBLE');
    }
  });

  it('[S-071][S-072] a percentage fee without legal approval and a wrong agreement version are refused', async () => {
    await policy();
    expect((await raPost(fin, '/agreements', agreementBody({ legalApprovalRef: undefined })).expect(400)).body.code).toBe('RA_LEGAL_APPROVAL_REQUIRED');
    await agreement();
    const id = await attributedDoneCase();
    expect((await raPost(fin, `/cases/${id}/fees`, { agreementKey: 'agr_unknown' })).status).toBeGreaterThanOrEqual(400);
    // a newer, higher version must not re-price a case accepted under version 1
    await agreement({ terms: { rateBps: 900, settlementDays: 30, reportingDays: 1 }, effectiveFrom: later(0) });
    await fee(id);
    expect((await get(fin, `${RA}/fees?caseId=${id}`).expect(200)).body[0].amountMinor).toBe(5_000);
  });

  it('[S-060][S-119] a partner can open an attribution dispute; partners and agencies cannot adjust or recover money', async () => {
    await policy(); await agreement();
    const id = await attributedDoneCase();
    const f = await fee(id);
    await raPost(hpA, '/partner/disputes', { partnerRef: 'fac_a', kind: 'ATTRIBUTION', caseId: id, feeId: f.id, evidenceRef: 'reg', description: 'patient was ours already' }).expect(201);
    for (const h of [hpA, agX, surgeon, pat]) {
      await raPost(h, `/fees/${f.id}/adjustments`, { kind: 'WRITE_OFF', reason: 'unauthorised attempt' }).expect(403);
      await raPost(h, `/fees/${f.id}/collections`, { amountMinor: 1, evidenceRef: 'x1' }).expect(403);
      await raPost(h, '/remedies', { agreementKey: 'agr_q', partnerRef: 'fac_a', kind: 'PAYMENT_REMINDER', investigationId: 'none' }).expect(403);
    }
  });

  it('[S-127][S-128] concurrent fee posting and settlement post once', async () => {
    await policy(); await agreement();
    const id = await attributedDoneCase();
    const posted = await Promise.all(Array.from({ length: 8 }, () => raPost(fin, `/cases/${id}/fees`, { agreementKey: 'agr_q' })));
    expect(posted.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    expect(await c.prisma.raFee.count({ where: { caseId: id } })).toBe(1);
    const f = (await c.prisma.raFee.findFirstOrThrow({ where: { caseId: id } })).id;
    await invoice(f);
    const paid = await Promise.all(Array.from({ length: 8 }, () => raPost(fin, `/fees/${f}/collections`, { amountMinor: 5_000, evidenceRef: 'bank-1' })));
    expect(paid.some((r) => r.status === 201)).toBe(true);
    expect((await c.prisma.raFee.findUniqueOrThrow({ where: { id: f } })).collectedMinor).toBe(5_000);
    const net = await c.prisma.ledgerEntry.aggregate({ where: { account: 'SURGICAL_SERVICE_FEES' }, _sum: { creditMinor: true, debitMinor: true } });
    // a bank reference alone is recorded for manual reconciliation; no ledger entry is claimed without a captured payment
    expect((net._sum.creditMinor ?? 0) - (net._sum.debitMinor ?? 0)).toBe(0);
    expect(await c.prisma.raFeeEvent.count({ where: { feeId: f, kind: 'COLLECTED' } })).toBe(1);
  });

  it('[S-129] concurrent dispute decisions apply once', async () => {
    await policy(); await agreement();
    const id = await attributedDoneCase();
    const f = await fee(id);
    const d = (await raPost(hpA, '/partner/disputes', { partnerRef: 'fac_a', kind: 'FEE_CALCULATION', caseId: id, feeId: f.id, evidenceRef: 'calc', description: 'synthetic dispute' }).expect(201)).body;
    const out = await Promise.all(['REJECTED', 'UPHELD', 'REJECTED', 'UPHELD'].map((decision) => raPost(fin, `/disputes/${d.id}/decision`, { decision, note: 'concurrent' })));
    expect(out.filter((r) => r.status === 201)).toHaveLength(1);
  });

  const openedCase = async () => {
    const id = (await post(pat, `${SC}/cases`, { market: 'EG', procedureId: 'proc_knee', preferredLanguage: 'en' }).expect(201)).body.id as string;
    await post(ops, `${SC}/cases/${id}/facility`, { facilityRef: 'fac_a', orgRef: 'org_a' }).expect(201);
    return id;
  };

  it('[S-130][S-132][S-143] a failure during attribution or fee posting leaves nothing half-written and recovery reconciles', async () => {
    await policy(); await agreement();
    const id = await openedCase();
    const attr = () => raPost(ops, `/cases/${id}/attribution`, { source: 'KIOREX_MARKETPLACE', authoritativeAt: later(-1), evidenceSource: 'BOOKING_SYSTEM', evidenceRef: 'inq-1' });
    await crash('AuditLog', async () => expect((await attr()).status).toBe(500));
    expect(await c.prisma.raAttribution.count()).toBe(0);
    await attr().expect(201);
    const full = await attributedDoneCase(9, pat2);
    await crash('AuditLog', async () => expect((await raPost(fin, `/cases/${full}/fees`, { agreementKey: 'agr_q' })).status).toBe(500));
    expect(await c.prisma.raFee.count()).toBe(0);
    await fee(full);
    expect(await c.prisma.raFee.count()).toBe(1);
  });

  it('[S-131] a failure during completion reporting leaves no evidence without its audit record', async () => {
    await policy(); await agreement();
    const id = await openedCase();
    await raPost(ops, `/cases/${id}/attribution`, { source: 'KIOREX_MARKETPLACE', authoritativeAt: later(-1), evidenceSource: 'BOOKING_SYSTEM', evidenceRef: 'inq-1' }).expect(201);
    const done = () => raPost(hpA, `/partner/cases/${id}/evidence`, { category: 'PROCEDURE_COMPLETED', originRef: 'adm-1', occurredAt: '2026-12-01T10:00:00Z', evidenceRef: 'ward' });
    await crash('AuditLog', async () => expect((await done()).status).toBe(500));
    expect(await c.prisma.raEvidence.count()).toBe(0);
  });
});
