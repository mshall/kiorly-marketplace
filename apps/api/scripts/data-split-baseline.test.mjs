// Tests of the generated-baseline pair tooling (W657). Offline part: node --test scripts/data-split-baseline.test.mjs (no database, ~2 s).
// The scratch-database part (fresh install, ledger, counts, drift, mutants) is `node scripts/data-split-baseline.mjs scratch <db>` (needs Docker, loopback only); it is also run here when W657_SCRATCH=1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PAIR, buildManifest, compareToAllowlist, diffCatalog, flattenCatalog, ledgerProblems, renderSupplement, sha256, statementsOf,
} from './data-split-baseline-lib.mjs';

const API = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = join(API, 'prisma', 'split', 'baseline');

const plan = () => ({
  ext: ['pg_trgm', 'btree_gist'],
  fns: [{ name: 'z_fn', def: 'CREATE FUNCTION public.z_fn() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$ LANGUAGE plpgsql\n' }, { name: 'a_fn', def: 'CREATE OR REPLACE FUNCTION public.a_fn() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$ LANGUAGE plpgsql' }],
  cons: [{ tbl: 'B', name: 'b_chk', def: 'CHECK ((x > 0))' }, { tbl: 'A', name: 'a_chk', def: 'CHECK ((x > 0))' }],
  idx: [{ tbl: 'A', name: 'a_ix', def: 'CREATE INDEX a_ix ON public."A" USING btree (x)' }],
  trg: [{ tbl: 'A', name: 'a_trg', def: 'CREATE TRIGGER a_trg BEFORE INSERT ON public."A" FOR EACH ROW EXECUTE FUNCTION a_fn()' }],
});
const shuffled = (p) => ({ ext: [...p.ext].reverse(), fns: [...p.fns].reverse(), cons: [...p.cons].reverse(), idx: [...p.idx].reverse(), trg: [...p.trg].reverse() });

// --- determinism -------------------------------------------------------------------------------------------------
test('renderSupplement: two runs and a shuffled input give the identical SHA-256', () => {
  assert.equal(sha256(renderSupplement(plan())), sha256(renderSupplement(plan())));
  assert.equal(sha256(renderSupplement(plan())), sha256(renderSupplement(shuffled(plan()))));
});

test('renderSupplement: sorted by code-unit order, one trailing newline, SET check_function_bodies first, CREATE FUNCTION becomes CREATE OR REPLACE', () => {
  const s = renderSupplement(plan());
  assert.ok(s.endsWith(';\n') && !s.endsWith('\n\n'));
  assert.ok(s.indexOf('SET check_function_bodies = off;') < s.indexOf('CREATE EXTENSION'));
  assert.ok(s.indexOf('a_fn()') < s.indexOf('z_fn()'));
  assert.ok(s.indexOf('"A" ADD CONSTRAINT') < s.indexOf('"B" ADD CONSTRAINT'));
  assert.ok(s.includes('CREATE OR REPLACE FUNCTION public.z_fn()'));
});

// MUTANTS (scratch only, in memory): a generator that leaks a clock or an unstable order must be caught by the same check the scratch run uses.
const deterministic = (gen) => sha256(gen()) === sha256(gen());
test('mutant: a clock in the output is detected as non-deterministic', () => {
  let n = 0; // stands in for Date.now(): changes on every call
  assert.equal(deterministic(() => `${renderSupplement(plan())}-- generated at ${n++}\n`), false);
});
test('mutant: an unstable list order is detected by the shuffled-input comparison', () => {
  const unsorted = (p) => [...p.ext, ...p.fns.map((f) => f.name), ...p.cons.map((c) => c.name)].join('\n'); // a generator that forgot to sort
  assert.notEqual(sha256(unsorted(plan())), sha256(unsorted(shuffled(plan()))));
  assert.equal(sha256(renderSupplement(plan())), sha256(renderSupplement(shuffled(plan()))));
});

// --- allowlist -----------------------------------------------------------------------------------------------------
test('statementsOf: comments, whitespace and order do not matter; duplicates collapse', () => {
  const a = statementsOf('-- x\nCREATE  INDEX a\n  ON t (c);\n\n-- y\nDROP TABLE "Z";\n');
  const b = statementsOf('DROP TABLE "Z";\nCREATE INDEX a ON t (c);\nDROP TABLE "Z";');
  assert.deepEqual(a, b);
  assert.deepEqual(statementsOf('-- Loaded only\n'), []);
});

test('compareToAllowlist: equal passes; a seeded extra statement is unexpected; a removed one and a stale entry are stale', () => {
  const allowed = ['DROP INDEX "a"'];
  assert.equal(compareToAllowlist(['DROP INDEX "a"'], allowed).equal, true);
  const extra = compareToAllowlist(['DROP INDEX "a"', 'DROP TABLE "Seeded"'], allowed);
  assert.equal(extra.equal, false); assert.deepEqual(extra.unexpected, ['DROP TABLE "Seeded"']);
  const gone = compareToAllowlist([], allowed);
  assert.equal(gone.equal, false); assert.deepEqual(gone.stale, ['DROP INDEX "a"']);
  assert.equal(compareToAllowlist(['DROP INDEX "a"'], [...allowed, 'DROP INDEX "old"']).equal, false);
});

test('diffCatalog and flattenCatalog: a changed default, a missing CHECK and a renamed index are each reported', () => {
  const inv = (o = {}) => ({
    cols: [{ tbl: 'T', name: 'updatedAt', type: 'timestamp(3) without time zone', nn: true, dflt: o.dflt ?? null }],
    idx: [{ tbl: 'T', name: o.ix ?? 'T_c_idx', def: `CREATE INDEX ${o.ix ?? 'T_c_idx'} ON public."T" USING btree (c)` }],
    cons: o.noCheck ? [] : [{ tbl: 'T', name: 'T_chk', def: 'CHECK ((c > 0))' }],
    trg: [],
  });
  assert.deepEqual(diffCatalog(flattenCatalog(inv()), flattenCatalog(inv())), []);
  assert.deepEqual(diffCatalog(flattenCatalog(inv()), flattenCatalog(inv({ dflt: 'CURRENT_TIMESTAMP' }))), ['T|col|updatedAt']);
  assert.deepEqual(diffCatalog(flattenCatalog(inv()), flattenCatalog(inv({ noCheck: true }))), ['T|con|T_chk']);
  assert.deepEqual(diffCatalog(flattenCatalog(inv()), flattenCatalog(inv({ ix: 'T_c_idx2' }))), ['T|idx|T_c_idx', 'T|idx|T_c_idx2']);
});

// --- ledger ----------------------------------------------------------------------------------------------------------
test('ledgerProblems: clean ledger passes; wrong checksum, unfinished row, missing row and extra row are reported', () => {
  const files = { [PAIR.baseline]: 'a', [PAIR.supplement]: 'b' };
  const ok = [{ name: PAIR.baseline, checksum: sha256('a'), finished: true, rolledBack: false }, { name: PAIR.supplement, checksum: sha256('b'), finished: true, rolledBack: false }];
  assert.deepEqual(ledgerProblems(ok, files), []);
  assert.equal(ledgerProblems([{ ...ok[0], checksum: 'x' }, ok[1]], files).length, 1);
  assert.equal(ledgerProblems([ok[0], { ...ok[1], finished: false }], files).length, 1);
  assert.equal(ledgerProblems([ok[0]], files).length, 1);
  assert.equal(ledgerProblems([...ok, { name: 'extra', checksum: 'c', finished: true, rolledBack: false }], files).length, 1);
});

test('buildManifest: records the SHA-256 and size of each entry in name order', () => {
  const m = buildManifest({ db: 'MARKETPLACE', files: { b: 'xx', a: 'y' }, counts: { baseTables: 1 }, schemaFingerprint: 'f', postgres: '16', supplementTotals: {} });
  assert.deepEqual(Object.keys(m.entries), ['a', 'b']);
  assert.equal(m.entries.a.sha256, sha256('y'));
  assert.equal(m.entries.b.bytes, 2);
});

// --- committed pair (one block per database that has a manifest) -----------------------------------------------------
const committed = existsSync(BASE) ? readdirSync(BASE).filter((f) => f.endsWith('.manifest.json')).map((f) => f.replace('.manifest.json', '')) : [];
test('a generated pair is committed for the marketplace database', () => { assert.ok(committed.includes('marketplace'), `no apps/api/prisma/split/baseline/marketplace.manifest.json (found: ${committed.join(',') || 'none'})`); });

for (const d of committed) {
  const manifest = JSON.parse(readFileSync(join(BASE, `${d}.manifest.json`), 'utf8'));
  const dir = join(BASE, d, 'migrations');
  test(`${d}: committed files equal the manifest SHA-256 and the manifest names every migration directory`, () => {
    const dirs = readdirSync(dir).filter((n) => /^\d{14}_/.test(n)).sort();
    assert.deepEqual(dirs, Object.keys(manifest.entries).sort());
    for (const n of dirs) assert.equal(sha256(readFileSync(join(dir, n, 'migration.sql'), 'utf8')), manifest.entries[n].sha256, n);
    assert.ok(manifest.expectedCounts.triggers > 0 && manifest.expectedCounts.checks > 0, 'expected counts must include triggers and CHECK constraints');
  });
  test(`${d}: the baseline regenerates byte-identical from the derived schema (offline, no database)`, () => {
    const out = execFileSync('node', ['scripts/data-split-baseline.mjs', 'verify', d], { cwd: API, encoding: 'utf8' });
    assert.match(out, /verify: OK/);
  });
  test(`${d}: every allowlist entry names an owner, a reason and a removal condition`, () => {
    const al = JSON.parse(readFileSync(join(BASE, `${d}.drift-allowlist.json`), 'utf8'));
    for (const e of [...al.schemaDiff, ...al.historyDiff]) for (const k of ['item', 'owner', 'reason', 'removalCondition']) { assert.ok(e[k], `${d}: allowlist entry without ${k}: ${JSON.stringify(e)}`); assert.notEqual(e[k], 'UNREVIEWED', `${d}: unreviewed allowlist entry ${e.item}`); }
  });
}

// --- T3, AH-C2 Assistant cluster note section 8 (Q-068 folded into Q-090): the MARKETPLACE baseline carries the whole cluster -------------------------------
const ASSISTANT_TABLES = ['AssistantConfirmation', 'AssistantCostDimDaily', 'AssistantEscalation', 'AssistantLink', 'AssistantSession', 'AssistantToolCall', 'AssistantTurn'];
const ASSISTANT_FKS = ['AssistantConfirmation_sessionId_fkey', 'AssistantEscalation_sessionId_fkey', 'AssistantToolCall_turnId_fkey', 'AssistantTurn_sessionId_fkey'];
const ASSISTANT_CHECKS = ['AssistantConfirmation_kind_check', 'AssistantEscalation_status_check', 'AssistantLink_intent_check', 'AssistantTurn_direction_check'];
test('T3 assistant: the marketplace baseline pair has the 7 Assistant tables, their 4 FKs (inside the cluster) and their 4 CHECK constraints', () => {
  const dir = join(BASE, 'marketplace', 'migrations');
  const sqlOf = (suffix) => { const n = readdirSync(dir).find((f) => f.endsWith(suffix)); assert.ok(n, `no *${suffix} in ${dir}`); return readFileSync(join(dir, n, 'migration.sql'), 'utf8'); };
  const base = sqlOf('_baseline');
  const supplement = sqlOf('_baseline_supplement');
  assert.deepEqual(ASSISTANT_TABLES.filter((t) => !base.includes(`CREATE TABLE "${t}" (`)), [], 'Assistant tables missing from the marketplace baseline');
  for (const fk of ASSISTANT_FKS) {
    const m = base.match(new RegExp(`ALTER TABLE "(\\w+)" ADD CONSTRAINT "${fk}" FOREIGN KEY \\([^)]*\\) REFERENCES "(\\w+)"`));
    assert.ok(m, `FK ${fk} missing from the marketplace baseline`);
    assert.ok(ASSISTANT_TABLES.includes(m[1]) && ASSISTANT_TABLES.includes(m[2]), `FK ${fk} leaves the cluster: ${m[1]} -> ${m[2]}`);
  }
  const golden = JSON.parse(readFileSync(join(BASE, 'marketplace.check-constraints.json'), 'utf8'));
  const goldenNames = new Set(JSON.stringify(golden).match(/"name":\s*"[^"]+"/g).map((s) => s.replace(/^"name":\s*"|"$/g, '')));
  for (const c of ASSISTANT_CHECKS) {
    assert.match(supplement, new RegExp(`ADD CONSTRAINT "${c}" CHECK `), `CHECK ${c} missing from the marketplace supplement`);
    assert.ok(goldenNames.has(c), `CHECK ${c} missing from marketplace.check-constraints.json`);
  }
});

// --- the CI drift check must turn RED (offline, no database): the same `verify` command CI runs, pointed at a tampered COPY of the committed pair ----------------
// W657_BASE_DIR redirects only the READ side of `verify` to a copy; the committed files are never touched.
function verifyOnCopy(d, tamper) {
  const tmp = mkdtempSync(join(tmpdir(), 'phaseb-red-'));
  try {
    cpSync(BASE, tmp, { recursive: true });
    tamper(tmp);
    const r = spawnSync('node', ['scripts/data-split-baseline.mjs', 'verify', d], { cwd: API, encoding: 'utf8', env: { ...process.env, W657_BASE_DIR: tmp } });
    return { status: r.status, err: r.stderr };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
for (const d of committed) {
  const entries = (tmp) => readdirSync(join(tmp, d, 'migrations')).filter((n) => /^\d{14}_/.test(n)).sort();
  const first = (tmp) => join(tmp, d, 'migrations', entries(tmp)[0], 'migration.sql');
  const last = (tmp) => join(tmp, d, 'migrations', entries(tmp).at(-1), 'migration.sql');
  test(`${d}: control, an untouched copy passes verify (so the red cases below are the tamper, not the copy)`, () => { assert.equal(verifyOnCopy(d, () => {}).status, 0); });
  test(`${d}: red, a seeded extra table appended to the committed baseline fails verify`, () => {
    const r = verifyOnCopy(d, (tmp) => writeFileSync(first(tmp), `${readFileSync(first(tmp), 'utf8')}\nCREATE TABLE "SeededExtraTable" ("id" INTEGER NOT NULL);\n`));
    assert.equal(r.status, 1); assert.match(r.err, /SHA-256 differs from the manifest/); assert.match(r.err, /differs from a fresh derivation/);
  });
  test(`${d}: red, a hand-edited supplement fails verify`, () => {
    const r = verifyOnCopy(d, (tmp) => writeFileSync(last(tmp), readFileSync(last(tmp), 'utf8').replace('SET check_function_bodies = off;', 'SET check_function_bodies = on;')));
    assert.equal(r.status, 1); assert.match(r.err, /SHA-256 differs from the manifest/);
  });
  // F2 (PR 664 review): supplement and manifest edited CONSISTENTLY (new SHA-256 and bytes in the manifest). The offline content checks must still turn it red.
  const consistentEdit = (tmp, edit, totals) => {
    const f = last(tmp); const name = entries(tmp).at(-1); const text = edit(readFileSync(f, 'utf8')); writeFileSync(f, text);
    const mf = join(tmp, `${d}.manifest.json`); const m = JSON.parse(readFileSync(mf, 'utf8'));
    m.entries[name] = { sha256: sha256(text), bytes: Buffer.byteLength(text) }; if (totals) Object.assign(m.supplementTotals, totals(m.supplementTotals));
    writeFileSync(mf, JSON.stringify(m));
  };
  test(`${d}: red, supplement and manifest edited together: a smuggled DROP/GRANT statement fails verify (statement class)`, () => {
    const r = verifyOnCopy(d, (tmp) => consistentEdit(tmp, (t) => `${t}\nGRANT ALL ON ALL TABLES IN SCHEMA public TO PUBLIC;\n`));
    assert.equal(r.status, 1); assert.match(r.err, /statement outside the generated classes/); assert.doesNotMatch(r.err, /SHA-256 differs/);
  });
  test(`${d}: red, supplement and manifest (hash, bytes, totals) edited together: an invented trigger name fails verify (name not in the history migrations)`, () => {
    const r = verifyOnCopy(d, (tmp) => consistentEdit(tmp, (t) => `${t}\nCREATE TRIGGER "Zz_invented_guard" BEFORE INSERT ON public."Zz" FOR EACH ROW EXECUTE FUNCTION zz_fn();\n`, (x) => ({ triggers: x.triggers + 1 })));
    assert.equal(r.status, 1); assert.match(r.err, /trigger Zz_invented_guard occurs in no history migration/); assert.doesNotMatch(r.err, /SHA-256 differs/);
  });
  test(`${d}: red, supplement and manifest edited together: a changed SET line fails verify (first statement)`, () => {
    const r = verifyOnCopy(d, (tmp) => consistentEdit(tmp, (t) => t.replace('SET check_function_bodies = off;', 'SET check_function_bodies = on;')));
    assert.equal(r.status, 1); assert.match(r.err, /first statement is not SET check_function_bodies = off/); assert.doesNotMatch(r.err, /SHA-256 differs/);
  });
  test(`${d}: red, supplement edited and manifest totals NOT updated: a removed object fails verify (count mismatch)`, () => {
    const r = verifyOnCopy(d, (tmp) => consistentEdit(tmp, (t) => t.replace(/\nCREATE (?:UNIQUE )?INDEX [^\n]*;\n/, '\n')));
    assert.equal(r.status, 1); assert.match(r.err, /indexes in the file/);
  });
  test(`${d}: KNOWN OFFLINE GAP (documented, not a pass of the full check): an in-place definition-body edit with a consistent manifest is NOT caught offline; only the scratch regeneration catches it`, () => {
    const r = verifyOnCopy(d, (tmp) => consistentEdit(tmp, (t) => t.replace(/(CREATE UNIQUE INDEX [^\n]*?)\(/, '$1 /* body edited */ (')));
    assert.equal(r.status, 0, 'if this starts failing, verify got stronger: update the PR note and make this a red test');
  });
  test(`${d}: KNOWN OFFLINE GAP (documented): a NEW allowed-class statement that reuses an existing object name, with a consistent manifest, is NOT caught offline; only the scratch regeneration catches it`, () => {
    const r = verifyOnCopy(d, (tmp) => {
      const nm = /CREATE TRIGGER "([^"]+)"/.exec(readFileSync(last(tmp), 'utf8'));
      if (!nm) return consistentEdit(tmp, (t) => `${t}\nCREATE INDEX "${/CREATE (?:UNIQUE )?INDEX "([^"]+)"/.exec(t)[1]}" ON public."ZzSeededBypass" ("id");\n`, (x) => ({ indexes: x.indexes + 1 }));
      consistentEdit(tmp, (t) => `${t}\nCREATE TRIGGER "${nm[1]}" BEFORE INSERT ON public."ZzSeededBypass" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();\n`, (x) => ({ triggers: x.triggers + 1 }));
    });
    assert.equal(r.status, 0, 'if this starts failing, verify got stronger: update the PR note and turn this into a red test');
  });
  test(`${d}: red, a manifest whose schema fingerprint is stale (model changed, pair not regenerated) fails verify`, () => {
    const r = verifyOnCopy(d, (tmp) => { const f = join(tmp, `${d}.manifest.json`); const m = JSON.parse(readFileSync(f, 'utf8')); m.schemaFingerprint = 'stale'; writeFileSync(f, JSON.stringify(m)); });
    assert.equal(r.status, 1); assert.match(r.err, /derived schema changed since the pair was generated/);
  });
}

// --- scratch database run (Docker, loopback only) -----------------------------------------------------------------------
if (process.env.W657_SCRATCH === '1') {
  for (const d of committed) {
    test(`${d}: scratch install, ledger, counts, drift allowlist and mutants`, { timeout: 600000 }, () => {
      const out = execFileSync('node', ['scripts/data-split-baseline.mjs', 'scratch', d], { cwd: API, encoding: 'utf8', maxBuffer: 1 << 26 });
      assert.match(out, /scratch: ALL CHECKS PASSED/);
    });
  }
}

// --- criterion 7: CHECK golden (judge itself lives in backend-components; here only the wiring that needs no network) ------------------------------------------------
import { goldenFile, goldenOfflineProblems, judgePin, renderGolden } from './data-split-check-constraints.mjs';

test('criterion 7: libs.lock.json pins the shared judge by commit and file hash', () => {
  const p = judgePin();
  assert.match(p.ref, /^[0-9a-f]{40}$/);
  assert.match(p.sha256, /^[0-9a-f]{64}$/);
});

test('criterion 7: each committed golden has a count equal to its list and to the manifest, and every NOT VALID entry carries expires and reason', () => {
  for (const d of ['marketplace', 'platform']) {
    const manifest = JSON.parse(readFileSync(join(BASE, `${d}.manifest.json`), 'utf8'));
    assert.deepEqual(goldenOfflineProblems(BASE, d, manifest), []);
    for (const e of JSON.parse(readFileSync(goldenFile(BASE, d), 'utf8')).constraints) {
      if (e.validated === false) assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(e.expires) && e.reason?.trim(), `${e.table}.${e.name} needs expires and reason`);
      else assert.equal(e.expires, undefined);
    }
  }
});

test('criterion 7: goldenOfflineProblems fails for a missing file, a count that differs from the manifest and a count that differs from the list', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'crit7-'));
  try {
    const manifest = { expectedCounts: { checks: 2 } };
    assert.match(goldenOfflineProblems(tmp, 'marketplace', manifest)[0], /no committed/);
    const row = (n) => ({ table: 'T', name: n, definition: 'CHECK ((x > 0))', validated: true });
    writeFileSync(goldenFile(tmp, 'marketplace'), JSON.stringify({ count: 1, constraints: [row('a')] }));
    assert.match(goldenOfflineProblems(tmp, 'marketplace', manifest).join('\n'), /manifest expects 2/);
    writeFileSync(goldenFile(tmp, 'marketplace'), JSON.stringify({ count: 2, constraints: [row('a')] }));
    assert.match(goldenOfflineProblems(tmp, 'marketplace', manifest).join('\n'), /does not equal the 1 listed/);
    writeFileSync(goldenFile(tmp, 'marketplace'), 'nope');
    assert.match(goldenOfflineProblems(tmp, 'marketplace', manifest)[0], /not valid JSON/);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('criterion 7: renderGolden keeps expires and reason of a known NOT VALID entry and never invents them for a new one', () => {
  const rows = [
    { table: 'B', name: 'b_chk', definition: 'CHECK  ((x > 0))', validated: false },
    { table: 'A', name: 'a_chk', definition: 'CHECK ((x > 0))', validated: true },
    { table: 'C', name: 'c_chk', definition: 'CHECK ((x > 0))', validated: false },
  ];
  const prev = JSON.stringify({ count: 1, constraints: [{ table: 'B', name: 'b_chk', definition: 'x', validated: false, expires: '2027-03-31', reason: 'pending validate' }] });
  const g = JSON.parse(renderGolden(rows, prev));
  assert.deepEqual(g.constraints.map((e) => `${e.table}.${e.name}`), ['A.a_chk', 'B.b_chk', 'C.c_chk']);
  assert.equal(g.count, 3);
  assert.equal(g.constraints[1].expires, '2027-03-31');
  assert.equal(g.constraints[1].definition, 'CHECK ((x > 0))');
  assert.equal(g.constraints[2].expires, undefined);
  assert.equal(g.constraints[2].reason, undefined);
  assert.equal(renderGolden(rows, prev), renderGolden(rows.slice().reverse(), prev));
});
