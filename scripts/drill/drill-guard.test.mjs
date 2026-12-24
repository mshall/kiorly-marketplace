// node --test scripts/drill/drill-guard.test.mjs   (no network, no dependencies)
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { check, MARKER } from './drill-guard.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'drill-guard-'));

test('clean tree on main passes', () => { const r = tmp(); assert.deepEqual(check({ root: r, branch: 'main' }), []); rmSync(r, { recursive: true }); });
test('marker at the root fails', () => { const r = tmp(); writeFileSync(join(r, MARKER), 'x'); assert.equal(check({ root: r, branch: 'main' }).length, 1); rmSync(r, { recursive: true }); });
test('marker one level down fails', () => { const r = tmp(); mkdirSync(join(r, 'scripts', 'x'), { recursive: true }); writeFileSync(join(r, 'scripts', 'x', MARKER), 'x'); assert.equal(check({ root: r }).length, 1); rmSync(r, { recursive: true }); });
test('drill branch name fails, ordinary names pass', () => {
  const r = tmp();
  assert.equal(check({ root: r, branch: 'drill/w287-h-never-ready' }).length, 1);
  assert.deepEqual(check({ root: r, branch: 'w287/drill-guard' }), []);
  assert.deepEqual(check({ root: r, branch: 'drills-not-a-prefix' }), []);
  rmSync(r, { recursive: true });
});
test('cli exits 1 for a drill head and 0 for a clean one', () => {
  const r = tmp();
  const run = (b) => spawnSync(process.execPath, [new URL('./drill-guard.mjs', import.meta.url).pathname, '--root', r, '--branch', b], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(run('drill/h').status, 1);
  assert.equal(run('main').status, 0);
  rmSync(r, { recursive: true });
});
