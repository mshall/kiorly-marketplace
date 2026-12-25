import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { createServiceModule, useAppModule } from '@kiorly/platform/service-profile/service-profile-public';
import { serviceExtras } from '../src/service-bootstrap';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { encryptField } from '@kiorly/platform/common/crypto';
import { setupApp } from '../src/app.setup';
import { signPortRequest } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * W469, provider handle-reads wave 5 (contracts 2.20.0) on a REAL database and the REAL signed port: `consentScope.isRevoked` and the four `recordsMetadata` reads. Synthetic data only.
 * The caller plays the provider (the only allowed caller). Rows are created and removed under a per-run prefix, so a shared test database is left as it was found.
 */
useAppModule(AppModule);
const SECRET = 'records-owner-reads-secret-0123456789abcdef';
const CMD = '/api/v1/internal/ports/service-handle-marketplace/command';
const READ = '/api/v1/internal/ports/service-handle-marketplace/read';
const RUN = Math.random().toString(36).slice(2, 8);
const P = `w469-${RUN}`;
const MARK = `SYNTHETIC-PAYLOAD-MARKER-${RUN}`;
const A = `${P}-acct-a`; const B = `${P}-acct-b`; const C = `${P}-acct-c`;
let app: INestApplication; let prisma: PrismaService; let url = '';

beforeAll(async () => {
  Object.assign(process.env, {
    SEPARATION_PORT_SECRET: SECRET, SEPARATION_PORT_CALLER: 'provider', SEPARATION_PORT_ALLOWED_CALLERS: 'provider', SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_SERVE: 'true',
    SEPARATION_PEER_PROVIDER_URL: process.env.SEPARATION_PEER_PROVIDER_URL ?? 'http://provider.invalid', SEPARATION_PEER_SHARED_URL: process.env.SEPARATION_PEER_SHARED_URL ?? 'http://shared.invalid',
  });
  const mod = await Test.createTestingModule({ imports: [createServiceModule('marketplace', serviceExtras('marketplace'))] }).compile();
  app = mod.createNestApplication({ rawBody: true, logger: false });
  setupApp(app); await app.init(); await app.listen(0);
  url = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  prisma = app.get(PrismaService);
  const rec = (id: string, sub: string, o: Record<string, unknown> = {}) => ({ id: `${P}-${id}`, sub, kind: 'UPLOAD', ...o });
  const lab = (id: string, sub: string, orderId: string, o: Record<string, unknown> = {}) => rec(id, sub, { kind: 'LAB_RESULT', sourceRef: `${P}-rep-${id}`, reportVersion: 1, verifyStatus: 'VERIFIED', signedAt: new Date('2027-03-01T10:00:00.000Z'), clinicId: `${P}-clinic-1`, payloadEnc: encryptField(JSON.stringify({ orderId, values: MARK })), storageKey: `${P}/secret-storage-key`, verifyRef: `${P}-verify-ref`, ...o });
  await cleanup();
  await prisma.sharedRecord.createMany({ data: [
    rec('upl', A, { title: 'Blood test', fileName: 'report.pdf', mimeType: 'application/pdf', sizeBytes: 48211, sha256: 'b'.repeat(64), storageKey: `${P}/secret-storage-key`, payloadEnc: encryptField(JSON.stringify({ v: MARK })) }),
    rec('upl-revoked', A, { status: 'REVOKED', revokedAt: new Date(), revokedReason: 'secret-reason' }),
    lab('lab1', A, `${P}-ord-1`, { createdAt: new Date('2027-03-01T00:00:00.000Z') }), lab('lab2', A, `${P}-ord-2`, { createdAt: new Date('2027-03-02T00:00:00.000Z'), verifyStatus: 'WITHDRAWN', signedAt: null }), lab('lab-other-order', A, `${P}-ord-x`),
    lab('lab-b', B, `${P}-ord-1`),
    rec('vs', A, { kind: 'VISIT_SUMMARY', title: 'Visit', clinicId: `${P}-clinic-1`, signedAt: new Date('2027-03-05T00:00:00.000Z'), payloadEnc: encryptField(JSON.stringify({ v: MARK })) }),
    rec('vs-other-clinic', A, { kind: 'VISIT_SUMMARY', clinicId: `${P}-clinic-2`, signedAt: new Date('2027-03-05T00:00:00.000Z') }),
  ] });
  await prisma.recordShareConsent.createMany({ data: [{ sub: A, scope: 'LAB_RESULTS', granted: true }, { sub: B, scope: 'LAB_RESULTS', granted: false }, { sub: C, scope: 'PRESCRIPTIONS', granted: false }] });
}, 180_000);
const cleanup = async () => { await prisma.sharedRecord.deleteMany({ where: { id: { startsWith: P } } }); await prisma.recordShareConsent.deleteMany({ where: { sub: { startsWith: P } } }); };
afterAll(async () => { await cleanup(); await app?.close(); });

const send = (path: string, body: object, o: { secret?: string; caller?: string; key?: string } = {}) => {
  const raw = JSON.stringify(body);
  const s = signPortRequest({ caller: o.caller ?? 'provider', secret: o.secret ?? SECRET, method: 'POST', path, body: raw, ...(o.key ? { idempotencyKey: o.key } : {}) });
  return request(url).post(path).set({ 'content-type': 'application/json', ...s.headers }).send(raw);
};
const read = (key: string, method: string, input: unknown, o: { secret?: string; caller?: string } = {}) => send(READ, { key, method, args: [input] }, o);
const FORBIDDEN = /payload|storageKey|secret-storage-key|clinicId|clinic-1|kiorlyPatientId|verifyRef|verify-ref|revokedReason|secret-reason|SYNTHETIC-PAYLOAD-MARKER/;
const win = { from: '2027-03-01T00:00:00.000Z', to: '2027-03-31T00:00:00.000Z' };

describe('consentScope.isRevoked over the signed port', () => {
  it('answers one boolean: false for an account that granted or never decided, true when any listed account withdrew; no account or count in the body', async () => {
    const no = await read('consentScope', 'isRevoked', { subs: [A, `${P}-never`], scope: 'LAB_RESULTS' }); expect(no.status).toBe(200); expect(no.body.result.revoked).toBe(false);
    const yes = await read('consentScope', 'isRevoked', { subs: [A, B], scope: 'LAB_RESULTS' }); expect(yes.status).toBe(200); expect(yes.body.result.revoked).toBe(true);
    expect(Object.keys(yes.body.result).sort()).toEqual(['asOf', 'revoked']); expect(JSON.stringify(yes.body)).not.toContain(B);
    expect((await read('consentScope', 'isRevoked', { subs: [C], scope: 'LAB_RESULTS' })).body.result.revoked).toBe(false); // another scope
    expect((await read('consentScope', 'isRevoked', { subs: [C], scope: 'PRESCRIPTIONS' })).body.result.revoked).toBe(true);
  });
  it('refuses 11 accounts and malformed input with a typed 400 (never truncated, never an answer)', async () => {
    const eleven = await read('consentScope', 'isRevoked', { subs: Array.from({ length: 11 }, (_, i) => `${P}-s${i}`), scope: 'LAB_RESULTS' });
    expect(eleven.status).toBe(400); expect(eleven.body.code).toBe('CONSENT_SCOPE_INVALID_REQUEST'); expect(eleven.body.result).toBeUndefined();
    expect((await read('consentScope', 'isRevoked', { subs: [A], scope: 'EVERYTHING' })).status).toBe(400);
  });
  it('is read only: not callable as a command, no write method exists, a wrong secret or another caller is refused', async () => {
    expect((await send(CMD, { key: 'consentScope', method: 'isRevoked', args: [{ subs: [A], scope: 'LAB_RESULTS' }] }, { key: `${P}-k1` })).status).toBeGreaterThanOrEqual(400);
    expect((await read('consentScope', 'revoke', { subs: [A], scope: 'LAB_RESULTS' })).status).toBeGreaterThanOrEqual(400);
    expect((await read('consentScope', 'isRevoked', { subs: [A], scope: 'LAB_RESULTS' }, { secret: 'not-the-secret-not-the-secret-not-the-secret' })).status).toBe(401);
    expect(403).toBe((await read('consentScope', 'isRevoked', { subs: [A], scope: 'LAB_RESULTS' }, { caller: 'platform' })).status);
    expect(await prisma.recordShareConsent.count({ where: { sub: { startsWith: P } } })).toBe(3);
  });
});

describe('recordsMetadata over the signed port', () => {
  it('describe answers the seven closed fields of the account\'s own ACTIVE record and nothing from the payload or storage', async () => {
    const r = await read('recordsMetadata', 'describe', { sub: A, recordId: `${P}-upl`, kind: 'UPLOAD' });
    expect(r.status).toBe(200); expect(r.body.result).toEqual({ recordId: `${P}-upl`, kind: 'UPLOAD', title: 'Blood test', fileName: 'report.pdf', mimeType: 'application/pdf', sizeBytes: 48211, sha256: 'b'.repeat(64) });
    expect(r.text).not.toMatch(FORBIDDEN);
  });
  it('a foreign account\'s record, a missing id, a revoked record and another kind answer the identical 404', async () => {
    const answers = await Promise.all([{ sub: B, recordId: `${P}-upl` }, { sub: A, recordId: `${P}-nope` }, { sub: A, recordId: `${P}-upl-revoked` }, { sub: A, recordId: `${P}-vs`, kind: 'UPLOAD' }].map((i) => read('recordsMetadata', 'describe', i)));
    for (const a of answers) { expect(a.status).toBe(404); expect(a.body).toEqual(answers[0].body); }
    expect(answers[0].body.code).toBe('RECORD_NOT_FOUND'); expect(answers[0].text).not.toContain(A);
  });
  it('labReports is matched to the given orders by the owner, scoped to the account, and carries no payload', async () => {
    const r = await read('recordsMetadata', 'labReports', { sub: A, orderRefs: [`${P}-ord-1`, `${P}-ord-2`] });
    expect(r.status).toBe(200);
    expect(r.body.result.items.map((i: any) => [i.recordId, i.orderRef, i.verifyStatus])).toEqual([[`${P}-lab2`, `${P}-ord-2`, 'WITHDRAWN'], [`${P}-lab1`, `${P}-ord-1`, 'VERIFIED']]); // newest first; lab-b (another account) and lab-other-order are absent
    expect(r.text).not.toMatch(FORBIDDEN);
    const foreign = await read('recordsMetadata', 'labReports', { sub: C, orderRefs: [`${P}-ord-1`] }); expect(foreign.body.result.items).toEqual([]);
  });
  it('releasedDocuments lists the clinic\'s ACTIVE releases to that account in the window with four fields only', async () => {
    const r = await read('recordsMetadata', 'releasedDocuments', { sub: A, clinicId: `${P}-clinic-1`, kinds: ['VISIT_SUMMARY', 'LAB_RESULT'], ...win });
    expect(r.status).toBe(200); const ids = r.body.result.items.map((i: any) => i.recordId); expect(ids[0]).toBe(`${P}-vs`); expect([...ids].sort()).toEqual([`${P}-vs`, `${P}-lab1`, `${P}-lab-other-order`].sort()); // newest first; lab2 has no signing time and is not a release
    expect(r.body.result.items.every((i: any) => Object.keys(i).sort().join() === 'kind,recordId,signedAt,title')).toBe(true);
    expect(r.body.result.items.some((i: any) => i.recordId === `${P}-vs-other-clinic`)).toBe(false); expect(r.text).not.toMatch(FORBIDDEN);
    expect((await read('recordsMetadata', 'releasedDocuments', { sub: B, clinicId: `${P}-clinic-1`, kinds: ['VISIT_SUMMARY'], ...win })).body.result.items).toEqual([]);
  });
  it('resolveLabResult answers the record id for that account only, otherwise null', async () => {
    expect((await read('recordsMetadata', 'resolveLabResult', { sub: A, reportId: `${P}-rep-lab1` })).body.result.recordId).toBe(`${P}-lab1`);
    expect((await read('recordsMetadata', 'resolveLabResult', { sub: C, reportId: `${P}-rep-lab1` })).body.result.recordId).toBeNull();
  });
  it('malformed input is a typed 400; no payload or write method is exposed; unsigned or foreign callers are refused', async () => {
    const r = await read('recordsMetadata', 'labReports', { sub: A, orderRefs: [] }); expect(r.status).toBe(400); expect(r.body.code).toBe('RECORDS_INVALID_REQUEST');
    for (const m of ['getPayload', 'download', 'create', 'revoke', 'list']) expect((await read('recordsMetadata', m, { sub: A })).status).toBeGreaterThanOrEqual(400);
    expect((await send(CMD, { key: 'recordsMetadata', method: 'describe', args: [{ sub: A, recordId: `${P}-upl` }] }, { key: `${P}-k2` })).status).toBeGreaterThanOrEqual(400);
    expect((await read('recordsMetadata', 'describe', { sub: A, recordId: `${P}-upl` }, { secret: 'not-the-secret-not-the-secret-not-the-secret' })).status).toBe(401);
    expect(await prisma.sharedRecord.count({ where: { id: { startsWith: P } } })).toBe(8);
  });
});
