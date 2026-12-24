# DRILL BRANCH: NEVER MERGE (W287, G13 case H)

Branch `drill/w287-h-never-ready`. Purpose: a Marketplace image whose readiness (`/api/v1/health/ready`) never answers 200, so a TEST window can rehearse the failed-release path of `Deploy to kx-test` and the recovery by re-releasing the previous pinned tag.

- Only change: `apps/api/src/drill-never-ready.ts` registered first in `setupApp` (503 on the readiness path; liveness untouched), plus its unit test. No migration, no data access, no secret.
- Use: only inside a coordinator-granted TEST window, `gh workflow run "Deploy to kx-test" --repo mshall/kiorly-marketplace --ref main -f ref=<this branch tip sha>`. The release job is expected to FAIL at the readiness smoke.
- Never open a pull request from this branch; never merge it; `scripts/drill/drill-guard.mjs` (run by `npm run lint:vendor`) fails on this file and on the `drill/` branch prefix.
- Delete the branch after the window evidence is filed.
