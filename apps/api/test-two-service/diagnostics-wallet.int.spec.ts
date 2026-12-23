import { createCtx, futureSlot, TestCtx } from '../test/harness';
import { FakePartner } from '../test/fake-partner';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';

const NOW = () => new Date().toISOString();
const PDF = Buffer.from('%PDF-1.4 synthetic').toString('base64');

describe('Diagnostic Wallet (contracts 1.17.0 consumers, ADR-100; synthetic data only)', () => {
  let c: TestCtx; let lab: FakePartner; let auth: { Authorization: string }; let admin: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); lab = await new FakePartner('lab').start(); });
  afterAll(async () => { await c.close(); await lab.stop(); });
  const gate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  beforeEach(async () => {
    await c.reset(); lab.reset();
    auth = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    await c.http().put('/api/v1/me/consents/MARKETPLACE_PROCESSING').set(auth).send({ granted: true });
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
  });
  const grantScope = () => c.http().put('/api/v1/me/record-sharing/LAB_RESULTS').set(auth).send({ granted: true }).expect(200);
  const structured = (o: any = {}, items?: any[]) => {
    const e = lab.event('LabStructuredResultsShared', { reportId: 'rep_1', orderId: 'ord_1', reportVersion: 1, patientRef: 'sub_amira', consentToken: 'ct_synthetic', verifyRef: 'vr_synthetic', performingLab: { labId: 'lab_1', name: 'Nile Lab', branch: 'Maadi' }, collectedAt: '2027-01-10T08:00:00Z', releasedAt: '2027-01-10T14:00:00Z',
      items: items ?? [{ testCode: 'GLU', loincNum: '2345-7', analyteName: 'Glucose', valueType: 'NUMERIC', value: 90, unit: 'mg/dL', refLow: 70, refHigh: 100, flag: 'NORMAL', method: 'Hexokinase' }], ...o }, { aggregateId: o.reportId ?? 'rep_1', eventId: `ev_${Math.random()}` });
    return c.http().post(e.path).set(e.headers).send(e.body);
  };
  const revoked = (o: any = {}) => { const e = lab.event('LabReportRevoked', { reportId: 'rep_1', orderId: 'ord_1', labId: 'lab_1', patientRef: 'sub_amira', reportVersion: 1, reasonCode: 'WRONG_PATIENT', revokedAt: NOW(), ...o }, { aggregateId: 'rep_1' }); return c.http().post(e.path).set(e.headers).send(e.body); };

  it('fail closed: wallet flag OFF (default), no consent evidence, or a revoked scope store nothing', async () => {
    await grantScope();
    expect((await structured()).body.status).toBe('IGNORED'); // launch-locked flag OFF
    await gate('kiorly.diagnostic_wallet');
    await c.prisma.recordShareConsent.update({ where: { sub_scope: { sub: 'sub_amira', scope: 'LAB_RESULTS' } }, data: { granted: false } });
    expect((await structured()).body.status).toBe('IGNORED'); // patient revoked
    await c.prisma.recordShareConsent.delete({ where: { sub_scope: { sub: 'sub_amira', scope: 'LAB_RESULTS' } } });
    expect((await structured()).body.status).toBe('IGNORED'); // no grant and no booking of that order
    expect((await structured({ patientRef: 'nobody' })).body.status).toBe('UNKNOWN_BOOKING');
    expect((await structured({ consentToken: undefined })).body.status).toBe('IGNORED');
    expect(await c.prisma.sharedRecord.count({ where: { kind: 'LAB_STRUCTURED' } })).toBe(0);
  });

  it('stores originals verbatim with provenance, encrypted; notification and receipt carry no values; idempotent and version-aware', async () => {
    await gate('kiorly.diagnostic_wallet'); await grantScope();
    expect((await structured()).body.status).toBe('APPLIED');
    const row = await c.prisma.sharedRecord.findFirstOrThrow({ where: { kind: 'LAB_STRUCTURED' } });
    // encrypted at rest. Look for plaintext only: random base64url ciphertext can contain two digits such as "90" by chance (full run 3 Dec 2026), never a quote or these words
    expect(row.payloadEnc).toMatch(/^v1\./); expect(row.payloadEnc).not.toMatch(/Glucose|Hexokinase|"value"/);
    expect(row).toMatchObject({ verifyStatus: 'VERIFIED', verifyRef: 'vr_synthetic', reportVersion: 1 });
    const list = (await c.http().get('/api/v1/me/wallet/reports').set(auth).expect(200)).body;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ verifyStatus: 'VERIFIED', performingLab: { name: 'Nile Lab', branch: 'Maadi' }, itemCount: 1 });
    const d = (await c.http().get(`/api/v1/me/wallet/reports/${row.id}`).set(auth).expect(200)).body;
    expect(d.results[0]).toMatchObject({ value: 90, unit: 'mg/dL', refLow: 70, refHigh: 100, method: 'Hexokinase', analyteName: 'Glucose', normalised: { unit: 'g/L', family: 'MASS_CONC' }, performingLab: { labId: 'lab_1' } });
    expect(d.verification).toMatchObject({ status: 'VERIFIED', integrityOnly: true });
    // no values anywhere in notifications or stored receipts
    const notes = JSON.stringify((await c.http().get('/api/v1/me/notifications').set(auth)).body);
    expect(notes).not.toMatch(/Glucose|mg\/dL|Hexokinase|\b90\b/);
    const receipts = JSON.stringify(await c.prisma.webhookReceipt.findMany());
    expect(receipts).not.toMatch(/Hexokinase|mg\/dL|Glucose|ct_synthetic|vr_synthetic/);
    // idempotent re-delivery and an older version change nothing; a newer version replaces
    expect((await structured()).body.status).toBe('IGNORED');
    expect((await structured({ reportVersion: 2 }, [{ analyteName: 'Glucose', loincNum: '2345-7', valueType: 'NUMERIC', value: 95, unit: 'mg/dL', method: 'Hexokinase' }])).body.status).toBe('APPLIED');
    expect((await c.http().get(`/api/v1/me/wallet/reports/${row.id}`).set(auth)).body.results[0].value).toBe(95);
    expect(await c.prisma.sharedRecord.count({ where: { kind: 'LAB_STRUCTURED' } })).toBe(1);
  });

  it('trends: same method + same unit family join (mg/dL with g/L); another method or mmol/L stay separate WITH a reason; originals untouched', async () => {
    await gate('kiorly.diagnostic_wallet'); await grantScope();
    const g = (id: string, at: string, value: number, unit: string, method = 'Hexokinase') => structured({ reportId: id, collectedAt: at }, [{ loincNum: '2345-7', analyteName: 'Glucose', valueType: 'NUMERIC', value, unit, method }]);
    await g('r1', '2027-01-01T08:00:00Z', 90, 'mg/dL'); await g('r2', '2027-02-01T08:00:00Z', 1.0, 'g/L'); await g('r3', '2027-03-01T08:00:00Z', 5.4, 'mmol/L'); await g('r4', '2027-04-01T08:00:00Z', 99, 'mg/dL', 'Glucose oxidase');
    const t = (await c.http().get('/api/v1/me/wallet/trends').set(auth).expect(200)).body.items;
    expect(t).toHaveLength(1);
    expect(t[0].series).toHaveLength(1);
    expect(t[0].series[0].points.map((p: any) => [p.originalValue, p.originalUnit])).toEqual([[90, 'mg/dL'], [1, 'g/L']]);
    expect(t[0].separate.map((s: any) => s.reason).sort()).toEqual(['METHOD_DIFFERS', 'UNIT_FAMILY_DIFFERS']);
    expect(t[0].separate.find((s: any) => s.reason === 'UNIT_FAMILY_DIFFERS')).toMatchObject({ originalValue: 5.4, originalUnit: 'mmol/L' });
  });

  it('LabReportRevoked: vault copies become WITHDRAWN, values are gone, the patient is notified without values, trends exclude it, a replayed old release cannot bring it back', async () => {
    await gate('kiorly.diagnostic_wallet'); await grantScope();
    await structured();
    // a plain lab-link record for the same report (LabResultReleased) is withdrawn too
    await c.prisma.sharedRecord.create({ data: { id: 'kx_rec_link', sub: 'sub_amira', kind: 'LAB_RESULT', sourceRef: 'rep_1', title: 'Lab report', status: 'ACTIVE', reportVersion: 1, verifyStatus: 'VERIFIED', payloadEnc: (await c.prisma.sharedRecord.findFirstOrThrow({ where: { kind: 'LAB_STRUCTURED' } })).payloadEnc } });
    expect((await revoked()).body.status).toBe('APPLIED');
    const rows = await c.prisma.sharedRecord.findMany({ orderBy: { kind: 'asc' } });
    expect(rows.every((r) => r.verifyStatus === 'WITHDRAWN' && r.withdrawnReason === 'WRONG_PATIENT')).toBe(true);
    const rec = (await c.http().get(`/api/v1/me/wallet/reports/${rows.find((r) => r.kind === 'LAB_STRUCTURED')!.id}`).set(auth)).body;
    expect(rec).toMatchObject({ withdrawn: true, results: [] });
    expect(JSON.stringify(rec)).not.toMatch(/Hexokinase|"value":90/);
    expect((await c.http().get('/api/v1/me/wallet/trends').set(auth)).body.items).toEqual([]);
    const notes = (await c.http().get('/api/v1/me/notifications').set(auth)).body;
    expect(notes.some((n: any) => n.kind === 'LAB_REPORT_WITHDRAWN')).toBe(true);
    expect(JSON.stringify(notes)).not.toMatch(/Glucose|mg\/dL/);
    expect((await structured()).body.status).toBe('IGNORED'); // replay of the revoked version
    expect((await revoked()).body.status).toBe('APPLIED'); // idempotent
    expect((await structured({ reportVersion: 2 })).body.status).toBe('APPLIED'); // only a NEWER (corrected) version restores
    expect((await c.prisma.sharedRecord.findFirstOrThrow({ where: { kind: 'LAB_STRUCTURED' } })).verifyStatus).toBe('VERIFIED');
  });

  it('a revocation applies even when the wallet flag is OFF (the safe direction), and for an unknown patient it is acknowledged', async () => {
    await gate('kiorly.diagnostic_wallet'); await grantScope(); await structured();
    await c.flags.revokeGate('t', 'kiorly.diagnostic_wallet', 'test');
    expect((await revoked()).body.status).toBe('APPLIED');
    expect((await c.prisma.sharedRecord.findFirstOrThrow({ where: { kind: 'LAB_STRUCTURED' } })).verifyStatus).toBe('WITHDRAWN');
    expect((await revoked({ patientRef: 'ghost' })).body.status).toBe('UNKNOWN_BOOKING');
  });

  it('revoking the LAB_RESULTS scope deletes the structured copies as well', async () => {
    await gate('kiorly.diagnostic_wallet'); await grantScope(); await structured();
    await c.http().put('/api/v1/me/record-sharing/LAB_RESULTS').set(auth).send({ granted: false }).expect(200);
    expect(await c.prisma.sharedRecord.count({ where: { kind: 'LAB_STRUCTURED', status: 'ACTIVE' } })).toBe(0);
  });

  it('external upload is always UNVERIFIED, OCR is OFF (and never proof)', async () => {
    await c.http().post('/api/v1/me/wallet/external-reports').set(auth).send({ fileName: 'x.pdf', mimeType: 'application/pdf', contentBase64: PDF }).expect(403); // wallet flag OFF
    await gate('kiorly.diagnostic_wallet');
    const up = (await c.http().post('/api/v1/me/wallet/external-reports').set(auth).send({ fileName: 'outside.pdf', mimeType: 'application/pdf', contentBase64: PDF }).expect(201)).body;
    expect(up).toMatchObject({ verifyStatus: 'UNVERIFIED', ocr: { enabled: false, notProof: true } });
    const rep = (await c.http().get('/api/v1/me/wallet/reports').set(auth)).body.items.find((i: any) => i.kind === 'UPLOAD');
    expect(rep).toMatchObject({ verifyStatus: 'UNVERIFIED', source: 'PATIENT' });
    const v = (await c.http().get('/api/v1/me/vault').set(auth)).body.items.find((i: any) => i.kind === 'UPLOAD');
    expect(v.verifyStatus).toBe('UNVERIFIED');
    await c.http().post(`/api/v1/me/wallet/external-reports/${up.id}/ocr`).set(auth).expect(403).expect((r) => expect(r.body.key).toBe('kiorly.wallet_ocr'));
    await gate('ai_assistant').catch(() => undefined); await gate('kiorly.wallet_ocr');
    await c.http().post(`/api/v1/me/wallet/external-reports/${up.id}/ocr`).set(auth).expect(503).expect((r) => expect(r.body.code).toBe('OCR_NOT_CONFIGURED'));
  });

  it('family: a guardian sees a dependant profile, a caregiver gets expiring read-only access that the owner can revoke', async () => {
    await gate('kiorly.diagnostic_wallet'); await grantScope(); await structured();
    const dep = (await c.http().post('/api/v1/me/dependants').set(auth).send({ nameEn: 'Kid Samy', dateOfBirth: '2022-05-05', relationship: 'CHILD' }).expect(201)).body;
    const rec = await c.prisma.sharedRecord.findFirstOrThrow({ where: { kind: 'LAB_STRUCTURED' } });
    expect((await c.http().get(`/api/v1/me/wallet/reports?dependantId=${dep.id}`).set(auth)).body.items).toHaveLength(0);
    await c.http().post(`/api/v1/me/wallet/records/${rec.id}/assign`).set(auth).send({ dependantId: dep.id }).expect(200);
    expect((await c.http().get(`/api/v1/me/wallet/reports?dependantId=${dep.id}`).set(auth)).body.items).toHaveLength(1);
    expect((await c.http().get('/api/v1/me/wallet/reports').set(auth)).body.items).toHaveLength(0);
    const other = await c.as('sub_other'); await c.http().put('/api/v1/me/profile').set(other).send({ nameEn: 'Other' }).expect(200);
    await c.http().get(`/api/v1/me/wallet/reports?dependantId=${dep.id}`).set(other).expect(404); // not their dependant
    await c.http().post(`/api/v1/me/wallet/records/${rec.id}/assign`).set(auth).send({}).expect(200); // back to self
    await c.http().get('/api/v1/me/wallet/reports?ownerSub=sub_amira').set(other).expect(403); // no grant yet
    const g = (await c.http().post('/api/v1/me/wallet/caregivers').set(auth).send({ caregiverSub: 'sub_other', days: 7 }).expect(201)).body;
    const seen = (await c.http().get('/api/v1/me/wallet/reports?ownerSub=sub_amira').set(other).expect(200)).body;
    expect(seen).toMatchObject({ access: 'CAREGIVER' }); expect(seen.items).toHaveLength(1);
    await c.http().post('/api/v1/me/wallet/shares').set(other).send({ recordIds: [rec.id] }).expect(404); // a caregiver reads, never shares outward (own wallet has no such record)
    await c.prisma.walletCaregiver.update({ where: { id: g.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await c.http().get('/api/v1/me/wallet/reports?ownerSub=sub_amira').set(other).expect(403); // expired
    const g2 = (await c.http().post('/api/v1/me/wallet/caregivers').set(auth).send({ caregiverSub: 'sub_other' }).expect(201)).body;
    await c.http().delete(`/api/v1/me/wallet/caregivers/${g2.id}`).set(auth).expect(200);
    await c.http().get('/api/v1/me/wallet/reports?ownerSub=sub_amira').set(other).expect(403); // revoked
  });

  it('D-69: wallet share requires explicit LAB_RESULTS opt-in (default deny), enforces the declared profile scope and returns only a redacted minimum-necessary view', async () => {
    await gate('kiorly.diagnostic_wallet');
    // an uploaded report exists, but there is no record-share opt-in: creating a share is refused and writes no row
    const up = (await c.http().post('/api/v1/me/wallet/external-reports').set(auth).send({ fileName: 'outside.pdf', mimeType: 'application/pdf', contentBase64: PDF }).expect(201)).body;
    expect((await c.http().post('/api/v1/me/wallet/shares').set(auth).send({ recordIds: [up.id] }).expect(403)).body.code).toBe('DIAGNOSTICS_OPT_IN_REQUIRED');
    expect(await c.prisma.walletShare.count()).toBe(0);

    await grantScope();
    await structured();
    const rec = await c.prisma.sharedRecord.findFirstOrThrow({ where: { kind: 'LAB_STRUCTURED' } });
    const s = (await c.http().post('/api/v1/me/wallet/shares').set(auth).send({ recordIds: [rec.id], hours: 2 }).expect(201)).body;
    const view = (await c.http().get(`/api/v1/wallet/shared/${s.token}`).expect(200)).body;
    expect(view.items[0].id).toBe('item-1'); // opaque per-response id, not the internal SharedRecord id
    expect(view.items[0].results[0]).toEqual({ analyteName: 'Glucose', value: 90, unit: 'mg/dL', refLow: 70, refHigh: 100, flag: 'NORMAL', method: 'Hexokinase', normalised: { value: 0.9, unit: 'g/L' } });
    const json = JSON.stringify(view);
    for (const forbidden of ['kx_rec', rec.id, 'rep_1', 'vr_synthetic', 'lab_1', 'sub_amira', 'Amira', 'dependantId', 'reportId', 'verifyRef', 'recordId', 'testCode', 'loincNum', 'analyteKey', 'hasFile']) expect(json).not.toContain(forbidden);

    // declared scope: once the record moves to a dependant profile it leaves the self share; a dependant share shows only that profile
    const dep = (await c.http().post('/api/v1/me/dependants').set(auth).send({ nameEn: 'Kid Samy', dateOfBirth: '2022-05-05', relationship: 'CHILD' }).expect(201)).body;
    await c.http().post(`/api/v1/me/wallet/records/${rec.id}/assign`).set(auth).send({ dependantId: dep.id }).expect(200);
    expect((await c.http().get(`/api/v1/wallet/shared/${s.token}`).expect(200)).body.items).toEqual([]);
    const sd = (await c.http().post('/api/v1/me/wallet/shares').set(auth).send({ recordIds: [rec.id], dependantId: dep.id }).expect(201)).body;
    expect((await c.http().get(`/api/v1/wallet/shared/${sd.token}`).expect(200)).body.items).toHaveLength(1);
    await c.http().post(`/api/v1/me/wallet/records/${rec.id}/assign`).set(auth).send({}).expect(200);
    expect((await c.http().get(`/api/v1/wallet/shared/${sd.token}`).expect(200)).body.items).toEqual([]);

    // withdrawing the opt-in ends existing share links (uniform 404) and blocks new ones; no consent row means deny
    const sharesBefore = await c.prisma.walletShare.count();
    await c.http().put('/api/v1/me/record-sharing/LAB_RESULTS').set(auth).send({ granted: false }).expect(200);
    await c.http().get(`/api/v1/wallet/shared/${sd.token}`).expect(404);
    expect((await c.http().post('/api/v1/me/wallet/shares').set(auth).send({ recordIds: [up.id] }).expect(403)).body.code).toBe('DIAGNOSTICS_OPT_IN_REQUIRED');
    expect(await c.prisma.walletShare.count()).toBe(sharesBefore);
  });

  it('secure share: token once, expiry, revoke, withdrawn cannot be shared, uniform 404, no patient identity in the view', async () => {
    await gate('kiorly.diagnostic_wallet'); await grantScope(); await structured();
    const rec = await c.prisma.sharedRecord.findFirstOrThrow({ where: { kind: 'LAB_STRUCTURED' } });
    const s = (await c.http().post('/api/v1/me/wallet/shares').set(auth).send({ recordIds: [rec.id], hours: 2, label: 'For Dr X' }).expect(201)).body;
    expect(s.token).toBeTruthy(); expect(s.url).toContain(s.token);
    expect(await c.prisma.walletShare.count({ where: { tokenHash: s.token } })).toBe(0); // only a hash is stored
    const view = (await c.http().get(`/api/v1/wallet/shared/${s.token}`).expect(200)).body;
    expect(view.items[0].results[0]).toMatchObject({ value: 90, unit: 'mg/dL' });
    expect(JSON.stringify(view)).not.toMatch(/sub_amira|Amira/);
    expect((await c.http().get('/api/v1/me/wallet/shares').set(auth)).body[0]).toMatchObject({ status: 'ACTIVE', accessCount: 1 });
    await c.http().get('/api/v1/wallet/shared/not-a-real-token-at-all-0000').expect(404);
    await c.http().delete(`/api/v1/me/wallet/shares/${s.id}`).set(auth).expect(200);
    const gone = await c.http().get(`/api/v1/wallet/shared/${s.token}`).expect(404);
    expect(gone.body.code).toBe('SHARE_NOT_FOUND');
    const s2 = (await c.http().post('/api/v1/me/wallet/shares').set(auth).send({ recordIds: [rec.id] }).expect(201)).body;
    await c.prisma.walletShare.update({ where: { id: s2.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await c.http().get(`/api/v1/wallet/shared/${s2.token}`).expect(404);
    const s3 = (await c.http().post('/api/v1/me/wallet/shares').set(auth).send({ recordIds: [rec.id] }).expect(201)).body;
    await revoked();
    const after = (await c.http().get(`/api/v1/wallet/shared/${s3.token}`).expect(200)).body;
    expect(after.items[0]).toMatchObject({ withdrawn: true, results: [] }); // a share never shows a withdrawn report's values
    await c.http().post('/api/v1/me/wallet/shares').set(auth).send({ recordIds: [rec.id] }).expect(409);
    await c.flags.revokeGate('t', 'kiorly.diagnostic_wallet', 'test');
    await c.http().get(`/api/v1/wallet/shared/${s3.token}`).expect(404); // flag OFF: shares stop resolving
  });

  it('PDF download (EN and AR) for structured results; refused for a withdrawn report', async () => {
    await gate('kiorly.diagnostic_wallet'); await grantScope(); await structured();
    const rec = await c.prisma.sharedRecord.findFirstOrThrow({ where: { kind: 'LAB_STRUCTURED' } });
    for (const lang of ['en', 'ar']) {
      const r = await c.http().get(`/api/v1/me/wallet/reports/${rec.id}/pdf?lang=${lang}`).set(auth).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); }).expect(200);
      expect(r.headers['content-type']).toContain('application/pdf');
      expect((r.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    }
    await revoked();
    await c.http().get(`/api/v1/me/wallet/reports/${rec.id}/pdf`).set(auth).expect(409);
  });

  it('consent evidence by the patient\'s own booking of that very order is enough (no explicit scope grant needed)', async () => {
    await gate('kiorly.diagnostic_wallet'); await gate('kiorly.lab_bookings');
    const slot = futureSlot(30); lab.slots = [slot];
    const b = (await c.http().post('/api/v1/lab/bookings').set(auth).send({ labId: 'lab_1', testCodes: ['CBC'], collectionType: 'HOME', slot, address: { line1: '1 Nile St' } }).expect(201)).body;
    await c.http().post(`/api/v1/pay/fake-checkout/${b.payment.paymentId}/complete`).send({ outcome: 'pay' }).expect(200); await c.get(OutboxService).processBatch();
    const oid = (await c.prisma.labBooking.findUniqueOrThrow({ where: { id: b.id } })).partnerOrderId!;
    expect((await structured({ orderId: oid })).body.status).toBe('APPLIED');
    expect((await structured({ reportId: 'rep_zz', orderId: 'someone-elses' })).body.status).toBe('IGNORED');
    // the lab that performed it is recorded for the settlement line
    expect((await c.prisma.labBooking.findUniqueOrThrow({ where: { id: b.id } })).performingLabId).toBe('lab_1');
  });
});
