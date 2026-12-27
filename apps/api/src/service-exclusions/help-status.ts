import type { RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { slotActive } from './service-exclusions-public';

/**
 * Exclusion slot for the help and status (P12-07) relation: HelpArticleControl (HelpModule, `admin/internal/help/catalogue`), StatusEvent and StatusProbe
 * (StatusModule: public `status/*`, `admin/status/events`) and SupportPolicy (StatusModule: `support/policy`; the same module also holds `support/guest-tickets` and `admin/support`).
 * Shape S5: the Marketplace business role does NOT mount the two modules (no controller, provider, scheduler or guard); the kernel owner process serves every route through the
 * P12-08 `kernelOwnerRules` (patterns `admin/internal/help`, `status`, `admin/status`, `admin/support`, `support/guest-tickets`, `support/policy`: 0 uncovered, see kernel-owner-rules.unit.spec.ts).
 * OWNED by P12-07: it edits only this file (plus its own tests, metadata and generated files); another PR that needs a change here sends a mailbox REQUEST.
 * Flag-gated, default OFF (TEST first, rollback = flag OFF): the entries are returned only when `slotActive(env, HELP_STATUS_OWNER_FLAG)`; the OpenAPI export forces the declared view.
 * No new port, no field, no schema change: the modules' DTOs and guards stay exactly as they are.
 */
export const HELP_STATUS_OWNER_FLAG = 'SERVICE_EXCLUSIONS_HELP_STATUS_OWNER';

export const HELP_OWNER_EXCLUSION: Readonly<RootExclusion> = Object.freeze({
  module: 'HelpModule',
  reason: 'P12-07 S5: the help catalogue admin route (HelpArticleControl) is served by the kernel owner process; the marketplace business role does not mount HelpModule',
  servedBy: 'platform' as const,
});

export const STATUS_OWNER_EXCLUSION: Readonly<RootExclusion> = Object.freeze({
  module: 'StatusModule',
  reason: 'P12-07 S5: status events, status probes and the support policy (StatusEvent, StatusProbe, SupportPolicy) are served by the kernel owner process; the marketplace business role does not mount StatusModule',
  servedBy: 'platform' as const,
});

export const helpStatusExclusions = (env: Record<string, string | undefined> = process.env): readonly RootExclusion[] =>
  slotActive(env, HELP_STATUS_OWNER_FLAG) ? [HELP_OWNER_EXCLUSION, STATUS_OWNER_EXCLUSION] : [];
