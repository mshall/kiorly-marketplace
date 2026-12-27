import type { RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { slotActive } from './service-exclusions-public';

/**
 * Exclusion slot for the qualification relations (P12-28-Q: QualificationEvidence, DeviceModel, IntegrationProfile) — the admin-only QualificationModule (6 routes under admin/qualification).
 * Shape S5: the Marketplace business role does NOT mount the module (no controller, provider, scheduler or guard), the kernel owner process serves the routes (P12-08 kernelOwnerRules).
 * OWNED by P12-28-Q: it edits only this file (plus its own tests, metadata and generated files); another PR that needs a change here sends a mailbox REQUEST.
 * Flag-gated, default OFF (TEST first, rollback = flag OFF): the entry is returned only when `slotActive(env, QUALIFICATION_OWNER_FLAG)`; the OpenAPI export forces the declared view.
 * No new port, no field, no schema change: the module's DTOs, maker-checker and @StepUp guards stay exactly as they are.
 */
export const QUALIFICATION_OWNER_FLAG = 'SERVICE_EXCLUSIONS_QUALIFICATION_OWNER';

export const QUALIFICATION_OWNER_EXCLUSION: Readonly<RootExclusion> = Object.freeze({
  module: 'QualificationModule',
  reason: 'P12-28-Q S5: the admin qualification routes (devices, integrations, evidence) are served by the kernel owner process; the marketplace business role does not mount QualificationModule',
  servedBy: 'platform' as const,
});

export const qualificationExclusions = (env: Record<string, string | undefined> = process.env): readonly RootExclusion[] =>
  slotActive(env, QUALIFICATION_OWNER_FLAG) ? [QUALIFICATION_OWNER_EXCLUSION] : [];
