import type { RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { referenceCatalogueExclusions } from './reference-catalogue';
import { helpStatusExclusions } from './help-status';
import { policyExclusions } from './policy';
import { messagingExclusions } from './messaging';
import { qualificationExclusions } from './qualification';
import { providersExclusions } from './providers';
import { webhooksExclusions } from './webhooks';
import { empiExclusions } from './empi';

/**
 * Root exclusions of one service role: the concatenation of one slot file per relation (H0 of the P12 wiring order, `_docs/separation/P12_WIRING_PR_ORDER_2026-12-27.md` in the Clinic repo).
 * service-bootstrap.ts composes the served module AND the OpenAPI export through the same helper, so no two wiring PRs share a line and the exported document never drifts from what is served.
 * A slot returns entries only when its own flag is on (default OFF) or the declared view is forced (OpenAPI export); with every flag OFF the composition is unchanged. The first filled slot is `qualification` (P12-28-Q).
 * BC's compose-time validation (unknown name, other zone, duplicate, empty reason, bad servedBy, importer still mounted) is the safety net for every entry.
 */
export type ExclusionSlot = (env: Record<string, string | undefined>) => readonly RootExclusion[];

/** Every slot, in a fixed order. A slot missing here is never applied: the spec compares this list with the files of the directory. */
export const EXCLUSION_SLOTS: readonly { readonly name: string; readonly slot: ExclusionSlot }[] = Object.freeze([
  { name: 'reference-catalogue', slot: referenceCatalogueExclusions },
  { name: 'help-status', slot: helpStatusExclusions },
  { name: 'policy', slot: policyExclusions },
  { name: 'messaging', slot: messagingExclusions },
  { name: 'qualification', slot: qualificationExclusions },
  { name: 'providers', slot: providersExclusions },
  { name: 'webhooks', slot: webhooksExclusions },
  { name: 'empi', slot: empiExclusions },
].map((s) => Object.freeze(s))); // frozen (F-RT): composeServiceModule refuses the production set if it is not

/** Env switch of the DECLARED view: when `'true'` every slot returns all its entries whatever its own flag says. The OpenAPI export uses it, so the document shows the target (flags ON, as on TEST) and never depends on the exporting shell. */
export const DECLARED_VIEW_ENV = 'SERVICE_EXCLUSIONS_DECLARED';
export const declaredView = (env: Record<string, string | undefined>): Record<string, string | undefined> => ({ ...env, [DECLARED_VIEW_ENV]: 'true' });
/** What a slot calls to decide whether its entries apply: its own flag is on (default OFF) or the declared view is requested. */
export const slotActive = (env: Record<string, string | undefined>, flag: string): boolean => env[DECLARED_VIEW_ENV] === 'true' || (env[flag] ?? '').trim().toLowerCase() === 'true';

export function excludeFromRole(role: 'marketplace', env: Record<string, string | undefined> = process.env, slots: readonly { readonly name: string; readonly slot: ExclusionSlot }[] = EXCLUSION_SLOTS): RootExclusion[] {
  if (role !== 'marketplace') throw new Error(`service exclusions: unknown role ${String(role)}`);
  return slots.flatMap((s) => [...s.slot(env)]);
}
