import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { cfg } from '@kiorly/platform/common/config';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { GrowthConfigService } from './growth-config.service';
import { CounselPublisher } from './counsel-publisher';

/** Operational, not legal (design P12-22 section 3.5): 5 minutes (ESTIMATE). The owner closes real gates when its snapshot is older than `COUNSEL_MAX_AGE_MS` (30 minutes), so a few missed ticks are tolerated. */
export const COUNSEL_HEARTBEAT_MS = 5 * 60_000;

/**
 * P12-22 PR-3: the Marketplace tick of the counsel replica. Each run (1) activates every APPROVED counsel version whose `effectiveFrom` has arrived (the owner cannot run `activateDue`, a Marketplace write;
 * W821 F-6) and (2) republishes every (kind, market) that has rows with the tick time as `asOf`, so the owner's apply time moves and its age bound stays satisfied. `runOnce` is also the idempotent
 * `republish-all` repair command: pass a fixed `asOf` and the snapshots are byte-identical to the previous publish of the same state. Runs only when jobs are enabled; never throws out of the timer.
 */
@Injectable()
export class CounselHeartbeatJob implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('counsel-heartbeat');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly config: GrowthConfigService, private readonly publisher: CounselPublisher) {}

  onModuleInit() {
    if (!cfg().jobsEnabled) return;
    this.timer = setInterval(() => void this.runOnce().catch((e) => this.log.warn(`counsel heartbeat failed: ${(e as Error).message}`)), COUNSEL_HEARTBEAT_MS);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async runOnce(asOf = new Date()) {
    const activated = await this.config.activateDue(asOf);
    return { activated, ...(await this.publisher.republishAll(this.prisma, asOf)) };
  }
}
