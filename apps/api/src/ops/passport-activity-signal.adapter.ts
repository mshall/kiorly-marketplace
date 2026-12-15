/**
 * R10-02 Passport-backed ActivitySignalPort (fail-closed).
 *
 * Marketplace tip does **not** call a live Passport activity API yet — org-scoped
 * last-auth enablement is BLOCKED_FOUNDER (FA-18). This adapter is the real
 * integration seam: flag OFF / cutover OFF / missing credentials → UNAVAILABLE.
 *
 * Cognito remains the default IdP; cutover stays OFF. No PHI. No backfill.
 */
import { Injectable } from '@nestjs/common';
import {
  resolvePassportActivitySignal,
  type ActivitySignalAvailability,
} from './activity-signal-contract';
import type { ActivitySignalPort, ActivitySignalQuery } from './activity-signal.port';

export {
  PASSPORT_ACTIVITY_DISABLED_REASON,
  PASSPORT_ACTIVITY_FA18_REASON,
  PASSPORT_ACTIVITY_NO_CREDENTIALS_REASON,
} from './activity-signal-contract';

@Injectable()
export class PassportActivitySignalAdapter implements ActivitySignalPort {
  async getOrgActivitySignal(query: ActivitySignalQuery): Promise<ActivitySignalAvailability> {
    return resolvePassportActivitySignal({
      orgRef: query.orgRef,
      productKey: query.productKey ?? null,
    });
  }
}
