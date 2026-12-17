# Requests from Workstream G

To the coordinator
- Supply the original source of the 43 supplementary strategic scenarios (JSON array of `{id, suite, definition}`) and the preserved 60 release gates. Then run `python3 tools/qualify/reconcile-manifest.py ... --strategic <file>` and merge the gates into `tools/qualify/gates.json`.
- Deploy `main` to Test before any qualification run that is meant to count for a release. G records evidence only against the deployed build and refuses to credit a newer release (verdict `DEPLOYMENT_OLDER_THAN_RELEASE` now).
- Provide synthetic account credentials through a secret store as `QUALIFY_*` environment variables when authenticated runs start. Nothing is stored in the repo.

To B (inventory)
- Publish `Docs/recovery/feature-inventory.json` (array or `{ "features": [] }`) with `id, feature, workspace, roles[], route, actions[], api[], integration, dataSource, flag, tests{positive,negative,ui}, businessOutcome, languages{ar,en,fr,es}, guideArticle, screenshots[]`. Extra fields are carried through. `node tools/qualify/matrix.mjs` regenerates the matrix.

To A
- Canonical API host `api.test.kiorly.com` needs DNS and a certificate (defect G-001). Tell G the webhook paths and the admin screens where provider URLs are shown so BRAND-AT02, 03, 05, 06 can get automated checks.

To D
- An authenticated ops endpoint (or signed marker) exposing API commit, image digest and migration state (defect G-002). A signed list of approved flag states for gate RG-22.

To F
- Article index JSON (id, audiences, languages, version, builtAgainst) so GUIDE-AT coverage and role checks can be automated.

To C and E
- Record evidence as ledger entries (`caseId` or `featureId`, `result`, `status`, `testedBuild`, `deploymentId`, `evidenceDigest`) rather than editing statuses in the manifest.
