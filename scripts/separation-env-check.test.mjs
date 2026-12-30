import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkEnv, parseEnvFile, renderTable, runCli, isEntryPoint, reduceProcessEnv, PROVIDER_PORTS, SHARED_PORTS, MARKETPLACE_PORTS, PORT_CALLEES } from './separation-env-check.mjs';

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

// ---- PR 754 review round 2 (IR 220/221): D1 stdin entry, plus the survivors of an independent full-logic mutation run. Each test below failed red before the fix or kills a named mutant. ----
const SCRIPT_TEXT = readFileSync(SCRIPT, 'utf8');
/** Pipe the script through stdin the way `ssh host node - --process-env < script` does. */
const viaStdin = (args, env = {}, extraNodeArgs = [], input = SCRIPT_TEXT) => spawnSync(process.execPath, [...extraNodeArgs, '-', ...args], { input, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
const FAILING = { KIORLY_PORT_TRANSPORT: 'http' }; // no provider peer, no secret
const PASSING = { KIORLY_PORT_TRANSPORT: 'http', SEPARATION_PEER_PROVIDER_URL: 'x', SEPARATION_PEER_SHARED_URL: 'x', SEPARATION_PORT_SECRET: 'x' };

test('D1: the script piped through stdin runs the checks (a failing env exits 1, never a silent 0), with and without --input-type=module', () => {
  for (const nodeArgs of [[], ['--input-type=module']]) {
    const bad = viaStdin(['--process-env'], FAILING, nodeArgs);
    assert.equal(bad.status, 1, `stdin ${nodeArgs.join(' ')}`); assert.match(bad.stdout, /RESULT: FAIL/); assert.match(bad.stdout, /FAIL\s+PEER_PROVIDER_URL/);
    const good = viaStdin(['--process-env'], PASSING, nodeArgs);
    assert.equal(good.status, 0); assert.match(good.stdout, /RESULT: PASS/);
  }
  const json = viaStdin(['--process-env', '--json'], FAILING); assert.equal(json.status, 1); assert.equal(JSON.parse(json.stdout).ok, false);
});

test('D1: the stdin path keeps the full exit-code contract (no args, unknown flag, stray token, --process-env with a file, --names-file read through stdin, missing file)', () => withDir((d) => {
  for (const a of [[], ['--bogus'], ['--process-env', 'stray'], ['--process-env', '--names-file', join(d, 'x')], ['--names-file'], ['--names-file', join(d, 'missing.env')]]) {
    const r = viaStdin(a); assert.equal(r.status, 2, a.join(' ')); assert.ok(r.stdout.length > 0, 'a usage or read message is printed');
  }
  const f = join(d, 'bad.env'); writeFileSync(f, 'KIORLY_PORT_TRANSPORT=http\n');
  const r = viaStdin(['--names-file', f]); assert.equal(r.status, 1); assert.match(r.stdout, /RESULT: FAIL/);
}));

test('D1: every exit 0 of the script is preceded by its RESULT: PASS line; a silent exit 0 is never this script (empty stdin runs nothing, and a script that imports the module does not start the CLI)', () => withDir((d) => {
  const ok = run(['--process-env'], PASSING); assert.equal(ok.status, 0); assert.match(ok.stdout, /^RESULT: PASS|\nRESULT: PASS/);
  // Node itself runs an empty stdin program and exits 0 with no output: that is not a check, and the header says only a RESULT line proves one.
  const empty = viaStdin(['--process-env'], FAILING, [], ''); assert.equal(empty.stdout, '');
  const importer = `import { runCli } from ${JSON.stringify(new URL('./separation-env-check.mjs', import.meta.url).href)}; console.log(typeof runCli);`;
  const imp = viaStdin(['--process-env'], FAILING, ['--input-type=module'], importer); assert.equal(imp.status, 0); assert.equal(imp.stdout.trim(), 'function', 'an importer from stdin is not the CLI: no table, no exit');
  // eval does not forward the script arguments to argv the way a file does: it must fail closed (usage, 2), never pass silently
  const ev = spawnSync(process.execPath, ['--input-type=module', '-e', SCRIPT_TEXT, '--', '--process-env'], { encoding: 'utf8', env: { PATH: process.env.PATH, ...FAILING } });
  assert.notEqual(ev.status, 0); assert.match(ev.stdout, /usage:|RESULT: FAIL/);
}));

test('D1: isEntryPoint is true when the module itself came from stdin or eval (no real file), whatever argv[1] is; false for an importer', () => withDir((d) => {
  const real = new URL('./separation-env-check.mjs', import.meta.url).href;
  for (const stdinUrl of ['file:///work/[stdin]', 'file:///work/[eval]', 'file:///work/[eval1]', 'file:///work/[eval12]', 'data:text/javascript,0']) {
    for (const a1 of ['-', undefined, null, '', ' ', join(d, 'nope.mjs'), SCRIPT, d]) assert.equal(isEntryPoint(a1, stdinUrl), true, `${stdinUrl} argv1=${String(a1)}`);
  }
  assert.equal(isEntryPoint('-', real), false, 'a real-file module with argv1 "-" is imported by a stdin program');
  assert.equal(isEntryPoint(undefined, real), false);
  assert.equal(isEntryPoint(d, real), false, 'a directory is not the script');
  assert.equal(isEntryPoint(SCRIPT, real), true);
  assert.equal(isEntryPoint(join(d, '[stdin]'), real), false, 'a file named [stdin] as argv1 does not make a real module the entry');
  assert.equal(isEntryPoint('-', 'file:///work/pre[stdin]'), false, 'the stdin name must be the whole file name (start)');
  assert.equal(isEntryPoint('-', 'file:///work/[stdin]post'), false, 'the stdin name must be the whole file name (end)');
  assert.equal(isEntryPoint('-', 'file:///work/x[eval3]'), false);
  const lnk = join(d, 'module-link.mjs'); symlinkSync(SCRIPT, lnk);
  assert.equal(isEntryPoint(SCRIPT, pathToFileHrefOf(lnk)), true, 'a module URL that is a symlink to the script is the script');
  const eagerName = join(d, '[stdin]'); writeFileSync(eagerName, '');
  assert.equal(isEntryPoint('-', pathToFileHrefOf(eagerName)), true, 'a real file literally named [stdin] still counts as stdin-like (fail closed)');
}));
function pathToFileHrefOf(p) { return new URL(`file://${p.split('/').map(encodeURIComponent).join('/')}`).href; }

test('G1 (false-PASS class): an empty-valued name is absent in a names file, plain, quoted, single-quoted, padded', () => {
  const head = 'KIORLY_PORT_TRANSPORT=http\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PEER_SHARED_URL\nSEPARATION_PORT_SECRET\n';
  const bad = (name, val) => { const t = head.split('\n').filter((l) => l !== name).join('\n'); return failing(Object.fromEntries(parseEnvFile(`${t}\n${name}=${val}\n`))); };
  for (const val of ['', '   ', '""', "''", '  ""', "  ''", '" "', "' '", '"  "']) {
    assert.ok(bad('SEPARATION_PEER_SHARED_URL', val).includes('PEER_SHARED_URL'), `shared peer = ${JSON.stringify(val)}`);
    assert.ok(bad('SEPARATION_PORT_SECRET', val).includes('PAIR_SECRET'), `secret = ${JSON.stringify(val)}`);
    assert.ok(bad('SEPARATION_PEER_PROVIDER_URL', val).includes('PEER_PROVIDER_URL'), `provider peer = ${JSON.stringify(val)}`);
  }
  assert.equal(parseEnvFile('SEPARATION_PEER_SHARED_URL=x').get('SEPARATION_PEER_SHARED_URL'), '<present>');
});

test('G1 through the CLI: an empty peer or secret value in a names file exits 1', () => withDir((d) => {
  const f = join(d, 'e.env');
  for (const [name, id] of [['SEPARATION_PEER_PROVIDER_URL', 'PEER_PROVIDER_URL'], ['SEPARATION_PEER_SHARED_URL', 'PEER_SHARED_URL'], ['SEPARATION_PORT_SECRET', 'PAIR_SECRET']]) {
    const lines = ['KIORLY_PORT_TRANSPORT=http', 'SEPARATION_PEER_PROVIDER_URL', 'SEPARATION_PEER_SHARED_URL', 'SEPARATION_PORT_SECRET'].map((l) => (l === name ? `${name}=` : l));
    writeFileSync(f, `${lines.join('\n')}\n`); const r = run(['--names-file', f]); assert.equal(r.status, 1, name); assert.match(r.stdout, new RegExp(`FAIL\\s+${id}`));
    const pe = run(['--process-env'], { ...PASSING, [name]: '' }); assert.equal(pe.status, 1, `process-env ${name}`);
  }
}));

test('G2 (false-PASS class): the WhatsApp cycle and the notify op flags are judged through BOTH CLI inputs', () => withDir((d) => {
  const f = join(d, 'w.env'); const head = ['KIORLY_PORT_TRANSPORT=http', 'SEPARATION_PEER_PROVIDER_URL', 'SEPARATION_PEER_SHARED_URL', 'SEPARATION_PORT_SECRET'];
  const names = (...extra) => { writeFileSync(f, `${[...head, ...extra].join('\n')}\n`); return run(['--names-file', f]); };
  const proc = (extra) => run(['--process-env'], { ...PASSING, ...extra });
  const WA = 'WA_CONVERSATION_REMOTE', SD = 'SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE', SS = 'SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE', RI = 'SEPARATION_PORT_NOTIFY_RECEIVEINBOUND_REMOTE';
  // WA alone, and WA with only one of its partners: FAIL on the cycle, in both modes
  for (const [pairs, label] of [[[WA], 'WA alone'], [[WA, SD], 'WA+SD'], [[WA, RI], 'WA+RI'], [[RI, SD], 'RI+SD without WA'], [[RI], 'RI alone']]) {
    const a = names(...pairs.map((n) => `${n}=true`)); assert.equal(a.status, 1, `names ${label}`); assert.match(a.stdout, /FAIL\s+WA_CONVERSATION_CYCLE/, `names ${label}`);
    const b = proc(Object.fromEntries(pairs.map((n) => [n, 'true']))); assert.equal(b.status, 1, `process ${label}`); assert.match(b.stdout, /FAIL\s+WA_CONVERSATION_CYCLE/, `process ${label}`);
  }
  // the complete cycle passes in both modes; so do the single notify ops that do not need it
  const cycle = [WA, SD, RI];
  assert.equal(names(...cycle.map((n) => `${n}=true`)).status, 0); assert.equal(proc(Object.fromEntries(cycle.map((n) => [n, 'true']))).status, 0);
  assert.equal(names(`${SD}=true`).status, 0); assert.equal(proc({ [SD]: 'true' }).status, 0); assert.equal(names(`${SS}=true`).status, 0); assert.equal(proc({ [SS]: 'true' }).status, 0);
  // an odd value of each of the four flags is reported (not read as <present>) through both modes, and a flag value is read, not just seen
  for (const n of [WA, SD, SS, RI]) {
    assert.match(names(`${n}=maybe`).stdout, new RegExp(`FAIL\\s+OP_FLAG_VALUES\\s+${n}`), `names odd ${n}`); assert.match(proc({ [n]: 'maybe' }).stdout, new RegExp(`FAIL\\s+OP_FLAG_VALUES\\s+${n}`), `process odd ${n}`);
    assert.match(names(`${n}`).stdout, new RegExp(`FAIL\\s+OP_FLAG_VALUES\\s+${n}`), `names bare ${n}`);
  }
  // a notify op alone needs the SHARED peer in both modes even under in-process transport
  const noShared = { KIORLY_PORT_TRANSPORT: 'inprocess', SEPARATION_PEER_PROVIDER_URL: 'x', SEPARATION_PORT_SECRET: 'x', [SS]: 'true' };
  assert.match(run(['--process-env'], noShared).stdout, /FAIL\s+PEER_SHARED_URL/);
  writeFileSync(f, `KIORLY_PORT_TRANSPORT=inprocess\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PORT_SECRET\n${SS}=true\n`); assert.match(run(['--names-file', f]).stdout, /FAIL\s+PEER_SHARED_URL/);
}));

test('G3 transport: unset and inprocess PASS with only the provider peer and the secret (names file and process env), http needs the shared peer, junk fails', () => withDir((d) => {
  const f = join(d, 't.env'); const mk = (t) => { writeFileSync(f, `${t === undefined ? '' : `KIORLY_PORT_TRANSPORT=${t}\n`}SEPARATION_PEER_PROVIDER_URL\nSEPARATION_PORT_SECRET\n`); return run(['--names-file', f]); };
  assert.equal(mk(undefined).status, 0); assert.equal(mk('inprocess').status, 0); assert.equal(mk('').status, 0, 'an empty value is unset');
  assert.equal(mk('http').status, 1); assert.equal(mk('grpc').status, 1); assert.match(mk('grpc').stdout, /FAIL\s+TRANSPORT_VALUE/);
  const base2 = { SEPARATION_PEER_PROVIDER_URL: 'x', SEPARATION_PORT_SECRET: 'x' };
  assert.equal(run(['--process-env'], base2).status, 0); assert.equal(run(['--process-env'], { ...base2, KIORLY_PORT_TRANSPORT: 'inprocess' }).status, 0);
  assert.equal(run(['--process-env'], { ...base2, KIORLY_PORT_TRANSPORT: 'http' }).status, 1);
  assert.deepEqual(failing({ ...base2, KIORLY_PORT_TRANSPORT: 'inprocess' }), []); assert.deepEqual(failing(base2), []);
}));

test('G4 values are read the way the boot reads them: trimmed and case-insensitive (TRUE, " true ", HTTP, Inprocess)', () => {
  assert.ok(failing({ ...base(), KIORLY_PORT_TRANSPORT: 'HTTP', SEPARATION_PEER_SHARED_URL: '' }).includes('PEER_SHARED_URL'), 'HTTP is http');
  assert.ok(failing({ ...base(), KIORLY_PORT_TRANSPORT: ' http ', SEPARATION_PEER_SHARED_URL: '' }).includes('PEER_SHARED_URL'));
  assert.deepEqual(failing({ ...base(), KIORLY_PORT_TRANSPORT: 'Inprocess' }), []); assert.deepEqual(failing({ ...base(), KIORLY_PORT_TRANSPORT: '  INPROCESS  ' }), []);
  assert.ok(failing(base({ SEPARATION_PORT_BOOKING_REMOTE: ' FALSE ' })).includes('PROVIDER_PORT_NOT_FALSE'));
  assert.ok(failing(base({ SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'TRUE', SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: ' True ', SEPARATION_PORT_ALLOWED_CALLERS: 'a' })).includes('PAY_ADMIN_OWNER_REMOTE_SERVE'));
  assert.deepEqual(failing(base({ SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: ' False ', SEPARATION_PEER_SHARED_URL: 'x', SEPARATION_PORT_PAY_REMOTE: 'FALSE', SEPARATION_PORT_OWNER_READ_PLATFORM_REMOTE: ' false' })), []);
  const wa = checkEnv(base({ WA_CONVERSATION_REMOTE: ' TRUE ', SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'True', SEPARATION_PORT_NOTIFY_RECEIVEINBOUND_REMOTE: ' true' }));
  assert.equal(wa.ok, true);
  assert.equal(checkEnv(base({ WA_CONVERSATION_REMOTE: 'TRUE' })).checks.find((c) => c.id === 'WA_CONVERSATION_CYCLE').status, 'FAIL');
});

test('G4 through a names file: padded, quoted, spaced-around-equals and indented-export lines parse like the boot reads them', () => {
  const m = parseEnvFile('KIORLY_PORT_TRANSPORT = http\nexport   SEPARATION_PORT_SECRET\n  export SEPARATION_PEER_PROVIDER_URL=abc\nSEPARATION_PEER_SHARED_URL=  "v"\nWA_CONVERSATION_REMOTE=\'true\'\nSEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE=" true "\n');
  assert.equal(m.get('KIORLY_PORT_TRANSPORT'), 'http'); assert.equal(m.get('SEPARATION_PORT_SECRET'), '<present>'); assert.equal(m.get('SEPARATION_PEER_PROVIDER_URL'), '<present>');
  assert.equal(m.get('SEPARATION_PEER_SHARED_URL'), '<present>'); assert.equal(m.get('WA_CONVERSATION_REMOTE'), 'true'); assert.equal(m.get('SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE'), 'true');
  assert.deepEqual(failing({ ...Object.fromEntries(m), KIORLY_PORT_TRANSPORT: 'http' }).filter((i) => i === 'PEER_PROVIDER_URL' || i === 'PAIR_SECRET' || i === 'PEER_SHARED_URL'), []);
  assert.equal(parseEnvFile('X=1\r\nSEPARATION_PEER_SHARED_URL=a\r\n').get('SEPARATION_PEER_SHARED_URL'), '<present>');
});

test('G5 per-port zone pin: every port of the table has its zone, and the zone decides which setting is refused or needed', () => {
  const ZONES = {
    PROVIDER: ['booking', 'provider-directory', 'owner-read-provider', 'owner-write-provider', 'service-handle-provider', 'owner-booking-event-reads', 'owner-booking-intent-reads', 'owner-booking-intent-tx', 'owner-provider-directory-reads', 'owner-provider-index-writes'],
    SHARED: ['patient-identity', 'pay', 'pay-owner', 'pay-admin-owner', 'comms-owner', 'jit-grant-owner', 'product-key-owner', 'audit-chain-reader', 'notify', 'owner-read-platform'],
    MARKETPLACE: ['audit-drain', 'owner-read-marketplace', 'owner-write-marketplace', 'service-handle-marketplace'],
  };
  const expected = Object.fromEntries(Object.entries(ZONES).flatMap(([z, ps]) => ps.map((p) => [p, z])));
  assert.deepEqual({ ...PORT_CALLEES }, expected, 'the table is exactly the pinned PORT_DEFS callee set (24 ports)'); assert.equal(Object.keys(expected).length, 24);
  assert.deepEqual([...PROVIDER_PORTS].sort(), [...ZONES.PROVIDER].sort()); assert.deepEqual([...SHARED_PORTS].sort(), [...ZONES.SHARED].sort()); assert.deepEqual([...MARKETPLACE_PORTS].sort(), [...ZONES.MARKETPLACE].sort());
  const key = (p, s) => `SEPARATION_PORT_${p.toUpperCase().replace(/-/g, '_')}_${s}`;
  const inprocess = (extra) => ({ KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PEER_PROVIDER_URL: 'x', SEPARATION_PORT_SECRET: 'x', ...extra }); // no SHARED, no MARKETPLACE peer
  for (const p of ZONES.PROVIDER) {
    assert.ok(failing(inprocess({ [key(p, 'REMOTE')]: 'false' })).includes('PROVIDER_PORT_NOT_FALSE'), `${p} REMOTE=false is refused`);
    assert.deepEqual(failing(inprocess({ [key(p, 'REMOTE')]: 'true' })), [], `${p} REMOTE=true needs only the provider peer`);
    assert.deepEqual(failing(inprocess({ KIORLY_PORT_TRANSPORT: 'http', SEPARATION_PEER_SHARED_URL: 'x', [key(p, 'SERVE')]: 'true' })), [], `${p}: always remote, served flag changes nothing here`);
  }
  for (const p of ZONES.SHARED) {
    const f = failing(inprocess({ [key(p, 'REMOTE')]: 'true', ...(p === 'pay-admin-owner' ? {} : {}) }));
    assert.ok(f.includes(p === 'pay-admin-owner' ? 'PAY_ADMIN_OWNER_PEER' : 'PEER_SHARED_URL'), `${p} REMOTE=true needs the SHARED peer`);
    assert.ok(!f.includes('PEER_MARKETPLACE_URL') && !f.includes('PROVIDER_PORT_NOT_FALSE'), `${p} is not a marketplace or provider port`);
    assert.ok(!failing(inprocess({ [key(p, 'REMOTE')]: 'false' })).includes('PROVIDER_PORT_NOT_FALSE'), `${p} REMOTE=false is allowed`);
    assert.ok(!failing(inprocess({ [key(p, 'REMOTE')]: 'false' })).includes('PEER_SHARED_URL'));
  }
  for (const p of ZONES.MARKETPLACE) {
    const f = failing(inprocess({ [key(p, 'REMOTE')]: 'true' }));
    assert.deepEqual(f, ['PEER_MARKETPLACE_URL'], `${p} REMOTE=true needs exactly the MARKETPLACE peer`);
    assert.deepEqual(failing(inprocess({ KIORLY_PORT_TRANSPORT: 'http', SEPARATION_PEER_SHARED_URL: 'x', [key(p, 'REMOTE')]: 'false' })), [], `${p} stays in process`);
    assert.ok(!failing(inprocess({ [key(p, 'REMOTE')]: 'false' })).includes('PROVIDER_PORT_NOT_FALSE'));
  }
  // global http: every unflagged SHARED port is remote (needs the shared peer), no MARKETPLACE port is, and each SHARED port alone is enough to need the peer
  for (const p of ZONES.SHARED.filter((x) => x !== 'pay-admin-owner')) {
    const all = Object.fromEntries(ZONES.SHARED.map((q) => [key(q, 'REMOTE'), q === p ? 'true' : 'false']));
    assert.ok(failing(inprocess({ ...all })).includes('PEER_SHARED_URL'), `only ${p} remote still needs the shared peer`);
    const served = Object.fromEntries(ZONES.SHARED.map((q) => [key(q, 'SERVE'), q === p ? 'false' : 'true']));
    assert.ok(failing(inprocess({ KIORLY_PORT_TRANSPORT: 'http', ...served, SEPARATION_PORT_ALLOWED_CALLERS: 'a' })).includes('PEER_SHARED_URL'), `under http only unserved ${p} remains remote`);
  }
});

test('G6 a REMOTE=false on a shared or marketplace port is not reported as a provider-zone refusal', () => {
  assert.deepEqual(failing(base({ SEPARATION_PORT_PAY_REMOTE: 'false', SEPARATION_PORT_AUDIT_DRAIN_REMOTE: 'false', SEPARATION_PORT_NOTIFY_REMOTE: 'false' })), []);
  const c = checkEnv(base({ SEPARATION_PORT_PAY_REMOTE: 'false' })).checks.find((x) => x.id === 'PROVIDER_PORT_NOT_FALSE'); assert.equal(c.status, 'PASS');
});

test('G7 the allow-list is judged by shape even for a direct checkEnv call (blank entries, spaces)', () => {
  const serve = { SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true' };
  for (const v of ['a, ,b', ' ,a', 'a,  ', '  ', ',', '']) assert.ok(failing(base({ ...serve, SEPARATION_PORT_ALLOWED_CALLERS: v })).includes('PAY_ADMIN_OWNER_SERVE_CALLERS'), JSON.stringify(v));
  for (const v of ['a', ' a ', 'a,b', 'a, b']) assert.ok(!failing(base({ ...serve, SEPARATION_PORT_ALLOWED_CALLERS: v })).includes('PAY_ADMIN_OWNER_SERVE_CALLERS'), JSON.stringify(v));
});

test('G8 reduceProcessEnv keeps only the separation names, no raw value of a non-flag name and the allow-list as its shape', () => {
  const r = reduceProcessEnv({ SEPARATION_PEER_SHARED_URL: `https://${SENTINEL}`, SEPARATION_PORT_SECRET: SENTINEL, SEPARATION_PORT_SECRET_PREVIOUS: '  ', SEPARATION_PORT_ALLOWED_CALLERS: `${SENTINEL},, b`, KIORLY_PORT_TRANSPORT: 'http', WA_CONVERSATION_REMOTE: 'true', SEPARATION_PORT_PAY_REMOTE: 'false',
    KIORLY_PORT_TRANSPORT_X: 'x', WA_CONVERSATION_REMOTE_X: 'x', XSEPARATION_PEER_SHARED_URL: 'x', OTHER: SENTINEL, PATH: '/bin' });
  assert.deepEqual(r, { SEPARATION_PEER_SHARED_URL: '<present>', SEPARATION_PORT_SECRET: '<present>', SEPARATION_PORT_SECRET_PREVIOUS: '', SEPARATION_PORT_ALLOWED_CALLERS: 'x,,x', KIORLY_PORT_TRANSPORT: 'http', WA_CONVERSATION_REMOTE: 'true', SEPARATION_PORT_PAY_REMOTE: 'false' });
  assert.ok(!JSON.stringify(r).includes(SENTINEL));
  assert.deepEqual(reduceProcessEnv({ SEPARATION_PEER_SHARED_URL: undefined, SEPARATION_PORT_SECRET: null }), { SEPARATION_PEER_SHARED_URL: '', SEPARATION_PORT_SECRET: '' });
});

test('G9 the report text: exact table layout, fail count, no duplicate port names, exact JSON form', () => {
  const rep = { ok: false, checks: [{ id: 'AB', status: 'PASS', detail: 'fine' }, { id: 'LONGER_ID', status: 'FAIL', detail: 'broken' }] };
  assert.equal(renderTable(rep), ['STAT  CHECK      DETAIL', 'PASS  AB         fine', 'FAIL  LONGER_ID  broken', '', 'RESULT: FAIL (1 check(s) would stop the boot)'].join('\n'));
  assert.match(renderTable({ ok: true, checks: [{ id: 'AB', status: 'PASS', detail: 'fine' }] }), /^STAT {2}CHECK {2}DETAIL\nPASS {2}AB {5}fine\n\nRESULT: PASS \(/);
  const d = checkEnv(base({ SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE: 'true' })).checks.find((c) => c.id === 'PEER_SHARED_URL').detail;
  assert.equal((d.match(/notify/g) || []).length, 1, 'notify is listed once when it is remote by transport and by an op flag');
  const out = []; runCli(['--process-env', '--json'], PASSING, (s) => out.push(s));
  assert.equal(out[0], JSON.stringify(checkEnv(reduceProcessEnv(PASSING)), null, 2));
});

test('G10 usage errors: tokens AFTER the --names-file value are checked too, and the file value cannot be a flag', () => withDir((d) => {
  const f = join(d, 'ok.env'); writeFileSync(f, 'KIORLY_PORT_TRANSPORT=inprocess\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PORT_SECRET\n');
  assert.equal(run(['--names-file', f]).status, 0);
  assert.equal(run(['--names-file', f, 'stray']).status, 2); assert.equal(run(['--names-file', f, '--bogus']).status, 2); assert.equal(run(['stray', '--names-file', f]).status, 2); assert.equal(run(['--names-file', f, f]).status, 2);
  assert.equal(run(['--names-file', f, '--json']).status, 0);
  assert.equal(run(['--json']).status, 2); assert.equal(run(['--names-file', '--process-env']).status, 2); assert.equal(run(['--names-file', '']).status, 2);
}));

// ---- PR 754 round 2 (IR 228/229): tests for the four false-PASS mutants that survived e0a12ed1 and for the other consequential survivors of an independent mutant run ----
/** Run both CLI inputs in process (names file from the same entries, and the process environment) and return the failing check ids and the exit code of each. Values are written as `NAME=value`. */
const bothInputs = (entries, extraArgs = []) => withDir((d) => {
  const f = join(d, 'names.env'); writeFileSync(f, Object.entries(entries).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  const one = (argv, penv) => { const out = []; const code = runCli([...argv, '--json'], penv, (s) => out.push(s)); let fails = []; try { fails = JSON.parse(out[0]).checks.filter((c) => c.status === 'FAIL').map((c) => c.id); } catch { fails = ['UNPARSEABLE']; } return { code, fails, text: out.join('\n') }; };
  return { names: one(['--names-file', f, ...extraArgs], {}), proc: one(['--process-env', ...extraArgs], entries) };
});
/** Same entries judged through the two inputs: assert the same failing set on both and return it. */
const failsBoth = (entries) => { const r = bothInputs(entries); assert.deepEqual(r.names.fails, r.proc.fails, 'names file and process env judge the same entries the same way'); assert.equal(r.names.code, r.proc.code); return r.names.fails; };
const MINIMAL = { KIORLY_PORT_TRANSPORT: 'inprocess', SEPARATION_PEER_PROVIDER_URL: 'x', SEPARATION_PORT_SECRET: 'x' };
const portName = (p, s) => `SEPARATION_PORT_${p.toUpperCase().replace(/-/g, '_')}_${s}`;
const PEER_OF = { PROVIDER: 'SEPARATION_PEER_PROVIDER_URL', SHARED: 'SEPARATION_PEER_SHARED_URL', MARKETPLACE: 'SEPARATION_PEER_MARKETPLACE_URL' };
const PEER_CHECK_OF = { PROVIDER: 'PEER_PROVIDER_URL', SHARED: 'PEER_SHARED_URL', MARKETPLACE: 'PEER_MARKETPLACE_URL' };

test('R1 false-PASS: a names file with no secret line FAILs (the secret is never pre-seeded), and the previous secret alone is enough', () => withDir((d) => {
  const noSecret = join(d, 'no-secret.env'); writeFileSync(noSecret, 'KIORLY_PORT_TRANSPORT=inprocess\nSEPARATION_PEER_PROVIDER_URL\n');
  const out = []; assert.equal(runCli(['--names-file', noSecret, '--json'], {}, (s) => out.push(s)), 1);
  assert.deepEqual(JSON.parse(out[0]).checks.filter((c) => c.status === 'FAIL').map((c) => c.id), ['PAIR_SECRET']);
  assert.equal(run(['--names-file', noSecret]).status, 1);
  assert.ok(!parseEnvFile('').has('SEPARATION_PORT_SECRET') && parseEnvFile('').size === 0, 'an empty names file parses to nothing');
  assert.deepEqual(failsBoth({ KIORLY_PORT_TRANSPORT: 'inprocess', SEPARATION_PEER_PROVIDER_URL: 'x' }), ['PAIR_SECRET']);
  assert.deepEqual(failsBoth({ ...MINIMAL, SEPARATION_PORT_SECRET: '' }), ['PAIR_SECRET'], 'an empty secret is absent');
  assert.deepEqual(failsBoth({ ...MINIMAL }), []);
}));

test('R2 false-PASS: a value that contains "=" keeps the name before the FIRST "=": flag values with "=" are invalid, other values with "=" are still present', () => {
  assert.deepEqual([...parseEnvFile('KIORLY_PORT_TRANSPORT=x=http\nSEPARATION_PEER_SHARED_URL=https://h/?a=b=c\nSEPARATION_PORT_ALLOWED_CALLERS=a=b,c\n')], [['KIORLY_PORT_TRANSPORT', 'x=http'], ['SEPARATION_PEER_SHARED_URL', '<present>'], ['SEPARATION_PORT_ALLOWED_CALLERS', 'x,x']]);
  assert.ok(failsBoth({ ...MINIMAL, KIORLY_PORT_TRANSPORT: 'x=http' }).includes('TRANSPORT_VALUE'));
  assert.ok(failsBoth({ ...MINIMAL, SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'a=true' }).includes('PAY_ADMIN_OWNER_REMOTE_VALUE'));
  assert.ok(failsBoth({ ...MINIMAL, SEPARATION_PORT_BOOKING_REMOTE: 'a=true' }).includes('PORT_FLAG_VALUES'));
  assert.ok(failsBoth({ ...MINIMAL, WA_CONVERSATION_REMOTE: 'x=true' }).includes('OP_FLAG_VALUES'));
  assert.deepEqual(failsBoth({ ...MINIMAL, KIORLY_PORT_TRANSPORT: 'http', SEPARATION_PEER_SHARED_URL: 'https://h/?a=b' }), [], 'a peer value with "=" is present');
  assert.deepEqual(failsBoth({ ...MINIMAL, SEPARATION_PORT_SECRET: 'a=b=c' }), [], 'a secret value with "=" is present');
});

test('R3 false-PASS: every notify operation flag alone makes notify remote and needs the SHARED peer (sendDirect alone included), through both inputs', () => {
  const SD = 'SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE'; const SS = 'SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE'; const RI = 'SEPARATION_PORT_NOTIFY_RECEIVEINBOUND_REMOTE';
  assert.deepEqual(failsBoth({ ...MINIMAL, [SD]: 'true' }), ['PEER_SHARED_URL']);
  assert.deepEqual(failsBoth({ ...MINIMAL, [SS]: 'true' }), ['PEER_SHARED_URL']);
  assert.deepEqual(failsBoth({ ...MINIMAL, [SD]: ' TRUE ' }), ['PEER_SHARED_URL']);
  assert.deepEqual(failsBoth({ ...MINIMAL, [SD]: 'true', SEPARATION_PEER_SHARED_URL: 'x' }), []);
  assert.deepEqual(failsBoth({ ...MINIMAL, [SS]: 'true', SEPARATION_PEER_SHARED_URL: 'x' }), []);
  assert.deepEqual(failsBoth({ ...MINIMAL, [SD]: 'false', [SS]: 'false', [RI]: 'false' }), [], 'all three off: no SHARED peer');
  // receiveInbound is only valid together with WhatsApp and sendDirect: the cycle rule fails, and the SHARED peer is still judged.
  assert.deepEqual(failsBoth({ ...MINIMAL, [RI]: 'true', [SD]: 'true', WA_CONVERSATION_REMOTE: 'true' }), ['PEER_SHARED_URL']);
  assert.deepEqual(failsBoth({ ...MINIMAL, [RI]: 'true', [SD]: 'true', WA_CONVERSATION_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: 'x' }), []);
});

test('R4 false-PASS: REMOTE=true on EVERY one of the 24 ports (the last one included) needs the peer of ITS zone, through both inputs; present -> PASS', () => {
  assert.equal(Object.keys(PORT_CALLEES).length, 24);
  for (const [p, zone] of Object.entries(PORT_CALLEES)) {
    const flag = portName(p, 'REMOTE');
    if (zone === 'PROVIDER') { // provider ports are remote anyway: REMOTE=true passes, REMOTE=false is refused (flag read for this port)
      assert.deepEqual(failsBoth({ ...MINIMAL, [flag]: 'true' }), [], p);
      assert.deepEqual(failsBoth({ ...MINIMAL, [flag]: 'false' }), ['PROVIDER_PORT_NOT_FALSE'], p);
      continue;
    }
    const withoutPeer = failsBoth({ ...MINIMAL, [flag]: 'true' });
    assert.ok(withoutPeer.includes(PEER_CHECK_OF[zone]), `${p}: REMOTE=true without the ${zone} peer must FAIL ${PEER_CHECK_OF[zone]}`);
    if (p === PAY_ADMIN_PORT) assert.ok(withoutPeer.includes('PAY_ADMIN_OWNER_PEER'), p);
    assert.deepEqual(failsBoth({ ...MINIMAL, [flag]: 'true', [PEER_OF[zone]]: 'x' }), [], `${p}: REMOTE=true with the ${zone} peer passes`);
    assert.deepEqual(failsBoth({ ...MINIMAL, [flag]: ' TRUE ', [PEER_OF[zone]]: 'x' }), [], p);
    assert.deepEqual(failsBoth({ ...MINIMAL, [flag]: ' TRUE ' }).includes(PEER_CHECK_OF[zone]), true, `${p}: padded upper-case true is true`);
  }
});
const PAY_ADMIN_PORT = 'pay-admin-owner';

test('R5 an odd value on EVERY port REMOTE and SERVE flag (the last port included) FAILs PORT_FLAG_VALUES or the pay-admin value check, never echoed, through both inputs', () => {
  for (const p of Object.keys(PORT_CALLEES)) for (const s of ['REMOTE', 'SERVE']) {
    const flag = portName(p, s);
    for (const odd of ['maybe', '1', 'ZZ-ODD-VALUE']) {
      const r = bothInputs({ ...MINIMAL, [flag]: odd });
      assert.equal(r.names.code, 1, `${flag}=${odd}`); assert.equal(r.proc.code, 1, `${flag}=${odd}`);
      assert.ok(r.names.fails.includes('PORT_FLAG_VALUES') && r.proc.fails.includes('PORT_FLAG_VALUES'), flag);
      if (odd.startsWith('ZZ')) assert.ok(!r.names.text.includes(odd) && !r.proc.text.includes(odd), 'an odd value is never echoed');
    }
    assert.deepEqual(failsBoth({ ...MINIMAL, [flag]: '' }), [], `${flag} empty is unset`);
  }
});

test('R6 SERVE on a shared port removes the REMOTE need of THAT port only (padded and upper-case read as true), for every shared port, through both inputs', () => {
  const sharedAll = SHARED_PORTS; assert.ok(sharedAll.length >= 10);
  const httpNoShared = { ...MINIMAL, KIORLY_PORT_TRANSPORT: 'http', SEPARATION_PORT_ALLOWED_CALLERS: 'a' };
  const servedAll = Object.fromEntries(sharedAll.map((p) => [portName(p, 'SERVE'), ' TRUE ']));
  assert.deepEqual(failsBoth({ ...httpNoShared, ...servedAll }), [], 'every shared port served under http: no SHARED peer needed');
  for (const p of sharedAll) {
    const one = { ...servedAll }; delete one[portName(p, 'SERVE')];
    const f = failsBoth({ ...httpNoShared, ...one });
    assert.ok(f.includes('PEER_SHARED_URL'), `${p}: not served, so remote under http, needs the SHARED peer`);
    assert.deepEqual(failsBoth({ ...httpNoShared, ...one, [portName(p, 'SERVE')]: 'false' }).includes('PEER_SHARED_URL'), true, p);
  }
});

test('R7 an explicit REMOTE=false on every shared port under http removes the SHARED peer need, one port left remote brings it back (both inputs)', () => {
  const http = { ...MINIMAL, KIORLY_PORT_TRANSPORT: 'http' };
  const allFalse = Object.fromEntries(SHARED_PORTS.map((p) => [portName(p, 'REMOTE'), 'false']));
  assert.deepEqual(failsBoth({ ...http, ...allFalse }), []);
  for (const p of SHARED_PORTS) { const one = { ...allFalse, [portName(p, 'REMOTE')]: 'true' }; assert.ok(failsBoth({ ...http, ...one }).includes('PEER_SHARED_URL'), p); }
});

test('R8 runCli reduces the process environment the moment it reads it: every key is read through reduceProcessEnv and the checks see only the reduced copy', () => {
  const reads = [];
  const spy = new Proxy({ ...PASSING, UNRELATED_CANARY: SENTINEL }, { get(t, k) { reads.push(String(k)); return t[k]; } });
  const out = []; assert.equal(runCli(['--process-env'], spy, (s) => out.push(s)), 0);
  assert.ok(reads.includes('UNRELATED_CANARY'), 'reduceProcessEnv walked the whole environment (the raw object never went straight to the checks)');
  assert.ok(!out.join('\n').includes(SENTINEL));
});

test('R9 odd invocation details: a lone "-" is a missing file, a repeated --names-file is a usage error, output ends with one newline on the real writer', () => withDir((d) => {
  const f = join(d, 'ok.env'); writeFileSync(f, 'KIORLY_PORT_TRANSPORT=inprocess\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PORT_SECRET\n');
  const out = []; assert.equal(runCli(['--names-file', '-', '--json'], {}, (s) => out.push(s)), 2, 'a lone "-" is the name of a file that does not exist: a read failure, never stdin');
  assert.equal(runCli(['--names-file', f, '--names-file', f], {}, (s) => out.push(s)), 2, 'a repeated --names-file is a usage error');
  assert.equal(runCli(['--names-file', '--names-file', f], {}, (s) => out.push(s)), 2);
  const p = run(['--names-file', f]); assert.equal(p.status, 0); assert.ok(p.stdout.endsWith('\n') && !p.stdout.endsWith('\n\n'), 'exactly one trailing newline');
  assert.ok(run(['--names-file', f, '--json']).stdout.endsWith('}\n'));
  assert.equal(run(['--bogus']).stdout, `${USAGE_TEXT}\n`);
}));
const USAGE_TEXT = 'usage: separation-env-check.mjs (--names-file <names-only file> | --process-env) [--json]';

// ---- PR 754 round 2, part 2: tests for the survivors of the mechanical mutant run (see the PR description for the method and the equivalence proofs of what is left) ----
test('R10 golden report text: every PASS and FAIL detail of every check, in order, with the exact port lists and joiners (reviewed snapshot in separation-env-check.golden.json)', () => {
  const golden = JSON.parse(readFileSync(new URL('./separation-env-check.golden.json', import.meta.url), 'utf8'));
  assert.ok(Object.keys(golden).length >= 10);
  for (const [name, g] of Object.entries(golden)) assert.equal(renderTable(checkEnv(g.env)), g.table, name);
});

test('R11 parseEnvFile name rule: only NAME = upper-case letter then upper-case letters, digits, underscore; everything else is dropped, never kept under a junk key', () => {
  const dropped = ['1ABC=x', 'abc=x', 'aBC=x', 'ABC-D=x', 'ABC D=x', 'A:B=x', 'A@B=x', 'A[B=x', 'A.B=x', '_ABC=x', 'ABC;=x', '=x', '1ABC', 'abc', 'ABC-D', '# SEPARATION_PORT_SECRET=x', 'A B'];
  for (const l of dropped) assert.equal(parseEnvFile(l).size, 0, JSON.stringify(l));
  assert.deepEqual([...parseEnvFile('A=x\nA1=x\nA1B2_C3=x\nAB_=x\nZ9').keys()], ['A', 'A1', 'A1B2_C3', 'AB_', 'Z9']);
  assert.deepEqual([...parseEnvFile('  export   S3_NAME=x\nexport\tT=y\n').keys()], ['S3_NAME'], 'the export prefix needs a space; a tab is not it, and the tab-joined line is not a name');
});

test('R12 parseEnvFile line handling: CRLF and LF, a value ending in "r" is not cut, a Buffer is read as text, blank lines and bare names behave', () => {
  assert.deepEqual([...parseEnvFile('SEPARATION_PORT_SECRET=r\r\nSEPARATION_PEER_PROVIDER_URL=xr\nKIORLY_PORT_TRANSPORT=inprocess\r\n')], [['SEPARATION_PORT_SECRET', '<present>'], ['SEPARATION_PEER_PROVIDER_URL', '<present>'], ['KIORLY_PORT_TRANSPORT', 'inprocess']]);
  assert.deepEqual([...parseEnvFile('SEPARATION_PORT_SECRET=r\nSEPARATION_PEER_PROVIDER_URL=r\n')], [['SEPARATION_PORT_SECRET', '<present>'], ['SEPARATION_PEER_PROVIDER_URL', '<present>']], 'LF only: a value that is just "r" is present');
  assert.deepEqual([...parseEnvFile(Buffer.from('A_B=1\nC_D\n'))], [['A_B', '<present>'], ['C_D', '<present>']]);
  assert.deepEqual([...parseEnvFile('\n\n  \nA=1\n\n')], [['A', '<present>']]);
  assert.deepEqual([...parseEnvFile('WA_CONVERSATION_REMOTE\nSEPARATION_PORT_ALLOWED_CALLERS\n')], [['WA_CONVERSATION_REMOTE', '<present>'], ['SEPARATION_PORT_ALLOWED_CALLERS', '<present>']]);
  assert.deepEqual([...parseEnvFile('export\tNAME=x\n')], [], 'only a space joins export to the name');
});

test('R13 quote handling in a names file: only a matching pair around the WHOLE value is removed; every other quote shape keeps the value as written (so a flag with it is invalid)', () => {
  const T = (raw) => [...parseEnvFile(`KIORLY_PORT_TRANSPORT=${raw}`)][0]?.[1];
  for (const [raw, want] of [['"http"', 'http'], ["'http'", 'http'], ['" http "', 'http'], ["' inprocess '", 'inprocess'], ['http', 'http'], ['""', ''], ["''", '']]) assert.equal(T(raw), want, raw);
  for (const raw of ['"http', 'http"', "'http", "http'", 'ahttp"', '"httpX', "Xhttp'", "'httpX", `'http"`, `"http'`, 'a"http"', '"http"a', "a'http'", "'http'a", '"http" x', 'x "http"']) assert.equal(T(raw), raw, raw);
  for (const raw of ['"http', 'ahttp"', '"httpX', "Xhttp'", "'httpX", `'http"`, `"http'`]) assert.ok(failsBoth({ ...MINIMAL, KIORLY_PORT_TRANSPORT: raw }).includes('TRANSPORT_VALUE'), raw);
  withDir((d) => { for (const raw of ['"http', 'ahttp"', '"httpX', "Xhttp'", "'httpX", `'http"`, `"http'`]) { const f = join(d, 'q.env'); writeFileSync(f, `KIORLY_PORT_TRANSPORT=${raw}\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PEER_SHARED_URL\nSEPARATION_PORT_SECRET\n`); assert.equal(runCli(['--names-file', f], {}, () => {}), 1, raw); } });
  // the allow-list is judged on the value as written: a quote pair that does not wrap the whole value is not stripped
  const callers = (raw) => withDir((d) => { const f = join(d, 'c.env'); writeFileSync(f, `SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE=true\nSEPARATION_PORT_ALLOWED_CALLERS=${raw}\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PORT_SECRET\n`); return runCli(['--names-file', f], {}, () => {}); });
  assert.equal(callers('a, "b"'), 0); assert.equal(callers('"a", b'), 0); assert.equal(callers('"a",'), 1); assert.equal(callers("'a',"), 1); assert.equal(callers('a,"b"'), 0); assert.equal(callers('"a,b"'), 0); assert.equal(callers('""'), 1); assert.equal(callers(',"b"'), 1);
});

test('R14 direct calls with non-string values read them as their text (a number or boolean is a value, not unset), arrays and numbers never crash', () => {
  assert.ok(failsOf({ ...base(), SEPARATION_PORT_BOOKING_REMOTE: 0 }).includes('PORT_FLAG_VALUES'), 'the number 0 is the text "0": invalid, not unset');
  assert.deepEqual(failsOf({ ...base(), SEPARATION_PORT_BOOKING_REMOTE: true, SEPARATION_PORT_PAY_REMOTE: false }), [], 'booleans read as true/false');
  assert.ok(failsOf({ ...base(), SEPARATION_PORT_SECRET: 0, SEPARATION_PORT_SECRET_PREVIOUS: undefined, SEPARATION_PEER_SHARED_URL: 0 }).length === 0, 'the number 0 is present');
  assert.ok(failsOf({ ...base({ SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true' }), SEPARATION_PORT_ALLOWED_CALLERS: 5 }).length === 0, 'a number as allow-list is one entry');
  assert.ok(failsOf({ ...base({ SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true' }), SEPARATION_PORT_ALLOWED_CALLERS: 0 }).length === 0, 'the number 0 is the text "0", one entry');
  assert.ok(failsOf({ ...base({ SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true' }), SEPARATION_PORT_ALLOWED_CALLERS: ' ' }).includes('PAY_ADMIN_OWNER_SERVE_CALLERS'));
  assert.ok(failsOf({ ...base({ SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true' }), SEPARATION_PORT_ALLOWED_CALLERS: undefined }).includes('PAY_ADMIN_OWNER_SERVE_CALLERS'));
  assert.deepEqual(reduceProcessEnv({ SEPARATION_PORT_SECRET: 0, SEPARATION_PORT_ALLOWED_CALLERS: 5, SEPARATION_PORT_BOOKING_REMOTE: 0 }), { SEPARATION_PORT_SECRET: '<present>', SEPARATION_PORT_ALLOWED_CALLERS: 'x', SEPARATION_PORT_BOOKING_REMOTE: 0 });
});
const failsOf = (env) => checkEnv(env).checks.filter((c) => c.status === 'FAIL').map((c) => c.id);

test('R15 reduceProcessEnv name filter: SEPARATION_ needs the underscore and the exact case, the transport and WhatsApp names are matched whole', () => {
  const r = reduceProcessEnv({ SEPARATIONFOO: 'x', separation_port_secret: 'x', Separation_X: 'x', kiorly_port_transport: 'http', wa_conversation_remote: 'true', SEPARATION_: 'x', KIORLY_PORT_TRANSPORT_: 'x', WA_CONVERSATION_REMOTE2: 'x', XKIORLY_PORT_TRANSPORT: 'x' });
  assert.deepEqual(r, { SEPARATION_: '<present>' });
  assert.deepEqual(reduceProcessEnv({ KIORLY_PORT_TRANSPORT: 'http', WA_CONVERSATION_REMOTE: 'true' }), { KIORLY_PORT_TRANSPORT: 'http', WA_CONVERSATION_REMOTE: 'true' });
});

test('R16 argument positions: --names-file may follow other flags, a typo at the first position is a usage error even with --process-env, flags may come in any order', () => withDir((d) => {
  const f = join(d, 'ok.env'); writeFileSync(f, 'KIORLY_PORT_TRANSPORT=inprocess\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PORT_SECRET\n');
  const o = []; const w = (s) => o.push(s);
  assert.equal(runCli(['--json', '--names-file', f], {}, w), 0);
  assert.equal(runCli(['--names-file', f, '--json'], {}, w), 0);
  assert.equal(runCli(['--json', '--names-file', f, '--json'], {}, w), 0);
  assert.equal(runCli(['--bogus', '--process-env'], PASSING, w), 2);
  assert.equal(runCli(['--process-env', '--bogus'], PASSING, w), 2);
  assert.equal(runCli(['--json', '--process-env'], PASSING, w), 0);
  assert.equal(runCli(['x', '--process-env'], PASSING, w), 2);
  assert.equal(runCli([f, '--process-env'], PASSING, w), 2);
  assert.equal(runCli(['--names-file', 'ok.env', '--json'].map((x) => (x === 'ok.env' ? f : x)), {}, w), 0);
  assert.equal(run(['--json', '--names-file', f]).status, 0);
  assert.match(o.join('\n'), /"ok": true/);
}));

test('R17 isEntryPoint: the stdin/eval names are exact and case-sensitive, a real file of another case is an importer, a literal [stdin] file name is still stdin-like', () => withDir((d) => {
  for (const n of ['[STDIN]', '[Stdin]', '[EVAL]', '[eval1]x', '[stdin]x', 'x[stdin]', '[evalx]']) { const p = join(d, n); writeFileSync(p, ''); assert.equal(isEntryPoint('-', pathToFileHrefOf(p)), false, n); }
  for (const n of ['[stdin]', '[eval]', '[eval1]', '[eval12]']) { const p = join(d, n); writeFileSync(p, ''); assert.equal(isEntryPoint('-', pathToFileHrefOf(p)), true, n); }
}));

test('R18 names-file value rule: a value starting with "--" is a flag (usage error), a single dash is a file name; a read failure prints exactly one fixed line and exits 2', () => withDir((d) => {
  const cwd = process.cwd();
  try {
    process.chdir(d); writeFileSync('-n.env', 'KIORLY_PORT_TRANSPORT=inprocess\nSEPARATION_PEER_PROVIDER_URL\nSEPARATION_PORT_SECRET\n');
    const o = []; const w = (s) => o.push(s);
    assert.equal(runCli(['--names-file', '-n.env'], {}, w), 0, 'a file whose name starts with one dash is a file');
    assert.equal(runCli(['--names-file', '--n.env'], {}, w), 2); assert.equal(o.pop(), USAGE_TEXT, 'a "--" value is a usage error, not a file');
    assert.equal(runCli(['--names-file', 'missing-names.env'], {}, w), 2); assert.equal(o.pop(), 'cannot read the names file');
    assert.equal(runCli(['--names-file', '-'], {}, w), 2); assert.equal(o.pop(), 'cannot read the names file', 'a lone dash is just a file name that does not exist');
  } finally { process.chdir(cwd); }
}));
