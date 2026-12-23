#!/usr/bin/env node
// Branding regression gate (workstream A). Kiorly is the only brand; the legacy name must not leak into anything a user, an integrator or a payment provider sees.
//   node scripts/naming-gate.mjs            exit 1 on any violation (wired into `npm run lint` and the API unit suite: apps/api/src/naming-gate.unit.spec.ts)
// Checks:
//   1. Blocking classes (USER_VISIBLE_DEFECT, PUBLIC_URL, ACTIVE_RUNTIME_DEPENDENCY, UNCLASSIFIED) in tracked source, docs, OpenAPI, configs: each occurrence needs an entry in scripts/naming-allowlist.json
//      (owner, reason, removal condition). Stale allow-list entries (matching nothing) fail too, so the list only shrinks.
//   2. No growth: any (file, class, token) absent from the committed Docs/recovery/naming-inventory.json fails, except tests, historical docs, applied migrations and scanner baselines.
//      A real new owned name goes through the inventory regeneration in a reviewed PR.
//   2b. Escaped / split spellings (\\xNN, \\uNNNN, 'a' + 'b', ['a','b'].join(''), fromCharCode, base64 literals) of the word are OBFUSCATED_LEGACY_NAME: never allow-listed; the committed
//      inventory holds the per-file count of those still to be removed, and any new file or any increase fails.
//   3. Translations: no string VALUE of a web / ops / mobile / widget i18n JSON file may contain the legacy name (keys are identifiers and are exempt).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scan, OUT_JSON } from './naming-inventory.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLOCKING = new Set(['USER_VISIBLE_DEFECT', 'PUBLIC_URL', 'ACTIVE_RUNTIME_DEPENDENCY', 'UNCLASSIFIED']);
const GROWTH_EXEMPT = new Set(['TEST_FIXTURE', 'HISTORICAL_DOCUMENTATION', 'IMMUTABLE_HISTORICAL_RECORD', 'THIRD_PARTY_IDENTIFIER']);

export function loadAllowlist() {
  const a = JSON.parse(fs.readFileSync(path.join(root, 'scripts/naming-allowlist.json'), 'utf8')).entries;
  const bad = a.filter((e) => !e.file || !e.class || !e.owner || !e.reason || !e.removal);
  if (bad.length) throw new Error(`naming-allowlist: entries need file, class, owner, reason and removal: ${JSON.stringify(bad[0])}`);
  return a.map((e) => ({ ...e, re: new RegExp(e.file) }));
}

export function i18nValueViolations() {
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').filter((f) => !/held-keys/.test(f) && /^apps\/(web|ops|mobile|widget)\/src\/.*i18n.*\.json$|^apps\/(web|ops|mobile|widget)\/src\/i18n\/.*\.json$/.test(f));
  const out = [];
  const walk = (o, p, f) => { if (typeof o === 'string') { if (/kiorex/i.test(o)) out.push(`${f} ${p}: "${o.slice(0, 60)}"`); } else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, `${p}.${k}`, f); };
  for (const f of new Set(files)) { try { walk(JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')), '', f); } catch { /* not JSON */ } }
  return out;
}

// Vendored tarballs are binary, so the content scan above never sees them: the legacy word in a file NAME under a vendor dir is checked here.
export function vendorFilenameViolations(files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').filter(Boolean)) {
  return files.filter((f) => /(^|\/)vendor\//.test(f) && /kiorex/i.test(path.basename(f))).map((f) => `[VENDOR_FILENAME] ${f}: a vendored file carries the retired brand name; publish/vendor the Kiorly-named package and delete this file`);
}

export function runGate() {
  const problems = [];
  problems.push(...vendorFilenameViolations());
  const rows = scan(); const allow = loadAllowlist(); const used = new Set();
  for (const r of rows) {
    if (!BLOCKING.has(r.class) || r.class === 'OBFUSCATED_LEGACY_NAME') continue; // escaped spellings are checked below against the committed baseline, never against the allow-list
    const hit = allow.find((e) => e.class === r.class && e.re.test(r.file));
    if (!hit) problems.push(`[${r.class}] ${r.file}:${r.lines[0]} "${r.token}" is not allowed (${r.why}). Fix it, or add a reviewed entry to scripts/naming-allowlist.json.`);
    else used.add(hit);
  }
  for (const e of allow) if (!used.has(e)) problems.push(`[STALE_ALLOWLIST] entry for ${e.file} (${e.class}) matches nothing: delete it (removal condition was: ${e.removal})`);
  let committed = null; try { committed = JSON.parse(fs.readFileSync(path.join(root, OUT_JSON), 'utf8')); } catch { problems.push(`[INVENTORY] ${OUT_JSON} is missing: run node scripts/naming-inventory.mjs`); }
  if (committed) {
    const known = new Set(committed.rows.map((r) => `${r.file}\u0000${r.class}\u0000${r.token}`));
    // Escaped / split spellings: a file may only lose them. A new file, or more such lines than the committed baseline, fails. The remaining baseline is listed in the inventory for removal.
    const baseline = new Map(committed.rows.filter((r) => r.class === 'OBFUSCATED_LEGACY_NAME').map((r) => [r.file, r.count]));
    for (const r of rows) if (r.class === 'OBFUSCATED_LEGACY_NAME' && r.count > (baseline.get(r.file) ?? 0)) problems.push(`[OBFUSCATED_LEGACY_NAME] ${r.file}:${r.lines[0]} (x${r.count}, baseline ${baseline.get(r.file) ?? 0}) ${r.why} (never allow-listed)`);
    for (const r of rows) if (!GROWTH_EXEMPT.has(r.class) && r.class !== 'OBFUSCATED_LEGACY_NAME' && !known.has(`${r.file}\u0000${r.class}\u0000${r.token}`)) problems.push(`[NEW_LEGACY_NAME] ${r.file}:${r.lines[0]} "${r.token}" (${r.class}) is new: use the Kiorly name, or regenerate ${OUT_JSON} in a reviewed PR`);
  }
  for (const v of i18nValueViolations()) problems.push(`[TRANSLATION] ${v}`);
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const p = runGate();
  if (p.length) { console.error(`naming-gate: ${p.length} violation(s)\n` + p.map((x) => '  ' + x).join('\n')); process.exit(1); }
  console.log('naming-gate: OK');
}
