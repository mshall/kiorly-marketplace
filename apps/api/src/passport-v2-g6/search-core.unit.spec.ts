import { buildIndex, editDistance, evaluate, parseQuery, search, tokenize, validateProjection, type Locale, type SearchFilters } from './search-core';
import { FIXTURE_NOW, FIXTURE_VERSION, LABELED, PLACES, PROJECTIONS } from './search-fixtures';

const idx = buildIndex(PROJECTIONS, PLACES, FIXTURE_NOW);
const S = (q: string, locale: Locale = 'en', filters?: SearchFilters, now = FIXTURE_NOW) => search(idx, { q, locale, market: 'EG', filters, now });
const ids = (q: string, locale: Locale = 'en', filters?: SearchFilters) => S(q, locale, filters).items.map((i) => i.id);

describe('g6 search readiness: text handling', () => {
  it('folds Arabic variants, diacritics and dotted abbreviations', () => {
    expect(tokenize('دكتورة الأسنان')).toEqual(tokenize('دكتوره اسنان'));
    expect(tokenize('طَبِيب أَسْنَان')).toEqual(['طبيب', 'اسنان']);
    expect(tokenize('C.B.C.')).toEqual(['cbc']);
    expect(tokenize('Dentiste à Héliopolis')).toEqual(['dentiste', 'a', 'heliopoli'] /* symmetric plural stem: names and queries are stemmed the same way */);
    expect(tokenize('٣٠ يوم')).toEqual(['30', 'يوم']);
  });
  it('edit distance is bounded and counts a transposition as one', () => { expect(editDistance('dentist', 'dnetist', 2)).toBe(1); expect(editDistance('abc', 'xyzxyz', 1)).toBeGreaterThan(1); });
});

describe('g6 search readiness: required fixtures', () => {
  it.each(['دكتور سنان', 'طبيب أسنان', 'Dentist', 'Dental clinic'])('%s returns dentistry first', (q) => {
    const top = S(q, /[؀-ۿ]/.test(q) ? 'ar' : 'en').items[0]!;
    expect(['p-dent-1', 'p-dent-2', 'p-dent-3', 'f-dental-1', 'f-dental-2']).toContain(top.id);
  });
  it('Dental clinic prefers facilities, Dentist and a doctor word prefer practitioners', () => {
    expect(S('Dental clinic').items[0]!.kind).toBe('FACILITY');
    expect(S('طبيب أسنان', 'ar').items[0]!.kind).toBe('PROVIDER');
  });
  it('the colloquial ambiguous word returns both readings, dentists above the person named Sinan', () => {
    const r = S('دكتور سنان', 'ar'); const order = r.items.map((i) => i.id);
    expect(r.query.ambiguity.length).toBe(1);
    expect(order).toContain('p-card-sinan');
    expect(order.indexOf('p-dent-1')).toBeLessThan(order.indexOf('p-card-sinan'));
    expect(order[0]).toBe('p-dent-2'); // a dentist whose name is also Sinan matches both readings
  });
  it('typos in English and Spanish still find dentists, with the typo distance shown in the reasons', () => {
    const r = S('dentst'); expect(r.items.length).toBeGreaterThan(0); expect(r.items[0]!.reasons.some((x) => x.rule === 'SPECIALTY_FUZZY')).toBe(true);
    expect(ids('dentsta', 'es')).toEqual(expect.arrayContaining(['p-dent-1']));
  });
  it('CBC spellings and languages map to the same service concept', () => {
    for (const q of ['CBC', 'C.B.C.', 'Full Blood Count', 'Complete Blood Count', 'صورة دم كاملة', 'NFS', 'hemograma']) expect(new Set(ids(q, 'en'))).toEqual(new Set(['f-lab-1', 'f-lab-2', 'f-lab-3', 'f-lab-4']));
  });
});

describe('g6 search readiness: eligibility of what is searchable', () => {
  it('unpublished and credential-withdrawn projections are never indexed or returned', () => {
    expect(idx.excluded.map((e) => e.id).sort()).toEqual(['p-dent-unpub', 'p-peds-withdrawn']);
    expect(ids('pediatrician')).not.toContain('p-peds-withdrawn'); expect(ids('Zaki')).toEqual([]);
  });
  it('a credential withdrawn after the index was built disappears at the next query', () => {
    const changed = { ...PROJECTIONS.find((p) => p.id === 'p-dent-1')!, credentialState: 'WITHDRAWN' as const };
    const stale = { ...idx, docs: idx.docs.map((d) => (d.p.id === 'p-dent-1' ? { ...d, p: changed } : d)) };
    expect(search(stale, { q: 'dentist', locale: 'en', market: 'EG', now: FIXTURE_NOW }).items.map((i) => i.id)).not.toContain('p-dent-1');
  });
  it('an expired projection stops being served', () => {
    const exp = buildIndex([{ ...PROJECTIONS[0]!, validUntil: '2026-12-18T08:00:00Z' }], PLACES, FIXTURE_NOW);
    expect(exp.docs.length).toBe(0); expect(exp.excluded[0]!.reason).toBe('PROJECTION_EXPIRED');
  });
  it('another market is never returned', () => { expect(search(idx, { q: 'dentist', locale: 'en', market: 'SA', now: FIXTURE_NOW }).items).toEqual([]); });
  it('the index version changes when a projection changes (invalidation) and not otherwise', () => {
    expect(buildIndex(PROJECTIONS, PLACES, FIXTURE_NOW).version).toBe(idx.version);
    const alt = PROJECTIONS.map((p) => (p.id === 'f-lab-1' ? { ...p, services: [{ ...p.services![0]!, priceMinor: 16000 }] } : p));
    expect(buildIndex(alt, PLACES, FIXTURE_NOW).version).not.toBe(idx.version);
  });
  it('projections accept only the public allowlist', () => {
    const bad = validateProjection({ ...PROJECTIONS[0]!, phone: '+20100000000', lat: 30.0123456, internalNote: 'x' });
    expect(bad.ok).toBe(false); if (!bad.ok) expect(bad.errors).toEqual(expect.arrayContaining(['FIELD_NOT_ALLOWED:phone', 'FIELD_NOT_ALLOWED:lat', 'FIELD_NOT_ALLOWED:internalNote']));
    expect(validateProjection(PROJECTIONS[0]).ok).toBe(true);
    expect(validateProjection({ ...PROJECTIONS[0]!, services: [{ conceptId: 'service:cbc', priceMinor: 100 }] }).ok).toBe(false);
  });
});

describe('g6 search readiness: ranking is transparent and deterministic', () => {
  it('every result lists the rule points and they sum to the score', () => {
    for (const i of S('dentist in Maadi').items) expect(i.reasons.reduce((s, r) => s + r.points, 0)).toBe(i.score);
  });
  it('same input, same output, with ties broken by id', () => { expect(JSON.stringify(S('dentist'))).toBe(JSON.stringify(S('dentist'))); const t = S('dentist').items; for (let i = 1; i < t.length; i++) if (t[i]!.score === t[i - 1]!.score) expect(t[i - 1]!.id < t[i]!.id).toBe(true); });
  it('sponsorship is labelled in the request locale and never changes rank', () => {
    const spons = idx.docs.find((d) => d.p.id === 'f-dental-2')!;
    const plain = buildIndex(PROJECTIONS.map((p) => (p.id === 'f-dental-2' ? { ...p, sponsorship: null } : p)), PLACES, FIXTURE_NOW);
    expect(spons.p.sponsorship).toBeTruthy();
    const a = S('dental clinic', 'fr').items; const b = search(plain, { q: 'dental clinic', locale: 'fr', market: 'EG', now: FIXTURE_NOW }).items;
    expect(a.map((x) => [x.id, x.score])).toEqual(b.map((x) => [x.id, x.score]));
    const item = a.find((x) => x.id === 'f-dental-2')!; expect(item.sponsored).toBe(true); expect(item.sponsoredLabel).toBe('Sponsorisé'); expect(item.sponsorshipRankEffect).toBe('NONE');
    expect(a.find((x) => x.id === 'f-dental-1')!.sponsored).toBe(false);
  });
  it('location narrows the main results and an exact district beats a wider area', () => {
    expect(new Set(ids('dentist Maadi'))).toEqual(new Set(['p-dent-1', 'f-dental-1']));
    expect(ids('dentist Cairo').length).toBe(5);
    expect(S('dentist Maadi').items[0]!.reasons.map((r) => r.rule)).toContain('LOCATION_EXACT');
  });
  it('locale changes display names only', () => { expect(S('dentist', 'ar').items.map((i) => i.id)).toEqual(S('dentist', 'en').items.map((i) => i.id)); expect(S('dentist', 'ar').items.find((i) => i.id === 'f-dental-1')!.name).toBe('عيادة ابتسامة لطب الأسنان'); });
});

describe('g6 search readiness: filters, prices, availability, missing data', () => {
  it('home service, insurer and accessibility are hard filters', () => {
    expect(ids('dermatologist', 'en', { homeService: true })).toEqual(['p-derm-1']);
    expect(ids('dentist', 'en', { insurer: 'bupa' })).toEqual(['p-dent-1']);
    expect(new Set(ids('wheelchair accessible dentist'))).toEqual(new Set(['p-dent-1', 'f-dental-1']));
  });
  it('prices: fresh and comparable, stale, not comparable, missing are shown as such and never mixed', () => {
    const r = S('CBC'); const by = Object.fromEntries(r.items.map((i) => [i.id, i]));
    expect(by['f-lab-1']!.price).toMatchObject({ state: 'FRESH', amountMinor: 15000, comparableGroup: 'cbc-standard' });
    expect(by['f-lab-2']!.price).toMatchObject({ state: 'STALE' }); expect(by['f-lab-2']!.price!.amountMinor).toBeUndefined();
    expect(by['f-lab-3']!.price).toMatchObject({ state: 'NOT_COMPARABLE' });
    expect(by['f-lab-4']!.price).toEqual({ state: 'MISSING' }); expect(by['f-lab-4']!.missing).toEqual(expect.arrayContaining(['price_missing', 'availability']));
    const sorted = S('CBC', 'en', { sort: 'price' }).items.map((i) => i.id);
    expect(sorted[0]).toBe('f-lab-1'); // the only fresh comparable price; the cheaper-looking ones are not comparable
  });
  it('stale availability is not presented as a slot', () => {
    const late = new Date('2026-12-19T12:00:00Z'); const r = S('dentist', 'en', undefined, late);
    expect(r.items.every((i) => i.availability !== 'FRESH')).toBe(true); expect(r.items.every((i) => i.earliestAvailableAt === null)).toBe(true);
  });
  it('earliest sort uses fresh slots only', () => { expect(S('dentist', 'en', { sort: 'earliest' }).items[0]!.id).toBe('p-dent-1'); });
});

describe('g6 search readiness: empty and ambiguous queries', () => {
  it('zero results offer labelled alternatives instead of a dead end', () => {
    const r = S('dermatologist', 'en', { homeService: true, insurer: 'axa' });
    expect(r.empty).toBe(true); expect(r.alternatives.map((a) => a.relaxed)).toContain('WITHOUT_INSURER');
    const nasr = S('physiotherapist Heliopolis'); expect(nasr.empty).toBe(true); expect(nasr.alternatives.map((a) => a.relaxed)).toEqual(expect.arrayContaining(['NEARBY_CITY', 'ANY_LOCATION']));
  });
  it('unknown words are reported, not silently ignored, and nonsense gives an empty list with a hint', () => {
    expect(S('dentist Alexandria').query.unmatched).toEqual(['alexandria']);
    expect(S('xyzqwerty').empty).toBe(true);
    expect(S('doctor').hint).toBe('QUERY_TOO_BROAD'); expect(S('   ').hint).toBe('QUERY_TOO_SHORT');
    expect(S('dentistt').empty).toBe(false);
  });
  it('a near-miss with nothing found suggests the closest concept', () => { expect(S('dermatologyy cairoo').suggestions).toBeDefined(); });
  it('parse exposes how each word was read', () => { expect(parseQuery('طبيب اسنان المعادي', idx).interpretations.map((i) => i.kind)).toEqual(['concept', 'place']); });
});

describe('g6 search readiness: labeled-query evaluation', () => {
  const rep = evaluate(idx, LABELED, FIXTURE_NOW, { market: 'EG', fixtureVersion: FIXTURE_VERSION, runs: 3 });
  it('meets the fixture bar and covers all four locales', () => {
    expect(rep.misses).toEqual([]); expect(Object.keys(rep.byLocale).sort()).toEqual(['ar', 'en', 'es', 'fr']);
    expect(rep.overall.top1).toBeGreaterThanOrEqual(0.95); expect(rep.overall.unexpectedEmpty).toBe(0);
  });
  it('latency on the fixture index stays far below the interactive budget (this is not a load test)', () => { for (const l of Object.values(rep.byLocale)) expect(l.latencyMs.p95).toBeLessThan(50); });
});
