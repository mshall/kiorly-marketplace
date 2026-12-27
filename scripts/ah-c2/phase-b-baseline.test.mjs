// Offline tests for the AH-C2 Phase B PR 3 baseline harness (criteria 9 and 10).
// Run: node --test scripts/ah-c2/phase-b-baseline.test.mjs
//
// No database, no docker, no network, no Clinic checkout needed. The "fake clinic" tools below are tiny SYNTHETIC STUBS that
// only echo report-shaped JSON; they are NOT copies of the Clinic tools (the production driver never contains Clinic logic and
// always spawns the Clinic files from --clinic-dir, pinned by SHA-256).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  IDEMPOTENCY_TABLES, LOCK_PATH, TOOL_VERSION, assertScratchUrl, canonical, loadLock, main, sha256hex,
  summarizeIdentity, summarizeLedger, validateBaseline, verifyClinicTools,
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
  "  const empty = variant === 'empty';",
  "  const amount = variant === 'changed' ? 10001 : 10000;",
  "  const tables = {",
  "    PaymentIntent: { present: true, count: empty ? 0 : 2, missing_columns: [], groups: empty ? [] : [{ status: 'CAPTURED', currency: 'EGP', tenant: 't:aaaaaaaa', count: 2, sums: { amountMinor: String(amount) } }] },",
  "    Refund: { present: true, count: empty ? 0 : 1, missing_columns: [], groups: empty ? [] : [{ status: 'SETTLED', currency: null, tenant: null, count: 1, sums: { amountMinor: '100' } }], ...(variant === 'no-idem' ? {} : { idempotency: { column: 'idempotencyKey', null_keys: 0, duplicate_keys: variant === 'duplicate' ? 1 : 0, rows_minus_distinct: variant === 'duplicate' ? 1 : 0 } }) },",
  "    LedgerTx: { present: true, count: empty ? 0 : 2, missing_columns: [], groups: [], ...(variant === 'no-idem' ? {} : { idempotency: { column: 'idempotencyKey', null_keys: 0, duplicate_keys: 0, rows_minus_distinct: 0 } }) },",
  '  };',
  "  if (variant === 'absent') tables.Payout = { present: false };",
  "  const unbalanced = variant === 'unbalanced' || variant === 'changed';",
  "  const de = { available: true, transactions: empty ? 0 : 2, transactions_without_entries: 0, entries_without_transaction: 0, unbalanced_groups: unbalanced ? 1 : 0, net_difference_by_currency: unbalanced ? { EGP: '1' } : {} };",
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
  "const empty = variant === 'empty';",
  'const tables = {',
  "  ConsentRecord: { count: empty ? 0 : 2, duplicatePk: 0, digest: h('ConsentRecord:' + variant), partitions: empty ? {} : { 't:ten-0': { count: 1, digest: h('ten-0') }, 't:ten-1': { count: 1, digest: h('ten-1:' + variant) } } },",
  "  IdentityMapping: { count: empty ? 0 : 1, duplicatePk: 0, digest: h('IdentityMapping'), partitions: empty ? {} : { 't:ten-0': { count: 1, digest: h('map-0') } } },",
  '};',
  "const effectiveConsent = empty ? { count: 0, grantedFalse: 0, partitions: {} } : { count: 2, grantedFalse: 0, partitions: { 'b:00': { count: 1, grantedFalse: 0, digest: h('eff-0') } } };",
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
  assert.match(TOOL_VERSION, /^1\.0\.\d+-ahc2-phaseb-pr3$/);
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


// ------------------------------------------------------------------ reviewer hardening (Findings 1 to 4 on PR 669)
const redigest = (m) => { const { digest, ...body } = m; void digest; return { ...body, digest: sha256hex(canonical(body)) }; };

test('Finding 1: all-zero money data is not clean (ledgerHasRows false); a missing idempotency block fails idempotencyEvaluated', () => {
  const fake = fakeClinic();
  try {
    assert.deepEqual([...IDEMPOTENCY_TABLES].sort(), ['LedgerTx', 'Refund']);

    const outEmpty = join(fake.root, 'out-empty');
    const rEmpty = runCli(snapshotArgs(fake, outEmpty, 'before'), { env: { SCRATCH_URL, FAKE_LEDGER: 'empty' }, lock: fake.lock });
    assert.equal(rEmpty.code, 1, rEmpty.stderr);
    const mEmpty = JSON.parse(rEmpty.stdout);
    const c9e = mEmpty.summary.criterion9;
    assert.equal(c9e.rows, 0);
    assert.equal(c9e.thresholds.ledgerHasRows, false);
    assert.equal(c9e.thresholds.allMoneyTablesPresent, true); // the tables exist; they are just empty
    assert.equal(c9e.thresholds.idempotencyEvaluated, true); // zero rows still evaluated the idempotency columns
    assert.equal(c9e.thresholdsPass, false);
    assert.equal(mEmpty.summary.criterion10.thresholdsPass, true);
    assert.equal(mEmpty.exit.ledger, 0); // the Clinic tool reported no error: this driver's threshold is what refuses an empty copy

    const outNoIdem = join(fake.root, 'out-noidem');
    const rNoIdem = runCli(snapshotArgs(fake, outNoIdem, 'before'), { env: { SCRATCH_URL, FAKE_LEDGER: 'no-idem' }, lock: fake.lock });
    assert.equal(rNoIdem.code, 1, rNoIdem.stderr);
    const c9n = JSON.parse(rNoIdem.stdout).summary.criterion9;
    assert.equal(c9n.thresholds.ledgerHasRows, true);
    assert.equal(c9n.thresholds.idempotencyEvaluated, false);
    assert.equal(c9n.thresholds.duplicateIdempotencyKeysZero, true); // vacuous on its own — idempotencyEvaluated closes it
    assert.equal(c9n.thresholdsPass, false);
  } finally { fake.cleanup(); }
});

test('Finding 1: all-zero identity data is not clean (identityHasRows false)', () => {
  const fake = fakeClinic();
  try {
    const out = join(fake.root, 'out');
    const r = runCli(snapshotArgs(fake, out, 'before'), { env: { SCRATCH_URL, FAKE_IDENTITY: 'empty' }, lock: fake.lock });
    assert.equal(r.code, 1, r.stderr);
    const m = JSON.parse(r.stdout);
    const c10 = m.summary.criterion10;
    assert.equal(c10.rows, 0);
    assert.equal(c10.identityHasRows, false);
    assert.equal(c10.thresholds.identityHasRows, false);
    assert.equal(c10.thresholds.modelsComplete, true); // the manifest p1 says present; the rows are simply zero
    assert.equal(c10.thresholdsPass, false);
    assert.equal(m.summary.criterion9.thresholdsPass, true);
  } finally { fake.cleanup(); }
});

test('Finding 1: an empty before/after pair is equal snapshots but never a pass', () => {
  const fake = fakeClinic();
  try {
    const { before, after, afterRun } = makePair(fake, {
      before: { FAKE_LEDGER: 'empty', FAKE_IDENTITY: 'empty' },
      after: { FAKE_LEDGER: 'empty', FAKE_IDENTITY: 'empty' },
    });
    assert.equal(afterRun.code, 1);
    const r = runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock });
    assert.equal(r.code, 1);
    const j = JSON.parse(r.stdout);
    assert.equal(j.criteria.criterion9.equal, true);
    assert.equal(j.criteria.criterion9.pass, false);
    assert.equal(j.criteria.criterion9.thresholds.ledgerHasRows, false);
    assert.equal(j.criteria.criterion9.thresholds.idempotencyEvaluated, true);
    assert.equal(j.criteria.criterion10.equal, true);
    assert.equal(j.criteria.criterion10.pass, false);
    assert.equal(j.criteria.criterion10.thresholds.identityHasRows, false);
    assert.equal(j.equal, false);
    assert.equal(j.verdict, 'DIFFERENCES');
  } finally { fake.cleanup(); }
});

test('Finding 2: an edited summary/threshold with a recomputed manifest digest is refused (summary must equal the recomputed summary)', () => {
  const fake = fakeClinic();
  try {
    const { before, after } = makePair(fake);
    const m = JSON.parse(readFileSync(after, 'utf8'));
    assert.equal(m.summary.criterion9.thresholds.doubleEntryBalanced, true);
    m.summary.criterion9.thresholds.doubleEntryBalanced = false; // a hand edit that would fail the after thresholds
    writeFileSync(after, JSON.stringify(redigest(m)));
    const r = runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /summary\.criterion9 does not match the recomputed summary/);

    const m2 = JSON.parse(readFileSync(after, 'utf8'));
    m2.summary.criterion9 = summarizeLedger(m2.ledger); // restore the true summary, still re-digested
    writeFileSync(after, JSON.stringify(redigest(m2)));
    assert.equal(runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock }).code, 0);
  } finally { fake.cleanup(); }
});

test('Finding 2: an embedded report edited to match a forged summary is refused because it differs from the sha256-verified evidence file', () => {
  const fake = fakeClinic();
  try {
    const { before, after } = makePair(fake);
    const original = readFileSync(after, 'utf8');

    // ledger: rewrite a money sum in the embedded report, recompute the summary honestly and re-digest the manifest.
    const mLedger = JSON.parse(original);
    mLedger.ledger.tables.PaymentIntent.groups[0].sums.amountMinor = '999999';
    mLedger.summary.criterion9 = summarizeLedger(mLedger.ledger);
    writeFileSync(after, JSON.stringify(redigest(mLedger)));
    const r1 = runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock });
    assert.equal(r1.code, 2);
    assert.match(r1.stderr, /embedded ledger report does not match the evidence file ledger-after\.json/);

    // identity: rewrite an ordered per-tenant count in the embedded report, recompute the summary honestly and re-digest.
    const mIdentity = JSON.parse(original);
    mIdentity.identity.tables.ConsentRecord.partitions['t:ten-1'].count = 999;
    mIdentity.summary.criterion10 = summarizeIdentity(mIdentity.identity, mIdentity.exit.identity);
    writeFileSync(after, JSON.stringify(redigest(mIdentity)));
    const r2 = runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock });
    assert.equal(r2.code, 2);
    assert.match(r2.stderr, /embedded identity report does not match the evidence file identity-after\.json/);

    // restoring the genuine manifest passes again
    writeFileSync(after, original);
    assert.equal(runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock }).code, 0);
  } finally { fake.cleanup(); }
});

test('Finding 3: a manifest recorded under a different Clinic pin (ref or tool digests) is refused by compare', () => {
  const fake = fakeClinic();
  try {
    const { before, after } = makePair(fake);
    const otherRef = { ...fake.lock, clinicRef: 'b'.repeat(40) };
    const r = runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: otherRef });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /clinic\.ref does not equal the current pinned Clinic ref/);

    const m = JSON.parse(readFileSync(after, 'utf8'));
    assert.deepEqual(validateBaseline(m, fake.lock), []);
    const otherTools = { ...fake.lock, tools: fake.lock.tools.map((t) => ({ ...t, sha256: 'c'.repeat(64) })) };
    const problems = validateBaseline(m, otherTools);
    assert.ok(problems.some((e) => e.includes('clinic.tools do not equal the current pinned tool digests')), JSON.stringify(problems));
  } finally { fake.cleanup(); }
});

test('Finding 4: --out may not overwrite a manifest or evidence input, and label collisions are refused', () => {
  const fake = fakeClinic();
  try {
    const { out, before, after } = makePair(fake);
    const ledgerBefore = join(out, 'ledger-before.json');
    const identityAfter = join(out, 'identity-after.json');
    const origLedger = readFileSync(ledgerBefore, 'utf8');
    const origIdentity = readFileSync(identityAfter, 'utf8');
    for (const target of [before, after, ledgerBefore, identityAfter]) {
      const r = runCli(['compare', '--clinic-dir', fake.dir, before, after, '--out', target], { lock: fake.lock });
      assert.equal(r.code, 2, target);
      assert.match(r.stderr, /--out must not overwrite/);
    }
    assert.equal(readFileSync(ledgerBefore, 'utf8'), origLedger);
    assert.equal(readFileSync(identityAfter, 'utf8'), origIdentity);

    for (const badLabel of ['..', '.', 'a/b', 'a\\b', 'x'.repeat(33), '-dash']) {
      const out2 = join(fake.root, `out-bad-${Math.random().toString(36).slice(2, 7)}`);
      const r = runCli(['snapshot', '--clinic-dir', fake.dir, '--url-env', 'SCRATCH_URL', '--label', badLabel, '--out-dir', out2], { env: { SCRATCH_URL }, lock: fake.lock });
      assert.equal(r.code, 2, badLabel);
      assert.equal(existsSync(out2), false, badLabel);
    }
  } finally { fake.cleanup(); }
});


// ------------------------------------------------------------------ Kimi review at e9c4872e (F1 atomic snapshot, F2 before thresholds)
test('Kimi F1: a failed snapshot leaves no partial evidence in out-dir (identity fails after the ledger tool already wrote)', () => {
  const fake = fakeClinic();
  try {
    const out = join(fake.root, 'out-atomic-a');
    const r = runCli(snapshotArgs(fake, out, 'before'), { env: { SCRATCH_URL, FAKE_IDENTITY_FAIL: '1' }, lock: fake.lock });
    assert.equal(r.code, 2);
    // out may exist (it is created 0700), but it holds no files at all: the ledger file the first tool wrote lived in the temp dir.
    assert.deepEqual(existsSync(out) ? readdirSync(out) : [], []);
    assert.equal(existsSync(join(out, 'ledger-before.json')), false);
    assert.equal(existsSync(join(out, 'identity-before.json')), false);
    assert.equal(existsSync(join(out, 'baseline-before.json')), false);

    // same when the first tool (ledger) fails
    const out2 = join(fake.root, 'out-atomic-ledgerfail');
    const r2 = runCli(snapshotArgs(fake, out2, 'before'), { env: { SCRATCH_URL, FAKE_LEDGER_FAIL: '1' }, lock: fake.lock });
    assert.equal(r2.code, 2);
    assert.deepEqual(existsSync(out2) ? readdirSync(out2) : [], []);

    // a fresh out-dir that did not exist before is left without any file either
    const out3 = join(fake.root, 'out-atomic-new');
    const r3 = runCli(snapshotArgs(fake, out3, 'before'), { env: { SCRATCH_URL, FAKE_IDENTITY_FAIL: '1' }, lock: fake.lock });
    assert.equal(r3.code, 2);
    assert.deepEqual(existsSync(out3) ? readdirSync(out3) : [], []);
  } finally { fake.cleanup(); }
});

test('Kimi F1: a failed --force snapshot leaves the prior good baseline byte for byte intact and retryable', () => {
  const fake = fakeClinic();
  try {
    const out = join(fake.root, 'out-atomic-b');
    const first = runCli(snapshotArgs(fake, out, 'before'), { env: { SCRATCH_URL }, lock: fake.lock });
    assert.equal(first.code, 0, first.stderr);
    const names = ['ledger-before.json', 'identity-before.json', 'baseline-before.json'];
    const beforeBytes = Object.fromEntries(names.map((n) => [n, readFileSync(join(out, n), 'utf8')]));
    assert.deepEqual(readdirSync(out).sort(), [...names].sort());

    // --force with identity failing after the ledger tool wrote its temp file: nothing published, nothing deleted, temp cleaned up.
    const failed = runCli(snapshotArgs(fake, out, 'before', ['--force']), { env: { SCRATCH_URL, FAKE_IDENTITY_FAIL: '1' }, lock: fake.lock });
    assert.equal(failed.code, 2, failed.stderr);
    assert.deepEqual(Object.fromEntries(names.map((n) => [n, readFileSync(join(out, n), 'utf8')])), beforeBytes);
    assert.deepEqual(readdirSync(out).sort(), [...names].sort()); // no temp dir, no partial file
    assert.equal(JSON.parse(readFileSync(join(out, 'baseline-before.json'), 'utf8')).version, TOOL_VERSION);

    // the intact baseline still compares as a valid input, and a later successful --force replaces it atomically
    const clean = runCli(snapshotArgs(fake, out, 'after'), { env: { SCRATCH_URL }, lock: fake.lock });
    assert.equal(clean.code, 0, clean.stderr);
    assert.equal(runCli(['compare', '--clinic-dir', fake.dir, join(out, 'baseline-before.json'), join(out, 'baseline-after.json')], { lock: fake.lock }).code, 0);

    const retry = runCli(snapshotArgs(fake, out, 'before', ['--force']), { env: { SCRATCH_URL, FAKE_IDENTITY: 'drift' }, lock: fake.lock });
    assert.equal(retry.code, 0, retry.stderr);
    assert.notEqual(readFileSync(join(out, 'identity-before.json'), 'utf8'), beforeBytes['identity-before.json']);
    assert.equal(readFileSync(join(out, 'ledger-before.json'), 'utf8'), beforeBytes['ledger-before.json']);
    assert.deepEqual(readdirSync(out).sort(), ['baseline-after.json', 'baseline-before.json', 'identity-after.json', 'identity-before.json', 'ledger-after.json', 'ledger-before.json'].sort());
  } finally { fake.cleanup(); }
});

test('Kimi F2: compare requires the before thresholds too — before exit 1, after exit 0, identical report is exit 1 DIFFERENCES', () => {
  const fake = fakeClinic();
  try {
    const { before, after } = makePair(fake, { before: { FAKE_IDENTITY_EXIT1: '1' }, after: {} });
    const bm = JSON.parse(readFileSync(before, 'utf8'));
    const am = JSON.parse(readFileSync(after, 'utf8'));
    assert.equal(bm.exit.identity, 1);
    assert.equal(bm.summary.criterion10.clinicChecksClean, false);
    assert.equal(bm.summary.criterion10.thresholdsPass, false);
    assert.equal(am.exit.identity, 0);
    assert.equal(am.summary.criterion10.thresholdsPass, true);

    const r = runCli(['compare', '--clinic-dir', fake.dir, before, after], { lock: fake.lock });
    assert.equal(r.code, 1);
    const j = JSON.parse(r.stdout);
    assert.equal(j.verdict, 'DIFFERENCES');
    assert.equal(j.equal, false);
    assert.equal(j.criteria.criterion10.equal, true); // the two snapshots themselves agree (the Clinic compare tool said PASS)
    assert.equal(j.criteria.criterion10.beforeThresholdsPass, false);
    assert.equal(j.criteria.criterion10.afterThresholdsPass, true);
    assert.equal(j.criteria.criterion10.pass, false);
    assert.equal(j.criteria.criterion9.pass, true);

    // swapping the pair (before clean, after exit 1) was already a failure; both orders are now refused
    const swapped = runCli(['compare', '--clinic-dir', fake.dir, after, before], { lock: fake.lock });
    assert.equal(swapped.code, 1);
    assert.equal(JSON.parse(swapped.stdout).criteria.criterion10.pass, false);
  } finally { fake.cleanup(); }
});
