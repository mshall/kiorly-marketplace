import { createCtx, TestCtx } from '../test/harness';
import { FakePartner } from '../test/fake-partner';

/**
 * G-XP-02 / G-P0-01 (Kiorly side), 2 Dec 2026: the Lab issues a correction as a NEW report id with a higher version for the SAME order. The wallet must stop
 * showing the old value as current: the older version becomes SUPERSEDED whichever of LabReportCorrected and LabStructuredResultsShared arrives first.
 */
describe('lab correction reaches the Diagnostic Wallet', () => {
  let c: TestCtx; let lab: FakePartner; let auth: { Authorization: string }; let admin: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); lab = await new FakePartner('lab').start(); });
  afterAll(async () => { await c.close(); await lab.stop(); });
  beforeEach(async () => {
    await c.reset(); lab.reset();
    auth = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    await c.http().put(`/api/v1/admin/flags/kiorly.diagnostic_wallet/gate`).set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    await c.http().put('/api/v1/me/record-sharing/LAB_RESULTS').set(auth).send({ granted: true }).expect(200);
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
  });
  const structured = (reportId: string, version: number, value: number, orderId = 'ord_1') => {
    const e = lab.event('LabStructuredResultsShared', { reportId, orderId, reportVersion: version, patientRef: 'sub_amira', consentToken: 'ct_synthetic', verifyRef: `vr_${reportId}`, performingLab: { labId: 'lab_1', name: 'Nile Lab' }, releasedAt: new Date().toISOString(),
      items: [{ testCode: 'GLU', analyteName: 'Glucose', valueType: 'NUMERIC', value, unit: 'mg/dL', refLow: 70, refHigh: 100 }] }, { aggregateId: reportId, eventId: `ev_${Math.random()}` });
    return c.http().post(e.path).set(e.headers).send(e.body);
  };
  const corrected = (reportId: string, version: number, orderId = 'ord_1') => { const e = lab.event('LabReportCorrected', { reportId, orderId, reportVersion: version }, { aggregateId: reportId, eventId: `ev_${Math.random()}` }); return c.http().post(e.path).set(e.headers).send(e.body); };
  const row = (sourceRef: string) => c.prisma.sharedRecord.findFirstOrThrow({ where: { kind: 'LAB_STRUCTURED', sourceRef } });

  it('the corrected version (new report id) supersedes version 1 of the same order; another order is untouched', async () => {
    expect((await structured('rep_1', 1, 85)).body.status).toBe('APPLIED');
    expect((await structured('rep_9', 1, 70, 'ord_other')).body.status).toBe('APPLIED');
    expect((await structured('rep_2', 2, 92)).body.status).toBe('APPLIED');
    expect((await row('rep_1')).verifyStatus).toBe('SUPERSEDED');
    expect((await row('rep_2')).verifyStatus).toBe('VERIFIED');
    expect((await row('rep_9')).verifyStatus).toBe('VERIFIED');
    const list = (await c.http().get('/api/v1/me/wallet/reports').set(auth).expect(200)).body.items;
    const oldId = (await row('rep_1')).id; expect(list.find((i: any) => i.verifyStatus === 'VERIFIED' && i.id === oldId)).toBeUndefined();
  });

  it('LabReportCorrected arriving before the new values already retires version 1; a late older version never re-opens it', async () => {
    await structured('rep_1', 1, 85);
    expect((await corrected('rep_2', 2)).body.status).toBe('APPLIED');
    expect((await row('rep_1')).verifyStatus).toBe('SUPERSEDED');
    await structured('rep_2', 2, 92);
    expect((await row('rep_2')).verifyStatus).toBe('VERIFIED');
    await structured('rep_1', 1, 85); // re-delivery of the old version
    expect((await row('rep_1')).verifyStatus).toBe('SUPERSEDED');
  });
});
