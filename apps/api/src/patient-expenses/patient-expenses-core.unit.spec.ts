import {
  addMonthsIso, byPerson, csvCell, currencyAllowed, findDuplicates, inPeriod, isIsoDate, monthlyBreakdown, normalizeProvider, receiptTypeOk, splitInstalments, totalsByCurrency, type Entry,
} from './patient-expenses-core';
import { CATEGORY_LABELS, HEADERS, KIND_LABELS, LANGS, POLICY_TEXT, STATE_LABELS, summarySentence } from './patient-expenses-i18n';
import { CATEGORIES, KINDS } from './patient-expenses-core';

let n = 0;
const e = (o: Partial<Entry>): Entry => ({ id: `e${++n}`, person: 'sub:a', kind: 'EXPENSE', category: 'CONSULTATION', providerKey: null, amountMinor: 100, currency: 'EGP', occurredOn: '2027-03-10', paymentState: 'PAID', state: 'ACTIVE', receiptSha256: null, ...o });

/** T07 independent fixture: written out as plain numbers, not derived from the code under test. */
const FIXTURE: Entry[] = [
  e({ amountMinor: 120000, occurredOn: '2027-01-05', providerKey: 'dr a' }),
  e({ amountMinor: 85000, occurredOn: '2027-01-20', category: 'LAB', providerKey: 'lab b' }),
  e({ amountMinor: 150000, occurredOn: '2027-02-02', category: 'DENTAL', providerKey: 'dental c' }),
  e({ amountMinor: 200000, occurredOn: '2027-02-14', category: 'IMAGING', providerKey: 'rad d' }),
];

describe('V7-E expense totals (T07 fixtures)', () => {
  it('EGP 1,200 + 850 + 1,500 + 2,000 = 5,550 gross; a distinct EGP 500 reimbursement leaves 5,050 net', () => {
    const g = totalsByCurrency(FIXTURE)[0]!;
    expect(g.grossPaidMinor).toBe(555000); expect(g.netMinor).toBe(555000);
    const t = totalsByCurrency([...FIXTURE, e({ kind: 'REIMBURSEMENT', amountMinor: 50000, occurredOn: '2027-03-01' })])[0]!;
    expect(t.grossPaidMinor).toBe(555000); expect(t.reimbursedMinor).toBe(50000); expect(t.netMinor).toBe(505000);
  });
  it('a duplicate receipt held for review and an outstanding instalment do not inflate paid totals', () => {
    const dup = e({ amountMinor: 120000, state: 'POSSIBLE_DUPLICATE', occurredOn: '2027-01-05' });
    const inst = e({ amountMinor: 50000, paymentState: 'OUTSTANDING', occurredOn: '2027-04-01' });
    const t = totalsByCurrency([...FIXTURE, dup, inst])[0]!;
    expect(t.grossPaidMinor).toBe(555000); expect(t.netMinor).toBe(555000);
    expect(t.outstandingMinor).toBe(50000); expect(t.heldAsPossibleDuplicateMinor).toBe(120000);
  });
  it('voided entries are in no figure; insurance contributions are shown and never subtracted again', () => {
    const t = totalsByCurrency([...FIXTURE, e({ amountMinor: 999, state: 'VOIDED' }), e({ kind: 'INSURANCE_CONTRIBUTION', amountMinor: 300000 }), e({ kind: 'REFUND', amountMinor: 10000 })])[0]!;
    expect(t.insuranceContributionMinor).toBe(300000); expect(t.refundedMinor).toBe(10000); expect(t.netMinor).toBe(545000); expect(t.count).toBe(6);
  });
  it('monthly and yearly views add up to the same gross (independent reference sum)', () => {
    const m = monthlyBreakdown(FIXTURE, 2027);
    expect(m[0]!.totals[0]!.grossPaidMinor).toBe(205000); expect(m[1]!.totals[0]!.grossPaidMinor).toBe(350000); expect(m[2]!.totals).toEqual([]);
    const sum = m.reduce((s, x) => s + (x.totals[0]?.grossPaidMinor ?? 0), 0);
    expect(sum).toBe(FIXTURE.reduce((s, x) => s + x.amountMinor, 0));
    expect(FIXTURE.filter((x) => inPeriod(x, { year: 2026 }))).toEqual([]);
  });
  it('family breakdown lists only visible persons; a hidden subject is not derivable', () => {
    const all = [...FIXTURE, e({ person: 'dep:kid', amountMinor: 30000 }), e({ person: 'dep:other', amountMinor: 77700 })];
    const r = byPerson(all, new Set(['sub:a', 'dep:kid']));
    expect(r.map((p) => p.person)).toEqual(['dep:kid', 'sub:a']);
    expect(JSON.stringify(r)).not.toContain('dep:other'); expect(JSON.stringify(r)).not.toContain('77700');
    expect(r.find((p) => p.person === 'dep:kid')!.totals[0]!.grossPaidMinor).toBe(30000);
  });
  it('currencies are never added together and only a currency with a disclosed policy is accepted', () => {
    const t = totalsByCurrency([e({ amountMinor: 100 }), e({ amountMinor: 900, currency: 'USD' })]);
    expect(t.map((x) => [x.currency, x.grossPaidMinor])).toEqual([['EGP', 100], ['USD', 900]]);
    expect(currencyAllowed('EGP')).toBe(true); expect(currencyAllowed('USD')).toBe(false); expect(currencyAllowed('__proto__')).toBe(false); expect(currencyAllowed(undefined)).toBe(false);
  });
});

describe('V7-E duplicate matching', () => {
  const base = { person: 'sub:a', kind: 'EXPENSE' as const, amountMinor: 120000, currency: 'EGP', occurredOn: '2027-01-05', providerKey: 'dr a', receiptSha256: null };
  it('matches identical receipt bytes even when details differ', () => {
    const d = findDuplicates({ ...base, amountMinor: 5, occurredOn: '2027-05-05', receiptSha256: 'abc' }, [e({ receiptSha256: 'abc', id: 'x1' })]);
    expect(d).toEqual([{ id: 'x1', reason: 'SAME_RECEIPT' }]);
  });
  it('matches same person, kind, date, amount, currency and provider; not a different person, amount, date or kind', () => {
    const ex = e({ id: 'x2', amountMinor: 120000, occurredOn: '2027-01-05', providerKey: 'dr a' });
    expect(findDuplicates(base, [ex])).toEqual([{ id: 'x2', reason: 'SAME_DETAILS' }]);
    expect(findDuplicates({ ...base, person: 'dep:k' }, [ex])).toEqual([]);
    expect(findDuplicates({ ...base, amountMinor: 120001 }, [ex])).toEqual([]);
    expect(findDuplicates({ ...base, occurredOn: '2027-01-06' }, [ex])).toEqual([]);
    expect(findDuplicates({ ...base, kind: 'REFUND' }, [ex])).toEqual([]);
    expect(findDuplicates({ ...base, providerKey: 'other' }, [ex])).toEqual([]);
  });
  it('ignores voided entries', () => { expect(findDuplicates(base, [e({ amountMinor: 120000, occurredOn: '2027-01-05', providerKey: 'dr a', state: 'VOIDED' })])).toEqual([]); });
  it('normalizes provider names (case, accents, punctuation, Arabic diacritics)', () => {
    expect(normalizeProvider('  Dr.  Ahmed   Clinic ')).toBe('dr ahmed clinic'); expect(normalizeProvider('Clínica Ñandú')).toBe('clinica nandu');
    expect(normalizeProvider('عِيَادَة')).toBe('عيادة'); expect(normalizeProvider('   ')).toBeNull(); expect(normalizeProvider(undefined)).toBeNull();
  });
});

describe('V7-E instalments, dates, csv, receipts', () => {
  it('splits exactly, remainder to the first instalments', () => {
    expect(splitInstalments(100000, 3)).toEqual([33334, 33333, 33333]);
    for (const [t, k] of [[1, 1], [7, 3], [999999, 24], [100, 24]] as const) expect(splitInstalments(t, k).reduce((a, b) => a + b, 0)).toBe(t);
  });
  it('adds months clamping to month end', () => { expect(addMonthsIso('2027-01-31', 1)).toBe('2027-02-28'); expect(addMonthsIso('2028-01-31', 1)).toBe('2028-02-29'); expect(addMonthsIso('2027-11-15', 3)).toBe('2028-02-15'); });
  it('validates real dates only', () => { expect(isIsoDate('2027-02-29')).toBe(false); expect(isIsoDate('2028-02-29')).toBe(true); expect(isIsoDate('2027-13-01')).toBe(false); expect(isIsoDate('27-1-1')).toBe(false); expect(isIsoDate(5)).toBe(false); });
  it('csv cells are quoted and formula-safe', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`); expect(csvCell('+1')).toBe("'+1"); expect(csvCell('a,b')).toBe('"a,b"'); expect(csvCell('plain')).toBe('plain'); expect(csvCell(12)).toBe('12');
  });
  it('receipt content must match its declared type', () => {
    expect(receiptTypeOk('application/pdf', Buffer.from('%PDF-1.4'))).toBe(true); expect(receiptTypeOk('application/pdf', Buffer.from('<html>'))).toBe(false);
    expect(receiptTypeOk('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(true); expect(receiptTypeOk('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(receiptTypeOk('image/svg+xml', Buffer.from('<svg'))).toBe(false);
  });
});

describe('V7-E localization ar/en/fr/es', () => {
  it('every category, kind, state, header and policy has all four languages', () => {
    for (const set of [CATEGORY_LABELS, KIND_LABELS, STATE_LABELS, HEADERS]) for (const v of Object.values(set)) for (const l of LANGS) expect(v[l]?.length).toBeGreaterThan(0);
    for (const l of LANGS) expect(POLICY_TEXT[l].length).toBeGreaterThan(20);
    for (const c of CATEGORIES) expect(CATEGORY_LABELS[c]).toBeDefined(); for (const k of KINDS) expect(KIND_LABELS[k]).toBeDefined();
  });
  it('the accessible sentence carries the same figures in each language', () => {
    const t = { grossPaidMinor: 555000, reimbursedMinor: 50000, refundedMinor: 0, netMinor: 505000, outstandingMinor: 0 };
    for (const l of LANGS) { const s = summarySentence(l, 'EGP', t); expect(s).toContain('5550.00 EGP'); expect(s).toContain('500.00 EGP'); expect(s).toContain('5050.00 EGP'); }
    expect(summarySentence('ar', 'EGP', t)).toMatch(/[؀-ۿ]/);
  });
});
