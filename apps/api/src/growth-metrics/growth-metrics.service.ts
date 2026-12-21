import { Injectable } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { computeGrowthReport, validateEvent, type GrowthEvent, type GrowthReport, type RawEventInput, type ServerContext } from './growth-metrics-core';

const MAX_ROWS = 500_000;

/** Server-side only: callers (patient organizer, Passport, waitlist) pass the session subject and the staff/synthetic flags; there is no public ingestion endpoint. */
@Injectable()
export class GrowthMeasurementService {
  constructor(private readonly prisma: PrismaService) {}

  salt(env: NodeJS.ProcessEnv = process.env) { return env.GROWTH_METRICS_SALT ?? ''; }

  /** All-or-nothing; a repeated eventId is ignored (idempotent). Refuses when the salt is not configured (fail closed). */
  async record(events: RawEventInput[], who: { subjectId: string; isStaff: boolean; isSynthetic: boolean }, now = new Date()) {
    const ctx: ServerContext = { ...who, salt: this.salt() };
    const rows = events.map((e) => validateEvent(e, ctx, now));
    const r = await this.prisma.growthMetricEvent.createMany({ data: rows, skipDuplicates: true });
    return { accepted: r.count, duplicates: rows.length - r.count };
  }

  /** Read-only aggregate; no subject-level rows leave this method. */
  async report(from: Date, to: Date, opts: { minCell?: number; includeSynthetic?: boolean; now?: Date } = {}): Promise<GrowthReport> {
    const lookback = new Date(from.getTime() - 90 * 86_400_000);
    const rows = await this.prisma.growthMetricEvent.findMany({ where: { occurredAt: { gte: lookback, lte: to } }, take: MAX_ROWS, orderBy: { occurredAt: 'asc' } });
    const events = rows.map((r) => ({ ...r, taskKind: r.taskKind, name: r.name, cohortKind: r.cohortKind, surface: r.surface, outcome: r.outcome }) as unknown as GrowthEvent);
    return computeGrowthReport(events, { now: opts.now ?? new Date(), from: lookback, to, minCell: opts.minCell ?? 10, includeSynthetic: opts.includeSynthetic });
  }
}
