// node scripts/drill/drill-guard.mjs [--root <dir>] [--branch <name>]
// Never-merge guard for TEST rehearsal DRILL branches (W287, G13 cases E and H).
// A drill branch carries the marker file DRILL_NEVER_MERGE.md at the repository root and lives under `drill/`.
// This guard (part of `npm run lint:vendor`, which CI runs on every PR and on main) fails when
//   1. the marker file exists in the tree, or
//   2. the head branch of the run is named `drill/...` (GITHUB_HEAD_REF, else GITHUB_REF_NAME, else --branch).
// So a drill branch can be pushed and built by `Deploy to kx-test` (workflow_dispatch with ref=<branch>), but a pull request from it,
// or a merge of it into main, can never be green. No dependencies, no network.
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER = 'DRILL_NEVER_MERGE.md';
export const BRANCH_PREFIX = 'drill/';

export function check({ root, branch = '' }) {
  const problems = [];
  if (existsSync(join(root, MARKER))) problems.push(`${MARKER} is present: this tree belongs to a rehearsal drill branch and must never be merged into main`);
  if (branch.startsWith(BRANCH_PREFIX)) problems.push(`branch "${branch}" is a drill branch (prefix ${BRANCH_PREFIX}): drill branches are never merged`);
  // a stray copy of the marker one level down is also refused (cheap; no recursion into vendor trees)
  for (const d of ['scripts', 'apps']) {
    const dir = join(root, d);
    if (!existsSync(dir)) continue;
    for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && existsSync(join(dir, e.name, MARKER))) problems.push(`${d}/${e.name}/${MARKER} is present`);
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const root = resolve(arg('--root') ?? join(fileURLToPath(import.meta.url), '..', '..', '..'));
  const branch = arg('--branch') ?? process.env.GITHUB_HEAD_REF ?? process.env.GITHUB_REF_NAME ?? '';
  const problems = check({ root, branch });
  if (problems.length) { for (const p of problems) console.error(`drill-guard: ${p}`); process.exit(1); }
  console.log('drill-guard: ok (no drill marker, not a drill branch)');
}
