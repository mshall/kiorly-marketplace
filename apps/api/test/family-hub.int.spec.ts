import { createCtx, TestCtx } from './harness';

/** V7-D section 06 Family Health Hub on a real database. Synthetic data only. Covers: payer without clinical access, two guardians, minor age transition, expired authority,
 * revocation while a file is open, separate book/pay/view/reshare, and zero disclosure of hidden subjects (T02). */
describe('family hub (kiorly.family_hub)', () => {
  let c: TestCtx;
  const H = 3_600_000;
  const D = 24 * H;
  const api = '/api/v1/me/family-hub';
  const mfa = () => ({ acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) });
  const gate = async () => {
    const admin = { Authorization: `Bearer ${await c.token({ sub: 'root_1', roles: ['super_admin'], claims: mfa() })}` };
    await c.http().put('/api/v1/admin/flags/kiorly.family_hub/gate').set(admin).send({ gateId: 'GCARE1', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    c.flags.invalidate();
  };
  const ops = () => c.as('ops1', { roles: ['ops_admin'] });
  const phones: Record<string, string> = { sub_mum: '+201000000001', sub_dad: '+201000000002', sub_aunt: '+201000000003', sub_other: '+201000000004' };
  beforeAll(async () => { c = await createCtx(); }, 120_000);
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    await gate();
    for (const sub of Object.keys(phones)) await c.prisma.patientProfile.create({ data: { sub, nameEn: `Synthetic ${sub}`, phone: phones[sub], market: 'EG' } });
    await c.prisma.dependant.create({ data: { id: 'dep_kid', guardianSub: 'sub_mum', nameEn: 'Synthetic Child', dateOfBirth: new Date(Date.now() - 6 * 365 * D), relationship: 'son', evidence: 'ev:synthetic-birth-certificate' } });
    await c.prisma.dependant.create({ data: { id: 'dep_hidden', guardianSub: 'sub_other', nameEn: 'Hidden Child', dateOfBirth: new Date(Date.now() - 4 * 365 * D), relationship: 'son', evidence: 'ev:x' } });
  });

  let seq = 0;
  const visit = (o: { sub: string; dependantId?: string | null; inH: number; len?: number; status?: string; deposit?: boolean }) =>
    c.prisma.bookingIntent.create({ data: { id: `kx_bk_fh${++seq}`, sub: o.sub, dependantId: o.dependantId ?? null, providerId: 'p1', clinicId: 'clinic_a', clinicianId: 'cn1', typeId: 't1', startsAt: new Date(Date.now() + o.inH * H), endsAt: new Date(Date.now() + (o.inH + (o.len ?? 1)) * H), status: o.status ?? 'CONFIRMED', ...(o.deposit ? { depositStatus: 'REQUIRED', depositAmountMinor: 50_000, holdExpiresAt: new Date(Date.now() + 2 * H) } : {}) } });
  const doc = (sub: string, title: string, dependantId: string | null = null) => c.prisma.sharedRecord.create({ data: { id: `kx_rec_fh${++seq}`, sub, kind: 'VISIT_SUMMARY', dependantId, clinicId: 'clinic_a', sourceRef: `s${seq}`, title, signedAt: new Date(), status: 'ACTIVE' } });
  const invite = (as: string, body: Record<string, unknown>) => c.as(as).then((a) => c.http().post(`${api}/dependants/dep_kid/invitations`).set(a).send(body));
  const authId = async (holder: string) => (await c.prisma.familyAuthority.findFirstOrThrow({ where: { holderSub: holder, kind: { in: ['CO_GUARDIAN', 'PAYER'] } } })).id;

  it('is launch-locked: every route answers 403 until the gate is recorded', async () => {
    await c.prisma.flagGateEvidence.deleteMany({}); c.flags.invalidate();
    const a = await c.as('sub_mum');
    expect((await c.http().get(`${api}/overview`).set(a).expect(403)).body.code).toBe('FEATURE_DISABLED');
    expect((await c.http().post(`${api}/preflight`).set(a).send({ permission: 'PAY' }).expect(403)).body.code).toBe('FEATURE_DISABLED');
    expect((await c.http().get('/api/v1/ops/family-hub/pending-verification').set(await ops()).expect(403)).body.code).toBe('FEATURE_DISABLED');
  });

  it('overview: permitted appointments, documents, payments due and conflicts, per person, never a hidden one', async () => {
    await visit({ sub: 'sub_mum', inH: 24 });
    await visit({ sub: 'sub_mum', dependantId: 'dep_kid', inH: 24.5, deposit: true, status: 'HELD' });
    await visit({ sub: 'sub_other', dependantId: 'dep_hidden', inH: 24 });
    await doc('sub_mum', 'MUM-DOC'); await doc('sub_mum', 'KID-DOC', 'dep_kid'); await doc('sub_other', 'HIDDEN-DOC', 'dep_hidden');
    const a = await c.as('sub_mum');
    const o = (await c.http().get(`${api}/overview`).set(a).expect(200)).body;
    expect(o.people.map((p: any) => p.key).sort()).toEqual(['dep:dep_kid', 'self']);
    expect(o.items.filter((i: any) => i.kind === 'APPOINTMENT')).toHaveLength(2);
    expect(o.items.find((i: any) => i.kind === 'PAYMENT')).toMatchObject({ person: 'dep:dep_kid', amountMinor: 50_000, status: 'HELD' });
    expect(o.conflicts).toHaveLength(1);
    expect(o.totals).toMatchObject({ upcomingAppointments: 2, documents: 2, paymentsOutstanding: 1 });
    expect(JSON.stringify(o)).not.toMatch(/HIDDEN|hidden|sub_other/);
    const one = (await c.http().get(`${api}/overview?person=dep:dep_kid`).set(a).expect(200)).body;
    expect(one.items.every((i: any) => i.person === 'dep:dep_kid')).toBe(true);
    expect(one.activeSubject).toBe('dep:dep_kid');
  });

  it('T02: a person that exists but is not yours and one that does not exist answer the same 404 on every route', async () => {
    const a = await c.as('sub_mum');
    const real = await c.http().get(`${api}/overview?person=dep:dep_hidden`).set(a).expect(404);
    const fake = await c.http().get(`${api}/overview?person=dep:nobody`).set(a).expect(404);
    expect(real.body).toEqual(fake.body);
    const p1 = await c.http().post(`${api}/preflight`).set(a).send({ person: 'dep:dep_hidden', permission: 'VIEW' }).expect(404);
    const p2 = await c.http().post(`${api}/preflight`).set(a).send({ person: 'dep:nobody', permission: 'VIEW' }).expect(404);
    expect(p1.body).toEqual(p2.body);
    expect(p1.body.code).toBe('PERSON_NOT_AVAILABLE');
    await c.http().post(`${api}/dependants/dep_hidden/invitations`).set(a).send({ kind: 'PAYER', phone: phones.sub_aunt, permissions: ['PAY'], days: 10 }).expect(404);
    expect(await c.prisma.familyAuthority.count()).toBe(0);
  });

  it('active subject: with several people the preflight demands one, then names them', async () => {
    const a = await c.as('sub_mum');
    expect((await c.http().post(`${api}/preflight`).set(a).send({ permission: 'PAY' }).expect(400)).body.code).toBe('ACTIVE_SUBJECT_REQUIRED');
    const ok = (await c.http().post(`${api}/preflight`).set(a).send({ person: 'dep:dep_kid', permission: 'PAY' }).expect(200)).body;
    expect(ok.subject).toMatchObject({ key: 'dep:dep_kid', relation: 'GUARDIAN', label: { name: 'Synthetic Child' } });
    const alone = await c.as('sub_aunt'); // one person only: nothing to confuse
    expect((await c.http().post(`${api}/preflight`).set(alone).send({ permission: 'BOOK' }).expect(200)).body.subject.key).toBe('self');
  });

  it('an unverified primary guardian can view but cannot book, pay or share', async () => {
    await c.prisma.dependant.update({ where: { id: 'dep_kid' }, data: { evidence: null } });
    const a = await c.as('sub_mum');
    await c.http().post(`${api}/preflight`).set(a).send({ person: 'dep:dep_kid', permission: 'VIEW' }).expect(200);
    for (const permission of ['BOOK', 'PAY', 'RESHARE']) expect((await c.http().post(`${api}/preflight`).set(a).send({ person: 'dep:dep_kid', permission }).expect(403)).body.code).toBe('PERMISSION_NOT_GRANTED');
    expect((await invite('sub_mum', { kind: 'CO_GUARDIAN', phone: phones.sub_dad, permissions: ['VIEW'], days: 10 })).status).toBe(403);
  });

  describe('two guardians', () => {
    const second = async (permissions = ['VIEW', 'BOOK', 'PAY']) => {
      expect((await invite('sub_mum', { kind: 'CO_GUARDIAN', phone: phones.sub_dad, permissions, days: 30 })).status).toBe(201);
      const id = await authId('sub_dad');
      return id;
    };
    it('holds nothing until the invitee accepts AND Kiorly operations verify the evidence; then exactly the recorded permissions', async () => {
      const id = await second();
      const dad = await c.as('sub_dad');
      expect((await c.http().get(`${api}/overview?person=dep:dep_kid`).set(dad).expect(404)).body.code).toBe('PERSON_NOT_AVAILABLE');
      expect((await c.http().get(`${api}/overview`).set(dad).expect(200)).body.delegationRequests).toEqual([expect.objectContaining({ id, type: 'CO_GUARDIAN' })]);
      await c.http().post(`${api}/requests/${id}/respond`).set(dad).send({ accept: true }).expect(200);
      await c.http().get(`${api}/overview?person=dep:dep_kid`).set(dad).expect(404); // accepted but not verified: still nothing
      expect((await c.http().get('/api/v1/ops/family-hub/pending-verification').set(await ops()).expect(200)).body.map((x: any) => x.id)).toEqual([id]);
      await c.http().post(`/api/v1/ops/family-hub/authorities/${id}/verify`).set(await ops()).send({ evidenceRef: 'ev:synthetic-court-order' }).expect(200);
      const o = (await c.http().get(`${api}/overview?person=dep:dep_kid`).set(dad).expect(200)).body;
      expect(o.people[0]).toMatchObject({ relation: 'CO_GUARDIAN', permissions: ['VIEW', 'BOOK', 'PAY'] });
      await c.http().post(`${api}/preflight`).set(dad).send({ person: 'dep:dep_kid', permission: 'PAY' }).expect(200);
      expect((await c.http().post(`${api}/preflight`).set(dad).send({ person: 'dep:dep_kid', permission: 'RESHARE' }).expect(403)).body.code).toBe('PERMISSION_NOT_GRANTED');
      await c.http().get(`${api}/overview?person=dep:dep_kid`).set(await c.as('sub_mum')).expect(200); // the primary guardian is unaffected
    });
    it('the same answer whether or not the number has an account (no account discovery), and no row for an unknown number', async () => {
      const r = await invite('sub_mum', { kind: 'CO_GUARDIAN', phone: '+201999999999', permissions: ['VIEW'], days: 10 });
      expect(r.status).toBe(201); expect(r.body.status).toBe('INVITED');
      expect(await c.prisma.familyAuthority.count()).toBe(0);
    });
    it('a non-guardian second guardian cannot verify themselves (ops only) and a stranger cannot revoke', async () => {
      const id = await second();
      const dad = await c.as('sub_dad');
      await c.http().post(`${api}/requests/${id}/respond`).set(dad).send({ accept: true }).expect(200);
      await c.http().post(`/api/v1/ops/family-hub/authorities/${id}/verify`).set(dad).send({ evidenceRef: 'ev:self' }).expect(403);
      await c.http().delete(`${api}/authorities/${id}`).set(await c.as('sub_other')).expect(404);
    });
    it('revocation by the primary guardian takes effect on the very next request and a queued action then fails the recheck', async () => {
      const id = await second();
      const dad = await c.as('sub_dad');
      await c.http().post(`${api}/requests/${id}/respond`).set(dad).send({ accept: true }).expect(200);
      await c.http().post(`/api/v1/ops/family-hub/authorities/${id}/verify`).set(await ops()).send({ evidenceRef: 'ev:synthetic-court-order' }).expect(200);
      const open = (await c.http().post(`${api}/preflight`).set(dad).send({ person: 'dep:dep_kid', permission: 'VIEW' }).expect(200)).body;
      const queued = [{ id: 'q1', person: 'dep:dep_kid', permission: 'PAY', stamp: open.stamp }, { id: 'q2', person: 'self', permission: 'BOOK' }];
      expect((await c.http().post(`${api}/recheck`).set(dad).send({ actions: queued }).expect(200)).body.results.map((r: any) => r.allowed)).toEqual([true, true]); // unchanged authority: both queued actions are still allowed
      await c.http().delete(`${api}/authorities/${id}`).set(await c.as('sub_mum')).expect(200);
      const after = (await c.http().post(`${api}/recheck`).set(dad).send({ actions: [{ id: 'open-file', person: 'dep:dep_kid', permission: 'VIEW', stamp: open.stamp }, queued[1]] }).expect(200)).body;
      expect(after.results[0]).toMatchObject({ allowed: false, code: 'PERSON_NOT_AVAILABLE', clearCaches: true });
      expect(after.results[1]).toMatchObject({ allowed: true });
      expect(after.stampNow['dep:dep_kid']).toBeUndefined();
      await c.http().get(`${api}/overview?person=dep:dep_kid`).set(dad).expect(404);
    });
    it('an expired authority gives nothing without any job running', async () => {
      const id = await second();
      await c.prisma.familyAuthority.update({ where: { id }, data: { status: 'ACTIVE', verifiedAt: new Date(), expiresAt: new Date(Date.now() - 1000) } });
      await c.http().get(`${api}/overview?person=dep:dep_kid`).set(await c.as('sub_dad')).expect(404);
    });
  });

  describe('payer without clinical access', () => {
    it('can pay for the child and see the amount and status, nothing about the care itself', async () => {
      await visit({ sub: 'sub_mum', dependantId: 'dep_kid', inH: 30, deposit: true, status: 'HELD' });
      await doc('sub_mum', 'KID-DOC', 'dep_kid');
      expect((await invite('sub_mum', { kind: 'PAYER', phone: phones.sub_aunt, permissions: ['PAY'], days: 30 })).status).toBe(201);
      const id = await authId('sub_aunt');
      const aunt = await c.as('sub_aunt');
      await c.http().post(`${api}/requests/${id}/respond`).set(aunt).send({ accept: true }).expect(200);
      const o = (await c.http().get(`${api}/overview?person=dep:dep_kid`).set(aunt).expect(200)).body;
      expect(o.people[0]).toMatchObject({ relation: 'PAYER', permissions: ['PAY'] });
      expect(o.items.map((i: any) => i.kind)).toEqual(['PAYMENT']);
      expect(o.items[0]).toMatchObject({ amountMinor: 50_000, title: null, facilityRef: null });
      expect(JSON.stringify(o)).not.toMatch(/KID-DOC|clinic_a/);
      await c.http().post(`${api}/preflight`).set(aunt).send({ person: 'dep:dep_kid', permission: 'PAY' }).expect(200);
      for (const permission of ['VIEW', 'BOOK', 'RESHARE']) await c.http().post(`${api}/preflight`).set(aunt).send({ person: 'dep:dep_kid', permission }).expect(403);
    });
    it('a payer may only ever be PAY', async () => {
      expect((await invite('sub_mum', { kind: 'PAYER', phone: phones.sub_aunt, permissions: ['PAY', 'VIEW'], days: 30 })).status).toBe(400);
    });
    it('an adult asks someone to pay for them: PAY only on that account, and none of their dependants', async () => {
      await c.http().post(`${api}/payers`).set(await c.as('sub_mum')).send({ phone: phones.sub_aunt, days: 20 }).expect(201);
      const id = await authId('sub_aunt');
      const aunt = await c.as('sub_aunt');
      await c.http().post(`${api}/requests/${id}/respond`).set(aunt).send({ accept: true }).expect(200);
      const o = (await c.http().get(`${api}/overview`).set(aunt).expect(200)).body;
      expect(o.people.map((p: any) => p.key).sort()).toEqual([`pay:${id}`, 'self']);
    });
  });

  describe('minor age transition', () => {
    it('on the day of majority the guardian and the second guardian lose the person at once; the age is read, never cached', async () => {
      const id = await (async () => { await invite('sub_mum', { kind: 'CO_GUARDIAN', phone: phones.sub_dad, permissions: ['VIEW'], days: 300 }); return authId('sub_dad'); })();
      await c.prisma.familyAuthority.update({ where: { id }, data: { status: 'ACTIVE', verifiedAt: new Date() } });
      const mum = await c.as('sub_mum'), dad = await c.as('sub_dad');
      await c.http().get(`${api}/overview?person=dep:dep_kid`).set(mum).expect(200);
      await c.http().get(`${api}/overview?person=dep:dep_kid`).set(dad).expect(200);
      await c.prisma.dependant.update({ where: { id: 'dep_kid' }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await c.http().get(`${api}/overview?person=dep:dep_kid`).set(mum).expect(404);
      await c.http().get(`${api}/overview?person=dep:dep_kid`).set(dad).expect(404);
      expect((await c.http().get(`${api}/overview`).set(mum).expect(200)).body.people.map((p: any) => p.key)).toEqual(['self']);
    });
  });

  describe('delegation: separate view, book, pay and reshare', () => {
    beforeEach(async () => {
      await c.prisma.careFamilyGrant.create({ data: { id: 'kx_cf_fh1', ownerSub: 'sub_dad', memberSub: 'sub_mum', memberPhoneMasked: '+2010****02', scope: 'VIEW', scopes: ['VISITS'], status: 'ACTIVE', expiresAt: new Date(Date.now() + 10 * D) } });
      await visit({ sub: 'sub_dad', inH: 40 }); await doc('sub_dad', 'DAD-DOC');
    });
    it('view only by default, limited to the granted categories; never the owner\'s dependants', async () => {
      await c.prisma.dependant.create({ data: { id: 'dep_dadkid', guardianSub: 'sub_dad', nameEn: 'Dad Child', dateOfBirth: new Date(Date.now() - 3 * 365 * D), relationship: 'son', evidence: 'ev:y' } });
      const mum = await c.as('sub_mum');
      const o = (await c.http().get(`${api}/overview?person=grant:kx_cf_fh1`).set(mum).expect(200)).body;
      expect(o.items.map((i: any) => i.kind)).toEqual(['APPOINTMENT']); // the document is outside the VISITS scope
      expect(o.people[0]).toMatchObject({ relation: 'DELEGATE', permissions: ['VIEW'] });
      await c.http().get(`${api}/overview?person=dep:dep_dadkid`).set(mum).expect(404);
      for (const permission of ['BOOK', 'PAY', 'RESHARE']) await c.http().post(`${api}/preflight`).set(mum).send({ person: 'grant:kx_cf_fh1', permission }).expect(403);
    });
    it('the owner turns book, pay and reshare on one by one; each takes effect on the next request and a narrower choice makes an old stamp stale', async () => {
      const mum = await c.as('sub_mum'), dad = await c.as('sub_dad');
      expect((await c.http().put(`${api}/delegations/kx_cf_fh1/permissions`).set(mum).send({ permissions: ['BOOK'] }).expect(404)).body.code).toBe('GRANT_NOT_FOUND'); // the member cannot set their own
      await c.http().put(`${api}/delegations/kx_cf_fh1/permissions`).set(dad).send({ permissions: ['VIEW'] }).expect(400);
      await c.http().put(`${api}/delegations/kx_cf_fh1/permissions`).set(dad).send({ permissions: ['BOOK', 'PAY'] }).expect(200);
      const ok = (await c.http().post(`${api}/preflight`).set(mum).send({ person: 'grant:kx_cf_fh1', permission: 'BOOK' }).expect(200)).body;
      await c.http().post(`${api}/preflight`).set(mum).send({ person: 'grant:kx_cf_fh1', permission: 'PAY' }).expect(200);
      await c.http().post(`${api}/preflight`).set(mum).send({ person: 'grant:kx_cf_fh1', permission: 'RESHARE' }).expect(403);
      await c.http().put(`${api}/delegations/kx_cf_fh1/permissions`).set(dad).send({ permissions: ['PAY'] }).expect(200);
      expect((await c.http().post(`${api}/preflight`).set(mum).send({ person: 'grant:kx_cf_fh1', permission: 'PAY', stamp: ok.stamp }).expect(409)).body).toMatchObject({ code: 'AUTHORITY_CHANGED', clearCaches: true });
      await c.http().post(`${api}/preflight`).set(mum).send({ person: 'grant:kx_cf_fh1', permission: 'BOOK' }).expect(403);
    });
    it('revoking the delegation while the file is open: the next read is 404 and the recheck tells the client to clear its caches', async () => {
      const mum = await c.as('sub_mum');
      const open = (await c.http().post(`${api}/preflight`).set(mum).send({ person: 'grant:kx_cf_fh1', permission: 'VIEW' }).expect(200)).body;
      await c.http().delete('/api/v1/me/continuity/delegations/kx_cf_fh1').set(await c.as('sub_dad')); // the existing revoke route (flag may be off in this fixture)
      await c.prisma.careFamilyGrant.update({ where: { id: 'kx_cf_fh1' }, data: { status: 'REVOKED', revokedAt: new Date() } });
      const r = (await c.http().post(`${api}/recheck`).set(mum).send({ actions: [{ id: 'open-file', person: 'grant:kx_cf_fh1', permission: 'VIEW', stamp: open.stamp }] }).expect(200)).body;
      expect(r.results[0]).toMatchObject({ allowed: false, code: 'PERSON_NOT_AVAILABLE', clearCaches: true });
      await c.http().get(`${api}/overview?person=grant:kx_cf_fh1`).set(mum).expect(404);
    });
    it('an expired delegation gives nothing', async () => {
      await c.prisma.careFamilyGrant.update({ where: { id: 'kx_cf_fh1' }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await c.http().get(`${api}/overview?person=grant:kx_cf_fh1`).set(await c.as('sub_mum')).expect(404);
    });
  });

  it('every decision is in the audit history, denials included, and the stranger\'s attempt is recorded against the stranger', async () => {
    const mum = await c.as('sub_mum');
    await c.http().post(`${api}/preflight`).set(mum).send({ person: 'dep:dep_hidden', permission: 'PAY' }).expect(404);
    await c.http().post(`${api}/preflight`).set(mum).send({ person: 'dep:dep_kid', permission: 'PAY' }).expect(200);
    const ev = await c.prisma.recordAccessEvent.findMany({ where: { actorSub: 'sub_mum', action: { startsWith: 'FAMILY_HUB_' } }, orderBy: { at: 'asc' } });
    expect(ev.map((e) => e.outcome)).toEqual(['DENIED', 'ALLOWED']);
    expect(ev[0].ownerSub).toBe('sub_mum'); // the hidden child's owner is never written into the stranger's trail
    expect(await c.prisma.recordAccessEvent.count({ where: { ownerSub: 'sub_other' } })).toBe(0);
  });
});
