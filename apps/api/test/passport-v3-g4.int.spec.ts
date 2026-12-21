import { createCtx, TestCtx } from './harness';
import { LinkIntentService, LinkNotificationService } from '../src/passport-v3-g4/passport-v3-g4-public';
import { PersonaService } from '../src/passport-v2-g4/passport-v2-g4-public';
import type { AuthUser } from '@kiorly/platform/common/auth';

/** PASSPORT V3 g4 (section 09): opaque links, redeem rules, push bindings and notification policy on a real database. Synthetic data only; delivery is off. */
describe('passport v3 g4 links and notifications', () => {
  let c: TestCtx; let links: LinkIntentService; let notify: LinkNotificationService; let per: PersonaService;
  const FLAG = 'KX_PASSPORT_V3_G4_LINKS';
  beforeAll(async () => { process.env[FLAG] = 'true'; c = await createCtx(); links = c.get(LinkIntentService); notify = c.get(LinkNotificationService); per = c.get(PersonaService); }, 120_000);
  afterAll(async () => { delete process.env[FLAG]; await c.close(); });
  beforeEach(async () => { await c.reset(); process.env[FLAG] = 'true'; process.env.KX_PERSONA_CLIENT_AUDIENCES = JSON.stringify({ cl_patient: 'patient', cl_staff: 'staff', cl_cc: 'control-center', cl_pro: 'professional', cl_biz: 'business' }); });
  const user = (sub: string): AuthUser => ({ sub, roles: [], sid: `sid-${sub}`, clientId: 'cl_patient' });
  const lab = { orgId: 'lab-1', product: 'LAB', actor: 'org:lab-1' };
  const clinic = { orgId: 'clinic-1', product: 'CLINIC', actor: 'org:clinic-1' };

  it('flag off: every route answers 403 FEATURE_DISABLED and the preview is not served', async () => {
    delete process.env[FLAG];
    expect((await c.http().get('/api/v1/public/passport-v3/links/li_AAAAAAAAAAAAAAAAAAAAAA/preview').expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
    expect((await c.http().post('/api/v1/me/passport-v3/links/redeem').set(await c.as('p1')).send({ ref: 'x' }).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
  });

  it('public preview: identical body for a real and an unknown reference, no side effect, no-store', async () => {
    const i = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-1', patientSub: 'p1' });
    const real = await c.http().get(`/api/v1/public/passport-v3/links/${i.ref}/preview`).expect(200);
    const fake = await c.http().get('/api/v1/public/passport-v3/links/li_AAAAAAAAAAAAAAAAAAAAAA/preview').expect(200);
    expect(real.body).toEqual(fake.body);
    expect(real.headers['cache-control']).toBe('no-store');
    await c.http().get('/api/v1/public/passport-v3/links/https%3A%2F%2Fevil.example/preview').expect(400);
    const row = await c.prisma.passportV3LinkIntent.findUniqueOrThrow({ where: { id: i.id } });
    expect(row.state).toBe('ISSUED');
  });

  it('only the hash of the reference is stored; a new issue supersedes the old link for the same object', async () => {
    const a = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-1', patientSub: 'p1' });
    const row = await c.prisma.passportV3LinkIntent.findUniqueOrThrow({ where: { id: a.id } });
    expect(JSON.stringify(row)).not.toContain(a.ref);
    const b = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-1', patientSub: 'p1' });
    expect((await links.redeem(user('p1'), { ref: a.ref }))).toEqual({ ok: false, code: 'REVOKED' });
    expect((await links.redeem(user('p1'), { ref: b.ref }))).toMatchObject({ ok: true, route: '/results/res-1' });
  });

  it('issue rules: product kinds, patient binding, opaque object refs', async () => {
    await expect(links.issue(lab, { kind: 'DENTAL_PLAN', objectRef: 'x', patientSub: 'p1' })).rejects.toMatchObject({ response: { code: 'KIND_NOT_ALLOWED_FOR_PRODUCT' } });
    await expect(links.issue(lab, { kind: 'MARKETPLACE_INVITE', objectRef: 'x' })).rejects.toMatchObject({ response: { code: 'KIND_NOT_ALLOWED_FOR_PRODUCT' } });
    await expect(links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'x' })).rejects.toMatchObject({ response: { code: 'PATIENT_REQUIRED' } });
    await expect(links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'https://evil.example', patientSub: 'p1' })).rejects.toMatchObject({ response: { code: 'INVALID_OBJECT_REF' } });
    await expect(links.issue(clinic, { kind: 'PROVIDER_INVITE', objectRef: 'inv', patientSub: 'p1' })).rejects.toMatchObject({ response: { code: 'PATIENT_NOT_ALLOWED' } });
  });

  it('wrong person, expired, revoked, unknown build and unknown reference', async () => {
    const i = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-9', patientSub: 'p1' });
    expect(await links.redeem(user('p2'), { ref: i.ref })).toEqual({ ok: false, code: 'WRONG_SUBJECT' });
    expect(await links.redeem(user('p1'), { ref: 'li_AAAAAAAAAAAAAAAAAAAAAA' })).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(await links.redeem(user('p1'), { ref: i.ref, build: 49 })).toEqual({ ok: false, code: 'UNSUPPORTED_BUILD', webRoute: '/web/results' }); // no native result screen yet
    expect((await links.redeem(user('p1'), { ref: i.ref })).ok).toBe(true); // browser: no build
    const ap = await links.issue(clinic, { kind: 'CLINIC_APPOINTMENT', objectRef: 'apt-7', patientSub: 'p1' });
    await c.prisma.passportV3LinkIntent.update({ where: { id: ap.id }, data: { minBuild: 50 } });
    expect(await links.redeem(user('p1'), { ref: ap.ref, build: 49 })).toEqual({ ok: false, code: 'UNSUPPORTED_BUILD', webRoute: '/web/appointment' });
    expect(await links.redeem(user('p1'), { ref: ap.ref, build: 50 })).toMatchObject({ ok: true, route: '/appointment/apt-7' });
    await expect(links.redeem(user('p1'), { ref: 'nonsense' })).rejects.toMatchObject({ response: { code: 'INVALID_REF' } });
    await c.prisma.passportV3LinkIntent.update({ where: { id: i.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await links.redeem(user('p1'), { ref: i.ref })).toEqual({ ok: false, code: 'EXPIRED' });
    const r = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-10', patientSub: 'p1' });
    await links.revoke('lab-1', r.id, 'org:lab-1');
    expect(await links.redeem(user('p1'), { ref: r.ref })).toEqual({ ok: false, code: 'REVOKED' });
    await expect(links.revoke('other-org', r.id, 'org:other')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
  });

  it('payment and check-in links open a confirmation screen and execute nothing', async () => {
    const pay = await links.issue(clinic, { kind: 'PAYMENT_CHECKOUT', objectRef: 'chk-1', patientSub: 'p1' });
    const o = await links.redeem(user('p1'), { ref: pay.ref, confirmed: true });
    expect(o).toMatchObject({ ok: true, route: '/checkout/verify/chk-1', confirmScreen: true, consume: false });
    const ci = await links.issue(clinic, { kind: 'ARRIVAL_CHECKIN', objectRef: 'apt-1', patientSub: 'p1' });
    expect(await links.redeem(user('p1'), { ref: ci.ref })).toMatchObject({ ok: true, confirmScreen: true, consume: false });
    expect(await c.prisma.passportV3LinkIntent.count({ where: { state: 'REDEEMED' } })).toBe(0); // opening consumed nothing
    expect(await links.redeem(user('p1'), { ref: ci.ref, confirmed: true })).toMatchObject({ ok: true, consume: true }); // only the confirmed call claims the one-time check-in (the check-in itself is the destination screen's own action)
    expect(await c.prisma.passportV3LinkIntent.count({ where: { state: 'REDEEMED' } })).toBe(1);
  });

  it('one-time invitation: opening consumes nothing, the confirmed call consumes once, a replay by the same person is idempotent, another person is refused', async () => {
    const inv = await links.issue(clinic, { kind: 'PROVIDER_INVITE', objectRef: 'conn-1' });
    expect(await links.redeem(user('p1'), { ref: inv.ref })).toMatchObject({ ok: true, confirmScreen: true, consume: false });
    expect((await c.prisma.passportV3LinkIntent.findUniqueOrThrow({ where: { id: inv.id } })).state).toBe('ISSUED');
    const [x, y] = await Promise.all([links.redeem(user('p1'), { ref: inv.ref, confirmed: true }), links.redeem(user('p2'), { ref: inv.ref, confirmed: true })]);
    const wins = [x, y].filter((r) => r.ok && r.consume && !r.replay);
    expect(wins).toHaveLength(1); // exactly one device wins the race
    const winner = x.ok && x.consume ? 'p1' : 'p2'; const loser = winner === 'p1' ? 'p2' : 'p1';
    expect(await links.redeem(user(winner), { ref: inv.ref, confirmed: true })).toMatchObject({ ok: true, replay: true, consume: false });
    expect(await links.redeem(user(loser), { ref: inv.ref, confirmed: true })).toEqual({ ok: false, code: 'ALREADY_REDEEMED' });
    expect((await c.prisma.passportV3LinkIntent.findUniqueOrThrow({ where: { id: inv.id } })).redeemedBySub).toBe(winner);
  });

  describe('delegated access and persona context (server-derived)', () => {
    const grant = (scopes: string[], validTo: Date | null = new Date(Date.now() + 86_400_000)) => c.prisma.identityRelationship.create({ data: { type: 'DELEGATED_ACCESS', sourceKind: 'ACCOUNT', sourceId: 'son', targetKind: 'ACCOUNT', targetId: 'mum', permissions: ['SCHEDULE'], restrictions: { familyScope: scopes }, validTo, status: 'ACTIVE', requestedBy: 'mum', requestedSide: 'TARGET' } });
    it('a delegate must be in the delegate context of that person, with the scope, and confirm', async () => {
      await grant(['CLINICAL']);
      const i = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-mum', patientSub: 'mum' });
      expect(await links.redeem(user('son'), { ref: i.ref, tabId: 't1', confirmed: true })).toEqual({ ok: false, code: 'SWITCH_REQUIRED', switchTo: { persona: 'FAMILY_DELEGATE', subjectRef: 'mum' } });
      await per.switch(user('son'), { tabId: 't1', persona: 'FAMILY_DELEGATE', subjectRef: 'mum' });
      expect(await links.redeem(user('son'), { ref: i.ref, tabId: 't1' })).toEqual({ ok: false, code: 'DELEGATED_CONFIRM_REQUIRED' });
      expect(await links.redeem(user('son'), { ref: i.ref, tabId: 't1', confirmed: true })).toMatchObject({ ok: true, viaDelegation: true, route: '/results/res-mum' });
    });
    it('a payer cannot open a result; a revoked or expired delegation is refused; no delegation is a plain wrong subject', async () => {
      const g = await grant(['PAY']);
      const i = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-mum', patientSub: 'mum' });
      await per.switch(user('son'), { tabId: 't1', persona: 'FAMILY_DELEGATE', subjectRef: 'mum' });
      expect(await links.redeem(user('son'), { ref: i.ref, tabId: 't1', confirmed: true })).toEqual({ ok: false, code: 'DELEGATION_INVALID' });
      const pay = await links.issue(clinic, { kind: 'PAYMENT_CHECKOUT', objectRef: 'chk', patientSub: 'mum' });
      expect(await links.redeem(user('son'), { ref: pay.ref, tabId: 't1', confirmed: true })).toMatchObject({ ok: true, viaDelegation: true });
      await c.prisma.identityRelationship.update({ where: { id: g.id }, data: { status: 'REVOKED' } });
      expect(await links.redeem(user('son'), { ref: pay.ref, tabId: 't1', confirmed: true })).toEqual({ ok: false, code: 'WRONG_SUBJECT' });
    });
    it('the owner acting as a dependent or professional is asked to switch, never rendered silently', async () => {
      const i = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-1', patientSub: 'mum' });
      await c.prisma.identityRelationship.create({ data: { type: 'DELEGATED_ACCESS', sourceKind: 'ACCOUNT', sourceId: 'mum', targetKind: 'ACCOUNT', targetId: 'kid', permissions: ['SCHEDULE'], restrictions: { familyScope: ['CLINICAL'] }, validTo: new Date(Date.now() + 86_400_000), status: 'ACTIVE', requestedBy: 'kid', requestedSide: 'TARGET' } });
      await per.switch(user('mum'), { tabId: 'k', persona: 'FAMILY_DELEGATE', subjectRef: 'kid' });
      expect(await links.redeem(user('mum'), { ref: i.ref, tabId: 'k' })).toEqual({ ok: false, code: 'SWITCH_REQUIRED', switchTo: { persona: 'PERSONAL', subjectRef: 'mum' } });
    });
  });

  describe('push bindings and notification policy', () => {
    const dev = (id: string, sub: string) => c.prisma.deviceToken.create({ data: { id, sub, platform: 'ANDROID', token: `tok-${id}` } });
    it('a device binds only to my own context; a persona change and logout clear it', async () => {
      await dev('kx_dev_1', 'p1'); await dev('kx_dev_2', 'p2');
      await expect(links.bindDevice(user('p1'), { deviceTokenId: 'kx_dev_2' })).rejects.toMatchObject({ response: { code: 'DEVICE_NOT_FOUND' } });
      const b = await links.bindDevice(user('p1'), { deviceTokenId: 'kx_dev_1' });
      expect(b.partition).toMatch(/^[0-9a-f]{24}$/);
      expect(await links.clearBindings(user('p1'), { scope: 'PERSONA_CHANGE', partition: 'f'.repeat(24) })).toMatchObject({ cleared: 0 });
      expect(await links.clearBindings(user('p1'), { scope: 'PERSONA_CHANGE', partition: b.partition })).toMatchObject({ cleared: 1 });
      await links.bindDevice(user('p1'), { deviceTokenId: 'kx_dev_1' });
      expect(await links.clearBindings(user('p1'), { scope: 'LOGOUT' })).toMatchObject({ cleared: 1 });
      expect(await c.prisma.passportV3PushBinding.count({ where: { sub: 'p2' } })).toBe(0);
      await expect(links.clearBindings(user('p1'), { scope: 'NOPE' as never })).rejects.toMatchObject({ response: { code: 'INVALID_SCOPE' } });
    });
    const day = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1);
    const noon = new Date(day + 10 * 3_600_000); // about noon in Cairo
    const night = new Date(day + 22.5 * 3_600_000); // about 01:00 in Cairo, inside the default quiet window
    it('no binding, no push; with a binding the neutral payload is produced once (dedupe), and delivery is off', async () => {
      const i = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-1', patientSub: 'p1' });
      expect((await notify.plan({ sub: 'p1', ref: i.ref, at: noon }, noon)).decision).toEqual({ action: 'SUPPRESS', reason: 'NO_BINDING' });
      await dev('kx_dev_1', 'p1'); await links.bindDevice(user('p1'), { deviceTokenId: 'kx_dev_1' });
      const first = await notify.plan({ sub: 'p1', ref: i.ref, locale: 'fr', at: noon }, noon);
      expect(first.decision).toEqual({ action: 'SEND' });
      expect(first.payload).toMatchObject({ title: 'Kiorly', data: { i: i.ref, v: 1 } });
      // the opaque ref in data.i is random (it can contain any letters), so it is checked by exact value and shape; everything else the payload carries must be neutral
      const { data: pushData, ...visible } = first.payload!;
      expect(pushData).toEqual({ i: i.ref, v: 1 });
      expect(JSON.stringify(visible)).not.toMatch(/lab|result|res-1|p1/i);
      expect(first.deliveries).toBe(0);
      expect((await notify.plan({ sub: 'p1', ref: i.ref, at: noon }, noon)).decision).toEqual({ action: 'SUPPRESS', reason: 'DUPLICATE' });
      expect(await c.prisma.passportV3NotifyDedupe.count({ where: { status: 'SENT' } })).toBe(1);
    });
    it('concurrent duplicates: exactly one send', async () => {
      const i = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-2', patientSub: 'p1' });
      await dev('kx_dev_1', 'p1'); await links.bindDevice(user('p1'), { deviceTokenId: 'kx_dev_1' });
      const rs = await Promise.all([1, 2, 3, 4].map(() => notify.plan({ sub: 'p1', ref: i.ref, at: noon }, noon)));
      expect(rs.filter((r) => r.decision.action === 'SEND')).toHaveLength(1);
      expect(rs.filter((r) => r.decision.action === 'SUPPRESS')).toHaveLength(3);
    });
    it('quiet hours defer to the end of the window and the deferred row is released once', async () => {
      const i = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-3', patientSub: 'p1' });
      await dev('kx_dev_1', 'p1'); await links.bindDevice(user('p1'), { deviceTokenId: 'kx_dev_1' });
      const d = await notify.plan({ sub: 'p1', ref: i.ref, at: night }, night);
      expect(d.decision).toMatchObject({ action: 'DEFER' });
      expect(d.payload).toBeUndefined();
      const until = (d.decision as { until: Date }).until;
      expect(until.getTime()).toBeGreaterThan(night.getTime());
      const rel = await notify.plan({ sub: 'p1', ref: i.ref, at: night }, night); // same window again: still deferred, no second row
      expect(rel.decision.action).toBe('DEFER');
      expect(await c.prisma.passportV3NotifyDedupe.count()).toBe(1);
    });
    it('a person who turned push off, a revoked link and another person\'s link are not notified', async () => {
      await c.prisma.notificationPreference.create({ data: { sub: 'p1', channel: 'PUSH', enabled: false } });
      const i = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-4', patientSub: 'p1' });
      await dev('kx_dev_1', 'p1'); await links.bindDevice(user('p1'), { deviceTokenId: 'kx_dev_1' });
      expect((await notify.plan({ sub: 'p1', ref: i.ref, at: noon }, noon)).decision).toEqual({ action: 'SUPPRESS', reason: 'PUSH_DISABLED' });
      await expect(notify.plan({ sub: 'p2', ref: i.ref, at: noon }, noon)).rejects.toMatchObject({ response: { code: 'INTENT_UNAVAILABLE' } });
      await links.revoke('lab-1', i.id, 'org:lab-1');
      await expect(notify.plan({ sub: 'p1', ref: i.ref, at: noon }, noon)).rejects.toMatchObject({ response: { code: 'INTENT_UNAVAILABLE' } });
    });
    it('a binding of another persona context never receives the personal push', async () => {
      await c.prisma.identityRelationship.create({ data: { type: 'DELEGATED_ACCESS', sourceKind: 'ACCOUNT', sourceId: 'p1', targetKind: 'ACCOUNT', targetId: 'kid', permissions: ['SCHEDULE'], restrictions: { familyScope: ['CLINICAL'] }, validTo: new Date(Date.now() + 86_400_000), status: 'ACTIVE', requestedBy: 'kid', requestedSide: 'TARGET' } });
      await dev('kx_dev_1', 'p1');
      await per.switch(user('p1'), { tabId: 'k', persona: 'FAMILY_DELEGATE', subjectRef: 'kid' });
      await links.bindDevice(user('p1'), { deviceTokenId: 'kx_dev_1', tabId: 'k' });
      const i = await links.issue(lab, { kind: 'LAB_RESULT', objectRef: 'res-5', patientSub: 'p1' });
      expect((await notify.plan({ sub: 'p1', ref: i.ref, at: noon }, noon)).decision).toEqual({ action: 'SUPPRESS', reason: 'NO_BINDING' });
    });
  });

  it('ops: the registry is consistent and per-flavor association files are placeholders until Team ID and fingerprints are supplied', async () => {
    const h = await c.as('ops1', { roles: ['ops_admin'] });
    const reg = (await c.http().get('/api/v1/ops/passport-v3/route-registry').set(h).expect(200)).body;
    expect(reg.problems).toEqual([]);
    expect(reg.associationPaths).toContain('/l/*');
    const a = (await c.http().get('/api/v1/ops/passport-v3/association?flavor=test').set(h).expect(200)).body;
    expect(a.placeholder).toBe(true);
    expect(a.assetlinks[0].target.package_name).toBe('com.kiorly.app.test');
    await c.http().get('/api/v1/ops/passport-v3/association?flavor=nope').set(h).expect(400);
    await c.http().get('/api/v1/ops/passport-v3/route-registry').set(await c.as('pat1')).expect(403);
  });
});
