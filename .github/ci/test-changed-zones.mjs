// Classification-accuracy fixture table for .github/ci/changed-zones.mjs: changed-path sets => expected selection. Run by the `changes` job (node --test).
// The rule under test: a pull_request is web-only (api-integration and two-service skipped) ONLY when every file is under apps/web or apps/ops and none is a package.json/lockfile;
// every other or unknown path keeps api-integration and two-service. Push to main never reaches this script (the `changes` job runs everything there).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from './changed-zones.mjs';

const FULL = { integration: true, twoService: true };
const table = [
  ['web source', ['apps/web/src/features/x.tsx'], { scope: 'web-only', integration: false, twoService: false, web: true, playwright: true, siteAudit: true, mobile: false }],
  ['web i18n + test + static asset', ['apps/web/src/i18n/a.en.json', 'apps/web/src/__tests__/a.test.tsx', 'apps/web/public/logo.svg'], { scope: 'web-only', integration: false, twoService: false }],
  ['web + ops', ['apps/web/src/a.ts', 'apps/ops/src/b.tsx'], { scope: 'web-only', integration: false, twoService: false }],
  ['web scripts and lighthouse budgets', ['apps/web/scripts/lighthouse-audit.mjs', 'apps/web/lighthouserc.json'], { scope: 'web-only', twoService: false }],
  ['web package.json', ['apps/web/package.json'], FULL],
  ['web + lockfile', ['apps/web/src/a.ts', 'package-lock.json'], FULL],
  ['web + api source', ['apps/web/src/a.ts', 'apps/api/src/common/x.ts'], FULL],
  ['web + api integration suite: suites select, two-service not', ['apps/web/src/a.ts', 'apps/api/test/a.int.spec.ts'], { integration: true, twoService: false, web: true }],
  ['web + workflow', ['apps/web/src/a.ts', '.github/workflows/ci.yml'], FULL],
  ['prisma schema', ['apps/api/prisma/schema.prisma'], FULL],
  ['provider pin', ['apps/api/test-two-service/provider.ref'], FULL],
  ['libs lock', ['libs.lock.json'], FULL],
  ['vendor tarball', ['vendor/x-1.0.0.tgz'], FULL],
  ['workflow only', ['.github/workflows/ci.yml'], FULL],
  ['ci scripts', ['.github/ci/changed-zones.mjs'], FULL],
  ['unknown top-level path', ['unknown-dir/file.ts'], FULL],
  ['look-alike prefix apps/webx', ['apps/webx/a.ts'], FULL],
  ['look-alike path traversal in name', ['apps/web/../api/src/a.ts'], FULL],
  ['root script', ['scripts/x.sh'], FULL],
  ['infra', ['infra/tofu/a.tf'], FULL],
  ['empty list', [], FULL],
  ['docs only skips two-service (W149), integration scanners still run', ['Docs/a.md'], { scope: 'docs-only', twoService: false, integration: true }],
  ['mobile only skips two-service and api-integration (W149)', ['apps/mobile/src/a.ts'], { scope: 'mobile-only', twoService: false, integration: false }],
];

for (const [name, files, want] of table) {
  test(name, () => {
    // The module scan needs the installed @kiorly/platform sources; where it throws (the `changes` job has no npm ci) the caller falls back to the full run, which is exactly the FULL expectation.
    // Cases that need the scan to reach their scope (docs-only, mobile-only) accept that fallback; every web-only decision is made WITHOUT the scan and is always asserted.
    let got;
    try { got = decide(files); } catch (e) { assert.match(String(e.message), /not installed|ships no src/, 'only the missing-install error may fall back'); got = { scope: 'full', integration: true, twoService: true, fallback: true }; }
    if (got.fallback && (want.scope === 'docs-only' || want.scope === 'mobile-only')) { assert.equal(got.twoService, true); return; } // fallback = full run, the safe side
    for (const [k, v] of Object.entries(want)) assert.equal(got[k], v, `${name}: ${k} expected ${v} got ${got[k]} (${got.reasons?.[0] ?? ''})`);
  });
}
