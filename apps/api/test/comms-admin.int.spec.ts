import { createServer } from 'node:http';
import { signControlPlaneRequest, verifyWebhook } from '@kiorly/contracts';
import { CommsService } from '@kiorly/platform/comms/comms-public';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { createCtx, TestCtx } from './harness';

/** ADR-101 step 7: template and sender-profile maker-checker; a product's own template key becomes usable once approved; the ops views never show contact data. */
describe('ADR-101 comms admin: templates, sender profiles, ops view', () => {
  let c: TestCtx; let A: Record<string, string>; let B: Record<string, string>; let ops: Record<string, string>;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    jest.spyOn(c.get(MessagingHub), 'quietUntil').mockResolvedValue(null); // these tests are not about quiet hours (21:00-09:00 Cairo on the wall clock made them fail at night); quiet hours have their own unit test
    await c.reset();
    A = await c.as('sa_a', { roles: ['super_admin'] }); B = await c.as('sa_b', { roles: ['super_admin'] }); ops = await c.as('ops_1', { roles: ['ops_admin'] });
    await c.prisma.commsProductConfig.create({ data: { product: 'kiorly-dental', orgIds: ['org_d'] } });
    await c.prisma.flagGateEvidence.create({ data: { flagKey: 'kiorly.comms_ingress', gateId: 'TEST-FIXTURE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/fixture', recordedBy: 'TEST_FIXTURE' } }); c.flags.invalidate();
  });
  const BASE = '/api/v1/admin/comms';
  const tpl = (over: Record<string, unknown> = {}) => ({ key: 'dental.appointment_reminder', purposes: ['APPOINTMENT_REMINDER'], variables: { org: 'orgName', clinician: 'professionalName', date: 'date', time: 'time' }, required: ['org', 'date', 'time'], textEn: 'Your dental visit at {org} is on {date} at {time}. Details in the app.', textAr: 'موعد الأسنان في {org} يوم {date} الساعة {time}. التفاصيل في التطبيق.', subjectEn: 'Dental visit', subjectAr: 'موعد الأسنان', ...over });
  const send = (body: Record<string, unknown>) => {
    const path = '/api/v1/comms/v1/requests'; const raw = JSON.stringify(body);
    const s = signControlPlaneRequest({ productKey: 'ff_kiorly-dental_dev', productSecret: 'ff_dev_secret_change_me', method: 'POST', path, body: raw } as any);
    return c.http().post(path).set(s.headers).set('Idempotency-Key', String(body.idempotencyKey)).set('content-type', 'application/json').send(raw);
  };
  const req = { idempotencyKey: 'dental:rem:apt_1', orgId: 'org_d', purpose: 'APPOINTMENT_REMINDER', templateKey: 'dental.appointment_reminder', locale: 'en', recipient: { ref: 'pat_d', kind: 'PATIENT', phone: '+201000004444' }, variables: { org: 'Nile Dental', date: '12 Jan', time: '10:00' }, deepLink: { kind: 'APPOINTMENT', ref: 'apt_00000001' }, consent: { basis: 'TRANSACTIONAL' } };

  it('new wording of a catalogue key is proposed, refused when invalid or ad hoc, approved only by a different super admin, and then used for real sends', async () => {
    expect((await send(req).expect(202)).body.status).toBe('ACCEPTED'); // the built-in wording first
    expect((await c.http().post(`${BASE}/templates`).set(A).send(tpl({ key: 'dental.reminder_whatsapp' })).expect(422)).body.code).toBe('TEMPLATE_UNKNOWN'); // ad-hoc key (contracts 1.33.0)
    expect((await c.http().post(`${BASE}/templates`).set(A).send(tpl({ variables: { time: 'time' }, required: ['time'], textEn: 'At {time}', textAr: 'الساعة {time}' })).expect(422)).body.code).toBe('TEMPLATE_VARIABLE_NOT_ALLOWED'); // catalogue variables are fixed
    await c.http().post(`${BASE}/templates`).set(ops).send(tpl()).expect(403);
    expect((await c.http().post(`${BASE}/templates`).set(A).send(tpl({ variables: { patientName: 'orgName' } })).expect(422)).body.code).toBe('VALIDATION_FAILED'); // personal-looking key
    expect((await c.http().post(`${BASE}/templates`).set(A).send(tpl({ textEn: 'At {time} with {doctor}' })).expect(422)).body.code).toBe('TEMPLATE_VARIABLE_NOT_ALLOWED');
    expect((await c.http().post(`${BASE}/templates`).set(A).send(tpl({ textEn: 'Your HbA1c 9.1 mg/dl diabetes check at {time}' })).expect(422)).body.code).toBe('PHI_NOT_ALLOWED');
    const p = (await c.http().post(`${BASE}/templates`).set(A).send(tpl()).expect(201)).body;
    expect(p).toMatchObject({ status: 'PENDING', version: 2 });
    expect((await c.http().post(`${BASE}/templates/${p.id}/decision`).set(A).send({ decision: 'APPROVE' }).expect(403)).body.code).toBe('TWO_PERSON_RULE');
    await c.http().post(`${BASE}/templates/${p.id}/decision`).set(B).send({ decision: 'APPROVE' }).expect(200);
    expect((await send({ ...req, idempotencyKey: 'dental:rem:apt_2' }).expect(202)).body.status).toBe('ACCEPTED');
    const logs = await c.prisma.messageLog.findMany({ where: { templateId: 'dental.appointment_reminder' }, orderBy: { createdAt: 'asc' } });
    expect(logs.at(-1)!.body).toBe('Your dental visit at Nile Dental is on 12 Jan at 10:00. Details in the app.'); // the approved wording (mock mode keeps the rendered body)
    const p2 = (await c.http().post(`${BASE}/templates`).set(A).send(tpl({ textEn: 'Visit at {time}.' })).expect(201)).body;
    await c.http().post(`${BASE}/templates/${p2.id}/decision`).set(B).send({ decision: 'REJECT' }).expect(400); // reason required
    await c.http().post(`${BASE}/templates/${p2.id}/decision`).set(B).send({ decision: 'REJECT', note: 'wording' }).expect(200);
    expect((await c.http().get(`${BASE}/templates?key=dental.appointment_reminder`).set(ops).expect(200)).body.map((x: any) => x.status).sort()).toEqual(['ACTIVE', 'REJECTED']);
    expect(await c.prisma.auditLog.count({ where: { action: { in: ['comms.template_proposed', 'comms.template_approved', 'comms.template_rejected'] } } })).toBe(4);
  });

  it('sender profiles: validated, two-person approval, one ACTIVE per organisation and market', async () => {
    expect((await c.http().post(`${BASE}/senders`).set(A).send({ orgId: 'org_d', emailFromName: 'Evil <x@y>' }).expect(422)).body.code).toBe('VALIDATION_FAILED');
    const s1 = (await c.http().post(`${BASE}/senders`).set(A).send({ orgId: 'org_d', emailFromName: 'Nile Dental via Kiorly', replyTo: 'front@niledental.test', smsSenderId: 'NileDental' }).expect(201)).body;
    await c.http().post(`${BASE}/senders/${s1.id}/decision`).set(A).send({ decision: 'APPROVE' }).expect(403);
    await c.http().post(`${BASE}/senders/${s1.id}/decision`).set(B).send({ decision: 'APPROVE' }).expect(200);
    const s2 = (await c.http().post(`${BASE}/senders`).set(B).send({ orgId: 'org_d', emailFromName: 'Nile Dental' }).expect(201)).body;
    await c.http().post(`${BASE}/senders/${s2.id}/decision`).set(A).send({ decision: 'APPROVE' }).expect(200);
    const all = (await c.http().get(`${BASE}/senders?orgId=org_d`).set(ops).expect(200)).body;
    expect(all.filter((x: any) => x.status === 'ACTIVE')).toHaveLength(1);
    // the ACTIVE profile reaches the adapters with every send for that organisation
    const hub = c.get(MessagingHub); const seen: any[] = []; const orig = hub.send.bind(hub);
    const spy = jest.spyOn(hub, 'send').mockImplementation(async (m: any) => { seen.push(m); return orig(m); });
    try {
      expect((await send({ ...req, idempotencyKey: 'dental:sender:1', purpose: 'APPOINTMENT_CONFIRMATION', templateKey: 'dental.appointment_confirmation', recipient: { ref: 'pat_d', kind: 'PATIENT', email: 'p@nile.test' } }).expect(202)).body.status).toBe('ACCEPTED');
      expect(seen.at(-1)).toMatchObject({ channel: 'EMAIL', sender: { emailFromName: 'Nile Dental', replyTo: null, smsSenderId: null } });
    } finally { spy.mockRestore(); }
  });

  it('ops view lists communications without contact data; shadow parity counts what would be sent and what is suppressed', async () => {
    const p = (await c.http().post(`${BASE}/templates`).set(A).send(tpl()).expect(201)).body;
    await c.http().post(`${BASE}/templates/${p.id}/decision`).set(B).send({ decision: 'APPROVE' }).expect(200);
    await send({ ...req, idempotencyKey: 'dental:shadow:1', dryRun: true }).expect(202);
    await send({ ...req, idempotencyKey: 'dental:shadow:2', dryRun: true, dedupe: { key: 'x', windowSeconds: 60 } }).expect(202);
    await send({ ...req, idempotencyKey: 'dental:shadow:3', dryRun: true, dedupe: { key: 'x', windowSeconds: 60 } }).expect(202);
    const list = (await c.http().get(`${BASE}/communications?product=kiorly-dental`).set(ops).expect(200)).body;
    expect(list).toHaveLength(3); expect(JSON.stringify(list)).not.toMatch(/\+20100|10:00|apt_0000/);
    const from = new Date(Date.now() - 3600_000).toISOString(); const to = new Date(Date.now() + 3600_000).toISOString();
    const par = (await c.http().get(`${BASE}/shadow-parity?product=kiorly-dental&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`).set(ops).expect(200)).body;
    expect(par.purposes).toEqual([{ purpose: 'APPOINTMENT_REMINDER', total: 3, wouldSend: 2, suppressed: { DEDUPED: 1 } }]);
    await c.http().get(`${BASE}/communications`).set(await c.as('p1')).expect(403);
  });

  it('ops sets a product callback with a secret REFERENCE (values refused, never shown); the next delivery callback is signed with the referenced secret', async () => {
    const got: Array<{ headers: any; raw: string }> = [];
    const srv = createServer((rq, rs) => { let raw = ''; rq.on('data', (d) => (raw += d)); rq.on('end', () => { got.push({ headers: rq.headers, raw }); rs.end('{}'); }); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    process.env.KX_TEST_COMMS_CB_SECRET = 'cb_secret_from_the_store_0123';
    try {
      const url = `http://127.0.0.1:${(srv.address() as any).port}/api/v1/webhooks/kiorex/communications`;
      await c.http().put(`${BASE}/products/kiorly-dental`).set(ops).send({ callbackUrl: url }).expect(403);
      expect((await c.http().put(`${BASE}/products/kiorly-dental`).set(A).send({ callbackUrl: url, callbackSecretRef: 'Q9wErTyUiOpAsDfGhJkLzXcVbNm1234567890' }).expect(422)).body.code).toBe('VALIDATION_FAILED'); // an opaque token (a value, not a reference) is refused
      await c.http().put(`${BASE}/products/kiorly-nope`).set(A).send({ callbackUrl: url }).expect(404);
      const set = (await c.http().put(`${BASE}/products/kiorly-dental`).set(A).send({ callbackUrl: url, callbackSecretRef: 'env:KX_TEST_COMMS_CB_SECRET', orgIds: ['org_d'] }).expect(200)).body;
      expect(set).toMatchObject({ product: 'kiorly-dental', callbackUrl: url, callbackSecretRef: 'env:KX_TEST_COMMS_CB_SECRET', callbackSecretSet: true, orgIds: ['org_d'] });
      const listed = JSON.stringify((await c.http().get(`${BASE}/products`).set(ops).expect(200)).body);
      expect(listed).not.toContain('cb_secret_from_the_store');
      const r = await send({ ...req, idempotencyKey: 'dental:cb:1' }).expect(202);
      const att = await c.prisma.communicationAttempt.findFirstOrThrow({ where: { communicationId: r.body.communicationId } });
      await c.prisma.messageLog.update({ where: { id: att.messageLogId! }, data: { status: 'DELIVERED' } });
      await c.get(CommsService).syncStatuses(); await c.get(OutboxService).processBatch();
      expect(got).toHaveLength(1);
      expect(verifyWebhook({ secret: 'cb_secret_from_the_store_0123', body: got[0]!.raw, timestamp: got[0]!.headers['x-kiorly-timestamp'], signature: got[0]!.headers['x-kiorly-signature'] }).ok).toBe(true);
      expect(await c.prisma.auditLog.count({ where: { action: 'comms.product_config' } })).toBe(1);
      expect(JSON.stringify(await c.prisma.auditLog.findMany({ where: { action: 'comms.product_config' } }))).not.toContain('KX_TEST_COMMS_CB_SECRET_VALUE');
    } finally { delete process.env.KX_TEST_COMMS_CB_SECRET; await new Promise((r) => srv.close(r)); }
  });

  it('SUPPLIER_ORDER (contracts 1.32.0): a pharmacy sends a purchase order to a supplier by e-mail with a document reference; a bad reference is refused', async () => {
    await c.prisma.commsProductConfig.create({ data: { product: 'kiorly-pharmacy', orgIds: ['org_p'] } });
    const sendAs = (body: Record<string, unknown>) => { const path = '/api/v1/comms/v1/requests'; const raw = JSON.stringify(body); const s = signControlPlaneRequest({ productKey: 'ff_kiorly-pharmacy_dev', productSecret: 'ff_dev_secret_change_me', method: 'POST', path, body: raw } as any); return c.http().post(path).set(s.headers).set('Idempotency-Key', String(body.idempotencyKey)).set('content-type', 'application/json').send(raw); };
    const po = { idempotencyKey: 'po:2027:001', orgId: 'org_p', purpose: 'SUPPLIER_ORDER', templateKey: 'pharmacy.supplier_order', locale: 'en', recipient: { ref: 'sup_1', kind: 'SUPPLIER', email: 'orders@supplier.test' }, variables: { org: 'Nile Pharmacy', reference: 'PO-2027-001' }, consent: { basis: 'TRANSACTIONAL' } };
    const r = await sendAs(po).expect(202);
    expect(r.body).toMatchObject({ status: 'ACCEPTED', plannedChannels: ['EMAIL'] });
    const log = await c.prisma.messageLog.findFirstOrThrow({ where: { templateId: 'pharmacy.supplier_order' } });
    expect(log).toMatchObject({ channel: 'EMAIL', status: 'SENT' });
    expect((await sendAs({ ...po, idempotencyKey: 'po:2027:002', variables: { org: 'Nile Pharmacy', reference: 'PO 2027/002' } }).expect(422)).body.code).toBe('TEMPLATE_VARIABLE_NOT_ALLOWED');
  });
});
