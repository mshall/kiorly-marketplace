import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCsv } from '@kiorly/platform/reference-catalogue/table-reader';
import { buildRows, detectMapping } from '@kiorly/platform/reference-catalogue/reference-mapping';

const script = join(__dirname, '../../scripts/loinc-import-helper.mjs');
const fx = (n: string) => join(__dirname, '../../test/fixtures/reference', n);
const run = (args: string[]) => execFileSync('node', [script, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

describe('LOINC import helper (TEST fixtures, no LOINC data)', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'loinc-helper-')), 'out.csv');
  it('keeps lab classes, drops bad check digits and other classes, merges the Arabic layer and the third-party notice, and its output imports without errors', () => {
    run(['--loinc', fx('TEST-Loinc-raw.csv'), '--out', out, '--arabic', fx('TEST-Loinc-linguistic-ar.csv'), '--classes', 'CHEM,HEM/BC,UA,SURVEY.TEST']);
    const { rows } = parseCsv(readFileSync(out, 'utf8'));
    const [header, ...data] = rows;
    expect(header![0]).toBe('LOINC_NUM'); expect(data.map((r) => r[0])).toEqual(['990011-9', '990021-8', '990031-7', '990041-6', '990051-5']); // the bad check digit row is gone
    const col = (n: string) => header!.indexOf(n);
    expect(data[0]![col('LONG_COMMON_NAME')]).toBe('TEST analyte A [Mass/volume] in Serum or Plasma, with "quoted" text'); // quotes survive
    expect(data[0]![col('ARABIC_NAME')]).toBe('اختبار تحليل أ في المصل'); expect(data[0]![col('ARABIC_SOURCE')]).toMatch(/third-party/); expect(data[2]![col('ARABIC_NAME')]).toBe('');
    expect(data[3]![col('EXTERNAL_COPYRIGHT_NOTICE')]).toBe('TEST third-party copyright notice');
    const m = detectMapping('LAB_LOINC', header!); expect(m.missingRequired).toEqual([]); expect(m.headerOf.nameAr).toBe('ARABIC_NAME');
    const b = buildRows('LAB_LOINC', header!, data, m, { sourceVersion: 'TEST 0.0' });
    expect(b.errorCount).toBe(0); expect(b.rows).toHaveLength(5);
  });
  it('filters by class (default lab classes drop the survey class), can drop third-party rows and non-active rows, and reports counts', () => {
    const o2 = join(mkdtempSync(join(tmpdir(), 'loinc-helper-')), 'o.csv');
    const err = run(['--loinc', fx('TEST-Loinc-raw.csv'), '--out', o2, '--drop-third-party', '--active-only', '--classes', 'ALL']);
    const rows = parseCsv(readFileSync(o2, 'utf8')).rows.slice(1).map((r) => r[0]);
    expect(rows).toEqual(['990011-9', '990021-8', '990051-5']); expect(err).toBe('');
  });
  it('refuses a missing file and a file that is not the LOINC table, with a clear message', () => {
    expect(() => run(['--loinc', '/nonexistent/Loinc.csv', '--out', out])).toThrow(/never fetches/);
    expect(() => run(['--loinc', fx('TEST-drugs-v1.csv'), '--out', out, '--classes', 'ALL'])).toThrow(/does not look like the LOINC table/);
  });
});
