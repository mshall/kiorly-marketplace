// AH-C2 criterion 7: CHECK constraints of the freshly installed baseline pair are judged by the SHARED judge (tools/ci-gates/check-constraint-judge.mjs in mshall/kiorly-backend-components),
// never by a copy. libs.lock.json "checkConstraintJudge" pins the repository commit AND the sha256 of the one file; this module fetches that commit into vendor/.check-constraint-judge (gitignored)
// and refuses to import anything whose hash differs. Golden files: prisma/split/baseline/<db>.check-constraints.json ({ count, constraints[] }; a NOT VALID entry needs `expires` + `reason`).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { API_ROOT } from './module-dependency-map.mjs';

const ROOT = join(API_ROOT, '..', '..');
const DEST = join(ROOT, 'vendor', '.check-constraint-judge');
const JUDGE_REL = 'tools/ci-gates/check-constraint-judge.mjs';
const sha = (b) => createHash('sha256').update(b).digest('hex');

/** The pin from libs.lock.json; throws (fail closed) when absent or malformed. */
export function judgePin() {
  const p = JSON.parse(readFileSync(join(ROOT, 'libs.lock.json'), 'utf8')).checkConstraintJudge;
  if (!p?.repo || !/^[0-9a-f]{40}$/.test(p.ref ?? '') || !/^[0-9a-f]{64}$/.test(p.sha256 ?? '')) throw new Error('libs.lock.json "checkConstraintJudge" needs { repo, ref (40-hex commit), sha256 (64-hex of the judge file) }');
  return p;
}

/** Fetch the pinned commit (once), verify the file hash, return the module. */
export async function loadJudge() {
  const pin = judgePin();
  const file = join(DEST, JUDGE_REL);
  const git = (...a) => execFileSync('git', ['-C', DEST, ...a], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }).trim();
  const head = () => { try { return git('rev-parse', 'HEAD'); } catch { return ''; } };
  if (head() !== pin.ref || !existsSync(file)) {
    rmSync(DEST, { recursive: true, force: true }); mkdirSync(DEST, { recursive: true });
    git('init', '-q'); git('fetch', '-q', '--depth', '1', pin.repo, pin.ref); git('checkout', '-q', '--detach', 'FETCH_HEAD');
    if (head() !== pin.ref) throw new Error(`check-constraint judge: fetched ${head()} but the lock pins ${pin.ref}`);
  }
  const got = sha(readFileSync(file));
  if (got !== pin.sha256) throw new Error(`check-constraint judge: ${JUDGE_REL} sha256 ${got} differs from the pin ${pin.sha256} (fail closed)`);
  return import(pathToFileURL(file).href);
}

export const goldenFile = (baseDir, d) => join(baseDir, `${d}.check-constraints.json`);

/** CHECK rows of the connected scratch database (public schema), as the judge expects them. */
export async function checkRows(judge, client) {
  return (await client.query(judge.CHECK_SQL, ['public'])).rows;
}

/** Offline (no database, no judge fetch): the golden exists, is well formed JSON and its count equals the manifest's expected CHECK count. Exact judging is the scratch job. */
export function goldenOfflineProblems(baseDir, d, manifest) {
  const f = goldenFile(baseDir, d);
  if (!existsSync(f)) return [`${d}: no committed ${d}.check-constraints.json (run: node scripts/data-split-baseline.mjs checks ${d})`];
  let g;
  try { g = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { return [`${d}.check-constraints.json is not valid JSON: ${e.message}`]; }
  const p = [];
  if (!Array.isArray(g.constraints) || g.count !== g.constraints?.length) p.push(`${d}.check-constraints.json: count ${g.count} does not equal the ${g.constraints?.length} listed entries`);
  if (g.count !== manifest.expectedCounts.checks) p.push(`${d}.check-constraints.json: ${g.count} CHECKs, the manifest expects ${manifest.expectedCounts.checks}`);
  return p;
}

/** Golden text from rows, keeping `expires` and `reason` of an existing NOT VALID entry. A NEW NOT VALID row is written WITHOUT them so the judge fails until a human adds both. */
export function renderGolden(rows, previousText) {
  const prev = new Map();
  if (previousText) for (const e of JSON.parse(previousText).constraints ?? []) prev.set(`${e.table}.${e.name}`, e);
  const constraints = [...rows].sort((a, b) => (`${a.table}.${a.name}` < `${b.table}.${b.name}` ? -1 : 1)).map((r) => {
    const e = { table: r.table, name: r.name, definition: String(r.definition).replace(/\s+/g, ' ').trim(), validated: r.validated };
    const old = prev.get(`${r.table}.${r.name}`);
    if (!r.validated && old?.expires && old?.reason) { e.expires = old.expires; e.reason = old.reason; }
    return e;
  });
  return `${JSON.stringify({ count: constraints.length, constraints }, null, 2)}\n`;
}
