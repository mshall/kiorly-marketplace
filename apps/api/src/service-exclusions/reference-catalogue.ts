import type { RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { slotActive } from './service-exclusions-public';

/**
 * Exclusion slot for the ReferenceCatalogue (P12-06) relation: ReferenceCatalogue, ReferenceItem, ReferenceImport (+ issues and rows), all in ReferenceCatalogueModule
 * (`admin/reference-catalogues`, 18 operations; the product-key feed `reference/v1`, 2 operations).
 * Shape S5: the Marketplace business role does NOT mount the module (no controller, provider, scheduler or guard; 0 readers outside it, P12-05 NOT_NEEDED); the kernel owner
 * process serves both route groups through the P12-08 `kernelOwnerRules` (patterns `admin/reference-catalogues` and `reference/v1`, see kernel-owner-rules.unit.spec.ts).
 * OWNED by P12-06: it edits only this file (plus its own tests, metadata and generated files); another PR that needs a change here sends a mailbox REQUEST.
 * Flag-gated, default OFF (TEST first, rollback = flag OFF): the entry is returned only when `slotActive(env, REFERENCE_CATALOGUE_OWNER_FLAG)`; the OpenAPI export forces the declared view.
 * No new port, no field, no schema change: the module's DTOs, guards (@OpsOnly, @SuperAdminOnly, the feed product-key guard) stay exactly as they are.
 */
export const REFERENCE_CATALOGUE_OWNER_FLAG = 'SERVICE_EXCLUSIONS_REFERENCE_CATALOGUE_OWNER';

export const REFERENCE_CATALOGUE_OWNER_EXCLUSION: Readonly<RootExclusion> = Object.freeze({
  module: 'ReferenceCatalogueModule',
  reason: 'P12-06 S5: the reference catalogue admin routes and the product-key reference feed are served by the kernel owner process; the marketplace business role does not mount ReferenceCatalogueModule',
  servedBy: 'platform' as const,
});

export const referenceCatalogueExclusions = (env: Record<string, string | undefined> = process.env): readonly RootExclusion[] =>
  slotActive(env, REFERENCE_CATALOGUE_OWNER_FLAG) ? [REFERENCE_CATALOGUE_OWNER_EXCLUSION] : [];
