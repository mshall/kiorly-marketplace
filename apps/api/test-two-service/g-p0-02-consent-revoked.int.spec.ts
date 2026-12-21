import { createHmac } from 'node:crypto';
import request from 'supertest';
import { signWebhook } from '@kiorly/contracts';
import { createCtx, KIORLY_WEBHOOK_SECRET, seedProvider, TestCtx } from '../test/harness';
import { providerUrl } from '../test/two-service';

/**
 * G-P0-02 (Kiorly as consumer): a Clinic PatientConsentRevoked stops on receipt what that consent covered on Kiorly, one path per purpose:
 *  - MARKETPLACE_SHARING: the link stops every relay (ADR-102) AND every open wallet viewer token that shows a record from that clinic is revoked;
 *  - RECORD_SHARE_<scope>: the scope is revoked and its vault copies purged (so no token or screen can show them), later shares of the scope are refused;
 *  - RECORD_SHARE_RADIOLOGY_REFERRALS: live radiology referrals of that patient from that organisation are cancelled, an open imaging booking with them;
 *  - DATA_PROCESSING, AI_PROCESSING, MESSAGING_<purpose>: the Clinic's own processing; acknowledged, nothing on Kiorly changes.
 * Always scoped to the event's organisation; another organisation's revocation changes nothing.
 */
const SHARE_SECRET = 'dev-record-share-secret';
const sum = (enc: string) => ({ encounterId: enc, clinicId: 'cl_1', signedAt: '2026-11-18T10:00:00.000Z', soap: { chiefComplaint: 'x', subjective: null, objective: null, assessment: 'y', plan: 'z' } });

describe('G-P0-02 Kiorly acts on the Clinic PatientConsentRevoked', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    await seedProvider(c); // tenant tn_1 owns clinic cl_1
    await c.http().put('/api/v1/me/profile').set(await c.as('sub_a')).send({ nameEn: 'Amira Synthetic' }).expect(200);
    await c.prisma.kiorlyPatientLink.create({ data: { sub: 'sub_a', clinicId: 'cl_1', kiorlyPatientId: 'pat_1', evidence: 'PHONE' } });
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
  });

  const revoke = async (purposeCode: string, tenantId = 'tn_1') => {
    const data = { patientId: 'pat_1', consentId: `cs_${purposeCode}`, purposeCode, eventVersion: 1, tenantId, correlationId: 'corr_1' };
    const body = JSON.stringify({ eventId: `ev_${Math.random().toString(36).slice(2)}`, type: 'PatientConsentRevoked', tenantId, aggregateType: 'PatientConsent', aggregateId: 'pat_1', target: 'KIORLY', occurredAt: new Date().toISOString(), data });
    const s = signWebhook({ secret: KIORLY_WEBHOOK_SECRET, body, eventType: 'PatientConsentRevoked' });
    await request(providerUrl()).post('/api/v1/webhooks/kiorly').set({ ...s.headers, 'content-type': 'application/json' }).send(body).catch(() => undefined); // each service handles the event types it owns
    return request(c.app.getHttpServer()).post('/api/v1/webhooks/kiorly').set({ ...s.headers, 'content-type': 'application/json' }).send(body).expect(200);
  };
  const shareSummary = (enc: string) => { const s = sum(enc); return c.webhook('VISIT_SUMMARY_SHARED', { patientId: 'pat_1', scope: 'VISIT_SUMMARY', summary: s, signature: createHmac('sha256', SHARE_SECRET).update(JSON.stringify(s), 'utf8').digest('hex') }, { aggregateType: 'Encounter', aggregateId: enc }); };
  const record = (id: string, clinicId: string, kind = 'LAB_RESULT') => c.prisma.sharedRecord.create({ data: { id, sub: 'sub_a', kind, clinicId, sourceRef: id, title: 'Lab report' } });
  const walletShare = (id: string, recordIds: string[]) => c.prisma.walletShare.create({ data: { id, ownerSub: 'sub_a', recordIds, tokenHash: `h_${id}`, expiresAt: new Date(Date.now() + 86400_000) } });

  it('MARKETPLACE_SHARING: relays stop at the link and every open viewer token showing a record from that clinic is revoked; tokens over other records stay', async () => {
    await record('rec_cl1', 'cl_1'); await record('rec_other', 'lab_9');
    await walletShare('ws_cl1', ['rec_cl1', 'rec_other']); await walletShare('ws_other', ['rec_other']);
    expect((await revoke('MARKETPLACE_SHARING')).body.status).toBe('APPLIED');
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_a' } })).status).toBe('CONSENT_REVOKED');
    expect((await c.prisma.walletShare.findUniqueOrThrow({ where: { id: 'ws_cl1' } })).revokedAt).not.toBeNull();
    expect((await c.prisma.walletShare.findUniqueOrThrow({ where: { id: 'ws_other' } })).revokedAt).toBeNull();
    expect((await shareSummary('enc_after')).body.status).not.toBe('APPLIED'); // nothing new arrives
    expect(await c.prisma.auditLog.count({ where: { action: 'records.viewer_tokens_revoked' } })).toBe(1);
  });

  it('RECORD_SHARE_VISIT_SUMMARY: the scope is revoked, its copies purged, a later share of that scope refused; other scopes untouched', async () => {
    expect((await shareSummary('enc_1')).body.status).toBe('APPLIED');
    await record('rec_lab', 'cl_1');
    expect((await revoke('RECORD_SHARE_VISIT_SUMMARY')).body.status).toBe('APPLIED');
    expect(await c.prisma.sharedRecord.count({ where: { sub: 'sub_a', kind: 'VISIT_SUMMARY', status: 'ACTIVE' } })).toBe(0);
    expect((await c.prisma.sharedRecord.findFirstOrThrow({ where: { sub: 'sub_a', kind: 'VISIT_SUMMARY' } })).payloadEnc).toBeNull();
    expect(await c.prisma.sharedRecord.count({ where: { id: 'rec_lab', status: 'ACTIVE' } })).toBe(1);
    expect((await shareSummary('enc_2')).body.status).not.toBe('APPLIED');
    expect(await c.prisma.sharedRecord.count({ where: { sub: 'sub_a', kind: 'VISIT_SUMMARY', status: 'ACTIVE' } })).toBe(0);
  });

  it('RECORD_SHARE_RADIOLOGY_REFERRALS: live referrals from that organisation are cancelled with their open booking; a finished one is left alone', async () => {
    const base = { sub: 'sub_a', clinicId: 'cl_1', modality: 'CT', digestSha256: 'b'.repeat(64), validUntil: new Date(Date.now() + 86400_000), issuedAt: new Date() };
    await c.prisma.imagingReferral.create({ data: { id: 'irf_1', referralId: 'rr_1', version: 1, bookingId: 'kx_ib_1', ...base } });
    await c.prisma.imagingReferral.create({ data: { id: 'irf_2', referralId: 'rr_2', version: 1, status: 'FULFILLED', ...base } });
    const slot = new Date(Date.now() + 2 * 86400_000);
    await c.prisma.imagingBooking.create({ data: { id: 'kx_ib_1', sub: 'sub_a', facilityId: 'mock-rad-1', serviceId: 'svc', modality: 'CT', referralId: 'rr_1', referralVersion: 1, slotStartsAt: slot, slotEndsAt: new Date(slot.getTime() + 1800_000), switches: {} } });
    expect((await revoke('RECORD_SHARE_RADIOLOGY_REFERRALS')).body.status).toBe('APPLIED');
    expect(await c.prisma.imagingReferral.findUniqueOrThrow({ where: { id: 'irf_1' } })).toMatchObject({ status: 'CANCELLED', cancelReason: 'CONSENT_WITHDRAWN' });
    expect((await c.prisma.imagingReferral.findUniqueOrThrow({ where: { id: 'irf_2' } })).status).toBe('FULFILLED');
    expect(await c.prisma.imagingBooking.findUniqueOrThrow({ where: { id: 'kx_ib_1' } })).toMatchObject({ status: 'CANCELLED', cancelReason: 'CONSENT_WITHDRAWN' });
  });

  it('the Clinic\'s own purposes change nothing on Kiorly; another organisation\'s revocation changes nothing', async () => {
    await record('rec_cl1', 'cl_1'); await walletShare('ws_cl1', ['rec_cl1']);
    for (const p of ['DATA_PROCESSING', 'AI_PROCESSING', 'MESSAGING_MARKETING']) expect((await revoke(p)).body.status).toBe('IGNORED');
    expect((await revoke('MARKETPLACE_SHARING', 'tn_other')).body.status).toBe('IGNORED');
    expect((await revoke('RECORD_SHARE_LAB_RESULTS', 'tn_other')).body.status).toBe('IGNORED');
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_a' } })).status).toBe('LINKED');
    expect((await c.prisma.walletShare.findUniqueOrThrow({ where: { id: 'ws_cl1' } })).revokedAt).toBeNull();
    expect(await c.prisma.sharedRecord.count({ where: { id: 'rec_cl1', status: 'ACTIVE' } })).toBe(1);
  });
});
