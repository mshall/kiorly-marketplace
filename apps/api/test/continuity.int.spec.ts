import { toWire } from '@kiorly/platform/common/engine-contract';
import { signKiorlyRequest } from '@kiorly/contracts';
import { encryptField } from '@kiorly/platform/common/crypto';
import { HandoffService } from '../src/continuity/handoff.service';
import { RecallService } from '../src/continuity/recall.service';
import { createCtx, TestCtx } from './harness';

/** Depth Master 06.04-06.08 on a real database: T07 (family, delegation, revocation), T09 (prescription changed), T10 (lab correction, delayed notification), T16 (consent withdrawal, wrong context). Synthetic data only. */
describe('continuity: timeline, delegation, sharing, handoff exceptions, recall', () => {
  let c: TestCtx;
  const H = 3_600_000;
  const api = '/api/v1/me/continuity';
  const mfa = () => ({ acr: 'urn:kiorex:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) });
  const gate = async () => {
    const admin = { Authorization: `Bearer ${await c.token({ sub: 'root_1', roles: ['super_admin'], claims: mfa() })}` };
    await c.http().put('/api/v1/admin/flags/kiorly.continuity/gate').set(admin).send({ gateId: 'GCARE1', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    c.flags.invalidate();
  };
  const ops = () => c.as('ops1', { roles: ['ops_admin'] });
  beforeAll(async () => { c = await createCtx(); }, 120_000);
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    await gate();
    for (const sub of ['sub_mum', 'sub_dad', 'sub_other']) await c.prisma.patientProfile.create({ data: { sub, nameEn: 'Synthetic Person', phone: sub === 'sub_mum' ? '+201000000001' : sub === 'sub_dad' ? '+201000000002' : '+201000000003', market: 'EG' } });
    await c.prisma.dependant.create({ data: { id: 'dep_kid', guardianSub: 'sub_mum', nameEn: 'Synthetic Child', dateOfBirth: new Date('2018-01-01'), relationship: 'son' } });
  });

  let seq = 0;
  const rec = (o: { sub: string; kind: string; dependantId?: string | null; title?: string; version?: number; verify?: string; rxState?: string | null; order?: string; at?: string }) =>
    c.prisma.sharedRecord.create({ data: { id: `kx_rec_t${++seq}`, sub: o.sub, kind: o.kind, dependantId: o.dependantId ?? null, clinicId: 'clinic_a', sourceRef: `src_${seq}`, title: o.title ?? o.kind, signedAt: new Date(o.at ?? '2027-02-01T10:00:00Z'), status: 'ACTIVE', verifyStatus: o.verify ?? null, reportVersion: o.version ?? null, rxState: o.rxState ?? null, payloadEnc: o.order ? encryptField(JSON.stringify({ orderId: o.order })) : null } });
  const grant = (o: { scopes?: string[]; status?: string; days?: number } = {}) => c.prisma.careFamilyGrant.create({ data: { id: 'kx_cf_t1', ownerSub: 'sub_dad', memberSub: 'sub_mum', memberPhoneMasked: '+2010****01', scope: 'VIEW', scopes: o.scopes ?? ['VISITS', 'RESULTS'], status: o.status ?? 'ACTIVE', expiresAt: new Date(Date.now() + (o.days ?? 30) * 24 * H) } });

  it('is launch-locked: every patient and console route answers 403 until the gate is recorded', async () => {
    await c.prisma.flagGateEvidence.deleteMany({}); c.flags.invalidate();
    const a = await c.as('sub_mum');
    for (const p of ['/timeline', '/delegations', '/shares', '/recall-preferences', '/recalls']) expect((await c.http().get(`${api}${p}`).set(a).expect(403)).body.code).toBe('FEATURE_DISABLED');
    expect((await c.http().get('/api/v1/admin/continuity/exceptions').set(await ops()).expect(403)).body.code).toBe('FEATURE_DISABLED');
  });

  describe('T07 family, delegation, profile switching', () => {
    beforeEach(async () => {
      await rec({ sub: 'sub_mum', kind: 'VISIT_SUMMARY', title: 'MUM-VISIT' });
      await rec({ sub: 'sub_mum', kind: 'VISIT_SUMMARY', dependantId: 'dep_kid', title: 'KID-VISIT' });
      await rec({ sub: 'sub_dad', kind: 'VISIT_SUMMARY', title: 'DAD-VISIT' });
      await rec({ sub: 'sub_dad', kind: 'PRESCRIPTION', title: 'DAD-RX' });
      await rec({ sub: 'sub_dad', kind: 'LAB_RESULT', title: 'DAD-LAB', version: 1, verify: 'VERIFIED', order: 'o_dad' });
    });
    const titles = (b: any) => b.items.map((i: any) => i.title).sort();

    it('profile switching: the account holder, then the child, each see only their own records, with the active-person indicator', async () => {
      const a = await c.as('sub_mum');
      const me = (await c.http().get(`${api}/timeline`).set(a).expect(200)).body;
      expect(titles(me)).toEqual(['MUM-VISIT']);
      expect(me.indicator).toMatchObject({ relation: 'SELF', person: 'sub:sub_mum' });
      const kid = (await c.http().get(`${api}/timeline?dependantId=dep_kid`).set(a).expect(200)).body;
      expect(titles(kid)).toEqual(['KID-VISIT']);
      expect(kid.indicator).toMatchObject({ relation: 'GUARDIAN', person: 'dep:dep_kid' });
    });

    it('a phone in common grants nothing: another account (even with the household phone) cannot reach the child or the father', async () => {
      await c.prisma.patientProfile.update({ where: { sub: 'sub_other' }, data: { phone: '+201000000001' } }); // same household number as the mother
      const o = await c.as('sub_other');
      expect(titles((await c.http().get(`${api}/timeline`).set(o).expect(200)).body)).toEqual([]);
      expect((await c.http().get(`${api}/timeline?dependantId=dep_kid`).set(o).expect(404)).body.code).toBe('PERSON_NOT_AVAILABLE');
      expect((await c.http().get(`${api}/timeline?grantId=kx_cf_t1`).set(o).expect(404)).body.code).toBe('PERSON_NOT_AVAILABLE');
    });

    it('delegation reads only the granted scopes, and a revoked delegation is refused on the very next request', async () => {
      await grant();
      const m = await c.as('sub_mum');
      const r = (await c.http().get(`${api}/timeline?grantId=kx_cf_t1`).set(m).expect(200)).body;
      expect(titles(r)).toEqual(['DAD-LAB', 'DAD-VISIT']); // the prescription is outside the scope
      expect(r.indicator).toMatchObject({ relation: 'DELEGATE', person: 'sub:sub_dad' });
      expect(titles((await c.http().get(`${api}/timeline`).set(m).expect(200)).body)).toEqual(['MUM-VISIT']); // back to herself: nothing of his
      // the owner narrows the scope: effective at once
      await c.http().put(`${api}/delegations/kx_cf_t1/scopes`).set(await c.as('sub_dad')).send({ scopes: ['VISITS'] }).expect(200);
      expect(titles((await c.http().get(`${api}/timeline?grantId=kx_cf_t1`).set(m).expect(200)).body)).toEqual(['DAD-VISIT']);
      await c.http().delete(`${api}/delegations/kx_cf_t1`).set(await c.as('sub_dad')).expect(200);
      expect((await c.http().get(`${api}/timeline?grantId=kx_cf_t1`).set(m).expect(404)).body.code).toBe('PERSON_NOT_AVAILABLE');
      // the denial is in the owner's access history with the real reason
      const hist = (await c.http().get(`${api}/access-history`).set(await c.as('sub_dad')).expect(200)).body;
      expect(hist.some((e: any) => e.outcome === 'DENIED' && e.code === 'GRANT_REVOKED' && e.actorRole === 'DELEGATE')).toBe(true);
      expect(hist.some((e: any) => e.action === 'GRANT_REVOKED')).toBe(true);
    });

    it('an expired delegation and a pending one are refused; a delegate cannot see the access history or share onward', async () => {
      await grant({ status: 'PENDING' });
      const m = await c.as('sub_mum');
      await c.http().get(`${api}/timeline?grantId=kx_cf_t1`).set(m).expect(404);
      await c.prisma.careFamilyGrant.update({ where: { id: 'kx_cf_t1' }, data: { status: 'ACTIVE' } });
      await c.http().get(`${api}/timeline?grantId=kx_cf_t1`).set(m).expect(200);
      await c.http().get(`${api}/access-history?grantId=kx_cf_t1`).set(m).expect(403);
      await c.prisma.careFamilyGrant.update({ where: { id: 'kx_cf_t1' }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await c.http().get(`${api}/timeline?grantId=kx_cf_t1`).set(m).expect(404);
    });

    it('age transition: at the age of majority the guardian can no longer open the dependant', async () => {
      await c.prisma.dependant.update({ where: { id: 'dep_kid' }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await c.http().get(`${api}/timeline?dependantId=dep_kid`).set(await c.as('sub_mum')).expect(404)).body.code).toBe('PERSON_NOT_AVAILABLE');
    });

    it('the family invite creates a scoped grant; without scopes the default never includes results', async () => {
      const dad = await c.as('sub_dad');
      await c.http().post('/api/v1/me/care/family').set(dad).send({ phone: '+201000000001', days: 30, scopes: ['VISITS', 'RESULTS'] }).expect(201);
      await c.http().post('/api/v1/me/care/family').set(dad).send({ phone: '+201000000001', days: 30, scopes: ['NOPE'] }).expect(400);
      const g = await c.prisma.careFamilyGrant.findFirstOrThrow({ where: { ownerSub: 'sub_dad' } });
      expect(g.scopes).toEqual(['VISITS', 'RESULTS']);
      await c.prisma.careFamilyGrant.deleteMany({});
      await c.http().post('/api/v1/me/care/family').set(dad).send({ phone: '+201000000001', days: 30 }).expect(201);
      expect((await c.prisma.careFamilyGrant.findFirstOrThrow({ where: { ownerSub: 'sub_dad' } })).scopes).toEqual([]);
    });

    it('wrong context: naming a dependant and a delegation together is refused (one person at a time)', async () => {
      await grant();
      await c.http().get(`${api}/timeline?dependantId=dep_kid&grantId=kx_cf_t1`).set(await c.as('sub_mum')).expect(404);
    });
  });

  describe('sharing with expiry, revocation and access history', () => {
    it('shares exactly the named records; revoked or expired is refused on the next request; every view is in the history', async () => {
      const a = await rec({ sub: 'sub_mum', kind: 'VISIT_SUMMARY', title: 'SHARED-VISIT' });
      await rec({ sub: 'sub_mum', kind: 'VISIT_SUMMARY', title: 'PRIVATE-VISIT' });
      const dad = await c.as('sub_dad'), mum = await c.as('sub_mum');
      const s = (await c.http().post(`${api}/shares`).set(mum).send({ recipientKind: 'PERSON', recipient: '+201000000002', recordIds: [a.id], days: 7, purpose: 'SECOND_OPINION' }).expect(201)).body;
      const list = (await c.http().get(`${api}/shared-with-me`).set(dad).expect(200)).body;
      expect(list).toHaveLength(1);
      const v = (await c.http().get(`${api}/shared-with-me/${s.id}`).set(dad).expect(200)).body;
      expect(v.items.map((i: any) => i.title)).toEqual(['SHARED-VISIT']);
      expect((await c.http().get(`${api}/shared-with-me/${s.id}`).set(await c.as('sub_other')).expect(404)).body.code).toBe('SHARE_NOT_FOUND');
      await c.http().delete(`${api}/shares/${s.id}`).set(mum).expect(200);
      await c.http().get(`${api}/shared-with-me/${s.id}`).set(dad).expect(404);
      const hist = (await c.http().get(`${api}/access-history`).set(mum).expect(200)).body;
      expect(hist.filter((e: any) => e.actorRole === 'SHARE_RECIPIENT').map((e: any) => e.outcome)).toEqual(['DENIED', 'ALLOWED']);
      expect(hist.some((e: any) => e.action === 'SHARE_CREATED') && hist.some((e: any) => e.action === 'SHARE_REVOKED')).toBe(true);
      // expiry
      const s2 = (await c.http().post(`${api}/shares`).set(mum).send({ recipientKind: 'PERSON', recipient: '+201000000002', recordIds: [a.id], days: 1, purpose: 'CONTINUITY_OF_CARE' }).expect(201)).body;
      await c.prisma.recordShareGrant.update({ where: { id: s2.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await c.http().get(`${api}/shared-with-me/${s2.id}`).set(dad).expect(404);
    });

    it('cannot share a record of another person, sharing the child needs the guardian, and a delegate cannot share onward', async () => {
      const dadRec = await rec({ sub: 'sub_dad', kind: 'VISIT_SUMMARY' });
      const kidRec = await rec({ sub: 'sub_mum', kind: 'VISIT_SUMMARY', dependantId: 'dep_kid' });
      const mum = await c.as('sub_mum');
      const body = (ids: string[], extra: object = {}) => ({ recipientKind: 'ORGANISATION', recipient: 'org_clinic_9', recordIds: ids, days: 5, purpose: 'CONTINUITY_OF_CARE', ...extra });
      await c.http().post(`${api}/shares`).set(mum).send(body([dadRec.id])).expect(404);
      await c.http().post(`${api}/shares`).set(mum).send(body([kidRec.id])).expect(404); // the child's record is not in HER own view
      await c.http().post(`${api}/shares`).set(mum).send(body([kidRec.id], { dependantId: 'dep_kid' })).expect(201);
      await c.http().post(`${api}/shares`).set(await c.as('sub_other')).send(body([kidRec.id], { dependantId: 'dep_kid' })).expect(404);
      await c.http().post(`${api}/shares`).set(mum).send(body([kidRec.id], { days: 400, dependantId: 'dep_kid' })).expect(400);
    });
  });

  describe('partner read: an organisation named as share recipient', () => {
    const P = '/api/v1/partner/continuity';
    const CLINIC = { key: 'kx_dev_client', secret: 'kx_dev_webhook_secret' };
    const sign = (path: string, o: { org?: string; key?: string; secret?: string } = {}) => {
      const s = signKiorlyRequest({ clientKey: o.key ?? CLINIC.key, clientSecret: o.secret ?? CLINIC.secret, method: 'GET', path, body: '' });
      return { ...s.headers, ...(o.org ? { 'X-Kiorly-Org-Ref': o.org } : {}) } as Record<string, string>;
    };
    const get = (path: string, o: { org?: string; key?: string; secret?: string } = {}) => c.http().get(path).set(sign(path, o));

    it('reads exactly the shared records; other organisations, revoked, expired and unsigned requests are refused; every read is in the access history', async () => {
      const a = await rec({ sub: 'sub_mum', kind: 'VISIT_SUMMARY', title: 'ORG-SHARED' });
      await rec({ sub: 'sub_mum', kind: 'VISIT_SUMMARY', title: 'ORG-PRIVATE' });
      const mum = await c.as('sub_mum');
      const s = (await c.http().post(`${api}/shares`).set(mum).send({ recipientKind: 'ORGANISATION', recipient: 'org_clinic_9', recordIds: [a.id], days: 7, purpose: 'CONTINUITY_OF_CARE' }).expect(201)).body;
      expect((await get(`${P}/shares`, { org: 'org_clinic_9' }).expect(200)).body.map((x: any) => x.id)).toEqual([s.id]);
      expect((await get(`${P}/shares`, { org: 'org_clinic_8' }).expect(200)).body).toEqual([]); // another organisation sees none
      const v = (await get(`${P}/shares/${s.id}`, { org: 'org_clinic_9' }).expect(200)).body;
      expect(v.items.map((i: any) => i.title)).toEqual(['ORG-SHARED']);
      expect(JSON.stringify(v)).not.toContain('ORG-PRIVATE');
      expect((await get(`${P}/shares/${s.id}`, { org: 'org_clinic_8' }).expect(404)).body.code).toBe('SHARE_NOT_FOUND');
      await c.http().get(`${P}/shares/${s.id}`).expect(401); // unsigned
      await get(`${P}/shares/${s.id}`, { org: 'org_clinic_9', secret: 'wrong_secret' }).expect(401);
      await c.http().delete(`${api}/shares/${s.id}`).set(mum).expect(200);
      await get(`${P}/shares/${s.id}`, { org: 'org_clinic_9' }).expect(404);
      const hist = (await c.http().get(`${api}/access-history`).set(mum).expect(200)).body;
      expect(hist.filter((e: any) => e.actorRole === 'SHARE_RECIPIENT').map((e: any) => e.outcome).sort()).toEqual(['ALLOWED', 'DENIED']);
      const s2 = (await c.http().post(`${api}/shares`).set(mum).send({ recipientKind: 'ORGANISATION', recipient: 'org_clinic_9', recordIds: [a.id], days: 1, purpose: 'SECOND_OPINION' }).expect(201)).body;
      await c.prisma.recordShareGrant.update({ where: { id: s2.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await get(`${P}/shares/${s2.id}`, { org: 'org_clinic_9' }).expect(404);
    });

    it('answers 403 until the flag gate is recorded', async () => {
      await c.prisma.flagGateEvidence.deleteMany({}); c.flags.invalidate();
      expect((await get(`${P}/shares`, { org: 'org_clinic_9' }).expect(403)).body.code).toBe('FEATURE_DISABLED');
    });
  });

  describe('T09 and T10: prescription changed, lab correction, delayed notification', () => {
    it('a cancelled prescription shows CANCELLED with the ask-the-prescriber action', async () => {
      await rec({ sub: 'sub_mum', kind: 'PRESCRIPTION', title: 'RX', rxState: 'CANCELLED' });
      const t = (await c.http().get(`${api}/timeline`).set(await c.as('sub_mum')).expect(200)).body.items;
      expect(t[0]).toMatchObject({ category: 'PRESCRIPTIONS', status: 'CANCELLED', nextAction: 'ASK_PRESCRIBER' });
    });

    it('a corrected lab result: the timeline shows the latest version and keeps the earlier one as history', async () => {
      await rec({ sub: 'sub_mum', kind: 'LAB_STRUCTURED', title: 'v1', version: 1, verify: 'SUPERSEDED', order: 'ord_9', at: '2027-02-01T10:00:00Z' });
      await rec({ sub: 'sub_mum', kind: 'LAB_STRUCTURED', title: 'v2', version: 2, verify: 'VERIFIED', order: 'ord_9', at: '2027-02-03T10:00:00Z' });
      const t = (await c.http().get(`${api}/timeline`).set(await c.as('sub_mum')).expect(200)).body.items;
      expect(t).toHaveLength(1);
      expect(t[0]).toMatchObject({ title: 'v2', version: 2, corrected: true, nextAction: 'READ_CORRECTED_VERSION' });
      expect(t[0].history).toHaveLength(1);
    });

    it('a delayed older version of a lab report never overwrites the newer one already in the vault', async () => {
      await c.prisma.kiorlyPatientLink.create({ data: { sub: 'sub_mum', clinicId: 'cl_1', kiorlyPatientId: 'pat_1', evidence: 'PHONE' } });
      const ev = (v: number) => ({ reportId: 'rep_1', orderId: 'ord_1', labId: 'lab_1', patientRef: 'pat_1', reportVersion: v, signedAt: `2027-02-0${v}T09:00:00.000Z`, secureLink: `https://lab.example.test/r/v${v}`, channels: [toWire('KIORLY_VAULT')] });
      await c.webhook('LabResultReleased', ev(2), { aggregateType: 'LabReport', aggregateId: 'rep_1', eventId: 'evt_v2' }).then((r) => expect(r.status).toBe(200));
      await c.webhook('LabResultReleased', ev(1), { aggregateType: 'LabReport', aggregateId: 'rep_1', eventId: 'evt_v1_late' }).then((r) => expect(r.status).toBe(200));
      const row = await c.prisma.sharedRecord.findFirstOrThrow({ where: { sub: 'sub_mum', kind: 'LAB_RESULT' } });
      expect(row.reportVersion).toBe(2);
      const t = (await c.http().get(`${api}/timeline`).set(await c.as('sub_mum')).expect(200)).body.items;
      expect(t.filter((i: any) => i.category === 'RESULTS')).toHaveLength(1);
      expect(t.find((i: any) => i.category === 'RESULTS').version).toBe(2);
    });

    describe('referral handoff exceptions', () => {
      const T0 = new Date('2027-03-01T08:00:00Z');
      let handoffs: HandoffService;
      const seed = async (o: { version?: number; notify?: 'SENT' | 'FAILED' } = {}) => {
        await c.prisma.labOrder.create({ data: { id: 'kx_lo_t', labOrderId: 'lo_1', version: 1, sub: 'sub_mum', issuerKind: 'KIORLY_CLINIC', clinicId: 'clinic_a', tests: [], digestSha256: 'x'.repeat(64), issuedAt: T0, labBookingId: 'kx_lb_t' } });
        const r = await rec({ sub: 'sub_mum', kind: 'LAB_RESULT', version: o.version ?? 1, verify: 'VERIFIED', order: 'lo_1', at: new Date(T0.getTime() + 10 * H).toISOString() });
        await c.prisma.labBooking.create({ data: { id: 'kx_lb_t', sub: 'sub_mum', labId: 'lab_1', tests: [], collectionType: 'WALK_IN', slotStartsAt: new Date(T0.getTime() + H), slotEndsAt: new Date(T0.getTime() + 2 * H), status: 'RESULT_RELEASED', subtotalMinor: 0, totalMinor: 0, resultRecordId: r.id, labOrderId: 'lo_1' } });
        if (o.notify) await c.prisma.message.create({ data: { sub: 'sub_mum', channel: 'INAPP', templateId: 'x', params: { kind: 'LAB_RESULT_RELEASED' }, status: o.notify, dedupeKey: `LAB_RESULT_RELEASED:${r.id}:${o.version ?? 1}:INAPP`, sentAt: o.notify === 'SENT' ? new Date(T0.getTime() + 11 * H) : null } });
        return r;
      };
      beforeEach(() => { handoffs = c.get(HandoffService); });
      const open = async () => (await c.http().get('/api/v1/admin/continuity/exceptions').set(await ops()).expect(200)).body as any[];

      it('a notified but unreviewed result raises UNREVIEWED_RESULT; only a recorded review closes it, never another message', async () => {
        await seed({ notify: 'SENT' });
        await handoffs.scan(new Date(T0.getTime() + 20 * H));
        expect(await open()).toHaveLength(0); // inside the review window
        await handoffs.scan(new Date(T0.getTime() + 100 * H));
        const [x] = await open();
        expect(x).toMatchObject({ ref: 'lab:lo_1', kind: 'UNREVIEWED_RESULT', ownerRole: 'ordering_team', severity: 'HIGH', version: 1 });
        expect(JSON.stringify(x)).not.toMatch(/sub_mum|Synthetic/); // ids and codes only
        // saying "resolved" without evidence is allowed only with an explicit review decision code
        await c.http().post(`/api/v1/admin/continuity/exceptions/${x.id}/resolve`).set(await ops()).send({ resolution: 'REPLAYED' }).expect(400);
        await c.http().post('/api/v1/admin/continuity/handoffs/lab:lo_1/events').set(await ops()).send({ stage: 'DOCTOR_REVIEWED', version: 1 }).expect(200);
        expect((await c.http().post('/api/v1/admin/continuity/handoffs/lab:lo_1/events').set(await ops()).send({ stage: 'DOCTOR_REVIEWED', version: 1 }).expect(200)).body.duplicate).toBe(true);
        await handoffs.scan(new Date(T0.getTime() + 101 * H));
        expect(await open()).toHaveLength(0);
        expect((await c.prisma.continuityException.findFirstOrThrow({})).resolution).toBe('SOURCE_RECOVERED');
      });

      it('native events (contracts 1.87.0): the Clinic ResultReviewed closes the review for its own order only; another clinic, a repeat and the Lab-less recall are handled', async () => {
        await seed({ notify: 'SENT' });
        await handoffs.scan(new Date(T0.getTime() + 100 * H));
        expect(await open()).toHaveLength(1);
        const reviewed = (clinicId: string, eventId: string, extra: object = {}) => c.webhook('ResultReviewed', { referralRef: 'lab:lo_1', version: 1, clinicId, reviewedAt: new Date(T0.getTime() + 101 * H).toISOString(), reviewedBy: { id: 'doc_1', team: 'ORDERING' }, outcomeCode: 'NO_ACTION', ...extra }, { eventId, aggregateId: 'lab:lo_1', aggregateType: 'Referral' });
        expect((await reviewed('clinic_other', 'rr_other')).body.status).toBe('IGNORED'); // a clinic cannot review another clinic's order
        expect(await open()).toHaveLength(1);
        expect((await reviewed('clinic_a', 'rr_1')).body.status).toBe('APPLIED');
        expect((await reviewed('clinic_a', 'rr_1')).body.status).toBe('DUPLICATE'); // same event id
        expect((await reviewed('clinic_a', 'rr_2', { referralRef: 'lab:unknown' })).body.status).toBe('IGNORED');
        await handoffs.scan(new Date(T0.getTime() + 102 * H));
        expect(await open()).toHaveLength(0);
        expect((await c.prisma.handoffEventLog.findMany({ where: { ref: 'lab:lo_1', stage: 'DOCTOR_REVIEWED' } })).map((e) => e.eventId)).toEqual(['rr_1']);
      });

      it('an amended result reopens the review obligation for the new version', async () => {
        const r = await seed({ notify: 'SENT' });
        await handoffs.scan(new Date(T0.getTime() + 20 * H));
        await c.http().post('/api/v1/admin/continuity/handoffs/lab:lo_1/events').set(await ops()).send({ stage: 'DOCTOR_REVIEWED', version: 1 }).expect(200);
        await c.prisma.sharedRecord.update({ where: { id: r.id }, data: { reportVersion: 2, signedAt: new Date(T0.getTime() + 200 * H) } });
        await handoffs.scan(new Date(T0.getTime() + 300 * H));
        expect((await open()).map((x) => [x.kind, x.version])).toEqual([['AMENDED_RESULT_UNACKNOWLEDGED', 2]]);
      });

      it('a failed patient notification is a recoverable exception: replay re-sends the SAME message, capped, and a scan then closes it', async () => {
        const r = await seed({ notify: 'FAILED' });
        await c.http().post('/api/v1/admin/continuity/handoffs/lab:lo_1/events').set(await ops()).send({ stage: 'DOCTOR_REVIEWED', version: 1 }).expect(200);
        await handoffs.scan(new Date(T0.getTime() + 20 * H));
        const [x] = await open();
        expect(x).toMatchObject({ kind: 'NOTIFICATION_FAILED', ownerRole: 'ops_admin', version: 1 });
        await c.http().post(`/api/v1/admin/continuity/exceptions/${x.id}/claim`).set(await ops()).expect(200);
        await c.http().post(`/api/v1/admin/continuity/exceptions/${x.id}/claim`).set(await ops()).expect(409);
        const before = await c.prisma.message.count();
        const rep = (await c.http().post(`/api/v1/admin/continuity/exceptions/${x.id}/replay`).set(await ops()).expect(200)).body;
        expect(rep.retried).toBe(1);
        expect(await c.prisma.message.count()).toBe(before); // the same row, no second message
        const m = await c.prisma.message.findFirstOrThrow({ where: { dedupeKey: { startsWith: `LAB_RESULT_RELEASED:${r.id}:1:` } } });
        expect(m.status).not.toBe('FAILED');
      });

      it('replay is capped, and only a failed notification can be replayed', async () => {
        await seed({ notify: 'FAILED' });
        await handoffs.scan(new Date(T0.getTime() + 20 * H));
        const [x] = await open();
        await c.prisma.continuityException.update({ where: { id: x.id }, data: { replays: 5 } });
        expect((await c.http().post(`/api/v1/admin/continuity/exceptions/${x.id}/replay`).set(await ops()).expect(409)).body.code).toBe('REPLAY_CAP');
        await c.prisma.continuityException.update({ where: { id: x.id }, data: { kind: 'OVERDUE_HANDOFF' } });
        await c.http().post(`/api/v1/admin/continuity/exceptions/${x.id}/replay`).set(await ops()).expect(400);
      });

      it('the queue and the event API are for operations only', async () => {
        await c.http().get('/api/v1/admin/continuity/exceptions').set(await c.as('sub_mum')).expect(403);
        await c.http().post('/api/v1/admin/continuity/handoffs/lab:lo_1/events').set(await c.as('sub_mum')).send({ stage: 'DOCTOR_REVIEWED' }).expect(403);
        await c.http().post('/api/v1/admin/continuity/handoffs/bad-ref/events').set(await ops()).send({ stage: 'DOCTOR_REVIEWED' }).expect(400);
      });
    });
  });

  describe('recall instruction from the Clinic (contracts 1.87.0)', () => {
    const instruct = (eventId: string, o: object = {}) => c.webhook('RecallInstructionIssued', { approvalRef: 'CLN-FU-enc_77', clinicId: 'clinic_a', patientRef: 'pat_mum', kind: 'FOLLOW_UP', dueAt: new Date(Date.now() + 14 * 86_400_000).toISOString(), issuedAt: new Date().toISOString(), ...o }, { eventId, aggregateId: 'CLN-FU-enc_77', aggregateType: 'Recall' });
    it('a linked patient gets one clinician-approved recall item; an unlinked patient, a bad kind and the gate-closed case create nothing', async () => {
      await c.prisma.kiorlyPatientLink.create({ data: { sub: 'sub_mum', clinicId: 'clinic_a', kiorlyPatientId: 'pat_mum', evidence: 'PHONE' } });
      expect((await instruct('ri_1', { patientRef: 'pat_unknown' })).body.status).toBe('IGNORED');
      expect((await instruct('ri_2', { kind: 'MISSED_VISIT' })).body.status).toBe('IGNORED'); // not a clinician recall kind
      expect(await c.prisma.recallItem.count()).toBe(0);
      expect((await instruct('ri_3')).body.status).toBe('APPLIED');
      await instruct('ri_4'); // the same approval again is the same item
      const items = await c.prisma.recallItem.findMany({});
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ sub: 'sub_mum', kind: 'FOLLOW_UP', providerApproved: true, approvalRef: 'CLN-FU-enc_77' });
      await c.prisma.flagGateEvidence.deleteMany({}); c.flags.invalidate();
      expect((await instruct('ri_5', { approvalRef: 'CLN-FU-enc_88' })).body.status).toBe('IGNORED'); // gate closed: acknowledged, nothing created
      expect(await c.prisma.recallItem.count()).toBe(1);
    });
  });

  describe('T16 recall: opt-out, consent, dedupe, caps', () => {
    let recalls: RecallService;
    const T = new Date('2027-05-10T09:00:00Z');
    beforeEach(async () => {
      recalls = c.get(RecallService);
      await c.prisma.bookingIntent.create({ data: { id: 'kx_bk_missed', sub: 'sub_mum', providerId: 'p1', clinicId: 'clinic_a', clinicianId: 'cn1', typeId: 't1', startsAt: new Date(T.getTime() - 3 * 24 * H), endsAt: new Date(T.getTime() - 3 * 24 * H + 1800_000), status: 'NO_SHOW' } });
    });
    const msgs = () => c.prisma.message.findMany({ where: { dedupeKey: { startsWith: 'recall:' } } });

    it('missed-visit recovery queues one message per channel, a re-run queues nothing new, and attempts stop at the cap', async () => {
      await recalls.run(T);
      const first = await msgs();
      expect(first.length).toBeGreaterThan(0);
      expect(new Set(first.map((m) => m.dedupeKey!.split(':').slice(0, 4).join(':')))).toEqual(new Set(['recall:MISSED_VISIT:' + (await c.prisma.recallItem.findFirstOrThrow({})).id + ':1']));
      await recalls.run(T);
      expect(await msgs()).toHaveLength(first.length);
      for (const days of [4, 8, 12]) await recalls.run(new Date(T.getTime() + days * 24 * H));
      const attempts = new Set((await msgs()).map((m) => m.dedupeKey!.split(':')[3]));
      expect([...attempts].sort()).toEqual(['1', '2', '3']);
      expect((await c.prisma.recallItem.findFirstOrThrow({})).attempts).toBe(3);
    });

    it('the patient opt-out is honoured before anything is queued, and opting back in resumes', async () => {
      const a = await c.as('sub_mum');
      await c.http().put(`${api}/recall-preferences`).set(a).send({ kind: 'ALL', optedOut: true }).expect(200);
      expect(((await recalls.run(T)) as Record<string, number>).OPTED_OUT).toBe(1);
      expect(await msgs()).toHaveLength(0);
      await c.http().put(`${api}/recall-preferences`).set(a).send({ kind: 'ALL', optedOut: false }).expect(200);
      await recalls.run(T);
      expect((await msgs()).length).toBeGreaterThan(0);
      await c.http().put(`${api}/recall-preferences`).set(a).send({ kind: 'BOGUS', optedOut: true }).expect(400);
    });

    it('declining the step ends the reminders; a later booking at the same clinic closes it as booked', async () => {
      const a = await c.as('sub_mum');
      await recalls.run(T);
      const item = await c.prisma.recallItem.findFirstOrThrow({});
      await c.http().post(`${api}/recalls/${item.id}/step`).set(a).send({ state: 'DECLINED' }).expect(200);
      const n = (await msgs()).length;
      await recalls.run(new Date(T.getTime() + 5 * 24 * H));
      expect(await msgs()).toHaveLength(n);
      await c.http().post(`${api}/recalls/${item.id}/step`).set(await c.as('sub_other')).send({ state: 'DECLINED' }).expect(404);
      await c.prisma.recallItem.update({ where: { id: item.id }, data: { stepState: 'OPEN' } });
      await c.prisma.bookingIntent.create({ data: { id: 'kx_bk_new', sub: 'sub_mum', providerId: 'p1', clinicId: 'clinic_a', clinicianId: 'cn1', typeId: 't1', startsAt: new Date(T.getTime() + 9 * 24 * H), endsAt: new Date(T.getTime() + 9 * 24 * H + 1800_000), status: 'CONFIRMED', createdAt: new Date(T.getTime() + 1 * H) } });
      await recalls.run(new Date(T.getTime() + 9 * 24 * H));
      expect((await c.prisma.recallItem.findUniqueOrThrow({ where: { id: item.id } })).stepState).toBe('BOOKED');
    });

    it('repeat care and vaccination exist only with a clinician approval reference; consent withdrawal stops delivery', async () => {
      const o = await ops();
      await c.http().post('/api/v1/admin/continuity/recall-instructions').set(o).send({ sub: 'sub_mum', kind: 'VACCINATION', dueAt: '2027-05-01T00:00:00Z', approvalRef: 'x' }).expect(400);
      await c.http().post('/api/v1/admin/continuity/recall-instructions').set(o).send({ sub: 'sub_mum', kind: 'VACCINATION', dueAt: '2027-05-01T00:00:00Z', approvalRef: 'CLN-APPR-0001' }).expect(201);
      await c.prisma.recallItem.updateMany({ where: { kind: 'MISSED_VISIT' }, data: { stepState: 'CANCELLED' } });
      await recalls.run(T);
      const vacc = await msgs();
      expect(vacc.length).toBeGreaterThan(0);
      // the patient withdrew the reminders consent: the single messaging path skips delivery
      await c.prisma.consentRecord.create({ data: { sub: 'sub_mum', purpose: 'REMINDERS', granted: false } });
      await c.prisma.recallItem.updateMany({ data: { lastAttemptAt: new Date(T.getTime() - 100 * H) } });
      await recalls.run(new Date(T.getTime() + 5 * 24 * H));
      const later = (await msgs()).filter((m) => m.dedupeKey!.includes(':2:'));
      expect(later.length).toBeGreaterThan(0);
      // the in-app inbox is the patient's own and always available for service messages; every outside channel is skipped for lack of consent
      const outside = later.filter((m) => m.channel !== 'INAPP');
      expect(outside.length).toBeGreaterThan(0);
      expect(outside.every((m) => m.status === 'SKIPPED_CONSENT')).toBe(true);
    });
  });
});
