import type { RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { slotActive } from './service-exclusions-public';

/**
 * Exclusion slot for the EMPI relations (P12-28-E, E-1; coordinator ruling 20261228T0215Z D-1..D-5, design Clinic PR 850): the whole EmpiModule (35 routes: 24 `admin/empi`,
 * 6 `partner/empi`, 5 `me/identity`; the 11 raw-SQL EMPI tables) leaves the Marketplace business role by wiring only (D-1 option A); the patient and partner routes move with the
 * module as one unit (D-2). Shape S5: the kernel owner process serves the routes through the P12-08 kernelOwnerRules rows `admin/empi`, `partner/empi`, `me/identity`.
 * OWNED by P12-28-E: it edits only this file (plus its own tests, metadata and generated files); another PR that needs a change here sends a mailbox REQUEST.
 * Flag-gated, default OFF (rollback = flag OFF): the entry is returned only when `slotActive(env, EMPI_OWNER_FLAG)`; the OpenAPI export forces the declared view.
 * The flag belongs ONLY in the split Marketplace service env, never in a shared env the owner reads (the owner would drop the module and the 35 routes would go unserved).
 * Turning it ON needs the D-4 preconditions (owner composition U1, typed 503 at the edge U2, `patient-identity` port remote) and stays founder-only under the MFA-gated rules.
 * No new port, no field, no schema change: the module's DTOs, Passport partner auth, patient auth and @StepUp guards stay exactly as they are.
 */
export const EMPI_OWNER_FLAG = 'SERVICE_EXCLUSIONS_EMPI_OWNER';

export const EMPI_OWNER_EXCLUSION: Readonly<RootExclusion> = Object.freeze({
  module: 'EmpiModule',
  reason: 'P12-28-E S5: the EMPI routes (admin/empi, partner/empi, me/identity) are served by the kernel owner process; the marketplace business role does not mount EmpiModule',
  servedBy: 'platform' as const,
});

export const empiExclusions = (env: Record<string, string | undefined> = process.env): readonly RootExclusion[] =>
  slotActive(env, EMPI_OWNER_FLAG) ? [EMPI_OWNER_EXCLUSION] : [];
