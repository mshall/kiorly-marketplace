import { validateEvent } from '@kiorly/contracts';
import { createCtx, TestCtx } from '../test/harness';
import { FakePartner } from '../test/fake-partner';

/**
 * G-P1-07, Lab merges (contracts 1.42.0; flag kiorly.lab_identity_events, launch-locked, default OFF). Kiorly holds no Lab patient id, so the Clinic merge rules read:
 * a merged Lab id resolves to its survivor, and a lab result NEVER reaches an account other than the one that placed the order: it is held, an alert is raised,
 * the Lab is told (signed), and a super admin delivers it to the order's account or rejects it; every step audited. Synthetic data only.
 */
const NOW = () => new Date().toISOString();
describe('G-P1-07 Lab identity events: survivor resolution and held results', () => {
  let c: TestCtx; let lab: FakePartner; let sa: Record<string, string>; let sa2: Record<string, string>; let ops: Record<string, string>; let amira: Record<string, string>; let bilal: Record<string, string>;
  beforeAll(async () => { c = await createCtx(); lab = await new FakePartner('lab').start(); });
  afterAll(async () => { await c.close(); await lab.stop(); });
  const gate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(sa).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  beforeEach(async () => {
    await c.reset(); lab.reset();
    sa = await c.as('sa1', { roles: ['super_admin', 'ops_admin'] }); sa2 = await c.as('sa2', { roles: ['super_admin', 'ops_admin'] }); ops = await c.as('ops1', { roles: ['ops_admin'] });
    amira = await c.as('sub_amira'); bilal = await c.as('sub_bilal');
    for (const [who, name] of [[amira, 'Amira Synthetic'], [bilal, 'Bilal Synthetic']] as const) {
      await c.http().put('/api/v1/me/profile').set(who).send({ nameEn: name }).expect(200);
      await c.http().put('/api/v1/me/record-sharing/LAB_RESULTS').set(who).send({ granted: true }).expect(200);
    }
    await gate('kiorly.diagnostic_wallet');
    // amira placed this order on Kiorly (the Lab's order id is the booking's partnerOrderId)
    await c.prisma.labBooking.create({ data: { id: 'kx_lb_1', sub: 'sub_amira', labId: 'lab_1', tests: [], collectionType: 'WALK_IN', slotStartsAt: new Date(), slotEndsAt: new Date(), status: 'SUBMITTED', subtotalMinor: 0, totalMinor: 0, partnerOrderId: 'ord_1' } });
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
  });
  const structured = (patientRef: string, o: Record<string, unknown> = {}) => {
    const e = lab.event('LabStructuredResultsShared', { reportId: 'rep_1', orderId: 'ord_1', reportVersion: 1, patientRef, consentToken: 'ct_synthetic', verifyRef: 'vr_synthetic_0000000000a', performingLab: { labId: 'lab_1', name: 'Nile Lab (synthetic)' }, releasedAt: NOW(),
      items: [{ testCode: 'GLU', analyteName: 'Glucose', valueType: 'NUMERIC', value: 90, unit: 'mg/dL', refLow: 70, refHigh: 100, flag: 'NORMAL' }], ...o }, { aggregateId: String(o.reportId ?? 'rep_1'), eventId: `ev_${Math.random().toString(36).slice(2)}` });
    return c.http().post(e.path).set(e.headers).send(e.body);
  };
  const merge = (survivor: string, merged: string) => {
    const e = lab.event('PatientIdentityMerged', { survivorPatientId: survivor, mergedPatientId: merged, mergeId: `mrg_${merged}`, eventVersion: 1, tenantId: 'lab_org_1', correlationId: `merge:${merged}`, aggregateType: 'PatientIdentity', aggregateId: survivor }, { aggregateId: survivor, aggregateType: 'PatientIdentity', eventId: `evt_patmerge_${merged}` });
    return c.http().post(e.path).set(e.headers).send(e.body);
  };
  const stored = async (sub: string) => c.prisma.sharedRecord.count({ where: { sub, kind: 'LAB_STRUCTURED', status: 'ACTIVE' } });
  const notices = (type: string) => lab.resultDeliveryEvents.filter((e) => e.type === type);

  it('flag OFF (default): behaviour unchanged: a Lab merge is acknowledged only, and the result follows its reference (the risk the flag closes)', async () => {
    expect((await merge('lab_pat_new', 'lab_pat_old')).body.status).toBe('IGNORED');
    expect(await c.prisma.labPatientMerge.count()).toBe(0);
    expect((await structured('sub_bilal')).body.status).toBe('APPLIED');
    expect([await stored('sub_amira'), await stored('sub_bilal')]).toEqual([0, 1]);
    expect(await c.prisma.labResultHold.count()).toBe(0);
  });

  it('flag ON: the order owner gets the result and nobody else; a result naming another account is held, placed nowhere, audited, alerted and the Lab is told (signed, ids only)', async () => {
    await gate('kiorly.lab_identity_events');
    expect((await structured('sub_amira')).body.status).toBe('APPLIED');
    expect([await stored('sub_amira'), await stored('sub_bilal')]).toEqual([1, 0]);
    expect((await structured('sub_bilal', { reportId: 'rep_2' })).body.status).toBe('APPLIED');
    expect(await c.prisma.sharedRecord.count({ where: { sourceRef: 'rep_2' } })).toBe(0); // in no account
    const h = await c.prisma.labResultHold.findFirstOrThrow();
    expect(h).toMatchObject({ status: 'HELD', ownerSub: 'sub_amira', orderId: 'ord_1', reportId: 'rep_2', labNotice: 'SENT' });
    expect(h.payloadEnc).toMatch(/^v1\./); expect(h.namedRefSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await c.prisma.auditLog.count({ where: { action: 'lab.result_held' } })).toBe(1);
    const [n] = notices('LabResultDeliveryHeld');
    expect(validateEvent('LabResultDeliveryHeld', n).valid).toBe(true);
    expect(n.data).toMatchObject({ holdId: h.id, orderId: 'ord_1', reportId: 'rep_2', reasonCode: 'ACCOUNT_MISMATCH' });
    expect(JSON.stringify(n)).not.toMatch(/sub_|Glucose|"value"/);
    expect(lab.labOrderEvents).toEqual([]); // the Lab's result-delivery inbox, not its order-events inbox
    expect((await structured('sub_bilal', { reportId: 'rep_2' })).body.status).toBe('APPLIED'); // a replay is held once
    expect(await c.prisma.labResultHold.count()).toBe(1);
    expect((await c.http().get('/api/v1/admin/lab/result-holds/count').set(sa).expect(200)).body).toEqual({ held: 1 });
  });

  it('a Lab merge is recorded once; a result naming the merged Lab id resolves to the survivor, and the hold carries the Lab merge id', async () => {
    await gate('kiorly.lab_identity_events');
    expect((await merge('lab_pat_new', 'lab_pat_old')).body.status).toBe('APPLIED');
    expect((await merge('lab_pat_new', 'lab_pat_old')).body.status).not.toBe('ERROR');
    expect(await c.prisma.labPatientMerge.count()).toBe(1);
    expect((await structured('lab_pat_old')).body.status).toBe('APPLIED');
    expect(await c.prisma.labResultHold.findFirstOrThrow()).toMatchObject({ mergeId: 'mrg_lab_pat_old', status: 'HELD' }); // the survivor is not the order's account
    expect(notices('LabResultDeliveryHeld')[0].data.mergeId).toBe('mrg_lab_pat_old');
  });

  it('review: super admin only; DELIVER places it in the order owner\'s account (never the named one), REJECT places it nowhere; both need a note, are final, audited, and the Lab hears the outcome', async () => {
    await gate('kiorly.lab_identity_events');
    await structured('sub_bilal', { reportId: 'rep_2' }); await structured('sub_bilal', { reportId: 'rep_3' });
    const [h3, h2] = (await c.http().get('/api/v1/admin/lab/result-holds?status=HELD').set(sa).expect(200)).body;
    expect(JSON.stringify([h2, h3])).not.toMatch(/sub_|ownerSub|payload/); // opaque ids only
    await c.http().get('/api/v1/admin/lab/result-holds').set(ops).expect(403);
    await c.http().post(`/api/v1/admin/lab/result-holds/${h2.id}/decision`).set(ops).send({ decision: 'DELIVER', note: 'checked' }).expect(403);
    expect((await c.http().post(`/api/v1/admin/lab/result-holds/${h2.id}/decision`).set(sa).send({ decision: 'DELIVER' }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    expect((await c.http().post(`/api/v1/admin/lab/result-holds/${h2.id}/decision`).set(sa).send({ decision: 'MOVE', note: 'x y z' }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    expect((await c.http().post(`/api/v1/admin/lab/result-holds/${h2.id}/decision`).set(sa).send({ decision: 'DELIVER', note: 'Lab confirmed the order is Amira\'s' }).expect(200)).body).toMatchObject({ status: 'DELIVERED', placed: 'APPLIED', labNotice: 'SENT' });
    expect(await c.prisma.sharedRecord.count({ where: { sub: 'sub_amira', sourceRef: 'rep_2' } })).toBe(1);
    expect(await c.prisma.sharedRecord.count({ where: { sub: 'sub_bilal' } })).toBe(0);
    expect((await c.http().post(`/api/v1/admin/lab/result-holds/${h3.id}/decision`).set(sa2).send({ decision: 'REJECT', note: 'wrong patient at the Lab' }).expect(200)).body.status).toBe('REJECTED');
    expect(await c.prisma.sharedRecord.count({ where: { sourceRef: 'rep_3' } })).toBe(0);
    expect((await c.http().post(`/api/v1/admin/lab/result-holds/${h3.id}/decision`).set(sa).send({ decision: 'DELIVER', note: 'again' }).expect(409)).body.code).toBe('HOLD_ALREADY_DECIDED');
    expect((await c.prisma.labResultHold.findMany()).map((h) => h.payloadEnc)).toEqual([null, null]); // the held copy is dropped once decided
    expect((await c.prisma.auditLog.findMany({ where: { action: { in: ['lab.result_hold_delivered', 'lab.result_hold_rejected'] } } })).map((a) => a.actor).sort()).toEqual(['sa1', 'sa2']);
    const resolved = notices('LabResultDeliveryResolved');
    expect(resolved.map((e) => [e.data.holdId, e.data.resolution])).toEqual([[h2.id, 'DELIVERED_TO_ORDER_ACCOUNT'], [h3.id, 'REJECTED']]);
    for (const e of resolved) expect(validateEvent('LabResultDeliveryResolved', e).valid).toBe(true);
    expect((await c.http().get('/api/v1/admin/lab/result-holds/count').set(sa).expect(200)).body).toEqual({ held: 0 });
  });

  it('the Lab refusing the notice is recorded as FAILED and can be sent again (audited); the hold itself stands', async () => {
    await gate('kiorly.lab_identity_events');
    lab.resultDeliveryMode = 'reject';
    await structured('sub_bilal', { reportId: 'rep_2' });
    const h = await c.prisma.labResultHold.findFirstOrThrow();
    expect(h).toMatchObject({ status: 'HELD', labNotice: 'FAILED' });
    lab.resultDeliveryMode = undefined;
    expect((await c.http().post(`/api/v1/admin/lab/result-holds/${h.id}/notify-lab`).set(sa).expect(200)).body).toEqual({ labNotice: 'SENT' });
    expect(await c.prisma.auditLog.count({ where: { action: 'lab.result_hold_notice_resent' } })).toBe(1);
  });

  it('a result for an order Kiorly did not book follows its reference as before (nothing to compare with)', async () => {
    await gate('kiorly.lab_identity_events');
    expect((await structured('sub_bilal', { orderId: 'ord_not_kiorex', reportId: 'rep_9' })).body.status).toBe('APPLIED');
    expect(await stored('sub_bilal')).toBe(1);
    expect(await c.prisma.labResultHold.count()).toBe(0);
  });
});
