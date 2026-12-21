import { signKiorlyRequest } from '@kiorly/contracts';
import { assertNoPii } from '@kiorly/patient-identity';
import { randomBytes, randomUUID } from 'node:crypto';
import { encryptField } from '@kiorly/platform/common/crypto';
import { clinicOrgSecret } from '@kiorly/platform/commissions/commissions-public';
import { parseKeyring, signPassport } from '@kiorly/platform/passport/passport-core';
import { createCtx, TestCtx } from './harness';
import { FakePartner } from './fake-partner';

/** Kiorly Digital Health Passport: issue, redeem (signed partner), approval, grants, revoke. All people and numbers are synthetic test values. */
describe('Health Passport', () => {
  let c: TestCtx; let ph: FakePartner; let phReg = '';
  const CLINIC = { key: 'kx_dev_client', secret: 'kx_dev_webhook_secret' };
  const P = '/api/v1/partner/passport'; const M = '/api/v1/me/passport';
  const NID = '29005170101234';
  const PATIENT = 'sub_amira'; const GUARD = 'sub_guardian'; const STRANGER = 'sub_stranger';
  const who = (sub: string, sid?: string) => c.as(sub, { sid });

  /** A signed POST/GET exactly as a Kiorly product sends it. */
  const sign = (method: 'POST' | 'GET', path: string, body: unknown, o: { org?: string; key?: string; secret?: string } = {}) => {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const s = signKiorlyRequest({ clientKey: o.key ?? CLINIC.key, clientSecret: o.secret ?? CLINIC.secret, method, path, body: raw });
    return { raw, headers: { ...s.headers, ...(o.org ? { 'X-Kiorly-Org-Ref': o.org } : {}), 'content-type': 'application/json' } as Record<string, string> };
  };
  const redeem = (token: string, o: { org?: string; product?: string; fields?: string[]; purpose?: string; key?: string; secret?: string; name?: string } = {}) => {
    const body = { token, providerProduct: o.product ?? 'CLINIC', ...(o.fields ? { requestedFields: o.fields } : {}), ...(o.purpose ? { purpose: o.purpose } : {}), ...(o.name ? { providerName: o.name } : {}) };
    const s = sign('POST', `${P}/redeem`, body, { org: o.org ?? 'org_alpha', key: o.key, secret: o.secret });
    return c.http().post(`${P}/redeem`).set(s.headers).send(s.raw);
  };
  const poll = (id: string, o: { org?: string; key?: string; secret?: string } = {}) => { const path = `${P}/approvals/${id}`; const s = sign('GET', path, undefined, { org: o.org ?? 'org_alpha', key: o.key, secret: o.secret }); return c.http().get(path).set(s.headers); };
  const issue = async (sub: string, body: Record<string, unknown> = { purpose: 'IDENTITY_SHARE' }, sid?: string) => (await c.http().post(`${M}/tokens`).set(await who(sub, sid)).send(body).expect(201)).body as { token: string; jti: string; expiresAt: string; ttlSeconds: number };
  const approveAll = async (sub: string, approvalId: string, body: Record<string, unknown> = { decision: 'approve' }) => c.http().post(`${M}/approvals/${approvalId}`).set(await who(sub)).send(body);
  /** Share with a provider: scan (no grant) then the patient approves. */
  const shareWith = async (org: string, fields?: string[], sub = PATIENT, product = 'CLINIC') => {
    const t = await issue(sub); const r = await redeem(t.token, { org, fields, product }).expect(202);
    await approveAll(sub, r.body.approvalId).then((x) => expect(x.status).toBe(200));
    return r.body.approvalId as string;
  };

  beforeAll(async () => { c = await createCtx(); ph = await new FakePartner('pharmacy').start(); });
  afterAll(async () => { await c.close(); await ph.stop(); });
  beforeEach(async () => {
    await c.reset();
    await c.prisma.patientProfile.create({ data: { sub: PATIENT, phone: '+201000000001', nameEn: 'Amira Samy', nameAr: 'أميرة سامي', dateOfBirth: new Date('1990-05-17T00:00:00Z'), gender: 'FEMALE', nationalIdEnc: encryptField(NID), market: 'EG' } });
    await c.prisma.patientProfile.create({ data: { sub: GUARD, phone: '+201000000002', nameEn: 'Hana Guardian', market: 'EG' } });
    const sa1 = await c.as('sa1', { roles: ['super_admin', 'ops_admin'] });
    phReg = (await c.http().post('/api/v1/admin/partners/pharmacy').set(sa1).send({ name: 'Pharmacy A', baseUrl: ph.url, clientKey: ph.cfg.clientKey, clientSecret: ph.cfg.clientSecret, webhookSecret: ph.cfg.webhookSecret }).expect(201)).body.id;
  });

  describe('issue', () => {
    it('issues a kxhp1 token with a 120 s lifetime; the QR payload holds no demographics', async () => {
      const t = await issue(PATIENT);
      expect(t.token.startsWith('kxhp1.')).toBe(true); expect(t.ttlSeconds).toBe(120);
      const decoded = Buffer.from(t.token.split('.')[1]!, 'base64url').toString();
      for (const v of ['Amira', 'أميرة', '+2010', NID, '1990', 'FEMALE']) expect(decoded + t.token).not.toContain(v);
      expect(JSON.parse(decoded)).toMatchObject({ v: 1, purpose: 'IDENTITY_SHARE', scope: 'ANY_ON_SCAN' });
      expect(Date.parse(t.expiresAt) - Date.now()).toBeLessThanOrEqual(120_000);
      const row = await c.prisma.passportTokenIssue.findUnique({ where: { jti: t.jti } });
      expect(row).toMatchObject({ subjectSub: PATIENT, status: 'ISSUED', providerScope: 'ANY_ON_SCAN' });
      expect(JSON.stringify(row)).not.toContain(t.token); // the signed token is never stored
    });
    it('requires a purpose and rejects unknown ones', async () => {
      await c.http().post(`${M}/tokens`).set(await who(PATIENT)).send({ purpose: 'NOPE' }).expect(400);
      await c.http().post(`${M}/tokens`).send({ purpose: 'CHECK_IN' }).expect(401);
    });
    it('a guardian can issue for a live dependant; a non-guardian and an expired dependant are refused', async () => {
      const dep = await c.prisma.dependant.create({ data: { guardianSub: GUARD, nameEn: 'Kid One', dateOfBirth: new Date('2020-01-01'), relationship: 'CHILD', expiresAt: new Date('2038-01-01') } });
      const ok = await issue(GUARD, { purpose: 'IDENTITY_SHARE', dependantId: dep.id });
      expect((await c.prisma.passportTokenIssue.findUnique({ where: { jti: ok.jti } }))?.dependantId).toBe(dep.id);
      const r = await c.http().post(`${M}/tokens`).set(await who(STRANGER)).send({ purpose: 'IDENTITY_SHARE', dependantId: dep.id }).expect(403);
      expect(r.body.code).toBe('NOT_GUARDIAN');
      await c.http().post(`${M}/tokens`).set(await who(PATIENT)).send({ purpose: 'IDENTITY_SHARE', dependantId: dep.id }).expect(403);
      const old = await c.prisma.dependant.create({ data: { guardianSub: GUARD, nameEn: 'Kid Two', dateOfBirth: new Date('2008-01-01'), relationship: 'CHILD', expiresAt: new Date(Date.now() - 86_400_000) } });
      expect((await c.http().post(`${M}/tokens`).set(await who(GUARD)).send({ purpose: 'IDENTITY_SHARE', dependantId: old.id }).expect(403)).body.code).toBe('GUARDIAN_ACCESS_EXPIRED');
      const gone = await c.prisma.dependant.create({ data: { guardianSub: GUARD, nameEn: 'Kid Three', dateOfBirth: new Date('2020-01-01'), relationship: 'CHILD', deletedAt: new Date() } });
      await c.http().post(`${M}/tokens`).set(await who(GUARD)).send({ purpose: 'IDENTITY_SHARE', dependantId: gone.id }).expect(403);
    });
  });

  describe('redeem refusals', () => {
    it('replay: the second redeem of one token is 409, and two concurrent scans have exactly one winner', async () => {
      const t = await issue(PATIENT);
      await redeem(t.token).expect(202);
      expect((await redeem(t.token).expect(409)).body.code).toBe('PASSPORT_TOKEN_REPLAYED');
      const t2 = await issue(PATIENT);
      const rs = await Promise.all([redeem(t2.token), redeem(t2.token), redeem(t2.token)]);
      expect(rs.map((r) => r.status).sort()).toEqual([202, 409, 409]);
      const row = await c.prisma.passportTokenIssue.findUnique({ where: { jti: t.jti } });
      expect(row).toMatchObject({ status: 'REDEEMED', redeemedByOrgId: 'org_alpha' });
    });
    it('expired: a token past its 120 s is 410', async () => {
      const id = 'kxs_expired'; const jti = randomUUID();
      const old = new Date(Date.now() - 10 * 60_000);
      await c.prisma.passportTokenIssue.create({ data: { id, jti, subjectSub: PATIENT, purpose: 'IDENTITY_SHARE', providerScope: 'ANY_ON_SCAN', issuedAt: old, expiresAt: new Date(old.getTime() + 120_000) } });
      const token = signPassport({ subjectRef: id, jti, providerScope: 'ANY_ON_SCAN', purpose: 'IDENTITY_SHARE', now: old }, parseKeyring(undefined, false));
      expect((await redeem(token).expect(410)).body.code).toBe('PASSPORT_TOKEN_EXPIRED');
    });
    it('wrong provider scope: a token limited to one provider is 403 for another and works for that one', async () => {
      const t = await issue(PATIENT, { purpose: 'IDENTITY_SHARE', providerScope: 'org_alpha' });
      expect((await redeem(t.token, { org: 'org_beta' }).expect(403)).body.code).toBe('PASSPORT_WRONG_SCOPE');
      await redeem(t.token, { org: 'org_alpha' }).expect(202); // the refusal did not consume it
      const ev = await c.prisma.passportShareEvent.findMany({ where: { subjectSub: PATIENT, kind: 'REDEEM_REFUSED' } });
      expect(ev).toHaveLength(1); expect(ev[0]).toMatchObject({ providerOrgId: 'org_beta', reasonCode: 'WRONG_SCOPE' });
    });
    it('revoked: a revoked token, a revoke-all and a signed-out session are all refused', async () => {
      const t = await issue(PATIENT);
      await c.http().post(`${M}/tokens/${t.jti}/revoke`).set(await who(PATIENT)).expect(200);
      expect((await redeem(t.token).expect(403)).body.code).toBe('PASSPORT_TOKEN_REVOKED');
      await c.http().post(`${M}/tokens/${t.jti}/revoke`).set(await who(PATIENT)).expect(404); // already revoked
      await c.http().post(`${M}/tokens/${t.jti}/revoke`).set(await who(STRANGER)).expect(404);
      const a = await issue(PATIENT); const b = await issue(PATIENT, { purpose: 'CHECK_IN' });
      const all = await c.http().post(`${M}/tokens/revoke-all`).set(await who(PATIENT)).expect(200);
      expect(all.body.revokedTokens).toBe(2);
      await redeem(a.token).expect(403); await redeem(b.token).expect(403);
      // signing out the session that issued it (back-channel logout) revokes the token too
      const s = await issue(PATIENT, { purpose: 'IDENTITY_SHARE' }, 'sid_phone');
      await c.http().get('/api/v1/auth/me').set(await who(PATIENT, 'sid_phone')); // creates the session row
      await c.http().post('/api/v1/auth/backchannel-logout').send({ logout_token: await c.logoutToken({ sub: PATIENT, sid: 'sid_phone' }) }).expect(200);
      expect((await redeem(s.token).expect(403)).body.code).toBe('PASSPORT_TOKEN_REVOKED');
    });
    it('forged and unsigned requests: bad token signature 401; unsigned partner 401; wrong secret 401; replayed request nonce 401', async () => {
      const t = await issue(PATIENT);
      const forged = t.token.slice(0, -4) + (t.token.endsWith('AAAA') ? 'BBBB' : 'AAAA');
      expect((await redeem(forged).expect(401)).body.code).toBe('PASSPORT_TOKEN_INVALID');
      await c.http().post(`${P}/redeem`).send({ token: t.token, providerProduct: 'CLINIC' }).expect(401);
      await redeem(t.token, { secret: 'wrong_secret_value' }).expect(401);
      const body = { token: t.token, providerProduct: 'CLINIC' }; const s = sign('POST', `${P}/redeem`, body, { org: 'org_alpha' });
      await c.http().post(`${P}/redeem`).set(s.headers).send(s.raw).expect(202);
      await c.http().post(`${P}/redeem`).set(s.headers).send(s.raw).expect(401); // same nonce
    });
    it('the provider product must match the authenticated partner; a Clinic cannot claim a Pharmacy organisation', async () => {
      const t = await issue(PATIENT);
      expect((await redeem(t.token, { product: 'PHARMACY' }).expect(403)).body.code).toBe('PARTNER_PRODUCT_MISMATCH');
      expect((await redeem(t.token, { org: phReg }).expect(403)).body.code).toBe('PARTNER_ORG_MISMATCH');
    });
    it('a dependant token redeemed after the guardianship ended is refused', async () => {
      const dep = await c.prisma.dependant.create({ data: { guardianSub: GUARD, nameEn: 'Kid One', dateOfBirth: new Date('2020-01-01'), relationship: 'CHILD', expiresAt: new Date('2038-01-01') } });
      const t = await issue(GUARD, { purpose: 'IDENTITY_SHARE', dependantId: dep.id });
      await c.prisma.dependant.update({ where: { id: dep.id }, data: { deletedAt: new Date() } });
      await redeem(t.token).expect(403);
    });
    it('CHECK_IN without a grant is refused and the token is not consumed', async () => {
      const t = await issue(PATIENT, { purpose: 'CHECK_IN' });
      expect((await redeem(t.token).expect(403)).body.code).toBe('PASSPORT_GRANT_REQUIRED');
      expect((await c.prisma.passportTokenIssue.findUnique({ where: { jti: t.jti } }))?.redeemedAt).toBeNull();
      await shareWith('org_alpha');
      const again = await issue(PATIENT, { purpose: 'CHECK_IN' });
      expect((await redeem(again.token).expect(200)).body.status).toBe('GRANTED');
    });
  });

  describe('approval and release', () => {
    it('no grant -> 202 pending -> approve -> the provider gets ONLY the granted fields, once; the next scan returns data directly', async () => {
      const t = await issue(PATIENT);
      const r = await redeem(t.token, { fields: ['name', 'dob', 'sex', 'phone', 'nationalIdLast4'], name: 'Alpha Clinic' }).expect(202);
      expect(r.body).toMatchObject({ status: 'PENDING_PATIENT_APPROVAL' }); expect(JSON.stringify(r.body)).not.toContain('Amira');
      expect((await poll(r.body.approvalId).expect(202)).body.status).toBe('PENDING_PATIENT_APPROVAL');
      expect(JSON.stringify((await poll(r.body.approvalId)).body)).not.toContain('Amira');
      const pend = (await c.http().get(`${M}/pending-approvals`).set(await who(PATIENT)).expect(200)).body;
      expect(pend).toHaveLength(1); expect(pend[0]).toMatchObject({ id: r.body.approvalId, providerProduct: 'CLINIC', providerOrgId: 'org_alpha', providerName: 'Alpha Clinic', requestedFields: ['name', 'dob', 'sex', 'phone', 'nationalIdLast4'] });
      expect(JSON.stringify(pend)).not.toContain('Amira');
      // another person cannot decide it
      await approveAll(STRANGER, r.body.approvalId).then((x) => expect(x.status).toBe(404));
      // the patient approves only name, dob and the last 4 of the national id
      const ok = await approveAll(PATIENT, r.body.approvalId, { decision: 'approve', fields: ['name', 'dob', 'nationalIdLast4'] });
      expect(ok.status).toBe(200); expect(ok.body.fields.sort()).toEqual(['dob', 'name', 'nationalIdLast4']);
      const got = (await poll(r.body.approvalId).expect(200)).body;
      expect(got.status).toBe('GRANTED'); expect(got.subjectKind).toBe('SELF');
      expect(Object.keys(got.fields).sort()).toEqual(['dob', 'name', 'nationalIdLast4']);
      expect(got.fields).toEqual({ name: { ar: 'أميرة سامي', en: 'Amira Samy' }, dob: '1990-05-17', nationalIdLast4: '1234' });
      expect(JSON.stringify(got)).not.toContain(NID); expect(JSON.stringify(got)).not.toContain('+2010'); expect(got.kiorlyPatientRef).toMatch(/^kxpr_/);
      expect((await poll(r.body.approvalId).expect(200)).body.status).toBe('ALREADY_DELIVERED'); // data handed over once
      // a later scan is answered directly from the grant, and a field outside the grant stays out
      const t2 = await issue(PATIENT);
      const direct = (await redeem(t2.token, { fields: ['name', 'phone'] }).expect(200)).body;
      expect(direct.fields).toEqual({ name: { ar: 'أميرة سامي', en: 'Amira Samy' } }); expect(direct.notGrantedFields).toEqual(['phone']);
      expect(direct.kiorlyPatientRef).toBe(got.kiorlyPatientRef);
    });
    it('denied: the provider learns DENIED and nothing else; no grant exists', async () => {
      const r = await redeem((await issue(PATIENT)).token).expect(202);
      await approveAll(PATIENT, r.body.approvalId, { decision: 'deny' }).then((x) => expect(x.status).toBe(200));
      expect((await poll(r.body.approvalId).expect(200)).body).toEqual({ status: 'DENIED' });
      expect(await c.prisma.passportShareGrant.count()).toBe(0);
      await approveAll(PATIENT, r.body.approvalId).then((x) => expect(x.status).toBe(409));
    });
    it('another provider cannot poll or read my approval; an expired request cannot be approved', async () => {
      const r = await redeem((await issue(PATIENT)).token).expect(202);
      await poll(r.body.approvalId, { org: 'org_beta' }).expect(404);
      await c.prisma.passportApproval.update({ where: { id: r.body.approvalId }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await approveAll(PATIENT, r.body.approvalId).then((x) => expect(x.status).toBe(410));
      expect((await poll(r.body.approvalId).expect(200)).body.status).toBe('EXPIRED');
    });
    it('the full national id is never released by default, even when asked for and granted', async () => {
      const r = await redeem((await issue(PATIENT)).token, { fields: ['nationalIdFull', 'name'] }).expect(202);
      expect(r.body.withheldFields).toEqual(['nationalIdFull']);
      const ap = await c.prisma.passportApproval.findUnique({ where: { id: r.body.approvalId } });
      expect(ap?.requestedFields).toEqual(['name']);
    });
    it('a dependant passport releases the dependant, with the guardian as contact, and a different reference', async () => {
      const dep = await c.prisma.dependant.create({ data: { guardianSub: GUARD, nameEn: 'Kid One', nameAr: 'طفل', dateOfBirth: new Date('2020-02-02'), gender: 'MALE', relationship: 'CHILD', expiresAt: new Date('2038-01-01') } });
      const t = await issue(GUARD, { purpose: 'IDENTITY_SHARE', dependantId: dep.id });
      const r = await redeem(t.token, { fields: ['name', 'dob', 'phone', 'nationalIdLast4'] }).expect(202);
      await approveAll(GUARD, r.body.approvalId).then((x) => expect(x.status).toBe(200));
      const got = (await poll(r.body.approvalId).expect(200)).body;
      expect(got).toMatchObject({ subjectKind: 'DEPENDANT', contactIsGuardian: true });
      expect(got.fields).toEqual({ name: { ar: 'طفل', en: 'Kid One' }, dob: '2020-02-02', phone: '+201000000002' });
      expect(got.kiorlyPatientRef).toMatch(/^kxpr_/);
    });
    it('two providers get different kiorlyPatientRef values for the same patient (no cross-provider correlation)', async () => {
      await shareWith('org_alpha'); await shareWith('org_beta');
      const a = (await redeem((await issue(PATIENT)).token, { org: 'org_alpha' }).expect(200)).body.kiorlyPatientRef;
      const b = (await redeem((await issue(PATIENT)).token, { org: 'org_beta' }).expect(200)).body.kiorlyPatientRef;
      expect(a).not.toBe(b); expect(a).toMatch(/^kxpr_/); expect(b).toMatch(/^kxpr_/);
      // a Pharmacy registration is another provider again
      const t = await issue(PATIENT);
      const r = await redeem(t.token, { product: 'PHARMACY', key: ph.cfg.clientKey, secret: ph.cfg.webhookSecret, org: phReg }).expect(202);
      await approveAll(PATIENT, r.body.approvalId).then((x) => expect(x.status).toBe(200));
      const pr = (await poll(r.body.approvalId, { key: ph.cfg.clientKey, secret: ph.cfg.webhookSecret, org: phReg }).expect(200)).body;
      expect(pr.kiorlyPatientRef).toMatch(/^kxpr_/); expect([a, b]).not.toContain(pr.kiorlyPatientRef);
    });
    it('revoking a grant makes the next redeem pending again', async () => {
      await shareWith('org_alpha');
      expect((await redeem((await issue(PATIENT)).token).expect(200)).body.status).toBe('GRANTED');
      const shares = (await c.http().get(`${M}/shares`).set(await who(PATIENT)).expect(200)).body;
      expect(shares.grants).toHaveLength(1); expect(shares.grants[0]).toMatchObject({ providerOrgId: 'org_alpha', active: true });
      await c.http().post(`${M}/shares/${shares.grants[0].id}/revoke`).set(await who(STRANGER)).expect(404);
      await c.http().post(`${M}/shares/${shares.grants[0].id}/revoke`).set(await who(PATIENT)).expect(200);
      const after = (await c.http().get(`${M}/shares`).set(await who(PATIENT)).expect(200)).body;
      expect(after.grants[0]).toMatchObject({ active: false }); expect(after.events.map((e: any) => e.kind)).toEqual(expect.arrayContaining(['TOKEN_ISSUED', 'APPROVAL_REQUESTED', 'APPROVED', 'REDEEMED', 'GRANT_REVOKED']));
      const next = await redeem((await issue(PATIENT)).token).expect(202);
      expect(next.body.status).toBe('PENDING_PATIENT_APPROVAL');
    });
    it('the history and the outbox event hold ids and codes only: no demographic value', async () => {
      await shareWith('org_alpha', ['name', 'dob', 'phone', 'nationalIdLast4']);
      await redeem((await issue(PATIENT)).token).expect(200);
      const hist = JSON.stringify((await c.http().get(`${M}/shares`).set(await who(PATIENT)).expect(200)).body);
      // Use ISO date year ("1990-") not bare "1990": random jti hex can contain 1990 (e.g. e1990aed…) without leaking DOB.
      for (const v of ['Amira', 'أميرة', '1990-', '+2010', NID, '1234"']) expect(hist).not.toContain(v);
      const ev = await c.prisma.outboxEvent.findMany({ where: { type: 'HealthPassportRedeemed' } });
      expect(ev).toHaveLength(1);
      for (const e of ev) { expect(() => assertNoPii(e.payload)).not.toThrow(); expect(e.payload).toMatchObject({ eventType: 'HealthPassportRedeemed', eventVersion: 1, providerTenantId: 'org_alpha' }); expect(JSON.stringify(e.payload)).not.toContain(PATIENT); }
      expect(await c.prisma.auditLog.count({ where: { action: 'passport.redeemed' } })).toBe(1);
      // the event is deliverable (the handler is registered)
      const out = await c.app.get((await import('@kiorly/platform/outbox/outbox-public')).OutboxService).processBatch(50);
      expect(out.dead + out.failed).toBe(0);
    });
    it('rate limit per organisation answers 429 with PARTNER_RATE_LIMITED', async () => {
      process.env.HEALTH_PASSPORT_REDEEM_RATE_PER_MIN = '3';
      try {
        const codes: number[] = [];
        for (let i = 0; i < 5; i++) codes.push((await redeem(`kxhp1.${randomBytes(6).toString('base64url')}.${randomBytes(6).toString('base64url')}`, { org: 'org_rate' })).status);
        expect(codes.slice(0, 3)).toEqual([401, 401, 401]); expect(codes.slice(3)).toEqual([429, 429]);
      } finally { delete process.env.HEALTH_PASSPORT_REDEEM_RATE_PER_MIN; }
    });
  });

  describe('partner credential kinds: Clinic (per-organisation auth) and Radiology', () => {
    const RAD = { key: 'rad_client_key_1', secret: 'rad_webhook_secret_0123456789' };
    const registerRadiology = async (key = RAD.key, secret = RAD.secret) => {
      const sa = await c.as('sa1', { roles: ['super_admin', 'ops_admin'] });
      return (await c.http().post('/api/v1/admin/partners/radiology').set(sa).send({ name: 'Radiology A', baseUrl: 'http://localhost:3300', clientKey: key, clientSecret: 'rad_client_secret_0123456789', webhookSecret: secret }).expect(201)).body.id as string;
    };
    it('Radiology: a registered RADIOLOGY client redeems and polls; the organisation is the registration id; product must be RADIOLOGY', async () => {
      const reg = await registerRadiology();
      const t = await issue(PATIENT);
      const r = await redeem(t.token, { product: 'RADIOLOGY', key: RAD.key, secret: RAD.secret, org: reg, name: 'Radiology A' }).expect(202);
      expect(r.body.status).toBe('PENDING_PATIENT_APPROVAL');
      expect((await poll(r.body.approvalId, { key: RAD.key, secret: RAD.secret, org: reg }).expect(202)).body.status).toBe('PENDING_PATIENT_APPROVAL');
      await approveAll(PATIENT, r.body.approvalId).then((x) => expect(x.status).toBe(200));
      const done = (await poll(r.body.approvalId, { key: RAD.key, secret: RAD.secret, org: reg }).expect(200)).body;
      expect(done.status).toBe('GRANTED'); expect(done.kiorlyPatientRef).toMatch(/^kxpr_/);
      expect(done.fields.name.en).toBe('Amira Samy'); expect(JSON.stringify(done)).not.toContain(NID);
      // the ref is per provider: the Clinic gets a different one for the same person
      const t2 = await issue(PATIENT); const cl = await redeem(t2.token, { org: 'org_alpha' }).expect(202);
      await approveAll(PATIENT, cl.body.approvalId);
      expect((await poll(cl.body.approvalId, { org: 'org_alpha' }).expect(200)).body.kiorlyPatientRef).not.toBe(done.kiorlyPatientRef);
    });
    it('Radiology: a radiology client claiming another product, another organisation or an unregistered key is refused', async () => {
      const reg = await registerRadiology();
      const t = await issue(PATIENT);
      expect((await redeem(t.token, { product: 'LAB', key: RAD.key, secret: RAD.secret, org: reg }).expect(403)).body.code).toBe('PARTNER_PRODUCT_MISMATCH');
      expect((await redeem(t.token, { product: 'RADIOLOGY', key: RAD.key, secret: RAD.secret, org: 'org_alpha' }).expect(403)).body.code).toBe('PARTNER_ORG_MISMATCH');
      await redeem(t.token, { product: 'RADIOLOGY', key: 'rad_unknown_key', secret: RAD.secret, org: reg }).expect(401);
      await redeem(t.token, { product: 'RADIOLOGY', key: RAD.key, secret: 'wrong_secret_0123456789', org: reg }).expect(401);
      const stillGood = await redeem(t.token, { product: 'RADIOLOGY', key: RAD.key, secret: RAD.secret, org: reg }).expect(202); // the failed attempts did not consume the token
      expect(stillGood.body.approvalId).toBeTruthy();
    });
    it('Radiology: a paused registration cannot call, and another radiology centre cannot read this one\'s approval', async () => {
      const reg = await registerRadiology();
      const reg2 = await registerRadiology('rad_client_key_2', 'rad_webhook_secret_other_0123');
      const t = await issue(PATIENT);
      const r = await redeem(t.token, { product: 'RADIOLOGY', key: RAD.key, secret: RAD.secret, org: reg }).expect(202);
      await poll(r.body.approvalId, { key: 'rad_client_key_2', secret: 'rad_webhook_secret_other_0123', org: reg2 }).expect(404);
      const sa = await c.as('sa1', { roles: ['super_admin', 'ops_admin'] });
      await c.http().put(`/api/v1/admin/partners/radiology/${reg}`).set(sa).send({ active: false }).expect(200);
      const t2 = await issue(PATIENT);
      await redeem(t2.token, { product: 'RADIOLOGY', key: RAD.key, secret: RAD.secret, org: reg }).expect(401);
    });
    it('Clinic: per-organisation mode (COMMISSION_STATEMENT_CLINIC_AUTH=per_org) works for redeem and approvals/:id; the shared secret is then refused; shared mode refuses the org secret', async () => {
      const prev = { m: process.env.COMMISSION_STATEMENT_ORG_KEY_MASTER, a: process.env.COMMISSION_STATEMENT_CLINIC_AUTH };
      process.env.COMMISSION_STATEMENT_ORG_KEY_MASTER = 'test-master-key-0123456789abcdef';
      try {
        const own = clinicOrgSecret('org_alpha')!; const other = clinicOrgSecret('org_beta')!;
        process.env.COMMISSION_STATEMENT_CLINIC_AUTH = 'per_org';
        const t = await issue(PATIENT);
        await redeem(t.token, { org: 'org_alpha', secret: CLINIC.secret }).expect(401); // the shared Clinic secret is not accepted
        await redeem(t.token, { org: 'org_alpha', secret: other }).expect(401); // another organisation's secret does not verify for this org
        const r = await redeem(t.token, { org: 'org_alpha', secret: own }).expect(202);
        expect((await poll(r.body.approvalId, { org: 'org_alpha', secret: own }).expect(202)).body.status).toBe('PENDING_PATIENT_APPROVAL');
        await poll(r.body.approvalId, { org: 'org_beta', secret: other }).expect(404); // cross-organisation isolation
        process.env.COMMISSION_STATEMENT_CLINIC_AUTH = 'shared';
        await poll(r.body.approvalId, { org: 'org_alpha', secret: own }).expect(401);
        await poll(r.body.approvalId, { org: 'org_alpha' }).expect(202);
      } finally {
        if (prev.m === undefined) delete process.env.COMMISSION_STATEMENT_ORG_KEY_MASTER; else process.env.COMMISSION_STATEMENT_ORG_KEY_MASTER = prev.m;
        if (prev.a === undefined) delete process.env.COMMISSION_STATEMENT_CLINIC_AUTH; else process.env.COMMISSION_STATEMENT_CLINIC_AUTH = prev.a;
      }
    });
  });

  describe('flag kiorly.health_passport', () => {
    it('OFF: every passport route answers 403 FEATURE_DISABLED; ON again restores them', async () => {
      const t = await issue(PATIENT);
      await c.flags.setValue('admin', { key: 'kiorly.health_passport', scope: 'GLOBAL', value: 'OFF', reason: 'test', ticket: 'T-1' });
      const h = await who(PATIENT);
      for (const [m, p, b] of [['post', `${M}/tokens`, { purpose: 'IDENTITY_SHARE' }], ['get', `${M}/shares`, undefined], ['get', `${M}/pending-approvals`, undefined], ['post', `${M}/tokens/revoke-all`, {}]] as const) {
        const r = await (c.http() as any)[m](p).set(h).send(b); expect([p, r.status, r.body.code]).toEqual([p, 403, 'FEATURE_DISABLED']);
      }
      const r = await redeem(t.token); expect([r.status, r.body.code]).toEqual([403, 'FEATURE_DISABLED']);
      await c.flags.setValue('admin', { key: 'kiorly.health_passport', scope: 'GLOBAL', value: 'ON', reason: 'test', ticket: 'T-2' });
      await redeem(t.token).expect(202);
    });
    it('is ON by default (ADR-023)', async () => { await c.http().get(`${M}/shares`).set(await who(PATIENT)).expect(200); });
  });
});
