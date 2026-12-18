import {
  invertPlan, mappingDecisionError, normalizeText, patientPreparation, pendingTranslations, planMerge, planSplit, priceComparability, publicConcept, resolveConcept, suggestCandidates, validateConcept,
  type Concept, type MappingRow,
} from './service-catalog-core';

const attrs = { category: 'LAB', inclusions: [], exclusions: [], documents: [], homeEligible: true, pricingBasis: 'PER_TEST', specimen: 'blood', unit: 'test', panelComponents: ['wbc', 'rbc', 'hgb', 'plt'] };
const cbc: Concept = {
  id: 'kx_svc_cbc', version: 1, status: 'ACTIVE', codes: [{ system: 'LOINC', code: '58410-2' }],
  names: { en: { text: 'Complete Blood Count', review: 'APPROVED' }, ar: { text: 'صورة دم كاملة', review: 'APPROVED' }, fr: { text: 'Numération formule sanguine', review: 'REVIEW_PENDING' }, es: { text: 'Hemograma completo', review: 'REVIEW_PENDING' } },
  synonyms: ['CBC', 'Full Blood Count', 'C.B.C.'], attributes: { ...attrs, preparation: { text: 'No fasting needed', approvedBy: null } },
};
const cbcDiff: Concept = { ...cbc, id: 'kx_svc_cbc_diff', names: { en: { text: 'CBC with Differential', review: 'APPROVED' }, ar: { text: 'صورة دم كاملة مع التفريق', review: 'APPROVED' } }, synonyms: [], codes: [], attributes: { ...attrs, panelComponents: ['wbc', 'rbc', 'hgb', 'plt', 'neut', 'lymph'] } };
const glucose: Concept = { ...cbc, id: 'kx_svc_glu', names: { en: { text: 'Fasting Glucose', review: 'APPROVED' }, ar: { text: 'سكر صائم', review: 'APPROVED' } }, synonyms: [], codes: [], attributes: { ...attrs, panelComponents: [] } };
const all = [cbc, cbcDiff, glucose];

describe('s09 normalisation', () => {
  it('collapses case, dots, diacritics and Arabic variants', () => {
    expect(normalizeText('C.B.C.')).toBe('cbc');
    expect(normalizeText('Numération')).toBe('numeration');
    expect(normalizeText('صورة دم كاملة')).toBe(normalizeText('صُورَةُ دَمٍ كَامِلَة'));
    expect(normalizeText('أشعة')).toBe(normalizeText('اشعة'));
  });
});

describe('s09 CBC candidate matches', () => {
  const names = ['CBC', 'Complete Blood Count', 'صورة دم كاملة', 'Full Blood Count', 'C.B.C.'];
  it.each(names)('"%s" is a CANDIDATE for the CBC concept, never an automatic approval', (n) => {
    const c = suggestCandidates({ name: n }, all);
    expect(c[0].conceptId).toBe('kx_svc_cbc');
    expect(c[0]).toMatchObject({ status: 'CANDIDATE', clinicalEquivalence: 'NOT_INFERRED' });
    expect(c[0].confidence).toBeGreaterThanOrEqual(75);
  });
  it('a different phrase with only one shared word does not become a candidate', () => {
    expect(suggestCandidates({ name: 'Blood Culture' }, all)).toEqual([]);
  });
  it('a retired or draft concept is never suggested', () => {
    expect(suggestCandidates({ name: 'CBC' }, [{ ...cbc, status: 'RETIRED' }])).toEqual([]);
  });
  it('a declared specimen difference becomes a reviewer warning, not a silent match', () => {
    const c = suggestCandidates({ name: 'CBC', attributes: { specimen: 'capillary urine' } }, all);
    expect(c[0].warnings).toContain('SPECIMEN_DIFFERS');
  });
  it('an approved standard code matches with highest confidence', () => {
    expect(suggestCandidates({ name: 'unrelated local label', code: { system: 'LOINC', code: '58410-2' } }, all)[0]).toMatchObject({ conceptId: 'kx_svc_cbc', reason: 'CODE_STANDARD' });
  });
});

describe('s09 mapping decisions', () => {
  const base = { from: 'CANDIDATE' as const, to: 'APPROVED' as const, actor: 'rev', proposedBy: 'prov', warnings: [], source: 'TEXT_CANDIDATE' as const };
  it('needs a reviewer other than the proposer and acknowledged warnings', () => {
    expect(mappingDecisionError(base)).toBeNull();
    expect(mappingDecisionError({ ...base, actor: 'prov' })).toBe('SELF_APPROVAL');
    expect(mappingDecisionError({ ...base, warnings: ['UNIT_DIFFERS'] })).toBe('WARNINGS_NOT_ACKNOWLEDGED');
    expect(mappingDecisionError({ ...base, warnings: ['UNIT_DIFFERS'], acknowledgedWarnings: ['UNIT_DIFFERS'] })).toBeNull();
    expect(mappingDecisionError({ ...base, from: 'REJECTED' })).toBe('ILLEGAL_TRANSITION');
  });
});

describe('s09 concept rules', () => {
  it('reports missing languages and non-approved code systems; fr/es drafts stay REVIEW_PENDING', () => {
    expect(validateConcept(cbc)).toEqual([]);
    expect(validateConcept(cbcDiff)).toEqual(['NAME_FR_MISSING', 'NAME_ES_MISSING']);
    expect(validateConcept({ ...cbc, codes: [{ system: 'MADE_UP', code: 'x' }] })).toEqual(['CODE_SYSTEM_NOT_APPROVED:MADE_UP']);
    expect(pendingTranslations(cbc)).toEqual(['fr', 'es']);
  });
  it('unapproved preparation text is never public', () => {
    expect(patientPreparation(cbc)).toBeNull();
    expect(publicConcept(cbc).preparation).toBeNull();
    expect(publicConcept(cbc).translationsPendingReview).toEqual(['fr', 'es']);
  });
});

describe('s09 merge, split, undo', () => {
  const maps: MappingRow[] = [
    { id: 'm1', orgId: 'o1', localId: 'L1', conceptId: 'kx_svc_cbc_diff', status: 'APPROVED' },
    { id: 'm2', orgId: 'o2', localId: 'L2', conceptId: 'kx_svc_cbc_diff', status: 'REJECTED' },
  ];
  it('merge re-points mappings back to review, keeps bookings untouched and inverts exactly', () => {
    const p = planMerge(cbc, cbcDiff, maps);
    expect(p.touchesBookings).toBe(false);
    expect(p.mappingUpdates).toEqual([{ id: 'm1', fromConceptId: 'kx_svc_cbc_diff', toConceptId: 'kx_svc_cbc', fromStatus: 'APPROVED', toStatus: 'CANDIDATE' }]);
    const inv = invertPlan(p);
    expect(inv.mappingUpdates[0]).toMatchObject({ fromConceptId: 'kx_svc_cbc', toConceptId: 'kx_svc_cbc_diff', fromStatus: 'CANDIDATE', toStatus: 'APPROVED' });
    expect(inv.conceptUpdates[0].after).toEqual({ status: 'ACTIVE', mergedIntoId: null });
  });
  it('merge refuses the same or inactive concept; split needs two children and known targets', () => {
    expect(() => planMerge(cbc, cbc, [])).toThrow('SAME_CONCEPT');
    expect(() => planMerge(cbc, { ...cbcDiff, status: 'RETIRED' }, [])).toThrow('BOTH_MUST_BE_ACTIVE');
    expect(() => planSplit(cbc, [{ id: 'a' }], {}, [])).toThrow('SPLIT_NEEDS_TWO_CHILDREN');
    expect(() => planSplit(cbc, [{ id: 'a' }, { id: 'b' }], { L1: 'zzz' }, [])).toThrow('UNKNOWN_CHILD');
    const s = planSplit(cbcDiff, [{ id: 'a' }, { id: 'b' }], { L1: 'a' }, maps);
    expect(s.mappingUpdates[0]).toMatchObject({ toConceptId: 'a', toStatus: 'CANDIDATE' });
  });
  it('resolves merged chains and survives a cycle', () => {
    const a: Concept = { ...cbc, id: 'a', mergedIntoId: 'b', status: 'MERGED' }, b: Concept = { ...cbc, id: 'b', mergedIntoId: null };
    expect(resolveConcept('a', new Map([['a', a], ['b', b]]))?.id).toBe('b');
    const c1: Concept = { ...a, id: 'c1', mergedIntoId: 'c2' }, c2: Concept = { ...a, id: 'c2', mergedIntoId: 'c1' };
    expect(resolveConcept('c1', new Map([['c1', c1], ['c2', c2]]))).toBeNull();
  });
});

describe('s09 price comparability', () => {
  const o = (conceptId: string, extra: Record<string, unknown> = {}, status: 'APPROVED' | 'CANDIDATE' = 'APPROVED', currency = 'EGP') =>
    ({ conceptId, mappingStatus: status, currency, attributes: { specimen: 'blood', unit: 'test', pricingBasis: 'PER_TEST', panelComponents: ['wbc'], inclusions: [], ...extra } });
  it('same concept, same attributes is comparable', () => expect(priceComparability(o('c'), o('c'))).toEqual({ comparable: true, reasons: [] }));
  it('CBC vs CBC with differential is not comparable without a validated equivalence', () => {
    expect(priceComparability(o('cbc'), o('cbc_diff')).reasons).toContain('NO_VALIDATED_EQUIVALENCE');
    expect(priceComparability(o('cbc'), o('cbc_diff'), [{ a: 'cbc', b: 'cbc_diff', status: 'VALIDATED' }]).comparable).toBe(true);
    expect(priceComparability(o('cbc'), o('cbc_diff'), [{ a: 'cbc', b: 'cbc_diff', status: 'WITHDRAWN' }]).comparable).toBe(false);
  });
  it.each([
    ['specimen', { specimen: 'urine' }, 'SPECIMEN_DIFFERS'], ['unit', { unit: 'panel' }, 'UNIT_DIFFERS'], ['modality', { modality: 'MRI' }, 'MODALITY_DIFFERS'],
    ['panel', { panelComponents: ['wbc', 'rbc'] }, 'PANEL_COMPONENTS_DIFFER'], ['inclusions', { inclusions: ['report copy'] }, 'INCLUSIONS_DIFFER'], ['basis', { pricingBasis: 'PER_PANEL' }, 'PRICING_BASIS_DIFFERS'],
  ])('differing %s blocks comparison', (_n, extra, code) => expect(priceComparability(o('c'), o('c', extra)).reasons).toContain(code));
  it('a candidate (unreviewed) mapping or a different currency blocks comparison', () => {
    expect(priceComparability(o('c'), o('c', {}, 'CANDIDATE')).reasons).toContain('MAPPING_NOT_APPROVED');
    expect(priceComparability(o('c'), o('c', {}, 'APPROVED', 'AED')).reasons).toContain('CURRENCY_DIFFERS');
  });
});
