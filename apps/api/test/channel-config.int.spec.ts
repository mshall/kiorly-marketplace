import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { createCtx, TestCtx } from './harness';
import { DeadLetterService } from '@kiorly/platform/channel-config/dead-letter.service';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';

/** CHANNEL-CFG end to end on the real app and database: ops screen API (roles, no secret in any answer), retry + dead letter through the engagement layer against a failing fake vendor, test mode. */
describe('channel configuration layer', () => {
  let c: TestCtx; let vendor: Server; let base = ''; let status = 503; let hits = 0;
  let admin: { Authorization: string }; let sup: { Authorization: string }; let pat: { Authorization: string };
  const setEnv = (v: Record<string, string>) => Object.assign(process.env, v);
  const clearEnv = (v: Record<string, string>) => Object.keys(v).forEach((k) => delete process.env[k]);
  beforeAll(async () => {
    vendor = createServer((req, res) => { req.on('data', () => undefined); req.on('end', () => { hits++; res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(status === 200 ? { id: `v_${hits}` } : { error: 'x' })); }); });
    await new Promise<void>((r) => vendor.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(vendor.address() as AddressInfo).port}`;
    c = await createCtx();
  });
  afterAll(async () => { delete process.env.QUIET_HOURS_START; delete process.env.QUIET_HOURS_END; await c.close(); await new Promise<void>((r) => vendor.close(() => r())); });
  beforeEach(async () => {
    await c.reset(); hits = 0; status = 503;
    admin = await c.as('adm1', { roles: ['ops_admin'] }); sup = await c.as('sup1', { roles: ['super_admin'] }); pat = await c.as('sub_amira');
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
    await c.http().put('/api/v1/me/profile').set(pat).send({ nameEn: 'Amira Samy', email: 'amira@example.test' }).expect(200);
    await c.http().put('/api/v1/me/consents/MARKETPLACE_PROCESSING').set(pat).send({ granted: true });
  });

  it('the ops API is role gated, answers for all five channels, and no answer ever contains a secret value', async () => {
    await c.http().get('/api/v1/admin/channels').set(pat).expect(403);
    await c.http().get('/api/v1/admin/channels').expect(401);
    setEnv({ STRIPE_SECRET_KEY: 'sk_test_NEVER_SHOWN_0001', EMAIL_API_KEY: 'AKIA_NEVER_SHOWN_0002' });
    const r = (await c.http().get('/api/v1/admin/channels').set(admin).expect(200)).body;
    clearEnv({ STRIPE_SECRET_KEY: '', EMAIL_API_KEY: '' });
    expect(r.channels.map((x: { channel: string }) => x.channel)).toEqual(['payments', 'whatsapp_messages', 'whatsapp_bot', 'email', 'sms']);
    expect(r.documentLoaded).toBe(false); expect(JSON.stringify(r)).not.toMatch(/NEVER_SHOWN/);
    const cat = (await c.http().get('/api/v1/admin/channels/catalogue').set(admin).expect(200)).body;
    expect(cat.find((x: { channel: string }) => x.channel === 'payments').providers.map((p: { id: string }) => p.id)).toEqual(['paymob', 'fawry', 'stripe', 'kiorly_pay']);
    const cl = (await c.http().get('/api/v1/admin/channels/payments/stripe/checklist').set(admin).expect(200)).body;
    expect(cl.map((i: { id: string }) => i.id)).toEqual(expect.arrayContaining(['config-valid', 'approval', 'rollback'])); await c.http().get('/api/v1/admin/channels/payments/nope/checklist').set(admin).expect(404);
    await c.http().get('/api/v1/admin/channels/fax/stripe/checklist').set(admin).expect(400);
  });

  it('validate and test are super-admin only; validate stores nothing and returns paths only; the payments test makes no vendor call', async () => {
    const doc = { version: 1, environment: 'dev', channels: { payments: { mode: 'live', order: ['stripe'] } } };
    await c.http().post('/api/v1/admin/channels/validate').set(admin).send({ document: doc }).expect(403);
    const v = (await c.http().post('/api/v1/admin/channels/validate').set(sup).send({ document: doc }).expect(200)).body;
    expect(v.problems.join(' ')).toContain('live is only allowed in prod');
    await c.http().post('/api/v1/admin/channels/payments/test').set(admin).send({}).expect(403);
    const t = (await c.http().post('/api/v1/admin/channels/payments/test').set(sup).send({}).expect(200)).body;
    expect(t).toMatchObject({ channel: 'payments', kind: 'signature-self-test', ok: true, vendorCalled: false });
    expect((await c.http().post('/api/v1/admin/channels/sms/test').set(sup).send({}).expect(200)).body).toMatchObject({ ok: false, error: 'RECIPIENT_REQUIRED' });
  });

  it('a transient vendor failure is retried through the engagement layer (backoff), a permanent one lands in the dead-letter list, and ops can requeue or discard', async () => {
    const vars = { SMS_MODE: 'real', SMS_API_URL: base, SMS_API_KEY: 'key_integration', SMS_SENDER_ID: 'KIOREX', SMS_WEBHOOK_SECRET: 'whsec_integration_0123456789', SMS_MAX_RETRIES: '0', DELIVERY_RETRY_BASE_MS: '1000' };
    setEnv(vars);
    try {
      const eng = c.get(EngagementService); const dead = c.get(DeadLetterService);
      await eng.notify('sub_amira', { kind: 'BOOKING_CONFIRMED', params: { doctor: 'Dr X', time: 'T' }, dedupeKey: 'dl1', channels: ['SMS'], exact: true });
      let msg = await c.prisma.message.findFirstOrThrow({ where: { channel: 'SMS' } });
      expect(msg.status).toBe('FAILED');
      let row = await c.prisma.channelDeadLetter.findFirstOrThrow({ where: { messageId: msg.id } });
      expect(row).toMatchObject({ status: 'RETRY_SCHEDULED', attempts: 1, channel: 'SMS' }); expect(row.lastError).toMatch(/PROVIDER/); expect(row.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
      expect(JSON.stringify(row)).not.toMatch(/\+20|amira/i); // no recipient, no body
      // not due yet: nothing is requeued; after the delay the message goes back through delivery
      expect(await dead.requeueDue(new Date())).toEqual({ requeued: 0 });
      expect(await dead.requeueDue(new Date(Date.now() + 5000))).toEqual({ requeued: 1 });
      expect((await c.prisma.message.findUniqueOrThrow({ where: { id: msg.id } })).status).toBe('SCHEDULED');
      // the retry succeeds: the ledger row closes
      status = 200; await c.prisma.message.update({ where: { id: msg.id }, data: { scheduledFor: new Date(Date.now() - 1000) } }); // the test clock ran 5 s ahead
      await eng.processDue();
      msg = await c.prisma.message.findUniqueOrThrow({ where: { id: msg.id } }); expect(msg.status).toBe('SENT');
      expect((await c.prisma.channelDeadLetter.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('RESOLVED');

      // a permanent rejection dies at once and ops decide
      status = 400;
      await eng.notify('sub_amira', { kind: 'BOOKING_CONFIRMED', params: { doctor: 'Dr Y', time: 'T2' }, dedupeKey: 'dl2', channels: ['SMS'], exact: true });
      const m2 = await c.prisma.message.findFirstOrThrow({ where: { channel: 'SMS', dedupeKey: 'dl2:SMS' } });
      row = await c.prisma.channelDeadLetter.findFirstOrThrow({ where: { messageId: m2.id } });
      expect(row).toMatchObject({ status: 'DEAD', deadReason: 'NOT_RETRYABLE' });
      const list = (await c.http().get('/api/v1/admin/channels/dead-letters/list?status=DEAD').set(admin).expect(200)).body;
      expect(list.map((x: { id: string }) => x.id)).toContain(row.id);
      await c.http().post(`/api/v1/admin/channels/dead-letters/${row.id}`).set(admin).send({ action: 'discard' }).expect(403);
      status = 200;
      await c.http().post(`/api/v1/admin/channels/dead-letters/${row.id}`).set(sup).send({ action: 'requeue' }).expect(200);
      expect((await c.prisma.message.findUniqueOrThrow({ where: { id: m2.id } })).status).toBe('SCHEDULED');
      await eng.processDue(); expect((await c.prisma.message.findUniqueOrThrow({ where: { id: m2.id } })).status).toBe('SENT');
      const d2 = (await c.http().post(`/api/v1/admin/channels/dead-letters/${row.id}`).set(sup).send({ action: 'discard' }).expect(200)).body; expect(d2.status).toBe('DISCARDED');
      await c.http().post('/api/v1/admin/channels/dead-letters/nope').set(sup).send({ action: 'discard' }).expect(404);
    } finally { clearEnv(vars); }
  });

  it('sandbox test mode: a real adapter sends only to the allow-list and never calls the vendor for anyone else', async () => {
    const vars = { SMS_MODE: 'real', SMS_API_URL: base, SMS_API_KEY: 'key_integration', SMS_SENDER_ID: 'KIOREX', SMS_WEBHOOK_SECRET: 'whsec_integration_0123456789', SMS_TEST_MODE: 'true', SMS_TEST_ALLOWLIST: '+201000000001' };
    setEnv(vars); status = 200;
    try {
      const { MessagingHub } = await import('@kiorly/platform/messaging/messaging-public'); const hub = c.get(MessagingHub);
      expect(await hub.send({ channel: 'SMS', to: '+201112223334', templateId: 't', locale: 'en', body: 'b' })).toMatchObject({ ok: false, error: 'TEST_MODE_RECIPIENT_BLOCKED', retryable: false }); expect(hits).toBe(0);
      expect(await hub.send({ channel: 'SMS', to: '+201000000001', templateId: 't', locale: 'en', body: 'b' })).toMatchObject({ ok: true, status: 'SENT' }); expect(hits).toBe(1);
      process.env.SMS_TEST_MODE = 'false'; // flipping the switch takes effect on the next send
      expect(await hub.send({ channel: 'SMS', to: '+201112223334', templateId: 't', locale: 'en', body: 'b' })).toMatchObject({ ok: true }); expect(hits).toBe(2);
    } finally { clearEnv(vars); }
  });
});
