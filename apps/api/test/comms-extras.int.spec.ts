import { signControlPlaneRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { CommsService } from '@kiorly/platform/comms/comms-public';
import { CommsAdminService } from '@kiorly/platform/comms/comms-admin.service';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import type { MessagingAdapter, OutboundMessage } from '@kiorly/platform/messaging/messaging-public';
import { setCommsSettings } from '@kiorly/platform/channel-config/comms-settings';

/** ADR-101 hub extras on the real app and database: provider order per purpose, cost per message (rate card), the communication audit chain (E48). */
describe('ADR-101 hub extras', () => {
  let c: TestCtx; let ops: Record<string, string>; let sa: Record<string, string>;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { setCommsSettings(null); c.get(MessagingHub).clearAdapters(); await c.close(); });
  beforeEach(async () => {
    jest.spyOn(c.get(MessagingHub), 'quietUntil').mockResolvedValue(null); // these tests are not about quiet hours (21:00-09:00 Cairo on the wall clock made them fail at night); quiet hours have their own unit test
    await c.reset(); setCommsSettings(null); c.get(MessagingHub).clearAdapters();
    ops = await c.as('ops_1', { roles: ['ops_admin'] }); sa = await c.as('sa_1', { roles: ['super_admin'] });
    await c.prisma.commsProductConfig.create({ data: { product: 'kiorly-clinic', orgIds: ['org_1'] } });
    await c.prisma.flagGateEvidence.create({ data: { flagKey: 'kiorly.comms_ingress', gateId: 'TEST-FIXTURE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/fixture', recordedBy: 'TEST_FIXTURE' } });
    await c.flags.invalidate();
  });
  const call = (body: Record<string, unknown>) => {
    const full = '/api/v1/comms/v1/requests'; const raw = JSON.stringify(body);
    const s = signControlPlaneRequest({ productKey: 'ff_kiorly-clinic_dev', productSecret: 'ff_dev_secret_change_me', method: 'POST', path: full, body: raw });
    return c.http().post(full).set(s.headers).set('Idempotency-Key', String(body.idempotencyKey)).set('content-type', 'application/json').send(raw);
  };
  const reminder = (over: Record<string, unknown> = {}) => ({ idempotencyKey: `appt_1:reminder:${Math.random().toString(36).slice(2, 8)}`, orgId: 'org_1', purpose: 'APPOINTMENT_REMINDER', templateKey: 'clinic.appointment_reminder', locale: 'ar',
    recipient: { ref: 'pat_1', kind: 'PATIENT', phone: '+201001234567' }, variables: { org: 'Al Nour', date: '4 March 2027', time: '10:30' }, consent: { basis: 'TRANSACTIONAL' }, ...over });
  const doc = (sms: Record<string, unknown>, wa: Record<string, unknown> = {}) => ({ channels: { sms: { mode: 'simulated', ...sms }, whatsapp_messages: { mode: 'simulated', ...wa } } }) as never;

  it('provider order per purpose reaches the channel adapter with the message; other purposes carry none', async () => {
    const seen: Array<{ templateId: string; order?: string[] }> = [];
    const capture: MessagingAdapter = { channel: 'WHATSAPP', mode: 'mock', send: async (m: OutboundMessage) => { seen.push({ templateId: m.templateId, order: m.providerOrder }); return { ok: true, providerRef: `cap_${seen.length}` }; } } as never;
    c.get(MessagingHub).setAdapter(capture);
    setCommsSettings(doc({}, { purposeOrder: { APPOINTMENT_REMINDER: ['meta'] } }));
    await call(reminder()).expect(202);
    await call({ ...reminder(), purpose: 'APPOINTMENT_CONFIRMATION', templateKey: 'clinic.appointment_confirmation' }).expect(202);
    expect(seen).toEqual([{ templateId: 'clinic.appointment_reminder', order: ['meta'] }, { templateId: 'clinic.appointment_confirmation', order: undefined }]);
  });

  it('cost per message: units and cost on each accepted attempt from the rate card; the usage API and the ops cost report total it; without a rate no cost is shown', async () => {
    setCommsSettings(doc({ rates: { default: { currency: 'EGP', perUnitMinor: 25 } } }, { rates: { default: { currency: 'EGP', perMessageMinor: 40 } } }));
    const a = await call(reminder()).expect(202); // WHATSAPP first
    const b = await call(reminder({ channels: ['SMS'], variables: { org: 'عيادة النور', date: '٤ مارس ٢٠٢٧', time: '10:30' }, locale: 'ar' })).expect(202);
    const atts = await c.prisma.communicationAttempt.findMany({ where: { communicationId: { in: [a.body.communicationId, b.body.communicationId] } }, orderBy: { at: 'asc' } });
    expect(atts.map((x) => [x.channel, x.currency, x.costMinor !== null])).toEqual([['WHATSAPP', 'EGP', true], ['SMS', 'EGP', true]]);
    expect(atts[0]!.costMinor).toBe(40); expect(atts[1]!.costMinor).toBe(25 * atts[1]!.units!);
    const from = new Date(Date.now() - 3600_000).toISOString(); const to = new Date(Date.now() + 3600_000).toISOString();
    const rep = await c.http().get(`/api/v1/admin/comms/costs?from=${from}&to=${to}`).set(ops).expect(200);
    expect(rep.body.totals).toEqual([{ currency: 'EGP', costMinor: 40 + atts[1]!.costMinor! }]);
    expect(rep.body.messagesWithoutRate).toBe(0);
    expect(rep.body.lines.every((l: any) => l.product === 'kiorly-clinic' && l.orgId === 'org_1')).toBe(true);
    expect(JSON.stringify(rep.body)).not.toContain('+20100');
    setCommsSettings(null);
    await call(reminder()).expect(202);
    const rep2 = await c.http().get(`/api/v1/admin/comms/costs?from=${from}&to=${to}`).set(ops).expect(200);
    expect(rep2.body.messagesWithoutRate).toBe(2); // the WHATSAPP line now mixes priced and unpriced attempts: no cost is invented for it
    await c.http().get(`/api/v1/admin/comms/costs?from=${to}&to=${from}`).set(ops).expect(400);
  });

  it('audit chain over comms records: seal, verify ok; editing or deleting a sealed comms row is detected; ops verifies, only super admin seals', async () => {
    await call(reminder()).expect(202); await call(reminder()).expect(202);
    const chain = c.get(CommsAdminService).auditChain;
    const s1 = await chain.seal('test', 0); expect(s1).toMatchObject({ sealed: true });
    expect((await c.http().get('/api/v1/admin/comms/audit/verify').set(ops).expect(200)).body).toMatchObject({ ok: true });
    await c.http().post('/api/v1/admin/comms/audit/seal').set(ops).expect(403);
    await c.http().post('/api/v1/admin/comms/audit/seal').set(sa).expect(200);
    await c.prisma.auditLog.create({ data: { actor: 'x', action: 'growth.something', resource: 'Other', resourceId: 'o1', metadata: {} } }); // a non-comms row never affects the comms chain
    expect((await chain.verify()).ok).toBe(true);
    const row = await c.prisma.auditLog.findFirstOrThrow({ where: { action: { startsWith: 'comms.' } }, orderBy: { createdAt: 'asc' } });
    await c.prisma.auditLog.update({ where: { id: row.id }, data: { metadata: { tampered: true } } });
    expect((await chain.verify()).ok).toBe(false);
    await c.prisma.auditLog.update({ where: { id: row.id }, data: { metadata: row.metadata as never } });
    expect((await chain.verify()).ok).toBe(true);
    await c.prisma.auditLog.delete({ where: { id: row.id } });
    expect((await chain.verify()).ok).toBe(false);
  });

  it('Passport (kiorly-account) sends OTP with the account. prefix by signed request, WhatsApp then SMS; any other purpose is refused; OTP on the event path is refused and the code dropped', async () => {
    await c.prisma.commsProductConfig.create({ data: { product: 'kiorly-account', orgIds: ['passport'] } });
    const sign = (body: Record<string, unknown>) => { const full = '/api/v1/comms/v1/requests'; const raw = JSON.stringify(body); const s = signControlPlaneRequest({ productKey: 'ff_kiorly-account_dev', productSecret: 'ff_dev_secret_change_me', method: 'POST', path: full, body: raw }); return c.http().post(full).set(s.headers).set('Idempotency-Key', String(body.idempotencyKey)).set('content-type', 'application/json').send(raw); };
    const otp = { idempotencyKey: 'otp_01JF9B0001:send', orgId: 'passport', purpose: 'OTP', templateKey: 'account.otp', locale: 'ar', recipient: { ref: 'otp_01JF9B0001', kind: 'PATIENT', phone: '+201001234567' }, variables: { code: '482913' }, consent: { basis: 'SECURITY' } };
    const r = await sign(otp).expect(202);
    expect(r.body.plannedChannels).toEqual(['WHATSAPP', 'SMS']);
    expect((await c.prisma.messageLog.findFirstOrThrow({ where: { templateId: 'account.otp' } })).channel).toBe('WHATSAPP');
    const refused = await sign({ ...otp, idempotencyKey: 'acct_rem_0001', purpose: 'APPOINTMENT_REMINDER', templateKey: 'account.appointment_reminder', consent: { basis: 'TRANSACTIONAL' } });
    expect(refused.status).toBe(403); expect(refused.body.code).toBe('PURPOSE_NOT_ALLOWED');
    const ev = await c.get(CommsService).requestFromEvent('kiorly-clinic', { idempotencyKey: 'clinic_otp_event_1', orgId: 'org_1', purpose: 'OTP', templateKey: 'clinic.otp', recipientRef: 'pat_1', recipientKind: 'PATIENT', contactRef: 'pat_1', variables: { code: '771144' }, consentBasis: 'SECURITY' });
    expect(ev).toBe('APPLIED');
    const row = await c.prisma.communication.findFirstOrThrow({ where: { idempotencyKey: 'clinic_otp_event_1' } });
    expect(row).toMatchObject({ state: 'FAILED', failureCode: 'NO_ROUTE', variablesEnc: null });
    expect(await c.prisma.messageLog.count({ where: { templateId: 'clinic.otp' } })).toBe(0);
  });

  it('OTP codes are not kept: once the OTP communication is final its variables are purged at the next tick', async () => {
    const r = await call({ idempotencyKey: `otp:${Math.random().toString(36).slice(2, 10)}`, orgId: 'org_1', purpose: 'OTP', templateKey: 'clinic.otp', recipient: { ref: 'pat_1', kind: 'PATIENT', phone: '+201001234567' }, variables: { code: '482913' }, consent: { basis: 'SECURITY' } }).expect(202);
    const id = r.body.communicationId;
    expect((await c.prisma.communication.findUniqueOrThrow({ where: { id } })).variablesEnc).not.toBeNull();
    await c.get(MessagingHub).simulateDeliveries(); await c.get(CommsService).syncStatuses();
    await c.get(CommsService).tick();
    const row = await c.prisma.communication.findUniqueOrThrow({ where: { id } });
    expect(row.state).toBe('DELIVERED'); expect(row.variablesEnc).toBeNull();
  });
});
