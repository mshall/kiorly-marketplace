import { aggregateDemand, cleanPreferences, MIN_GROUP } from './interest-preferences';

const token = 'x'.repeat(24);
describe('launch interest preferences (second step)', () => {
  it('accepts closed vocabularies and ignores empty fields', () => {
    expect(cleanPreferences({ token }, 'PHONE')).toMatchObject({ region: null, district: null, service: null, channel: null, alt: null });
    expect(cleanPreferences({ token, region: 'Giza', district: 'Dokki', service: 'lab', channel: 'sms' }, 'PHONE')).toMatchObject({ region: 'giza', district: 'dokki', service: 'lab', channel: 'SMS' });
  });
  it('rejects free text, addresses and unknown codes', () => {
    expect(() => cleanPreferences({ token, region: 'Atlantis' }, 'PHONE')).toThrow(/region/);
    expect(() => cleanPreferences({ token, district: '12 Tahrir St, flat 3' }, 'PHONE')).toThrow(/district/);
    expect(() => cleanPreferences({ token, service: 'I have diabetes' }, 'PHONE')).toThrow(/service/);
    expect(() => cleanPreferences({ token, channel: 'WHATSAPP' }, 'PHONE')).toThrow(/channel/);
    expect(() => cleanPreferences({ token: 'short' }, 'PHONE')).toThrow(/token/i);
  });
  it('a different channel needs a contact for it', () => {
    expect(() => cleanPreferences({ token, channel: 'EMAIL' }, 'PHONE')).toThrow(/different channel/);
    expect(() => cleanPreferences({ token, channel: 'EMAIL', altContact: '01012345678' }, 'PHONE')).toThrow(/different channel/);
    expect(cleanPreferences({ token, channel: 'EMAIL', altContact: 'a@b.com' }, 'PHONE')).toMatchObject({ channel: 'EMAIL', alt: { kind: 'EMAIL', value: 'a@b.com' } });
  });
  it('never carries a marketing field', () => {
    expect(Object.keys(cleanPreferences({ token, region: 'cairo', marketing: true } as never, 'PHONE'))).not.toContain('marketing');
  });
});

describe('demand aggregation with small-group suppression', () => {
  const row = (region: string, service: string, waiting: number, district: string | null = null) => ({ region, district, service, waiting });
  it('shows groups at or above the threshold with verified supply beside them', () => {
    const r = aggregateDemand([row('cairo', 'lab', 12), row('giza', 'lab', MIN_GROUP)], { cairo: 40 });
    expect(r.cells).toEqual([
      { region: 'cairo', district: null, service: 'lab', waiting: 12, suppressed: false, verifiedSupply: 40 },
      { region: 'giza', district: null, service: 'lab', waiting: 5, suppressed: false, verifiedSupply: 0 },
    ]);
  });
  it('folds small groups into one other cell and withholds its count when still small', () => {
    const r = aggregateDemand([row('cairo', 'lab', 12), row('aswan', 'dental', 2), row('luxor', 'dental', 1)], {});
    expect(r.cells.map((c) => c.region)).toEqual(['cairo']);
    expect(r.other).toEqual({ waiting: null, suppressed: true });
    expect(JSON.stringify(r)).not.toMatch(/aswan|luxor/);
  });
  it('shows the folded total only when it clears the threshold, and never names a small group', () => {
    const r = aggregateDemand([row('aswan', 'dental', 3), row('luxor', 'dental', 3)], {});
    expect(r.cells).toEqual([]);
    expect(r.other).toEqual({ waiting: 6, suppressed: false });
  });
  it('does not let a region total minus a district reveal a small remainder', () => {
    const r = aggregateDemand([row('cairo', 'lab', 6, 'maadi'), row('cairo', 'lab', 2, 'nasr-city')], {});
    expect(r.cells).toEqual([{ region: 'cairo', district: null, service: 'lab', waiting: 8, suppressed: false, verifiedSupply: 0 }]);
  });
  it('shows a district only when the district group and the rest of its region both clear the threshold', () => {
    const r = aggregateDemand([row('cairo', 'lab', 4, 'maadi'), row('cairo', 'lab', 4, 'nasr-city')], {});
    expect(r.cells).toEqual([{ region: 'cairo', district: null, service: 'lab', waiting: 8, suppressed: false, verifiedSupply: 0 }]);
    const r2 = aggregateDemand([row('cairo', 'lab', 6, 'maadi'), row('cairo', 'lab', 7, 'nasr-city')], {});
    expect(r2.cells.find((c) => c.district === 'maadi')?.waiting).toBe(6);
    expect(r2.cells.find((c) => c.district === 'nasr-city')?.waiting).toBe(7);
  });
});
