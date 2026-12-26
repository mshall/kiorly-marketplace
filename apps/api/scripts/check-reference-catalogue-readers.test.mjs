// node --test scripts/check-reference-catalogue-readers.test.mjs   (W978, P12-06). Pure scanReaders with synthetic files, plus one real-tree run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanReaders, gather, ALLOW, SCAN_ROOTS } from './check-reference-catalogue-readers.mjs';

const f = (rel, text) => ({ rel, text });

test('a prisma delegate read outside the allow-list is a violation (red first)', () => {
  const r = scanReaders([f('apps/api/src/care/x.service.ts', 'return this.prisma.referenceItem.findMany({});')]);
  assert.deepEqual(r.violations.map((v) => [v.file, v.rule]), [['apps/api/src/care/x.service.ts', 'delegate']]);
});
test('raw SQL on a catalogue table, the service and a non-pure platform import are violations', () => {
  const r = scanReaders([f('apps/api/src/a.ts', 'q(`SELECT 1 FROM "ReferenceCatalogue"`)\nconst s: ReferenceCatalogueService;\nimport x from \'@kiorly/platform/reference-catalogue/reference-catalogue-public\';')]);
  assert.deepEqual(r.violations.map((v) => v.rule).sort(), ['platform-import', 'service', 'sql-table']);
});
test('the pure helpers table-reader and reference-mapping are not readers', () => {
  const r = scanReaders([f('apps/api/src/reference-catalogue/a.unit.spec.ts', "import { parseCsv } from '@kiorly/platform/reference-catalogue/table-reader';\nimport { buildRows } from '@kiorly/platform/reference-catalogue/reference-mapping';")]);
  assert.equal(r.violations.length, 0);
});
test('allow-listed files pass only for their listed rules', () => {
  const ok = scanReaders([f('apps/api/src/app.module.ts', "import { ReferenceCatalogueModule } from '@kiorly/platform/reference-catalogue/reference-catalogue-public';\nimports: [ReferenceCatalogueModule]")]);
  assert.equal(ok.violations.length, 0); assert.ok(ok.allowed.length >= 2);
  const bad = scanReaders([f('apps/api/src/app.module.ts', 'this.prisma.referenceItem.count()')]);
  assert.equal(bad.violations.length, 1);
});
test('the guard file itself and unrelated words are ignored', () => {
  const r = scanReaders([f('apps/api/scripts/check-reference-catalogue-readers.mjs', 'referenceItem'), f('apps/api/src/b.ts', 'const referenceDate = 1; // ReferenceError')]);
  assert.equal(r.violations.length, 0);
});
test('real tree: 0 unlisted readers and every allow-list entry still has a hit (STATIC claim of P12-05 and P12-06)', () => {
  const r = scanReaders(gather());
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.staleAllow, []);
  assert.ok(Object.keys(ALLOW).length >= 2);
});

test('W979 1: scan roots cover prisma, api scripts, ops and tools', () => {
  for (const r of ['apps/api/prisma', 'apps/api/scripts', 'apps/ops', 'tools']) assert.ok(SCAN_ROOTS.includes(r), r);
});
test('W979 2: the bare barrel import is a reader, the pure helpers still are not', () => {
  assert.equal(scanReaders([f('apps/api/src/a.ts', "import { X } from '@kiorly/platform/reference-catalogue';")]).violations[0]?.rule, 'platform-import');
  assert.equal(scanReaders([f('apps/api/src/a.ts', "import { X } from '@kiorly/platform/reference-catalogue/table-reader';")]).violations.length, 0);
});
test('W979 3: a source directory named vendor is scanned; only the top-level vendor is skipped', () => {
  const root = mkdtempSync(join(tmpdir(), 'w978-'));
  mkdirSync(join(root, 'apps/api/src/vendor'), { recursive: true }); mkdirSync(join(root, 'vendor'), { recursive: true });
  writeFileSync(join(root, 'apps/api/src/vendor/a.ts'), 'this.prisma.referenceItem.count();');
  writeFileSync(join(root, 'vendor/b.ts'), 'this.prisma.referenceItem.count();');
  const files = gather(root, ['apps/api/src', 'vendor']);
  assert.deepEqual(files.map((x) => x.rel), ['apps/api/src/vendor/a.ts']);
});
test('W979 4: the self-exemption is exact, a look-alike file name is scanned', () => {
  const r = scanReaders([f('apps/api/scripts/check-reference-catalogue-readers-extra.mjs', 'this.prisma.referenceItem.count();'), f('apps/api/scripts/check-reference-catalogue-readers.mjs', 'referenceItem')]);
  assert.deepEqual(r.violations.map((v) => v.file), ['apps/api/scripts/check-reference-catalogue-readers-extra.mjs']);
});
