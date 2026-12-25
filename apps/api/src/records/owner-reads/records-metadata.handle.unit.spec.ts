import { SERVICE_HANDLE_EXPOSURE } from '@kiorly/platform/service-ports/owner-port-catalogue';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { encryptField } from '@kiorly/platform/common/crypto';
import { CONTRACTS_2_20_TGZ, fixture, json, schemaOf } from '../../served-handles/d09-contract';
import { RECORDS_METADATA_LIMITS, RecordsMetadataHandle } from './records-metadata.handle';

/** records.metadata.v1 (kiorly-contracts 2.20.0): the marketplace-served vault METADATA reads, answered against the contract schemas and fixtures. Synthetic data only. */
type R = { id: string; sub: string; kind: string; status: string; clinicId: string | null; sourceRef: string | null; title: string | null; payloadEnc: string | null; signedAt: Date | null; storageKey: string | null; fileName: string | null; mimeType: string | null; sizeBytes: number | null; sha256: string | null; verifyStatus: string | null; verifyRef: string | null; reportVersion: number | null; revokedReason: string | null; createdAt: Date };
const D = (s: string) => new Date(s);
const SEC = 'SYNTHETIC-CLINICAL-PAYLOAD-MARKER';
const rec = (o: Partial<R> = {}): R => ({ id: 'kx_rec_1', sub: 'acct-1', kind: 'UPLOAD', status: 'ACTIVE', clinicId: 'cl-1', sourceRef: null, title: 'Blood test', payloadEnc: null, signedAt: null, storageKey: 'vault/secret-key-1', fileName: 'report.pdf', mimeType: 'application/pdf', sizeBytes: 48211, sha256: 'a'.repeat(64), verifyStatus: null, verifyRef: 'verify-ref-secret', reportVersion: null, revokedReason: 'revoked-reason-secret', createdAt: D('2027-03-01T00:00:00.000Z'), ...o });
const lab = (o: Partial<R> & { orderId?: string }): R => { const { orderId, ...r } = o; return rec({ kind: 'LAB_RESULT', sourceRef: 'rep_1', reportVersion: 1, verifyStatus: 'VERIFIED', signedAt: D('2027-03-01T10:00:00.000Z'), title: 'Lab', fileName: null, mimeType: null, sizeBytes: null, sha256: null, payloadEnc: encryptField(JSON.stringify({ orderId: orderId ?? 'ord_1', values: SEC })), ...r }); };
function mk(rows: R[]) {
  const match = (r: R, w: any) => Object.entries(w).every(([k, v]) => {
    if (k === 'signedAt') return r.signedAt !== null && r.signedAt >= (v as any).gte && r.signedAt <= (v as any).lte;
    if (v && typeof v === 'object' && 'in' in (v as object)) return (v as any).in.includes((r as any)[k]);
    return (r as any)[k] === v;
  });
  const pick = (r: R, sel: Record<string, boolean>) => Object.fromEntries(Object.keys(sel).map((k) => [k, (r as any)[k]]));
  const findFirst = jest.fn(async (q: any) => { const r = rows.find((x) => match(x, q.where)); return r ? pick(r, q.select) : null; });
  const findMany = jest.fn(async (q: any) => {
    let out = rows.filter((x) => match(x, q.where));
    const [[ok, od]] = Object.entries(q.orderBy ?? { createdAt: 'desc' }) as [[string, string]];
    out = out.sort((a: any, b: any) => (od === 'desc' ? -1 : 1) * ((a[ok]?.getTime?.() ?? 0) - (b[ok]?.getTime?.() ?? 0))).slice(0, q.take);
    return out.map((r) => pick(r, q.select));
  });
  return { h: new RecordsMetadataHandle({ sharedRecord: { findFirst, findMany } } as never), findFirst, findMany };
}
const S = (c: string) => schemaOf('kiorly-records-metadata.v1.openapi.json', c, CONTRACTS_2_20_TGZ);
const F = (n: string) => fixture('records-metadata-v1', n, CONTRACTS_2_20_TGZ);
const bad = { status: 400, response: expect.objectContaining({ code: 'RECORDS_INVALID_REQUEST' }) };
const FORBIDDEN = /payload|storageKey|clinicId|kiorlyPatientId|dependantId|revokedReason|verifyRef|rxState|rxTokens|sourceEventId|"sub"|vault\/secret|verify-ref-secret|revoked-reason-secret|SYNTHETIC-CLINICAL/;
const win = { from: '2027-03-01T00:00:00.000Z', to: '2027-03-31T00:00:00.000Z' };

describe('recordsMetadata.describe', () => {
  it('answers exactly the seven closed fields of an ACTIVE record of that account, and validates against the contract schema and fixture', async () => {
    const { h } = mk([rec()]);
    const a = await h.describe({ sub: 'acct-1', recordId: 'kx_rec_1', kind: 'UPLOAD' });
    expect(Object.keys(a).sort()).toEqual(['fileName', 'kind', 'mimeType', 'recordId', 'sha256', 'sizeBytes', 'title']);
    expect(S('RecordDescription')(a)).toEqual({ ok: true, errors: [] }); expect(S('RecordDescription')(F('describe')).ok).toBe(true);
    expect(JSON.stringify(a)).not.toMatch(FORBIDDEN);
  });
  it('a missing record, another account, a revoked record and another kind all answer the SAME 404 RECORD_NOT_FOUND (no cross-patient oracle)', async () => {
    const { h } = mk([rec(), rec({ id: 'kx_rec_r', status: 'REVOKED' }), rec({ id: 'kx_rec_v', kind: 'VISIT_SUMMARY' })]);
    const errs: unknown[] = [];
    for (const input of [{ sub: 'acct-1', recordId: 'nope' }, { sub: 'someone-else', recordId: 'kx_rec_1' }, { sub: 'acct-1', recordId: 'kx_rec_r' }, { sub: 'acct-1', recordId: 'kx_rec_v', kind: 'UPLOAD' as const }]) {
      errs.push(await h.describe(input).then(() => null, (e) => ({ status: e.getStatus(), body: e.getResponse() })));
    }
    expect(errs[0]).toMatchObject({ status: 404, body: expect.objectContaining({ code: 'RECORD_NOT_FOUND' }) });
    for (const e of errs) expect(e).toEqual(errs[0]);
    expect(Object.keys(F('record-not-found')).sort()).toEqual(['code', 'message', 'statusCode']);
  });
  it('the read selects only the seven fields and filters by account, ACTIVE and (when given) kind in the query itself', async () => {
    const { h, findFirst } = mk([rec()]); await h.describe({ sub: 'acct-1', recordId: 'kx_rec_1', kind: 'UPLOAD' });
    expect(findFirst.mock.calls[0][0]).toEqual({ where: { id: 'kx_rec_1', sub: 'acct-1', status: 'ACTIVE', kind: 'UPLOAD' }, select: { id: true, kind: true, title: true, fileName: true, mimeType: true, sizeBytes: true, sha256: true } });
  });
  it.each([['no sub', { recordId: 'r' }], ['empty sub', { sub: '', recordId: 'r' }], ['no recordId', { sub: 'a' }], ['recordId too long', { sub: 'a', recordId: 'x'.repeat(65) }], ['unknown kind', { sub: 'a', recordId: 'r', kind: 'SECRET' }], ['not an object', 'x']])('rejects %s with a typed 400 before any read', async (_n, input) => {
    const { h, findFirst } = mk([]); await expect(h.describe(input as never)).rejects.toMatchObject(bad); expect(findFirst).not.toHaveBeenCalled();
  });
});

describe('recordsMetadata.labReports', () => {
  it('the OWNER matches reports to the given orders (payload decrypted here, never returned) and each item carries the orderRef it matched', async () => {
    const { h } = mk([lab({ id: 'r1', orderId: 'ord_1', sourceRef: 'rep_1', createdAt: D('2027-03-01T00:00:00.000Z') }), lab({ id: 'r2', orderId: 'ord_2', sourceRef: 'rep_2', verifyStatus: 'WITHDRAWN', signedAt: null, createdAt: D('2027-03-02T00:00:00.000Z') }), lab({ id: 'r3', orderId: 'ord_other', sourceRef: 'rep_3' })]);
    const a = await h.labReports({ sub: 'acct-1', orderRefs: ['ord_1', 'ord_2'] });
    expect(a.items.map((i) => [i.recordId, i.orderRef])).toEqual([['r2', 'ord_2'], ['r1', 'ord_1']]); // newest first, the unmatched record is omitted
    expect(S('LabReports')(a)).toEqual({ ok: true, errors: [] }); expect(S('LabReports')(F('lab-reports')).ok).toBe(true); expect(S('LabReports')(F('lab-reports-empty')).ok).toBe(true);
    const wire = JSON.stringify(a); expect(wire).not.toMatch(FORBIDDEN); expect(wire).not.toContain('ord_other');
    expect(Object.keys(a.items[0]).sort()).toEqual(['orderRef', 'recordId', 'reportVersion', 'signedAt', 'sourceRef', 'status', 'verifyStatus']);
  });
  it('is scoped by the account and by kind in the query; only LAB_RESULT records of that account are looked at, newest first, at most 100', async () => {
    const { h, findMany } = mk([lab({ id: 'mine' }), lab({ id: 'theirs', sub: 'other' }), rec({ id: 'upl', orderId: undefined } as never)]);
    const a = await h.labReports({ sub: 'acct-1', orderRefs: ['ord_1'] }); expect(a.items.map((i) => i.recordId)).toEqual(['mine']);
    expect(findMany.mock.calls[0][0]).toMatchObject({ where: { sub: 'acct-1', kind: 'LAB_RESULT' }, orderBy: { createdAt: 'desc' }, take: 100 });
    expect(RECORDS_METADATA_LIMITS).toEqual({ orderRefsMax: 50, labReportsMax: 100, releasedMax: 20 });
  });
  it('a record with no payload, a payload that cannot be read or a payload without an order never matches; unknown statuses are closed to the contract enums', async () => {
    const { h } = mk([lab({ id: 'nopayload', payloadEnc: null }), lab({ id: 'garbage', payloadEnc: 'v1.not.valid.cipher' }), lab({ id: 'noorder', payloadEnc: encryptField(JSON.stringify({ values: SEC })) }), lab({ id: 'ok', status: 'ODD', verifyStatus: 'ODD_STATUS' })]);
    const a = await h.labReports({ sub: 'acct-1', orderRefs: ['ord_1'] });
    expect(a.items).toEqual([{ recordId: 'ok', orderRef: 'ord_1', sourceRef: 'rep_1', reportVersion: 1, verifyStatus: null, status: 'REVOKED', signedAt: '2027-03-01T10:00:00.000Z' }]);
  });
  it.each([['no sub', { orderRefs: ['o'] }], ['no orderRefs', { sub: 'a' }], ['orderRefs empty', { sub: 'a', orderRefs: [] }], ['51 orderRefs', { sub: 'a', orderRefs: Array.from({ length: 51 }, (_, i) => `o${i}`) }], ['orderRef not a string', { sub: 'a', orderRefs: [3] }], ['orderRef too long', { sub: 'a', orderRefs: ['x'.repeat(65)] }]])('rejects %s with a typed 400 before any read', async (_n, input) => {
    const { h, findMany } = mk([]); await expect(h.labReports(input as never)).rejects.toMatchObject(bad); expect(findMany).not.toHaveBeenCalled();
  });
  it('accepts exactly 50 order references', async () => {
    const { h } = mk([]); await expect(h.labReports({ sub: 'a', orderRefs: Array.from({ length: 50 }, (_, i) => `o${i}`) })).resolves.toMatchObject({ items: [] });
  });
});

describe('recordsMetadata.releasedDocuments', () => {
  const docs = [rec({ id: 'd1', kind: 'VISIT_SUMMARY', title: 'Visit', signedAt: D('2027-03-05T00:00:00.000Z') }), rec({ id: 'd2', kind: 'PRESCRIPTION', title: 'Rx', signedAt: D('2027-03-10T00:00:00.000Z') }), rec({ id: 'd3', kind: 'LAB_RESULT', title: 'Lab', signedAt: D('2027-03-20T00:00:00.000Z') }),
    rec({ id: 'x-other-clinic', kind: 'VISIT_SUMMARY', clinicId: 'cl-2', signedAt: D('2027-03-06T00:00:00.000Z') }), rec({ id: 'x-revoked', kind: 'VISIT_SUMMARY', status: 'REVOKED', signedAt: D('2027-03-06T00:00:00.000Z') }), rec({ id: 'x-upload', kind: 'UPLOAD', signedAt: D('2027-03-06T00:00:00.000Z') }),
    rec({ id: 'x-outside', kind: 'VISIT_SUMMARY', signedAt: D('2027-05-01T00:00:00.000Z') }), rec({ id: 'x-acct', kind: 'VISIT_SUMMARY', sub: 'other', signedAt: D('2027-03-06T00:00:00.000Z') })];
  it('lists the ACTIVE documents of that account the clinic released inside the window, newest first, closed to four fields, validating against the contract schema and fixture', async () => {
    const { h } = mk(docs);
    const a = await h.releasedDocuments({ sub: 'acct-1', clinicId: 'cl-1', kinds: ['VISIT_SUMMARY', 'PRESCRIPTION', 'LAB_RESULT'], ...win });
    expect(a.items).toEqual([{ recordId: 'd3', kind: 'LAB_RESULT', title: 'Lab', signedAt: '2027-03-20T00:00:00.000Z' }, { recordId: 'd2', kind: 'PRESCRIPTION', title: 'Rx', signedAt: '2027-03-10T00:00:00.000Z' }, { recordId: 'd1', kind: 'VISIT_SUMMARY', title: 'Visit', signedAt: '2027-03-05T00:00:00.000Z' }]);
    expect(S('ReleasedDocuments')(a)).toEqual({ ok: true, errors: [] }); expect(S('ReleasedDocuments')(F('released-documents')).ok).toBe(true); expect(JSON.stringify(a)).not.toMatch(FORBIDDEN);
    expect((await h.releasedDocuments({ sub: 'acct-1', clinicId: 'cl-1', kinds: ['PRESCRIPTION'], ...win })).items.map((i) => i.recordId)).toEqual(['d2']);
  });
  it('limit defaults and caps at 20, and the query itself carries the account, clinic, status, kinds, window and take', async () => {
    const { h, findMany } = mk(docs); await h.releasedDocuments({ sub: 'acct-1', clinicId: 'cl-1', kinds: ['LAB_RESULT'], ...win });
    expect(findMany.mock.calls[0][0]).toEqual({ where: { sub: 'acct-1', status: 'ACTIVE', clinicId: 'cl-1', kind: { in: ['LAB_RESULT'] }, signedAt: { gte: D(win.from), lte: D(win.to) } }, orderBy: { signedAt: 'desc' }, take: 20, select: { id: true, kind: true, title: true, signedAt: true } });
    await h.releasedDocuments({ sub: 'acct-1', clinicId: 'cl-1', kinds: ['LAB_RESULT'], ...win, limit: 5 }); expect(findMany.mock.calls[1][0].take).toBe(5);
  });
  it.each([['no clinic', { sub: 'a', kinds: ['LAB_RESULT'], ...win }], ['no kinds', { sub: 'a', clinicId: 'c', ...win }], ['kinds empty', { sub: 'a', clinicId: 'c', kinds: [], ...win }], ['an UPLOAD is never a clinic release', { sub: 'a', clinicId: 'c', kinds: ['UPLOAD'], ...win }], ['four kinds', { sub: 'a', clinicId: 'c', kinds: ['VISIT_SUMMARY', 'PRESCRIPTION', 'LAB_RESULT', 'LAB_RESULT'], ...win }],
    ['from not a date', { sub: 'a', clinicId: 'c', kinds: ['LAB_RESULT'], from: 'x', to: win.to }], ['to before from', { sub: 'a', clinicId: 'c', kinds: ['LAB_RESULT'], from: win.to, to: win.from }], ['window over 366 days', { sub: 'a', clinicId: 'c', kinds: ['LAB_RESULT'], from: '2026-01-01T00:00:00.000Z', to: '2027-03-01T00:00:00.000Z' }],
    ['limit 21', { sub: 'a', clinicId: 'c', kinds: ['LAB_RESULT'], ...win, limit: 21 }], ['limit 0', { sub: 'a', clinicId: 'c', kinds: ['LAB_RESULT'], ...win, limit: 0 }], ['limit not an integer', { sub: 'a', clinicId: 'c', kinds: ['LAB_RESULT'], ...win, limit: 1.5 }]])('rejects %s with a typed 400 before any read', async (_n, input) => {
    const { h, findMany } = mk([]); await expect(h.releasedDocuments(input as never)).rejects.toMatchObject(bad); expect(findMany).not.toHaveBeenCalled();
  });
});

describe('recordsMetadata.resolveLabResult', () => {
  it('answers the record id of that account\'s lab report or null; never the clinic, the report or another account\'s record', async () => {
    const { h, findFirst } = mk([lab({ id: 'r1', sourceRef: 'rep_1' }), lab({ id: 'r9', sub: 'other', sourceRef: 'rep_9' })]);
    const a = await h.resolveLabResult({ sub: 'acct-1', reportId: 'rep_1' }); expect(a).toEqual({ recordId: 'r1', asOf: expect.any(String) });
    expect(S('LabResultRef')(a).ok).toBe(true); expect(S('LabResultRef')(F('lab-result')).ok).toBe(true); expect(S('LabResultRef')(F('lab-result-none')).ok).toBe(true);
    expect(await h.resolveLabResult({ sub: 'acct-1', reportId: 'rep_9' })).toEqual({ recordId: null, asOf: expect.any(String) });
    expect(findFirst.mock.calls[0][0]).toEqual({ where: { sub: 'acct-1', kind: 'LAB_RESULT', sourceRef: 'rep_1' }, select: { id: true } });
  });
  it.each([['no sub', { reportId: 'r' }], ['no reportId', { sub: 'a' }], ['reportId too long', { sub: 'a', reportId: 'x'.repeat(129) }], ['reportId not a string', { sub: 'a', reportId: 4 }]])('rejects %s with a typed 400 before any read', async (_n, input) => {
    const { h, findFirst } = mk([]); await expect(h.resolveLabResult(input as never)).rejects.toMatchObject(bad); expect(findFirst).not.toHaveBeenCalled();
  });
});

describe('recordsMetadata audit: what a vault-metadata read may return', () => {
  it('no response schema of the contract names a payload, storage, patient or clinic field, and every schema is closed', () => {
    const doc = json('openapi/kiorly-records-metadata.v1.openapi.json', CONTRACTS_2_20_TGZ);
    for (const [name, s] of Object.entries<any>(doc.components.schemas)) { if (name !== 'OwnerError' && s.type === 'object') expect([name, s.additionalProperties]).toEqual([name, false]); }
    const wire = JSON.stringify(Object.entries<any>(doc.components.schemas).filter(([n]) => n !== 'OwnerError'));
    expect(wire).not.toMatch(/payload|storageKey|clinicId|kiorlyPatientId|dependantId|revoked(At|Reason)|verifyRef|rxState|sourceEventId|"sub"/i);
  });
  it('the only column the handle reads beyond the response is the encrypted payload, in labReports, to match an order; every other select is a subset of the closed response fields', async () => {
    const { h, findMany, findFirst } = mk([lab({}), rec()]);
    await h.labReports({ sub: 'acct-1', orderRefs: ['ord_1'] }); await h.releasedDocuments({ sub: 'acct-1', clinicId: 'cl-1', kinds: ['LAB_RESULT'], ...win }); await h.describe({ sub: 'acct-1', recordId: 'kx_rec_1' }); await h.resolveLabResult({ sub: 'acct-1', reportId: 'rep_1' });
    const sel = (c: any) => Object.keys(c[0].select).sort();
    expect(sel(findMany.mock.calls[0])).toEqual(['createdAt', 'id', 'payloadEnc', 'reportVersion', 'signedAt', 'sourceRef', 'status', 'verifyStatus'].sort());
    expect(sel(findMany.mock.calls[1])).toEqual(['id', 'kind', 'signedAt', 'title']);
    expect(sel(findFirst.mock.calls[0])).toEqual(['fileName', 'id', 'kind', 'mimeType', 'sha256', 'sizeBytes', 'title']);
    expect(sel(findFirst.mock.calls[1])).toEqual(['id']);
  });
  it('a database failure is not swallowed on any read (typed 503 at the port, the caller degrades or denies)', async () => {
    const boom = async () => { throw new Error('db down'); }; const h = new RecordsMetadataHandle({ sharedRecord: { findFirst: boom, findMany: boom } } as never);
    await expect(h.describe({ sub: 'a', recordId: 'r' })).rejects.toThrow('db down'); await expect(h.labReports({ sub: 'a', orderRefs: ['o'] })).rejects.toThrow('db down');
    await expect(h.releasedDocuments({ sub: 'a', clinicId: 'c', kinds: ['LAB_RESULT'], ...win })).rejects.toThrow('db down'); await expect(h.resolveLabResult({ sub: 'a', reportId: 'r' })).rejects.toThrow('db down');
  });
});

describe('recordsMetadata exposure (platform catalogue) matches this implementation', () => {
  it('four reads, no command, strict (no soft default), own SVC token, and the class has no other public method', () => {
    const ex = SERVICE_HANDLE_EXPOSURE.recordsMetadata;
    expect(ex.zone).toBe('MARKETPLACE'); expect(ex.read).toEqual(['describe', 'labReports', 'releasedDocuments', 'resolveLabResult']); expect(ex.command).toEqual([]); expect(ex.soft).toBeUndefined();
    expect(typeof (SVC as Record<string, unknown>).recordsMetadata).toBe('symbol');
    expect(Object.getOwnPropertyNames(RecordsMetadataHandle.prototype).filter((m) => m !== 'constructor').sort()).toEqual([...ex.read].sort());
  });
});
