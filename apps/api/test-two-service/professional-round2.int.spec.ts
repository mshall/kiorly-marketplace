import 'reflect-metadata';
import { createCtx, productHeaders, TestCtx } from '../test/harness';
import { FeedbackService } from '../src/feedback/feedback-public';

/** Round 2: facility limits, external calendar (mock), organisation home, roles and notifications, product notices and earnings, self-review. Synthetic data only. */
describe('professional operating system, round 2', () => {
  let c: TestCtx;
  type H = { Authorization: string };
  let ops: H, doctor: H, manager: H, member: H, patient: H;
  let pid: string;
  const BASE = '/api/v1/professional';
  const day = (d: number, h: number) => new Date(Date.UTC(2027, 5, d, h)).toISOString();
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  const flag = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  const hold = (reference: string, from: string, to: string, extra: object = {}) => c.http().post(`${BASE}/organizations/fac_a/holds`).set(manager).send({ practitionerId: pid, reference, category: 'APPOINTMENT', startsAt: from, endsAt: to, ...extra });
  const product = (path: string, body: object, key = 'kiorly-clinic') => {
    const raw = JSON.stringify(body);
    return c.http().post(`${BASE}/product/${path}`).set(productHeaders(key, `${BASE}/product/${path}`, undefined, 'POST', raw)).set('content-type', 'application/json').send(raw);
  };
  const relate = (type: string, sourceKind: string, sourceId: string, targetKind: string, targetId: string, permissions: string[] = [], extra: object = {}) =>
    c.prisma.identityRelationship.create({ data: { type, sourceKind, sourceId, targetKind, targetId, permissions, status: 'ACTIVE', requestedBy: 'seed', requestedSide: 'SOURCE', ...extra } });

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    ops = await mfa('adm1', ['super_admin', 'ops_admin']);
    doctor = await c.as('sub_doc', { roles: ['clinician'] });
    manager = await c.as('sub_mgr', { roles: ['hospital_partner'] });
    member = await c.as('sub_member');
    patient = await c.as('sub_pat');
    await flag('kiorly.professional_workspace');
    pid = (await c.prisma.registryPractitioner.create({ data: { accountSub: 'sub_doc', market: 'EG', nameEn: 'Synthetic Surgeon', nameAr: 'جراح تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'L1', status: 'VERIFIED', createdBy: 'seed', verifiedBy: 'seed2' } })).id;
    await c.prisma.registryFacility.create({ data: { id: 'fac_a', market: 'EG', kind: 'HOSPITAL', nameEn: 'Synthetic Hospital', nameAr: 'مستشفى تجريبي', licenceAuthority: 'SYN', licenceNumber: 'fa', procedureCapabilities: [], status: 'VERIFIED', createdBy: 'seed' } });
    await c.prisma.registryAffiliation.create({ data: { practitionerId: pid, facilityId: 'fac_a', status: 'ACTIVE', requestedBy: 'seed', decidedBy: 'seed2' } });
    await c.prisma.surgicalActorScope.create({ data: { sub: 'sub_mgr', kind: 'FACILITY', ref: 'fac_a', grantedBy: 'seed' } });
    await c.prisma.masterOrganization.create({ data: { id: 'uo_1', legalName: 'Synthetic Group', legalNameAr: 'مجموعة تجريبية', registrationAuthority: 'SYN', registrationNumber: 'R1', status: 'VERIFIED', createdBy: 'seed' } });
    await relate('OPERATES', 'ORGANIZATION', 'uo_1', 'FACILITY', 'fac_a');
  });

  it('facility opening hours and resource capacity hold across practitioners and concurrent requests', async () => {
    await c.http().put(`${BASE}/organizations/fac_a/scheduling`).set(manager).send({ hours: [{ weekday: 1, startMinute: 360, endMinute: 1200, timezone: 'UTC' }], resources: [{ resourceKey: 'mri', capacity: 2 }] }).expect(200);
    await c.http().put(`${BASE}/organizations/fac_a/scheduling`).set(member).send({ resources: [] }).expect(403);
    expect((await hold('h0', day(7, 4), day(7, 5))).body.code).toBe('OUTSIDE_FACILITY_HOURS');
    const others = await Promise.all(Array.from({ length: 6 }, (_, i) => c.prisma.registryPractitioner.create({ data: { market: 'EG', nameEn: `P${i}`, nameAr: 'طبيب', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: `X${i}`, status: 'VERIFIED', createdBy: 'seed' } })));
    // the same concurrent holds over HTTP (the calendar service lives in the provider): six practitioners of the facility, one resource of capacity 2
    for (const p of others) await c.prisma.registryAffiliation.create({ data: { practitionerId: p.id, facilityId: 'fac_a', status: 'ACTIVE', requestedBy: 'seed', decidedBy: 'seed2' } });
    const results = await Promise.all(others.map((p, i) => c.http().post(`${BASE}/organizations/fac_a/holds`).set(manager).send({ practitionerId: p.id, reference: `r${i}`, category: 'APPOINTMENT', resourceKey: 'mri', startsAt: day(7, 10), endsAt: day(7, 11) })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(results.filter((r) => r.status !== 201).map((r) => r.body.code)).toEqual(Array(4).fill('RESOURCE_NOT_AVAILABLE'));
  });

  it('on-call hours are limited per seven days and followed by blocked rest', async () => {
    await c.http().put(`${BASE}/organizations/fac_a/scheduling`).set(manager).send({ onCall: { maxMinutesPer7d: 24 * 60, restAfterMinutes: 600 } }).expect(200);
    await hold('oc1', day(7, 8), day(7, 20), { category: 'ON_CALL' }).expect(201);
    await hold('oc2', day(9, 8), day(9, 20), { category: 'ON_CALL' }).expect(201);
    expect((await hold('oc3', day(11, 8), day(11, 20), { category: 'ON_CALL' })).body.code).toBe('ON_CALL_LIMIT');
    expect((await hold('rest', day(7, 21), day(7, 22))).body.code).toBe('PRACTITIONER_NOT_AVAILABLE');
    await hold('oc4', day(17, 8), day(17, 20), { category: 'ON_CALL' }).expect(201);
  });

  it('a mock external calendar imports busy time, drops what was removed, and a failing one makes surgery fail closed', async () => {
    const created = (await c.http().post(`${BASE}/me/external-calendars`).set(doctor).send({ label: 'Mock', busy: [{ id: 'e1', startsAt: day(8, 9), endsAt: day(8, 10) }] }).expect(201)).body;
    expect(created.status).toBe('CONNECTED');
    expect(created.fixture).toBeUndefined();
    expect((await hold('x', day(8, 9), day(8, 10))).body.code).toBe('PRACTITIONER_NOT_AVAILABLE');
    await c.prisma.professionalExternalCalendar.update({ where: { id: created.id }, data: { fixture: { busy: [] } } });
    await c.http().post(`${BASE}/me/external-calendars/${created.id}/sync`).set(doctor).expect(201);
    await hold('x', day(8, 9), day(8, 10)).expect(201);
    await c.prisma.professionalExternalCalendar.update({ where: { id: created.id }, data: { fixture: { fail: true } } });
    await c.prisma.professionalLink.updateMany({ where: { product: 'EXTERNAL_CALENDAR' }, data: { lastSyncAt: new Date(Date.now() - 3_600_000) } });
    expect((await c.http().post(`${BASE}/me/external-calendars/${created.id}/sync`).set(doctor).expect(201)).body.status).toBe('ERROR');
    expect((await hold('s', day(9, 9), day(9, 10), { category: 'SURGERY' }).expect(409)).body.code).toBe('AVAILABILITY_UNKNOWN');
    await c.http().delete(`${BASE}/me/external-calendars/${created.id}`).set(doctor).expect(200);
    expect(await c.prisma.professionalLink.count()).toBe(0);
  });

  it('organisation home: each section is gated by what the relationship allows, and another organisation sees nothing', async () => {
    await relate('OWNS', 'ACCOUNT', 'sub_mgr', 'ORGANIZATION', 'uo_1', ['VIEW_ORG', 'MANAGE_STAFF', 'VIEW_FINANCE', 'SCHEDULE'], { allBranches: true });
    await relate('MEMBER_OF', 'ACCOUNT', 'sub_member', 'ORGANIZATION', 'uo_1', ['VIEW_ORG']);
    await relate('SUBSCRIBES_TO', 'ORGANIZATION', 'uo_1', 'PRODUCT', 'KIORLY_CLINIC');
    await relate('CONTRACTS_WITH', 'PRACTITIONER', pid, 'ORGANIZATION', 'uo_1', ['PRACTISE'], { agreementRef: 'AGR-1', validTo: new Date(Date.now() + 5 * 86_400_000) });
    const home = (await c.http().get(`${BASE}/organizations/legal/uo_1`).set(manager).expect(200)).body;
    expect(home.facilities.map((f: { id: string }) => f.id)).toEqual(['fac_a']);
    expect(home.subscriptions).toMatchObject([{ product: 'KIORLY_CLINIC', status: 'ACTIVE' }]);
    expect(home.contracts).toMatchObject([{ reference: 'AGR-1' }]);
    expect(home.partners).toMatchObject([{ type: 'CONTRACTS_WITH', nameEn: 'Synthetic Surgeon' }]);
    expect(home.finance).toHaveLength(1);
    expect(home.consolidated).toEqual([]);
    expect(home.exceptions.map((e: { kind: string }) => e.kind)).toContain('RELATIONSHIP');
    const basic = (await c.http().get(`${BASE}/organizations/legal/uo_1`).set(member).expect(200)).body;
    expect([basic.members, basic.contracts, basic.finance]).toEqual([null, null, null]);
    await c.http().get(`${BASE}/organizations/legal/uo_1`).set(patient).expect(403);
    expect((await c.http().get(`${BASE}/organizations`).set(manager).expect(200)).body.organizations).toMatchObject([{ id: 'uo_1', roles: ['OWNS'] }]);
    // the practitioner's side: contracts, roles, renewal reminder, notifications with read state
    expect((await c.http().get(`${BASE}/me/memberships`).set(doctor).expect(200)).body.memberships).toMatchObject([{ type: 'CONTRACTS_WITH', agreementRef: 'AGR-1', nameEn: 'Synthetic Group' }]);
    expect((await c.http().get(`${BASE}/me/roles`).set(doctor).expect(200)).body.roles.map((r: { mode: string }) => r.mode)).toEqual(['PATIENT', 'PRACTITIONER']);
    expect((await c.http().get(`${BASE}/me/roles`).set(manager).expect(200)).body.roles.map((r: { mode: string }) => r.mode)).toEqual(['PATIENT', 'OWNER', 'FACILITY']);
    const n = (await c.http().get(`${BASE}/me/notifications`).set(doctor).expect(200)).body;
    const renewal = n.items.find((i: { kind: string }) => i.kind === 'CONTRACT_RENEWAL');
    expect(renewal).toBeTruthy();
    await c.http().post(`${BASE}/me/notifications/read`).set(doctor).send({ ids: [renewal.id] }).expect(201);
    expect((await c.http().get(`${BASE}/me/notifications`).set(doctor).expect(200)).body.unread).toBe(n.unread - 1);
  });

  it('a product pushes a notification and reports earnings only for its linked practitioner', async () => {
    const notice = { orgRef: 'org_c', practitionerRef: 'clin_1', reference: 'n1', source: 'CLINIC', kind: 'LAB_RESULT', titleEn: 'A result needs review', titleAr: 'نتيجة تحتاج مراجعة' };
    const earning = { orgRef: 'org_c', practitionerRef: 'clin_1', reference: 'v1', source: 'CLINIC', kind: 'CONSULTATION', amountMinor: 20_000, currency: 'EGP', status: 'EXPECTED', occurredAt: day(7, 9) };
    await product('notices', notice).expect(404);
    await c.prisma.professionalLink.create({ data: { practitionerId: pid, product: 'CLINIC', orgRef: 'org_c', externalRef: 'clin_1', createdBy: 'seed' } });
    await product('notices', notice).expect(201);
    await product('notices', notice).expect(201);
    await product('earnings', earning).expect(201);
    await product('earnings', earning).expect(201);
    await product('earnings', { ...earning, amountMinor: 1 }).expect(409);
    await product('earnings', earning, 'kiorly-dental').expect(403);
    let home = (await c.http().get(`${BASE}/me/home`).set(doctor).expect(200)).body;
    expect(home.tasks.filter((t: { kind: string }) => t.kind === 'NOTICE')).toMatchObject([{ titleEn: 'A result needs review' }]);
    expect(home.finance.totals).toEqual([{ currency: 'EGP', outstandingMinor: 20_000, settledMinor: 0 }]);
    await product('notices', { ...notice, resolved: true }).expect(201);
    home = (await c.http().get(`${BASE}/me/home`).set(doctor).expect(200)).body;
    expect(home.tasks.filter((t: { kind: string }) => t.kind === 'NOTICE')).toEqual([]);
  });

  it('refuses self-review of a practitioner, an own facility and an own agency', async () => {
    const fb = c.get(FeedbackService);
    await c.prisma.professionalLink.create({ data: { practitionerId: pid, product: 'KIORLY_PROVIDER', externalRef: 'prov_1', createdBy: 'seed' } });
    await c.prisma.travelAgencyMember.create({ data: { agencyId: 'ag_1', sub: 'sub_member', role: 'COORDINATOR', addedBy: 'seed' } });
    for (const r of [{ sub: 'sub_doc', providerType: 'CLINIC_DOCTOR', providerRef: 'prov_1' }, { sub: 'sub_doc', providerType: 'HOSPITAL', providerRef: 'fac_a' }, { sub: 'sub_mgr', providerType: 'HOSPITAL', providerRef: 'fac_a' }, { sub: 'sub_member', providerType: 'TRAVEL_AGENCY', providerRef: 'ag_1' }]) {
      await expect(fb.assertMayReview(r)).rejects.toMatchObject({ code: 'SELF_REVIEW' });
    }
    await fb.assertMayReview({ sub: 'sub_pat', providerType: 'HOSPITAL', providerRef: 'fac_a' });
    // DEFECT-23: the check is the provider's (it reads provider-owned rows) and fails CLOSED: with the provider unreachable no review is allowed, the answer is a typed 503
    const peer = process.env.SEPARATION_PEER_PROVIDER_URL;
    process.env.SEPARATION_PEER_PROVIDER_URL = 'http://127.0.0.1:9';
    try { await expect(fb.assertMayReview({ sub: 'sub_pat', providerType: 'HOSPITAL', providerRef: 'fac_a' })).rejects.toMatchObject({ status: 503 }); } finally { process.env.SEPARATION_PEER_PROVIDER_URL = peer; }
  });

  it('a patient reviews the hospital of their completed surgery once, and only theirs', async () => {
    const sc = await c.prisma.surgicalCase.create({ data: { patientSub: 'sub_pat', facilityRef: 'fac_a', journeyStatus: 'MEDICAL_SCREENING' } });
    const path = `/api/v1/feedback/services/surgery/${sc.id}`;
    expect((await c.http().get(path).set(patient).expect(200)).body).toMatchObject({ providerType: 'HOSPITAL', completed: false });
    expect((await c.http().post(path).set(patient).send({ overall: 5 })).body.code).toBe('NOT_A_COMPLETED_SERVICE');
    await c.prisma.surgicalCase.update({ where: { id: sc.id }, data: { journeyStatus: 'COMPLETED' } });
    await c.http().post(path).set(patient).send({ overall: 4, dimensions: { cleanliness: 5 } }).expect(200);
    await c.http().get(path).set(member).expect(404);
    expect(await c.prisma.review.count({ where: { providerType: 'HOSPITAL', providerId: 'fac_a' } })).toBe(1);
  });

  it('only the hospital itself reads and answers its reviews, and the reply is public', async () => {
    const sc = await c.prisma.surgicalCase.create({ data: { patientSub: 'sub_pat', facilityRef: 'fac_a', journeyStatus: 'COMPLETED' } });
    await c.http().post(`/api/v1/feedback/services/surgery/${sc.id}`).set(patient).send({ overall: 4 }).expect(200);
    const url = `${BASE}/organizations/reviews/HOSPITAL/fac_a`;
    const { items } = (await c.http().get(url).set(manager).expect(200)).body;
    expect(items).toHaveLength(1);
    await c.http().get(url).set(member).expect(403);
    await c.http().put(`${url}/${items[0].id}/reply`).set(patient).send({ text: 'Thank you' }).expect(403);
    await c.http().put(`${BASE}/organizations/reviews/TRAVEL_AGENCY/ag_1/${items[0].id}/reply`).set(member).send({ text: 'Thank you' }).expect(403);
    await c.http().put(`${url}/${items[0].id}/reply`).set(manager).send({ text: 'Thank you for your visit' }).expect(200);
    expect((await c.http().get('/api/v1/feedback/providers/HOSPITAL/fac_a/reviews').expect(200)).body.items[0].reply.text).toBe('Thank you for your visit');
  });
});
