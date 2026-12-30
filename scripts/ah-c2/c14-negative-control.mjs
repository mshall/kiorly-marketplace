#!/usr/bin/env node
// AH-C2 criterion 14 negative control for Marketplace (queue row Q-451, step C14-4): the step run by .github/workflows/c14-negative-control.yml.
// Port of the Clinic control (scripts/separation/c14-negative-control.mjs). It proves, at the checked-out candidate head, that the two gates
// criterion 14 relies on CAN go red, by feeding each one a seeded violation after a clean baseline that must be green:
//   1. the `ci-required` aggregate: the real .github/ci/aggregate.sh (bash + jq), spawned with NEEDS / ALWAYS / SELECTABLE read from the
//      ci-required job in ci.yml at this head. Baseline: every needed job `success`, every selectable job selected; must exit 0.
//      Seeded: the first ALWAYS job `failure`; must exit nonzero.
//   2. the bypass scanner: scanWorkflowExclusions of the Clinic ci-gate-inventory.mjs, the scanner the criterion 14 collector applies to
//      every Marketplace workflow. Marketplace has no copy: the workflow checks the public Clinic repo out at CLINIC_SCANNER.ref (sparse,
//      read-only) and this script refuses any other commit. ci.yml as checked out must scan without throwing and without the seeded id;
//      an in-memory copy with one seeded `continue-on-error: true` job must report `ci.yml#c14-seeded-bypass:continue-on-error`.
// All positive controls (run head, scanner pin, aggregate baseline, scanner baseline) run before any seeded input, in this one step.
// Exit polarity is inverted on purpose, because this is a NEGATIVE control:
//   exit 1  RED: every precondition held and both gates went red on the seeded violations (the expected, wanted outcome).
//   exit 0  NOT RED: a gate stayed green on its seeded violation, or a precondition failed, or anything threw. The run is then green and the
//           criterion 14 inventory counts it under negative_controls_not_red, so every unexpected path is fail-closed.
// Reads the working tree only: no network, no write, no secrets. The aggregate gets PATH and the three inputs only (no GITHUB_STEP_SUMMARY).
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SEEDED_JOB = 'c14-seeded-bypass';
const CI_WORKFLOW = 'ci.yml';
const AGGREGATE_JOB = 'ci-required';
/** The Clinic scanner the workflow checks out; `ref` is the last Clinic main commit that changed these files (Clinic PR 880). */
export const CLINIC_SCANNER = Object.freeze({
  repo: 'mshall/kiorly-clinic',
  ref: '51101b8a50a6106de57295a8c59853947fce7bff',
  dir: 'c14-clinic-scanner',
  files: Object.freeze(['scripts/separation/ci-gate-inventory.mjs', 'scripts/separation/ci-negative-control-reader.mjs', 'scripts/ci/docs-only/allowlist.mjs']),
});

const words = (s) => s.replace(/\s+#.*$/, '').trim().split(/\s+/).filter(Boolean);

/** needs, ALWAYS and SELECTABLE job names of the ci-required job in ci.yml (single-line `needs: [..]`, `ALWAYS: a b`, `SELECTABLE: >-` block of `job=...`). */
export function ciRequiredSpec(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => new RegExp(`^\\s+${AGGREGATE_JOB}:\\s*$`).test(l));
  if (at < 0) throw new Error(`${CI_WORKFLOW}: no ${AGGREGATE_JOB} job`);
  const ind = lines[at].length - lines[at].trimStart().length;
  const job = [];
  for (const l of lines.slice(at + 1)) { if (l.trim() !== '' && l.length - l.trimStart().length <= ind) break; job.push(l); }
  const plain = (xs) => xs.length > 0 && xs.every((x) => /^[A-Za-z0-9_-]+$/.test(x));
  const n = job.map((l) => /^\s+needs:\s*\[([^\]]*)\]\s*$/.exec(l)).find(Boolean);
  const needs = n ? n[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (!plain(needs)) throw new Error(`${CI_WORKFLOW}: ${AGGREGATE_JOB} has no single-line needs list`);
  const a = job.map((l) => /^\s+ALWAYS:\s*(\S.*)$/.exec(l)).find(Boolean);
  const always = a ? words(a[1]) : [];
  if (!plain(always)) throw new Error(`${CI_WORKFLOW}: ${AGGREGATE_JOB} has no ALWAYS list`);
  const s = job.findIndex((l) => /^\s+SELECTABLE:\s*>-?\s*$/.test(l));
  if (s < 0) throw new Error(`${CI_WORKFLOW}: ${AGGREGATE_JOB} has no SELECTABLE block`);
  const sInd = job[s].length - job[s].trimStart().length;
  const selectable = [];
  for (const l of job.slice(s + 1)) {
    if (l.trim() === '') continue;
    if (l.length - l.trimStart().length <= sInd) break;
    const m = /^\s+([A-Za-z0-9_-]+)=/.exec(l);
    if (!m) throw new Error(`${CI_WORKFLOW}: unreadable SELECTABLE line "${l.trim().slice(0, 40)}"`);
    selectable.push(m[1]);
  }
  if (!plain(selectable)) throw new Error(`${CI_WORKFLOW}: ${AGGREGATE_JOB} SELECTABLE block is empty`);
  return { needs, always, selectable };
}

/** ci.yml with one seeded continue-on-error job inserted as the first entry under the single top-level `jobs:` key. */
export function seedBypass(text) {
  const lines = text.split('\n');
  const at = lines.map((l, i) => (/^jobs:\s*$/.test(l) ? i : -1)).filter((i) => i >= 0);
  if (at.length !== 1) throw new Error(`${CI_WORKFLOW}: exactly one top-level jobs: key expected`);
  const first = lines.slice(at[0] + 1).find((l) => l.trim() !== '' && !l.trim().startsWith('#'));
  const ind = first ? first.length - first.trimStart().length : 0;
  if (ind === 0) throw new Error(`${CI_WORKFLOW}: cannot read the job indentation under jobs:`);
  const p = ' '.repeat(ind);
  const job = [`${p}${SEEDED_JOB}:`, `${p}  runs-on: ubuntu-latest`, `${p}  continue-on-error: true`, `${p}  steps:`, `${p}    - run: echo seeded`];
  return [...lines.slice(0, at[0] + 1), ...job, ...lines.slice(at[0] + 1)].join('\n');
}

export function runControl({ root, env = process.env, scan, scannerHead, aggregatePath = join(root, '.github', 'ci', 'aggregate.sh') } = {}) {
  const lines = [];
  const notRed = (why) => { lines.push(`NEGATIVE CONTROL NOT RED: ${why}`); return { red: false, code: 0, lines }; };
  try {
    const expected = env.GITHUB_SHA;
    if (!/^[0-9a-f]{40}$/.test(expected ?? '')) return notRed('GITHUB_SHA is not a 40 hex sha, so the run head is unknown');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    if (head !== expected) return notRed(`checked-out tree ${head.slice(0, 9)} is not the run head ${expected.slice(0, 9)}`);
    lines.push(`candidate head ${head}`);
    if (typeof scan !== 'function') return notRed(`bypass scanner unavailable (no ${CLINIC_SCANNER.dir} checkout of ${CLINIC_SCANNER.repo})`);
    if (scannerHead !== CLINIC_SCANNER.ref) return notRed(`bypass scanner checkout ${String(scannerHead).slice(0, 9)} is not the pinned ${CLINIC_SCANNER.repo}@${CLINIC_SCANNER.ref.slice(0, 9)}`);
    lines.push(`bypass scanner: scanWorkflowExclusions of ${CLINIC_SCANNER.repo}@${CLINIC_SCANNER.ref}`);

    const wfText = readFileSync(join(root, '.github', 'workflows', CI_WORKFLOW), 'utf8');
    const spec = ciRequiredSpec(wfText);
    const aggregate = (failed) => spawnSync('bash', [aggregatePath], {
      cwd: root, encoding: 'utf8',
      env: {
        PATH: env.PATH ?? process.env.PATH,
        NEEDS: JSON.stringify(Object.fromEntries(spec.needs.map((j) => [j, { result: j === failed ? 'failure' : 'success' }]))),
        ALWAYS: spec.always.join(' '),
        SELECTABLE: spec.selectable.map((j) => `${j}=true`).join(' '),
      },
    });

    const clean = aggregate(null);
    if (clean.status !== 0) return notRed(`ci-required aggregate is not green on the clean baseline (exit ${clean.status})`);
    lines.push(`positive control: ci-required aggregate green on the clean baseline (${spec.needs.length} jobs success, exit 0)`);
    const seededId = `${CI_WORKFLOW}#${SEEDED_JOB}:continue-on-error`;
    const base = scan(CI_WORKFLOW, wfText).map((e) => e.id);
    if (base.includes(seededId)) return notRed(`baseline already reports ${seededId}`);
    lines.push(`positive control: bypass scanner reads ci.yml (${base.length} existing exclusions, ${seededId} absent)`);
    lines.push('positive control: all baselines green; seeding violations');

    const target = spec.always[0];
    const seeded = aggregate(target);
    if (seeded.status === 0) return notRed(`ci-required aggregate stayed green with ${target}=failure seeded`);
    lines.push(`ci-required aggregate: RED on seeded ${target}=failure (exit ${seeded.status}, clean baseline exit 0)`);
    const found = scan(CI_WORKFLOW, seedBypass(wfText)).map((e) => e.id).filter((id) => !base.includes(id));
    if (!found.includes(seededId)) return notRed(`bypass scanner missed the seeded ${seededId}`);
    lines.push(`bypass scanner: RED on seeded ${seededId}`);
    lines.push('NEGATIVE CONTROL RED: both gates went red on the seeded violations at the candidate head (expected failure)');
    return { red: true, code: 1, lines };
  } catch (e) {
    return notRed(`control could not run: ${String(e?.message ?? e).split('\n')[0]}`);
  }
}

/** The pinned Clinic scanner from its sparse checkout under the repo root; a missing or unreadable checkout yields no scanner (NOT RED). */
async function loadScanner(root) {
  const dir = join(root, CLINIC_SCANNER.dir);
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).trim();
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    if (resolve(top) !== resolve(dir)) return {};
    const mod = await import(pathToFileURL(join(dir, 'scripts', 'separation', 'ci-gate-inventory.mjs')).href);
    return { scan: mod.scanWorkflowExclusions, scannerHead: head };
  } catch {
    return {};
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const r = runControl({ root, ...(await loadScanner(root)) });
  for (const l of r.lines) console.log(l);
  if (!r.red) console.log('::error::c14 negative control did not go red; criterion 14 counts this run under negative_controls_not_red');
  process.exitCode = r.code;
}
