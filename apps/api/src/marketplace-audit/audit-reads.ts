import { Inject, Injectable, Optional } from '@nestjs/common';
import { ApiError } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { AUDIT_OUTBOX_MODE_ENV, resolveAuditOutboxMode } from '@kiorly/platform/audit-outbox/audit-outbox-public';

/**
 * AH-C2 P12-19 PR C: `AuditReadPort`, the ONE way Marketplace code reads audit rows once the audit table moves to its owner.
 *  - mode off (default): reads the local `AuditLog` table, exactly as today (no behaviour change).
 *  - mode outbox: the local table is EMPTY by design, so a local read would silently return nothing (a guard that asks "was this already offered" would then re-offer).
 *    Reads go to the owner reader (token `AUDIT_OWNER_READER`, bound by PR D). When no owner reader is bound, the owner throws, or its answer is malformed,
 *    the result is the typed 503 `AUDIT_READ_UNAVAILABLE` (fail closed): never `0`, never `[]`, never `null` for "could not ask".
 * The 7 read sites and 3 raw reads still read the local table in this PR; moving them onto this port is PR D (this PR adds the port and its tests only).
 */
export const AUDIT_OWNER_READER = 'KIORLY_AUDIT_OWNER_READER';

export interface AuditReadRow { id: string; actor: string; action: string; resource: string; resourceId: string | null; metadata: unknown | null; createdAt: Date }
export interface AuditReadQuery { where?: Record<string, unknown>; orderBy?: Record<string, 'asc' | 'desc'> | Array<Record<string, 'asc' | 'desc'>>; take?: number; skip?: number }
/** What the owner exposes (the S5 service-ports pattern, bound in PR D). Rows keep the writer's id and createdAt. */
export interface AuditOwnerReader {
  count(where?: Record<string, unknown>): Promise<number>;
  findMany(q: AuditReadQuery): Promise<AuditReadRow[]>;
  findFirst(q: AuditReadQuery): Promise<AuditReadRow | null>;
  findById(id: string): Promise<AuditReadRow | null>;
}
export interface AuditReadPort {
  /** true when reads go to the local `AuditLog` table (mode off); false when they go to the owner (mode outbox). A bad mode value is the typed 503. For raw SQL that cannot join across databases. */
  readsLocalTable(): boolean;
  count(where?: Record<string, unknown>): Promise<number>;
  findMany(q?: AuditReadQuery): Promise<AuditReadRow[]>;
  findFirst(q?: AuditReadQuery): Promise<AuditReadRow | null>;
  findById(id: string): Promise<AuditReadRow | null>;
}

export const auditReadUnavailable = (reason: string) => new ApiError(503, 'AUDIT_READ_UNAVAILABLE', 'The audit source did not answer; try again later', { port: 'audit.read', reason });

const isRow = (r: unknown): r is AuditReadRow => !!r && typeof r === 'object' && typeof (r as AuditReadRow).id === 'string' && typeof (r as AuditReadRow).action === 'string' && typeof (r as AuditReadRow).resource === 'string';

@Injectable()
export class AuditReads implements AuditReadPort {
  constructor(private readonly prisma: PrismaService, @Optional() @Inject(AUDIT_OWNER_READER) private readonly owner?: AuditOwnerReader) {}

  /** Re-read on every call so the switch is a deploy-time env change; a bad value is the typed refusal, not a silent local read. */
  private viaOwner(): boolean {
    try { return resolveAuditOutboxMode(process.env[AUDIT_OUTBOX_MODE_ENV]) === 'outbox'; } catch { throw auditReadUnavailable('MODE_INVALID'); }
  }

  private async ask<T>(call: (o: AuditOwnerReader) => Promise<unknown>, valid: (v: unknown) => v is T): Promise<T> {
    if (!this.owner) throw auditReadUnavailable('OWNER_READER_NOT_BOUND');
    let out: unknown;
    try { out = await call(this.owner); } catch (e) {
      if (e instanceof ApiError && e.getStatus() >= 400 && e.getStatus() < 500) throw e; // a definitive owner refusal keeps its status
      throw auditReadUnavailable('OWNER_UNAVAILABLE');
    }
    if (!valid(out)) throw auditReadUnavailable('MALFORMED_ANSWER');
    return out;
  }

  readsLocalTable(): boolean { return !this.viaOwner(); }

  async count(where?: Record<string, unknown>): Promise<number> {
    if (!this.viaOwner()) return this.prisma.auditLog.count({ where: where as never });
    return this.ask((o) => o.count(where), (v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0);
  }
  async findMany(q: AuditReadQuery = {}): Promise<AuditReadRow[]> {
    if (!this.viaOwner()) return (await this.prisma.auditLog.findMany(q as never)) as unknown as AuditReadRow[];
    return this.ask((o) => o.findMany(q), (v): v is AuditReadRow[] => Array.isArray(v) && v.every(isRow));
  }
  async findFirst(q: AuditReadQuery = {}): Promise<AuditReadRow | null> {
    if (!this.viaOwner()) return (await this.prisma.auditLog.findFirst(q as never)) as unknown as AuditReadRow | null;
    return this.ask((o) => o.findFirst(q), (v): v is AuditReadRow | null => v === null || isRow(v));
  }
  async findById(id: string): Promise<AuditReadRow | null> {
    if (!this.viaOwner()) return (await this.prisma.auditLog.findUnique({ where: { id } })) as unknown as AuditReadRow | null;
    return this.ask((o) => o.findById(id), (v): v is AuditReadRow | null => v === null || isRow(v));
  }
}

/** For a class that got the port injected (production) or not (a unit test built by hand). Without an injected port it reads through a port with NO owner reader: mode off reads the local table, mode outbox is the 503 (never a silent read of the empty local table). */
export const auditReadsFor = (prisma: PrismaService, injected?: AuditReadPort): AuditReadPort => injected ?? new AuditReads(prisma);
