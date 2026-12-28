// Offline tests for the T10 growth SQL execution judge: no docker, no database, no network.
// Run: node --test scripts/ah-c2/growth-sql-execution.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AUDIT_EVENT, BASELINE_DIR, COUNT_SQL, FIXTURE_SQL, OUTBOX_MODE, envelopeProblems, judge, main } from './growth-sql-execution.scratch.mjs';

const ids = (s, t, c) => ({ sessions: s, turns: t, toolCalls: c });
const ALL = ids(['t10-s-exp', 't10-s-keep', 't10-s-sub'], ['t10-t-exp', 't10-t-keep', 't10-t-sub'], ['t10-tc-exp', 't10-tc-keep', 't10-tc-sub']);
const failed = (k) => judge(k.kind, k.m).filter((c) => !c.ok).map((c) => c.id.split(' ')[0]);
const AUDITLOG_MISSING = { ok: false, sqlstate: '42P01', message: 'relation "AuditLog" does not exist' };
const at = '2026-12-28T04:17:00.123Z';
const event = (action, resource, resourceId, id = `a-${action}`) => ({ aggregateType: 'AuditLog', aggregateId: 'kiorly', target: 'DB:PLATFORM', status: 'PENDING', dedupeKey: `audit:${id}`,
  payload: { sourceDb: 'MARKETPLACE', targets: ['PLATFORM'], data: { v: 1, profile: 'actor', row: { id, actor: 'system:growth', action, resource, resourceId, metadata: { n: 1 }, createdAt: at } } } });
const PURGE_EVENTS = [event('growth.purge_expired', 'GrowthRetention', null), event('growth.purge_expired_v2', 'GrowthRetention', null)];
const SUB_HASH = createHash('sha256').update('t10-sub-1', 'utf8').digest('hex');

test('the installed baseline is the committed MARKETPLACE pair and the fixtures touch only t10- rows and the audit event type', () => {
  assert.deepEqual(readdirSync(BASELINE_DIR).filter((d) => existsSync(join(BASELINE_DIR, d, 'migration.sql'))).sort(), ['00000000000000_baseline', '00000000000001_baseline_supplement']);
  assert.equal(AUDIT_EVENT, 'xdb.audit.recorded.v1');
  for (const stmt of FIXTURE_SQL.split(';').map((s) => s.trim()).filter((s) => s.startsWith('DELETE'))) assert.match(stmt, /LIKE 't10-%'|"type" = 'xdb\.audit\.recorded\.v1'/);
  assert.doesNotMatch(FIXTURE_SQL + COUNT_SQL, /DROP|TRUNCATE|ALTER/i);
});

test('purge: the contract holds only when the call commits, deletes the expired rows, keeps the controls and writes two audit events', () => {
  const good = { call: { ok: true }, after: { ...ids(['t10-s-keep', 't10-s-sub'], ['t10-t-keep', 't10-t-sub'], ['t10-tc-keep', 't10-tc-sub']), auditEvents: 2, events: PURGE_EVENTS, auditLogTable: false } };
  assert.deepEqual(failed({ kind: 'purge', m: good }), []);
  assert.deepEqual(failed({ kind: 'purge', m: { call: AUDITLOG_MISSING, after: { ...ALL, auditEvents: 0, events: [], auditLogTable: false } } }), ['A1', 'A2', 'A3', 'A5']);
  assert.deepEqual(failed({ kind: 'purge', m: { ...good, after: { ...good.after, events: [PURGE_EVENTS[1], PURGE_EVENTS[0]] } } }), ['A5']);
  assert.deepEqual(failed({ kind: 'purge', m: { ...good, after: { ...good.after, sessions: [] } } }), ['A2b']);
  assert.deepEqual(failed({ kind: 'purge', m: { ...good, after: { ...good.after, auditLogTable: true, auditLogRows: 2 } } }), ['A4']);
});

test('erase: the subject cascade goes, the other subject stays, one audit event', () => {
  const good = { call: { ok: true }, after: { ...ids(['t10-s-exp', 't10-s-keep'], ['t10-t-exp', 't10-t-keep'], ['t10-tc-exp', 't10-tc-keep']), auditEvents: 1, events: [event('growth.erase_subject', 'GrowthSubject', SUB_HASH)], auditLogTable: false } };
  assert.deepEqual(failed({ kind: 'erase', m: good }), []);
  assert.deepEqual(failed({ kind: 'erase', m: { call: AUDITLOG_MISSING, after: { ...ALL, auditEvents: 0, events: [], auditLogTable: false } } }), ['B1', 'B2', 'B3', 'B5']);
  assert.deepEqual(failed({ kind: 'erase', m: { ...good, after: { ...good.after, events: [event('growth.erase_subject', 'GrowthSubject', 't10-sub-1')] } } }), ['B5']); // the sub in the clear is refused
  assert.deepEqual(failed({ kind: 'erase', m: { ...good, after: { ...good.after, toolCalls: ['t10-tc-exp', 't10-tc-keep', 't10-tc-sub'] } } }), ['B2']);
});

test('abort: only the injected failure counts, and every row and no event must survive', () => {
  const good = { call: { ok: false, sqlstate: 'P0001', message: 'T10 injected outbox failure' }, after: { ...ALL, auditEvents: 0, auditLogTable: false } };
  assert.deepEqual(failed({ kind: 'abort', m: good }), []);
  assert.deepEqual(failed({ kind: 'abort', m: { ...good, call: AUDITLOG_MISSING } }), ['C1']);
  assert.deepEqual(failed({ kind: 'abort', m: { ...good, after: { ...ALL, turns: ['t10-t-keep'], auditEvents: 1 } } }), ['C2', 'C3']);
});

test('off: mode off must keep the AuditLog insert (42P01 on this database) and roll the whole call back', () => {
  const good = { call: AUDITLOG_MISSING, after: { ...ALL, auditEvents: 0, events: [], auditLogTable: false } };
  assert.deepEqual(failed({ kind: 'off', m: good }), []);
  assert.deepEqual(failed({ kind: 'off', m: { call: { ok: true }, after: { ...good.after, auditEvents: 2 } } }), ['D1', 'D3']); // off silently writing the outbox is a contract break
  assert.deepEqual(failed({ kind: 'off', m: { ...good, after: { ...good.after, sessions: ['t10-s-keep'] } } }), ['D2']);
});

test('envelope: every field the owner checks is pinned; one wrong field is one problem', () => {
  const e = event('growth.purge_expired', 'GrowthRetention', null);
  assert.deepEqual(envelopeProblems(e), []);
  const bad = (patch) => envelopeProblems(JSON.parse(JSON.stringify({ ...e, ...patch })));
  assert.deepEqual(bad({ target: 'DB:MARKETPLACE' }), ['target']);
  assert.deepEqual(bad({ dedupeKey: 'audit:other' }), ['id/dedupeKey']);
  assert.deepEqual(envelopeProblems({ ...e, payload: { ...e.payload, data: { ...e.payload.data, row: { ...e.payload.data.row, createdAt: '2026-12-28 04:17:00' } } } }), ['createdAt']);
  assert.deepEqual(envelopeProblems({ ...e, payload: { ...e.payload, data: { ...e.payload.data, profile: undefined } } }), ['version/profile']);
  assert.deepEqual(envelopeProblems({ ...e, payload: { ...e.payload, data: { ...e.payload.data, row: { ...e.payload.data.row, tenantId: 't' } } } }), ['row columns']);
  assert.equal(OUTBOX_MODE, "SELECT set_config('kx.audit_outbox_mode', 'outbox', true);");
});

test('main exits 3 without docker and 2 on an unknown argument, touching nothing', async () => {
  const calls = [];
  const deps = { sh: (cmd, args) => { calls.push([cmd, ...args].join(' ')); throw new Error('docker: not found'); }, sleep: async () => {}, log: () => {} };
  assert.equal(await main([], deps), 3);
  assert.deepEqual(calls, ['docker version --format {{.Server.Version}}']);
  assert.equal(await main(['--bogus'], deps), 2);
});
