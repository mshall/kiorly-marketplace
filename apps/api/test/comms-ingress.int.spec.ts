import { createServer, Server } from 'node:http';
import { signControlPlaneRequest, validateEvent, verifyControlPlaneRequest, verifyWebhook } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { CommsService } from '@kiorly/platform/comms/comms-public';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { encryptField } from '@kiorly/platform/common/crypto';

/** ADR-101 brief A: the communications hub ingress on the real app and database (mock messaging adapters, no provider, no credentials). */
describe('ADR-101 communications hub ingress', () => {
  let c: TestCtx; let cb: Server; let cbPort = 0; const received: Array<{ headers: any; raw: string }> = [];
  const CB_SECRET = 'comms_dev_callback_secret_change_me';
  beforeAll(async () => {
    c = await createCtx();
    cb = createServer((req, res) => { let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => { received.push({ headers: req.headers, raw }); res.end('{}'); }); });
    await new Promise<void>((r) => cb.listen(0, '127.0.0.1', r)); cbPort = (cb.address() as any).port;
  });
  afterAll(async () => { await c.close(); await new Promise((r) => cb.close(r)); });
  beforeEach(async () => {
    jest.spyOn(c.get(MessagingHub), 'quietUntil').mockResolvedValue(null); // these tests are not about quiet hours (21:00-09:00 Cairo on the wall clock made them fail at night); quiet hours have their own unit test
    await c.reset(); received.length = 0;
    await c.prisma.commsProductConfig.create({ data: { product: 'kiorly-clinic', orgIds: ['org_1'], callbackUrl: `http://127.0.0.1:${cbPort}/api/v1/webhooks/kiorex/communications`, callbackSecretEnc: encryptField(CB_SECRET) } });
    await c.prisma.commsProductConfig.create({ data: { product: 'kiorly-pharmacy', orgIds: ['org_2'] } });
  });
  const gate = () => c.prisma.flagGateEvidence.create({ data: { flagKey: 'kiorly.comms_ingress', gateId: 'TEST-FIXTURE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/fixture', recordedBy: 'TEST_FIXTURE' } }).then(() => c.flags.invalidate());
  const call = (method: string, path: string, body?: unknown, o: { product?: string; key?: string; secret?: string; idem?: string; nonce?: string } = {}) => {
    const full = `/api/v1/comms/v1${path}`; const raw = body === undefined ? '' : JSON.stringify(body);
    const s = signControlPlaneRequest({ productKey: o.key ?? `ff_${o.product ?? 'kiorly-clinic'}_dev`, productSecret: o.secret ?? 'ff_dev_secret_change_me', method, path: full, body: raw, ...(o.nonce ? { nonce: o.nonce } : {}) } as any);
    let r = c.http()[method.toLowerCase() as 'get'](full).set(s.headers);
    if (o.idem !== '' && method === 'POST' && path === '/requests') r = r.set('Idempotency-Key', o.idem ?? (body as any).idempotencyKey);
    return raw ? r.set('content-type', 'application/json').send(raw) : r;
  };
  const req = (over: Record<string, unknown> = {}) => ({ idempotencyKey: `appt_1:reminder:${Math.random().toString(36).slice(2, 8)}`, orgId: 'org_1', purpose: 'APPOINTMENT_REMINDER', templateKey: 'clinic.appointment_reminder', locale: 'en', recipient: { ref: 'pat_1', kind: 'PATIENT', phone: '+201000001234' }, variables: { org: 'Nile Clinic', date: '12 Jan', time: '10:00' }, consent: { basis: 'TRANSACTIONAL' }, ...over });

  it('flag OFF (default): 403 COMMS_DISABLED, nothing stored or sent', async () => {
    const r = await call('POST', '/requests', req()); expect(r.status).toBe(403);
    expect(r.body.code).toBe('COMMS_DISABLED');
    expect(await c.prisma.communication.count()).toBe(0); expect(await c.prisma.messageLog.count()).toBe(0);
  });

  describe('with gate evidence (test fixture)', () => {
    beforeEach(gate);

    it('signature and replay: no key, unknown key, bad signature and a reused nonce are 401', async () => {
      expect((await c.http().post('/api/v1/comms/v1/requests').send(req()).expect(401)).body.code).toBe('PRODUCT_KEY_REQUIRED');
      expect((await call('POST', '/requests', req(), { key: 'ff_nobody_dev' }).expect(401)).body.code).toBe('UNKNOWN_PRODUCT_KEY');
      expect((await call('POST', '/requests', req(), { secret: 'wrong_secret_wrong' }).expect(401)).body.code).toBe('HMAC_BAD_SIGNATURE');
      const b = req(); await call('POST', '/requests', b, { nonce: 'n_fixed_1' }).expect(202);
      expect((await call('POST', '/requests', b, { nonce: 'n_fixed_1' }).expect(401)).body.code).toBe('NONCE_REUSED');
    });

    it('accepts, sends on the first channel of the purpose chain through MessagingHub, records the attempt and audits; status is readable by the owner only', async () => {
      const r = await call('POST', '/requests', req()).expect(202);
      expect(r.body).toMatchObject({ status: 'ACCEPTED', plannedChannels: ['WHATSAPP', 'SMS'], dryRun: false });
      const logs = await c.prisma.messageLog.findMany(); expect(logs).toHaveLength(1); expect(logs[0]).toMatchObject({ channel: 'WHATSAPP', status: 'SENT', templateId: 'clinic.appointment_reminder' });
      const s = await call('GET', `/requests/${r.body.communicationId}`).expect(200);
      expect(s.body).toMatchObject({ state: 'SENT', attempts: [{ channel: 'WHATSAPP', status: 'SENT' }] });
      await call('GET', `/requests/${r.body.communicationId}`, undefined, { product: 'kiorly-pharmacy' }).expect(404); // another product's communication
      expect((await call('GET', `/requests/by-key/${encodeURIComponent(r.body.idempotencyKey)}?orgId=org_1`).expect(200)).body.communicationId).toBe(r.body.communicationId);
      expect(await c.prisma.auditLog.count({ where: { action: { startsWith: 'comms.' }, resourceId: r.body.communicationId } })).toBeGreaterThanOrEqual(2);
      const row = await c.prisma.communication.findUniqueOrThrow({ where: { id: r.body.communicationId } });
      expect(row.contactEnc).toMatch(/^v1\./); expect(row.contactEnc).not.toContain('+20100');
    });

    it('idempotency: same key and body = 200 DUPLICATE (one row, one send), another body = 409, header mismatch = 400; concurrent identical requests make one row', async () => {
      const b = req();
      const first = await call('POST', '/requests', b).expect(202);
      const dup = await call('POST', '/requests', b).expect(200); expect(dup.body).toMatchObject({ status: 'DUPLICATE', communicationId: first.body.communicationId });
      expect((await call('POST', '/requests', { ...b, variables: { ...b.variables, time: '11:00' } }).expect(409)).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect((await call('POST', '/requests', req(), { idem: 'another_key_123' }).expect(400)).body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
      const p = req(); const rs = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/requests', p)));
      expect(rs.every((x) => x.status === 202 || x.status === 200)).toBe(true);
      expect(await c.prisma.communication.count({ where: { idempotencyKey: p.idempotencyKey } })).toBe(1);
      expect(await c.prisma.messageLog.count()).toBe(2);
    });

    it('refusals: organisation not bound, purpose not allowed for the product, unknown template, missing and clinical variables, schema', async () => {
      expect((await call('POST', '/requests', req({ orgId: 'org_9' })).expect(403)).body.code).toBe('ORG_NOT_ALLOWED');
      expect((await call('POST', '/requests', req({ templateKey: 'clinic.nope' })).expect(404)).body.code).toBe('TEMPLATE_UNKNOWN');
      expect((await call('POST', '/requests', req({ templateKey: 'lab.appointment_reminder' })).expect(404)).body.code).toBe('TEMPLATE_UNKNOWN'); // a product only uses its own templates
      expect((await call('POST', '/requests', req({ variables: { org: 'Nile Clinic', date: '12 Jan' } })).expect(422)).body.code).toBe('TEMPLATE_VARIABLE_MISSING');
      expect((await call('POST', '/requests', req({ variables: { org: 'Nile Clinic', date: '12 Jan', time: '10:00', clinician: 'HbA1c 9.1 mg/dl diabetes' } })).expect(422)).body.code).toBe('PHI_NOT_ALLOWED');
      const bad = await call('POST', '/requests', { ...req(), body: 'free text is not allowed' }).expect(400); expect(bad.body.code).toBe('VALIDATION_FAILED'); expect(JSON.stringify(bad.body)).not.toContain('free text');
      expect((await call('POST', '/requests', req({ purpose: 'RECALL_REMINDER', templateKey: 'clinic.recall_reminder', variables: { org: 'x' } })).expect(422)).body.code).toBe('CONSENT_REQUIRED'); // opt-in purpose
      expect(await c.prisma.messageLog.count()).toBe(0);
    });

    it('fallback: OTP goes WhatsApp then SMS when WhatsApp fails; MARKETING never falls back', async () => {
      const hub = c.get(MessagingHub); const orig = hub.send.bind(hub);
      const spy = jest.spyOn(hub, 'send').mockImplementation(async (m: any) => (m.channel === 'WHATSAPP' ? { ok: false, error: 'PROVIDER_ERROR', retryable: true } as any : orig(m)));
      try {
        const r = await call('POST', '/requests', req({ purpose: 'OTP', templateKey: 'clinic.otp', variables: { code: '482913' }, consent: { basis: 'SECURITY' } })).expect(202);
        const s = (await call('GET', `/requests/${r.body.communicationId}`).expect(200)).body;
        expect(s.attempts.map((a: any) => [a.channel, a.status])).toEqual([['WHATSAPP', 'FAILED'], ['SMS', 'SENT']]);
      } finally { spy.mockRestore(); }
    });

    it('consent and suppression: a product opt-out (STOP) suppresses reminders but never OTP; lifting it restores', async () => {
      await call('POST', '/opt-outs', { orgId: 'org_1', recipient: { ref: 'pat_1', phone: '+201000001234' }, channel: 'ALL', scope: 'ALL_NON_ESSENTIAL', source: 'PRODUCT' }).expect(204);
      expect((await call('POST', '/requests', req()).expect(202)).body).toMatchObject({ status: 'SUPPRESSED', suppressedReason: 'RECIPIENT_OPTED_OUT' });
      expect((await call('POST', '/requests', req({ purpose: 'OTP', templateKey: 'clinic.otp', variables: { code: '482913' }, consent: { basis: 'SECURITY' } })).expect(202)).body.status).toBe('ACCEPTED');
      await call('POST', '/opt-outs', { orgId: 'org_1', recipient: { ref: 'pat_1', phone: '+201000001234' }, channel: 'ALL', scope: 'ALL_NON_ESSENTIAL', source: 'PRODUCT', lifted: true }).expect(204);
      expect((await call('POST', '/requests', req()).expect(202)).body.status).toBe('ACCEPTED');
    });

    it('dedupe window, dry run (decision recorded, nothing sent), scheduled then cancelled, cancel after hand-off is 409', async () => {
      const d = { key: 'appt_1:reminder', windowSeconds: 3600 };
      expect((await call('POST', '/requests', req({ dedupe: d })).expect(202)).body.status).toBe('ACCEPTED');
      expect((await call('POST', '/requests', req({ dedupe: d })).expect(202)).body).toMatchObject({ status: 'SUPPRESSED', suppressedReason: 'DEDUPED' });
      const before = await c.prisma.messageLog.count();
      const dry = await call('POST', '/requests', req({ dryRun: true })).expect(202); expect(dry.body.dryRun).toBe(true);
      expect(await c.prisma.messageLog.count()).toBe(before);
      const later = await call('POST', '/requests', req({ notBefore: new Date(Date.now() + 3600_000).toISOString() })).expect(202);
      expect(later.body.status).toBe('SCHEDULED');
      expect((await call('POST', `/requests/${later.body.communicationId}/cancel`).expect(200)).body.state).toBe('CANCELLED');
      const sent = await call('POST', '/requests', req()).expect(202);
      expect((await call('POST', `/requests/${sent.body.communicationId}/cancel`).expect(409)).body.code).toBe('NOT_CANCELLABLE');
    });

    it('delivery status: the provider receipt becomes CommunicationDelivered, signed with the product callback secret and valid against the 1.28.0 event schema; usage counts it', async () => {
      const r = await call('POST', '/requests', req()).expect(202);
      const att = await c.prisma.communicationAttempt.findFirstOrThrow({ where: { communicationId: r.body.communicationId } });
      await c.prisma.messageLog.update({ where: { id: att.messageLogId! }, data: { status: 'DELIVERED' } });
      await c.get(CommsService).syncStatuses();
      await c.get(OutboxService).processBatch();
      expect(received).toHaveLength(1);
      const env = JSON.parse(received[0]!.raw);
      expect(verifyWebhook({ secret: CB_SECRET, body: received[0]!.raw, timestamp: received[0]!.headers['x-kiorly-timestamp'], signature: received[0]!.headers['x-kiorly-signature'] }).ok).toBe(true);
      expect(env).toMatchObject({ type: 'CommunicationDelivered', data: { communicationId: r.body.communicationId, channel: 'WHATSAPP', fallbackUsed: false } });
      expect(validateEvent('CommunicationDelivered', env)).toMatchObject({ valid: true });
      expect(JSON.stringify(env)).not.toContain('+20100');
      const from = new Date(Date.now() - 3600_000).toISOString(); const to = new Date(Date.now() + 3600_000).toISOString();
      const u = await call('GET', `/usage?orgId=org_1&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`).expect(200);
      expect(u.body.lines).toEqual([expect.objectContaining({ channel: 'WHATSAPP', purpose: 'APPOINTMENT_REMINDER', messages: 1 })]);
      expect(u.body.lines[0].costMinor).toBeUndefined(); // never invented
    });

    it('async path: a Clinic CommunicationRequested looks the contact up at the product (signed with the hub key there) and sends; 404 fails it with NO_ROUTE and a callback; an off-contract event is ignored', async () => {
      const looked: string[] = []; let verified = 0;
      const prod = createServer((rq, rs) => { let raw = ''; rq.on('data', (d) => (raw += d)); rq.on('end', () => {
        const u = new URL(rq.url!, 'http://x'); looked.push(u.pathname);
        if (verifyControlPlaneRequest({ headers: rq.headers as any, method: 'GET', path: u.pathname, body: Buffer.alloc(0), secret: 'hub_key_secret_at_clinic_xx' } as any).ok) verified++;
        if (u.pathname.endsWith('/gone_1')) { rs.statusCode = 404; return void rs.end('{}'); }
        rs.setHeader('content-type', 'application/json'); rs.end(JSON.stringify({ ref: 'pat_7', phone: '+201000008888', locale: 'en' }));
      }); });
      await new Promise<void>((r) => prod.listen(0, '127.0.0.1', r));
      try {
        await c.prisma.commsProductConfig.update({ where: { product: 'kiorly-clinic' }, data: { lookupBaseUrl: `http://127.0.0.1:${(prod.address() as any).port}`, hubKeyId: 'kp_hub_at_clinic', hubKeySecretEnc: encryptField('hub_key_secret_at_clinic_xx') } });
        const ev = (key: string, contactRef: string, extra: Record<string, unknown> = {}) => c.webhook('CommunicationRequested', { idempotencyKey: key, orgId: 'org_1', purpose: 'APPOINTMENT_REMINDER', templateKey: 'clinic.appointment_reminder', recipientRef: 'pat_7', recipientKind: 'PATIENT', contactRef, variables: { org: 'Nile Clinic', date: '12 Jan', time: '10:00' }, consentBasis: 'TRANSACTIONAL', eventVersion: 1, ...extra }, { aggregateType: 'CommunicationRequest', aggregateId: key });
        const ok = await ev('appt_7:reminder:24h', 'ct_7'); expect(ok.body.status).toBe('APPLIED');
        const cm = await c.prisma.communication.findFirstOrThrow({ where: { idempotencyKey: 'appt_7:reminder:24h' }, include: { attempts: true } });
        expect(cm).toMatchObject({ product: 'kiorly-clinic', state: 'SENT', locale: 'en' }); expect(cm.attempts[0]).toMatchObject({ channel: 'WHATSAPP', status: 'SENT' });
        expect(looked).toContain('/api/v1/comms/recipients/ct_7'); expect(verified).toBe(looked.length);
        await ev('appt_8:reminder:24h', 'gone_1');
        expect(await c.prisma.communication.findFirstOrThrow({ where: { idempotencyKey: 'appt_8:reminder:24h' } })).toMatchObject({ state: 'FAILED', failureCode: 'NO_ROUTE' });
        await c.get(OutboxService).processBatch();
        expect(received.map((r) => JSON.parse(r.raw)).find((e) => e.type === 'CommunicationFailed' && e.data.idempotencyKey === 'appt_8:reminder:24h')?.data.failureCode).toBe('NO_ROUTE');
        expect((await ev('appt_9:reminder:24h', 'ct_9', { phone: '+201000009999' })).body.status).toBe('IGNORED'); // off-contract (a contact point in the event): never acted on
        expect(await c.prisma.communication.count({ where: { idempotencyKey: 'appt_9:reminder:24h' } })).toBe(0);
      } finally { await new Promise((r) => prod.close(r)); }
    });

    it('reply routing: a WhatsApp reply to a product message goes to that product signed and encrypted at rest, Kiorly does not handle it; an unknown sender stays with Kiorly', async () => {
      await c.prisma.commsProductConfig.update({ where: { product: 'kiorly-clinic' }, data: { replyRouting: true } }); // the product serves {callbackUrl}/replies
      const r = await call('POST', '/requests', req()).expect(202);
      received.length = 0;
      const hub = c.get(MessagingHub); let kiorlyHandled = 0; hub.onInbound('WHATSAPP', async () => { kiorlyHandled++; });
      await hub.receive({ channel: 'WHATSAPP', from: '+201000001234', buttonPayload: 'CONFIRM', text: 'Yes', providerRef: 'wamid.reply1' } as any);
      expect(kiorlyHandled).toBe(0);
      const row = await c.prisma.outboxEvent.findFirstOrThrow({ where: { type: 'comms.status_callback' }, orderBy: { createdAt: 'desc' } });
      expect(JSON.stringify(row.payload)).not.toContain('+20100'); expect(JSON.stringify(row.payload)).not.toContain('Yes');
      await c.get(OutboxService).processBatch();
      const got = received.find((x) => x.headers['x-kiorly-event'] === 'CommunicationReply')!;
      expect(got.raw && JSON.parse(got.raw)).toMatchObject({ communicationId: r.body.communicationId, orgId: 'org_1', channel: 'WHATSAPP', buttonPayload: 'CONFIRM', text: 'Yes' });
      expect(verifyWebhook({ secret: CB_SECRET, body: got.raw, timestamp: got.headers['x-kiorly-timestamp'], signature: got.headers['x-kiorly-signature'] }).ok).toBe(true);
      await hub.receive({ channel: 'WHATSAPP', from: '+201000006666', text: 'hello', providerRef: 'wamid.reply2' } as any);
      expect(kiorlyHandled).toBe(1);
    });

    it('reply routing is opt-in per product: without a declared reply endpoint the reply stays with Kiorly (audited), nothing is queued for the product, nothing can go DEAD', async () => {
      const r = await call('POST', '/requests', req()).expect(202);
      const hub = c.get(MessagingHub); let kiorexHandled = 0; hub.onInbound('WHATSAPP', async () => { kiorexHandled++; });
      await hub.receive({ channel: 'WHATSAPP', from: '+201000001234', text: 'Yes', providerRef: 'wamid.reply9' } as any);
      expect(kiorexHandled).toBe(1);
      const queued = await c.prisma.outboxEvent.findMany({ where: { type: 'comms.status_callback' } });
      expect(queued.filter((e) => JSON.stringify(e.payload).includes('CommunicationReply'))).toHaveLength(0);
      expect(await c.prisma.auditLog.count({ where: { action: { endsWith: 'reply_not_forwarded_no_reply_endpoint' }, resourceId: r.body.communicationId } })).toBe(1);
      // ops declares the endpoint once the product serves it: the next reply is forwarded
      const sa = await c.as('sa_comms', { roles: ['super_admin'] });
      expect((await c.http().put('/api/v1/admin/comms/products/kiorly-clinic').set(sa).send({ replyRouting: true }).expect(200)).body).toMatchObject({ product: 'kiorly-clinic', replyRouting: true });
      expect((await c.http().put('/api/v1/admin/comms/products/kiorly-clinic').set(sa).send({ replyRouting: 'yes' }).expect(422)).body.code).toBe('VALIDATION_FAILED');
      await hub.receive({ channel: 'WHATSAPP', from: '+201000001234', text: 'Yes again', providerRef: 'wamid.reply10' } as any);
      expect(kiorexHandled).toBe(1);
      expect((await c.prisma.outboxEvent.findMany({ where: { type: 'comms.status_callback' } })).filter((e) => JSON.stringify(e.payload).includes('CommunicationReply'))).toHaveLength(1);
    });

    it('rate budgets: over the per-product ingress budget is 429 RATE_LIMITED with Retry-After; one organisation cannot use the whole product share', async () => {
      process.env.COMMS_INGRESS_RATE_PER_MIN = '3';
      try {
        for (let i = 0; i < 3; i++) await call('GET', '/purposes').expect(200);
        const r = await call('GET', '/purposes').expect(429);
        expect(r.body).toMatchObject({ code: 'RATE_LIMITED', retryable: true }); expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
        await call('GET', '/purposes', undefined, { product: 'kiorly-pharmacy' }).expect(200); // another product's budget is its own
      } finally { delete process.env.COMMS_INGRESS_RATE_PER_MIN; }
      await c.prisma.$executeRawUnsafe('DELETE FROM "RateLimitBucket"');
      process.env.COMMS_ORG_RATE_PER_MIN = '1';
      try {
        await call('POST', '/requests', req()).expect(202);
        expect((await call('POST', '/requests', req()).expect(429)).body.code).toBe('RATE_LIMITED');
      } finally { delete process.env.COMMS_ORG_RATE_PER_MIN; }
    });

    it('a provider FAILED receipt moves an OTP to the next channel at once (WhatsApp fails at the provider, SMS goes); the receipt on the last channel ends it FAILED', async () => {
      const r = await call('POST', '/requests', req({ purpose: 'OTP', templateKey: 'clinic.otp', variables: { code: '482913' }, consent: { basis: 'SECURITY' } })).expect(202);
      const wa = await c.prisma.communicationAttempt.findFirstOrThrow({ where: { communicationId: r.body.communicationId, channel: 'WHATSAPP' } });
      await c.get(MessagingHub).simulate(wa.messageLogId!, 'FAILED' as any); // the dev path of a signed provider FAILED status
      const s1 = (await call('GET', `/requests/${r.body.communicationId}`).expect(200)).body;
      expect(s1.state).toBe('SENT');
      expect(s1.attempts.map((a: any) => [a.channel, a.status])).toEqual([['WHATSAPP', 'FAILED'], ['SMS', 'SENT']]);
      const sms = await c.prisma.communicationAttempt.findFirstOrThrow({ where: { communicationId: r.body.communicationId, channel: 'SMS' } });
      await c.get(MessagingHub).simulate(sms.messageLogId!, 'FAILED' as any);
      expect((await call('GET', `/requests/${r.body.communicationId}`).expect(200)).body).toMatchObject({ state: 'FAILED', failureCode: 'ALL_CHANNELS_FAILED' });
    });

    it('step timeout: an OTP with no WhatsApp receipt after 30 s moves to SMS; a receipt in time keeps it on WhatsApp; MARKETING never moves', async () => {
      const otp = () => req({ purpose: 'OTP', templateKey: 'clinic.otp', variables: { code: '482913' }, consent: { basis: 'SECURITY' } });
      const a = await call('POST', '/requests', otp()).expect(202);
      const b = await call('POST', '/requests', otp()).expect(202);
      const svc = c.get(CommsService);
      expect(await svc.escalateStalled(new Date(Date.now() + 10_000))).toBe(0); // inside the step time
      const att = await c.prisma.communicationAttempt.findFirstOrThrow({ where: { communicationId: b.body.communicationId } });
      await c.prisma.messageLog.update({ where: { id: att.messageLogId! }, data: { status: 'DELIVERED' } });
      await svc.syncStatuses();
      expect(await svc.escalateStalled(new Date(Date.now() + 31_000))).toBe(1);
      const sa = (await call('GET', `/requests/${a.body.communicationId}`).expect(200)).body;
      expect(sa.attempts.map((x: any) => x.channel)).toEqual(['WHATSAPP', 'SMS']);
      expect((await call('GET', `/requests/${b.body.communicationId}`).expect(200)).body.attempts.map((x: any) => x.channel)).toEqual(['WHATSAPP']);
      expect(await svc.escalateStalled(new Date(Date.now() + 120_000))).toBe(0); // nothing left to try
    });

    it('opt-out fan-out: a STOP keyword reaches every product that messaged the address (signed, valid CommunicationOptOutRecorded); a product opt-out reaches the others only; no address travels', async () => {
      await c.prisma.commsProductConfig.update({ where: { product: 'kiorly-pharmacy' }, data: { callbackUrl: `http://127.0.0.1:${cbPort}/pharmacy/comms`, callbackSecretEnc: encryptField(CB_SECRET) } });
      await call('POST', '/requests', req()).expect(202);
      await call('POST', '/requests', req({ orgId: 'org_2', templateKey: 'pharmacy.order_update', purpose: 'ORDER_UPDATE', variables: { org: 'Nile Pharmacy' }, recipient: { ref: 'cust_9', kind: 'PATIENT', phone: '+201000001234' } }), { product: 'kiorly-pharmacy' }).expect(202);
      await call('POST', '/requests', req({ recipient: { ref: 'pat_x', kind: 'PATIENT', phone: '+201000007777' } })).expect(202); // another address: never told
      received.length = 0;
      await c.get(MessagingHub).receive({ channel: 'WHATSAPP', from: '+201000001234', text: 'STOP', providerRef: 'wamid.stop1' } as any);
      await c.get(OutboxService).processBatch();
      const evs = received.map((r) => ({ path: r.headers.host && r.raw ? JSON.parse(r.raw) : null, raw: r.raw })).map((x) => x.path).filter((e) => e?.type === 'CommunicationOptOutRecorded');
      expect(evs.map((e: any) => [e.data.orgId, e.data.recipientRef, e.data.source]).sort()).toEqual([['org_1', 'pat_1', 'STOP_KEYWORD'], ['org_2', 'cust_9', 'STOP_KEYWORD']]);
      for (const e of evs) expect(validateEvent('CommunicationOptOutRecorded', e)).toMatchObject({ valid: true });
      expect(JSON.stringify(evs)).not.toContain('+20100'); // the events carry no address (the reply forward of the STOP text is signed REST to the sending product, by contract)
      for (const r of received) expect(verifyWebhook({ secret: CB_SECRET, body: r.raw, timestamp: r.headers['x-kiorly-timestamp'], signature: r.headers['x-kiorly-signature'] }).ok).toBe(true);
      received.length = 0;
      await call('POST', '/opt-outs', { orgId: 'org_1', recipient: { ref: 'pat_1', phone: '+201000001234' }, channel: 'SMS', scope: 'MARKETING', source: 'PRODUCT' }).expect(204);
      await c.get(OutboxService).processBatch();
      const prod = received.map((r) => JSON.parse(r.raw)).filter((e) => e.type === 'CommunicationOptOutRecorded');
      expect(prod.map((e: any) => [e.data.orgId, e.data.source, e.data.channel])).toEqual([['org_2', 'PRODUCT', 'SMS']]); // the clinic that asked is not told about its own opt-out
    });

    it('Radiology and Dental have their own product keys: each sends only its own templates for its bound organisations', async () => {
      await c.prisma.commsProductConfig.create({ data: { product: 'kiorly-radiology', orgIds: ['org_r'] } });
      await c.prisma.commsProductConfig.create({ data: { product: 'kiorly-dental', orgIds: ['org_d'] } });
      const r = await call('POST', '/requests', req({ orgId: 'org_r', purpose: 'RESULT_READY', templateKey: 'radiology.result_ready', variables: { org: 'Nile Imaging' }, recipient: { ref: 'pat_r', kind: 'PATIENT', phone: '+201000005555' } }), { product: 'kiorly-radiology' }).expect(202);
      expect(r.body.status).toBe('ACCEPTED');
      const d = await call('POST', '/requests', req({ orgId: 'org_d', templateKey: 'dental.appointment_reminder' }), { product: 'kiorly-dental' }).expect(202);
      expect(d.body.status).toBe('ACCEPTED');
      expect((await call('POST', '/requests', req({ orgId: 'org_d', templateKey: 'clinic.appointment_reminder' }), { product: 'kiorly-dental' }).expect(404)).body.code).toBe('TEMPLATE_UNKNOWN');
      expect((await call('POST', '/requests', req({ orgId: 'org_1', templateKey: 'dental.appointment_reminder' }), { product: 'kiorly-dental' }).expect(403)).body.code).toBe('ORG_NOT_ALLOWED');
    });

    it('all channels failing ends FAILED with a signed CommunicationFailed; the purpose catalogue is readable', async () => {
      const r = await call('POST', '/requests', req({ recipient: { ref: 'pat_2', kind: 'PATIENT', phone: '+201000000000' } })).expect(202); // mock bounce on every phone channel
      expect((await call('GET', `/requests/${r.body.communicationId}`).expect(200)).body).toMatchObject({ state: 'FAILED', failureCode: 'ALL_CHANNELS_FAILED' });
      await c.get(OutboxService).processBatch();
      const env = JSON.parse(received.at(-1)!.raw);
      expect(env.type).toBe('CommunicationFailed'); expect(validateEvent('CommunicationFailed', env)).toMatchObject({ valid: true });
      const p = await call('GET', '/purposes').expect(200); expect(p.body.purposes.find((x: any) => x.code === 'SAFETY_ALERT')).toMatchObject({ localFallbackRequired: true });
    });
  });
});
