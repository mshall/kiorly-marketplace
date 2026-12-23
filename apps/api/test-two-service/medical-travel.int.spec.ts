import 'reflect-metadata';
import { createCtx, TestCtx } from '../test/harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';

/** Surgical V2 waves 2, 3 and 5 on the real database. Synthetic data only; nothing books, sends or pays. */
type H = { Authorization: string };
const SC = '/api/v1/surgical-care/discovery';
const MT = '/api/v1/medical-travel';

describe('medical travel', () => {
  let c: TestCtx;
  let pat: H, pat2: H, ops: H, hpA: H, hpB: H, surgeon: H, owner: H, other: H, sales: H, finance: H, driver: H, coord: H;
  const post = (h: H, url: string, body: unknown = {}) => c.http().post(url).set(h).send(body as object);
  const patch = (h: H, url: string, body: unknown = {}) => c.http().patch(url).set(h).send(body as object);
  const put = (h: H, url: string, body: unknown = {}) => c.http().put(url).set(h).send(body as object);
  const get = (h: H, url: string) => c.http().get(url).set(h);
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });

  let surgeonId: string;
  beforeEach(async () => {
    await c.reset();
    pat = await c.as('sub_p1'); pat2 = await c.as('sub_p2');
    ops = await mfa('adm1', ['super_admin', 'ops_admin']);
    hpA = await c.as('sub_hp_a', { roles: ['hospital_partner'] }); hpB = await c.as('sub_hp_b', { roles: ['hospital_partner'] });
    surgeon = await c.as('sub_cl1', { roles: ['clinician'] });
    owner = await c.as('sub_owner'); other = await c.as('sub_other_owner'); sales = await c.as('sub_sales'); finance = await c.as('sub_fin'); driver = await c.as('sub_drv'); coord = await c.as('sub_coord');
    for (const sub of ['sub_p1', 'sub_p2']) await c.http().put('/api/v1/me/profile').set(await c.as(sub)).send({ nameEn: 'Synthetic Person', dateOfBirth: '1980-01-01', gender: 'FEMALE' }).expect(200);
    for (const key of ['kiorly.surgical_care', 'kiorly.surgical_travel']) await put(ops, `/api/v1/admin/flags/${key}/gate`, { gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    await seedEligibility(c, ['sub_cl1'], ['fac_a'], ['proc_knee']);
    await c.prisma.registryFacility.create({ data: { id: 'fac_b', market: 'EG', kind: 'HOSPITAL', nameEn: 'Synthetic fac_b', nameAr: 'منشأة', licenceAuthority: 'SYN', licenceNumber: 'fac_b', procedureCapabilities: ['proc_knee'], status: 'VERIFIED', createdBy: 'seed' } });
    surgeonId = (await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_cl1' } })).id;
    await c.prisma.surgicalProcedure.create({ data: { procedureId: 'proc_knee', specialty: 'ORTHOPAEDICS', nameEn: 'Knee arthroscopy', nameAr: 'منظار ركبة', publicationStatus: 'PUBLISHED', marketsEnabled: ['EG'], categoryApprovedByMarket: { EG: true }, clinicalReviewBy: 'x', clinicalReviewedAt: new Date() } });
    for (const [sub, ref] of [['sub_hp_a', 'fac_a'], ['sub_hp_b', 'fac_b']]) await post(ops, '/api/v1/surgical-care/ops/scopes', { sub, kind: 'FACILITY', ref }).expect(201);
  });

  const profile = { country: 'EG', legalName: 'Synthetic Travel LLC', nameEn: 'Synthetic Travel', nameAr: 'سفر تجريبي', licenceAuthority: 'SYN-TOURISM', licenceNumber: 'T-1', licenceValidTo: '2999-01-01', insuranceEvidenceRef: 'ins-1', languages: ['ar', 'en'], destinations: ['EG'], services: ['TRANSPORT'], supportContact: '+20000000000', operatingMode: 'MARKETPLACE' };

  const approvedAgency = async (h: H = owner, licenceNumber = 'T-1') => {
    const id = (await post(h, `${MT}/agencies`, { ...profile, licenceNumber }).expect(201)).body.id as string;
    await post(h, `${MT}/agencies/${id}/submit`).expect(201);
    await post(ops, `${MT}/review/agencies/${id}`, { decision: 'APPROVED', reason: 'verified', agreementRef: 'kx-agr-1' }).expect(201);
    return id;
  };
  const agree = async (agencyId: string, body: object) => (await post(owner, `${MT}/agencies/${agencyId}/agreements`, { validFrom: later(-1), ...body }).expect(201)).body.id as string;
  const COMPONENTS = [
    { componentId: 'surg', kind: 'PROCEDURE', description: 'Procedure', responsibleKind: 'FACILITY', responsibleRef: 'fac_a', inclusion: 'INCLUDED', unitPriceMinor: 100_000, internalCostMinor: 70_000 },
    { componentId: 'car', kind: 'TRANSPORT', description: 'Airport transfer', responsibleKind: 'AGENCY', inclusion: 'INCLUDED', unitPriceMinor: 5_000, internalCostMinor: 3_000 },
  ];
  const publishedPackage = async (agencyId: string) => {
    const base = `${MT}/agencies/${agencyId}/packages`;
    const id = (await post(owner, base, { procedureId: 'proc_knee', titleEn: 'Knee package', titleAr: 'باقة', currency: 'EGP', options: [{ practitionerId: surgeonId, facilityId: 'fac_a' }], components: COMPONENTS, priceValidTo: later(60), cancellationTerms: 'free 7 days', refundTerms: 'full 7 days' }).expect(201)).body.id as string;
    await post(owner, `${base}/${id}/submit`).expect(201);
    await post(ops, `${MT}/review/packages/${id}`, { decision: 'PUBLISHED' }).expect(201);
    return id;
  };

  it('domestic: lists only eligible combinations; the facility alone confirms a booking and the case is bound to it', async () => {
    const found = (await get(pat, `${SC}/procedures/proc_knee?market=EG`).expect(200)).body;
    expect(found.combinations.map((x: { facility: { id: string } }) => x.facility.id)).toEqual(['fac_a']);
    expect((await get(pat, `${SC}/hospitals/fac_b?market=EG`).expect(200)).body.procedures).toEqual([]);
    expect((await get(pat, `${SC}/surgeons/${surgeonId}?market=EG`).expect(200)).body.procedures).toHaveLength(1);
    await put(hpA, `${SC}/facilities/fac_a/offers`, { practitionerId: surgeonId, procedureId: 'proc_knee', market: 'EG', currency: 'EGP', priceFromMinor: 90_000 }).expect(200);
    await put(hpB, `${SC}/facilities/fac_b/offers`, { practitionerId: surgeonId, procedureId: 'proc_knee', market: 'EG', currency: 'EGP' }).expect(400);
    await post(pat, `${SC}/bookings`, { practitionerId: surgeonId, facilityId: 'fac_b', procedureId: 'proc_knee', market: 'EG' }).expect(400);
    const b = (await post(pat, `${SC}/bookings`, { practitionerId: surgeonId, facilityId: 'fac_a', procedureId: 'proc_knee', market: 'EG' }).expect(201)).body;
    const queue = (await get(hpA, `${SC}/facilities/fac_a/bookings`).expect(200)).body;
    expect(queue).toHaveLength(1);
    expect(queue[0].patientSub).toBeUndefined();
    await get(hpB, `${SC}/facilities/fac_a/bookings`).expect(403);
    await post(hpA, `${SC}/facilities/fac_a/bookings/${b.id}/decision`, { decision: 'ACCEPTED' }).expect(201);
    await post(hpA, `${SC}/facilities/fac_a/bookings/${b.id}/decision`, { decision: 'DECLINED' }).expect(409);
    const row = await c.prisma.surgicalCase.findUniqueOrThrow({ where: { id: b.caseId } });
    expect([row.facilityRef, row.clinicianRef, row.medicalReadiness === 'APPROVED']).toEqual(['fac_a', 'sub_cl1', false]);
  });

  it('agency: onboarding, counterparty agreements, publication rules, private comparison and accepted quotation', async () => {
    const id = (await post(owner, `${MT}/agencies`, profile).expect(201)).body.id as string;
    const base = `${MT}/agencies/${id}`;
    await post(owner, `${base}/agreements`, { counterpartyKind: 'FACILITY', counterpartyId: 'fac_a', validFrom: later(-1) }).expect(409); // not approved
    await post(owner, `${base}/submit`).expect(201);
    await post(ops, `${MT}/review/agencies/${id}`, { decision: 'APPROVED', reason: 'verified' }).expect(400); // no Kiorly agreement
    await post(ops, `${MT}/review/agencies/${id}`, { decision: 'APPROVED', reason: 'verified', agreementRef: 'kx-1' }).expect(201);

    const pkgBase = `${base}/packages`;
    const draft = (await post(owner, pkgBase, { procedureId: 'proc_knee', titleEn: 'Knee', titleAr: 'ركبة', currency: 'EGP' }).expect(201)).body.id as string;
    const refused = (await post(owner, `${pkgBase}/${draft}/submit`).expect(400)).body;
    expect(refused.problems).toEqual(expect.arrayContaining(['PROCEDURE_COMPONENT_REQUIRED', 'ELIGIBLE_OPTION_REQUIRED']));

    const agr = await agree(id, { counterpartyKind: 'FACILITY', counterpartyId: 'fac_a' });
    await post(hpB, `${MT}/facilities/fac_b/agreements/${agr}/decision`, { decision: 'ACTIVE' }).expect(404);
    await post(hpA, `${MT}/facilities/fac_a/agreements/${agr}/decision`, { decision: 'ACTIVE' }).expect(201);
    await patch(owner, `${pkgBase}/${draft}`, { procedureId: 'proc_knee', titleEn: 'Knee', titleAr: 'ركبة', currency: 'EGP', options: [{ practitionerId: surgeonId, facilityId: 'fac_a' }], components: COMPONENTS, priceValidTo: later(30), cancellationTerms: 'x', refundTerms: 'y' }).expect(200);
    // the hospital agreement does not cover the surgeon's services: a surgeon agreement is needed
    expect((await post(owner, `${pkgBase}/${draft}/submit`).expect(400)).body.problems).toEqual([`NO_PRACTITIONER_AGREEMENT:${surgeonId}@fac_a`]);
    const sagr = await agree(id, { counterpartyKind: 'PRACTITIONER', counterpartyId: surgeonId });
    await post(surgeon, `${MT}/practitioner/agreements/${sagr}/decision`, { decision: 'ACTIVE' }).expect(201);
    await post(owner, `${pkgBase}/${draft}/submit`).expect(201);
    await post(ops, `${MT}/review/packages/${draft}`, { decision: 'PUBLISHED' }).expect(201);
    await patch(owner, `${pkgBase}/${draft}`, { procedureId: 'proc_knee', titleEn: 'Z', titleAr: 'Z', currency: 'EGP' }).expect(409);

    const list = (await get(pat, `${MT}/packages?market=EG&procedureId=proc_knee`).expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0].totalMinor).toBe(105_000);
    expect(JSON.stringify(list)).not.toMatch(/internalCost|supplierRef|70000/);

    const [inquiry] = (await post(pat, `${MT}/inquiries`, { agencyIds: [id], procedureId: 'proc_knee', packageId: draft, sourceCountry: 'DE' }).expect(201)).body;
    const q = (await post(owner, `${base}/inquiries/${inquiry.id}/quotations`, { practitionerId: surgeonId, facilityId: 'fac_a', currency: 'EGP', lines: [{ description: 'All', kind: 'PROCEDURE', responsibleKind: 'AGENCY', quantity: 1, unitPriceMinor: 105_000 }], validUntil: later(10), cancellationTerms: 'x', refundTerms: 'y' }).expect(201)).body;
    await post(pat2, `${MT}/quotations/${q.id}/accept`).expect(404);

    // a patient may turn an offer down: it can no longer be accepted, and the company may send another
    const [other] = (await post(pat, `${MT}/inquiries`, { agencyIds: [id], procedureId: 'proc_knee', packageId: draft, sourceCountry: 'DE' }).expect(201)).body;
    const no = (await post(owner, `${base}/inquiries/${other.id}/quotations`, { practitionerId: surgeonId, facilityId: 'fac_a', currency: 'EGP', lines: [{ description: 'All', kind: 'PROCEDURE', responsibleKind: 'AGENCY', quantity: 1, unitPriceMinor: 105_000 }], validUntil: later(10), cancellationTerms: 'x', refundTerms: 'y' }).expect(201)).body;
    await post(pat2, `${MT}/quotations/${no.id}/reject`).expect(404);
    await post(pat, `${MT}/quotations/${no.id}/reject`).expect(201);
    await post(pat, `${MT}/quotations/${no.id}/accept`).expect(409);
    // a failure after the case is opened leaves nothing behind, and the patient can simply try again
    const cases = await c.prisma.surgicalCase.count();
    const tx = jest.spyOn(c.prisma.travelTrip, 'create').mockImplementationOnce(() => { throw new Error('synthetic write failure'); });
    await post(pat, `${MT}/quotations/${q.id}/accept`).expect(500);
    tx.mockRestore();
    expect(await c.prisma.surgicalCase.count()).toBe(cases);
    const accepted = (await post(pat, `${MT}/quotations/${q.id}/accept`).expect(201)).body;
    expect((await post(pat, `${MT}/quotations/${q.id}/accept`).expect(201)).body.surgicalCaseId).toBe(accepted.surgicalCaseId);
    const row = await c.prisma.surgicalCase.findUniqueOrThrow({ where: { id: accepted.surgicalCaseId } });
    expect([row.operatingModel, row.clinicianRef, row.medicalReadiness === 'APPROVED']).toEqual(['INTERNATIONAL_TRAVEL', null, false]);
    expect((await get(pat, `${MT}/trips`).expect(200)).body).toHaveLength(1);

    // revoking the privilege removes the package from the marketplace at once
    await c.prisma.registryPrivilege.updateMany({ data: { status: 'REVOKED' } });
    expect((await get(pat, `${MT}/packages?market=EG`).expect(200)).body).toEqual([]);
  });

  it('isolation, standalone operation, roles, dispatch conflicts and driver view', async () => {
    const a = await approvedAgency();
    const b = await approvedAgency(other, 'T-2');
    const base = `${MT}/agencies/${a}`;
    // another agency is invisible
    for (const path of ['', '/leads', '/suppliers', '/trips', '/inquiries', '/packages', '/agreements', '/fleet']) await get(other, `${base}${path}`).expect(404);
    for (const [sub, role] of [['sub_sales', 'SALES'], ['sub_fin', 'FINANCE'], ['sub_drv', 'DRIVER'], ['sub_coord', 'COORDINATOR']]) await put(owner, `${base}/members`, { sub, role }).expect(200);
    await get(sales, `${base}/suppliers`).expect(403);
    await get(driver, `${base}/leads`).expect(403);
    await put(owner, `${base}/members`, { sub: 'sub_owner', role: 'ADMIN' }).expect(409);

    // private CRM with duplicate review; nothing becomes a marketplace inquiry
    await post(sales, `${base}/leads`, { name: 'Direct One', phone: '+49 170 0000001' }).expect(201);
    const dup = (await post(sales, `${base}/leads`, { name: 'Direct Two', phone: '+491700000001' }).expect(201)).body;
    expect(dup.possibleDuplicates).toHaveLength(1);
    await patch(sales, `${base}/leads/${dup.id}`, { status: 'LOST' }).expect(400);
    expect(await c.prisma.travelInquiry.count()).toBe(0);

    const hotel = (await post(coord, `${base}/suppliers`, { kind: 'HOTEL', name: 'Synthetic Inn' }).expect(201)).body.id as string;
    const trip = (await post(coord, `${base}/trips`, { travellerName: 'Direct One' }).expect(201)).body.id as string;
    await get(other, `${MT}/agencies/${b}/trips/${trip}`).expect(404);
    await post(coord, `${base}/trips/${trip}/accommodation`, { supplierId: hotel, roomCategory: 'STD', checkIn: later(5), checkOut: later(8) }).expect(409); // no contract
    await post(owner, `${base}/suppliers/${hotel}/contracts`, { serviceScope: 'rooms', validFrom: later(-1), rates: [{ key: 'std', label: 'Standard', unitPriceMinor: 900, currency: 'EGP' }] }).expect(201);
    const stay = (await post(coord, `${base}/trips/${trip}/accommodation`, { supplierId: hotel, roomCategory: 'STD', checkIn: later(5), checkOut: later(8), rateMinor: 900 }).expect(201)).body.id as string;
    await patch(coord, `${base}/accommodation/${stay}`, { status: 'CONFIRMED' }).expect(400);
    await patch(coord, `${base}/accommodation/${stay}`, { status: 'CONFIRMED', bookingRef: 'H-1' }).expect(200);
    expect((await get(coord, `${base}/trips/${trip}`).expect(200)).body.accommodation[0].rateMinor).toBeUndefined();
    expect((await get(finance, `${base}/trips/${trip}`).expect(200)).body.accommodation[0].rateMinor).toBe(900);

    // itinerary: a delay flags what depends on it
    const item = async (body: object) => (await post(coord, `${base}/trips/${trip}/items`, { responsibleKind: 'AGENCY', title: 't', startsAt: later(5), ...body }).expect(201)).body.id as string;
    const arrival = await item({ kind: 'ARRIVAL' });
    const reception = await item({ kind: 'AIRPORT_RECEPTION', dependsOn: [arrival] });
    const hotelItem = await item({ kind: 'ACCOMMODATION', dependsOn: [reception] });
    const changed = (await patch(coord, `${base}/items/${arrival}`, { status: 'DELAYED', reason: 'flight delayed' }).expect(200)).body;
    expect(changed.affectedItemIds.sort()).toEqual([reception, hotelItem].sort());

    // fleet: one vehicle and driver cannot be in two places; the driver sees only what the drive needs
    const vehicle = (await post(coord, `${base}/vehicles`, { plate: 'SYN-1', category: 'SEDAN', capacity: 3 }).expect(201)).body.id as string;
    const drv = (await post(coord, `${base}/drivers`, { name: 'Synthetic Driver', sub: 'sub_drv' }).expect(201)).body.id as string;
    const task = { kind: 'AIRPORT_PICKUP', pickup: 'CAI T2', dropoff: 'Hotel', startsAt: later(5), endsAt: later(5.1), vehicleId: vehicle, driverId: drv };
    const both = await Promise.all([post(coord, `${base}/trips/${trip}/dispatch`, task), post(coord, `${base}/trips/${trip}/dispatch`, task)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const mine = (await get(driver, `${base}/my-tasks`).expect(200)).body;
    expect(mine).toHaveLength(1);
    expect(Object.keys(mine[0]).sort()).toEqual(['dropoff', 'endsAt', 'flightRef', 'id', 'kind', 'language', 'passengers', 'pickup', 'startsAt', 'status', 'traveller']);
    await post(driver, `${base}/my-tasks/${mine[0].id}`, { status: 'COMPLETED' }).expect(201);
    const workspace = (await get(coord, `${base}/workspace`).expect(200)).body;
    expect(workspace.atRisk.length).toBeGreaterThanOrEqual(2);
  });
});
