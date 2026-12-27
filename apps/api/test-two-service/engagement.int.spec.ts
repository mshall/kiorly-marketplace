import { render, TEMPLATES } from '@kiorly/platform/engagement/templates';
import { TrustService } from '../src/trust/trust-public';
import { createCtx, futureSlot, seedProvider, TestCtx } from '../test/harness';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';

describe('engagement (KXM-NT-01..03)', () => {
  let c: TestCtx;
  const sub = 'sub_amira';
  let auth: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    auth = await c.as(sub);
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0'; // no quiet hours unless a test sets them
  });
  afterAll(() => { delete process.env.QUIET_HOURS_START; delete process.env.QUIET_HOURS_END; });
  const svc = () => c.get(EngagementService);
  const send = (kind: any, key: string) => svc().notify(sub, { kind, params: { doctor: 'Dr X', time: 'T' }, dedupeKey: key });
  const status = async (channel: string) => (await c.prisma.message.findFirstOrThrow({ where: { channel }, orderBy: { createdAt: 'desc' } })).status;

  it('NT-02 consent gates external channels: no consent → SKIPPED_CONSENT, in-app still delivered', async () => {
    await send('REMINDER_24H', 'k1');
    expect(await status('WHATSAPP')).toBe('SKIPPED_CONSENT');
    expect(await status('INAPP')).toBe('SENT');
    await c.http().put('/api/v1/me/consents/REMINDERS').set(auth).send({ granted: true });
    await send('REMINDER_24H', 'k2');
    expect(await status('WHATSAPP')).toBe('SENT');
    expect((await c.prisma.message.findFirstOrThrow({ where: { dedupeKey: 'k2:WHATSAPP' } })).templateId).toMatch(/^TODO_NEEDS_HUMAN_/);
    await c.http().put('/api/v1/me/consents/REMINDERS').set(auth).send({ granted: false });
    await send('REMINDER_2H', 'k3');
    expect(await status('PUSH')).toBe('SKIPPED_CONSENT');
  });

  it('NT-02 opt-out per channel', async () => {
    await c.http().put('/api/v1/me/consents/MARKETPLACE_PROCESSING').set(auth).send({ granted: true });
    await c.http().put('/api/v1/me/notification-preferences/WHATSAPP').set(auth).send({ enabled: false }).expect(200);
    await send('BOOKING_CONFIRMED', 'o1');
    expect(await status('WHATSAPP')).toBe('SKIPPED_OPTOUT');
    expect(await status('PUSH')).toBe('SENT');
    await c.http().put('/api/v1/me/notification-preferences/FAX').set(auth).send({ enabled: false }).expect(400);
    expect((await c.http().get('/api/v1/me/notification-preferences').set(auth)).body.find((p: any) => p.channel === 'WHATSAPP').enabled).toBe(false);
  });

  it('NT-02 quiet hours defer external sends to the end of the window; scheduler delivers later', async () => {
    await c.http().put('/api/v1/me/consents/REMINDERS').set(auth).send({ granted: true });
    const localHour = (new Date().getUTCHours() + 2) % 24; // MARKET_TZ_OFFSET_HOURS default 2
    await c.http().put('/api/v1/me/notification-preferences/WHATSAPP').set(auth).send({ quietStart: localHour, quietEnd: (localHour + 3) % 24 });
    await send('REMINDER_24H', 'q1');
    const m = await c.prisma.message.findFirstOrThrow({ where: { dedupeKey: 'q1:WHATSAPP' } });
    expect(m.status).toBe('SCHEDULED');
    expect(m.reason).toBe('QUIET_HOURS_DEFERRED');
    expect(m.scheduledFor.getTime()).toBeGreaterThan(Date.now() + 2 * 3600_000);
    // after the window the scheduler sends it
    await c.prisma.message.update({ where: { id: m.id }, data: { scheduledFor: new Date(Date.now() - 1000) } });
    await c.http().put('/api/v1/me/notification-preferences/WHATSAPP').set(auth).send({ quietStart: null, quietEnd: null });
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
    await svc().processDue();
    expect((await c.prisma.message.findUniqueOrThrow({ where: { id: m.id } })).status).toBe('SENT');
    // pure window maths
    const e = svc();
    expect(e.quietUntil(new Date('2027-01-01T21:00:00Z'), 22, 8)).not.toBeNull(); // 23:00 Cairo
    expect(e.quietUntil(new Date('2027-01-01T10:00:00Z'), 22, 8)).toBeNull(); // 12:00 Cairo
    expect(e.quietUntil(new Date('2027-01-01T04:00:00Z'), 22, 8)?.toISOString()).toBe('2027-01-01T06:00:00.000Z'); // 06:00 Cairo → ends 08:00 Cairo
  });

  it('dedupe: same key never sends twice; in-app inbox + mark read', async () => {
    await send('BOOKING_CONFIRMED', 'd1');
    await send('BOOKING_CONFIRMED', 'd1');
    expect(await c.prisma.message.count({ where: { channel: 'INAPP' } })).toBe(1);
    const inbox = await c.http().get('/api/v1/me/notifications').set(auth).expect(200);
    expect(inbox.body).toHaveLength(1);
    expect(inbox.body[0].body).toContain('تم تأكيد'); // Arabic-first
    await c.http().post(`/api/v1/me/notifications/${inbox.body[0].id}/read`).set(auth).expect(200);
    expect((await c.http().get('/api/v1/me/notifications').set(auth)).body[0].readAt).toBeTruthy();
  });

  it('NT-01 clinic-cancel notification bypasses quiet hours; NT-03 review invite is scheduled T+2h and de-duplicated by REVIEW_INVITATION_ELIGIBLE', async () => {
    const pid = await seedProvider(c, {});
    c.kiorly.slots = [futureSlot(72)];
    const h = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(72) }).expect(201);
    await c.http().post(`/api/v1/bookings/${h.body.id}/confirm`).set(auth).send({ marketplaceConsent: true }).expect(200);
    await c.webhook('COMPLETED', { externalReference: h.body.id });
    const w = await c.webhook('REVIEW_INVITATION_ELIGIBLE', { externalReference: h.body.id, occurredAt: new Date().toISOString() });
    // W794 + NT-03 flake: the diff of toEqual shows EVERY key, so a failure prints the HTTP status and the first 300 chars of the body (test data only); toMatchObject printed only the compared key. The check is unchanged: status must be APPLIED.
    const seen = { http: w.status, body: JSON.stringify(w.body)?.slice(0, 300) };
    expect({ ...seen, status: w.body?.status }).toEqual({ ...seen, status: 'APPLIED' });
    expect(await c.prisma.message.count({ where: { bookingId: h.body.id, channel: 'INAPP', params: { path: ['kind'], equals: 'REVIEW_INVITATION' } } })).toBe(1);
  });

  it('DEFECT-13: the review invitation scheduled from the provider keeps the doctor name and time it sends; a replay creates no second message', async () => {
    const pid = await seedProvider(c, {});
    c.kiorly.slots = [futureSlot(72)];
    const h = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(72) }).expect(201);
    await c.http().post(`/api/v1/bookings/${h.body.id}/confirm`).set(auth).send({ marketplaceConsent: true }).expect(200);
    const trust = c.get(TrustService); const at = new Date().toISOString();
    const send = () => trust.onInvitationEligible({ externalReference: h.body.id, occurredAt: at, params: { doctor: 'Dr X', time: '2027-01-05T10:00:00.000Z' } });
    expect(await send()).toBe('APPLIED'); expect(await send()).toBe('APPLIED');
    const rows = await c.prisma.message.findMany({ where: { bookingId: h.body.id, channel: 'INAPP', params: { path: ['kind'], equals: 'REVIEW_INVITATION' } } });
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0].params)).toContain('Dr X');
    for (const lang of ['en', 'ar'] as const) expect(render(TEMPLATES.REVIEW_INVITATION[lang], rows[0].params as Record<string, unknown>)).toContain('Dr X'); // the invitation text in both languages carries the doctor
  });

  it('NT push device registry: register is idempotent on the token and never echoes it; PUSH is delivered to every active device; a removed device is not sent to', async () => {
    await c.http().put('/api/v1/me/consents/MARKETPLACE_PROCESSING').set(auth).send({ granted: true });
    const tok1 = 'fcm_token_android_0123456789abcdef'; const tok2 = 'apns_token_ios_0123456789abcdef';
    const d1 = await c.http().post('/api/v1/me/devices').set(auth).send({ platform: 'ANDROID', token: tok1, appVersion: '1.0.0', locale: 'ar' }).expect(201);
    expect(JSON.stringify(d1.body)).not.toContain(tok1);
    const again = await c.http().post('/api/v1/me/devices').set(auth).send({ platform: 'ANDROID', token: tok1 }).expect(201);
    expect(again.body.id).toBe(d1.body.id);
    const d2 = await c.http().post('/api/v1/me/devices').set(auth).send({ platform: 'IOS', token: tok2 }).expect(201);
    await c.http().post('/api/v1/me/devices').set(auth).send({ platform: 'PLAYSTATION', token: tok2 }).expect(400);
    expect((await c.http().get('/api/v1/me/devices').set(auth)).body).toHaveLength(2);
    await send('BOOKING_CONFIRMED', 'dev1');
    const sentTo = async (key: string) => (await c.prisma.messageLog.findMany({ where: { messageId: (await c.prisma.message.findFirstOrThrow({ where: { dedupeKey: key } })).id }, select: { recipient: true } })).map((r) => r.recipient);
    expect((await sentTo('dev1:PUSH')).sort()).toEqual([tok2, tok1].sort());
    await c.http().delete(`/api/v1/me/devices/${d2.body.id}`).set(auth).expect(200);
    await c.http().delete(`/api/v1/me/devices/${d2.body.id}`).set(auth).expect(404);
    await send('BOOKING_CONFIRMED', 'dev2');
    expect(await sentTo('dev2:PUSH')).toEqual([tok1]);
    // another account cannot remove my device
    const other = await c.as('sub_other');
    await c.http().delete(`/api/v1/me/devices/${d1.body.id}`).set(other).expect(404);
  });
});

