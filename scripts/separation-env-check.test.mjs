import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkEnv, parseEnvFile, renderTable, runCli, PROVIDER_PORTS } from './separation-env-check.mjs';

const SCRIPT = fileURLToPath(new URL('./separation-env-check.mjs', import.meta.url));
const SENTINEL = 'ZZ-SENTINEL-VALUE-MUST-NOT-APPEAR';
/** A names-only-complete REMOTE env: global http, marketplace role, every peer URL and the secret present. */
const base = (extra = {}) => ({
  KIORLY_SERVICE_ROLE: 'marketplace', KIORLY_PORT_TRANSPORT: 'http',
  SEPARATION_PEER_PROVIDER_URL: SENTINEL, SEPARATION_PEER_SHARED_URL: SENTINEL, SEPARATION_PORT_SECRET: SENTINEL, ...extra,
});
const failing = (env) => checkEnv(env).checks.filter((c) => c.status === 'FAIL').map((c) => c.id);

test('complete http env passes', () => {
  const r = checkEnv(base());
  assert.equal(r.ok, true);
  assert.deepEqual(failing(base()), []);
});

test('default (no transport) still needs the provider peer, because the provider zone is remote by construction', () => {
  const env = { KIORLY_SERVICE_ROLE: 'marketplace' };
  assert.ok(failing(env).includes('PEER_PROVIDER_URL'));
  assert.ok(failing(env).includes('PAIR_SECRET'));
  assert.ok(!failing(env).includes('PEER_SHARED_URL'), 'inprocess + flag unset: shared peer not needed');
  assert.ok(!failing(env).includes('PAY_ADMIN_OWNER_PEER'));
});

test('Q-771 core: global http + pay-admin flag unset + no SHARED URL fails naming the setting', () => {
  const env = base(); delete env.SEPARATION_PEER_SHARED_URL;
  const r = checkEnv(env);
  assert.equal(r.ok, false);
  const c = r.checks.find((x) => x.id === 'PAY_ADMIN_OWNER_PEER');
  assert.equal(c.status, 'FAIL');
  assert.match(c.detail, /SEPARATION_PEER_SHARED_URL/);
});

test('Q-771 core: missing pair secret fails', () => {
  const env = base(); delete env.SEPARATION_PORT_SECRET;
  assert.ok(failing(env).includes('PAIR_SECRET'));
  assert.ok(failing(env).includes('PAY_ADMIN_OWNER_PEER'));
});

test('the previous secret alone counts as present (rotation)', () => {
  const env = base(); delete env.SEPARATION_PORT_SECRET; env.SEPARATION_PORT_SECRET_PREVIOUS = SENTINEL;
  assert.deepEqual(failing(env), []);
});

test('explicit pay-admin REMOTE=false wins over global http: no SHARED peer needed for that port', () => {
  const env = base({ SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'false' }); delete env.SEPARATION_PEER_SHARED_URL;
  assert.ok(!failing(env).includes('PAY_ADMIN_OWNER_PEER'));
});

test('explicit pay-admin REMOTE=true under inprocess needs the SHARED peer', () => {
  const env = { KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PEER_PROVIDER_URL: 'x', SEPARATION_PORT_SECRET: 'x', SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true' };
  assert.ok(failing(env).includes('PAY_ADMIN_OWNER_PEER'));
});

test('REMOTE together with SERVE is refused', () => {
  assert.ok(failing(base({ SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true', SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true', SEPARATION_PORT_ALLOWED_CALLERS: 'marketplace' })).includes('PAY_ADMIN_OWNER_REMOTE_SERVE'));
});

test('global http plus SERVE=true makes the port served, so it is not remote (no conflict)', () => {
  const env = base({ SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true', SEPARATION_PORT_ALLOWED_CALLERS: 'marketplace' });
  assert.ok(!failing(env).includes('PAY_ADMIN_OWNER_REMOTE_SERVE'));
});

test('SERVE=true needs a non-empty allow-list without empty entries', () => {
  assert.ok(failing(base({ SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true' })).includes('PAY_ADMIN_OWNER_SERVE_CALLERS'));
  assert.ok(failing(base({ SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true', SEPARATION_PORT_ALLOWED_CALLERS: 'a,,b' })).includes('PAY_ADMIN_OWNER_SERVE_CALLERS'));
  assert.ok(!failing(base({ SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true', SEPARATION_PORT_ALLOWED_CALLERS: 'a,b' })).includes('PAY_ADMIN_OWNER_SERVE_CALLERS'));
});

test('bad flag values fail and are never echoed', () => {
  for (const [k, id] of [['SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE', 'PAY_ADMIN_OWNER_REMOTE_VALUE'], ['SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE', 'PAY_ADMIN_OWNER_SERVE_VALUE'], ['KIORLY_PORT_TRANSPORT', 'TRANSPORT_VALUE']]) {
    const r = checkEnv(base({ [k]: 'maybe-' + SENTINEL }));
    assert.ok(r.checks.some((c) => c.id === id && c.status === 'FAIL'), id);
    assert.ok(!JSON.stringify(r).includes(SENTINEL), 'no value in the report');
  }
});

test('a provider-port REMOTE=false is refused (provider zone is not in this service)', () => {
  assert.ok(PROVIDER_PORTS.includes('booking'));
  assert.ok(failing(base({ SEPARATION_PORT_BOOKING_REMOTE: 'false' })).includes('PROVIDER_PORT_NOT_FALSE'));
  assert.ok(failing(base({ SEPARATION_PORT_OWNER_BOOKING_INTENT_TX_REMOTE: 'false' })).includes('PROVIDER_PORT_NOT_FALSE'));
  assert.ok(!failing(base({ SEPARATION_PORT_BOOKING_REMOTE: 'true' })).includes('PROVIDER_PORT_NOT_FALSE'));
});

test('empty values count as absent', () => {
  assert.ok(failing(base({ SEPARATION_PEER_SHARED_URL: '   ' })).includes('PAY_ADMIN_OWNER_PEER'));
});

test('parseEnvFile: names-only lines count as present, comments skipped, export prefix and quotes handled', () => {
  const m = parseEnvFile('# c\nSEPARATION_PEER_SHARED_URL\nexport KIORLY_PORT_TRANSPORT="http"\nSEPARATION_PORT_SECRET=secretref:/a/b/c\n\n');
  assert.equal(m.get('SEPARATION_PEER_SHARED_URL'), '<present>');
  assert.equal(m.get('KIORLY_PORT_TRANSPORT'), 'http');
  assert.equal(m.get('SEPARATION_PORT_SECRET'), '<present>');
});

test('a bare flag name (no value) cannot be judged and fails', () => {
  const env = parseEnvFile('KIORLY_SERVICE_ROLE=marketplace\nKIORLY_PORT_TRANSPORT\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PORT_SECRET\n');
  assert.ok(failing(Object.fromEntries(env)).includes('TRANSPORT_VALUE'));
});

test('renderTable lists every check with PASS/FAIL and no values', () => {
  const t = renderTable(checkEnv(base({ SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'oops' })));
  assert.match(t, /PASS/); assert.match(t, /FAIL/); assert.match(t, /PAY_ADMIN_OWNER_REMOTE_VALUE/);
  assert.ok(!t.includes(SENTINEL));
});

test('runCli exit codes: 0 pass, 1 fail, 2 usage', () => {
  const dir = mkdtempSync('/tmp/q771-');
  try {
    const good = join(dir, 'good.env'); writeFileSync(good, 'KIORLY_SERVICE_ROLE=marketplace\nKIORLY_PORT_TRANSPORT=http\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PEER_SHARED_URL\nSEPARATION_PORT_SECRET\n');
    const bad = join(dir, 'bad.env'); writeFileSync(bad, 'KIORLY_SERVICE_ROLE=marketplace\nKIORLY_PORT_TRANSPORT=http\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PORT_SECRET\n');
    const out = []; const w = (s) => out.push(s);
    assert.equal(runCli(['--env-file', good], {}, w), 0);
    assert.equal(runCli(['--env-file', bad], {}, w), 1);
    assert.equal(runCli([], {}, w), 2);
    assert.equal(runCli(['--env-file', join(dir, 'missing.env')], {}, w), 2);
    assert.equal(runCli(['--env-file', good, '--process-env'], {}, w), 2);
    assert.equal(runCli(['--process-env'], base(), w), 0);
    assert.equal(runCli(['--process-env', '--json'], base(), w), 0);
    assert.ok(!out.join('\n').includes(SENTINEL));
    const p = spawnSync(process.execPath, [SCRIPT, '--env-file', bad], { encoding: 'utf8' });
    assert.equal(p.status, 1);
    assert.match(p.stdout, /SEPARATION_PEER_SHARED_URL/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
