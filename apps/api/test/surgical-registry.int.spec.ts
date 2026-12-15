import 'reflect-metadata';
import { createCtx, TestCtx } from './harness';

/** Surgical V2 wave 1 on the real database: registry, affiliation, privilege, eligibility. Synthetic data only. */
describe('surgical provider registry', () => {
  let c: TestCtx;
  type H = { Authorization: string };
  let ops: H, ops2: H, hpA: H, hpB: H, doctor: H;
  const BASE = '/api/v1/surgical-care';
  const post = (h: H, path: string, body: unknown = {}) => c.http().post(`${BASE}${path}`).set(h).send(body as object);
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorex:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  const eligibility = async (practitionerId: string, facilityId: string, procedureId = 'proc_knee') =>
    (await c.http().get(`${BASE}/registry/eligibility?practitionerId=${practitionerId}&facilityId=${facilityId}&procedureId=${procedureId}`).set(ops).expect(200)).body;

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    ops = await mfa('adm1', ['super_admin', 'ops_admin']); ops2 = await mfa('adm2', ['ops_admin']);
    hpA = await mfa('sub_hp_a', ['hospital_partner']); hpB = await mfa('sub_hp_b', ['hospital_partner']);
    doctor = await c.as('sub_cl1', { roles: ['clinician'] });
    await c.http().put('/api/v1/admin/flags/kiorly.surgical_care/gate').set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    await post(ops, '/ops/scopes', { sub: 'sub_hp_a', kind: 'FACILITY', ref: 'fac_a' }).expect(201);
    await post(ops, '/ops/scopes', { sub: 'sub_hp_b', kind: 'FACILITY', ref: 'fac_b' }).expect(201);
  });

  const practitioner = { market: 'EG', nameEn: 'Synthetic Surgeon', nameAr: 'جراح تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'LIC-1', accountSub: 'sub_cl1' };
  const facility = (id: string) => ({ id, market: 'EG', kind: 'HOSPITAL', nameEn: `Synthetic ${id}`, nameAr: 'مستشفى تجريبي', licenceAuthority: 'SYN', licenceNumber: id, procedureCapabilities: ['proc_knee'] });

  it('needs every step: verified records, facility approval and a privilege at that site only', async () => {
    const p = (await post(ops, '/registry/practitioners', practitioner).expect(201)).body;
    await post(ops, '/registry/practitioners', { ...practitioner, accountSub: 'sub_other' }).expect(409);
    await post(ops, '/registry/facilities', facility('fac_a')).expect(201);
    await post(ops, '/registry/facilities', facility('fac_b')).expect(201);
    await post(ops, `/registry/practitioners/${p.id}/status`, { status: 'VERIFIED', reason: 'checked' }).expect(403);
    await post(ops2, `/registry/practitioners/${p.id}/status`, { status: 'VERIFIED', reason: 'checked' }).expect(201);
    for (const f of ['fac_a', 'fac_b']) await post(ops2, `/registry/facilities/${f}/status`, { status: 'VERIFIED', reason: 'checked' }).expect(201);
    const a = (await post(ops, '/registry/affiliations', { practitionerId: p.id, facilityId: 'fac_a' }).expect(201)).body;
    expect((await eligibility(p.id, 'fac_a')).reasons).toEqual(['AFFILIATION_NOT_ACTIVE', 'PRIVILEGE_NOT_ACTIVE']);
    await post(doctor, `/partners/hospital/fac_a/affiliations/${a.id}/decision`, { decision: 'ACTIVE' }).expect(403);
    await post(hpB, `/partners/hospital/fac_a/affiliations/${a.id}/decision`, { decision: 'ACTIVE' }).expect(403);
    await post(hpB, `/partners/hospital/fac_b/affiliations/${a.id}/decision`, { decision: 'ACTIVE' }).expect(404);
    await post(hpA, `/partners/hospital/fac_a/affiliations/${a.id}/decision`, { decision: 'ACTIVE' }).expect(201);
    expect((await eligibility(p.id, 'fac_a')).reasons).toEqual(['PRIVILEGE_NOT_ACTIVE']);
    await post(hpA, `/partners/hospital/fac_a/affiliations/${a.id}/privileges`, { procedureId: 'proc_knee', evidenceRef: 'committee-1' }).expect(201);
    expect(await eligibility(p.id, 'fac_a')).toEqual({ eligible: true, reasons: [] });
    expect((await eligibility(p.id, 'fac_b')).eligible).toBe(false);
    await post(ops, `/registry/affiliations/${a.id}/end`, { status: 'REVOKED', reason: 'contract ended' }).expect(201);
    expect((await eligibility(p.id, 'fac_a')).reasons).toContain('AFFILIATION_NOT_ACTIVE');
  });
});
