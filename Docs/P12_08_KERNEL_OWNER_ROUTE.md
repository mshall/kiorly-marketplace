# P12-08: kernel owner path rules (route plan)

Design: `_docs/separation/AH_C2_P12_08_EDGE_ROUTE_RULES_DESIGN_2026-12-27.md` (Clinic repo). This change is the Marketplace half: PLAN data only.

## What changed
- `apps/api/scripts/gen-service-route-map.mjs`: exported `KERNEL_OWNER_RULES` (9 prefixes) is the single source; `build()` emits `kernelOwnerRules` and `counts.kernelOwnerRules`, and fails closed at two levels: `assertKernelDisjoint` throws when a kernel prefix is equal to, a segment-wise prefix of, or has as prefix any provider rule, unresolved path or marketplace rule (`:` matches one segment; needed because provider controllers are not scanned here), and `build()` also throws if a kernel rule matches a scanned route that a provider rule or unresolved path covers. `providerRules`, `unresolved` and `marketplaceRules` are untouched (providerRules stays 85, frozen).
- `apps/api/boundaries/service-route-map.json` and `infra/kx-test-services/Caddyfile.services.snippet`: regenerated, never hand-edited. The snippet gains `@kernel_owner_paths` (to `platform-api:4000`) ahead of the provider and default handlers. The snippet is still NOT imported by any live Caddy config.
- Snippet: `@kernel_owner_paths` and the following handlers are indented consistently (generated).
- Tests: `kernel-owner-rules.unit.spec.ts` (coverage 0 uncovered, 0 captured outside the 4 module dirs, disjointness, snippet order, coverage mutants, and one pattern-level mutant per rule family: provider, unresolved, marketplace); `route-ownership.unit.spec.ts` knows the kernel owner target.

## Not run here
`route-ownership.unit.spec.ts` needs the provider OpenAPI at the pinned `provider.ref` (`PROVIDER_OPENAPI`); it is left to CI and the second reviewer.

## Live effect
None. The workspace Caddy block (`KX_KERNEL_OWNER_ROUTE`, default off) is a separate change in the workspace repo; nothing here is deployed.

## Rollback
Revert this commit (route plan and snippet return to the previous generated files; run `node apps/api/scripts/gen-service-route-map.mjs --check`). Nothing reads `kernelOwnerRules` at runtime, no data or migration is involved. For the later workspace flag: set `KX_KERNEL_OWNER_ROUTE` back to `off` (or restore the previous release) BEFORE removing the rules, and never roll back after a dependent unmount without first pointing the default upstream back at the owner.
