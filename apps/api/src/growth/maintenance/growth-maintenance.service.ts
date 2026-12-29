import { Injectable } from '@nestjs/common';
import { subRefOf } from '@kiorly/platform/common/privacy-hash';
import { memberHashOf } from '../corporate/corporate-code';
import { loyaltyHashOf } from '../loyalty/partnership-code';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { DEFAULT_RETENTION } from '../config/growth-defaults';
import { auditOutboxActive } from '../../marketplace-audit/marketplace-audit-public';

export interface EraseResult { touchpointsDeleted: number; touchpointsAnonymised: number; eventsDeleted: number; visitorKeys: number; [phase2: string]: number }
export interface PurgeResult {
  ipHashBlanked: number; touchpointsDeletedUnlinked: number; touchpointsDeletedLinked: number; eventsDeleted: number; fraudSignalsDeleted: number;
  /** GRW-P2-X1 (growth_purge_expired_v2): the Phase 2 tables. */
  assistantTurnsDeleted?: number; assistantToolCallsDeleted?: number; assistantSessionsDeleted?: number; lifecycleDecisionsDeleted?: number; rewardLedgerEntriesDeleted?: number; rewardLotsDeleted?: number; qualificationChecksDeleted?: number; jobRunsDeleted?: number;
  /** GRW-P3-A (growth_purge_experiments). */
  experimentExposuresPurged?: number;
  /** GRW-P4-C (growth_purge_corporate). */
  corporateHrRowsPurged?: number; corporateHrBatchesPurged?: number; corporateLedgerEntriesPurged?: number;
  /** GRW-P4-D (growth_purge_loyalty). */
  loyaltyLedgerEntriesPurged?: number; loyaltyAccountsPurged?: number; partnershipRedemptionsPurged?: number;
}

/**
 * Thin, logic-free wrappers over the two SECURITY DEFINER SQL functions that are the ONLY way to change or remove a GrowthTouchpoint
 * (the table is append-only, see migration 20261128100000_growth_core). Both write their audit event inside the database: an AuditLog row in mode off (the default),
 * one OutboxEvent xdb.audit.recorded.v1 per audit row in mode outbox (AUDIT_OUTBOX_MODE, P12-26). Wave 2 consumers (subject.deleted, retention job) call these;
 * policy decisions (which months, when to run) belong to them, not here.
 */
@Injectable()
export class GrowthMaintenanceService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs one audited SQL function. Mode off: the plain call, exactly as before. Mode outbox: one transaction that first sets kx.audit_outbox_mode for that transaction
   * only, so the function writes its audit event to the outbox and an outbox failure rolls the whole call back. An invalid mode throws before any SQL runs.
   */
  private audited<T>(call: (db: Pick<PrismaService, '$queryRaw'>) => Promise<T>): Promise<T> {
    if (!auditOutboxActive()) return call(this.prisma);
    // the purge can run for minutes on a large table; the default 5 s interactive-transaction limit would abort it
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('kx.audit_outbox_mode', 'outbox', true)`;
      return call(tx);
    }, { timeout: 600_000 });
  }

  async eraseSubject(sub: string): Promise<EraseResult> {
    const rows = await this.audited((db) => db.$queryRaw<{ r: EraseResult }[]>`SELECT growth_erase_subject(${sub}) AS r`);
    // GRW-P2-B1/B2 (migration 20261217090000): approval requests, recoverable losses and unrevealed coupon seals of the subject
    const more = await this.prisma.$queryRaw<{ r: Record<string, number> }[]>`SELECT growth_erase_rewards_engine(${sub}) AS r`;
    // GRW-P1-J: the PatientRegistered fact is keyed by the person's pseudonymous reference, so it leaves with the person (it is a plain row, not append-only)
    const registered = await this.prisma.growthEvent.deleteMany({ where: { dedupeKey: `fact|PatientRegistered|${subRefOf(sub)}` } });
    // GRW-P3-A (migration 20270107090000): experiment exposures of an authenticated unit
    const exp = await this.prisma.$queryRaw<{ r: Record<string, number> }[]>`SELECT growth_erase_experiments(${sub}) AS r`;
    // GRW-P4-C (migration 20270128093000): a corporate member row is keyed by a hash only the application can compute, so it is passed in
    const corp = await this.prisma.$queryRaw<{ r: Record<string, number> }[]>`SELECT growth_erase_corporate(${memberHashOf(sub)}) AS r`;
    // GRW-P4-D (migration 20270218090000): the loyalty account keeps its ledger but loses the person; a partnership redemption is keyed by a hash only the application can compute
    const loy = await this.prisma.$queryRaw<{ r: Record<string, number> }[]>`SELECT growth_erase_loyalty(${sub}, ${loyaltyHashOf(sub)}) AS r`;
    const r = { ...rows[0].r, ...more[0].r, ...exp[0].r, ...corp[0].r, ...loy[0].r };
    return { ...r, eventsDeleted: Number(r.eventsDeleted) + registered.count };
  }

  async purgeExpired(opts: { now?: Date; linkedMonths?: number; unlinkedMonths?: number } = {}): Promise<PurgeResult> {
    const now = opts.now ?? new Date();
    const rows = await this.audited((db) => db.$queryRaw<{ r: PurgeResult }[]>`SELECT growth_purge_expired_v2(${now}::timestamptz, ${opts.linkedMonths ?? DEFAULT_RETENTION.linkedMonths}::int, ${opts.unlinkedMonths ?? DEFAULT_RETENTION.unlinkedMonths}::int) AS r`);
    const exp = await this.prisma.$queryRaw<{ r: Record<string, number> }[]>`SELECT growth_purge_experiments(${now}::timestamptz, ${opts.unlinkedMonths ?? DEFAULT_RETENTION.unlinkedMonths}::int) AS r`;
    // GRW-P4-C: HR list rows past their match window and ledger rows of long-ended accounts
    const corp = await this.prisma.$queryRaw<{ r: Record<string, number> }[]>`SELECT growth_purge_corporate(${now}::timestamptz) AS r`;
    // GRW-P4-D: ledger and accounts of people who have been inactive for years with no points, and redemptions of long-ended programs
    const loy = await this.prisma.$queryRaw<{ r: Record<string, number> }[]>`SELECT growth_purge_loyalty(${now}::timestamptz) AS r`;
    return { ...rows[0].r, ...exp[0].r, ...corp[0].r, ...loy[0].r } as PurgeResult;
  }
}
