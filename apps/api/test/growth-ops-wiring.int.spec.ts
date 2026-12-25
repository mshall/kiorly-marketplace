import { createCtx, TestCtx } from './harness';
import { ACTIVITY_POLICY_PORT } from '@kiorly/platform/ops/ops-growth-public';
import { ControlCenterProvider360Service } from '@kiorly/platform/ops/control-center-provider-360.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { ActivityPolicyService, ProviderFollowupService, ProviderFollowupSchedulerService } from '../src/growth-ops/growth-ops-public';

/**
 * W433: wiring proof of the marketplace-owned growth module. The activity policy provider is THE marketplace service (global port), Provider 360 in the shared ops module
 * reads thresholds through it, and the owner registers GrowthActivityPolicyVersion for the shared customer-success fingerprint (ZoneReads).
 */
describe('growth-ops module wiring (W433)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });

  it('the ACTIVITY_POLICY_PORT token resolves to the marketplace ActivityPolicyService and Provider 360 holds that same instance', () => {
    const port = c.app.get(ACTIVITY_POLICY_PORT, { strict: false });
    expect(port).toBeInstanceOf(ActivityPolicyService);
    expect(c.app.get(ActivityPolicyService, { strict: false })).toBe(port);
    const p360 = c.app.get(ControlCenterProvider360Service, { strict: false }) as unknown as { activityPolicies: unknown };
    expect(p360.activityPolicies).toBe(port);
  });

  it('the follow-up services are mounted and the owner registered the policy table for shared reads', () => {
    expect(c.app.get(ProviderFollowupService, { strict: false })).toBeInstanceOf(ProviderFollowupService);
    expect(c.app.get(ProviderFollowupSchedulerService, { strict: false })).toBeInstanceOf(ProviderFollowupSchedulerService);
    const reads = c.app.get(ZoneReads, { strict: false });
    expect(reads.has('GrowthActivityPolicyVersion')).toBe(true);
  });
});
