import type { RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { slotActive } from './service-exclusions-public';

/**
 * Exclusion slot for the ProvidersAdminModule (P12-31 S5, Option A): the 5 `admin/provider-adapters` routes (incl. the public signed vendor webhook on that
 * path) are moved to the owner-only controller module by BC PR 217 (`0.66.0`), while runtime `ProvidersModule` stays mounted on Marketplace.
 * Flag name and entry are PROPOSAL per coordinator `20261228T1630Z` item 4; flag default OFF (TEST first, rollback = flag OFF); OpenAPI export forces declared view.
 * Known prerequisites NOT solved by this slot (kept OFF until each lands): P12-08 kernelOwnerRules edge route for `admin/provider-adapters` and owner
 * readiness for the signed vendor webhook on that path, D3 `ProviderModeOverride` read cut-over before `flip` cut-over, and P12-02 comms dependencies.
 */
export const PROVIDERS_ADMIN_OWNER_FLAG = 'SERVICE_EXCLUSIONS_PROVIDERS_ADMIN_OWNER';

export const PROVIDERS_ADMIN_OWNER_EXCLUSION: Readonly<RootExclusion> = Object.freeze({
  module: 'ProvidersAdminModule',
  reason: 'P12-31 S5: the admin/provider-adapters routes (ProvidersAdminModule, BC 0.66.0) are served by the kernel owner process; the marketplace business role does not mount ProvidersAdminModule while runtime ProvidersModule stays mounted',
  servedBy: 'platform' as const,
});

export const providersExclusions = (env: Record<string, string | undefined> = process.env): readonly RootExclusion[] =>
  slotActive(env, PROVIDERS_ADMIN_OWNER_FLAG) ? [PROVIDERS_ADMIN_OWNER_EXCLUSION] : [];
