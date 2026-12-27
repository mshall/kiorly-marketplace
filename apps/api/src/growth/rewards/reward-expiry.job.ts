import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@kiorly/prisma-client';
import { cfg } from '@kiorly/platform/common/config';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { RewardEventsService } from './reward-events.service';
import { RewardHoldService } from './reward-hold.service';
import { RewardLedgerService, expireKey } from './reward-ledger.service';
import { RewardPolicyService } from './reward-policy.service';
import { RewardRedemptionService } from './reward-redemption.service';
import { GuardianReads } from '../../common/ports/guardian-reads';

export interface ExpiryRunResult { expiredLots: number; expiredMinor: number; refundCreditRefunds: number; releasedReservations: number; releasedHolds: number; endedMembers: number }

/**
 * The reward housekeeping job (hourly, idempotent, also callable on demand): expires every lot past its expiry (first-in-first-expiring consumption means the oldest value goes first), converts
 * the unspent rest of an expired REFUND_CREDIT lot into a refund to the ORIGINAL payment method (the patient's own money, rules `refundCreditOnExpiry`; a system reversal, never a patient-triggered
 * cash-out), releases reservations of bookings that died or whose payment failed, releases holds past `holdMaxDays`, and ends household membership of dependants who left the guardian link.
 * Value reserved for a payment in flight is never expired under it: it expires in the run after the payment resolves.
 */
@Injectable()
export class RewardExpiryJob implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('reward-expiry');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly ledger: RewardLedgerService, private readonly policy: RewardPolicyService, private readonly events: RewardEventsService, private readonly outbox: OutboxService, private readonly redemption: RewardRedemptionService, private readonly holds: RewardHoldService, private readonly guardians: GuardianReads) {}

  onModuleInit() {
    if (!cfg().jobsEnabled) return;
    this.timer = setInterval(() => void this.runOnce().catch((e) => this.log.warn(`reward housekeeping failed: ${(e as Error).message}`)), 3600_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async runOnce(now = new Date()): Promise<ExpiryRunResult> {
    const { rules, versionId } = await this.policy.rewardRules();
    const out: ExpiryRunResult = { expiredLots: 0, expiredMinor: 0, refundCreditRefunds: 0, releasedReservations: 0, releasedHolds: 0, endedMembers: 0 };

    const due = await this.prisma.rewardLot.findMany({ where: { expiresAt: { lte: now }, status: { in: ['ACTIVE', 'HELD'] } }, orderBy: { expiresAt: 'asc' }, take: 500, select: { id: true } });
    for (const { id } of due) {
      await this.prisma.$transaction(async (tx) => {
        await this.ledger.lock(tx, [id]);
        let t = await this.ledger.totals(tx, id);
        const last = await tx.rewardLedgerEntry.findFirst({ where: { lotId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
        if (t.held > 0) { await this.ledger.append(tx, { lotId: id, type: 'RELEASE_HOLD', amountMinor: t.held, idempotencyKey: expireKey(id, `${last?.id}:rh`, t.held), ruleVersionId: versionId, reasonCode: 'EXPIRED', actor: 'system:expiry' }); t = await this.ledger.totals(tx, id); }
        if (t.available > 0) {
          const lot = await tx.rewardLot.findUniqueOrThrow({ where: { id } });
          await this.ledger.append(tx, { lotId: id, type: 'EXPIRE', amountMinor: t.available, idempotencyKey: expireKey(id, last?.id ?? '-', t.available), ruleVersionId: versionId, reasonCode: 'EXPIRED', actor: 'system:expiry' });
          await this.events.emit(tx, 'RewardExpired', 'RewardLot', id, { lotRef: id, market: lot.market, mode: lot.mode, amountMinor: t.available, currency: lot.currency, reasonCode: 'EXPIRED', idempotencyKey: expireKey(id, last?.id ?? '-', t.available), at: now.toISOString() }, `${id}:${t.available}:${last?.id ?? '-'}`);
          out.expiredLots++; out.expiredMinor += t.available;
          if (lot.kind === 'REFUND_CREDIT' && rules.credit.refundAsCredit.refundCreditOnExpiry === 'REFUND_TO_ORIGINAL') {
            // the unspent rest of the patient's OWN refunded money goes back to the original payment method (Pay handles the refund; one event per lot and amount)
            // Pay is provider-owned and cannot read this growth ledger: the source refund (the ISSUE entry's refund) travels in the payload; without one Pay audits no_source
            const issue = await tx.rewardLedgerEntry.findFirst({ where: { lotId: id, type: 'ISSUE', refundId: { not: null } }, select: { refundId: true } });
            await this.outbox.enqueue(tx, { type: 'pay.refund_credit_expired', aggregateType: 'RewardLot', aggregateId: id, payload: { lotId: id, amountMinor: t.available, ...(issue?.refundId ? { refundId: issue.refundId } : {}) }, dedupeKey: `pay.refund_credit_expired:${id}:${t.available}:${last?.id ?? '-'}` });
            out.refundCreditRefunds++;
          }
        }
        await this.ledger.refreshStatus(tx, id);
      });
    }

    out.releasedReservations = await this.releaseStaleReservations(now);
    out.releasedHolds = await this.holds.autoRelease(now);
    out.endedMembers = await this.endLeftMembers(now);
    return out;
  }

  /** Reservations whose booking is over (cancelled, expired, no-show, completed without a captured payment) or whose payment failed, older than 15 minutes. */
  async releaseStaleReservations(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - 15 * 60_000);
    const rows = await this.prisma.$queryRaw<{ bookingId: string }[]>(Prisma.sql`
      SELECT DISTINCT e."bookingId" FROM "RewardLedgerEntry" e WHERE e."type" = 'RESERVE' AND e."bookingId" IS NOT NULL AND e."createdAt" < ${cutoff}
        AND NOT EXISTS (SELECT 1 FROM "PaymentIntent" p WHERE p."bookingId" = e."bookingId" AND p."status" IN ('CAPTURED','PARTIALLY_REFUNDED','REFUNDED'))
        AND (EXISTS (SELECT 1 FROM "BookingIntent" b WHERE b."id" = e."bookingId" AND b."status" IN ('CANCELLED','EXPIRED','NO_SHOW','COMPLETED'))
          OR NOT EXISTS (SELECT 1 FROM "PaymentIntent" p2 WHERE p2."bookingId" = e."bookingId" AND p2."status" = 'CREATED'))
      LIMIT 500`);
    let n = 0;
    for (const r of rows) n += await this.redemption.releaseForBooking(r.bookingId, 'STALE_RESERVATION');
    return n;
  }

  /**
   * A dependant who reached the age of majority, was deleted or left the guardian link loses access to the owner's credit at once; nothing moves.
   * AH-C2 P12-12b (D5): the liveness answer is the owner's G3 `dependantsLive` (owner clock), in batches of 100 (at most 10 calls for the 1000-member cap).
   * Fail closed for this sweep: when the owner cannot answer (or answers a partial/malformed list) NO member is ended in this run - "unknown" is never treated
   * as "left" and nothing is updated from a partial read. The hourly run retries; the rest of the reward housekeeping is not blocked.
   */
  async endLeftMembers(_now: Date): Promise<number> {
    const members = await this.prisma.rewardHouseholdMember.findMany({ where: { endedAt: null, memberSub: { startsWith: 'dep:' } }, take: 1000 });
    if (!members.length) return 0;
    const live = new Map<string, boolean>();
    try {
      for (let i = 0; i < members.length; i += 100) {
        const ids = members.slice(i, i + 100).map((m) => m.memberSub.slice(4));
        for (const it of await this.guardians.dependantsLive(ids)) live.set(it.id, it.live);
      }
    } catch (e) {
      const code = (e as { getResponse?: () => { code?: string } })?.getResponse?.()?.code ?? (e as { code?: string }).code ?? (e as Error)?.name ?? 'ERROR';
      this.log.warn(`reward expiry: guardian liveness unavailable, household-member sweep skipped this run (${code})`); // no account id, no row data
      return 0;
    }
    let n = 0;
    for (const m of members) {
      if (live.get(m.memberSub.slice(4)) !== true) { await this.prisma.rewardHouseholdMember.update({ where: { householdId_memberSub: { householdId: m.householdId, memberSub: m.memberSub } }, data: { endedAt: new Date() } }); n++; }
    }
    return n;
  }
}
