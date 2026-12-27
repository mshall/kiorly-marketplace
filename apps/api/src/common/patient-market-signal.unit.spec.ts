import { PATIENT_MARKET_SIGNAL_VAR, asMarketCode, patientMarketSignal } from './patient-market-signal';

/**
 * W542 (25 Dec 2026), AH-C2 F2 residual (provider-services PR 169): the identity owner states the patient market in the signed booking hold input.
 * The market comes from the owner's own profile, never from a request body, and never as a default.
 */
// P12-11a: the market comes from the ZoneReads-backed helper (`marketOf`), which hands back the profile market or null
const prisma = (row: unknown, boom = false) => ({ marketOf: jest.fn(async () => { if (boom) throw new Error('db down'); return (row as { market?: unknown } | null | undefined)?.market ?? null; }) }) as never;

describe('patientMarketSignal', () => {
  it('returns the owner profile market as an upper-case two-letter code', async () => {
    expect(await patientMarketSignal(prisma({ market: 'AE' }), 'sub_1', {})).toEqual({ patientMarket: 'AE' });
    expect(await patientMarketSignal(prisma({ market: ' eg ' }), 'sub_1', {})).toEqual({ patientMarket: 'EG' });
  });
  it('asks the owner table by the subject only (no body, no default)', async () => {
    const p = prisma({ market: 'EG' });
    await patientMarketSignal(p, 'sub_9', {});
    expect((p as any).marketOf).toHaveBeenCalledWith('sub_9');
  });
  it('states nothing when the market is unknown, malformed or the profile is missing: the provider then decides (strict refusal), the sender never invents a market', async () => {
    for (const row of [null, undefined, {}, { market: null }, { market: '' }, { market: 'EGY' }, { market: 'E1' }, { market: 5 }]) expect(await patientMarketSignal(prisma(row), 's', {})).toEqual({});
  });
  it('a failing lookup never blocks the booking path: it states nothing', async () => {
    expect(await patientMarketSignal(prisma(null, true), 's', {})).toEqual({});
  });
  it('kill switch: off states nothing and does not even read the table (behaviour identical to before this change)', async () => {
    const p = prisma({ market: 'EG' });
    for (const v of ['false', '0', 'off', 'NO']) expect(await patientMarketSignal(p, 's', { [PATIENT_MARKET_SIGNAL_VAR]: v })).toEqual({});
    expect((p as any).marketOf).not.toHaveBeenCalled();
    expect(await patientMarketSignal(p, 's', { [PATIENT_MARKET_SIGNAL_VAR]: 'garbage' })).toEqual({ patientMarket: 'EG' }); // default and unknown values: ON
  });
  it('asMarketCode', () => { expect(asMarketCode('sa')).toBe('SA'); expect(asMarketCode('SAU')).toBeUndefined(); expect(asMarketCode(undefined)).toBeUndefined(); });
});
