import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkEnv, parseEnvFile, renderTable, runCli, isEntryPoint, PROVIDER_PORTS, SHARED_PORTS, MARKETPLACE_PORTS, PORT_CALLEES } from './separation-env-check.mjs';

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
  assert.match(t, /RESULT: FAIL \(\d+ check\(s\) would stop the boot\)/); assert.match(t, new RegExp(`RESULT: FAIL \\(${(t.match(/^FAIL/gm) || []).length} check`));
  assert.match(t, /PASS/); assert.match(t, /FAIL/); assert.match(t, /PAY_ADMIN_OWNER_REMOTE_VALUE/);
  assert.ok(!t.includes(SENTINEL));
});

test('runCli exit codes: 0 pass, 1 fail, 2 usage', () => {
  const dir = mkdtempSync(join(tmpdir(), 'q771-'));
  try {
    const good = join(dir, 'good.env'); writeFileSync(good, 'KIORLY_SERVICE_ROLE=marketplace\nKIORLY_PORT_TRANSPORT=http\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PEER_SHARED_URL\nSEPARATION_PORT_SECRET\n');
    const bad = join(dir, 'bad.env'); writeFileSync(bad, 'KIORLY_SERVICE_ROLE=marketplace\nKIORLY_PORT_TRANSPORT=http\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PORT_SECRET\n');
    const out = []; const w = (s) => out.push(s);
    assert.equal(runCli(['--names-file', good], {}, w), 0);
    assert.equal(runCli(['--names-file', bad], {}, w), 1);
    assert.equal(runCli([], {}, w), 2);
    assert.equal(runCli(['--names-file', join(dir, 'missing.env')], {}, w), 2);
    assert.equal(runCli(['--names-file', good, '--process-env'], {}, w), 2);
    assert.equal(runCli(['--process-env'], base(), w), 0);
    assert.equal(runCli(['--process-env', '--json'], base(), w), 0);
    assert.ok(!out.join('\n').includes(SENTINEL));
    const p = spawnSync(process.execPath, [SCRIPT, '--names-file', bad], { encoding: 'utf8' });
    assert.equal(p.status, 1);
    assert.match(p.stdout, /SEPARATION_PEER_SHARED_URL/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- PR 748 review fixes (IR 194/195, kimi): each test below failed red against 529ca4d6 or kills a mutant that survived there ----
const ids = (env) => failing(env);
const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
const withDir = (fn) => { const d = mkdtempSync(join(tmpdir(), 'q771-')); try { return fn(d); } finally { rmSync(d, { recursive: true, force: true }); } };

test('B1: run through a symlinked path still runs the checks and exits 1 on a failing env (never a silent 0)', () => withDir((d) => {
  symlinkSync(fileURLToPath(new URL('.', import.meta.url)), join(d, 'linked-scripts'));
  const viaLink = spawnSync(process.execPath, [join(d, 'linked-scripts', 'separation-env-check.mjs'), '--process-env'], { encoding: 'utf8', env: { PATH: process.env.PATH, KIORLY_PORT_TRANSPORT: 'http' } });
  assert.equal(viaLink.status, 1);
  assert.match(viaLink.stdout, /RESULT: FAIL/);
  const direct = run(['--process-env'], { KIORLY_PORT_TRANSPORT: 'http' });
  assert.equal(direct.status, 1);
}));

test('B1: isEntryPoint resolves symlinks, rejects unknown paths and missing argv1', () => withDir((d) => {
  const url = new URL('./separation-env-check.mjs', import.meta.url).href;
  const link = join(d, 'check.mjs'); symlinkSync(SCRIPT, link);
  assert.equal(isEntryPoint(SCRIPT, url), true);
  assert.equal(isEntryPoint(link, url), true);
  assert.equal(isEntryPoint(join(d, 'nope.mjs'), url), false);
  assert.equal(isEntryPoint(null, url), false);
  assert.equal(isEntryPoint('', url), false);
  assert.equal(isEntryPoint(fileURLToPath(new URL('./separation-env-check.test.mjs', import.meta.url)), url), false);
}));

test('B2: the port table is complete and every remote port needs the peer of ITS callee zone (audit-drain needs the MARKETPLACE peer, like the boot)', () => {
  assert.equal(PORT_CALLEES['audit-drain'], 'MARKETPLACE');
  assert.ok(MARKETPLACE_PORTS.includes('audit-drain') && MARKETPLACE_PORTS.includes('owner-read-marketplace'));
  assert.ok(SHARED_PORTS.includes('owner-read-platform') && SHARED_PORTS.includes('audit-chain-reader'));
  assert.ok(PROVIDER_PORTS.includes('owner-write-provider') && PROVIDER_PORTS.includes('service-handle-provider'));
  const env = base({ SEPARATION_PORT_AUDIT_DRAIN_REMOTE: 'true' });
  assert.ok(ids(env).includes('PEER_MARKETPLACE_URL'));
  assert.deepEqual(ids({ ...env, SEPARATION_PEER_MARKETPLACE_URL: SENTINEL }), []);
  assert.ok(!ids(base()).includes('PEER_MARKETPLACE_URL'), 'marketplace-callee ports stay in process under global http');
  assert.ok(ids(base({ SEPARATION_PORT_OWNER_READ_MARKETPLACE_REMOTE: 'true' })).includes('PEER_MARKETPLACE_URL'));
  assert.ok(!ids(base({ SEPARATION_PORT_AUDIT_DRAIN_REMOTE: 'false' })).includes('PEER_MARKETPLACE_URL'));
});

test('B2: an owner port generated per zone is covered (provider forced remote, platform is SHARED)', () => {
  assert.ok(ids(base({ SEPARATION_PORT_OWNER_READ_PROVIDER_REMOTE: 'false' })).includes('PROVIDER_PORT_NOT_FALSE'));
  const env = base({ SEPARATION_PORT_OWNER_READ_PLATFORM_REMOTE: 'true' }); delete env.SEPARATION_PEER_SHARED_URL;
  assert.ok(ids(env).includes('PEER_SHARED_URL'));
});

test('B2 through the CLI: --names-file and --process-env both fail an audit-drain remote without the MARKETPLACE peer', () => withDir((d) => {
  const f = join(d, 'e.env'); writeFileSync(f, 'KIORLY_PORT_TRANSPORT=http\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PEER_SHARED_URL\nSEPARATION_PORT_SECRET\nSEPARATION_PORT_AUDIT_DRAIN_REMOTE=true\n');
  const a = run(['--names-file', f]); assert.equal(a.status, 1); assert.match(a.stdout, /FAIL\s+PEER_MARKETPLACE_URL/);
  const b = run(['--process-env'], { KIORLY_PORT_TRANSPORT: 'http', SEPARATION_PEER_PROVIDER_URL: SENTINEL, SEPARATION_PEER_SHARED_URL: SENTINEL, SEPARATION_PORT_SECRET: SENTINEL, SEPARATION_PORT_AUDIT_DRAIN_REMOTE: 'true' });
  assert.equal(b.status, 1); assert.match(b.stdout, /FAIL\s+PEER_MARKETPLACE_URL/); assert.ok(!b.stdout.includes(SENTINEL));
  writeFileSync(f, `${readBack(f)}SEPARATION_PEER_MARKETPLACE_URL\n`);
  assert.equal(run(['--names-file', f]).status, 0);
}));
function readBack(f) { return spawnSync('cat', [f], { encoding: 'utf8' }).stdout; }

test('B3: an empty allow-list entry fails visibly through both CLI inputs, without echoing any entry', () => withDir((d) => {
  const f = join(d, 'c.env'); const head = 'KIORLY_PORT_TRANSPORT=http\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PEER_SHARED_URL\nSEPARATION_PORT_SECRET\nSEPARATION_PORT_PAY_ADMIN_OWNER_SERVE=true\n';
  writeFileSync(f, `${head}SEPARATION_PORT_ALLOWED_CALLERS=${SENTINEL},,b\n`);
  const a = run(['--names-file', f]); assert.equal(a.status, 1); assert.match(a.stdout, /FAIL\s+PAY_ADMIN_OWNER_SERVE_CALLERS/); assert.ok(!a.stdout.includes(SENTINEL));
  const e = { KIORLY_PORT_TRANSPORT: 'http', SEPARATION_PEER_PROVIDER_URL: 'x', SEPARATION_PEER_SHARED_URL: 'x', SEPARATION_PORT_SECRET: 'x', SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true' };
  const b = run(['--process-env'], { ...e, SEPARATION_PORT_ALLOWED_CALLERS: `${SENTINEL},,b` }); assert.equal(b.status, 1); assert.match(b.stdout, /FAIL\s+PAY_ADMIN_OWNER_SERVE_CALLERS/); assert.ok(!b.stdout.includes(SENTINEL));
  assert.equal(run(['--process-env'], { ...e, SEPARATION_PORT_ALLOWED_CALLERS: 'a,b' }).status, 0);
  assert.equal(run(['--process-env'], { ...e, SEPARATION_PORT_ALLOWED_CALLERS: '  ' }).status, 1);
  writeFileSync(f, `${head}SEPARATION_PORT_ALLOWED_CALLERS=a, ,b\n`); assert.equal(run(['--names-file', f]).status, 1);
  writeFileSync(f, `${head}SEPARATION_PORT_ALLOWED_CALLERS\n`); assert.equal(run(['--names-file', f]).status, 0, 'a bare name is present and cannot be judged');
}));

test('exit codes: unknown flag, stray token and the node-consumed --env-file name are usage errors (2) or never a pass; missing file is 2 not 9', () => withDir((d) => {
  assert.equal(run(['--process-env', '--bogus']).status, 2);
  assert.equal(run(['--process-env', 'stray']).status, 2);
  assert.equal(run(['--names-file', join(d, 'missing.env')]).status, 2);
  const out = run(['--names-file', join(d, 'missing.env')]).stdout; assert.ok(!out.includes(d), 'the path is not echoed');
  assert.equal(run([]).status, 2);
  assert.match(run([]).stdout, /usage:/);
  for (const a of [['--names-file'], ['--names-file', '--json'], ['--process-env', '--names-file', 'x']]) { const r = run(a); assert.equal(r.status, 2); assert.match(r.stdout, /usage:/, a.join(' ')); }
}));

test('B4 WhatsApp one-cycle rules (assertWaConversationRemote), each rule on its own', () => {
  const WA = 'WA_CONVERSATION_REMOTE', SD = 'SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE', RI = 'SEPARATION_PORT_NOTIFY_RECEIVEINBOUND_REMOTE';
  assert.deepEqual(ids(base({ [WA]: 'true', [SD]: 'true', [RI]: 'true' })), []);
  const noRi = checkEnv(base({ [WA]: 'true', [SD]: 'true' })).checks.find((c) => c.id === 'WA_CONVERSATION_CYCLE');
  assert.equal(noRi.status, 'FAIL'); assert.match(noRi.detail, new RegExp(`${WA}=true needs ${RI}=true`));
  const noSd = checkEnv(base({ [WA]: 'true', [RI]: 'true' })).checks.find((c) => c.id === 'WA_CONVERSATION_CYCLE');
  assert.equal(noSd.status, 'FAIL'); assert.match(noSd.detail, new RegExp(`${WA}=true needs ${SD}=true`)); assert.ok(!noSd.detail.includes(`needs ${RI}`));
  const noWa = checkEnv(base({ [RI]: 'true', [SD]: 'true' })).checks.find((c) => c.id === 'WA_CONVERSATION_CYCLE');
  assert.equal(noWa.status, 'FAIL'); assert.match(noWa.detail, new RegExp(`${RI}=true needs ${WA}=true`));
  assert.deepEqual(ids(base({ [SD]: 'true' })), [], 'sendDirect alone stays valid');
  assert.deepEqual(ids(base({ [WA]: 'false', [RI]: 'false' })), []);
});

test('B4 operation flags: bad values fail for each of the four flags, never echoed; true/false/unset pass', () => {
  for (const n of ['WA_CONVERSATION_REMOTE', 'SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE', 'SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE', 'SEPARATION_PORT_NOTIFY_RECEIVEINBOUND_REMOTE']) {
    const r = checkEnv(base({ [n]: `x-${SENTINEL}` }));
    const c = r.checks.find((x) => x.id === 'OP_FLAG_VALUES');
    assert.equal(c.status, 'FAIL', n); assert.match(c.detail, new RegExp(n)); assert.ok(!JSON.stringify(r).includes(SENTINEL));
    assert.ok(!ids(base({ [n]: 'false' })).includes('OP_FLAG_VALUES'));
  }
});

test('B4 a remote notify op makes the notify port remote and needs the SHARED peer, even under in-process transport', () => {
  const env = { KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PEER_PROVIDER_URL: 'x', SEPARATION_PORT_SECRET: 'x', SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE: 'true' };
  const c = checkEnv(env).checks.find((x) => x.id === 'PEER_SHARED_URL');
  assert.equal(c.status, 'FAIL'); assert.match(c.detail, /notify/);
  assert.ok(!ids({ ...env, SEPARATION_PEER_SHARED_URL: 'x' }).includes('PEER_SHARED_URL'));
});

test('B4 per-port shared flags: REMOTE=true needs the SHARED peer, REMOTE=false or SERVE=true removes the need, odd values fail without echo', () => {
  const noShared = (extra, tr = 'inprocess') => { const e = base({ KIORLY_PORT_TRANSPORT: tr, ...extra }); delete e.SEPARATION_PEER_SHARED_URL; return e; };
  assert.ok(ids(noShared({ SEPARATION_PORT_PAY_REMOTE: 'true' })).includes('PEER_SHARED_URL'));
  assert.ok(!ids(noShared({})).includes('PEER_SHARED_URL'), 'inprocess and no flags: no shared peer');
  assert.ok(ids(noShared({})) .includes('PEER_SHARED_URL') === false);
  assert.ok(ids(noShared({}, 'http')).includes('PEER_SHARED_URL'), 'global http: every unflagged shared port is remote');
  const allFalse = Object.fromEntries(SHARED_PORTS.map((p) => [`SEPARATION_PORT_${p.toUpperCase().replace(/-/g, '_')}_REMOTE`, 'false']));
  assert.ok(!ids(noShared(allFalse, 'http')).includes('PEER_SHARED_URL'), 'every shared port flagged false');
  const oneLeft = { ...allFalse }; delete oneLeft.SEPARATION_PORT_COMMS_OWNER_REMOTE;
  assert.ok(ids(noShared(oneLeft, 'http')).includes('PEER_SHARED_URL'), 'a single unflagged shared port is still remote under http');
  const served = Object.fromEntries(SHARED_PORTS.filter((p) => p !== 'pay-admin-owner').map((p) => [`SEPARATION_PORT_${p.toUpperCase().replace(/-/g, '_')}_SERVE`, 'true']));
  assert.ok(!ids(noShared({ ...served, SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true', SEPARATION_PORT_ALLOWED_CALLERS: 'a' }, 'http')).includes('PEER_SHARED_URL'), 'served shared ports are not remote');
  const odd = checkEnv(base({ SEPARATION_PORT_PAY_REMOTE: `maybe-${SENTINEL}` }));
  assert.equal(odd.checks.find((c) => c.id === 'PORT_FLAG_VALUES').status, 'FAIL'); assert.ok(!JSON.stringify(odd).includes(SENTINEL));
  assert.equal(checkEnv(base({ SEPARATION_PORT_BOOKING_SERVE: 'nope' })).checks.find((c) => c.id === 'PORT_FLAG_VALUES').status, 'FAIL');
  assert.equal(checkEnv(base()).checks.find((c) => c.id === 'PORT_FLAG_VALUES').status, 'PASS');
});

test('shared peer is judged on its own, independent of the pay-admin port (pay-admin local, another shared port remote)', () => {
  const e = base({ SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'false' }); delete e.SEPARATION_PEER_SHARED_URL;
  const f = ids(e); assert.ok(f.includes('PEER_SHARED_URL')); assert.ok(!f.includes('PAY_ADMIN_OWNER_PEER'));
});

test('parseEnvFile skips comments and non-name lines, keeps flags, reduces the allow-list to its shape', () => {
  const m = parseEnvFile('# SEPARATION_PEER_SHARED_URL\n  # KIORLY_PORT_TRANSPORT=http\nlower=case\nSEPARATION_PORT_ALLOWED_CALLERS=abc,,d\nKIORLY_PORT_TRANSPORT=inprocess');
  assert.equal(m.has('SEPARATION_PEER_SHARED_URL'), false); assert.equal(m.get('KIORLY_PORT_TRANSPORT'), 'inprocess'); assert.equal(m.has('lower'), false);
  assert.equal(m.get('SEPARATION_PORT_ALLOWED_CALLERS'), 'x,,x');
});

test('--json prints parseable JSON with the same verdict, and the table form is not JSON', () => {
  const out = []; const w = (s) => out.push(s);
  assert.equal(runCli(['--process-env', '--json'], base(), w), 0);
  const j = JSON.parse(out[0]); assert.equal(j.ok, true); assert.ok(Array.isArray(j.checks));
  const bad = base(); delete bad.SEPARATION_PORT_SECRET; out.length = 0;
  assert.equal(runCli(['--process-env', '--json'], bad, w), 1); assert.equal(JSON.parse(out[0]).ok, false);
  out.length = 0; runCli(['--process-env'], base(), w); assert.throws(() => JSON.parse(out[0]));
});

test('--process-env reduces every non-flag value to presence and ignores names outside the separation set', () => {
  const out = []; const w = (s) => out.push(s);
  runCli(['--process-env', '--json'], { ...base(), UNRELATED_SECRET: SENTINEL, SEPARATION_PEER_SHARED_URL: '   ' }, w);
  assert.ok(!out.join('').includes(SENTINEL));
  assert.equal(JSON.parse(out[0]).checks.find((c) => c.id === 'PAY_ADMIN_OWNER_PEER').status, 'FAIL', 'a blank value counts as absent');
});
