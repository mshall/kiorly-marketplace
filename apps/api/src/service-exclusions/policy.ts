import type { RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { slotActive } from './service-exclusions-public';

/**
 * Exclusion slot for the PolicySetting (P12-04) relation: PolicySetting lives in PolicyModule (`admin/policy`, 3 operations: list, set, clear; ops only).
 * Shape S5 (decision P12-03, W775: 0 in-process readers of PolicyService on the Marketplace process): the Marketplace business role does NOT mount the module (no controller, provider,
 * onModuleInit load or guard); the kernel owner process serves the routes through the P12-08 `kernelOwnerRules` row `admin/policy` (see kernel-owner-rules.unit.spec.ts).
 * `minorExponent` and `majorToMinor` already moved out of `policy` (backend-components 0.39.0, PR 188), so finance documents no longer pull the module in by import.
 * OWNED by P12-04: it edits only this file (plus its own tests, metadata and generated files); another PR that needs a change here sends a mailbox REQUEST.
 * Flag-gated, default OFF (TEST first, rollback = flag OFF): the entry is returned only when `slotActive(env, POLICY_OWNER_FLAG)`; the OpenAPI export forces the declared view.
 * No new port, no field, no schema change: the module's DTOs and guards stay exactly as they are.
 */
export const POLICY_OWNER_FLAG = 'SERVICE_EXCLUSIONS_POLICY_OWNER';

export const POLICY_OWNER_EXCLUSION: Readonly<RootExclusion> = Object.freeze({
  module: 'PolicyModule',
  reason: 'P12-04 S5: the policy admin routes (PolicySetting) are served by the kernel owner process; the marketplace business role does not mount PolicyModule',
  servedBy: 'platform' as const,
});

export const policyExclusions = (env: Record<string, string | undefined> = process.env): readonly RootExclusion[] =>
  slotActive(env, POLICY_OWNER_FLAG) ? [POLICY_OWNER_EXCLUSION] : [];
