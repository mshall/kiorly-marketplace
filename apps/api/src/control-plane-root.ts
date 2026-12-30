import { Module } from '@nestjs/common';
import { FlagSnapshotOwnerModule } from '@kiorly/platform/control-plane/control-plane-public';
import { HealthModule } from '@kiorly/platform/health/health.module';
import { OutboxModule } from '@kiorly/platform/outbox/outbox-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';

/**
 * Q-794 (REG-FC-SNAPSHOT-CONTAINER-DB, Option 1 item 2): composition root of the snapshot-only owner process (KIORLY_SERVICE_ROLE=control-plane, port 4030).
 *
 * Exactly four imports: the kernel database (global PrismaModule: PrismaService, DataClients, ZoneReads), the real OutboxModule that FlagsService takes through
 * FlagSnapshotOwnerModule, the snapshot owner module itself (one GET control/v1/flags/snapshot behind ProductKeyGuard; no flag-write, gate, sweep, product,
 * approvals, admin-options or actor-directory route; no flag-definition sync provider) and HealthModule (live/ready/providers). No control-plane console module, no
 * snapshot consumer module, no auth module, no application root, no service-composition helper, no business module and no provider port is mounted here.
 *
 * Read-mostly: the entry sets JOBS_ENABLED=false, so FlagsService starts no sweep timer and OutboxService starts no relay; `assertControlPlaneEntryEnv` refuses any
 * other value. The one write the route makes is the caller's ProductRegistration lastFetchedVersion/lastFetchedAt touch. PRISMA_MIGRATE_ON_BOOT stays false and
 * the entry refuses to run with it true.
 */
@Module({ imports: [PrismaModule, OutboxModule, FlagSnapshotOwnerModule, HealthModule] })
export class ControlPlaneRoot {}

/**
 * Fail-closed start-up assertion of the read-mostly settings the snapshot-only owner promise needs (FlagSnapshotOwnerModule JSDoc): `JOBS_ENABLED=false` (no flag
 * sweep timer, no outbox relay) and never `PRISMA_MIGRATE_ON_BOOT=true` (no migration at start-up). Pure over env; names the setting only, never a value.
 */
export function assertControlPlaneEntryEnv(env: Readonly<Record<string, string | undefined>> = process.env): void {
  const jobsEnabled = (env.JOBS_ENABLED ?? '').trim().toLowerCase();
  if (jobsEnabled !== 'false') {
    throw new Error('Refusing to start the control-plane entry: JOBS_ENABLED must be false (the snapshot-only owner is read-mostly: no flag sweep timer, no outbox relay)');
  }
  if ((env.PRISMA_MIGRATE_ON_BOOT ?? '').trim().toLowerCase() === 'true') {
    throw new Error('Refusing to start the control-plane entry: PRISMA_MIGRATE_ON_BOOT=true is not allowed (the snapshot-only owner never migrates on boot)');
  }
}
