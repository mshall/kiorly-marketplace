// W630: characterization of the migration of two private copies onto the shared `canonicalJson` (@kiorly/platform 0.34.0).
// The two LEGACY functions below are verbatim copies of the code that was deleted from seo-settings.schema.ts and lab-orders.service.ts,
// kept ONLY as the test oracle (the consumer-guard counts production copies, and this is a spec). Delete this file once stored checksums/digests are replayed in TEST.
import { createHash } from 'node:crypto';
import { stableJson } from './seo-settings.schema';
import { canonicalJson, orderDigest } from '../diagnostics/lab-orders.service';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
function legacyStableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(legacyStableJson).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${legacyStableJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
function legacyCanonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(legacyCanonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().filter((k) => (v as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${legacyCanonicalJson((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

// JSON data (what both consumers hash): integer-like keys, nesting, unicode, null, booleans, empty containers, __proto__ as a data key, surrogate pairs.
const jsonCorpus: unknown[] = [
  null, true, false, 0, -0, 1.5, 1e21, -1e-7, '', 'a"b\\c\n', 'كيورلي ✓ 😀 \u2028', '\ud83d',
  [], {}, [[]], [{}], [1, [2, [3, null]], { b: 1, a: [true] }],
  { b: 1, a: 2, 10: 'x', 2: 'y', '-1': 'z', '01': 'w', '1.5': 'v' },
  { '2': { '10': 1, '9': 2, b: [{ z: 1, y: { 3: 3, 20: 20 } }] } },
  { ar: { title: 'عيادة {name}' }, en: { title: 'Clinic {name}', description: null }, routes: { doctor: { indexable: false } } },
  JSON.parse('{"__proto__":{"x":1},"a":1}'),
  { 'é': 1, 'e': 2, 'Z': 3, 'a': 4, '\uffff': 5, '\ud83d\ude00': 6 },
  { tests: [{ code: 'CBC', nameEn: 'Complete blood count', fasting: false }, { code: 'GLU', nameEn: 'Glucose', fasting: true, specimenType: 'serum' }] },
];
// Generated nested objects/arrays for breadth (deterministic LCG, no Math.random).
let seed = 20261227;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const KEYS = ['a', 'b', 'B', '1', '2', '10', '20', 'é', 'z', '', ' ', '__proto__x'];
function gen(d: number): unknown {
  const r = rnd();
  if (d <= 0 || r < 0.25) return [null, true, false, 0, 7, -3.25, 'x', 'ي', '"', 1e21][Math.floor(rnd() * 10)];
  if (r < 0.6) return Array.from({ length: Math.floor(rnd() * 4) }, () => gen(d - 1));
  const o: Obj = {};
  for (let i = Math.floor(rnd() * 5); i > 0; i--) o[KEYS[Math.floor(rnd() * KEYS.length)]] = gen(d - 1);
  return o;
}
for (let i = 0; i < 500; i++) jsonCorpus.push(gen(4));

describe('W630: stableJson (SEO) and canonicalJson (lab orders) now delegate to the shared canonicalJson', () => {
  it('SEO stableJson is byte-identical to the deleted private copy on the JSON corpus (incl. integer-like keys)', () => {
    for (const v of jsonCorpus) expect(stableJson(v)).toBe(legacyStableJson(v));
    expect(stableJson({ 10: 'a', 2: 'b' })).toBe('{"10":"a","2":"b"}'); // string order, as before
  });
  it('lab-order canonicalJson is byte-identical to the deleted private copy on the JSON corpus, and so are the sha256 digests', () => {
    for (const v of jsonCorpus) {
      expect(canonicalJson(v)).toBe(legacyCanonicalJson(v));
      expect(createHash('sha256').update(canonicalJson(v)).digest('hex')).toBe(createHash('sha256').update(legacyCanonicalJson(v)).digest('hex'));
    }
  });
  it('lab-order canonicalJson still omits undefined properties and keeps NaN/Infinity as null (nonFinite: null), like the old copy', () => {
    const v = { a: undefined, b: 1, c: [NaN, Infinity, -Infinity], d: { e: undefined } };
    expect(canonicalJson(v)).toBe(legacyCanonicalJson(v));
    expect(canonicalJson(v)).toBe('{"b":1,"c":[null,null,null],"d":{}}');
    expect(stableJson({ c: [NaN, Infinity] })).toBe(legacyStableJson({ c: [NaN, Infinity] }));
  });
  it('orderDigest is unchanged for a fixed order (golden vector computed from the legacy copy)', () => {
    const s = { labOrderId: 'kx_lord_abc123', version: 2, patientRef: 'p-1', clinicId: 'c-1', issuedAt: '2026-12-27T00:00:00.000Z', priority: 'URGENT', collectionType: 'HOME', tests: [{ code: 'CBC', nameEn: 'CBC', fasting: undefined, nameAr: 'صورة دم' }], prescriberId: undefined };
    expect(orderDigest(s)).toBe(createHash('sha256').update(legacyCanonicalJson(s)).digest('hex'));
  });
  // Documented, intentional non-equalities of the OLD copies on values that JSON data cannot hold (see CANONICAL_JSON_CONSOLIDATION_2026-12-27.md section 2).
  // Neither consumer can reach these: SEO payloads are JSON request bodies; lab-order tests are built by validated string/boolean fields.
  it('documents the edge values where the old copies wrote invalid JSON and the shared function writes valid JSON', () => {
    expect(legacyStableJson({ a: undefined })).toBe('{"a":undefined}'); expect(stableJson({ a: undefined })).toBe('{}');
    expect(legacyCanonicalJson([undefined, 1])).toBe('[,1]'); expect(canonicalJson([undefined, 1])).toBe('[null,1]');
  });
});
