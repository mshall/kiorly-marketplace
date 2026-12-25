import { SERVICE_HANDLE_EXPOSURE } from '@kiorly/platform/service-ports/owner-port-catalogue';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { fixture, schemaOf } from '../../served-handles/d09-contract';
import { ReviewsPublicHandle } from './reviews-public.handle';

/** reviews.public-summary.v1 (kiorly-contracts 2.2.0): the marketplace-served read handle, answered against the contract schemas and the provider's fixtures. */
type R = { id: string; providerId: string; sub: string; rating: number; text: string | null; status: string; countsInRating: boolean; commentState: string; authorLabel: string | null; clinicReply: string | null; createdAt: Date; providerType: string; orgRef: string | null; source: string };
let n = 0;
const rev = (o: Partial<R> = {}): R => { n++; return { id: `rev_${String(n).padStart(3, '0')}`, providerId: 'prv_A', sub: `sub_${n}`, rating: 5, text: null, status: 'VISIBLE', countsInRating: true, commentState: 'NONE', authorLabel: null, clinicReply: null, createdAt: new Date(1_800_000_000_000 + n * 1000), providerType: 'CLINIC_DOCTOR', orgRef: null, source: 'KIORLY_BOOKING', ...o }; };

function matches(r: R, w: any): boolean {
  for (const [k, v] of Object.entries(w) as [string, any][]) {
    const x = (r as any)[k];
    if (v && typeof v === 'object' && 'in' in v) { if (!v.in.includes(x)) return false; }
    else if (v && typeof v === 'object' && 'not' in v) { if (v.not === null ? x === null : x === v.not) return false; }
    else if (x !== v) return false;
  }
  return true;
}
function mk(rows: R[]) {
  const findMany = jest.fn(async (q: any) => rows.filter((r) => matches(r, q.where)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1)).slice(0, q.take));
  const groupBy = jest.fn(async (q: any) => { const m = new Map<string, { providerId: string; _count: { _all: number }; _sum: { rating: number } }>(); for (const r of rows.filter((x) => matches(x, q.where))) { const g = m.get(r.providerId) ?? { providerId: r.providerId, _count: { _all: 0 }, _sum: { rating: 0 } }; g._count._all++; g._sum.rating += r.rating; m.set(r.providerId, g); } return [...m.values()]; });
  return { h: new ReviewsPublicHandle({ review: { findMany, groupBy } } as never), findMany, groupBy };
}
const summarySchema = schemaOf('kiorly-reviews-public.v1.openapi.json', 'PublicSummary');
const orgSchema = schemaOf('kiorly-reviews-public.v1.openapi.json', 'OrgFeedback');

describe('reviewsPublic.publicSummary', () => {
  it('counts only reviews that count in the public rating: HIDDEN, not-counted and the caller\'s own account are left out', async () => {
    const { h } = mk([rev({ rating: 5 }), rev({ rating: 4 }), rev({ rating: 1, status: 'HIDDEN' }), rev({ rating: 1, countsInRating: false }), rev({ rating: 2, sub: 'sub_me' }), rev({ providerId: 'prv_B', rating: 3 })]);
    const a = await h.publicSummary({ providerIds: ['prv_A', 'prv_B'], excludeSub: 'sub_me' });
    expect(a.items).toEqual([{ providerId: 'prv_A', count: 2, ratingSum: 9, average: 4.5 }, { providerId: 'prv_B', count: 1, ratingSum: 3, average: 3 }]);
  });
  it('a pending-moderation review counts in the stars (countsInRating) but its comment never appears in recent', async () => {
    const { h } = mk([rev({ rating: 4, status: 'PENDING_MODERATION', text: 'held', commentState: 'PENDING_MODERATION' })]);
    const a = await h.publicSummary({ providerIds: ['prv_A'] });
    expect(a.items[0]).toMatchObject({ count: 1, ratingSum: 4 }); expect(a.recent).toEqual([]);
  });
  it('recent: newest first, only VISIBLE with a text in a public state, capped by recentLimit (0 returns none)', async () => {
    const rows = [rev({ text: 'one', commentState: 'PUBLISHED', authorLabel: 'Sara M.', clinicReply: 'Thank you' }), rev({ text: 'two', commentState: 'MASKED' }), rev({ text: 'hidden state', commentState: 'HIDDEN' }), rev({ text: null }), rev({ text: 'three', commentState: 'NONE' })];
    const { h, findMany } = mk(rows);
    const a = await h.publicSummary({ providerIds: ['prv_A'], recentLimit: 2 });
    expect(a.recent.map((r) => r.text)).toEqual(['three', 'two']);
    const b = await h.publicSummary({ providerIds: ['prv_A'] });
    expect(b.recent.map((r) => r.text)).toEqual(['three', 'two', 'one']);
    expect(b.recent[2]).toMatchObject({ authorLabel: 'Sara M.', reply: 'Thank you' }); expect(b.recent[0]).toMatchObject({ authorLabel: null, reply: null });
    findMany.mockClear(); expect((await h.publicSummary({ providerIds: ['prv_A'], recentLimit: 0 })).recent).toEqual([]); expect(findMany).not.toHaveBeenCalled();
  });
  it('never exposes the reviewer account, booking, moderation state or organisation reference', async () => {
    const { h } = mk([rev({ text: 'ok', commentState: 'PUBLISHED', orgRef: 'org_secret' })]);
    const wire = JSON.stringify(await h.publicSummary({ providerIds: ['prv_A'] }));
    expect(wire).not.toMatch(/sub_|org_secret|bookingId|moderation|reportCount|PUBLISHED/);
  });
  it('the answer validates against the contract schema, and an empty set matches the provider fixture shape', async () => {
    const { h } = mk([rev({ text: 'fine', commentState: 'PUBLISHED' }), rev({ providerId: 'prv_B', rating: 3 })]);
    expect(summarySchema(await h.publicSummary({ providerIds: ['prv_A', 'prv_B'] }))).toEqual({ ok: true, errors: [] });
    const empty = await mk([]).h.publicSummary({ providerIds: ['prv_Z'] });
    expect(summarySchema(empty).ok).toBe(true);
    expect({ ...empty, asOf: 'x' }).toEqual({ ...fixture('reviews-public-summary-v1', 'public-summary-empty'), asOf: 'x' });
    expect(summarySchema(fixture('reviews-public-summary-v1', 'public-summary')).ok).toBe(true);
  });
  it.each([
    ['no providerIds', {}], ['empty providerIds', { providerIds: [] }], ['51 providerIds', { providerIds: Array.from({ length: 51 }, (_, i) => `p${i}`) }], ['non-string id', { providerIds: [1] }], ['65-char id', { providerIds: ['x'.repeat(65)] }],
    ['empty excludeSub', { providerIds: ['a'], excludeSub: '' }], ['recentLimit 21', { providerIds: ['a'], recentLimit: 21 }], ['recentLimit -1', { providerIds: ['a'], recentLimit: -1 }], ['fractional recentLimit', { providerIds: ['a'], recentLimit: 1.5 }],
  ])('rejects %s with a typed 400 before any read', async (_n, input) => {
    const { h, findMany, groupBy } = mk([]);
    await expect(h.publicSummary(input as never)).rejects.toMatchObject({ status: 400, response: expect.objectContaining({ code: 'REVIEWS_INVALID_REQUEST' }) });
    expect(findMany).not.toHaveBeenCalled(); expect(groupBy).not.toHaveBeenCalled();
  });
  it('a database failure is not swallowed (the signed port answers a typed 503 and the caller shows no reviews)', async () => {
    const h = new ReviewsPublicHandle({ review: { groupBy: async () => { throw new Error('db down'); }, findMany: async () => [] } } as never);
    await expect(h.publicSummary({ providerIds: ['a'] })).rejects.toThrow('db down');
  });
});

describe('reviewsPublic.orgFeedback', () => {
  const org = (o: Partial<R> = {}) => rev({ providerType: 'DENTAL', orgRef: 'org_1', ...o });
  it('returns the newest VISIBLE rows of the organisation from a real booking, order or invitation; text only when PUBLISHED', async () => {
    const { h } = mk([org({ rating: 5, text: 'Painless', commentState: 'PUBLISHED', authorLabel: 'Omar K.' }), org({ rating: 4, text: 'masked text', commentState: 'MASKED' }), org({ rating: 3, source: 'WALK_IN' }), org({ status: 'HIDDEN' }), org({ orgRef: 'org_2' }), org({ providerType: 'LAB' })]);
    const a = await h.orgFeedback({ providerType: 'DENTAL', orgRef: 'org_1' });
    expect(a.items.map((r) => [r.rating, r.text, r.authorLabel])).toEqual([[4, null, null], [5, 'Painless', 'Omar K.']]);
    expect(orgSchema(a)).toEqual({ ok: true, errors: [] });
    expect(JSON.stringify(a)).not.toMatch(/org_1|sub_/);
  });
  it('limit defaults to and is capped at 100; the fixture validates', async () => {
    const { h, findMany } = mk([]);
    await h.orgFeedback({ providerType: 'DENTAL', orgRef: 'o' }); expect(findMany.mock.calls[0][0].take).toBe(100);
    await h.orgFeedback({ providerType: 'DENTAL', orgRef: 'o', limit: 7 }); expect(findMany.mock.calls[1][0].take).toBe(7);
    expect(orgSchema(fixture('reviews-public-summary-v1', 'org-feedback')).ok).toBe(true);
  });
  it.each([['unknown type', { providerType: 'HOSPITAL', orgRef: 'o' }], ['no type', { orgRef: 'o' }], ['no orgRef', { providerType: 'DENTAL' }], ['129-char orgRef', { providerType: 'DENTAL', orgRef: 'x'.repeat(129) }], ['limit 0', { providerType: 'DENTAL', orgRef: 'o', limit: 0 }], ['limit 101', { providerType: 'DENTAL', orgRef: 'o', limit: 101 }]])('rejects %s', async (_n, input) => {
    const { h, findMany } = mk([]);
    await expect(h.orgFeedback(input as never)).rejects.toMatchObject({ status: 400 }); expect(findMany).not.toHaveBeenCalled();
  });
});

describe('reviewsPublic exposure (platform catalogue) matches this implementation', () => {
  it('the catalogue exposes exactly the two methods this handle implements, as reads, on the marketplace', () => {
    const ex = SERVICE_HANDLE_EXPOSURE.reviewsPublic;
    expect(ex.zone).toBe('MARKETPLACE'); expect(ex.command).toEqual([]); expect([...ex.read].sort()).toEqual(['orgFeedback', 'publicSummary']);
    for (const m of ex.read) expect(typeof (ReviewsPublicHandle.prototype as unknown as Record<string, unknown>)[m]).toBe('function');
    expect(Object.getOwnPropertyNames(ReviewsPublicHandle.prototype).sort()).toEqual(['constructor', 'orgFeedback', 'publicSummary']);
    expect(typeof (SVC as Record<string, unknown>).reviewsPublic).toBe('symbol');
  });
});
