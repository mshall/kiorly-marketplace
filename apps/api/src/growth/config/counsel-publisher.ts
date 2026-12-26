import { Injectable, Logger, Optional } from '@nestjs/common';
import { ReplicaService } from '@kiorly/platform/outbox/outbox-public';
import type { DbClient } from '@kiorly/platform/prisma/data-split/data-clients';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  COUNSEL_RECORD_KINDS, COUNSEL_REPLICA_MODEL, SNAPSHOT_STATUSES, buildCounselSnapshot, CounselSnapshotBuildError,
  type CounselRecordKind, type CounselSnapshot,
} from '@kiorly/platform/commissions/commission-policy-public';

/**
 * AH-C2 P12-22 PR-3 (Marketplace side): the single PUBLISHER of the counsel and disclosure records to the commissions owner. The Marketplace stays the only writer of
 * `GrowthConfigVersion`; whenever a version of kind COMMISSION_COUNSEL_SIGNOFF or COMMISSION_DISCLOSURE (scope MARKET) changes what the owner may see, the allow-listed
 * snapshot of that kind and market is rebuilt (`buildCounselSnapshot`, library 0.44.0) and handed to `ReplicaService.publishChange` THROUGH THE TRANSACTION CLIENT of the write
 * (the outbox row commits or rolls back with the status change; the owner never reads `kiorly_marketplace`). Value-blind (class F): it carries whatever was approved, sets no value,
 * default or wording, and publishes nothing for GLOBAL rows (the owner defaults to NOT_REVIEWED, which is also the GLOBAL default).
 *
 * Caller contract of the library builder (W881 R4 to R6), as applied here:
 *  - R4 superseded rows carry `effectiveTo`: `GrowthConfigService.activateDue` sets it on every row it supersedes (SUPERSEDED or ROLLED_BACK), so history leaves the snapshot once it ended
 *    and the 20-row cap does not stall; a stall would fail LOUD (`TOO_MANY_ROWS`, the write rolls back), never truncate. Pinned by the integration spec (30 successive versions).
 *  - R5 `asOf` is the logical time of the write (the `now` of `approve`/`withdraw`/`activateDue`); `republishAll(asOf)` takes it as a parameter, so a repair run with a fixed `asOf`
 *    produces byte-identical snapshots.
 *  - R5 one market and one kind per call; the rows are selected by (kind, scope MARKET, scopeId) before the builder runs.
 *  - R6 the caller bounds the size: a retained record above `COUNSEL_MAX_RECORD_BYTES`, or a snapshot above `COUNSEL_MAX_SNAPSHOT_BYTES`, is refused (the validator caps each text at 4000 characters, so a legitimate record is far below).
 *
 * OPERATING ASSUMPTION (W916 P1, recorded here as the document of it): ONE effective publisher with a synchronised clock. The replica version is `max(Date.now() * 1000, lastVersion + 1)` and the owner ignores
 * a version that is not newer than the one it holds. Two instances whose clocks differ by more than the gap between two writes can therefore give a LATER write a LOWER version; the owner keeps the
 * higher-version snapshot (an earlier state) until the next heartbeat tick republishes the current state with a fresh, higher version (`COUNSEL_HEARTBEAT_MS`, 5 minutes; the lagging instance wins again once the previous write is older than its skew).
 * The loser is always a state an approver intended, and the owner reads it as closed or stale (never invented). The bounded repair is pinned by the integration spec ("P1 clock skew"). Why not derive the version from
 * stored state under the lock: the only per-record version on this side is inside generic outbox event payloads (a JSON-path read of a table this service does not own, with no verified retention guarantee, and still
 * the clock when no row is left), so it would be a partial fix with a new coupling; a correct one is a dedicated per-record sequence (a schema change, outside this PR). It is deferred and MUST be settled (sequence,
 * or a single publisher with a documented clock bound) before LIVE payouts depend on this path; money is MOCK until then.
 */
export const COUNSEL_SOURCE_DB = 'MARKETPLACE' as const;
export const COUNSEL_TARGET_DBS: ['PLATFORM'] = ['PLATFORM'];
/** UTF-8 bytes of one published record (a disclosure has 4 texts of at most 4000 characters, 3 bytes each at worst). */
export const COUNSEL_MAX_RECORD_BYTES = 64 * 1024;
export const COUNSEL_MAX_SNAPSHOT_BYTES = 512 * 1024;
const MARKET_RE = /^[A-Z]{2}$/;

export type CounselPublishCode = 'RECORD_TOO_LARGE' | 'SNAPSHOT_TOO_LARGE';
export class CounselPublishError extends Error {
  constructor(readonly code: CounselPublishCode, detail?: string) { super(`counsel publish refused: ${code}${detail ? ` (${detail})` : ''}`); this.name = 'CounselPublishError'; }
}
/** Both typed failures leave the write transaction rolled back; callers that must not stall other work (`activateDue` on a read path) recognise them with this guard. */
export const isCounselPublishFailure = (e: unknown): e is CounselPublishError | CounselSnapshotBuildError => e instanceof CounselPublishError || e instanceof CounselSnapshotBuildError;

/** The transaction client of a GrowthConfigService write (structural, so the publisher does not import the generated client types). */
export interface CounselTx {
  growthConfigVersion: { findMany(args: unknown): Promise<{ version: number; status: string; effectiveFrom: Date | null; effectiveTo: Date | null; payload: unknown }[]> };
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}

/** A row the owner may be told about: a counsel or disclosure record of ONE market. Everything else (drafts, GLOBAL rows, other kinds) is never published. */
export const isCounselPublished = (kind: string, scope: string, scopeId: string): boolean => scope === 'MARKET' && (COUNSEL_RECORD_KINDS as readonly string[]).includes(kind) && MARKET_RE.test(scopeId);

@Injectable()
export class CounselPublisher {
  private readonly log = new Logger('counsel-publisher');
  private lastVersion = 0;
  constructor(@Optional() private readonly replica?: ReplicaService) {}

  /**
   * Replica versions are monotonic per record (an older one is ignored by the owner) and the outbox dedupes on `replica:<model>:<market>:<version>`. Two writes in the same millisecond
   * would share a version and the second would be dropped, so the version is microsecond-scaled and strictly increasing per process (Number-safe: 1.8e15 < 2^53); writes of one record are also serialised by the advisory lock.
   */
  private nextVersion(): number { const v = Math.max(Date.now() * 1000, this.lastVersion + 1); this.lastVersion = v; return v; }

  /** The snapshot of one kind and market as the owner will read it (pure over the rows the transaction sees). Exposed for the parity test. */
  async snapshotOf(tx: CounselTx, kind: CounselRecordKind, market: string, asOf: Date): Promise<CounselSnapshot> {
    const rows = await tx.growthConfigVersion.findMany({
      where: { kind, scope: 'MARKET', scopeId: market, status: { in: [...SNAPSHOT_STATUSES] } },
      select: { version: true, status: true, effectiveFrom: true, effectiveTo: true, payload: true },
    });
    const snapshot = buildCounselSnapshot({ market, asOf, rows: rows.map((r) => ({ version: r.version, status: r.status, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, record: r.payload })) });
    let total = 0;
    for (const r of snapshot.rows) {
      const n = Buffer.byteLength(JSON.stringify(r.record), 'utf8');
      if (n > COUNSEL_MAX_RECORD_BYTES) throw new CounselPublishError('RECORD_TOO_LARGE', `version ${r.version}: ${n} > ${COUNSEL_MAX_RECORD_BYTES}`);
      total += n;
    }
    const wire = Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
    if (wire > COUNSEL_MAX_SNAPSHOT_BYTES) throw new CounselPublishError('SNAPSHOT_TOO_LARGE', `${wire} > ${COUNSEL_MAX_SNAPSHOT_BYTES} (records ${total})`);
    return snapshot;
  }

  /**
   * Publish the snapshot of (kind, market) inside the caller's transaction. Returns false when the row is not a published kind or no replica transport is wired (nothing is published,
   * so the owner stays on its closed default). Any build or size failure throws a typed error and the caller's transaction rolls back.
   */
  async publish(tx: CounselTx, kind: string, scope: string, scopeId: string, asOf: Date): Promise<boolean> {
    if (!isCounselPublished(kind, scope, scopeId)) return false;
    if (!this.replica) { this.log.warn(`no replica transport: ${kind} ${scopeId} not published (the owner stays closed)`); return false; }
    const k = kind as CounselRecordKind;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`counsel-publish:${kind}:${scopeId}`}))`; // one publisher per (kind, market) at a time: rows are read after the previous commit
    const data = await this.snapshotOf(tx, k, scopeId, asOf);
    await this.replica.publishChange(tx as unknown as DbClient, COUNSEL_SOURCE_DB, COUNSEL_TARGET_DBS, { model: COUNSEL_REPLICA_MODEL[k], recordId: scopeId, version: this.nextVersion(), data: data as unknown as Record<string, unknown> });
    return true;
  }

  /**
   * Idempotent repair and heartbeat: republish every (kind, market) that has at least one row. Same state and the same `asOf` give byte-identical snapshots (a new replica version, same content);
   * the heartbeat passes the tick time, which is what moves the owner's age bound. One transaction per (kind, market); a typed failure of one is returned in `failed` (and logged) and never stops the others; any other error is rethrown.
   */
  async republishAll(prisma: PrismaService, asOf = new Date()): Promise<{ published: number; failed: { kind: string; market: string; code: string }[] }> {
    const pairs = await prisma.growthConfigVersion.findMany({ where: { kind: { in: [...COUNSEL_RECORD_KINDS] }, scope: 'MARKET' }, select: { kind: true, scopeId: true }, distinct: ['kind', 'scopeId'], orderBy: [{ kind: 'asc' }, { scopeId: 'asc' }] });
    let published = 0; const failed: { kind: string; market: string; code: string }[] = [];
    for (const p of pairs) {
      try { if (await prisma.$transaction((tx) => this.publish(tx as unknown as CounselTx, p.kind, 'MARKET', p.scopeId, asOf))) published++; }
      catch (e) {
        if (!isCounselPublishFailure(e)) throw e;
        failed.push({ kind: p.kind, market: p.scopeId, code: e.code }); this.log.error(`republish ${p.kind} ${p.scopeId} failed: ${e.code}`);
      }
    }
    return { published, failed };
  }
}
