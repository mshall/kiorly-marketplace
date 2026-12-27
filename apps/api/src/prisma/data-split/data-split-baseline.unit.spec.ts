import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * Generated baseline pair of the new per-service databases (W657, AH-C2 Phase B decision A3/K3). The tests are plain node:test (no database, about 30 s since PR 664 grew it to 34 tests, each tamper spawns the CLI and prisma migrate diff):
 * determinism and mutants of the generator functions, the committed pair equals its manifest, the baseline regenerates byte-identical from the derived schema, every drift
 * allowlist entry is reviewed. The scratch-database run (fresh install, ledger, counts, drift, mutants) needs Docker: `node scripts/data-split-baseline.mjs scratch <marketplace|platform>`,
 * or W657_SCRATCH=1 with this spec.
 */
// Measured 29.1 s locally (34 tests, load ~30) and over 25 s on a GitHub runner at PR 664 head 964e080a. 120 s is about 4x the local figure: it absorbs a slow runner without hiding a hang
// (the nested run still has its own 110 s hard kill, and `fail 0` is still asserted). The unit project's default testTimeout (30 s) is overridden for this one test only.
const BUDGET_MS = 120000;
const API = resolve(__dirname, '..', '..', '..');

describe('generated baseline pair (marketplace, platform kernel)', () => {
  it('node --test scripts/data-split-baseline.test.mjs passes', () => {
    const out = execFileSync('node', ['--test', 'scripts/data-split-baseline.test.mjs'], { cwd: API, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: BUDGET_MS - 10000 });
    expect(out).toMatch(/fail 0/);
  }, BUDGET_MS);
});
