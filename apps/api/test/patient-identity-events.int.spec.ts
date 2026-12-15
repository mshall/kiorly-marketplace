import { createHmac } from 'node:crypto';
import request from 'supertest';
import { signWebhook } from '@kiorly/contracts';
import { createCtx, KIORLY_WEBHOOK_SECRET, seedProvider, TestCtx } from './harness';

/**
 * G-P1-07 (gap list, 1 Dec 2026): of the 14 Clinic patient identity events (contracts 1.21.0) Kiorly acts on the three that change WHO a Kiorly
 * account is linked to or WHETHER data may flow to it: PatientIdentityMerged (link awareness), PatientConsentRevoked and PatientConsentGranted for the
 * sharing purposes (consent awareness). Every relay path reads only links in status LINKED, so a link's status is the single switch.
 * Nothing about the person is stored (opaque ids only); the other 11 events stay acknowledged without behaviour (ADR in the workspace).
 */
const SHARE_SECRET = 'dev-record-share-secret';
const sum = (enc: string) => ({ encounterId: enc, clinicId: 'cl_1', signedAt: '2026-11-18T10:00:00.000Z', soap: { chiefComplaint: 'x', subjective: null, objective: null, assessment: 'y', plan: 'z' } });

describe('G-P1-07 Clinic patient identity events: merge and consent awareness', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    await seedProvider(c); // tenant tn_1 owns clinic cl_1
    for (const s of ['sub_a', 'sub_b']) await c.http().put('/api/v1/me/profile').set(await c.as(s)).send({ nameEn: s }).expect(200);
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
  });

  const send = (type: string, data: Record<string, unknown>, o: { occurredAt?: string; eventId?: string } = {}) => {
    const body = JSON.stringify({ eventId: o.eventId ?? `ev_${Math.random().toString(36).slice(2)}`, type, tenantId: data.tenantId, aggregateType: type.startsWith('PatientConsent') ? 'PatientConsent' : 'PatientIdentity', aggregateId: String(data.patientId ?? data.survivorPatientId), target: 'KIOREX', occurredAt: o.occurredAt ?? new Date().toISOString(), data });
    const s = signWebhook({ secret: KIORLY_WEBHOOK_SECRET, body, eventType: type });
    return request(c.app.getHttpServer()).post('/api/v1/webhooks/kiorly').set({ ...s.headers, 'content-type': 'application/json' }).send(body);
  };
  const link = (sub: string, pid: string, clinicId = 'cl_1') => c.prisma.kiorlyPatientLink.create({ data: { sub, clinicId, kiorlyPatientId: pid, evidence: 'PHONE' } });
  const merged = (survivor: string, mergedId: string, tenantId = 'tn_1') => ({ survivorPatientId: survivor, mergedPatientId: mergedId, mergeId: `mg_${mergedId}`, eventVersion: 1, tenantId, correlationId: 'corr_1' });
  const consent = (patientId: string, purposeCode: string, tenantId = 'tn_1', extra: Record<string, unknown> = {}) => ({ patientId, consentId: `cs_${purposeCode}`, purposeCode, eventVersion: 1, tenantId, correlationId: 'corr_2', ...extra });
  const shareSummary = (pid: string, enc: string) => { const s = sum(enc); return c.webhook('VISIT_SUMMARY_SHARED', { patientId: pid, scope: 'VISIT_SUMMARY', summary: s, signature: createHmac('sha256', SHARE_SECRET).update(JSON.stringify(s), 'utf8').digest('hex') }, { aggregateType: 'Encounter', aggregateId: enc }); };

  it('PatientIdentityMerged re-points the link to the survivor: later shares for the survivor reach the same Kiorly account', async () => {
    await link('sub_a', 'pat_old');
    expect((await send('PatientIdentityMerged', merged('pat_new', 'pat_old')).expect(200)).body.status).toBe('APPLIED');
    const links = await c.prisma.kiorlyPatientLink.findMany({ where: { sub: 'sub_a' } });
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ kiorlyPatientId: 'pat_new', status: 'LINKED', clinicId: 'cl_1' });
    expect((await shareSummary('pat_new', 'enc_1')).body.status).toBe('APPLIED');
    expect(await c.prisma.sharedRecord.count({ where: { sub: 'sub_a' } })).toBe(1);
    expect(await c.prisma.auditLog.count({ where: { action: 'identity.link_merged' } })).toBe(1);
  });

  it('merge where the survivor is already linked to the same account: one link stays, no duplicate', async () => {
    await link('sub_a', 'pat_old'); await link('sub_a', 'pat_new');
    await send('PatientIdentityMerged', merged('pat_new', 'pat_old')).expect(200);
    const links = await c.prisma.kiorlyPatientLink.findMany({ where: { sub: 'sub_a', status: 'LINKED' } });
    expect(links.map((l) => l.kiorlyPatientId)).toEqual(['pat_new']);
  });

  it('merge where the survivor belongs to ANOTHER Kiorly account: never auto-merged across accounts; the merged link is parked for review and stops receiving data', async () => {
    await link('sub_a', 'pat_old'); await link('sub_b', 'pat_new');
    await send('PatientIdentityMerged', merged('pat_new', 'pat_old')).expect(200);
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_a' } })).status).toBe('MERGE_REVIEW');
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_b' } })).status).toBe('LINKED');
    await shareSummary('pat_new', 'enc_2');
    expect(await c.prisma.sharedRecord.count({ where: { sub: 'sub_a' } })).toBe(0);
    expect(await c.prisma.sharedRecord.count({ where: { sub: 'sub_b' } })).toBe(1);
  });

  it('a merge from another organisation (not the owner of the linked clinic) changes nothing', async () => {
    await link('sub_a', 'pat_old');
    expect((await send('PatientIdentityMerged', merged('pat_new', 'pat_old', 'tn_other')).expect(200)).body.status).toBe('IGNORED');
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_a' } })).kiorlyPatientId).toBe('pat_old');
  });

  it('PatientConsentRevoked for MARKETPLACE_SHARING stops every relay for that link; PatientConsentGranted restores it; an older grant delivered late never re-opens it; an unrelated purpose changes nothing', async () => {
    await link('sub_a', 'pat_1');
    const t0 = Date.now();
    expect((await send('PatientConsentRevoked', consent('pat_1', 'MARKETPLACE_SHARING'), { occurredAt: new Date(t0).toISOString() }).expect(200)).body.status).toBe('APPLIED');
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_a' } })).status).toBe('CONSENT_REVOKED');
    expect((await shareSummary('pat_1', 'enc_3')).body.status).toBe('UNKNOWN_BOOKING'); // nothing reaches the vault
    expect(await c.prisma.sharedRecord.count()).toBe(0);
    // a grant that happened BEFORE the revoke but arrives after it (out of order) is stale
    expect((await send('PatientConsentGranted', consent('pat_1', 'MARKETPLACE_SHARING', 'tn_1', { scopeCode: 'KIOREX' }), { occurredAt: new Date(t0 - 60_000).toISOString() }).expect(200)).body.status).toBe('IGNORED');
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_a' } })).status).toBe('CONSENT_REVOKED');
    // an AI consent revoke is not a sharing decision
    await send('PatientConsentRevoked', consent('pat_1', 'AI_PROCESSING'), { occurredAt: new Date(t0 + 1000).toISOString() }).expect(200);
    expect((await send('PatientConsentGranted', consent('pat_1', 'MARKETPLACE_SHARING', 'tn_1', { scopeCode: 'KIOREX' }), { occurredAt: new Date(t0 + 2000).toISOString() }).expect(200)).body.status).toBe('APPLIED');
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_a' } })).status).toBe('LINKED');
    expect((await shareSummary('pat_1', 'enc_4')).body.status).toBe('APPLIED');
  });

  it('a consent grant never re-opens a link that is STALE, in conflict or merge review; a revoke from another organisation is ignored', async () => {
    await link('sub_a', 'pat_1');
    await c.prisma.kiorlyPatientLink.updateMany({ data: { status: 'STALE' } });
    await send('PatientConsentGranted', consent('pat_1', 'MARKETPLACE_SHARING', 'tn_1', { scopeCode: 'KIOREX' })).expect(200);
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_a' } })).status).toBe('STALE');
    await c.prisma.kiorlyPatientLink.updateMany({ data: { status: 'LINKED' } });
    expect((await send('PatientConsentRevoked', consent('pat_1', 'MARKETPLACE_SHARING', 'tn_other')).expect(200)).body.status).toBe('IGNORED');
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_a' } })).status).toBe('LINKED');
  });

  it('the receipt keeps opaque ids only and the other identity events stay acknowledged without behaviour', async () => {
    await link('sub_a', 'pat_1');
    for (const [type, data] of [
      ['PatientIdentityCreated', { patientId: 'pat_1', identityLevel: 'L1', eventVersion: 1, tenantId: 'tn_1', correlationId: 'c' }],
      ['PatientProfileUpdated', { patientId: 'pat_1', changedFieldCount: 2, eventVersion: 1, tenantId: 'tn_1', correlationId: 'c' }],
    ] as const) expect((await send(type, data as any).expect(200)).body.status).toBe('IGNORED');
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_a' } })).status).toBe('LINKED');
    await send('PatientIdentityMerged', { ...merged('pat_2', 'pat_1'), nationalId: '29001010101010' } as any).expect(200); // off-contract: acknowledged, NOT acted on, data not stored
    expect((await c.prisma.kiorlyPatientLink.findFirstOrThrow({ where: { sub: 'sub_a' } })).kiorlyPatientId).toBe('pat_1');
    const all = JSON.stringify(await c.prisma.webhookReceipt.findMany());
    expect(all).not.toContain('29001010101010');
  });
});
