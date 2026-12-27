// Offline tests for the AH-C2 Phase B PR 3 baseline harness (criteria 9 and 10).
// Run: node --test scripts/ah-c2/phase-b-baseline.test.mjs
//
// No database, no docker, no network, no Clinic checkout needed. The "fake clinic" tools below are tiny SYNTHETIC STUBS that
// only echo report-shaped JSON; they are NOT copies of the Clinic tools (the production driver never contains Clinic logic and
// always spawns the Clinic files from --clinic-dir, pinned by SHA-256).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  LOCK_PATH, TOOL_VERSION, assertScratchUrl, canonical, loadLock, main, sha256hex, verifyClinicTools,
} from './phase-b-baseline.mjs';

const CLINIC = 'scripts/separation';
const LEDGER = `${CLINIC}/payment-ledger-baseline.mjs`;
const DB_SNAPSHOT = `${CLINIC}/identity-consent-db-snapshot.mjs`;
const RECONCILE = `${CLINIC}/identity-consent-reconcile.mjs`;
const SEED = `${CLINIC}/identity-consent-seed.mjs`;
const GUARD = `${CLINIC}/scratch-db-guard.mjs`;
const FIXTURE = `${CLINIC}/fixtures/identity-consent-models.json`;
const ALL_TOOLS = [LEDGER, DB_SNAPSHOT, RECONCILE, SEED, GUARD, FIXTURE];
const SCRATCH_URL = 'postgresql://tester:not-a-secret@127.0.0.1:55440/scratch_copy';

const sha = (text) => createHash('sha256').update(text).digest('hex');

function ioCollector() {
  const out = []; const err = [];
  return { out: (s) => out.push(s), err: (s) => err.push(s), get stdout() { return out.join(''); }, get stderr() { return err.join(''); } };
}

// ------------------------------------------------------------------ fake Clinic checkout (test fixture only)
const FAKE_LEDGER_TOOL = [
  "import { createHash } from 'node:crypto';",
  "import { readFileSync, writeFileSync } from 'node:fs';",
  'const a = process.argv.slice(2);',
  'const arg = (n) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };',
  "const variant = process.env.FAKE_LEDGER || 'clean';",
  "const sawUrl = a.some((x) => String(x).includes('not-a-secret'));",
  "if (sawUrl) { process.stderr.write('fake ledger: URL leaked into argv\\n'); process.exit(2); }",
  "if (a[0] === 'snapshot') {",
  "  if (process.env.FAKE_LEDGER_FAIL === '1') { process.stderr.write('psql failed postgresql://tester:not-a-secret@127.0.0.1:55440/scratch_copy\\n'); process.exit(2); }",
  "  const out = arg('--out'); const label = arg('--label') || 'x';",
  "  const amount = variant === 'changed' ? 10001 : 10000;",
  "  const tables = {",
  "    PaymentIntent: { present: true, count: 2, missing_columns: [], groups: [{ status: 'CAPTURED', currency: 'EGP', tenant: 't:aaaaaaaa', count: 2, sums: { amountMinor: String(amount) } }] },",
  "    Refund: { present: true, count: 1, missing_columns: [], groups: [{ status: 'SETTLED', currency: null, tenant: null, count: 1, sums: { amountMinor: '100' } }], idempotency: { column: 'idempotencyKey', null_keys: 0, duplicate_keys: variant === 'duplicate' ? 1 : 0, rows_minus_distinct: variant === 'duplicate' ? 1 : 0 } },",
  "    LedgerTx: { present: true, count: 2, missing_columns: [], groups: [], idempotency: { column: 'idempotencyKey', null_keys: 0, duplicate_keys: 0, rows_minus_distinct: 0 } },",
  '  };',
  "  if (variant === 'absent') tables.Payout = { present: false };",
  "  const unbalanced = variant === 'unbalanced' || variant === 'changed';",
  "  const de = { available: true, transactions: 2, transactions_without_entries: 0, entries_without_transaction: 0, unbalanced_groups: unbalanced ? 1 : 0, net_difference_by_currency: unbalanced ? { EGP: '1' } : {} };",
  '  const body = { tables, double_entry: de };',
  "  const digest = createHash('sha256').update(JSON.stringify(body)).digest('hex');",
  "  writeFileSync(out, JSON.stringify({ tool: 'payment-ledger-baseline', version: 'test-1', label, evidence: 'SNAPSHOT_COUNTS_AND_SUMS_ONLY', digest, ...body }, null, 2));",
  '  process.exit(0);',
  '}',
  "if (a[0] === 'compare') {",
  "  const x = JSON.parse(readFileSync(a[1], 'utf8')); const y = JSON.parse(readFileSync(a[2], 'utf8'));",
  '  const equal = x.digest === y.digest;',
  "  process.stdout.write(JSON.stringify({ equal, before_digest: x.digest, after_digest: y.digest, differences: equal ? [] : ['tables.PaymentIntent'] }, null, 2));",
  '  process.exit(equal ? 0 : 1);',
  '}',
  'process.exit(2);',
  '',
].join('\n');

const FAKE_IDENTITY_SNAPSHOT_TOOL = [
  "import { createHash } from 'node:crypto';",
  "import { writeFileSync } from 'node:fs';",
  'const a = process.argv.slice(2);',
  'const arg = (n) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };',
  "if (a[0] !== 'snapshot') process.exit(2);",
  "if (a.some((x) => String(x).includes('not-a-secret'))) { process.stderr.write('fake identity: URL leaked into argv\\n'); process.exit(2); }",
  "if (process.env.FAKE_IDENTITY_FAIL === '1') process.exit(2);",
  "const out = arg('--out'); const label = arg('--label') || 'x';",
  "const variant = process.env.FAKE_IDENTITY || 'clean';",
  "const h = (s) => createHash('sha256').update(s).digest('hex');",
  'const tables = {',
  "  ConsentRecord: { count: 2, duplicatePk: 0, digest: h('ConsentRecord:' + variant), partitions: { 't:ten-0': { count: 1, digest: h('ten-0') }, 't:ten-1': { count: 1, digest: h('ten-1:' + variant) } } },",
  "  IdentityMapping: { count: 1, duplicatePk: 0, digest: h('IdentityMapping'), partitions: { 't:ten-0': { count: 1, digest: h('map-0') } } },",
  '};',
  "const effectiveConsent = { count: 2, grantedFalse: 0, partitions: { 'b:00': { count: 1, grantedFalse: 0, digest: h('eff-0') } } };",
  "const checks = { p1: { expected: 38, present: 38, missing: [], extra: [] }, p5: { replicaWithoutSource: 0, sourceWithoutReplica: 0, payloadMismatch: 0, versionMismatch: 0, fieldsOutsideContract: 0 }, p6: { orphanRows: 0, orphansByModel: {}, staleRevokedLinks: 0 } };",
  "const snap = { harness: { name: 'identity-consent-reconcile', version: 'test-1', dbMode: 'test-db' }, fixtureSha256: 'fixture', seed: null, label, tables, effectiveConsent, consentRowsGrantedFalse: 0, checks };",
  'writeFileSync(out, JSON.stringify(snap, null, 2));',
  "process.exit(process.env.FAKE_IDENTITY_EXIT1 === '1' ? 1 : 0);",
  '',
].join('\n');

const FAKE_RECONCILE_TOOL = [
  "import { readFileSync } from 'node:fs';",
  'const a = process.argv.slice(2);',
  "if (a[0] !== 'compare') process.exit(2);",
  "const x = JSON.parse(readFileSync(a[1], 'utf8')); const y = JSON.parse(readFileSync(a[2], 'utf8'));",
  'const same = JSON.stringify(x.tables) === JSON.stringify(y.tables) && JSON.stringify(x.effectiveConsent) === JSON.stringify(y.effectiveConsent);',
  'const res = { verdict: same ? \'PASS\' : \'FAIL\', digestDifferences: same ? 0 : 1, effectiveConsentDifferences: 0, rowsLost: 0, rowsDuplicated: 0, grantedFalseDelta: 0, differences: same ? [] : [{ table: \'ConsentRecord\', partition: \'t:ten-1\', kind: \'digest\' }], effectiveDifferences: [], failures: [], baselineFailures: [] };',
  'process.stdout.write(JSON.stringify(res, null, 2));',
  'process.exit(same ? 0 : 1);',
  '',
].join('\n');

/** A temp fake Clinic checkout: the named files with the given content. Returns { dir, lock, cleanup }. */
function fakeClinic({ files } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ahc2-baseline-'));
  const dir = join(root, 'clinic');
  const contents = files ?? {
    [LEDGER]: FAKE_LEDGER_TOOL,
    [DB_SNAPSHOT]: FAKE_IDENTITY_SNAPSHOT_TOOL,
    [RECONCILE]: FAKE_RECONCILE_TOOL,
    [SEED]: '// fake: not executed by the driver\n',
    [GUARD]: '// fake: not executed by the driver\n',
    [FIXTURE]: '{"fixtureVersion":"test"}\n',
  };
  const tools = [];
  for (const [rel, text] of Object.entries(contents)) {
    const f = join(dir, rel);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, text);
    tools.push({ path: rel, sha256: sha(text) });
  }
  const lock = { schema: 1, clinicRepo: 'mshall/kiorly-clinic', clinicRef: 'a'.repeat(40), tools };
  return { root, dir, lock, contents, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function runCli(argv, { env = {}, lock } = {}) {
  const io = ioCollector();
  const code = main(argv, io, { env, lock });
  return { code, stdout: io.stdout, stderr: io.stderr };
}

function snapshotArgs(fake, outDir, label = 'before', extra = []) {
  return ['snapshot', '--clinic-dir', fake.dir, '--url-env', 'SCRATCH_URL', '--label', label, '--out-dir', outDir, ...extra];
}

// ------------------------------------------------------------------ committed lock
test('committed lock pins exactly the six Clinic files the harness executes or loads, by 64-hex SHA-256', () => {
  const lock = loadLock();
  assert.equal(lock.schema, 1);
  assert.equal(lock.clinicRepo, 'mshall/kiorly-clinic');
  assert.match(lock.clinicRef, /^[0-9a-f]{40}$/);
  assert.deepEqual(lock.tools.map((t) => t.path).sort(), [...ALL_TOOLS].sort());
  for (const t of lock.tools) {
    assert.match(t.sha256, /^[0-9a-f]{64}$/, t.path);
    assert.ok(t.path.startsWith(`${CLINIC}/`), t.path);
    assert.equal(t.path.includes('..'), false, t.path);
  }
  assert.equal(JSON.parse(readFileSync(LOCK_PATH, 'utf8')).tools.length, 6);
  assert.match(TOOL_VERSION, /^1\.0\.0/);
});

// ------------------------------------------------------------------ pin verification
test('verifyClinicTools: matching files pass; a changed byte or a missing file fails and is named', () => {
  const fake = fakeClinic();
  try {
    const ok = verifyClinicTools(fake.dir, fake.lock);
    assert.equal(ok.ok, true);
    assert.equal(ok.tools.length, 6);
    assert.ok(ok.tools.every((t) => t.ok === true));
    assert.equal(ok.clinicHead, null); // the fake checkout is not a git repository

    writeFileSync(join(fake.dir, LEDGER), `${FAKE_LEDGER_TOOL}// one changed byte\n`);
    const changed = verifyClinicTools(fake.dir, fake.lock);
    assert.equal(changed.ok, false);
    const bad = changed.tools.filter((t) => !t.ok);
    assert.deepEqual(bad.map((t) => t.path), [LEDGER]);
    assert.notEqual(bad[0].actual, bad[0].expected);

    rmSync(join(fake.dir, FIXTURE));
    const missing = verifyClinicTools(fake.dir, fake.lock);
    assert.equal(missing.ok, false);
    assert.ok(missing.tools.some((t) => t.path === FIXTURE && t.ok === false && t.actual === null));

    const nowhere = verifyClinicTools(join(fake.root, 'absent'), fake.lock);
    assert.equal(nowhere.ok, false);
  } finally { fake.cleanup(); }
});

test('verify-tools CLI: exit 0 on the pinned fake checkout, exit 1 on a mismatch, exit 2 on bad usage', () => {
  const fake = fakeClinic();
  try {
    const good = runCli(['verify-tools', '--clinic-dir', fake.dir], { lock: fake.lock });
    assert.equal(good.code, 0, good.stderr);
    const report = JSON.parse(good.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.tools.length, 6);
    assert.equal(JSON.parse(good.stdout).clinicRef, fake.lock.clinicRef);

    writeFileSync(join(fake.dir, DB_SNAPSHOT), 'tampered\n');
    const bad = runCli(['verify-tools', '--clinic-dir', fake.dir], { lock: fake.lock });
    assert.equal(bad.code, 1);

    const usage = runCli(['verify-tools'], { lock: fake.lock });
    assert.equal(usage.code, 2);
  } finally { fake.cleanup(); }
});

// ------------------------------------------------------------------ scratch-only URL guard (no copy of Clinic logic: a local precondition)
test('assertScratchUrl accepts only a local scratch postgres URL and its errors never echo the URL or the password', () => {
  for (const ok of [SCRATCH_URL, 'postgres://u@localhost/db', 'postgresql://localhost/db', 'postgresql://u:p@[::1]:5432/x']) {
    assert.doesNotThrow(() => assertScratchUrl(ok), ok);
  }
  const refused = [
    'postgresql://u:p@db.example.com:5432/x',
    'postgresql://u:p@127.0.0.1:5432/x?host=db.example.com',
    'postgresql://u:p@127.0.0.1:5432/x?hostaddr=192.0.2.1',
    'postgresql://u:p@127.0.0.1:5432/x?options=-c%20x%3Dy',
    'postgresql://u:p@127.0.0.1:5432/x?service=s',
    'postgresql://u:p@127.0.0.1:5432/x#fragment',
    'http://localhost:5432/x',
    'postgresql://u:p@10.0.0.5/x',
    'mysql://u:p@localhost/x',
    'not a url at all',
    '',
    null,
    undefined,
  ];
  for (const bad of refused) {
    let message = '';
    try { assertScratchUrl(bad); assert.fail(`accepted ${String(bad)}`); } catch (e) { message = String(e.message); }
    assert.ok(message.length > 0);
    assert.equal(/db\.example\.com|not-a-secret|postgres(ql)?:\/\//.test(message), false, `message leaks input: ${message}`);
  }
});

// ------------------------------------------------------------------ snapshot
test('snapshot refuses before spawning: no URL env, a remote URL, a bad label or a tampered pin', () => {
  const fake = fakeClinic();
  try {
    const out = join(fake.root, 'out');
    const noEnv = runCli(snapshotArgs(fake, out), { env: {}, lock: fake.lock });
    assert.equal(noEnv.code, 2);
    assert.match(noEnv.stderr, /SCRATCH_URL/);
    assert.equal(existsSync(join(out, 'baseline-before.json')), false);

    const remote = runCli(snapshotArgs(fake, out), { env: { SCRATCH_URL: 'postgresql://tester:not-a-secret@db.example.com:5432/prod' }, lock: fake.lock });
    assert.equal(remote.code, 2);
    assert.equal(remote.stderr.includes('db.example.com'), false);
    assert.equal(remote.stderr.includes('not-a-secret'), false);
    assert.equal(existsSync(join(out, 'baseline-before.json')), false);

    const badLabel = runCli(snapshotArgs(fake, out, '../escape'), { env: { SCRATCH_URL }, lock: fake.lock });
    assert.equal(badLabel.code, 2);

    writeFileSync(join(fake.dir, RECONCILE), `${FAKE_RECONCILE_TOOL}// tampered\n`);
    const tampered = runCli(snapshotArgs(fake, out), { env: { SCRATCH_URL }, lock: fake.lock });
    assert.equal(tampered.code, 2);
    assert.match(tampered.stderr, /pinned/);
    assert.equal(existsSync(join(out, 'baseline-before.json')), false);
  } finally { fake.cleanup(); }
});

test('snapshot runs both pinned Clinic tools with the env var NAME only, writes 0600 evidence, and records a self-consistent manifest', () => {
  const fake = fakeClinic();
  try {
    const out = join(fake.root, 'out');
    const r = runCli(snapshotArgs(fake, out, 'before'), { env: { SCRATCH_URL }, lock: fake.lock });
    assert.equal(r.code, 0, r.stderr);
    const manifest = JSON.parse(r.stdout);
    assert.equal(manifest.tool, 'phase-b-baseline');
    assert.equal(manifest.version, TOOL_VERSION);
    assert.equal(manifest.label, 'before');
    assert.equal(manifest.evidence, 'SCRATCH_OR_RESTORED_COPY_ONLY');

    // The URL value never reaches any file or output of the driver.
    assert.equal(JSON.stringify(manifest).includes('not-a-secret'), false);
    assert.equal(r.stderr.includes('not-a-secret'), false);

    const ledgerFile = join(out, 'ledger-before.json');
    const identityFile = join(out, 'identity-before.json');
    const manifestFile = join(out, 'baseline-before.json');
    for (const f of [ledgerFile, identityFile, manifestFile]) {
      assert.equal(existsSync(f), true, f);
      assert.equal(statSync(f).mode & 0o777, 0o600, `${f} mode`);
    }
    assert.equal(statSync(out).isDirectory(), true);

    assert.equal(manifest.exit.ledger, 0);
    assert.equal(manifest.exit.identity, 0);
    assert.equal(manifest.files.ledger.name, 'ledger-before.json');
    assert.equal(manifest.files.ledger.sha256, sha(readFileSync(ledgerFile, 'utf8')));
    assert.equal(manifest.files.identity.name, 'identity-before.json');
    assert.equal(manifest.files.identity.sha256, sha(readFileSync(identityFile, 'utf8')));

    // Pin provenance is recorded tool by tool.
    assert.equal(manifest.clinic.ref, fake.lock.clinicRef);
    assert.deepEqual(manifest.clinic.tools.map((t) => t.path).sort(), [...ALL_TOOLS].sort());
    assert.ok(manifest.clinic.tools.every((t) => /^[0-9a-f]{64}$/.test(t.sha256)));

    // Criterion 9: money sums by currency/tenant/status, double entry, idempotency keys.
    assert.equal(manifest.ledger.tool, 'payment-ledger-baseline');
    assert.equal(manifest.summary.criterion9.thresholdsPass, true);
    assert.equal(manifest.summary.criterion9.idempotencyKeys.duplicateKeys, 0);
    assert.equal(manifest.summary.criterion9.doubleEntry.unbalanced_groups, 0);
    assert.deepEqual(manifest.summary.criterion9.moneyTablesAbsent, []);
    const intent = manifest.ledger.tables.PaymentIntent.groups[0];
    assert.deepEqual([intent.currency, intent.status, intent.tenant, intent.sums.amountMinor], ['EGP', 'CAPTURED', 't:aaaaaaaa', '10000']);

    // Criterion 10: ordered hash per (table, partition): tenant partitions and the effective-consent buckets.
    assert.equal(manifest.identity.harness.name, 'identity-consent-reconcile');
    assert.equal(manifest.summary.criterion10.thresholdsPass, true);
    assert.equal(manifest.summary.criterion10.tableCount, 2);
    assert.ok(manifest.summary.criterion10.orderedHashes.ConsentRecord.partitions['t:ten-0'].digest);
    assert.ok(manifest.summary.criterion10.orderedHashes.ConsentRecord.partitions['t:ten-1'].digest);
    assert.ok(manifest.summary.criterion10.orderedHashes.IdentityMapping.partitions['t:ten-0'].digest);
    assert.ok(manifest.summary.criterion10.effectiveConsent.partitions['b:00'].digest);

    // A written manifest validates against its own digest recomputed from the body.
    const { digest, ...body } = manifest;
    assert.equal(digest, sha256hex(canonical(body)));
  } finally { fake.cleanup(); }
});

test('snapshot does not overwrite an existing baseline without --force, and --force replaces it', () => {
  const fake = fakeClinic();
  try {
    const out = join(fake.root, 'out');
    assert.equal(runCli(snapshotArgs(fake, out, 'before'), { env: { SCRATCH_URL }, lock: fake.lock }).code, 0);
    const first = readFileSync(join(out, 'ledger-before.json'), 'utf8');
    const firstIdentity = readFileSync(join(out, 'identity-before.json'), 'utf8');
    const again = runCli(snapshotArgs(fake, out, 'before'), { env: { SCRATCH_URL }, lock: fake.lock });
    assert.equal(again.code, 2);
    assert.match(again.stderr, /--force/);
    assert.equal(readFileSync(join(out, 'ledger-before.json'), 'utf8'), first);
    assert.equal(readFileSync(join(out, 'identity-before.json'), 'utf8'), firstIdentity);
    const forced = runCli(snapshotArgs(fake, out, 'before', ['--force']), { env: { SCRATCH_URL, FAKE_IDENTITY: 'drift' }, lock: fake.lock });
    assert.equal(forced.code, 0, forced.stderr);
    assert.equal(readFileSync(join(out, 'ledger-before.json'), 'utf8'), first);
    assert.notEqual(readFileSync(join(out, 'identity-before.json'), 'utf8'), firstIdentity);
  } finally { fake.cleanup(); }
});

test('snapshot records a criterion-9 threshold failure (unbalanced double entry, duplicate idempotency key, absent table)', () => {
  const fake = fakeClinic();
  try {
    const cases = [
      ['unbalanced', (c) => c.doubleEntry.unbalanced_groups === 1 && c.thresholds.doubleEntryBalanced === false],
      ['duplicate', (c) => c.duplicateIdempotencyKeys === 1 && c.thresholds.duplicateIdempotencyKeysZero === false],
      ['absent', (c) => c.thresholds.allMoneyTablesPresent === false && c.moneyTablesAbsent.includes('Payout')],
    ];
    for (const [variant, check] of cases) {
      const out = join(fake.root, `out-${variant}`);
      const r = runCli(snapshotArgs(fake, out, 'before'), { env: { SCRATCH_URL, FAKE_LEDGER: variant }, lock: fake.lock });
      assert.equal(r.code, 1, r.stderr); // the snapshot is written byte for byte; exit 1 reports the threshold failure, it is not hidden
      const m = JSON.parse(r.stdout);
      assert.equal(m.summary.criterion9.thresholdsPass, false, variant);
      assert.equal(check(m.summary.criterion9), true, `${variant}: ${JSON.stringify(m.summary.criterion9)}`);
    }
  } finally { fake.cleanup(); }
});

test('snapshot exits 1 and marks the criterion-10 thresholds failed when the identity tool reports a failed check (exit 1) but wrote its snapshot', () => {
  const fake = fakeClinic();
  try {
    const out = join(fake.root, 'out');
    const r = runCli(snapshotArgs(fake, out, 'before'), { env: { SCRATCH_URL, FAKE_IDENTITY_EXIT1: '1' }, lock: fake.lock });
    assert.equal(r.code, 1, r.stderr);
    const m = JSON.parse(r.stdout);
    assert.equal(m.exit.identity, 1);
    assert.equal(m.summary.criterion10.clinicChecksClean, false);
    assert.equal(m.summary.criterion10.thresholdsPass, false);
    assert.equal(existsSync(join(out, 'baseline-before.json')), true);
  } finally { fake.cleanup(); }
});

test('snapshot exits 2 with a redacted error when a Clinic tool fails without writing its snapshot', () => {
  const fake = fakeClinic();
  try {
    const out = join(fake.root, 'out');
    const r = runCli(snapshotArgs(fake, out, 'before'), { env: { SCRATCH_URL, FAKE_LEDGER_FAIL: '1' }, lock: fake.lock });
    assert.equal(r.code, 2);
    assert.equal(r.stderr.includes('not-a-secret'), false);
    assert.equal(r.stderr.includes('postgresql://'), false);
    assert.equal(r.stderr.includes('<url>'), true);
    assert.equal(existsSync(join(out, 'baseline-before.json')), false);

    const out2 = join(fake.root, 'out2');
    const r2 = runCli(snapshotArgs(fake, out2, 'before'), { env: { SCRATCH_URL, FAKE_IDENTITY_FAIL: '1' }, lock: fake.lock });
    assert.equal(r2.code, 2);
    assert.equal(existsSync(join(out2, 'baseline-before.json')), false);
  } finally { fake.cleanup(); }
});

// ------------------------------------------------------------------ compare
function makePair(fake, variants = {}) {
  const out = join(fake.root, `pair-${Math.random().toString(36).slice(2, 8)}`);
  const before = runCli(snapshotArgs(fake, out, 'before'), { env: { SCRATCH_URL, ...(variants.before ?? {}) }, lock: fake.lock });
  assert.equal([0, 1].includes(before.code), true, before.stderr);
  const after = runCli(snapshotArgs(fake, out, 'after'), { env: { SCRATCH_URL, ...(variants.after ?? {}) }, lock: fake.lock });
  assert.equal([0, 1].includes(after.code), true, after.stderr);
  return { out, before: join(out, 'baseline-before.json'), after: join(out, 'baseline-after.json'), beforeRun: before, afterRun: after };
}

test('compare: identical clean before/after gives EQUAL, exit 0, and both criterion verdicts pass', () => {
  const fake = fakeClinic();
  try {
    const { before, after } = makePair(fake);
    const r = runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock });
    assert.equal(r.code, 0, r.stderr);
    const res = JSON.parse(r.stdout);
    assert.equal(res.tool, 'phase-b-baseline');
    assert.equal(res.verdict, 'EQUAL');
    assert.equal(res.equal, true);
    assert.equal(res.criteria.criterion9.equal, true);
    assert.equal(res.criteria.criterion9.pass, true);
    assert.equal(res.criteria.criterion9.duplicateIdempotencyKeys, 0);
    assert.equal(res.criteria.criterion9.doubleEntryDifference, 0);
    assert.equal(res.criteria.criterion10.equal, true);
    assert.equal(res.criteria.criterion10.pass, true);
    assert.deepEqual([res.criteria.criterion10.digestDifferences, res.criteria.criterion10.rowsLost, res.criteria.criterion10.rowsDuplicated], [0, 0, 0]);
    assert.deepEqual(res.before.ledgerDigest, res.after.ledgerDigest);
    assert.deepEqual(res.before.identityDigest, res.after.identityDigest);
  } finally { fake.cleanup(); }
});

test('compare: one changed money sum, a duplicate idempotency key or a drifted tenant digest each turn exit 1 with the criterion named', () => {
  const fake = fakeClinic();
  try {
    const changed = makePair(fake, { after: { FAKE_LEDGER: 'changed' } });
    const r1 = runCli(['compare', '--clinic-dir', fake.dir, changed.before, changed.after], { lock: fake.lock });
    assert.equal(r1.code, 1);
    const j1 = JSON.parse(r1.stdout);
    assert.equal(j1.verdict, 'DIFFERENCES');
    assert.equal(j1.criteria.criterion9.equal, false);
    assert.equal(j1.criteria.criterion9.pass, false);
    assert.equal(j1.criteria.criterion10.pass, true);
    assert.equal(j1.criteria.criterion9.differences.length > 0, true);

    const dup = makePair(fake, { after: { FAKE_LEDGER: 'duplicate' } });
    const r2 = runCli(['compare', '--clinic-dir', fake.dir, dup.before, dup.after], { lock: fake.lock });
    assert.equal(r2.code, 1);
    const j2 = JSON.parse(r2.stdout);
    assert.equal(j2.criteria.criterion9.pass, false);
    assert.equal(j2.criteria.criterion9.duplicateIdempotencyKeys, 1);

    const drift = makePair(fake, { after: { FAKE_IDENTITY: 'drift' } });
    const r3 = runCli(['compare', '--clinic-dir', fake.dir, drift.before, drift.after], { lock: fake.lock });
    assert.equal(r3.code, 1);
    const j3 = JSON.parse(r3.stdout);
    assert.equal(j3.criteria.criterion10.equal, false);
    assert.equal(j3.criteria.criterion10.pass, false);
    assert.equal(j3.criteria.criterion9.pass, true);
    assert.equal(j3.criteria.criterion10.digestDifferences, 1);
  } finally { fake.cleanup(); }
});

test('compare: equal before/after that both already break double entry is not a pass for criterion 9', () => {
  const fake = fakeClinic();
  try {
    const { before, after } = makePair(fake, { before: { FAKE_LEDGER: 'unbalanced' }, after: { FAKE_LEDGER: 'unbalanced' } });
    const r = runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock });
    assert.equal(r.code, 1);
    const j = JSON.parse(r.stdout);
    assert.equal(j.criteria.criterion9.equal, true); // the two snapshots agree
    assert.equal(j.criteria.criterion9.pass, false); // but the threshold "double entry difference = 0" does not hold
    assert.equal(j.criteria.criterion9.afterThresholdsPass, false);
  } finally { fake.cleanup(); }
});

test('compare rejects a tampered manifest or evidence file, a pin mismatch and bad usage with exit 2', () => {
  const fake = fakeClinic();
  try {
    const { out, before, after } = makePair(fake);

    // tampered evidence: one byte appended to the identity snapshot
    const identityAfter = join(out, 'identity-after.json');
    const original = readFileSync(identityAfter, 'utf8');
    writeFileSync(identityAfter, `${original} `);
    const t1 = runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock });
    assert.equal(t1.code, 2);
    assert.match(t1.stderr, /evidence|sha256|tampered/i);
    writeFileSync(identityAfter, original);

    // tampered manifest: digest no longer matches the body
    const m = JSON.parse(readFileSync(after, 'utf8'));
    m.summary.criterion9.idempotencyKeys.duplicateKeys = 0;
    m.label = 'edited';
    writeFileSync(after, JSON.stringify(m));
    const t2 = runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock });
    assert.equal(t2.code, 2);

    // pin mismatch
    writeFileSync(join(fake.dir, LEDGER), `${FAKE_LEDGER_TOOL}// drift\n`);
    const t3 = runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock });
    assert.equal(t3.code, 2);
    assert.match(t3.stderr, /pinned/);

    assert.equal(runCli(['compare', '--clinic-dir', fake.dir, before], { lock: fake.lock }).code, 2);
    assert.equal(runCli(['compare', '--clinic-dir', fake.dir, join(out, 'missing.json'), after], { lock: fake.lock }).code, 2);
    assert.equal(runCli(['nonsense'], { lock: fake.lock }).code, 2);
  } finally { fake.cleanup(); }
});

test('compare --out writes the verdict JSON with mode 0600 and prints the same document', () => {
  const fake = fakeClinic();
  try {
    const { out, before, after } = makePair(fake);
    const outFile = join(out, 'compare-result.json');
    const r = runCli(['compare', '--clinic-dir', fake.dir, before, after, '--out', outFile], { lock: fake.lock });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(existsSync(outFile), true);
    assert.equal(statSync(outFile).mode & 0o777, 0o600);
    assert.equal(readFileSync(outFile, 'utf8'), r.stdout);
    assert.equal(JSON.parse(r.stdout).verdict, 'EQUAL');
  } finally { fake.cleanup(); }
});
