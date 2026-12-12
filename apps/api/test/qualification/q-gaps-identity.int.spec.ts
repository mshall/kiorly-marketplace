import 'reflect-metadata';
import { signControlPlaneRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from '../harness';

/** Identity framework waves 1 and 6 on the real database. Synthetic data only. */
describe('qualification gaps: cross-market identity, practitioner migration', () => {
  let c: TestCtx;
  type H = { Authorization: string };
  let a: H, b: H, orgSteward: H, providerSteward: H, opsAdmin: H, noMfa: H;
  const BASE = '/api/v1/identity';
  const post = (h: H, path: string, body: unknown = {}) => c.http().post(`${BASE}${path}`).set(h).send(body as object);
  const get = (h: H, path: string) => c.http().get(`${BASE}${path}`).set(h);
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorex:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_IDENTITY_MERGE_ENABLED; delete process.env.KX_IDENTITY_MIGRATION_APPLY_ENABLED; await c.close(); });
  beforeEach(async () => {
    await c.reset();
    process.env.KX_IDENTITY_MERGE_ENABLED = 'true';
    process.env.KX_IDENTITY_MIGRATION_APPLY_ENABLED = 'true';
    a = await mfa('steward_a', ['super_admin']); b = await mfa('steward_b', ['super_admin']);
    orgSteward = await mfa('steward_org', ['identity_org_steward']); providerSteward = await mfa('steward_prov', ['identity_provider_steward']);
    opsAdmin = await mfa('ops1', ['ops_admin']); noMfa = await c.as('steward_c', { roles: ['super_admin'] });
  });

  const org = (n: string, over: Record<string, unknown> = {}) => ({ market: 'EG', classifications: ['MEDICAL_TOURISM_COMPANY'], legalName: `Synthetic Travel ${n}`, legalNameAr: `شركة تجريبية ${n}`, registrationAuthority: 'SYN', registrationNumber: n, ...over });
  const createOrg = async (n: string, over: Record<string, unknown> = {}) => (await post(a, '/organizations', org(n, over)).expect(201)).body;
  const propose = (h: H, kind: string, body: Record<string, unknown>) => post(h, `/governance/proposals/${kind}`, { reason: 'same legal entity', evidenceRefs: ['doc:commercial-register-1'], ...body });
  const merge = async (sourceId: string, targetId: string) => {
    const p = (await propose(a, 'merge', { entityType: 'ORGANIZATION', sourceId, targetId }).expect(201)).body;
    return post(b, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash });
  };

  const resolve = (record: Record<string, unknown>) => {
    const path = '/api/v1/identity-resolver/matches';
    const raw = JSON.stringify({ contractVersion: '1', product: 'LAB', kind: 'ORGANIZATION', localOrgId: 'org-1', localId: 'org-1', licences: [{ authority: 'SYN', number: '055' }], ...record });
    const sig = signControlPlaneRequest({ productKey: 'ff_kiorly-lab_dev', productSecret: 'ff_dev_secret_change_me', method: 'POST', path, body: raw });
    return c.http().post(path).set(sig.headers).set('content-type', 'application/json').send(raw);
  };

  it('[S-109] an identifier resolves only inside its own market, and only for a permitted caller', async () => {
    const o = await createOrg('55');
    expect((await resolve({ market: 'EG' }).expect(200)).body.matches).toEqual([expect.objectContaining({ canonicalId: o.id })]);
    expect((await resolve({ market: 'SA' }).expect(200)).body).toEqual({ matches: [] });
    const q = { entityType: 'ORGANIZATION', authority: 'SYN', value: '055' };
    await post(opsAdmin, '/resolve', { ...q, market: 'EG' }).expect(403);
    expect(JSON.stringify((await post(a, '/resolve', { ...q, market: 'SA' }).expect(201)).body)).not.toContain(o.id);
  });

  it('[I-123] a historical practitioner batch is reported first, applied by two people on exact licences only, and can be rolled back', async () => {
    const p = (await post(a, '/practitioners', { market: 'EG', nameEn: 'Synthetic Surgeon', nameAr: 'جراح تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'L-77' }).expect(201)).body;
    const rec = (localId: string, extra: Record<string, unknown>) => ({ entityType: 'PRACTITIONER', product: 'KIORLY_CLINIC', sourceOrgRef: 'clinic_1', localId, market: 'EG', name: 'Synthetic Surgeon', ...extra });
    const run = (await post(a, '/migration/dry-runs', { records: [rec('d-1', { authority: 'SYN', number: 'L-77' }), rec('d-2', {}), rec('d-3', { name: 'Someone Else' })] }).expect(201)).body;
    expect(run.summary.MATCH_IDENTIFIER).toBe(1);
    expect(await c.prisma.identityMapping.count()).toBe(0);
    const decide = async (kind: string) => {
      const pr = (await post(a, `/migration/runs/${run.id}/proposals`, { kind, reason: 'reviewed the report', evidenceRefs: [`run:${run.id}`] }).expect(201)).body;
      await post(a, `/migration/proposals/${pr.id}/approve`, { contentHash: pr.contentHash }).expect(403);
      await post(b, `/migration/proposals/${pr.id}/approve`, { contentHash: pr.contentHash }).expect(201);
    };
    await decide('MIGRATION_APPLY');
    expect((await c.prisma.identityMapping.findMany()).map((m) => [m.localId, m.canonicalId, m.status])).toEqual([['d-1', p.id, 'ACTIVE']]);
    expect(await c.prisma.registryPractitioner.count()).toBe(1);
    await decide('MIGRATION_ROLLBACK');
    expect((await c.prisma.identityMapping.findFirstOrThrow()).status).toBe('REVOKED');
  });
});
