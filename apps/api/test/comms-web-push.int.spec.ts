import { createServer, Server } from 'node:http';
import { signControlPlaneRequest, validateEvent } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { CommsService } from '@kiorly/platform/comms/comms-public';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { encryptField } from '@kiorly/platform/common/crypto';
import { maskedHost } from '@kiorly/platform/comms/web-push.sender';

/**
 * ADR-101, contracts 1.40.0: browser Web Push through the hub, SIMULATED ONLY, behind the launch-locked kiorly.comms_web_push.
 * Endpoints and keys never reach a MessageLog row, an event or a callback; only the opaque subscriptionRef does.
 */
describe('ADR-101 WEB_PUSH channel (simulated)', () => {
  let c: TestCtx; let cb: Server; let cbPort = 0; const received: Array<{ raw: string }> = [];
  const ENDPOINT_PATH = 'subscription-secret-path-0123456789';
  const sub = (ref: string, host = 'push.example') => ({ subscriptionRef: ref, endpoint: `https://${host}/fcm/send/${ENDPOINT_PATH}-${ref}`, keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) } });
  beforeAll(async () => {
    c = await createCtx();
    cb = createServer((req, res) => { let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => { received.push({ raw }); res.end('{}'); }); });
    await new Promise<void>((r) => cb.listen(0, '127.0.0.1', r)); cbPort = (cb.address() as any).port;
  });
  afterAll(async () => { await c.close(); await new Promise((r) => cb.close(r)); delete process.env.WEB_PUSH_MODE; });
  beforeEach(async () => {
    await c.reset(); received.length = 0; delete process.env.WEB_PUSH_MODE;
    await c.prisma.commsProductConfig.create({ data: { product: 'kiorly-clinic', orgIds: ['org_1'], callbackUrl: `http://127.0.0.1:${cbPort}/api/v1/webhooks/kiorly/communications`, callbackSecretEnc: encryptField('comms_dev_callback_secret_change_me') } });
    await gate('kiorly.comms_ingress');
  });
  const gate = (flagKey: string) => c.prisma.flagGateEvidence.create({ data: { flagKey, gateId: 'TEST-FIXTURE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/fixture', recordedBy: 'TEST_FIXTURE' } }).then(() => c.flags.invalidate());
  const call = (body: Record<string, unknown>) => {
    const full = '/api/v1/comms/v1/requests'; const raw = JSON.stringify(body);
    const s = signControlPlaneRequest({ productKey: 'ff_kiorly-clinic_dev', productSecret: 'ff_dev_secret_change_me', method: 'POST', path: full, body: raw });
    return c.http().post(full).set(s.headers).set('Idempotency-Key', String(body.idempotencyKey)).set('content-type', 'application/json').send(raw);
  };
  const staff = (webPush: unknown[], over: Record<string, unknown> = {}) => ({
    idempotencyKey: `alert_1:staff:${Math.random().toString(36).slice(2, 8)}`, orgId: 'org_1', purpose: 'STAFF_ALERT', templateKey: 'clinic.staff_alert',
    recipient: { ref: 'usr_1', kind: 'STAFF', webPush, email: 'staff@example.com' }, variables: { org: 'Al Nour', count: 3 }, consent: { basis: 'TRANSACTIONAL' }, ...over,
  });
  const noSecrets = (text: string) => { expect(text).not.toContain(ENDPOINT_PATH); expect(text).not.toContain('B'.repeat(87)); expect(text).not.toContain('A'.repeat(22)); };

  it('flag OFF (default): WEB_PUSH is unavailable, the chain moves on to e-mail; no WEB_PUSH row', async () => {
    const r = await call(staff([sub('psub_1')])).expect(202);
    expect(r.body.plannedChannels).toEqual(['EMAIL']);
    expect(await c.prisma.messageLog.count({ where: { channel: 'WEB_PUSH' } })).toBe(0);
    expect(await c.prisma.messageLog.count({ where: { channel: 'EMAIL' } })).toBe(1);
  });

  describe('kiorly.comms_web_push ON (test fixture gate)', () => {
    beforeEach(() => gate('kiorly.comms_web_push'));

    it('routes WEB_PUSH right after PUSH, writes one simulated row per subscription with the host only, and the delivery receipt becomes CommunicationDelivered on WEB_PUSH', async () => {
      const r = await call(staff([sub('psub_1')])).expect(202);
      expect(r.body.plannedChannels).toEqual(['WEB_PUSH', 'EMAIL']);
      const logs = await c.prisma.messageLog.findMany();
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ channel: 'WEB_PUSH', mode: 'mock', status: 'SENT', sub: 'psub_1', recipient: null, recipientMasked: 'webpush:push.example', templateId: 'clinic.staff_alert' });
      noSecrets(JSON.stringify(logs));
      const row = await c.prisma.communication.findUniqueOrThrow({ where: { id: r.body.communicationId } });
      noSecrets(String(row.contactEnc)); // encrypted at rest
      await c.get(MessagingHub).simulateDeliveries();
      await c.get(CommsService).syncStatuses();
      await c.get(OutboxService).processBatch();
      expect(received).toHaveLength(1);
      const env = JSON.parse(received[0]!.raw);
      expect(env).toMatchObject({ type: 'CommunicationDelivered', data: { communicationId: r.body.communicationId, channel: 'WEB_PUSH', fallbackUsed: false } });
      expect(validateEvent('CommunicationDelivered', env)).toMatchObject({ valid: true });
      noSecrets(received[0]!.raw);
    });

    it('dead subscriptions (410 fixture): every subscription tried, then e-mail; with no e-mail the failure reports deadSubscriptionRefs, never an endpoint', async () => {
      const withEmail = await call(staff([sub('psub_g1', 'gone.invalid'), sub('psub_ok')])).expect(202);
      const a = await c.prisma.communicationAttempt.findMany({ where: { communicationId: withEmail.body.communicationId }, orderBy: { attemptNo: 'asc' } });
      expect(a.map((x) => [x.channel, x.status, x.failureCode])).toEqual([['WEB_PUSH', 'FAILED', 'ADDRESS_INVALID'], ['WEB_PUSH', 'SENT', null]]);

      const body = staff([sub('psub_g1', 'gone.invalid'), sub('psub_g2', 'gone.invalid')]);
      delete (body.recipient as Record<string, unknown>).email;
      const r = await call(body).expect(202);
      expect(r.body.plannedChannels).toEqual(['WEB_PUSH']);
      await c.get(OutboxService).processBatch();
      const env = JSON.parse(received.at(-1)!.raw);
      expect(env).toMatchObject({ type: 'CommunicationFailed', data: { failureCode: 'ALL_CHANNELS_FAILED', lastChannel: 'WEB_PUSH' } });
      expect([...env.data.deadSubscriptionRefs].sort()).toEqual(['psub_g1', 'psub_g2']);
      expect(validateEvent('CommunicationFailed', env)).toMatchObject({ valid: true });
      noSecrets(received.at(-1)!.raw);
    });

    it('an unknown WEB_PUSH_MODE is refused: REAL_MODE_NOT_APPROVED, nothing leaves, the chain falls back to e-mail', async () => {
      process.env.WEB_PUSH_MODE = 'live';
      const r = await call(staff([sub('psub_1')])).expect(202);
      const a = await c.prisma.communicationAttempt.findMany({ where: { communicationId: r.body.communicationId }, orderBy: { attemptNo: 'asc' } });
      expect(a.map((x) => [x.channel, x.status, x.failureCode])).toEqual([['WEB_PUSH', 'FAILED', 'REAL_MODE_NOT_APPROVED'], ['EMAIL', 'SENT', null]]);
      expect(await c.prisma.messageLog.count({ where: { channel: 'WEB_PUSH' } })).toBe(0);
    });

    it('WEB_PUSH_MODE=real without a VAPID key reference fails closed before any network call (row records "not sent") and falls back to e-mail', async () => {
      process.env.WEB_PUSH_MODE = 'real';
      const r = await call(staff([sub('psub_1')])).expect(202);
      const a = await c.prisma.communicationAttempt.findMany({ where: { communicationId: r.body.communicationId }, orderBy: { attemptNo: 'asc' } });
      expect(a.map((x) => [x.channel, x.status])).toEqual([['WEB_PUSH', 'FAILED'], ['EMAIL', 'SENT']]);
      const row = await c.prisma.messageLog.findFirstOrThrow({ where: { channel: 'WEB_PUSH' } });
      expect(row).toMatchObject({ mode: 'real', status: 'FAILED', body: null, recipient: null });
      expect(row.error).toBe('WEBPUSH_NOT_CONFIGURED (not sent)');
    });

    it('purposes outside the push chains never use WEB_PUSH; an http endpoint is refused by the contract', async () => {
      const otp = await call({ ...staff([sub('psub_1')]), purpose: 'OTP', templateKey: 'clinic.otp', variables: { code: '123456' }, consent: { basis: 'SECURITY' }, channels: ['WEB_PUSH'] });
      expect(otp.status).toBe(403); expect(otp.body.code).toBe('CHANNEL_NOT_ALLOWED');
      const insecure = await call(staff([{ ...sub('psub_1'), endpoint: 'http://push.example/x' }]));
      expect(insecure.status).toBe(400); expect(insecure.body.code).toBe('VALIDATION_FAILED');
      expect(await c.prisma.messageLog.count({ where: { channel: 'WEB_PUSH' } })).toBe(0);
    });
  });

  it('maskedHost keeps only the push service host', () => {
    expect(maskedHost(`https://fcm.googleapis.com/fcm/send/${ENDPOINT_PATH}`)).toBe('fcm.googleapis.com');
    expect(maskedHost('not a url')).toBe('invalid');
  });
});
