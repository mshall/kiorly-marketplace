import { PassportV2HubService } from '@kiorly/platform/passport-v2-g1/hub/hub.service';
import { createCtx, TestCtx } from './harness';

/** PASSPORT_NETWORK_02 V2 g1 s21 on a real database. Synthetic references only. Delivery is to the test sink. */
describe('passport v2 g1: Messaging Hub events', () => {
  let c: TestCtx; let hub: PassportV2HubService;
  const SA = () => c.as('sub_admin_a', { roles: ['super_admin'] });
  const OPS = () => c.as('sub_ops', { roles: ['ops_admin'] });
  const base = '/api/v1/admin/passport-v2/hub';
  const p = (o: Record<string, unknown> = {}) => ({ orgRef: 'org_a', recipientRef: 'sub_p1', entityRef: 'ent_1', revision: 1, ...o });
  beforeAll(async () => { process.env.PASSPORT_V2_HUB_ENABLED = 'true'; c = await createCtx(); hub = c.get(PassportV2HubService); }, 120_000);
  afterAll(async () => { delete process.env.PASSPORT_V2_HUB_ENABLED; await c.close(); });
  beforeEach(async () => { process.env.PASSPORT_V2_HUB_ENABLED = 'true'; await c.prisma.passportV2HubDelivery.deleteMany(); await c.prisma.passportV2HubEvent.deleteMany(); await c.prisma.notificationPreference.deleteMany({ where: { sub: { startsWith: 'sub_p' } } }); });

  it('is closed when the switch is off and open to ops for reads and super admin for writes', async () => {
    delete process.env.PASSPORT_V2_HUB_ENABLED;
    expect((await c.http().get(`${base}/events`).set(await OPS()).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED' });
    process.env.PASSPORT_V2_HUB_ENABLED = 'true';
    await c.http().get(`${base}/contracts`).set(await OPS()).expect(200).expect((r) => expect(r.body.events).toHaveLength(13));
    await c.http().post(`${base}/publish`).set(await OPS()).send({ type: 'passport.activated', producer: 'PASSPORT', payload: p() }).expect(403);
    await c.http().get(`${base}/events`).expect(401);
  });
  it('dedupes concurrent duplicate publications across products into one row and one delivery', async () => {
    const rs = await Promise.all([1, 2, 3, 4, 5].map((i) => hub.publish(i % 2 ? 'LAB' : 'RADIOLOGY', i % 2 ? 'result.released' : 'LabResultReleased', p({ resultRef: 'r1' }))));
    expect(rs.filter((r) => r.status === 'ACCEPTED')).toHaveLength(1); expect(rs.filter((r) => r.status === 'DUPLICATE')).toHaveLength(4);
    expect(await c.prisma.passportV2HubEvent.count()).toBe(1);
    await hub.run(); await hub.run();
    expect(await c.prisma.passportV2HubDelivery.count({ where: { outcome: 'SENT_TO_SINK' } })).toBe(1);
    expect((await c.prisma.passportV2HubEvent.findFirstOrThrow()).status).toBe('DELIVERED');
  });
  it('two workers racing for the same due row deliver once (atomic lease)', async () => {
    await hub.publish('CLINIC', 'followup.due', p({ dueOn: '2026-12-25' }));
    const [a, b] = await Promise.all([hub.run(), hub.run()]);
    expect(a.DELIVERED + b.DELIVERED).toBe(1); expect(await c.prisma.passportV2HubDelivery.count()).toBe(1);
  });
  it('out-of-order correction: stale ignored, newer supersedes pending older', async () => {
    const r1 = await hub.publish('CLINIC', 'appointment.confirmed', p({ startsAt: '2026-12-20T10:00:00Z', revision: 1 }));
    const r3 = await hub.publish('CLINIC', 'appointment.confirmed', p({ startsAt: '2026-12-21T10:00:00Z', revision: 3 }));
    const r2 = await hub.publish('CLINIC', 'appointment.confirmed', p({ startsAt: '2026-12-20T12:00:00Z', revision: 2 }));
    expect(r3.status).toBe('ACCEPTED_SUPERSEDING'); expect(r2.status).toBe('STALE_IGNORED');
    expect((await c.prisma.passportV2HubEvent.findUniqueOrThrow({ where: { id: (r1 as { id: string }).id } })).status).toBe('SUPERSEDED');
    await hub.run(); expect(await c.prisma.passportV2HubDelivery.count()).toBe(1);
  });
  it('consent is rechecked at delivery: refusing reminders after publish suppresses; marketing without consent never sends', async () => {
    const e = await hub.publish('CLINIC', 'document.available', p({ recipientRef: 'sub_pc1', documentRef: 'd1' })); await c.prisma.consentRecord.create({ data: { sub: 'sub_pc1', purpose: 'REMINDERS', granted: false } });
    await hub.run(); const row = await c.prisma.passportV2HubEvent.findUniqueOrThrow({ where: { id: (e as { id: string }).id } }); expect([row.status, row.reason]).toEqual(['SUPPRESSED', 'CONSENT_REVOKED']);
    await hub.publish('MARKETPLACE', 'marketplace.invitation.available', p({ recipientRef: 'sub_p2', invitationRef: 'i1' })); await hub.run();
    expect((await c.prisma.passportV2HubEvent.findFirstOrThrow({ where: { type: 'marketplace.invitation.available' } })).reason).toBe('NO_CONSENT_FOR_CLASS');
    expect(await c.prisma.passportV2HubDelivery.count()).toBe(0);
  });
  it('a recipient who switched every channel off is suppressed', async () => {
    await c.prisma.notificationPreference.create({ data: { sub: 'sub_p3', channel: 'SMS', enabled: false } });
    await hub.publish('CLINIC', 'followup.due', p({ recipientRef: 'sub_p3', dueOn: '2026-12-25' })); await hub.run();
    expect((await c.prisma.passportV2HubEvent.findFirstOrThrow()).reason).toBe('RECIPIENT_REVOKED');
  });
  it('payload with contact or clinical keys is refused at the HTTP boundary and nothing is stored', async () => {
    await c.http().post(`${base}/publish`).set(await SA()).send({ type: 'result.released', producer: 'LAB', payload: p({ resultRef: 'r1', phone: '+201000000001' }) }).expect(400);
    expect(await c.prisma.passportV2HubEvent.count()).toBe(0);
  });
  it('dead letter: review requires a super admin, replay re-queues the same row, discard is final; listings and cost are readable by ops', async () => {
    const e = await hub.publish('KIORLY_PAY', 'payment.received', p({ paymentRef: 'pay1' })); const id = (e as { id: string }).id;
    await c.prisma.passportV2HubEvent.update({ where: { id }, data: { status: 'DEAD_LETTER', reason: 'RETRIES_EXHAUSTED', attempts: 5 } });
    await c.http().get(`${base}/dead-letters`).set(await OPS()).expect(200).expect((r) => expect(r.body.items.map((i: { id: string }) => i.id)).toEqual([id]));
    await c.http().post(`${base}/dead-letters/${id}/review`).set(await OPS()).send({ action: 'REPLAY' }).expect(403);
    await c.http().post(`${base}/dead-letters/${id}/review`).set(await SA()).send({ action: 'REPLAY' }).expect(200).expect((r) => expect(r.body.status).toBe('PENDING'));
    await c.http().post(`${base}/run`).set(await SA()).expect(200);
    const row = await c.prisma.passportV2HubEvent.findUniqueOrThrow({ where: { id } }); expect([row.status, row.reviewAction, row.reviewBy]).toEqual(['DELIVERED', 'REPLAY', 'sub_admin_a']);
    await c.http().get(`${base}/cost`).set(await OPS()).expect(200).expect((r) => expect(r.body.items[0]).toMatchObject({ costCentre: 'KIORLY_PAY/org_a/payment.received', deliveries: 1, basis: 'NOTIONAL_TEST_SINK' }));
    await c.http().post(`${base}/dead-letters/${id}/review`).set(await SA()).send({ action: 'DISCARD' }).expect(404);
  });
});
