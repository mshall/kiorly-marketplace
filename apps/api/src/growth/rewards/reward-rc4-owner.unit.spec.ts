import fc from 'fast-check';
import {
  RC4_ID_CHUNK, RC4_MAX_PAGES, RC4_MAX_PERIOD_DAYS, RC4_PAGE_LIMIT, REWARD_RC4_OWNER_ENV,
  checkRc4ViaOwner, rc4Breaches, rc4OwnerSourceOn, restoredSumsFromLots, type RewardBearingPayment, type RewardBearingReads,
} from './reward-rc4-owner';

/**
 * Q-239 (coordinator ruling Q-118 D-3 option (b)): RC-4 of the reward reconciliation reads the reward-bearing payments from the Pay owner
 * (`payReads.listRewardBearing`, backend-components draft PR 240) instead of joining `"PaymentIntent"`, and keeps the RESTORED lot sums local.
 * Measurement (Marketplace main `252a8e57`): `rewardMinor` (`schema.prisma:670`) and the `REFUNDED` status (`:649`) live only on `PaymentIntent`
 * (db PLATFORM, pay ledger set); no MARKETPLACE-zone table carries them, so option (a) is not available.
 *
 * Rules pinned here: switched by `GROWTH_REWARD_RC4_OWNER_SOURCE` (PROPOSAL, default OFF; OFF answers 403 FEATURE_DISABLED { key, scope: 'env' }, ADR-023);
 * fail closed (owner absent, down, malformed or past the page cap answers ok:false, never a pass); bounded (period at most 366 days, pages of 500,
 * at most 200 pages, local sums in chunks of 200); integer minor units. Read only: no idempotency key (nothing is written), no ledger entry, no event.
 * DRAFT VEHICLE (PR 706, never merges): the implementing PR is P12-16 PR-4, which wires this check into RewardReconcileJob and carries these cases unchanged.
 */

const ON = { [REWARD_RC4_OWNER_ENV]: 'true' };
const FROM = '2026-12-01T00:00:00.000Z';
const TO = '2027-01-01T00:00:00.000Z';
type Lot = { kind: string; reasonCode: string; amountMinor: number };

/** The legacy RC-4 SQL (`reward-reconcile.job.ts`) evaluated in memory: the oracle the owner path must agree with. */
const legacyRc4 = (payments: RewardBearingPayment[], lots: Lot[]) => payments.filter((p) => p.rewardMinor > 0).filter((p) => {
  const s = lots.filter((l) => l.kind === 'RESTORED' && l.reasonCode.startsWith(`RESTORED:${p.id}`)).reduce((a, l) => a + l.amountMinor, 0);
  return s > p.rewardMinor || (p.status === 'REFUNDED' && s !== p.rewardMinor);
}).map((p) => p.id);

/** A paging owner over a fixed list, honouring limit and the opaque cursor. */
function owner(payments: RewardBearingPayment[]) {
  const calls: Array<{ from: string; to: string; limit?: number; after?: string }> = [];
  const reads: RewardBearingReads = {
    listRewardBearing: jest.fn(async (i) => {
      calls.push(i);
      const start = i.after ? Number(i.after) : 0;
      const items = payments.slice(start, start + (i.limit ?? 200));
      return { items, nextAfter: start + items.length < payments.length ? String(start + items.length) : null };
    }),
  };
  return { reads, calls };
}
const sumsFrom = (lots: Lot[]) => {
  const chunks: string[][] = [];
  const fn = jest.fn(async (ids: string[]) => {
    chunks.push(ids);
    return new Map(ids.map((id) => [id, lots.filter((l) => l.kind === 'RESTORED' && l.reasonCode.startsWith(`RESTORED:${id}`)).reduce((a, l) => a + l.amountMinor, 0)]));
  });
  return { fn, chunks };
};
const apiErr = async (p: Promise<unknown>, status: number, code: string, extra: Record<string, unknown> = {}) => {
  const e = (await p.then(() => { throw new Error('expected a rejection'); }, (x: unknown) => x)) as { getStatus?: () => number; getResponse?: () => unknown };
  expect(e.getStatus?.()).toBe(status);
  expect(e.getResponse?.()).toMatchObject({ code, ...extra });
};
const failClosed = (r: { id: string; ok: boolean; sample: string[] }, reason: string) => { expect(r.id).toBe('RC-4'); expect(r.ok).toBe(false); expect(r.sample).toEqual([reason]); };

describe('Q-239 D-3 RC-4 via the Pay owner (bounded, fail closed, default OFF)', () => {
  it('is OFF by default: unset or anything but "true" answers 403 FEATURE_DISABLED { key, scope: env } and never calls the owner or the local sums', async () => {
    const { reads } = owner([{ id: 'p1', status: 'REFUNDED', rewardMinor: 10 }]);
    const { fn } = sumsFrom([]);
    for (const v of [undefined, '', 'false', '1', 'on', 'yes', 'tru']) {
      expect(rc4OwnerSourceOn({ [REWARD_RC4_OWNER_ENV]: v })).toBe(false);
      await apiErr(checkRc4ViaOwner({ env: { [REWARD_RC4_OWNER_ENV]: v }, owner: reads, restoredSums: fn }, { from: FROM, to: TO }), 403, 'FEATURE_DISABLED', { key: REWARD_RC4_OWNER_ENV, scope: 'env' });
    }
    expect(rc4OwnerSourceOn({ [REWARD_RC4_OWNER_ENV]: ' TRUE ' })).toBe(true);
    expect(reads.listRewardBearing).not.toHaveBeenCalled();
    expect(fn).not.toHaveBeenCalled();
  });

  it('owner absent (Pay not split, or not bound) is ok:false OWNER_UNAVAILABLE, never a pass', async () => {
    const { fn } = sumsFrom([]);
    for (const o of [undefined, null]) failClosed(await checkRc4ViaOwner({ env: ON, owner: o, restoredSums: fn }, { from: FROM, to: TO }), 'OWNER_UNAVAILABLE');
    expect(fn).not.toHaveBeenCalled();
  });

  it('owner down (any rejection, on any page) is ok:false OWNER_UNAVAILABLE and the partial pages are not judged', async () => {
    const { fn } = sumsFrom([]);
    const down: RewardBearingReads = { listRewardBearing: jest.fn().mockRejectedValue(Object.assign(new Error('port down'), { status: 503, code: 'PAY_OWNER_UNAVAILABLE' })) };
    failClosed(await checkRc4ViaOwner({ env: ON, owner: down, restoredSums: fn }, { from: FROM, to: TO }), 'OWNER_UNAVAILABLE');
    const second: RewardBearingReads = { listRewardBearing: jest.fn().mockResolvedValueOnce({ items: [{ id: 'p1', status: 'CAPTURED', rewardMinor: 5 }], nextAfter: 'c1' }).mockRejectedValueOnce(new Error('timeout')) };
    failClosed(await checkRc4ViaOwner({ env: ON, owner: second, restoredSums: fn }, { from: FROM, to: TO }), 'OWNER_UNAVAILABLE');
    expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    ['items not an array', { items: null, nextAfter: null }],
    ['a fractional rewardMinor', { items: [{ id: 'p1', status: 'CAPTURED', rewardMinor: 1.5 }], nextAfter: null }],
    ['a zero rewardMinor', { items: [{ id: 'p1', status: 'CAPTURED', rewardMinor: 0 }], nextAfter: null }],
    ['a negative rewardMinor', { items: [{ id: 'p1', status: 'CAPTURED', rewardMinor: -3 }], nextAfter: null }],
    ['an unsafe integer', { items: [{ id: 'p1', status: 'CAPTURED', rewardMinor: Number.MAX_SAFE_INTEGER + 1 }], nextAfter: null }],
    ['a string amount', { items: [{ id: 'p1', status: 'CAPTURED', rewardMinor: '5' }], nextAfter: null }],
    ['an empty id', { items: [{ id: '', status: 'CAPTURED', rewardMinor: 5 }], nextAfter: null }],
    ['a missing status', { items: [{ id: 'p1', rewardMinor: 5 }], nextAfter: null }],
    ['an empty status', { items: [{ id: 'p1', status: '', rewardMinor: 5 }], nextAfter: null }],
    ['a numeric status', { items: [{ id: 'p1', status: 7, rewardMinor: 5 }], nextAfter: null }],
    ['a null status', { items: [{ id: 'p1', status: null, rewardMinor: 5 }], nextAfter: null }],
    ['a duplicate id', { items: [{ id: 'p1', status: 'CAPTURED', rewardMinor: 5 }, { id: 'p1', status: 'CAPTURED', rewardMinor: 5 }], nextAfter: null }],
    ['a non-string cursor', { items: [], nextAfter: 7 }],
    ['an empty cursor', { items: [], nextAfter: '' }],
    ['a page above the asked limit', { items: Array.from({ length: RC4_PAGE_LIMIT + 1 }, (_, n) => ({ id: `p${n}`, status: 'CAPTURED', rewardMinor: 1 })), nextAfter: null }],
  ])('a malformed owner answer (%s) is ok:false OWNER_MALFORMED', async (_name, answer) => {
    const { fn } = sumsFrom([]);
    const bad: RewardBearingReads = { listRewardBearing: jest.fn().mockResolvedValue(answer) };
    failClosed(await checkRc4ViaOwner({ env: ON, owner: bad, restoredSums: fn }, { from: FROM, to: TO }), 'OWNER_MALFORMED');
    expect(fn).not.toHaveBeenCalled();
  });

  // Q-239 review F1 (DeepSeek, 511ef39f): the Pay owner returns every PaymentIntent status (orchestrated AUTHORIZED, VOIDED, PROCESSING, UNKNOWN too), and the legacy RC-4 SQL
  // has no status list: only REFUNDED is special. So any non-empty status string is accepted; SETTLED stands for a status the Marketplace does not know yet.
  it.each(['AUTHORIZED', 'VOIDED', 'PROCESSING', 'UNKNOWN', 'CREATED', 'FAILED', 'SETTLED'])('a reward-bearing payment in status %s is judged like the legacy SQL, never OWNER_MALFORMED', async (status) => {
    const run = async (restored: number) => {
      const { reads } = owner([{ id: 'p1', status, rewardMinor: 10 }]);
      return checkRc4ViaOwner({ env: ON, owner: reads, restoredSums: jest.fn().mockResolvedValue(new Map([['p1', restored]])) }, { from: FROM, to: TO });
    };
    expect(await run(0)).toEqual({ id: 'RC-4', name: expect.any(String), ok: true, count: 0, sample: [] });
    expect(await run(4)).toEqual({ id: 'RC-4', name: expect.any(String), ok: true, count: 0, sample: [] });
    expect(await run(10)).toEqual({ id: 'RC-4', name: expect.any(String), ok: true, count: 0, sample: [] });
    expect(await run(11)).toEqual({ id: 'RC-4', name: expect.any(String), ok: false, count: 1, sample: ['p1'] });
  });

  it('an owner that never ends stops at RC4_MAX_PAGES calls and is ok:false OWNER_PAGE_CAP (bounded, no partial pass)', async () => {
    let n = 0;
    const endless: RewardBearingReads = { listRewardBearing: jest.fn(async () => ({ items: [{ id: `p${n}`, status: 'CAPTURED', rewardMinor: 1 }], nextAfter: `c${++n}` })) };
    const { fn } = sumsFrom([]);
    failClosed(await checkRc4ViaOwner({ env: ON, owner: endless, restoredSums: fn }, { from: FROM, to: TO }), 'OWNER_PAGE_CAP');
    expect(endless.listRewardBearing).toHaveBeenCalledTimes(RC4_MAX_PAGES);
    expect(fn).not.toHaveBeenCalled();
  });

  it('the local lot sums failing or answering a non-integer is ok:false LOCAL_SUMS_UNAVAILABLE / LOCAL_SUMS_MALFORMED', async () => {
    const { reads } = owner([{ id: 'p1', status: 'REFUNDED', rewardMinor: 10 }]);
    failClosed(await checkRc4ViaOwner({ env: ON, owner: reads, restoredSums: jest.fn().mockRejectedValue(new Error('db down')) }, { from: FROM, to: TO }), 'LOCAL_SUMS_UNAVAILABLE');
    for (const v of [1.5, -1, Number.NaN, '10' as never]) {
      failClosed(await checkRc4ViaOwner({ env: ON, owner: reads, restoredSums: jest.fn().mockResolvedValue(new Map([['p1', v]])) }, { from: FROM, to: TO }), 'LOCAL_SUMS_MALFORMED');
    }
    failClosed(await checkRc4ViaOwner({ env: ON, owner: reads, restoredSums: jest.fn().mockResolvedValue(new Map()) }, { from: FROM, to: TO }), 'LOCAL_SUMS_MALFORMED');
  });

  it('refuses a missing, malformed, reversed or longer-than-366-day period with a 400 before any read', async () => {
    const { reads } = owner([]);
    const { fn } = sumsFrom([]);
    const run = (p: unknown) => checkRc4ViaOwner({ env: ON, owner: reads, restoredSums: fn }, p as never);
    await apiErr(run(undefined), 400, 'RC4_PERIOD_REQUIRED');
    await apiErr(run({ from: FROM }), 400, 'RC4_PERIOD_REQUIRED');
    await apiErr(run({ from: 'x', to: TO }), 400, 'RC4_PERIOD_INVALID');
    await apiErr(run({ from: TO, to: FROM }), 400, 'RC4_PERIOD_INVALID');
    await apiErr(run({ from: FROM, to: FROM }), 400, 'RC4_PERIOD_INVALID');
    await apiErr(run({ from: FROM, to: new Date(Date.parse(FROM) + RC4_MAX_PERIOD_DAYS * 86_400_000 + 1).toISOString() }), 400, 'RC4_PERIOD_TOO_LONG');
    expect(reads.listRewardBearing).not.toHaveBeenCalled();
    await expect(run({ from: FROM, to: new Date(Date.parse(FROM) + RC4_MAX_PERIOD_DAYS * 86_400_000).toISOString() })).resolves.toMatchObject({ ok: true });
  });

  it('pages the owner with the cursor at RC4_PAGE_LIMIT, sums locally in chunks of RC4_ID_CHUNK, and flags exactly the legacy RC-4 breaches', async () => {
    const payments: RewardBearingPayment[] = Array.from({ length: 1203 }, (_, n) => ({ id: `pay${n}`, status: n % 3 === 0 ? 'REFUNDED' : 'CAPTURED', rewardMinor: 100 + n }));
    const lots: Lot[] = [
      { kind: 'RESTORED', reasonCode: 'RESTORED:pay3:r1', amountMinor: 103 }, // REFUNDED, exact: fine
      { kind: 'RESTORED', reasonCode: 'RESTORED:pay6:r1', amountMinor: 50 }, // REFUNDED, short: breach
      { kind: 'RESTORED', reasonCode: 'RESTORED:pay7:r1', amountMinor: 108 }, // CAPTURED, above paid: breach
      { kind: 'RESTORED', reasonCode: 'RESTORED:pay8:r1', amountMinor: 40 }, // CAPTURED, partial: fine
      { kind: 'REFUND_CREDIT', reasonCode: 'RESTORED:pay8:r2', amountMinor: 999 }, // another kind: ignored
    ];
    const { reads, calls } = owner(payments);
    const { fn, chunks } = sumsFrom(lots);
    const r = await checkRc4ViaOwner({ env: ON, owner: reads, restoredSums: fn }, { from: FROM, to: TO });
    expect(calls).toHaveLength(Math.ceil(1203 / RC4_PAGE_LIMIT));
    expect(calls.every((c) => c.limit === RC4_PAGE_LIMIT && c.from === FROM && c.to === TO)).toBe(true);
    expect(calls.map((c) => c.after)).toEqual([undefined, '500', '1000']);
    expect(chunks.every((c) => c.length <= RC4_ID_CHUNK)).toBe(true);
    expect(chunks.flat().sort()).toEqual(payments.map((p) => p.id).sort());
    const expected = legacyRc4(payments, lots);
    expect(r).toEqual({ id: 'RC-4', name: expect.any(String), ok: false, count: expected.length, sample: expected.slice(0, 10) });
    expect(expected).toContain('pay6'); expect(expected).toContain('pay7'); expect(expected).not.toContain('pay3'); expect(expected).not.toContain('pay8');
  });

  it('an empty period is a pass with count 0 (the owner answered; nothing to compare)', async () => {
    const { reads } = owner([]);
    const { fn } = sumsFrom([]);
    expect(await checkRc4ViaOwner({ env: ON, owner: reads, restoredSums: fn }, { from: FROM, to: TO })).toEqual({ id: 'RC-4', name: expect.any(String), ok: true, count: 0, sample: [] });
  });

  it('restoredSumsFromLots: one bounded read of the local RewardLot per chunk, bigint sums to integers, no write', async () => {
    const prisma = { $queryRaw: jest.fn(async () => [{ id: 'p1', s: BigInt(250) }, { id: 'p2', s: BigInt(0) }]), $executeRaw: jest.fn() };
    const sums = restoredSumsFromLots(prisma as never);
    expect(await sums([])).toEqual(new Map());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(await sums(['p1', 'p2'])).toEqual(new Map([['p1', 250], ['p2', 0]]));
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = (prisma.$queryRaw.mock.calls[0] as unknown[])[0] as { strings: string[]; values: unknown[] };
    expect(sql.strings.join('?')).toMatch(/FROM unnest\(\?::text\[\]\)[\s\S]*"RewardLot"[\s\S]*'RESTORED'[\s\S]*LIKE 'RESTORED:' \|\| p\."id" \|\| '%'/);
    expect(sql.strings.join('?')).not.toMatch(/PaymentIntent|Refund"|INSERT|UPDATE|DELETE/);
    expect(sql.values).toEqual([['p1', 'p2']]);
    await expect(sums(Array.from({ length: RC4_ID_CHUNK + 1 }, (_, n) => `p${n}`))).rejects.toThrow();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('property: for any payments, lots and page size, the owner path flags exactly the legacy SQL set, in integer minor units', async () => {
    const arbPay = fc.record({ n: fc.integer({ min: 0, max: 60 }), status: fc.oneof(fc.constantFrom('CREATED', 'PROCESSING', 'AUTHORIZED', 'CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'VOIDED', 'FAILED', 'UNKNOWN'), fc.string({ minLength: 1, maxLength: 20 })), rewardMinor: fc.integer({ min: 1, max: 2_000_000 }) });
    const arbLot = fc.record({ n: fc.integer({ min: 0, max: 60 }), kind: fc.constantFrom('RESTORED', 'RESTORED', 'REFUND_CREDIT', 'EARNED'), suffix: fc.constantFrom('', ':r1', ':r2'), amountMinor: fc.integer({ min: 1, max: 2_000_000 }) });
    await fc.assert(fc.asyncProperty(fc.uniqueArray(arbPay, { selector: (p) => p.n, maxLength: 40 }), fc.array(arbLot, { maxLength: 60 }), async (ps, ls) => {
      const payments = ps.map((p) => ({ id: `pay_${p.n}`, status: p.status, rewardMinor: p.rewardMinor }));
      const lots = ls.map((l) => ({ kind: l.kind, reasonCode: `RESTORED:pay_${l.n}${l.suffix}`, amountMinor: l.amountMinor }));
      const { reads } = owner(payments);
      const { fn } = sumsFrom(lots);
      const r = await checkRc4ViaOwner({ env: ON, owner: reads, restoredSums: fn }, { from: FROM, to: TO });
      const legacy = legacyRc4(payments, lots);
      expect(r.ok).toBe(legacy.length === 0);
      expect(r.count).toBe(legacy.length);
      expect(r.sample).toEqual(legacy.slice(0, 10));
      const sums = await fn(payments.map((p) => p.id));
      expect(rc4Breaches(payments, sums)).toEqual(legacy);
      for (const v of sums.values()) expect(Number.isSafeInteger(v)).toBe(true);
    }), { numRuns: 200 });
  });
});
