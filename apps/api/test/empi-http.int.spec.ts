import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { buildOpenApi } from '../src/app.setup';
import { createCtx, TestCtx } from './harness';

/** V4.2 item 4: the EMPI routes are authenticated, operator-only, step-up protected and never accept a caller-supplied verifier or level. */
describe('EMPI HTTP authorization', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); }, 120_000);
  afterAll(async () => { await c.app.close(); });
  const tok = async (roles: string[], mfa = false, sub = `u_${roles.join('_')}`) =>
    `Bearer ${await c.token({ sub, roles, claims: mfa ? { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } : {} })}`;
  const http = () => request(c.app.getHttpServer());
  const base = '/api/v1/admin/empi';

  it('401 without a token, 403 for non-operators including Kiorly roles', async () => {
    expect((await http().post(`${base}/masters`)).status).toBe(401);
    for (const roles of [['patient'], ['provider_admin'], ['support'], ['kiorly_support']]) {
      expect((await http().post(`${base}/masters`).set('Authorization', await tok(roles))).status).toBe(403);
    }
  });

  it('sensitive writes need step-up; approval needs super_admin', async () => {
    const plain = await tok(['ops_admin']);
    expect((await http().post(`${base}/proposals`).set('Authorization', plain).send({})).body.code).toBe('STEP_UP_REQUIRED');
    const ops = await tok(['ops_admin'], true);
    expect((await http().post(`${base}/proposals/x/approve`).set('Authorization', ops)).status).toBe(403);
  });

  it('operator creates a master; body fields cannot set the assurance level', async () => {
    const ops = await tok(['ops_admin'], true);
    const m = await http().post(`${base}/masters`).set('Authorization', ops).send({ level: 'IA4', status: 'MERGED' });
    expect(m.status).toBe(201);
    const a = await http().get(`${base}/masters/${m.body.kupid}/assurance`).set('Authorization', ops);
    expect(a.body.level).toBe('IA0');
    const link = await http().post(`${base}/mappings`).set('Authorization', ops).send({ kupid: m.body.kupid, orgRef: 'o1', localPatientRef: 'p1', assurance: 'IA4' });
    expect(link.body.code).toBe('LINK_NOT_AUTHORIZED');
  });

  it('real responses match the app document (the export generator on this app), success and error, across the whole lifecycle', async () => {
    // P12-28-E E-1: the committed marketplace OpenAPI is the declared view, without the kernel-owner-served EMPI routes. This app mounts EmpiModule (flag OFF), so its document,
    // built by the same generator as the export, carries the EMPI contract (same controllers and DTOs as the owner).
    const committed = JSON.parse(readFileSync(join(__dirname, '..', 'openapi', 'kiorly-api.v1.openapi.json'), 'utf8'));
    expect(Object.keys(committed.paths).filter((p) => p.startsWith('/api/v1/admin/empi'))).toEqual([]);
    const doc = JSON.parse(JSON.stringify(buildOpenApi(c.app))); // serialized exactly as the export writes it
    expect(Object.entries<Record<string, unknown>>(doc.paths).filter(([p]) => p.startsWith('/api/v1/admin/empi/')).flatMap(([, ops]) => Object.keys(ops)).length).toBe(24);
    const match = (method: string, path: string, r: request.Response) => {
      let s = doc.paths[`/api/v1/admin/empi${path}`]?.[method]?.responses?.[String(r.status)]?.content?.['application/json']?.schema;
      expect({ path, status: r.status, documented: !!s }).toEqual({ path, status: r.status, documented: true });
      const arr = s.type === 'array';
      if (arr) s = s.items;
      s = doc.components.schemas[s.$ref.split('/').pop()];
      const bodies: Record<string, unknown>[] = arr ? r.body : [r.body];
      expect(bodies.length).toBeGreaterThan(0);
      for (const b of bodies) {
        for (const k of s.required ?? []) expect({ path, k, present: k in b }).toEqual({ path, k, present: true });
        if (r.status < 300) for (const k of Object.keys(b)) expect({ path, k, documented: k in s.properties }).toEqual({ path, k, documented: true });
      }
      return r.body;
    };
    const maker = await tok(['super_admin'], true, 'maker');
    const checker = await tok(['super_admin'], true, 'checker');
    const post = (url: string, t: string, body: object = {}) => http().post(`${base}${url}`).set('Authorization', t).send(body);
    const SRC = `http_desk_${Date.now()}`;
    await c.prisma.$executeRawUnsafe(`INSERT INTO "EmpiVerifierSource" ("sourceRef","allowedKinds","status","createdAt","allowedMethods","holderBindingAllowed") VALUES ('${SRC}', ARRAY['holder_verified_in_person','document_examined'], 'ACTIVE', '2026-12-09T00:00:00Z', ARRAY['desk'], TRUE)`);

    const kupid = match('post', '/masters', await post('/masters', maker)).kupid;
    const other = match('post', '/masters', await post('/masters', maker)).kupid;
    const ids: string[] = [];
    for (const kind of ['holder_verified_in_person', 'document_examined']) {
      ids.push(match('post', '/masters/{kupid}/evidence', await post(`/masters/${kupid}/evidence`, maker, { sourceRef: SRC, kind, method: 'desk', evidenceRef: `${SRC}_${kind}`, holderBound: true })).evidenceId);
    }
    match('get', '/masters/{kupid}/assurance', await http().get(`${base}/masters/${kupid}/assurance`).set('Authorization', maker));
    match('get', '/masters/{kupid}/assurance', await http().get(`${base}/masters/kupid_missing00/assurance`).set('Authorization', maker));
    match('post', '/masters/{kupid}/documents', await post(`/masters/${kupid}/documents`, maker, { namespace: 'EG:NATIONAL_ID', documentType: 'NATIONAL_ID', valueBlindIndex: SRC }));
    const mapping = match('post', '/mappings', await post('/mappings', maker, { kupid, orgRef: SRC, localPatientRef: 'p1' }));
    match('post', '/mappings/resolve', await post('/mappings/resolve', maker, { orgRef: SRC, localPatientRef: 'p1' }));
    match('post', '/mappings/{mappingId}/revoke', await post(`/mappings/${mapping.mappingId}/revoke`, maker, { reason: 'test' }));
    match('post', '/mappings/{mappingId}/revoke', await post(`/mappings/${mapping.mappingId}/revoke`, maker, { reason: 'test' }));
    match('post', '/evidence/{evidenceId}/revoke', await post(`/evidence/${ids[0]}/revoke`, maker, { reason: 'test' }));
    const body = { kind: 'MERGE', sourceKupid: other, survivorKupid: kupid, reason: 'duplicate' };
    const first = match('post', '/proposals', await post('/proposals', maker, body)).proposalId;
    match('get', '/proposals', await http().get(`${base}/proposals`).set('Authorization', maker));
    const src = { sourceRef: `${SRC}_new`, ownerRef: 'branch-ops', allowedKinds: ['document_examined'], allowedMethods: ['desk'] };
    match('post', '/sources', await post('/sources', maker, src));
    match('post', '/sources', await post('/sources', maker, src));
    match('post', '/sources/{sourceRef}/approve', await post(`/sources/${src.sourceRef}/approve`, checker));
    match('get', '/sources', await http().get(`${base}/sources`).set('Authorization', maker));
    match('post', '/sources/{sourceRef}/disable', await post(`/sources/${src.sourceRef}/disable`, checker, { reason: 'test' }));
    match('post', '/proposals/{proposalId}/approve', await post(`/proposals/${first}/approve`, maker));
    match('post', '/proposals/{proposalId}/reject', await post(`/proposals/${first}/reject`, checker));
    const second = match('post', '/proposals', await post('/proposals', maker, body)).proposalId;
    match('post', '/proposals/{proposalId}/approve', await post(`/proposals/${second}/approve`, checker));
  });

  it('a forward-dated or millisecond auth_time is not a fresh step-up; small clock skew is tolerated', async () => {
    const now = Math.floor(Date.now() / 1000);
    const call = async (claims: Record<string, unknown>) => (await http().post(`${base}/proposals`).set('Authorization', `Bearer ${await c.token({ sub: 'u_skew', roles: ['ops_admin'], claims })}`).send({})).body.code;
    const mfa = { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'] };
    for (const auth_time of [now + 3600, now * 1000, now - 3600, String(now)]) expect(await call({ ...mfa, auth_time })).toBe('STEP_UP_REQUIRED');
    expect(await call(mfa)).toBe('STEP_UP_REQUIRED');
    expect(await call({ acr: 'urn:kiorly:acr:mfa', amr: ['otp'], auth_time: now })).toBe('STEP_UP_REQUIRED');
    expect(await call({ ...mfa, auth_time: now + 30 })).toBe('INVALID_INPUT'); // past the guard, into validation
    expect(await call({ ...mfa, auth_time: now })).toBe('INVALID_INPUT');
  });

  it('source administration: approval needs super_admin and writes need step-up', async () => {
    expect((await http().post(`${base}/sources`).set('Authorization', await tok(['ops_admin'])).send({})).body.code).toBe('STEP_UP_REQUIRED');
    const ops = await tok(['ops_admin'], true);
    for (const a of ['approve', 'disable']) expect((await http().post(`${base}/sources/x_y_z/${a}`).set('Authorization', ops).send({ reason: 'r' })).status).toBe(403);
    expect((await http().get(`${base}/sources`).set('Authorization', await tok(['support']))).status).toBe(403);
  });
});
