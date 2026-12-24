#!/usr/bin/env node
// Marketplace side of the G02 Option B decision (founder, 24 Dec 2026; W344). The four files in scripts/split-historical-artifacts.json are the ORIGINALS of the four historical
// no-copies entries of kiorly-provider-services. They are applied history of the platform split database: any edit, replacement, move or removal fails. The Marketplace also never gains a
// copy of the provider database's migration history: no tracked or untracked file may exist under apps/api/prisma/split/provider.
//   node scripts/split-historical-artifacts-guard.mjs
// With RATCHET_BASE_REF set (pull requests) the record's decision/originals/forbiddenTrees must equal the base exactly (no edit, extension or reduction in a PR). Exact paths, no wildcards.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.SPLIT_GUARD_ROOT ? path.resolve(process.env.SPLIT_GUARD_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const RECORD_REL = 'scripts/split-historical-artifacts.json';
const git = (...a) => execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const isExact = (p) => typeof p === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(p) && !p.split('/').some((s) => s === '' || s === '.' || s === '..');
const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((q) => [q, x[q]])) : x));

export function check() {
  const problems = []; const bad = (m) => problems.push(m);
  let rec;
  try { rec = JSON.parse(fs.readFileSync(path.join(ROOT, RECORD_REL), 'utf8')); } catch (e) { return [`the record ${RECORD_REL} is missing or unreadable (fail closed): ${e.message}`]; }
  if (rec.schema !== 1 || rec.decision?.id !== 'G02-OPTION-B') bad('record: schema 1 and decision.id G02-OPTION-B required');
  if (rec.decision?.migrationTransitionValidated !== false) bad('record: decision.migrationTransitionValidated must be false');
  const orig = Array.isArray(rec.originals) ? rec.originals : [];
  if (orig.length !== 4) bad(`record: exactly 4 originals required, found ${orig.length}`);
  const seen = new Set();
  for (const o of orig) {
    if (!isExact(o?.path)) { bad(`record: original path is not exact (no wildcards): ${JSON.stringify(o?.path)}`); continue; }
    if (seen.has(o.path)) bad(`record: duplicate path ${o.path}`); seen.add(o.path);
    if (!/^[0-9a-f]{64}$/.test(o.sha256 ?? '') || !/^[0-9a-f]{40}$/.test(o.gitBlob ?? '')) bad(`record: ${o.path} lacks a valid sha256/gitBlob`);
    if (!o.providerCopy?.path || !o.originalOwner) bad(`record: ${o.path} lacks providerCopy or originalOwner`);
  }
  const trees = Array.isArray(rec.forbiddenTrees) ? rec.forbiddenTrees : [];
  if (trees.length < 1 || trees.some((t) => !isExact(t?.root))) bad('record: forbiddenTrees must list exact roots');
  if (problems.length) return problems;
  const tracked = new Set(git('ls-files', '-z').split('\0').filter(Boolean));
  for (const o of orig) {
    let st; try { st = fs.lstatSync(path.join(ROOT, o.path)); } catch { bad(`ORIGINAL REMOVED OR MOVED: ${o.path}`); continue; }
    if (!st.isFile()) { bad(`ORIGINAL REPLACED by a non-regular file: ${o.path}`); continue; }
    if (!tracked.has(o.path)) bad(`ORIGINAL NOT TRACKED: ${o.path}`);
    if (sha256(path.join(ROOT, o.path)) !== o.sha256) bad(`ORIGINAL MODIFIED OR REPLACED: ${o.path}`);
    if (git('hash-object', '--', o.path).trim() !== o.gitBlob) bad(`ORIGINAL git blob differs: ${o.path}`);
  }
  for (const t of trees) {
    const files = new Set([...tracked].filter((p) => p.startsWith(`${t.root}/`)));
    for (const p of git('ls-files', '-z', '--others', '--exclude-standard', '--', t.root).split('\0').filter(Boolean)) files.add(p);
    for (const p of files) bad(`NEW COPY of provider-owned history in the Marketplace: ${p} (the provider schema history is authored only in kiorly-provider-services)`);
  }
  const baseRef = process.env.RATCHET_BASE_REF;
  if (baseRef) {
    let raw = null;
    try { raw = git('show', `${baseRef}:${RECORD_REL}`); } catch (e) { if (!/exists on disk, but not in|does not exist|path .* does not exist/i.test(String(e.stderr ?? ''))) bad(`cannot read the record at RATCHET_BASE_REF ${baseRef} (fail closed)`); }
    if (raw !== null) { let b = null; try { b = JSON.parse(raw); } catch { bad(`the record at ${baseRef} is unreadable (fail closed)`); } if (b) for (const k of ['decision', 'originals', 'forbiddenTrees']) if (stable(b[k]) !== stable(rec[k])) bad(`the allowlist section "${k}" differs from ${baseRef}: it cannot be edited, extended or reduced in a pull request`); }
  }
  return problems;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = check();
  if (problems.length) { console.error(`split-historical-artifacts-guard FAIL (${problems.length}):\n${problems.map((p) => `- ${p}`).join('\n')}`); process.exit(1); }
  console.log('split-historical-artifacts-guard: PASS (4 originals unchanged, no provider-owned migration history in the Marketplace)');
}
