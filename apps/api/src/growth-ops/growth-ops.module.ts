import { Global, Module } from '@nestjs/common';
import { OpsModule } from '@kiorly/platform/ops/ops-growth-public';
import { ACTIVITY_POLICY_PORT } from '@kiorly/platform/ops/ops-growth-public';
import { ActivityPolicyController } from './activity-policy.controller';
import { ActivityPolicyService } from './activity-policy.service';
import { ProviderFollowupController } from './provider-followup.controller';
import { ProviderFollowupService } from './provider-followup.service';
import { ProviderFollowupSchedulerService } from './provider-followup-scheduler.service';
import { ControlCenterProviderFollowupJob } from './control-center-provider-followup.job';
import { GrowthOpsZoneReads } from './growth-ops-zone-reads';

/**
 * MARKETPLACE-owned Growth operations that used to sit in the SHARED `ops` module of @kiorly/platform (W433, boundary rule R4):
 *  - provider follow-up automation (rules, runs, scheduler lease; tables GrowthProviderFollowUpRule, GrowthProviderFollowUpRun, GrowthProviderFollowUpSchedulerLease);
 *  - the versioned activity-policy workflow (table GrowthActivityPolicyVersion).
 * Routes, class names, DI tokens and behaviour are unchanged by the move. The provider service never mounts `OpsModule`, so it never had these routes.
 * Global because shared Provider 360 (inside `OpsModule`) reads the effective thresholds through the optional `ACTIVITY_POLICY_PORT` this module provides;
 * this module imports `OpsModule` (customer-success service, activity signal port, partner billing client), never the other way round.
 */
@Global()
@Module({
  imports: [OpsModule],
  controllers: [ActivityPolicyController, ProviderFollowupController],
  providers: [
    ActivityPolicyService,
    { provide: ACTIVITY_POLICY_PORT, useExisting: ActivityPolicyService },
    ProviderFollowupService,
    ProviderFollowupSchedulerService,
    ControlCenterProviderFollowupJob,
    GrowthOpsZoneReads,
  ],
  exports: [ACTIVITY_POLICY_PORT, ActivityPolicyService, ProviderFollowupService, ProviderFollowupSchedulerService],
})
export class GrowthOpsModule {}
