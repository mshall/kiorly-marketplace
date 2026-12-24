# DRILL BRANCH: NEVER MERGE (W287, G13 case E)

Branch `drill/w287-e-shared-package-upgrade`. Purpose: a Marketplace ref whose ONLY change is an upgrade of a shared package pin, so a TEST window can rehearse "upgrade a shared package in one consumer while another stays on a supported previous version".

- Only change: `libs.lock.json` `platform.ref` moves from `01370e46` (backend-components 0.1.0) to `3be92863` (backend-components 0.3.1, additive: flag-snapshot consumer and slim pack; no profile-scoped secrets, no partner-registry owner move) and `platform.version` to `0.3.1`. No code, no migration, no data change. The other consumer (provider-services, pinned at `3daa3ac6`, 0.2.0 line) is untouched.
- Local proof (BUILT, FIXTURE_TESTED, 26 Dec 2026): `node scripts/bootstrap.mjs` builds `@kiorly/platform` 0.3.1 from the pin, `apps/api` `tsc --noEmit` exit 0, unit project result in the W287 report.
- Use: only inside a coordinator-granted TEST window, `gh workflow run "Deploy to kx-test" --repo mshall/kiorly-marketplace --ref main -f ref=<this branch tip sha>`; record both consumers' resolved shared-package versions (`shared-versions.txt`).
- Never open a pull request from this branch; never merge it; `scripts/drill/drill-guard.mjs` (run by `npm run lint:vendor`) fails on this file and on the `drill/` branch prefix. A real adoption of a newer shared package goes through a normal PR.
- Delete the branch after the window evidence is filed.
