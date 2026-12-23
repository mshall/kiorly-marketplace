#!/usr/bin/env node
// Integrity of the committed vendor tarballs (AH-V4 #7 / N25). libs.lock.json "vendored" maps each committed tarball path to its sha256 (lowercase hex, same convention as
// tools/artifacts `sha256File` in kiorly-workspace). Fails closed: no "vendored" map, a tarball without a digest, a digest without a file, or any mismatch is an error.
//   node scripts/vendor-integrity.mjs            verify (bootstrap.mjs runs this first)
//   node scripts/vendor-integrity.mjs --update   rewrite the digests after a deliberate refresh (scripts/vendor-contracts.sh does this)
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HEX64 = /^[0-9a-f]{64}$/;
export const sha256File = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// Every *.tgz under vendor/ directories (root and apps/*/), skipping generated vendor/kiorly-* directories and node_modules.
export function listTarballs(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.name === 'node_modules' || e.name === '.git') continue;
      if (e.isDirectory()) { if (!(dir.endsWith('vendor') && e.name.startsWith('kiorly-')) && !e.name.startsWith('.')) walk(rel); }
      else if (/(^|\/)vendor\/[^/]+\.tgz$/.test(rel)) out.push(rel);
    }
  };
  walk('');
  return out.sort();
}

export function verifyVendored(root) {
  const errors = [];
  let lock;
  try { lock = JSON.parse(fs.readFileSync(path.join(root, 'libs.lock.json'), 'utf8')); } catch (e) { return [`libs.lock.json unreadable: ${e.message}`]; }
  const vendored = lock.vendored;
  if (!vendored || typeof vendored !== 'object' || Array.isArray(vendored) || Object.keys(vendored).length === 0) return ['libs.lock.json has no "vendored" sha256 map'];
  const files = listTarballs(root);
  for (const f of files) if (!(f in vendored)) errors.push(`${f}: no sha256 recorded in libs.lock.json "vendored"`);
  for (const [f, want] of Object.entries(vendored)) {
    if (!HEX64.test(want ?? '')) { errors.push(`${f}: recorded digest is not 64 lowercase hex`); continue; }
    const abs = path.join(root, f);
    if (!fs.existsSync(abs)) { errors.push(`${f}: recorded in libs.lock.json but the file is missing`); continue; }
    const got = sha256File(abs);
    if (got !== want) errors.push(`${f}: sha256 mismatch (lock ${want.slice(0, 12)}…, file ${got.slice(0, 12)}…)`);
  }
  return errors;
}

export function updateVendored(root) {
  const file = path.join(root, 'libs.lock.json');
  const lock = JSON.parse(fs.readFileSync(file, 'utf8'));
  lock.vendored = Object.fromEntries(listTarballs(root).map((f) => [f, sha256File(path.join(root, f))]));
  fs.writeFileSync(file, JSON.stringify(lock, null, 2) + '\n');
  return Object.keys(lock.vendored).length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (process.argv.includes('--update')) { console.log(`vendor-integrity: recorded ${updateVendored(ROOT)} digests`); process.exit(0); }
  const errors = verifyVendored(ROOT);
  if (errors.length) { console.error(`vendor-integrity: FAILED\n  ${errors.join('\n  ')}`); process.exit(1); }
  console.log('vendor-integrity: OK');
}
