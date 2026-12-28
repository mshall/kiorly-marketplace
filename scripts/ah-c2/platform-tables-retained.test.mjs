// T8 platform-tables-retained, AH-C2 Assistant cluster note section 8 (Q-068 folded into Q-090). Offline: node --test scripts/ah-c2/platform-tables-retained.test.mjs
// The cluster moved to MARKETPLACE additively: PLATFORM keeps its copy of the 7 Assistant tables until a founder-approved cleanup, and rollback is a placement
// revert with no PLATFORM DROP. So no PLATFORM split migration may drop, truncate or rename one of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLATFORM_MIGRATIONS = join(REPO, 'apps', 'api', 'prisma', 'split', 'platform', 'migrations');
const ASSISTANT_TABLES = ['AssistantConfirmation', 'AssistantCostDimDaily', 'AssistantEscalation', 'AssistantLink', 'AssistantSession', 'AssistantToolCall', 'AssistantTurn'];

const stripComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
const DESTRUCTIVE = /^\s*(?:DROP\s+TABLE|TRUNCATE(?:\s+TABLE)?|ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(?:"?public"?\.)?"?(\w+)"?\s+RENAME\s+TO)\b/i;

/** Statements that drop, truncate or rename one of the 7 Assistant tables. */
export function assistantTableLosses(sql) {
  const out = [];
  for (const stmt of stripComments(sql).split(';')) {
    const m = stmt.match(DESTRUCTIVE);
    if (!m) continue;
    const named = m[1] ? [m[1]] : ASSISTANT_TABLES.filter((t) => new RegExp(`(^|[^\\w])"?${t}"?([^\\w]|$)`).test(stmt.slice(m[0].length)));
    for (const t of named) if (ASSISTANT_TABLES.includes(t)) out.push({ table: t, statement: stmt.trim().replace(/\s+/g, ' ') });
  }
  return out;
}

test('the PLATFORM split migrations directory exists (so the scan below is not vacuous)', () => {
  assert.ok(existsSync(PLATFORM_MIGRATIONS) && statSync(PLATFORM_MIGRATIONS).isDirectory(), `missing ${PLATFORM_MIGRATIONS}`);
  assert.ok(readdirSync(PLATFORM_MIGRATIONS).some((d) => existsSync(join(PLATFORM_MIGRATIONS, d, 'migration.sql'))), 'no migration.sql under the PLATFORM split migrations');
});

test('platform-tables-retained: no PLATFORM split migration drops, truncates or renames an Assistant table', () => {
  const hits = [];
  for (const d of readdirSync(PLATFORM_MIGRATIONS).sort()) {
    const f = join(PLATFORM_MIGRATIONS, d, 'migration.sql');
    if (existsSync(f)) for (const h of assistantTableLosses(readFileSync(f, 'utf8'))) hits.push(`${d}: ${h.statement}`);
  }
  assert.deepEqual(hits, []);
});

test('detector: quoted, schema-qualified, IF EXISTS, multi-table, TRUNCATE and RENAME forms are caught; other tables, comments and the Usage table are not', () => {
  const tables = (sql) => assistantTableLosses(sql).map((h) => h.table);
  assert.deepEqual(tables('DROP TABLE "AssistantTurn";'), ['AssistantTurn']);
  assert.deepEqual(tables('DROP TABLE IF EXISTS public."AssistantLink" CASCADE;'), ['AssistantLink']);
  assert.deepEqual(tables('drop table "Foo", "AssistantSession";'), ['AssistantSession']);
  assert.deepEqual(tables('TRUNCATE "AssistantToolCall";'), ['AssistantToolCall']);
  assert.deepEqual(tables('ALTER TABLE "AssistantEscalation" RENAME TO "AssistantEscalation_old";'), ['AssistantEscalation']);
  assert.deepEqual(tables('DROP TABLE "AssistantUsageDaily"; DROP TABLE "Foo"; ALTER TABLE "AssistantTurn" ADD COLUMN "x" TEXT;'), []);
  assert.deepEqual(tables('-- DROP TABLE "AssistantTurn";\n/* DROP TABLE "AssistantLink"; */ SELECT 1;'), []);
});
