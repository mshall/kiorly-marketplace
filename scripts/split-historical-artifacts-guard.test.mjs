#!/usr/bin/env node
// Mutation proofs for scripts/split-historical-artifacts-guard.mjs (G02 Option B, Marketplace side, W344). Offline.
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUARD = path.join(HERE, 'split-historical-artifacts-guard.mjs');
const REAL = path.resolve(HERE, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'split-guard-'));
const sh = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
let failures = 0; const check = (n, c, d = '') => { if (c) console.log(`ok   ${n}`); else { failures++; console.log(`FAIL ${n}${d ? ` - ${d}` : ''}`); } };
const B = 'apps/api/prisma/split/platform/migrations/';
const O = [{ id: 'M1', path: `${B}20261220185703_owner_access_intent_outbox/migration.sql`, body: 'CREATE TABLE "A" ("id" TEXT);\n' }, { id: 'M2', path: `${B}20261219142208_data_split_inbox_replica/migration.sql`, body: 'CREATE TABLE "B" ("id" TEXT);\n' }, { id: 'M3', path: `${B}20261219225803_provider_site_models/migration.sql`, body: 'CREATE TABLE "B" ("id" TEXT);\n' }, { id: 'M4', path: `${B}migration_lock.toml`, body: 'provider = "postgresql"\n' }];
const wr = (r, rel, c) => { fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true }); fs.writeFileSync(path.join(r, rel), c); };
const REC = 'scripts/split-historical-artifacts.json';
function repo() {
  const r = fs.mkdtempSync(path.join(tmp, 'r-')); sh(r, 'init', '-q', '-b', 'main'); sh(r, 'config', 'user.email', 't@example.invalid'); sh(r, 'config', 'user.name', 't');
  for (const o of O) wr(r, o.path, o.body);
  wr(r, 'apps/api/prisma/split/provider.state.json', '{}\n');
  const rec = { schema: 1, decision: { id: 'G02-OPTION-B', migrationTransitionValidated: false }, originals: O.map((o) => ({ id: o.id, path: o.path, sha256: sha(o.body), gitBlob: sh(r, 'hash-object', o.path), providerCopy: { path: 'x' }, originalOwner: 'MARKETPLACE' })), forbiddenTrees: [{ root: 'apps/api/prisma/split/provider' }] };
  wr(r, REC, JSON.stringify(rec, null, 1)); sh(r, 'add', '-A'); sh(r, 'commit', '-q', '-m', 'base'); return r;
}
const run = (r, env = {}) => { const x = spawnSync(process.execPath, [GUARD], { encoding: 'utf8', env: { ...process.env, SPLIT_GUARD_ROOT: r, RATCHET_BASE_REF: '', ...env } }); return { code: x.status, out: `${x.stdout}${x.stderr}` }; };
const mut = (name, f, want, { commit = true } = {}) => { const r = repo(); f(r); if (commit) { sh(r, 'add', '-A'); sh(r, 'commit', '-q', '--allow-empty', '-m', 'm'); } const x = run(r); check(`MUTATION ${name} fails`, x.code === 1 && x.out.includes(want), `code ${x.code}`); };
try {
  const r = repo(); check('unmutated fixture passes', run(r).code === 0);
  for (const o of O) {
    mut(`${o.id} appended byte`, (q) => fs.appendFileSync(path.join(q, o.path), '\n'), 'ORIGINAL MODIFIED');
    mut(`${o.id} same-length substitution`, (q) => fs.writeFileSync(path.join(q, o.path), o.body.replace(/[A-Za-z]/, (c) => (c === 'z' ? 'y' : 'z'))), 'ORIGINAL MODIFIED');
    mut(`${o.id} removed`, (q) => fs.rmSync(path.join(q, o.path)), 'REMOVED');
    mut(`${o.id} moved`, (q) => { fs.mkdirSync(path.join(q, 'e')); fs.renameSync(path.join(q, o.path), path.join(q, 'e/m')); }, 'REMOVED');
    mut(`${o.id} replaced by a symlink with identical bytes`, (q) => { wr(q, 'same.txt', o.body); fs.rmSync(path.join(q, o.path)); fs.symlinkSync(path.join(q, 'same.txt'), path.join(q, o.path)); }, 'non-regular');
    mut(`${o.id} un-indexed`, (q) => sh(q, 'rm', '-q', '--cached', o.path), 'NOT TRACKED', { commit: false });
  }
  mut('provider migration copied into the Marketplace', (q) => wr(q, 'apps/api/prisma/split/provider/migrations/20270101000000_x/migration.sql', 'x'), 'NEW COPY');
  mut('untracked provider file', (q) => wr(q, 'apps/api/prisma/split/provider/migration_lock.toml', 'x'), 'NEW COPY', { commit: false });
  const ed = (q, f) => { const j = JSON.parse(fs.readFileSync(path.join(q, REC), 'utf8')); f(j); fs.writeFileSync(path.join(q, REC), JSON.stringify(j, null, 1)); };
  mut('record loses an original', (q) => ed(q, (j) => j.originals.pop()), 'exactly 4');
  mut('record gains a wildcard path', (q) => ed(q, (j) => { j.originals[3].path = `${B}*`; }), 'not exact');
  mut('record flag set true', (q) => ed(q, (j) => { j.decision.migrationTransitionValidated = true; }), 'must be false');
  mut('record deleted', (q) => fs.rmSync(path.join(q, REC)), 'missing or unreadable');
  const t = repo(); const base = sh(t, 'rev-parse', 'HEAD'); const nb = O[0].body + '-- x\n'; fs.writeFileSync(path.join(t, O[0].path), nb);
  ed(t, (j) => { j.originals[0].sha256 = sha(nb); j.originals[0].gitBlob = sh(t, 'hash-object', O[0].path); }); sh(t, 'add', '-A'); sh(t, 'commit', '-q', '-m', 'tamper');
  check('consistent tamper of file+record passes without a base ref', run(t).code === 0);
  const x = run(t, { RATCHET_BASE_REF: base }); check('MUTATION consistent tamper fails against the PR base', x.code === 1 && x.out.includes('"originals" differs'));
  check('bogus base ref fails closed', run(t, { RATCHET_BASE_REF: 'refs/heads/none' }).code === 1);
  const real = spawnSync(process.execPath, [GUARD], { encoding: 'utf8', env: { ...process.env, SPLIT_GUARD_ROOT: '', RATCHET_BASE_REF: '' }, cwd: REAL });
  check('the real Marketplace tree passes', real.status === 0, `${real.stdout}${real.stderr}`.slice(0, 300));
  const ci = fs.readFileSync(path.join(REAL, '.github/workflows/ci.yml'), 'utf8');
  check('CI runs the guard and its test in the static job', /static:[\s\S]*split-historical-artifacts-guard\.mjs[\s\S]*split-historical-artifacts-guard\.test\.mjs[\s\S]*\n  # PR runs only/.test(ci.slice(ci.indexOf('\n  static:'))));
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(failures ? `\n${failures} FAILED` : '\nall passed'); process.exit(failures ? 1 : 0);
