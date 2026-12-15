# Health Twin 3D (shared engine E51) in the Kiorly patient app

This folder is only the product adapter. Rendering, anatomy, layers and UI come from `@kiorex/health-twin`.

- **How it is built in:** the engine is private (licensed source and anatomy) and this repository is public, so it is
  not in `package.json` or git. `scripts/build-kx-test-web.sh` (used by `deploy-kx-test.yml`) fetches the packed engine
  from a private S3 bucket, checks its SHA-256, builds, and removes it again. `/records/health-twin` exists only in such
  a build. Set `HEALTH_TWIN: "0"` in the workflow to turn it off.
- **CSP:** uses the WebAssembly-free model variant; the policy is unchanged.
- **Data:** `GET /me/vault` only, one person at a time. No anatomy is inferred, so no structure is painted.

## Workspace

`VITE_HEALTH_TWIN_WORKSPACE=1` (off by default, set in no workflow) turns `/records/health-twin` into a workspace
(`features/health-workspace`): overview, body, timeline, care and privacy, one family member at a time, from
`/me/vault`, `/me/follow-ups` and `/me/record-sharing`. It works without the engine (the body tab then lists records).
Measurements, medicines, onboarding and an assistant are not part of it.

## Specialties

kx-test builds only: the brain module is on (`VITE_HEALTH_TWIN_SPECIALTIES=brain` in `scripts/build-kx-test-web.sh`, founder
approval 12 Dec 2026). It shows generic reference anatomy with no patient data and no study. Every other module is off because
there is no server-side authorization for them yet. No other deploy sets the variable.
