import type { RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { referenceCatalogueExclusions } from './reference-catalogue';
import { helpStatusExclusions } from './help-status';
import { policyExclusions } from './policy';
import { messagingExclusions } from './messaging';

/**
 * Root exclusions of one service role: the concatenation of one slot file per relation (H0 of the P12 wiring order, `_docs/separation/P12_WIRING_PR_ORDER_2026-12-27.md` in the Clinic repo).
 * service-bootstrap.ts is the only caller that hands the result to createServiceModule, so no two wiring PRs ever edit the same line. Every slot is empty today, so the composition is unchanged.
 * BC's compose-time validation (unknown name, other zone, duplicate, empty reason, bad servedBy, importer still mounted) is the safety net for every entry added later.
 */
export function excludeFromRole(role: 'marketplace', env: Record<string, string | undefined> = process.env): RootExclusion[] {
  if (role !== 'marketplace') throw new Error(`service exclusions: unknown role ${String(role)}`);
  return [...referenceCatalogueExclusions(env), ...helpStatusExclusions(env), ...policyExclusions(env), ...messagingExclusions(env)];
}
