import { Injectable, Logger, Optional } from '@nestjs/common';
import { ReplicaService } from '@kiorly/platform/outbox/outbox-public';
import type { DbClient } from '@kiorly/platform/prisma/data-split/data-clients';
import { cfg } from '@kiorly/platform/common/config';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  PAY_CONTROL_PLANE_KIND, PAY_CONTROL_PLANE_RECORD_ID, PAY_CONTROL_PLANE_REPLICA_MODEL, PAY_CONTROL_PLANE_SNAPSHOT_STATUSES, PayControlPlaneSnapshotBuildError, buildPayControlPlaneSnapshot,
  type PayControlPlaneSnapshot,
} from '@kiorly/platform/pay/pay-control-plane-public';

/**
 * AH-C2 P12-24 PR-2 (Marketplace side): the single PUBLISHER of the `PAY_CONTROL_PLANE` document to the owner of the pay path (design AH_C2_P12_24 section 3.5, option B for this kind).
 * The Marketplace stays the only writer of `GrowthConfigVersion`; whenever a GLOBAL `PAY_CONTROL_PLANE` version changes what the owner may use (approve, withdraw, activation) the allow-listed
 * snapshot is rebuilt whole (`buildPayControlPlaneSnapshot`, library 0.45.0, no diffing, so repair and heartbeat are idempotent) and handed to `ReplicaService.publishChange` THROUGH THE
 * TRANSACTION CLIENT of the write: the outbox row commits or rolls back with the status change, so the owner is never silently behind a committed approval. Value-blind: it carries the
 * document exactly as `validateControlPlane` accepted it at write time and sets no value, default, route or account.
 *
 * DEFAULT OFF. Nothing is published, and no write path changes shape, unless `PAY_CONTROL_PLANE_REPLICA_PUBLISH=on` (read per call, so a test or an operator switch needs no restart). Nothing in the
 * owner reads the snapshot yet (the library source port and the owner wiring are separate rows), so even when on it is inert for payments and the signed handle read stays the live path (rollback = unset).
 *
 * Caller contract of the library builder, as applied here:
 *  - superseded rows carry `effectiveTo` (`GrowthConfigService.activateDue` sets it), so history leaves the snapshot once it ended; a stall at the 20-row cap fails LOUD (`TOO_MANY_ROWS`, the write rolls back), never truncates;
 *  - `asOf` is the logical time of the write (the `now` of `approve`/`withdraw`/`activateDue`); `republishAll(asOf)` takes it as a parameter so a repair with a fixed `asOf` is byte-identical;
 *  - the caller bounds the size: a record above `PAY_CP_MAX_RECORD_BYTES` or a snapshot above `PAY_CP_MAX_SNAPSHOT_BYTES` is refused (ESTIMATE bounds, operational, not legal).
 *
 * The default row (`PROPOSED_DEFAULT`, `EMPTY_CONTROL_PLANE`) is an ordinary ACTIVE row to the builder: `GrowthConfigService` materialises it (outside a transaction, with its own retry) and calls `publishStandalone`
 * right after; the heartbeat repairs a crash between the two (the owner is closed on a missing snapshot in real mode, so the gap is fail closed, design F-5).
 *
 * OPERATING ASSUMPTION (same as the counsel publisher, `counsel-publisher.ts`, W916 P1; the OPEN item P12-16-PR3-REPLICA-VERSION covers both): ONE effective publisher with a synchronised clock. The replica version is
 * `max(Date.now() * 1000, lastVersion + 1)` per process and the owner ignores a version that is not newer than the one it holds; after a clock skew an earlier approved state can be served until the next heartbeat
 * republishes the current one. Settle the database-clock allocator before any LIVE payment depends on this path; money is MOCK until then.
 */
export const PAY_CP_SOURCE_DB = 'MARKETPLACE' as const;
export const PAY_CP_TARGET_DBS: ['PLATFORM'] = ['PLATFORM'];
export const PAY_CP_PUBLISH_ENV = 'PAY_CONTROL_PLANE_REPLICA_PUBLISH';
export const PAY_CP_MAX_RECORD_BYTES = 128 * 1024;
export const PAY_CP_MAX_SNAPSHOT_BYTES = 1024 * 1024;
/** Operational, not legal (design 3.4): 5 minutes (ESTIMATE). The owner closes in real mode when its snapshot is older than its own age bound (30 minutes, ESTIMATE). */
export const PAY_CP_HEARTBEAT_MS = 5 * 60_000;

export type PayCpPublishCode = 'RECORD_TOO_LARGE' | 'SNAPSHOT_TOO_LARGE' | 'NO_REPLICA_TRANSPORT';
export class PayControlPlanePublishError extends Error {
  constructor(readonly code: PayCpPublishCode, detail?: string) { super(`pay control plane publish refused: ${code}${detail ? ` (${detail})` : ''}`); this.name = 'PayControlPlanePublishError'; }
}
/** Typed failures leave the write transaction rolled back; callers on a read path (`activateDue`) recognise them with this guard and hold the row instead of failing every read. */
export const isPayCpPublishFailure = (e: unknown): e is PayControlPlanePublishError | PayControlPlaneSnapshotBuildError => e instanceof PayControlPlanePublishError || e instanceof PayControlPlaneSnapshotBuildError;

/** Publishing is OFF unless explicitly switched on. */
export const payCpPublishEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => (env[PAY_CP_PUBLISH_ENV] ?? '').trim().toLowerCase() === 'on';
/** The only row family that is ever published: the GLOBAL control-plane document. */
export const isPayCpPublished = (kind: string, scope: string, scopeId: string): boolean => kind === PAY_CONTROL_PLANE_KIND && scope === 'GLOBAL' && scopeId === '';

/** The transaction client of a GrowthConfigService write (structural, so the publisher does not import the generated client types). */
export interface PayCpTx {
  growthConfigVersion: { findMany(args: unknown): Promise<{ id: string; version: number; status: string; effectiveFrom: Date | null; effectiveTo: Date | null; ticket: string | null; payload: unknown }[]> };
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}

@Injectable()
export class PayControlPlanePublisher {
  private readonly log = new Logger('pay-control-plane-publisher');
  private lastVersion = 0;
  /** Real payment mode and the switch (overridable in a unit test). */
  isReal: () => boolean = () => cfg().pspMode === 'real';
  enabled: () => boolean = () => payCpPublishEnabled();
  constructor(@Optional() private readonly replica?: ReplicaService) {}

  /** Microsecond-scaled and strictly increasing per process: two publishes in one millisecond (approve -> activate) must not share a version (the outbox dedupes on `replica:<model>:<record>:<version>`). Number-safe: 1.8e15 < 2^53. */
  private nextVersion(): number { const v = Math.max(Date.now() * 1000, this.lastVersion + 1); this.lastVersion = v; return v; }

  /** Whether a write of this row has to be published by the caller's transaction (switch on and a published row family). Cheap and side-effect free: lets the service keep its old code path when off. */
  applies(kind: string, scope: string, scopeId: string): boolean { return this.enabled() && isPayCpPublished(kind, scope, scopeId); }

  /** The snapshot as the owner will read it (pure over the rows the transaction sees). Exposed for the parity test. */
  async snapshotOf(tx: PayCpTx, asOf: Date): Promise<PayControlPlaneSnapshot> {
    const rows = await tx.growthConfigVersion.findMany({
      where: { kind: PAY_CONTROL_PLANE_KIND, scope: 'GLOBAL', scopeId: '', status: { in: [...PAY_CONTROL_PLANE_SNAPSHOT_STATUSES] } },
      select: { id: true, version: true, status: true, effectiveFrom: true, effectiveTo: true, ticket: true, payload: true },
    });
    const snapshot = buildPayControlPlaneSnapshot({ asOf, rows: rows.map((r) => ({ id: r.id, version: r.version, status: r.status, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, ticket: r.ticket, record: r.payload })) });
    for (const r of snapshot.rows) {
      const n = Buffer.byteLength(JSON.stringify(r.record), 'utf8');
      if (n > PAY_CP_MAX_RECORD_BYTES) throw new PayControlPlanePublishError('RECORD_TOO_LARGE', `version ${r.version}: ${n} > ${PAY_CP_MAX_RECORD_BYTES}`);
    }
    const wire = Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
    if (wire > PAY_CP_MAX_SNAPSHOT_BYTES) throw new PayControlPlanePublishError('SNAPSHOT_TOO_LARGE', `${wire} > ${PAY_CP_MAX_SNAPSHOT_BYTES}`);
    return snapshot;
  }

  /**
   * Publish the snapshot inside the caller's transaction. Returns false when the switch is off, the row is not the published family, or no replica transport is wired outside real mode
   * (nothing is published). In real payment mode a missing transport is loud (the write is refused and rolled back). Build and size failures throw typed errors and roll the caller back.
   */
  async publish(tx: PayCpTx, kind: string, scope: string, scopeId: string, asOf: Date): Promise<boolean> {
    if (!this.applies(kind, scope, scopeId)) return false;
    if (!this.replica) {
      if (this.isReal()) throw new PayControlPlanePublishError('NO_REPLICA_TRANSPORT', 'no ReplicaService wired in real payment mode');
      this.log.warn('no replica transport: the pay control plane is not published (the owner stays on its closed default)'); return false;
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'pay-control-plane-publish'}))`; // one publisher at a time: rows are read after the previous commit
    const data = await this.snapshotOf(tx, asOf);
    await this.replica.publishChange(tx as unknown as DbClient, PAY_CP_SOURCE_DB, PAY_CP_TARGET_DBS, { model: PAY_CONTROL_PLANE_REPLICA_MODEL, recordId: PAY_CONTROL_PLANE_RECORD_ID, version: this.nextVersion(), data: data as unknown as Record<string, unknown> });
    return true;
  }

  /** Own transaction: for the default-row materialisation (outside a transaction) and for the heartbeat. */
  async publishStandalone(prisma: PrismaService, asOf = new Date()): Promise<boolean> {
    if (!this.enabled()) return false;
    return prisma.$transaction((tx) => this.publish(tx as unknown as PayCpTx, PAY_CONTROL_PLANE_KIND, 'GLOBAL', '', asOf));
  }

  /**
   * Idempotent repair and heartbeat: republish the one record. Same state and the same `asOf` give a byte-identical snapshot (a new replica version, same content); the heartbeat passes the tick time,
   * which is what moves the owner's age bound. A typed failure is returned (and logged) and never thrown, so it cannot stop the counsel tick; any other error is rethrown.
   */
  async republishAll(prisma: PrismaService, asOf = new Date()): Promise<{ published: number; failed: { code: string }[] }> {
    try { return { published: (await this.publishStandalone(prisma, asOf)) ? 1 : 0, failed: [] }; }
    catch (e) {
      if (!isPayCpPublishFailure(e)) throw e;
      this.log.error(`pay control plane republish failed: ${e.code}`); return { published: 0, failed: [{ code: e.code }] };
    }
  }
}
