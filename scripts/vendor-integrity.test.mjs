// node --test scripts/vendor-integrity.test.mjs  (synthetic tarballs, no network)
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { listTarballs, sha256File, updateVendored, verifyVendored } from './vendor-integrity.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REAL_ROOT = path.resolve(HERE, '..');
const fixture = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-int-'));
  fs.mkdirSync(path.join(root, 'vendor'));
  fs.mkdirSync(path.join(root, 'apps/mobile/vendor'), { recursive: true });
  fs.writeFileSync(path.join(root, 'vendor/a-1.0.0.tgz'), 'synthetic-a');
  fs.writeFileSync(path.join(root, 'apps/mobile/vendor/b-1.0.0.tgz'), 'synthetic-b');
  fs.mkdirSync(path.join(root, 'vendor/kiorly-platform')); // generated dir: ignored
  fs.writeFileSync(path.join(root, 'vendor/kiorly-platform/x.tgz'), 'ignored');
  fs.writeFileSync(path.join(root, 'libs.lock.json'), JSON.stringify({ libs: {} }));
  updateVendored(root);
  return root;
};

test('happy path: recorded digests verify; generated vendor/kiorly-* dirs are ignored', () => {
  const root = fixture();
  assert.deepEqual(listTarballs(root), ['apps/mobile/vendor/b-1.0.0.tgz', 'vendor/a-1.0.0.tgz']);
  assert.deepEqual(verifyVendored(root), []);
});
test('negative fixture: a tampered tarball fails with a mismatch', () => {
  const root = fixture();
  fs.appendFileSync(path.join(root, 'vendor/a-1.0.0.tgz'), 'tampered');
  const errors = verifyVendored(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /vendor\/a-1\.0\.0\.tgz: sha256 mismatch/);
});
test('missing digest for a present tarball fails closed', () => {
  const root = fixture();
  fs.writeFileSync(path.join(root, 'vendor/new-2.0.0.tgz'), 'unrecorded');
  assert.match(verifyVendored(root).join('\n'), /new-2\.0\.0\.tgz: no sha256 recorded/);
});
test('missing "vendored" map, malformed digest and absent file fail closed', () => {
  const root = fixture();
  const lockPath = path.join(root, 'libs.lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  fs.writeFileSync(lockPath, JSON.stringify({ libs: {} }));
  assert.match(verifyVendored(root)[0], /no "vendored"/);
  fs.writeFileSync(lockPath, JSON.stringify({ vendored: { ...lock.vendored, 'vendor/a-1.0.0.tgz': 'ABC', 'vendor/gone.tgz': 'a'.repeat(64) } }));
  const joined = verifyVendored(root).join('\n');
  assert.match(joined, /a-1\.0\.0\.tgz: recorded digest is not 64 lowercase hex/);
  assert.match(joined, /gone\.tgz: recorded in libs\.lock\.json but the file is missing/);
});
test('bootstrap.mjs refuses to run on a tampered tarball (exit 1, before any fetch)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-boot-'));
  fs.mkdirSync(path.join(root, 'scripts')); fs.mkdirSync(path.join(root, 'vendor'));
  for (const f of ['bootstrap.mjs', 'vendor-integrity.mjs']) fs.copyFileSync(path.join(HERE, f), path.join(root, 'scripts', f));
  fs.writeFileSync(path.join(root, 'vendor/a-1.0.0.tgz'), 'synthetic-a');
  fs.writeFileSync(path.join(root, 'libs.lock.json'), JSON.stringify({ libs: {}, platform: { repo: 'https://example.invalid/x.git', ref: 'a'.repeat(40) } }));
  updateVendored(root);
  fs.appendFileSync(path.join(root, 'vendor/a-1.0.0.tgz'), 'tampered');
  const r = spawnSync('node', [path.join(root, 'scripts/bootstrap.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /vendor-integrity: FAILED[\s\S]*sha256 mismatch/);
});
test('the real repository lock verifies', () => {
  assert.deepEqual(verifyVendored(REAL_ROOT), []);
  assert.ok(Object.keys(JSON.parse(fs.readFileSync(path.join(REAL_ROOT, 'libs.lock.json'), 'utf8')).vendored).length >= 8);
  assert.equal(execFileSync('node', [path.join(HERE, 'vendor-integrity.mjs')], { encoding: 'utf8' }).trim(), 'vendor-integrity: OK');
});
