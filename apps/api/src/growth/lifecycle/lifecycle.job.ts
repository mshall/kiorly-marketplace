import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { emitInternalEvent } from '@kiorly/platform/outbox/outbox-public';
import { JourneyRunnerService } from './journey-runner.service';
import { LifecycleStateService } from './lifecycle-state.service';
import { LifecycleTriggersService } from './lifecycle-triggers.service';

const INSTANCE = `${process.pid}-${randomUUID().slice(0, 8)}`;

/** One-minute tick: trigger scan, then due enrolments; a nightly stage reconcile in keyset batches (cursor kept in memory, a restart simply starts a new pass). Every run leaves a GrowthJobRun heartbeat. */
@Injectable()
export class LifecycleJob implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('lifecycle-job');
  private timer?: NodeJS.Timeout;
  private cursor: string | null = null;
  private lastReconcileDay = '';
  private lastRollupDay = '';
  constructor(private readonly prisma: PrismaService, private readonly triggers: LifecycleTriggersService, private readonly runner: JourneyRunnerService, private readonly state: LifecycleStateService) {}
  onModuleInit() {
    if (!cfg().jobsEnabled) return;
    this.timer = setInterval(() => void this.runOnce().catch((e) => this.log.warn(`lifecycle tick failed: ${(e as Error).message}`)), 60_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /**
   * G-P1-02: LifecycleDecisionRecorded, one per (market, journey, step, message class) for a finished UTC day: counts of SEND and SKIP decisions only, never a person,
   * a channel address, a template body or a reason text. Idempotent (deduped per group and day), so a rerun or a second instance records nothing twice.
   */
  async rollupDay(day: string): Promise<number> {
    const from = new Date(`${day}T00:00:00.000Z`); const to = new Date(from.getTime() + 86_400_000);
    const groups = await this.prisma.lifecycleMessageDecision.groupBy({ by: ['market', 'journeyKey', 'step', 'messageClass', 'decision'], where: { at: { gte: from, lt: to } }, _count: { _all: true } });
    const agg = new Map<string, { market: string; journeyKey: string; step: number; messageClass: string; sent: number; skipped: number }>();
    for (const g of groups) {
      const k = `${g.market}:${g.journeyKey}:${g.step}:${g.messageClass}`;
      const a = agg.get(k) ?? { market: g.market, journeyKey: g.journeyKey, step: g.step, messageClass: g.messageClass, sent: 0, skipped: 0 };
      if (g.decision === 'SEND') a.sent += g._count._all; else a.skipped += g._count._all;
      agg.set(k, a);
    }
    let written = 0;
    for (const [k, a] of agg) if (await emitInternalEvent(this.prisma, { type: 'LifecycleDecisionRecorded', aggregateType: 'LifecycleJourney', aggregateId: a.journeyKey, dedupeKey: `${k}:${day}`, data: { ...a, day } })) written++;
    return written;
  }

  async runOnce(now = new Date()) {
    const run = await this.prisma.growthJobRun.create({ data: { job: 'lifecycle', instanceId: INSTANCE, startedAt: now } });
    try {
      const triggers = await this.triggers.scan(now);
      const runs = await this.runner.runDue(now);
      const day = now.toISOString().slice(0, 10);
      let reconciled = 0;
      if (this.lastReconcileDay !== day || this.cursor !== null) { // one pass a day, a batch per tick until the keyset is exhausted
        const r = await this.state.reconcileBatch(this.cursor, 200, now); this.cursor = r.next; reconciled = r.processed;
        if (r.next === null) this.lastReconcileDay = day;
      }
      const yesterday = new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
      const rolledUp = this.lastRollupDay !== yesterday ? await this.rollupDay(yesterday) : 0;
      this.lastRollupDay = yesterday;
      await this.prisma.growthJobRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), rows: runs.picked + reconciled } });
      return { triggers, runs, reconciled, rolledUp };
    } catch (e) {
      await this.prisma.growthJobRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), error: (e as Error).message.slice(0, 300) } });
      throw e;
    }
  }
}
