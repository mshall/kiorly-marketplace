import { attribution, buildFixture, FIXTURE_COUNTS, fixtureTotals, funnel, K_ANON, multiProductUse, PRODUCTS, retention, unitCosts, type AcqEvent } from './acquisition-core';

const W = { from: new Date('2027-01-01T00:00:00Z'), to: new Date('2027-02-01T00:00:00Z') };
const fx = buildFixture();

describe('s24 fixture counts and rates', () => {
  it('the fixture matches the stated channel counts and rates', () => {
    for (const p of PRODUCTS) { const c = FIXTURE_COUNTS[p]; expect(c.activated / c.eligible).toBeCloseTo(c.expectedRate, 10); }
    const f = funnel(fx, W, 'TEST_SYNTHETIC', ['product']);
    const by = Object.fromEntries(f.rows.map((r) => [r.key.product, r]));
    expect(by.CLINIC).toMatchObject({ uniqueEligibleRecipients: 10000, activatedPeople: 5500 });
    expect(by.PHARMACY).toMatchObject({ uniqueEligibleRecipients: 30000, activatedPeople: 6000 });
    expect(by.LAB).toMatchObject({ uniqueEligibleRecipients: 8000, activatedPeople: 5600 });
    expect(by.DENTAL).toMatchObject({ uniqueEligibleRecipients: 4000, activatedPeople: 2400 });
    expect(by.RADIOLOGY).toMatchObject({ uniqueEligibleRecipients: 3000, activatedPeople: 2100 });
    expect(by.NURSING).toMatchObject({ uniqueEligibleRecipients: 2000, activatedPeople: 1300 });
    expect(by.CLINIC!.rates.activation).toBeCloseTo(0.55, 10); expect(by.PHARMACY!.rates.activation).toBeCloseTo(0.2, 10); expect(by.LAB!.rates.activation).toBeCloseTo(0.7, 10);
    expect(by.DENTAL!.rates.activation).toBeCloseTo(0.6, 10); expect(by.RADIOLOGY!.rates.activation).toBeCloseTo(0.7, 10); expect(by.NURSING!.rates.activation).toBeCloseTo(0.65, 10);
  });
  it('the sum of channel counts is NOT unique growth: overlapping identities are removed only through verified mappings', () => {
    const f = funnel(fx, W, 'TEST_SYNTHETIC', ['product']); const t = fixtureTotals();
    expect(t.activatedChannelSum).toBe(22900); expect(f.channelSums.activated).toBe(22900);
    expect(t.injectedDuplicateIdentities).toBe(1200 + 900 + 400 * 2 + 700 + 300 + 250);
    expect(f.unique.activated).toBe(t.expectedUniqueActivated); expect(f.unique.activated).toBe(22900 - 4150);
    expect(f.overlap.activated).toBe(4150);
    expect(f.unique.activated).toBeLessThan(f.channelSums.activated);
    expect(f.unmappedRecordShare).toBeGreaterThan(0.5);
  });
  it('synthetic data never appears in business reporting', () => {
    const c = funnel(fx, W, 'COMMERCIAL', ['product']);
    expect(c.rows).toEqual([]); expect(c.total.activatedPeople).toBe(0); expect(c.label).toBe('COMMERCIAL');
    expect(funnel(fx, W, 'TEST_SYNTHETIC', []).label).toBe('TEST_SYNTHETIC_NOT_COMMERCIAL');
  });
});

const ev = (o: Partial<AcqEvent>): AcqEvent => ({ eventKey: Math.random().toString(36), stage: 'ACTIVATED', product: 'CLINIC', facility: 'f1', branch: 'b1', channel: 'SMS', cohort: 'TREATED', personKey: null, recordKey: 'r', touch: null, occurredAt: new Date('2027-01-10T00:00:00Z'), synthetic: false, staff: false, ...o });
const many = (n: number, f: (i: number) => Partial<AcqEvent>) => Array.from({ length: n }, (_, i) => ev(f(i)));

describe('s24 dedupe, suppression, staff', () => {
  it('same record key in two products without a verified mapping stays two identities', () => {
    const e = [...many(12, (i) => ({ recordKey: `a${i}`, product: 'CLINIC' })), ...many(12, (i) => ({ recordKey: `a${i}`, product: 'LAB' }))];
    expect(funnel(e, W, 'COMMERCIAL', []).total.activatedPeople).toBe(24);
  });
  it('a verified mapping merges across products', () => {
    const e = [...many(12, (i) => ({ recordKey: `a${i}`, product: 'CLINIC', personKey: `p${i}` })), ...many(12, (i) => ({ recordKey: `x${i}`, product: 'LAB', personKey: `p${i}` }))];
    expect(funnel(e, W, 'COMMERCIAL', []).total.activatedPeople).toBe(12);
  });
  it('small groups are suppressed and staff events are excluded', () => {
    const e = [...many(3, (i) => ({ recordKey: `s${i}`, branch: 'tiny' })), ...many(20, (i) => ({ recordKey: `t${i}`, staff: true }))];
    const f = funnel(e, W, 'COMMERCIAL', ['branch']); expect(f.rows).toEqual([expect.objectContaining({ suppressed: true, activatedPeople: 0 })]); expect(K_ANON).toBe(10);
  });
});

describe('s24 attribution, costs, retention, multi-product', () => {
  it('first touch, assist and conversion are separate and bounded by the lag window', () => {
    const day = (d: number) => new Date(Date.UTC(2027, 0, d));
    const e = [
      ev({ stage: 'INVITED', personKey: 'p1', channel: 'SMS', touch: 'FIRST_TOUCH', occurredAt: day(2) }), ev({ stage: 'INVITED', personKey: 'p1', channel: 'EMAIL', touch: 'ASSIST', occurredAt: day(5) }),
      ev({ stage: 'INVITED', personKey: 'p1', channel: 'EMAIL', touch: 'ASSIST', occurredAt: day(6) }), ev({ stage: 'FIRST_MARKETPLACE_BOOKING', personKey: 'p1', channel: 'WEB', occurredAt: day(10) }),
      ev({ stage: 'INVITED', personKey: 'p2', channel: 'SMS', touch: 'FIRST_TOUCH', occurredAt: new Date(Date.UTC(2026, 10, 1)) }), ev({ stage: 'FIRST_MARKETPLACE_BOOKING', personKey: 'p2', channel: 'WEB', occurredAt: day(12) }),
      ev({ stage: 'FIRST_MARKETPLACE_BOOKING', personKey: 'p1', channel: 'WEB', occurredAt: day(20) }),
    ];
    expect(attribution(e, W, 'COMMERCIAL', 30)).toMatchObject({ converted: 2, withoutTouchInWindow: 1, firstTouch: { SMS: 1 }, assist: { EMAIL: 1 }, conversion: { WEB: 2 } });
  });
  it('unit costs divide by the right denominators and say when a denominator is missing', () => {
    const e = [...many(20, (i) => ({ stage: 'INVITED', recordKey: `i${i}` })), ...many(10, (i) => ({ stage: 'ELIGIBLE', recordKey: `i${i}` })), ...many(10, (i) => ({ stage: 'ACTIVATED', recordKey: `i${i}` }))];
    const c = (kind: string, amountMinor: number) => ({ kind, amountMinor, product: 'CLINIC', channel: 'SMS', synthetic: false, occurredAt: new Date('2027-01-15T00:00:00Z') });
    const r = unitCosts(e, [c('MESSAGING', 4000), c('SUPPORT', 1000), c('ATTRIBUTABLE_OPEX', 5000), { ...c('MESSAGING', 99999), synthetic: true }], W, 'COMMERCIAL');
    const u = Object.fromEntries(r.unitCosts.map((x) => [x.id, x]));
    expect(u.cost_per_invitation).toMatchObject({ valueMinor: 200, denominator: 20 }); expect(u.cost_per_activation).toMatchObject({ valueMinor: 1000, denominator: 10 });
    expect(u.cost_per_active_patient).toMatchObject({ valueMinor: null, denominator: 0 }); expect(u.cost_per_first_booking!.reason).toMatch(/lag|not open/);
    expect(r.totals.ALL).toBe(10000);
  });
  it('retention and multi-product are aggregate and suppressed under the minimum', () => {
    const jan = (i: number) => ev({ stage: 'ACTIVATED', personKey: `p${i}`, occurredAt: new Date('2027-01-05T00:00:00Z') });
    const feb = (i: number, product = 'CLINIC') => ev({ stage: 'ACTIVE', personKey: `p${i}`, product, occurredAt: new Date('2027-02-05T00:00:00Z') });
    const e = [...Array.from({ length: 20 }, (_, i) => jan(i)), ...Array.from({ length: 10 }, (_, i) => feb(i)), ...Array.from({ length: 10 }, (_, i) => feb(i, 'LAB'))];
    expect(retention(e, new Date('2027-01-15T00:00:00Z'), 'COMMERCIAL')).toMatchObject({ cohortSize: 20, retained: 10, rate: 0.5 });
    expect(retention(e.slice(0, 5), new Date('2027-01-15T00:00:00Z'), 'COMMERCIAL')).toMatchObject({ cohortSize: 'SUPPRESSED' });
    const m = multiProductUse(e, { from: new Date('2027-02-01T00:00:00Z'), to: new Date('2027-03-01T00:00:00Z') }, 'COMMERCIAL');
    expect(m.productsPerPerson).toEqual({ '2': 10 }); expect(JSON.stringify(m)).not.toContain('p1');
  });
});
