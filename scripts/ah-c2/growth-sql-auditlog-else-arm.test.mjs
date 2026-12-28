// Q-090 structural guard (coordinator ruling 20261228T0600Z, Conflict 1 Option A). Offline: node --test scripts/ah-c2/growth-sql-auditlog-else-arm.test.mjs
// In growth_erase_subject, growth_purge_expired and growth_purge_expired_v2, every "AuditLog" reference sits in the ELSE arm of
// `IF growth_audit_outbox_mode() = 'outbox' THEN ... ELSE ... END IF` (the mode-off arm), and growth_audit_outbox_mode() defaults to 'off'.
// Checked on the latest definition in the legacy history and in the split marketplace history, and in the generated marketplace and platform
// baseline supplements (regenerated, never hand-edited, so drift there fails here too).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PRISMA = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'api', 'prisma');
const GUARDED = ['growth_erase_subject', 'growth_purge_expired', 'growth_purge_expired_v2'];
const MODE_FN = 'growth_audit_outbox_mode';

/** Same-length blanking keeps offsets: comments always, string literals when asked. */
const blankComments = (s) => s.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const blankStrings = (s) => s.replace(/'(?:[^']|'')*'/g, (m) => ' '.repeat(m.length));

/** Every `CREATE [OR REPLACE] FUNCTION [public.]name(` definition in `sql`, in order: the dollar-quoted body. */
export function functionBodies(sql, name) {
  const out = [];
  const head = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:"?public"?\\.)?"?${name}"?\\s*\\(`, 'gi');
  for (const m of sql.matchAll(head)) {
    const as = /\bAS\s+(\$\w*\$)/g;
    as.lastIndex = m.index + m[0].length;
    const a = as.exec(sql);
    assert.ok(a, `${name}: no dollar-quoted body`);
    const start = a.index + a[0].length;
    const end = sql.indexOf(a[1], start);
    assert.ok(end > start, `${name}: unterminated body`);
    out.push(sql.slice(start, end));
  }
  return out;
}

/** [start, end) offsets of the ELSE arm of each `IF growth_audit_outbox_mode() = 'outbox' THEN` block of a plpgsql body. */
export function modeOffArms(body) {
  const code = blankStrings(blankComments(body));
  const lit = blankComments(body);
  const tokens = [...code.matchAll(/\b(END\s+IF|END\s+LOOP|END\s+CASE|END|IF|ELSIF|ELSE|CASE|LOOP|BEGIN)\b/gi)].map((t) => ({ kw: t[1].toUpperCase().replace(/\s+/g, ' '), at: t.index, end: t.index + t[0].length }));
  const arms = [];
  const stack = [];
  for (let i = 0; i < tokens.length; i++) {
    const { kw, at, end } = tokens[i];
    if (kw === 'IF') {
      if (/^\s+(NOT\s+)?EXISTS\b/i.test(code.slice(end))) continue;
      const isMode = /^IF\s+growth_audit_outbox_mode\(\)\s*=\s*'outbox'\s+THEN\b/i.test(lit.slice(at));
      stack.push({ kind: 'IF', isMode, elseAt: -1 });
    } else if (kw === 'CASE' || kw === 'BEGIN') stack.push({ kind: kw === 'CASE' ? 'CASE' : 'BEGIN' });
    else if (kw === 'LOOP') stack.push({ kind: 'LOOP' });
    else if (kw === 'ELSE' || kw === 'ELSIF') {
      const top = stack[stack.length - 1];
      if (top?.kind === 'IF' && top.isMode) {
        if (kw === 'ELSIF' || top.elseAt >= 0) top.isMode = false; // an ELSIF makes the arm conditional on something other than mode off
        else top.elseAt = end;
      }
    } else if (kw === 'END IF') {
      const top = stack.pop();
      assert.equal(top?.kind, 'IF', `unbalanced END IF at ${at}`);
      if (top.isMode && top.elseAt >= 0) arms.push([top.elseAt, at]);
    } else if (kw === 'END LOOP') { const top = stack.pop(); assert.equal(top?.kind, 'LOOP', `unbalanced END LOOP at ${at}`); }
    else if (kw === 'END CASE') { const top = stack.pop(); assert.equal(top?.kind, 'CASE', `unbalanced END CASE at ${at}`); }
    else { const top = stack.pop(); assert.ok(top && (top.kind === 'CASE' || top.kind === 'BEGIN'), `unbalanced END at ${at}`); }
  }
  assert.equal(stack.length, 0, 'unclosed IF/CASE/LOOP/BEGIN');
  return arms;
}

/** "AuditLog" references of a body that are outside every mode-off ELSE arm, plus whether the body has such an arm at all. */
export function auditLogOutsideElse(body) {
  const arms = modeOffArms(body);
  const refs = [...blankComments(body).matchAll(/"?\bAuditLog\b"?/g)].map((m) => m.index);
  const outside = refs.filter((at) => !arms.some(([s, e]) => at >= s && at < e)).map((at) => body.slice(Math.max(0, body.lastIndexOf('\n', at) + 1), body.indexOf('\n', at) >>> 0).trim());
  return { arms: arms.length, refs: refs.length, outside };
}

/** The mode function maps unset and '' to 'off', 'outbox' to 'outbox' and raises on anything else. */
const MODE_SHAPE = /^DECLARE v text := coalesce\(current_setting\('kx\.audit_outbox_mode', true\), ''\); BEGIN IF v = '' OR v = 'off' THEN RETURN 'off'; END IF; IF v = 'outbox' THEN RETURN 'outbox'; END IF; RAISE EXCEPTION '[^']*', v USING ERRCODE = '22023'; END$/;
export const modeDefaultsOff = (body) => MODE_SHAPE.test(blankComments(body).replace(/\s+/g, ' ').trim());

const latestIn = (dir, name) => {
  let last = null;
  for (const d of readdirSync(dir).sort()) {
    const f = join(dir, d, 'migration.sql');
    if (!existsSync(f)) continue;
    const bodies = functionBodies(readFileSync(f, 'utf8'), name);
    if (bodies.length) last = { source: d, body: bodies[bodies.length - 1] };
  }
  return last;
};
const inFile = (rel) => (name) => {
  const bodies = functionBodies(readFileSync(join(PRISMA, rel), 'utf8'), name);
  return bodies.length ? { source: rel, body: bodies[bodies.length - 1] } : null;
};
const SOURCES = {
  'legacy history (latest definition)': (name) => latestIn(join(PRISMA, 'migrations'), name),
  'split marketplace history (latest definition)': (name) => latestIn(join(PRISMA, 'split', 'marketplace', 'migrations'), name),
  'marketplace baseline supplement': inFile('split/baseline/marketplace/migrations/00000000000001_baseline_supplement/migration.sql'),
  'platform baseline supplement': inFile('split/baseline/platform/migrations/00000000000002_baseline_supplement/migration.sql'),
};

for (const [label, find] of Object.entries(SOURCES)) {
  test(`${label}: every "AuditLog" reference of the three growth functions is in the ELSE (mode off) arm of growth_audit_outbox_mode()`, () => {
    for (const name of GUARDED) {
      const def = find(name);
      assert.ok(def, `${label}: ${name} is not defined`);
      const r = auditLogOutsideElse(def.body);
      assert.ok(r.arms >= 1, `${label}: ${name} (${def.source}) has no IF growth_audit_outbox_mode() = 'outbox' THEN ... ELSE ... END IF block`);
      assert.deepEqual(r.outside, [], `${label}: ${name} (${def.source}) references AuditLog outside the mode-off ELSE arm`);
    }
  });
  test(`${label}: growth_audit_outbox_mode() defaults to 'off' (unset and '' are off, only 'outbox' is outbox, anything else raises)`, () => {
    const def = find(MODE_FN);
    assert.ok(def, `${label}: ${MODE_FN} is not defined`);
    assert.ok(modeDefaultsOff(def.body), `${label}: ${MODE_FN} (${def.source}) no longer defaults to 'off':\n${def.body}`);
  });
}

test('detector: a reference after END IF, in the THEN arm, behind a flipped or ELSIF condition, or with no mode block is outside; nested IF and CASE inside the arm are fine', () => {
  const ok = `BEGIN IF growth_audit_outbox_mode() = 'outbox' THEN PERFORM 1; ELSE IF x THEN y := CASE WHEN a THEN 1 ELSE 2 END; END IF; INSERT INTO "AuditLog" VALUES (1); END IF; RETURN 1; END`;
  assert.deepEqual(auditLogOutsideElse(ok), { arms: 1, refs: 1, outside: [] });
  assert.equal(auditLogOutsideElse(ok.replace('END IF; RETURN', 'END IF; INSERT INTO "AuditLog" VALUES (2); RETURN')).outside.length, 1);
  assert.equal(auditLogOutsideElse(`BEGIN IF growth_audit_outbox_mode() = 'outbox' THEN INSERT INTO "AuditLog" VALUES (1); ELSE PERFORM 1; END IF; END`).outside.length, 1);
  assert.equal(auditLogOutsideElse(`BEGIN IF growth_audit_outbox_mode() = 'off' THEN PERFORM 1; ELSE INSERT INTO "AuditLog" VALUES (1); END IF; END`).outside.length, 1);
  assert.equal(auditLogOutsideElse(`BEGIN IF growth_audit_outbox_mode() = 'outbox' THEN PERFORM 1; ELSIF z THEN PERFORM 2; ELSE INSERT INTO "AuditLog" VALUES (1); END IF; END`).outside.length, 1);
  assert.deepEqual(auditLogOutsideElse(`BEGIN INSERT INTO "AuditLog" VALUES (1); END`), { arms: 0, refs: 1, outside: ['BEGIN INSERT INTO "AuditLog" VALUES (1); END'] });
  assert.deepEqual(auditLogOutsideElse(`BEGIN -- INSERT INTO "AuditLog"\n PERFORM 'else end if'; END`), { arms: 0, refs: 0, outside: [] });
});

test('detector: the mode default shape rejects an unset or empty value mapped to outbox, a non-empty coalesce default and a missing RAISE', () => {
  const good = `DECLARE v text := coalesce(current_setting('kx.audit_outbox_mode', true), ''); BEGIN IF v = '' OR v = 'off' THEN RETURN 'off'; END IF; IF v = 'outbox' THEN RETURN 'outbox'; END IF; RAISE EXCEPTION 'x', v USING ERRCODE = '22023'; END`;
  assert.equal(modeDefaultsOff(good), true);
  assert.equal(modeDefaultsOff(good.replace(`THEN RETURN 'off'`, `THEN RETURN 'outbox'`)), false);
  assert.equal(modeDefaultsOff(good.replace(`true), '')`, `true), 'outbox')`)), false);
  assert.equal(modeDefaultsOff(good.replace(/RAISE EXCEPTION[^;]*;/, `RETURN 'off';`)), false);
});
