import { Injectable } from '@nestjs/common';
import { badRequest, notFound } from '@kiorly/platform/common/errors';
import { decryptField } from '@kiorly/platform/common/crypto';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type {
  RecordDescription, RecordsDescribeInput, RecordsLabReportItem, RecordsLabReportsAnswer, RecordsLabReportsInput, RecordsLabResultRef, RecordsMetadataPort, RecordsReleasedDocumentsAnswer,
  RecordsReleasedDocumentsInput, RecordsReleasedKind, RecordsResolveLabResultInput, RecordsVaultKind, RecordsVerifyStatus,
} from '@kiorly/platform/common/ports/records-metadata.port';

export const RECORDS_METADATA_LIMITS = { orderRefsMax: 50, labReportsMax: 100, releasedMax: 20 } as const;
const VAULT_KINDS: readonly string[] = ['VISIT_SUMMARY', 'PRESCRIPTION', 'LAB_RESULT', 'UPLOAD'];
const RELEASED_KINDS: readonly string[] = ['VISIT_SUMMARY', 'PRESCRIPTION', 'LAB_RESULT'];
const VERIFY: readonly string[] = ['VERIFIED', 'UNVERIFIED', 'WITHDRAWN'];
const WINDOW_MAX_MS = 366 * 86_400_000;
const bad = (m: string) => badRequest('RECORDS_INVALID_REQUEST', m);
const str = (v: unknown, what: string, max: number): string => { if (typeof v !== 'string' || v.length < 1 || v.length > max) throw bad(`Malformed ${what}`); return v; };
const asDate = (v: unknown, what: string): Date => { const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(v) : null; if (!d || Number.isNaN(d.getTime())) throw bad(`Malformed ${what}`); return d; };
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
/** One answer for every "no such active record for this account" case: missing, another account, revoked or another kind. */
const notFoundRecord = () => notFound('RECORD_NOT_FOUND', 'no such active record');

/**
 * The MARKETPLACE side of SVC.recordsMetadata (contract `records.metadata.v1`, @kiorly/contracts 2.20.0; provider handle-reads wave 5). The marketplace owns the patient vault (SharedRecord); the
 * provider lab and clinic sites read vault METADATA over the signed port instead of the table. VAULT METADATA ONLY (docs/RECORDS_METADATA_SERVING.md): every `select` below is a closed field list, no
 * response carries the encrypted payload, the storage key, the account, a patient or clinic reference, the revocation reason, the verification reference, prescription state or the source event.
 * Every read is scoped by `sub` IN THE QUERY. The one column read beyond the response is the encrypted payload in `labReports`, decrypted here only to match an order and never returned or logged.
 * Fail closed: a database error is thrown (typed 503 at the port).
 */
@Injectable()
export class RecordsMetadataHandle implements RecordsMetadataPort {
  constructor(private readonly prisma: PrismaService) {}

  async describe(input: RecordsDescribeInput): Promise<RecordDescription> {
    const i = (input ?? {}) as Partial<RecordsDescribeInput>;
    const sub = str(i.sub, 'sub', 128); const recordId = str(i.recordId, 'recordId', 64);
    if (i.kind !== undefined && !VAULT_KINDS.includes(i.kind as string)) throw bad('Malformed kind');
    const r = await this.prisma.sharedRecord.findFirst({
      where: { id: recordId, sub, status: 'ACTIVE', ...(i.kind ? { kind: i.kind } : {}) },
      select: { id: true, kind: true, title: true, fileName: true, mimeType: true, sizeBytes: true, sha256: true },
    });
    if (!r) throw notFoundRecord();
    return { recordId: r.id, kind: r.kind as RecordsVaultKind, title: r.title, fileName: r.fileName, mimeType: r.mimeType, sizeBytes: r.sizeBytes, sha256: r.sha256 };
  }

  async labReports(input: RecordsLabReportsInput): Promise<RecordsLabReportsAnswer> {
    const i = (input ?? {}) as Partial<RecordsLabReportsInput>;
    const sub = str(i.sub, 'sub', 128);
    if (!Array.isArray(i.orderRefs) || i.orderRefs.length < 1 || i.orderRefs.length > RECORDS_METADATA_LIMITS.orderRefsMax) throw bad('Malformed orderRefs');
    const orderRefs = new Set(i.orderRefs.map((o) => str(o, 'orderRef', 64)));
    const rows = await this.prisma.sharedRecord.findMany({
      where: { sub, kind: 'LAB_RESULT' }, orderBy: { createdAt: 'desc' }, take: RECORDS_METADATA_LIMITS.labReportsMax,
      select: { id: true, sourceRef: true, reportVersion: true, verifyStatus: true, status: true, signedAt: true, createdAt: true, payloadEnc: true },
    });
    const items: RecordsLabReportItem[] = [];
    for (const r of rows) {
      const orderRef = matchedOrder(r.payloadEnc, orderRefs);
      if (!orderRef) continue;
      items.push({ recordId: r.id, orderRef, sourceRef: r.sourceRef, reportVersion: r.reportVersion, verifyStatus: r.verifyStatus && VERIFY.includes(r.verifyStatus) ? (r.verifyStatus as RecordsVerifyStatus) : null, status: r.status === 'ACTIVE' ? 'ACTIVE' : 'REVOKED', signedAt: iso(r.signedAt) });
    }
    return { items, asOf: new Date().toISOString() };
  }

  async releasedDocuments(input: RecordsReleasedDocumentsInput): Promise<RecordsReleasedDocumentsAnswer> {
    const i = (input ?? {}) as Partial<RecordsReleasedDocumentsInput>;
    const sub = str(i.sub, 'sub', 128); const clinicId = str(i.clinicId, 'clinicId', 128);
    if (!Array.isArray(i.kinds) || i.kinds.length < 1 || i.kinds.length > 3 || i.kinds.some((k) => !RELEASED_KINDS.includes(k as string))) throw bad('Malformed kinds');
    const from = asDate(i.from, 'from'); const to = asDate(i.to, 'to');
    if (to <= from || to.getTime() - from.getTime() > WINDOW_MAX_MS) throw bad('Malformed window');
    const limit = i.limit === undefined ? RECORDS_METADATA_LIMITS.releasedMax : i.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > RECORDS_METADATA_LIMITS.releasedMax) throw bad('Malformed limit');
    const rows = await this.prisma.sharedRecord.findMany({
      where: { sub, status: 'ACTIVE', clinicId, kind: { in: [...new Set(i.kinds)] }, signedAt: { gte: from, lte: to } }, orderBy: { signedAt: 'desc' }, take: limit,
      select: { id: true, kind: true, title: true, signedAt: true },
    });
    return { items: rows.map((r) => ({ recordId: r.id, kind: r.kind as RecordsReleasedKind, title: r.title, signedAt: iso(r.signedAt) })), asOf: new Date().toISOString() };
  }

  async resolveLabResult(input: RecordsResolveLabResultInput): Promise<RecordsLabResultRef> {
    const i = (input ?? {}) as Partial<RecordsResolveLabResultInput>;
    const sub = str(i.sub, 'sub', 128); const reportId = str(i.reportId, 'reportId', 128);
    const r = await this.prisma.sharedRecord.findFirst({ where: { sub, kind: 'LAB_RESULT', sourceRef: reportId }, select: { id: true } });
    return { recordId: r ? r.id : null, asOf: new Date().toISOString() };
  }
}

/** The order the lab released this version for sits inside the encrypted payload: read only to match one of the caller's own order references; the payload is never returned. */
function matchedOrder(payloadEnc: string | null, orderRefs: ReadonlySet<string>): string | null {
  if (!payloadEnc) return null;
  try { const p = JSON.parse(decryptField(payloadEnc)) as { orderId?: unknown }; return typeof p.orderId === 'string' && orderRefs.has(p.orderId) ? p.orderId : null; } catch { return null; }
}
