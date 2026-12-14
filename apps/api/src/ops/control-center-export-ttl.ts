/**
 * Control Center administrative export TTL + download auditing helpers (P0 §24 / §38-O residual).
 *
 * Exported artifacts and signed download links expire in hours (not days). Audit metadata
 * carries actor/scope/rows/size-class only — never PHI or CSV payload. Prefer extending
 * existing export paths (leads CSV, …) over a new search/warehouse system.
 *
 * Artifact bodies: L1 process Map + durable encrypted object-store prefix
 * (`control-center-export-durable.ts`, same STORAGE_LOCAL_DIR as vault). No warehouse.
 *
 * Does not touch jwt-auth.guard.ts. Resource ABAC (#157) stays the authority for who may generate.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { growthKey } from '../common/privacy-hash';
import {
  clearDurableExportArtifactsForTests,
  deleteDurableExportArtifact,
  deleteDurableExportArtifactsForActor,
  readDurableExportArtifact,
  writeDurableExportArtifact,
} from './control-center-export-durable';

/** Documented TTL for Control Center admin export artifacts / signed download links. */
export const CONTROL_CENTER_EXPORT_TTL_HOURS = 4;
export const CONTROL_CENTER_EXPORT_TTL_MS = CONTROL_CENTER_EXPORT_TTL_HOURS * 60 * 60 * 1000;

export type ExportSizeClass = 'XS' | 'S' | 'M' | 'L' | 'XL';
export type ExportDownloadOutcome = 'GENERATED' | 'DOWNLOADED' | 'EXPIRED' | 'DENIED' | 'NOT_FOUND' | 'BAD_TOKEN';

export type ExportAuditMetadata = {
  exportId: string;
  scope: string;
  rows: number;
  sizeClass: ExportSizeClass;
  byteLength: number;
  truncated?: boolean;
  markets?: string[];
  expiresAt: string;
  ttlHours: number;
  outcome: ExportDownloadOutcome;
};

export type SignedExportClaims = {
  v: 1;
  eid: string;
  scope: string;
  actor: string;
  iat: number;
  exp: number;
  n: string;
};

export type ExportArtifact = {
  id: string;
  scope: string;
  actor: string;
  filename: string;
  contentType: string;
  body: string;
  rows: number;
  byteLength: number;
  sizeClass: ExportSizeClass;
  truncated: boolean;
  markets: string[];
  createdAt: Date;
  expiresAt: Date;
};

const PREFIX = 'kxce1';
const signKey = () => growthKey('control-center-export-download');
const sign = (body: string) => createHmac('sha256', signKey()).update(`${PREFIX}.${body}`).digest('base64url');

/** Byte-length size class for audit (not PHI). Thresholds are fixed and documented. */
export function exportSizeClass(byteLength: number): ExportSizeClass {
  const n = Math.max(0, Math.floor(Number(byteLength) || 0));
  if (n < 10_240) return 'XS';
  if (n < 102_400) return 'S';
  if (n < 1_048_576) return 'M';
  if (n < 10_485_760) return 'L';
  return 'XL';
}

export function exportExpiresAt(now = new Date(), ttlMs = CONTROL_CENTER_EXPORT_TTL_MS): Date {
  return new Date(now.getTime() + ttlMs);
}

export function isExportExpired(expiresAt: Date | string | number, now = new Date()): boolean {
  const t = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
  if (!Number.isFinite(t)) return true;
  return t <= now.getTime();
}

/** Audit metadata shape: actor is recorded on AuditLog.actor; this object never includes payload/PHI. */
export function buildExportAuditMetadata(input: {
  exportId: string;
  scope: string;
  rows: number;
  byteLength: number;
  expiresAt: Date | string;
  outcome: ExportDownloadOutcome;
  truncated?: boolean;
  markets?: string[];
  ttlHours?: number;
}): ExportAuditMetadata {
  const expiresAt = input.expiresAt instanceof Date ? input.expiresAt.toISOString() : new Date(input.expiresAt).toISOString();
  return {
    exportId: input.exportId,
    scope: input.scope,
    rows: Math.max(0, Math.floor(input.rows) || 0),
    sizeClass: exportSizeClass(input.byteLength),
    byteLength: Math.max(0, Math.floor(input.byteLength) || 0),
    ...(input.truncated !== undefined ? { truncated: !!input.truncated } : {}),
    ...(input.markets ? { markets: [...input.markets] } : {}),
    expiresAt,
    ttlHours: input.ttlHours ?? CONTROL_CENTER_EXPORT_TTL_HOURS,
    outcome: input.outcome,
  };
}

export function newExportId(): string {
  return `cxe_${randomBytes(12).toString('base64url')}`;
}

export function issueExportDownloadToken(
  claims: { exportId: string; scope: string; actor: string; expiresAt: Date },
  now = Date.now(),
): { token: string; expiresAt: string } {
  const iat = Math.floor(now / 1000);
  const exp = Math.floor(claims.expiresAt.getTime() / 1000);
  const bodyClaims: SignedExportClaims = {
    v: 1,
    eid: claims.exportId,
    scope: claims.scope,
    actor: claims.actor,
    iat,
    exp,
    n: randomBytes(8).toString('base64url'),
  };
  const body = Buffer.from(JSON.stringify(bodyClaims)).toString('base64url');
  return { token: `${PREFIX}.${body}.${sign(body)}`, expiresAt: claims.expiresAt.toISOString() };
}

export type ExportTokenCheck =
  | { ok: true; claims: SignedExportClaims }
  | { ok: false; reason: 'MALFORMED' | 'BAD_SIGNATURE' | 'EXPIRED' };

export function verifyExportDownloadToken(token: unknown, now = Date.now()): ExportTokenCheck {
  if (typeof token !== 'string' || token.length > 2048) return { ok: false, reason: 'MALFORMED' };
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX) return { ok: false, reason: 'MALFORMED' };
  const expected = Buffer.from(sign(parts[1]!));
  const got = Buffer.from(parts[2]!);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return { ok: false, reason: 'BAD_SIGNATURE' };
  let c: SignedExportClaims;
  try {
    c = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as SignedExportClaims;
  } catch {
    return { ok: false, reason: 'MALFORMED' };
  }
  if (
    c?.v !== 1 ||
    typeof c.eid !== 'string' ||
    typeof c.scope !== 'string' ||
    typeof c.actor !== 'string' ||
    typeof c.exp !== 'number'
  ) {
    return { ok: false, reason: 'MALFORMED' };
  }
  if (c.exp * 1000 <= now) return { ok: false, reason: 'EXPIRED' };
  return { ok: true, claims: c };
}

/**
 * L1 process-local cache (no warehouse). Durable SoT lives under STORAGE_LOCAL_DIR
 * via control-center-export-durable (shared object-store root with vault uploads).
 */
const artifacts = new Map<string, ExportArtifact>();

function dropExpired(id: string, a: ExportArtifact, now: Date): null {
  artifacts.delete(id);
  deleteDurableExportArtifact(id);
  void a;
  void now;
  return null;
}

function sweep(now = new Date()): void {
  for (const [id, a] of artifacts) {
    if (isExportExpired(a.expiresAt, now)) dropExpired(id, a, now);
  }
}

export function putExportArtifact(
  input: Omit<ExportArtifact, 'id' | 'byteLength' | 'sizeClass' | 'createdAt' | 'expiresAt'> & {
    id?: string;
    createdAt?: Date;
    expiresAt?: Date;
  },
): ExportArtifact {
  sweep(input.createdAt ?? new Date());
  const createdAt = input.createdAt ?? new Date();
  const expiresAt = input.expiresAt ?? exportExpiresAt(createdAt);
  const byteLength = Buffer.byteLength(input.body, 'utf8');
  const row: ExportArtifact = {
    id: input.id ?? newExportId(),
    scope: input.scope,
    actor: input.actor,
    filename: input.filename,
    contentType: input.contentType,
    body: input.body,
    rows: input.rows,
    byteLength,
    sizeClass: exportSizeClass(byteLength),
    truncated: input.truncated,
    markets: [...input.markets],
    createdAt,
    expiresAt,
  };
  artifacts.set(row.id, row);
  writeDurableExportArtifact(row);
  return row;
}

export function getExportArtifact(id: string, now = new Date()): ExportArtifact | null {
  sweep(now);
  let a = artifacts.get(id) ?? null;
  if (!a) {
    a = readDurableExportArtifact(id);
    if (a) artifacts.set(a.id, a);
  }
  if (!a) return null;
  if (isExportExpired(a.expiresAt, now)) return dropExpired(a.id, a, now);
  return a;
}

/**
 * Revoke (drop) an artifact body immediately — L1 + durable. Used after assignment
 * revoke / offboard / explicit export revoke so signed tokens cannot re-download.
 */
export function revokeExportArtifact(id: string): boolean {
  const hadMem = artifacts.delete(id);
  const hadDisk = deleteDurableExportArtifact(id);
  return hadMem || hadDisk;
}

/** Drop every artifact owned by actor (offboard / seat revoke). Returns count removed. */
export function revokeExportArtifactsForActor(actor: string): number {
  let mem = 0;
  for (const [id, a] of [...artifacts]) {
    if (a.actor === actor) {
      artifacts.delete(id);
      mem += 1;
    }
  }
  // Disk may hold rows this process never cached (multi-instance / restart).
  const disk = deleteDurableExportArtifactsForActor(actor);
  return Math.max(mem, disk);
}

/** Test helper — clears the in-memory registry and durable export prefix. */
export function clearExportArtifactsForTests(): void {
  artifacts.clear();
  clearDurableExportArtifactsForTests();
}

/** Test helper — drop L1 only so durable hydration can be asserted. */
export function forgetExportArtifactCacheForTests(): void {
  artifacts.clear();
}
