import { Injectable } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { RELAY_LAG_ALERT_MS } from './rx-relay.core';
import { shapeMetrics, type LagStats, type RelayMetrics } from './rx-metrics.core';

/** Aggregates only (counts, durations, opaque registration ids). Read only; never touches an envelope. */
@Injectable()
export class RxRelayMetricsService {
  constructor(private readonly prisma: PrismaService) {}

  async metrics(o: { windowHours?: number; now?: Date } = {}): Promise<RelayMetrics> {
    const now = o.now ?? new Date();
    const windowHours = Math.min(Math.max(Math.floor(o.windowHours ?? 24), 1), 24 * 90);
    const since = new Date(now.getTime() - windowHours * 3_600_000);
    const [groups, windowGroups, lagRows, retrying, oldestParked, oldestPending, pharm] = await Promise.all([
      this.prisma.rxRelayDelivery.groupBy({ by: ['type', 'status'], _count: { _all: true } }),
      this.prisma.rxRelayDelivery.groupBy({ by: ['status'], where: { receivedAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.$queryRaw<{ n: bigint; p50: number | null; p95: number | null; mx: number | null }[]>`
        SELECT COUNT(*) AS n,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM ("sentAt" - "receivedAt")) * 1000) AS p50,
               percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM ("sentAt" - "receivedAt")) * 1000) AS p95,
               MAX(EXTRACT(EPOCH FROM ("sentAt" - "receivedAt")) * 1000) AS mx
        FROM "RxRelayDelivery" WHERE status = 'SENT' AND "sentAt" IS NOT NULL AND "sentAt" >= ${since}`,
      this.prisma.rxRelayDelivery.count({ where: { status: { in: ['FAILED', 'PENDING', 'SENDING'] }, attempts: { gt: 0 } } }),
      this.prisma.rxRelayDelivery.findFirst({ where: { status: 'PARKED' }, orderBy: { receivedAt: 'asc' }, select: { receivedAt: true } }),
      this.prisma.rxRelayDelivery.findFirst({ where: { status: { in: ['PENDING', 'FAILED', 'SENDING'] } }, orderBy: { receivedAt: 'asc' }, select: { receivedAt: true } }),
      this.prisma.$queryRaw<{ registrationId: string; delivered: bigint; failed: bigint; dead: bigint; p95: number | null }[]>`
        SELECT "registrationId",
               COUNT(*) FILTER (WHERE status = 'SENT') AS delivered,
               COUNT(*) FILTER (WHERE status = 'FAILED') AS failed,
               COUNT(*) FILTER (WHERE status = 'DEAD') AS dead,
               percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM ("sentAt" - "receivedAt")) * 1000) FILTER (WHERE status = 'SENT' AND "sentAt" IS NOT NULL) AS p95
        FROM "RxRelayDelivery" WHERE "registrationId" IS NOT NULL AND "receivedAt" >= ${since} GROUP BY "registrationId" ORDER BY "registrationId"`,
    ]);
    const l = lagRows[0];
    const lag: LagStats = { count: Number(l?.n ?? 0), p50Ms: l?.p50 == null ? null : Math.round(l.p50), p95Ms: l?.p95 == null ? null : Math.round(l.p95), maxMs: l?.mx == null ? null : Math.round(l.mx) };
    return shapeMetrics({
      now, windowHours, lag, retrying, lagAlertMs: RELAY_LAG_ALERT_MS,
      groups: groups.map((g) => ({ type: g.type, status: g.status, n: g._count._all })),
      windowGroups: windowGroups.map((g) => ({ status: g.status, n: g._count._all })),
      oldestParkedAt: oldestParked?.receivedAt ?? null, oldestPendingAt: oldestPending?.receivedAt ?? null,
      pharmacies: pharm.map((p) => ({ registrationId: p.registrationId, delivered: Number(p.delivered), failed: Number(p.failed), dead: Number(p.dead), p95LagMs: p.p95 == null ? null : Math.round(p.p95) })),
    });
  }
}
