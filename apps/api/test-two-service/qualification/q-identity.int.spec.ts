import 'reflect-metadata';
import { createCtx, TestCtx } from '../../test/harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';

/**
 * Independent qualification, Universal Identity Framework V1.0 (PART 27), scenarios the owners' suites do not cover.
 * `[I-nnn]` in a test name is the scenario it records. Real database, synthetic data only.
 */
type H = { Authorization: string };
const ID = '/api/v1/identity';
const PRO = '/api/v1/professional';

describe('qualification: universal identity gaps', () => {
  let c: TestCtx;
  let a: H, b: H, ownerA: H, ownerB: H, doctor: H, stranger: H, patient: H, hpA: H, hpB: H;
  const post = (h: H, url: string, body: unknown = {}) => c.http().post(url).set(h).send(body as object);
  const get = (h: H, url: string) => c.http().get(url).set(h);
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  const gate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(a).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_IDENTITY_MERGE_ENABLED; await c.close(); });
  beforeEach(async () => {
    await c.reset();
    process.env.KX_IDENTITY_MERGE_ENABLED = 'true';
    a = await mfa('steward_a', ['super_admin', 'ops_admin']); b = await mfa('steward_b', ['super_admin']);
    ownerA = await c.as('sub_owner_a'); ownerB = await c.as('sub_owner_b');
    doctor = await c.as('sub_doc', { roles: ['clinician'] }); stranger = await c.as('sub_stranger'); patient = await c.as('sub_pat');
    hpA = await c.as('sub_hp_a', { roles: ['hospital_partner'] }); hpB = await c.as('sub_hp_b', { roles: ['hospital_partner'] });
    for (const k of ['kiorly.identity_relationships', 'kiorly.professional_workspace', 'kiorly.surgical_care']) await gate(k);
  });

  const practitioner = (over: Record<string, unknown> = {}) => ({ market: 'EG', nameEn: 'Synthetic Doctor', nameAr: 'طبيب تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'DOC-1', accountSub: 'sub_doc', ...over });
  const org = (n: string, over: Record<string, unknown> = {}) => ({ market: 'EG', classifications: ['CLINIC_ORGANIZATION'], legalName: `Synthetic Org ${n}`, legalNameAr: `منظمة ${n}`, registrationAuthority: 'SYN', registrationNumber: n, ...over });
  const createOrg = async (n: string, over: Record<string, unknown> = {}) => (await post(a, `${ID}/organizations`, org(n, over)).expect(201)).body;
  const approve = async (decider: H, r: { id: string; version: number }) => (await post(decider, `${ID}/relationships/${r.id}/decision`, { decision: 'APPROVE', version: r.version }).expect(201)).body;
  /** An operations-verified representative of the organisation, who may invite members. */
  const repOf = async (orgId: string) => {
    const sub = `sub_rep_${orgId}`;
    const r = await post(a, `${ID}/relationships`, { type: 'REPRESENTS', source: { kind: 'ACCOUNT', id: sub }, target: { kind: 'ORGANIZATION', id: orgId }, permissions: ['VIEW_ORG', 'MANAGE_RELATIONSHIPS', 'MANAGE_STAFF'], evidenceRef: 'doc-rep' });
    if (r.status === 201) await approve(b, r.body);
    return c.as(sub);
  };
  const relate = async (type: string, sub: string, orgId: string, permissions: string[] = []) => {
    const body = { type, source: { kind: 'ACCOUNT', id: sub }, target: { kind: 'ORGANIZATION', id: orgId }, permissions, evidenceRef: 'doc-1' };
    // operations verify ownership and representation; for a membership the organisation asks and the person accepts
    if (type !== 'MEMBER_OF') return approve(b, (await post(a, `${ID}/relationships`, body).expect(201)).body);
    return approve(await c.as(sub), (await post(await repOf(orgId), `${ID}/relationships`, body).expect(201)).body);
  };
  const can = async (h: H, permission: string, ctx: Record<string, string>) => (await post(h, `${ID}/authorize`, { permission, ...ctx }).expect(201)).body.allowed as boolean;

  // The other sixteen cases of this file (I-001..I-004, I-014..I-021, I-025..I-044, I-072..I-139) run in kiorly-provider-services/apps/api/test/qualification/q-identity.int.spec.ts under the same names (they need the provider's own services).

  it('[I-005][I-006][I-023][I-024] two hospitals with different privileges; termination and expiry end only that site', async () => {
    await seedEligibility(c, ['sub_doc'], ['fac_a', 'fac_b'], ['proc_knee']);
    const p = await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_doc' } });
    const aff = async (f: string) => c.prisma.registryAffiliation.findFirstOrThrow({ where: { practitionerId: p.id, facilityId: f } });
    await c.prisma.registryFacility.updateMany({ data: { procedureCapabilities: ['proc_knee', 'proc_hip'] } });
    await c.prisma.registryPrivilege.create({ data: { affiliationId: (await aff('fac_b')).id, procedureId: 'proc_hip', grantedBy: 'seed2', evidenceRef: 'syn' } });
    const el = async (facilityId: string, procedureId: string) => (await get(a, `/api/v1/surgical-care/registry/eligibility?practitionerId=${p.id}&facilityId=${facilityId}&procedureId=${procedureId}`).expect(200)).body;
    expect((await el('fac_a', 'proc_hip')).eligible).toBe(false);
    expect((await el('fac_b', 'proc_hip')).eligible).toBe(true);
    await post(a, `/api/v1/surgical-care/registry/affiliations/${(await aff('fac_a')).id}/end`, { status: 'REVOKED', reason: 'contract ended' }).expect(201);
    expect((await el('fac_a', 'proc_knee')).eligible).toBe(false);
    expect((await el('fac_b', 'proc_knee')).eligible).toBe(true);
    await c.prisma.registryPrivilege.updateMany({ where: { affiliationId: (await aff('fac_b')).id }, data: { validTo: new Date(Date.now() - 1000) } });
    expect((await el('fac_b', 'proc_knee')).reasons).toContain('PRIVILEGE_NOT_ACTIVE');
  });

  it('[I-012][I-013][I-076] the doctor is also a patient and neither role reads the other’s records', async () => {
    await seedEligibility(c, ['sub_doc'], ['fac_a'], ['proc_knee']);
    await post(a, '/api/v1/surgical-care/procedures/draft', { procedureId: 'proc_knee', specialty: 'ORTHOPAEDICS', nameEn: 'Knee arthroscopy', nameAr: 'منظار ركبة' }).expect(201);
    await post(doctor, '/api/v1/surgical-care/procedures/proc_knee/publish', { market: 'EG' }).expect(201);
    await c.http().put('/api/v1/me/profile').set(doctor).send({ nameEn: 'Synthetic Doctor', dateOfBirth: '1980-01-01', gender: 'FEMALE' }).expect(200);
    const asPatient = await c.as('sub_doc');
    const own = (await post(asPatient, '/api/v1/surgical-care/cases', { market: 'EG', procedureId: 'proc_knee', preferredLanguage: 'en' }).expect(201)).body.id as string;
    await get(asPatient, `/api/v1/surgical-care/cases/${own}`).expect(200);
    const colleague = await c.as('sub_other_doc', { roles: ['clinician'] });
    expect((await get(colleague, `/api/v1/surgical-care/cases/${own}`)).status).toBeGreaterThanOrEqual(403);
    const surgeonView = (await get(doctor, `${PRO}/me/surgeon`).expect(200)).body;
    expect(JSON.stringify(surgeonView.cases ?? [])).not.toContain(own);
  });
});
