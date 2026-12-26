import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * Generated baseline pair of the new per-service databases (W657, AH-C2 Phase B decision A3/K3). The tests are plain node:test (no database, about 3 s):
 * determinism and mutants of the generator functions, the committed pair equals its manifest, the baseline regenerates byte-identical from the derived schema, every drift
 * allowlist entry is reviewed. The scratch-database run (fresh install, ledger, counts, drift, mutants) needs Docker: `node scripts/data-split-baseline.mjs scratch <marketplace|platform>`,
 * or W657_SCRATCH=1 with this spec.
 */
const API = resolve(__dirname, '..', '..', '..');

describe('generated baseline pair (marketplace, platform kernel)', () => {
  it('node --test scripts/data-split-baseline.test.mjs passes', () => {
    const out = execFileSync('node', ['--test', 'scripts/data-split-baseline.test.mjs'], { cwd: API, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 25000 });
    expect(out).toMatch(/fail 0/);
  });
});
