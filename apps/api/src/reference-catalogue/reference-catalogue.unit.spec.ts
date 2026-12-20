import { crc32, deflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRows, detectMapping, parseDate } from '@kiorly/platform/reference-catalogue/reference-mapping';
import { parseCsv, readTable, readXlsx, TableReadError } from '@kiorly/platform/reference-catalogue/table-reader';

const fx = (n: string) => readFileSync(join(__dirname, '../../test/fixtures/reference', n));

/** Builds a minimal workbook in memory (TEST data only) so the XLSX reader is exercised without a binary fixture. */
function makeXlsx(rows: Array<Array<string | number>>, opts: { shared?: boolean; deflate?: boolean } = {}): Buffer {
  const strings: string[] = [];
  const cell = (v: string | number, r: number, c: number) => {
    const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
    if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
    if (opts.shared !== false) { let i = strings.indexOf(v); if (i < 0) { strings.push(v); i = strings.length - 1; } return `<c r="${ref}" t="s"><v>${i}</v></c>`; }
    return `<c r="${ref}" t="inlineStr"><is><t>${v.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</t></is></c>`;
  };
  const sheet = `<?xml version="1.0"?><worksheet><sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const files: Record<string, string> = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': sheet,
    ...(opts.shared !== false ? { 'xl/sharedStrings.xml': `<sst>${strings.map((s) => `<si><t>${s.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</t></si>`).join('')}</sst>` } : {}),
  };
  const parts: Buffer[] = []; const central: Buffer[] = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8'); const data = opts.deflate === false ? raw : deflateRawSync(raw); const method = opts.deflate === false ? 0 : 8; const nm = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(crc32(raw), 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    parts.push(lh, nm, data);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(crc32(raw), 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nm); offset += lh.length + nm.length + data.length;
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

describe('table reader', () => {
  it('parses CSV with BOM, quotes, doubled quotes, CRLF and detects the delimiter', () => {
    const r = parseCsv('﻿a;b;c\r\n"x;1";"he said ""hi""";3\r\n');
    expect(r.delimiter).toBe(';');
    expect(r.rows).toEqual([['a', 'b', 'c'], ['x;1', 'he said "hi"', '3']]);
    expect(parseCsv('a\tb\n1\t2').delimiter).toBe('\t');
  });
  it('refuses an unclosed quote, an empty file and a fake xlsx', () => {
    expect(() => readTable(Buffer.from('a,b\n"x,1'))).toThrow(TableReadError);
    expect(() => readTable(Buffer.alloc(0))).toThrow(/empty/i);
    expect(() => readTable(Buffer.from('a,b\n1,2'), 'x.xlsx')).toThrow(/not a workbook/i);
  });
  it('reads a workbook with shared strings, inline strings, numbers, sparse cells and Arabic text, deflated or stored', () => {
    const rows = [['Reg No', 'Trade Name', 'Trade Name (Arabic)', 'Pack'], ['TEST-1', 'TEST & <ONE>', 'اختبار', 12]];
    for (const o of [{}, { shared: false }, { deflate: false }]) {
      const t = readTable(makeXlsx(rows, o), 'f.xlsx');
      expect(t.format).toBe('xlsx'); expect(t.headers).toEqual(rows[0]); expect(t.rows).toEqual([['TEST-1', 'TEST & <ONE>', 'اختبار', '12']]);
    }
    expect(readXlsx(makeXlsx([['a', 'b'], ['x', 'y']]))).toEqual([['a', 'b'], ['x', 'y']]);
  });
});

describe('mapping and validation (TEST fixtures only)', () => {
  const build = (kind: 'DRUG_EG' | 'LAB_LOINC', name: string) => { const t = readTable(fx(name), name); const m = detectMapping(kind, t.headers); return { t, m, b: buildRows(kind, t.headers, t.rows, m, { sourceVersion: 'TEST 0.0' }) }; };
  it('maps EDA style headers by alias and stages every valid drug row without inventing values', () => {
    const { m, b } = build('DRUG_EG', 'TEST-drugs-v1.csv');
    expect(m.missingRequired).toEqual([]); expect(m.headerOf.edaRegNo).toBe('Reg No'); expect(m.headerOf.manufacturer).toBe('Company name');
    expect(b.errorCount).toBe(0); expect(b.rows).toHaveLength(3);
    const r = b.rows[0]!;
    expect(r.itemKey).toBe('TEST-REG-0001'); expect(r.nameAr).toBe('اختبار ألفا'); expect(r.payload.gtin).toBe('6299000000019'); expect(r.payload.regExpiry).toBe('2030-12-31');
    expect(r.payload.publicPrice).toBeNull(); expect(r.payload.atcCode).toBeNull(); // never filled from anywhere
    expect(b.rows[2]!.nameAr).toBeNull();
    expect(b.distinct.dosageForm!.map((x) => x.value).sort()).toEqual(['TEST-FORM-CAPSULE', 'TEST-FORM-SYRUP', 'TEST-FORM-TABLET']);
  });
  it('reports every problem of a bad file and stages only the clean rows', () => {
    const { b } = build('DRUG_EG', 'TEST-drugs-bad.csv');
    const codes = b.issues.map((x) => `${x.rowNo}:${x.code}`);
    expect(codes).toEqual(expect.arrayContaining(['3:MISSING_REG_NO', '4:DUPLICATE_KEY', '5:BAD_GTIN', '6:BAD_DATE', '7:PRICE_WITHOUT_SOURCE']));
    expect(b.errorCount).toBe(5); expect(b.rows.map((r) => r.itemKey)).toEqual(['TEST-REG-0001']);
  });
  it('a missing required column is one file-level error', () => {
    const m = detectMapping('DRUG_EG', ['Foo', 'Bar']); expect(m.missingRequired).toEqual(['edaRegNo', 'tradeNameEn']);
    expect(buildRows('DRUG_EG', ['Foo', 'Bar'], [['1', '2']], m, { sourceVersion: null }).issues[0]).toMatchObject({ rowNo: null, code: 'MISSING_COLUMN' });
  });
  it('an explicit mapping beats the alias and Arabic-Indic digits in keys are converted', () => {
    const m = detectMapping('DRUG_EG', ['Number', 'Label'], { edaRegNo: 'Number', tradeNameEn: 'Label' });
    const b = buildRows('DRUG_EG', ['Number', 'Label'], [['٠٠١٢', 'TEST X']], m, { sourceVersion: null });
    expect(b.rows[0]!.itemKey).toBe('0012');
  });
  it('LOINC: check digit, deprecated rows kept, third-party notice kept, Arabic layer on the row', () => {
    const { b } = build('LAB_LOINC', 'TEST-loinc-v1.csv');
    expect(b.errorCount).toBe(0); expect(b.rows).toHaveLength(4);
    expect(b.rows[0]!.nameAr).toBe('اختبار تحليل أ'); expect(b.rows[2]!.lifecycle).toBe('DEPRECATED');
    expect(b.rows[3]!.payload.externalCopyrightNotice).toMatch(/TEST third-party/);
    const bad = buildRows('LAB_LOINC', ['LOINC_NUM', 'LONG_COMMON_NAME'], [['990011-8', 'TEST x']], detectMapping('LAB_LOINC', ['LOINC_NUM', 'LONG_COMMON_NAME']), { sourceVersion: 'x' });
    expect(bad.issues[0]).toMatchObject({ code: 'BAD_LOINC_CHECK_DIGIT', severity: 'ERROR' });
  });
  it('dates: ISO, d/m/y, Excel serial; an impossible date is null', () => {
    expect(parseDate('2030-12-31')).toBe('2030-12-31'); expect(parseDate('31/12/2030')).toBe('2030-12-31'); expect(parseDate('46000')).toBe('2025-12-09'); expect(parseDate('2030-02-31')).toBeNull(); expect(parseDate('x')).toBeNull();
  });
  it('a row hash is stable and changes with any field', () => {
    const a = build('DRUG_EG', 'TEST-drugs-v1.csv').b.rows, c = build('DRUG_EG', 'TEST-drugs-v2.csv').b.rows;
    expect(a[0]!.rowHash).toBe(c[0]!.rowHash); expect(a[1]!.rowHash).not.toBe(c[1]!.rowHash);
  });
});
