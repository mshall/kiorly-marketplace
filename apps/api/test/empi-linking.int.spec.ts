import { signKiorlyRequest } from '@kiorly/contracts';
import { EmpiLinkService } from '@kiorly/platform/empi/empi-link.service';
import { createCtx, TestCtx } from './harness';

/** V4.3 items 15-18: provider-initiated, patient-confirmed record linking, scoped provider APIs, disputes and historical-link migration. Synthetic people only. */
describe('EMPI linking and resolution (HTTP, real PostgreSQL)', () => {
  let c: TestCtx;
  const CLINIC = { key: 'kx_dev_client', secret: 'kx_dev_webhook_secret' };
  const P = '/api/v1/partner/empi'; const ME = '/api/v1/me/identity'; const A = '/api/v1/admin/empi';
  const PATIENT = 'sub_link_amira'; const STRANGER = 'sub_link_stranger';
  const uniq = () => Math.random().toString(36).slice(2, 10);
  let SRC = '';

  const signed = (method: 'GET' | 'POST', path: string, body?: object, org = 'org_alpha') => {
    const raw = body ? JSON.stringify(body) : '';
    const s = signKiorlyRequest({ clientKey: CLINIC.key, clientSecret: CLINIC.secret, method, path, body: raw });
    const headers = { ...s.headers, 'X-Kiorly-Org-Ref': org, 'content-type': 'application/json' };
    return method === 'GET' ? c.http().get(path).set(headers) : c.http().post(path).set(headers).send(raw);
  };
  const me = (sub = PATIENT) => c.as(sub, {});
  const staff = async (sub: string, role = 'super_admin') => ({ Authorization: `Bearer ${await c.token({ sub, roles: [role], claims: { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });

  /** The patient shows a QR and the clinic scans it; returns the token id. */
  const redeemed = async (org = 'org_alpha', sub = PATIENT) => {
    const t = (await c.http().post('/api/v1/me/passport/tokens').set(await me(sub)).send({ purpose: 'IDENTITY_SHARE' }).expect(201)).body;
    await signed('POST', '/api/v1/partner/passport/redeem', { token: t.token, providerProduct: 'CLINIC' }, org).expect(202);
    return t.jti as string;
  };
  /** In-person verification at a desk, on the identity the patient quoted. */
  const verify = async (sub = PATIENT) => {
    const id = (await c.http().get(ME).set(await me(sub)).expect(200)).body.identityRef as string;
    for (const kind of ['holder_verified_in_person', 'document_examined']) {
      await c.http().post(`${A}/masters/${id}/evidence`).set(await staff('desk')).send({ sourceRef: SRC, kind, method: 'desk', evidenceRef: `case_${uniq()}`, holderBound: true }).expect(201);
    }
    return id;
  };
  const requestLink = async (local: string, org = 'org_alpha', sub = PATIENT) => signed('POST', `${P}/link-requests`, { jti: await redeemed(org, sub), localPatientRef: local }, org);
  const decide = async (id: string, decision = 'approve', sub = PATIENT) => c.http().post(`${ME}/link-requests/${id}`).set(await me(sub)).send({ decision });
  const link = async (local: string, org = 'org_alpha', sub = PATIENT) => {
    const r = await requestLink(local, org, sub);
    expect(r.status).toBe(202);
    return (await decide(r.body.requestId, 'approve', sub)).body as { mappingId: string };
  };

  beforeAll(async () => { c = await createCtx(); }, 120_000);
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    for (const sub of [PATIENT, STRANGER]) await c.prisma.patientProfile.create({ data: { sub, nameEn: 'Synthetic Person', market: 'EG' } });
    SRC = `desk_${uniq()}`;
    await c.http().post(`${A}/sources`).set(await staff('maker')).send({ sourceRef: SRC, ownerRef: 'ops', allowedKinds: ['holder_verified_in_person', 'document_examined'], allowedMethods: ['desk'], holderBindingAllowed: true }).expect(201);
    await c.http().post(`${A}/sources/${SRC}/approve`).set(await staff('checker')).expect(200);
  });

  it('a redeemed token only creates a request; the patient’s confirmation creates the link, and the provider never sees the master id', async () => {
    const id = await verify();
    const local = `p_${uniq()}`;
    const r = await requestLink(local);
    expect(r.status).toBe(202);
    await signed('POST', `${P}/mappings/resolve`, { localPatientRef: local }).expect(404);
    expect((await c.http().get(`${ME}/link-requests`).set(await me()).expect(200)).body).toHaveLength(1);
    expect((await decide(r.body.requestId)).status).toBe(200);
    const got = (await signed('POST', `${P}/mappings/resolve`, { localPatientRef: local }).expect(200)).body;
    expect(got).toMatchObject({ status: 'ACTIVE', assuranceAtLink: 'IA3', identityMerged: false });
    expect(got.kiorlyPatientRef).toMatch(/^kxpr_/);
    expect(JSON.stringify(got) + JSON.stringify((await signed('GET', `${P}/mappings`).expect(200)).body)).not.toContain(id);
    expect((await signed('GET', `${P}/link-requests/${r.body.requestId}`).expect(200)).body.status).toBe('APPROVED');
    expect(await c.prisma.outboxEvent.count({ where: { type: 'EmpiRecordLinked' } })).toBeGreaterThanOrEqual(1);
  });

  it('an unverified identity is never linked, and the request stays open', async () => {
    const r = await requestLink(`p_${uniq()}`);
    const d = await decide(r.body.requestId);
    expect([d.status, d.body.code]).toEqual([422, 'IDENTITY_NOT_VERIFIED']);
    expect((await signed('GET', `${P}/link-requests/${r.body.requestId}`)).body.status).toBe('PENDING');
  });

  it('negative: another provider, another person, a reused token and a stale redemption link nothing', async () => {
    await verify();
    const jti = await redeemed();
    expect((await signed('POST', `${P}/link-requests`, { jti, localPatientRef: 'x' }, 'org_beta')).status).toBe(404); // not the redeemer
    const r = await signed('POST', `${P}/link-requests`, { jti, localPatientRef: 'x' }).expect(202);
    expect((await signed('POST', `${P}/link-requests`, { jti, localPatientRef: 'y' })).body.code).toBe('LINK_TOKEN_ALREADY_USED');
    expect((await decide(r.body.requestId, 'approve', STRANGER)).status).toBe(404);
    await signed('GET', `${P}/link-requests/${r.body.requestId}`, undefined, 'org_beta').expect(404);
    const old = await redeemed();
    await c.prisma.passportTokenIssue.update({ where: { jti: old }, data: { redeemedAt: new Date(Date.now() - 3_600_000) } });
    expect((await signed('POST', `${P}/link-requests`, { jti: old, localPatientRef: 'z' })).status).toBe(404);
    await c.http().post(`${P}/link-requests`).send({ jti, localPatientRef: 'x' }).expect(401);
  });

  it('two concurrent confirmations link once; denial links nothing', async () => {
    await verify();
    const r = await requestLink(`p_${uniq()}`);
    const both = await Promise.all([decide(r.body.requestId), decide(r.body.requestId)]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    const other = await requestLink(`p_${uniq()}`);
    expect((await decide(other.body.requestId, 'deny')).body.status).toBe('DENIED');
    expect((await c.http().get(`${ME}/links`).set(await me())).body).toHaveLength(1);
  });

  it('provider and patient can suspend or withdraw their own links, and no one else’s', async () => {
    await verify();
    const [one, two] = [`p_${uniq()}`, `p_${uniq()}`];
    await link(one); const second = await link(two, 'org_beta');
    await signed('POST', `${P}/mappings/suspend`, { localPatientRef: one, reason: 'disputed' }, 'org_beta').expect(404);
    await signed('POST', `${P}/mappings/suspend`, { localPatientRef: one, reason: 'disputed' }).expect(200);
    expect((await signed('POST', `${P}/mappings/resolve`, { localPatientRef: one })).body.code).toBe('MAPPING_SUSPENDED');
    await c.http().post(`${ME}/links/${second.mappingId}/revoke`).set(await me(STRANGER)).send({}).expect(404);
    await c.http().post(`${ME}/links/${second.mappingId}/revoke`).set(await me()).send({}).expect(200);
    expect((await signed('POST', `${P}/mappings/resolve`, { localPatientRef: two }, 'org_beta')).body.code).toBe('MAPPING_REVOKED');
  });

  it('account deletion revokes the links and removes the account binding', async () => {
    await verify();
    const local = `p_${uniq()}`; await link(local);
    expect(await c.app.get(EmpiLinkService).forget(PATIENT)).toMatchObject({ revoked: 1, bindings: 1 });
    expect((await signed('POST', `${P}/mappings/resolve`, { localPatientRef: local })).body.code).toBe('MAPPING_REVOKED');
  });

  it('operator suspension is immediate; reinstatement needs a different person; a suspended identity takes no link', async () => {
    const id = await verify();
    const local = `p_${uniq()}`; const m = await link(local);
    await c.http().post(`${A}/mappings/${m.mappingId}/suspend`).set(await staff('ops1', 'ops_admin')).send({ reason: 'disputed' }).expect(200);
    expect((await c.http().get(`${A}/queue`).set(await staff('ops1'))).body.suspendedMappings.map((x: { mappingId: string }) => x.mappingId)).toContain(m.mappingId);
    expect((await c.http().post(`${A}/mappings/${m.mappingId}/reinstate`).set(await staff('ops1')).send({ reason: 'ok' })).body.code).toBe('MAKER_CHECKER_REQUIRED');
    await c.http().post(`${A}/mappings/${m.mappingId}/reinstate`).set(await staff('ops2')).send({ reason: 'checked' }).expect(200);
    await c.http().post(`${A}/masters/${id}/suspend`).set(await staff('ops1')).send({ reason: 'disputed identity' }).expect(200);
    const r = await requestLink(`p_${uniq()}`, 'org_beta');
    expect((await decide(r.body.requestId)).body.code).toBe('MASTER_NOT_ACTIVE');
    await c.http().post(`${A}/masters/${id}/reinstate`).set(await staff('ops2')).send({ reason: 'resolved' }).expect(200);
    expect((await decide(r.body.requestId)).status).toBe(200);
  });

  it('migration: dry run writes nothing, only verified and unambiguous links are applied, and the run can be rolled back', async () => {
    await verify();
    const mk = (sub: string, pid: string, status = 'LINKED') => c.prisma.kiorlyPatientLink.create({ data: { sub, clinicId: 'org_mig', kiorlyPatientId: pid, evidence: 'PHONE', status } });
    await mk(PATIENT, 'rec_ok');
    await mk(STRANGER, 'rec_unverified');
    await mk('sub_a', 'rec_shared'); await mk('sub_b', 'rec_shared');
    await mk('sub_c', 'rec_conflict', 'CONFLICT_REVIEW');
    const dry = (await c.http().post(`${A}/migration/dry-run`).set(await staff('ops1')).expect(200)).body;
    expect(dry.counts).toEqual({ ELIGIBLE: 1, ALREADY_MAPPED: 0, NEEDS_VERIFICATION: 1, CONFLICT: 3 });
    expect(await c.prisma.$queryRawUnsafe(`SELECT 1 FROM "EmpiMapping" WHERE "orgRef"='CLINIC:org_mig'`)).toHaveLength(0);
    const run = (await c.http().post(`${A}/migration/apply`).set(await staff('ops1')).send({ reason: 'pilot' }).expect(200)).body;
    expect(run.linked).toBe(1);
    expect((await c.http().post(`${A}/migration/apply`).set(await staff('ops1')).send({ reason: 'again' })).body.linked).toBe(0);
    expect((await c.http().post(`${A}/migration/${run.runId}/rollback`).set(await staff('ops1')).send({ reason: 'undo' }).expect(200)).body.revoked).toBe(1);
    expect(await c.prisma.kiorlyPatientLink.count({ where: { clinicId: 'org_mig' } })).toBe(5); // history untouched
  });
});
