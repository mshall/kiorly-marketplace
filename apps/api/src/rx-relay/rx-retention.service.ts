import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { cfg } from '@kiorly/platform/common/config';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { cutoffs, retentionPolicy, RetentionPolicy } from './rx-retention.core';

export interface RetentionReport { dryRun: boolean; policy: RetentionPolicy; payloadsDropped: number; rowsDeleted: number; wouldDropPayloads: number; wouldDeleteRows: number }

/**
 * Retention of the eRx relay's delivered rows (ids and closed codes only). Two independent steps:
 *  1. payloads: the encrypted PrescriptionIssued kept for a patient-chosen hand-off is dropped after the keep window (a row without payload keeps all its ids and codes);
 *  2. rows: delivered (SENT) rows are hard deleted ONLY when RX_RELAY_HARD_DELETE=true and only after the 10 year floor. Default: keep forever. Never touches PARKED, PENDING, FAILED or DEAD rows.
 */
@Injectable()
export class RxRelayRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('rx-retention');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService) {}

  policy() { return retentionPolicy(); }

  async run(o: { dryRun?: boolean; now?: Date; actor?: string } = {}): Promise<RetentionReport> {
    const p = this.policy(); const now = o.now ?? new Date(); const dryRun = o.dryRun ?? false;
    const { payloadBefore, deleteBefore } = cutoffs(now, p);
    const payloadWhere = { status: 'SENT', envelopeEnc: { not: null }, sentAt: { lt: payloadBefore } } as const;
    const deleteWhere = { status: 'SENT', sentAt: { lt: deleteBefore } } as const;
    const [wouldDropPayloads, wouldDeleteRows] = await Promise.all([this.prisma.rxRelayDelivery.count({ where: payloadWhere }), p.hardDelete ? this.prisma.rxRelayDelivery.count({ where: deleteWhere }) : Promise.resolve(0)]);
    let payloadsDropped = 0, rowsDeleted = 0;
    if (!dryRun) {
      payloadsDropped = (await this.prisma.rxRelayDelivery.updateMany({ where: payloadWhere, data: { envelopeEnc: null } })).count;
      if (p.hardDelete) rowsDeleted = (await this.prisma.rxRelayDelivery.deleteMany({ where: deleteWhere })).count;
      if (payloadsDropped || rowsDeleted) await this.prisma.auditLog.create({ data: { actor: o.actor ?? 'system', action: 'rx_relay.retention', resource: 'RxRelayDelivery', resourceId: 'sweep', metadata: { payloadsDropped, rowsDeleted, hardDelete: p.hardDelete, years: p.years, choiceKeepDays: p.choiceKeepDays } } });
    }
    return { dryRun, policy: p, payloadsDropped, rowsDeleted, wouldDropPayloads, wouldDeleteRows };
  }

  onModuleInit() {
    if (!cfg().jobsEnabled) return;
    this.timer = setInterval(() => void this.run().catch((e) => this.log.error((e as Error).message)), Math.max(60_000, Number(process.env.RX_RELAY_RETENTION_INTERVAL_MS ?? 6 * 3_600_000) || 6 * 3_600_000));
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
}
