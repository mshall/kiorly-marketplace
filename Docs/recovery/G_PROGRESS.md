# Workstream G progress: qualification harness, acceptance manifest, release readiness

Branch `recovery/ws-g-qualify`, base `main` `60bce35c`. No product code touched. Nothing merged, nothing deployed.

## Delivered

| Item | Path | State |
|---|---|---|
| Reconciled acceptance manifest | `Docs/recovery/acceptance-manifest.json` (built by `tools/qualify/reconcile-manifest.py` from the R10 manifest in `mshall/kiorly-workspace`, `_docs/control-center/CANONICAL_ACCEPTANCE_MANIFEST_R10_2026-12-15.yaml`, sha256 recorded inside) | 150 canonical + 7 preserved regressions + 10 BRAND-AT + 25 GUIDE-AT |
| Deployment verifier | `tools/qualify/verify-deployment.mjs` | works, unauthenticated |
| Probes and evidence ledger | `tools/qualify/run-probes.mjs`, `Docs/recovery/evidence/ledger.json` | 6 probes mapped to BRAND cases |
| Status computation | `tools/qualify/compute-status.mjs`, `lib/model.mjs` | `evidence/status-summary.json` |
| Feature matrix generator | `tools/qualify/matrix.mjs` | built, tested on a fixture; real inventory from B not yet published |
| Scoring sheet and gates | `tools/qualify/score.mjs`, `gates.json`, `Docs/recovery/scoring-sheet.*`, `release-gates.md` | 42 gates; verdict NOT_QUALIFIED |
| PR/CI inventory | `tools/qualify/pr-inventory.mjs`, `Docs/recovery/pr-inventory.md` | read-only, 8 repos |
| Tests | `tools/qualify/test/qualify.test.mjs` | 16 pass (`node --test tools/qualify/test/qualify.test.mjs`) |

## How to run (all reproducible, no dependencies beyond Node and Python with PyYAML for the reconcile step)

```
node tools/qualify/verify-deployment.mjs [--release-sha <sha>]   # records the deployed build; exit 2 if it is not the release
node tools/qualify/run-probes.mjs [--allow-negative-post]        # unauthenticated probes -> ledger
node tools/qualify/compute-status.mjs                            # per-case effective status
node tools/qualify/matrix.mjs                                    # feature matrix from B's inventory + evidence
node tools/qualify/score.mjs --write                             # gates, scoring sheet, release-gates.md
node tools/qualify/pr-inventory.mjs                              # PR/CI inventory
```

Authenticated runs, later: synthetic credentials come from `QUALIFY_*` environment variables or the secret store. None are in the repo, and the harness reads none today.

## Rules the harness enforces

- Only the 15 evidence labels are allowed on a case. There is no PASS label. A case counts as PASS only at SIGNED_IN_VERIFIED (BUSINESS_JOURNEY_VERIFIED for A-Z, BIZ-AT, VALUE-AT) and only when the evidence names the currently deployed build and that build equals the release under test.
- FAIL, SKIPPED and ERROR runs never raise a status. Stale evidence (another build) is ignored.
- A newer release cannot be credited with a pass recorded against an older deployment: evidence is recorded for the deployed build, and the release verdict stays `DEPLOYMENT_OLDER_THAN_RELEASE` until the deployed build equals the release.
- No overall score exists. Dimensions are listed separately; one unmet mandatory gate blocks the verdict.

## Manifest totals (canonical 150, evidence status)

All 150 canonical cases are `NOT_STARTED` as evidence (104 have definition status RESTORED_DEFINITION, 46 definition NOT_STARTED, as in R10). Earlier register claims (for example LOCAL_E2E_TESTED on some A-Z letters) are kept as non-authoritative `priorClaim` text only: they describe pre-directive meanings and are not release evidence. Preserved regressions: 6 FIXTURE_TESTED, 1 INTEGRATION_TESTED (historic tip, not hosted). BRAND-AT: 3 DEPLOYED_TEST (unauthenticated probes on build `148a63fb`), 7 NOT_STARTED. GUIDE-AT: 25 NOT_STARTED. PASS: 0 of 192.

Not found: the 43 supplementary strategic scenarios and the preserved 60 release gates. The manifest carries a `supplementaryStrategic` section with `sourceStatus: NOT_FOUND_IN_REPOS` and zero cases; `gates.json` holds a 42-gate replacement set. Both are requested from the coordinator (`requests/G.md`).

## Live Test probe, 17 Dec 2026 (read-only, unauthenticated)

Record: `Docs/recovery/evidence/deployment-latest.json`.

| Check | Result |
|---|---|
| `admin.test.kiorly.com` | DNS to CloudFront; HTTP 200; TLS valid (CN `test.kiorly.com`, SAN `*.test.kiorly.com`, Amazon RSA, to 13 Jun 2027, 178 days) |
| Deployed admin build | `/build-id.json` gives `148a63fbb0c9...` built 2026-12-16 23:16 UTC. `main` is `60bce35c`, one commit ahead: verdict DEPLOYMENT_OLDER_THAN_RELEASE |
| `api.test.kiorly.com` (canonical) | **does not resolve** (defect G-001) |
| `api.test.kiorex.com` (legacy) | resolves; `/api/v1/health/live` 200, `/ready` 200 |
| Admin same-origin API proxy | `/api/v1/health/live` 200, `/ready` 200; `/health` returns the SPA shell with 200 (G-006) |
| API version, image digest, migration state | not exposed publicly: UNVERIFIED (G-002) |
| Runtime flags (`/api/v1/flags/effective?market=EG`) | 163 flags, 54 enabled, 103 AWAITING_GATE (G-007 on disclosure) |
| Auth | `passport.test.kiorly.com` OIDC discovery 200, issuer canonical, JWKS 200, PKCE S256 |
| Legacy hostname in admin shell bundle | none found (hostnames only; JSON keys named `kiorex*` exist in the bundle as identifiers, not rendered text) |
| Non-test kiorly.com URLs in admin shell bundle | none found (shell only; screens need an authenticated run) |
| Unsigned webhook to legacy host | not run (opt in with `--allow-negative-post`) |

## What blocks qualification now

1. 0 of 192 cases at PASS; 182 NOT_STARTED. Authenticated, signed-in and business-journey runs have not happened and need synthetic accounts.
2. Gates met: 4 of 42 (RG-02, RG-08, RG-09, RG-39). See `release-gates.md`.
3. Deployment is not the release (G-004); canonical API host missing (G-001); no API build identity (G-002).
4. Feature inventory from B not yet available, so RG-37 and the matrix are empty.
5. Missing source for the 43 scenarios and 60 gates (G-005).
6. Hosted PRODUCTION_QUALIFIED is not possible: no PILOT_VERIFIED evidence exists anywhere.

## Release verdict inputs

Verdict today: NOT_QUALIFIED. Inputs to refresh before any claim: a deployment record with verdict MATCH, the status summary, `scoring-sheet.json`, `release-gates.md`, open P0/P1 count in `defects/*.md` (2 now), and `pr-inventory.md` (6 open PRs, one failing check: kiorly-workspace#262 `fitness`).
