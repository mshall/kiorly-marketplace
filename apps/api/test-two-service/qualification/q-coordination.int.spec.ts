import 'reflect-metadata';
import { signKiorlyRequest } from '@kiorly/contracts';
import { encryptField } from '@kiorly/platform/common/crypto';
import { createCtx, TestCtx } from '../../test/harness';
import { seedEligibility } from '../../test/surgical-registry-fixture';
import { ProfessionalFinanceService } from '../../src/professional/finance.service';

/** Scenario evidence for features built after the first qualification: agency coordination of each product, consolidation, review duplicates. Synthetic only. */
type H = Record<string, string>;
const MT = '/api/v1/medical-travel';

describe('qualification: coordination, consolidation, reviews', () => {
  let c: TestCtx;
  let pat: H, pat2: H, ops: H, hpA: H, hpB: H, owner: H, other: H, coord: H, driver: H;
  const post = (h: H, url: string, body: unknown = {}) => c.http().post(url).set(h).send(body as object);
  const put = (h: H, url: string, body: unknown = {}) => c.http().put(url).set(h).send(body as object);
  const patch = (h: H, url: string, body: unknown = {}) => c.http().patch(url).set(h).send(body as object);
  const get = (h: H, url: string) => c.http().get(url).set(h);
  const del = (h: H, url: string) => c.http().delete(url).set(h);
  const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });

  let agency: string, base: string, surgeonId: string;
  beforeEach(async () => {
    await c.reset();
    pat = await c.as('sub_p1'); pat2 = await c.as('sub_p2');
    ops = { Authorization: `Bearer ${await c.token({ sub: 'adm1', roles: ['super_admin', 'ops_admin'], claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` };
    hpA = await c.as('sub_hp_a', { roles: ['hospital_partner'] }); hpB = await c.as('sub_hp_b', { roles: ['hospital_partner'] });
    owner = await c.as('sub_owner'); other = await c.as('sub_other'); coord = await c.as('sub_coord'); driver = await c.as('sub_drv');
    for (const sub of ['sub_p1', 'sub_p2']) await put(await c.as(sub), '/api/v1/me/profile', { nameEn: 'Synthetic Person', dateOfBirth: '1980-01-01', gender: 'FEMALE' }).expect(200);
    for (const key of ['kiorly.surgical_care', 'kiorly.surgical_travel']) await put(ops, `/api/v1/admin/flags/${key}/gate`, { gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    await seedEligibility(c, ['sub_cl1'], ['fac_a', 'fac_b'], ['proc_knee']);
    surgeonId = (await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_cl1' } })).id;
    await c.prisma.surgicalProcedure.create({ data: { procedureId: 'proc_knee', specialty: 'ORTHOPAEDICS', nameEn: 'Knee arthroscopy', nameAr: 'منظار ركبة', publicationStatus: 'PUBLISHED', marketsEnabled: ['EG'], categoryApprovedByMarket: { EG: true }, clinicalReviewBy: 'x', clinicalReviewedAt: new Date() } });
    for (const [sub, ref] of [['sub_hp_a', 'fac_a'], ['sub_hp_b', 'fac_b']]) await post(ops, '/api/v1/surgical-care/ops/scopes', { sub, kind: 'FACILITY', ref }).expect(201);
    agency = (await post(owner, `${MT}/agencies`, { country: 'EG', legalName: 'Synthetic Travel LLC', nameEn: 'Synthetic Travel', nameAr: 'سفر', licenceAuthority: 'SYN', licenceNumber: 'T-1', licenceValidTo: '2999-01-01', insuranceEvidenceRef: 'ins-1', languages: ['ar'], destinations: ['EG'], services: ['TRANSPORT'], supportContact: '+20000000000' }).expect(201)).body.id;
    base = `${MT}/agencies/${agency}`;
    await post(owner, `${base}/submit`).expect(201);
    await post(ops, `${MT}/review/agencies/${agency}`, { decision: 'APPROVED', reason: 'verified', agreementRef: 'kx-1' }).expect(201);
    await put(owner, `${base}/members`, { sub: 'sub_coord', role: 'COORDINATOR' }).expect(200);
    await put(owner, `${base}/members`, { sub: 'sub_drv', role: 'DRIVER' }).expect(200);
  });

  const P = '/api/v1/vertical/medical-travel/coordinations';
  // Clinic and Nurse share the Kiorly client, Radiology and Dental name the centre in the header; a Lab or Pharmacy registration is itself the organisation.
  const register = async (kind: string, tag: string) => {
    const r = { id: `reg_q_${kind.toLowerCase()}_${tag}`, key: `q_${kind.toLowerCase()}_${tag}_client`, secret: `q_${kind.toLowerCase()}_${tag}_webhook_secret` };
    await c.prisma.partnerRegistration.upsert({ where: { id: r.id }, update: {}, create: { id: r.id, kind: kind as never, name: r.id, baseUrl: 'http://127.0.0.1:1', clientKey: r.key, clientSecretEnc: encryptField('cs_unused_0123456789'), webhookSecretEnc: encryptField(r.secret) } });
    return r;
  };
  const call = (clientKey: string, clientSecret: string, org?: string) => {
    const { headers } = signKiorlyRequest({ clientKey, clientSecret, method: 'GET', path: P });
    return c.http().get(P).set({ ...(headers as unknown as H), ...(org ? { 'x-kiorly-org-ref': org } : {}) });
  };

  const cases: [string, string, string][] = [['I-049', 'CLINIC', 'CONSULTATION'], ['I-050', 'LAB', 'LAB_TEST'], ['I-051', 'RADIOLOGY', 'IMAGING'], ['I-052', 'PHARMACY', 'MEDICINE_FULFILMENT'], ['I-053', 'NURSE', 'NURSING_VISIT'], ['I-054', 'DENTAL', 'DENTAL_VISIT']];
  it.each(cases)('[%s] an agency coordinates %s: only the named organisation sees the request, only after the patient agrees', async (_id, product, service) => {
    let named = 'org_named';
    let asNamed = () => call('kx_dev_client', 'kx_dev_webhook_secret', 'org_named');
    let asOther = () => call('kx_dev_client', 'kx_dev_webhook_secret', 'org_other');
    if (product === 'LAB' || product === 'PHARMACY') {
      const one = await register(product, 'named'); const two = await register(product, 'other');
      named = one.id; asNamed = () => call(one.key, one.secret); asOther = () => call(two.key, two.secret);
    } else if (product === 'RADIOLOGY' || product === 'DENTAL') {
      const one = await register(product, 'shared');
      asNamed = () => call(one.key, one.secret, 'org_named'); asOther = () => call(one.key, one.secret, 'org_other');
    }
    const trip = (await post(coord, `${base}/trips`, { travellerName: 'Synthetic Person' }).expect(201)).body.id as string;
    await c.prisma.travelTrip.update({ where: { id: trip }, data: { patientSub: 'sub_p1' } });
    const id = (await post(coord, `${base}/trips/${trip}/coordinations`, { product, providerOrgRef: named, service }).expect(201)).body.id as string;
    expect((await asNamed().expect(200)).body).toEqual([]);
    await post(pat, `${MT}/coordinations/${id}/consent`, { agree: true }).expect(201);
    expect((await asNamed().expect(200)).body).toHaveLength(1);
    expect((await asOther().expect(200)).body).toEqual([]);
  });

  it('[I-104] consolidated figures add the organisation and its facility per currency and leave others out', async () => {
    const row = (orgRef: string, n: number) => ({ practitionerId: surgeonId, orgRef, source: 'CLINIC', sourceRef: `q${n}`, kind: 'CONSULTATION', amountMinor: n, currency: 'EGP', status: 'EXPECTED', occurredAt: new Date() });
    await c.prisma.professionalEarning.createMany({ data: [row('org_group', 100), row('fac_a', 200), row('org_stranger', 5000)] });
    expect((await c.get(ProfessionalFinanceService).consolidated(['org_group', 'fac_a'].map((id) => ({ id, productRefs: [] })))).totals).toEqual([{ currency: 'EGP', outstandingMinor: 300, settledMinor: 0 }]);
  });

  it('group figures count money filed under a mapped product organisation once, for its member, and only from that product', async () => {
    const row = (source: string, orgRef: string, n: number) => ({ practitionerId: surgeonId, orgRef, source, sourceRef: `g${n}`, kind: 'CONSULTATION', amountMinor: n, currency: 'AED', status: 'SETTLED', occurredAt: new Date() });
    await c.prisma.professionalEarning.createMany({ data: [row('CLINIC', 'tenant_1', 10), row('HOSPITAL', 'grp_x', 20), row('DENTAL', 'tenant_1', 4000)] });
    const group = await c.get(ProfessionalFinanceService).consolidated([{ id: 'grp_x', productRefs: [] }, { id: 'fac_x', productRefs: [{ sources: ['CLINIC'], orgRef: 'tenant_1' }, { sources: ['CLINIC'], orgRef: 'tenant_1' }] }]);
    expect(group.totals).toEqual([{ currency: 'AED', outstandingMinor: 0, settledMinor: 30 }]);
    expect(group.members.map((m) => m.totals[0]?.settledMinor)).toEqual([20, 10]);
    expect(group.sources).toEqual(['CLINIC', 'HOSPITAL']);
  });

  it('[I-121] a second review of the same completed service does not add a second review', async () => {
    const patient = await c.as('sub_p1', { roles: ['patient'] });
    const sc = await c.prisma.surgicalCase.create({ data: { patientSub: 'sub_p1', facilityRef: 'fac_a', journeyStatus: 'COMPLETED' } });
    const path = `/api/v1/feedback/services/surgery/${sc.id}`;
    await post(patient, path, { overall: 5 }).expect(200);
    await post(patient, path, { overall: 1 });
    expect(await c.prisma.review.count({ where: { providerType: 'HOSPITAL', providerId: 'fac_a' } })).toBe(1);
  });

  it('[I-120] a patient reviews the travel agency of their completed trip once, and nobody else can', async () => {
    const trip = (await post(coord, `${base}/trips`, { travellerName: 'Synthetic Person' }).expect(201)).body.id as string;
    await c.prisma.travelTrip.update({ where: { id: trip }, data: { patientSub: 'sub_p1', status: 'COMPLETED' } });
    const patient = await c.as('sub_p1', { roles: ['patient'] });
    const path = `/api/v1/feedback/services/travel/${trip}`;
    await post(patient, path, { overall: 4 }).expect(200);
    await get(await c.as('sub_p2', { roles: ['patient'] }), path).expect(404);
    expect(await c.prisma.review.count({ where: { providerType: 'TRAVEL_AGENCY', providerId: agency } })).toBe(1);
  });
});
