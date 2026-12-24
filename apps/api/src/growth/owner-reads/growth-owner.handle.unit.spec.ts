import { SERVICE_HANDLE_EXPOSURE } from '@kiorly/platform/service-ports/owner-port-catalogue';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { GROWTH_DEFAULT_PAYLOADS } from '../config/growth-defaults';
import { GrowthOwnerHandle, OWNER_SLUG_LIMIT } from './growth-owner.handle';

/** growth.slug-projection.v1 and growth.widget-policy.v1 (kiorly-contracts 2.1.0): the marketplace-served read handle. */
const at = (ms: number) => new Date(ms);
const row = (n: number, o: Record<string, unknown> = {}) => ({ id: `gs_${String(n).padStart(3, '0')}`, market: 'EG', entityType: 'CLINIC', entityId: `cln_${n}`, slug: `clinic-${n}`, updatedAt: at(1_800_000_000_000 + n * 1000), ...o });

function mk(rows: ReturnType<typeof row>[], resolved?: unknown) {
  const findMany = jest.fn(async (q: { where: any; take: number }) => {
    let r = rows.filter((x) => (!q.where.market || x.market === q.where.market) && (!q.where.entityType || x.entityType === q.where.entityType) && (!q.where.slug || x.slug === q.where.slug));
    const o = q.where.OR; if (o) r = r.filter((x) => x.updatedAt > o[0].updatedAt.gt || (x.updatedAt.getTime() === o[1].updatedAt.getTime() && x.id > o[1].id.gt));
    return [...r].sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || (a.id < b.id ? -1 : 1)).slice(0, q.take);
  });
  const resolve = jest.fn(async () => resolved);
  return { h: new GrowthOwnerHandle({ growthSlug: { findMany } } as never, { resolve } as never), findMany, resolve };
}
const policyRow = (o: Record<string, unknown> = {}) => ({ versionId: 'gcv_1', version: 3, kind: 'WIDGET_POLICY', scope: 'MARKET', scopeId: 'EG', payload: { maxOriginsPerOrg: 5 }, source: 'ACTIVE', effectiveFrom: at(1_798_761_600_000), ...o });

describe('growthOwner.slugSnapshot', () => {
  const rows = [1, 2, 3, 4, 5].map((n) => row(n));
  it('pages by an opaque cursor in update order and ends with a null cursor; the snapshot covers every row exactly once', async () => {
    const { h } = mk(rows); const seen: string[] = []; let cursor: string | undefined; let pages = 0;
    do { const p = await h.slugSnapshot({ limit: 2, after: cursor }); seen.push(...p.items.map((i) => i.slug)); cursor = p.nextCursor ?? undefined; pages++; } while (cursor);
    expect(seen).toEqual(['clinic-1', 'clinic-2', 'clinic-3', 'clinic-4', 'clinic-5']); expect(pages).toBe(3);
  });
  it('rows carry exactly the contract fields; version is the epoch ms of the last update', async () => {
    const { h } = mk(rows); const p = await h.slugSnapshot({ limit: 1 });
    expect(p.items[0]).toEqual({ market: 'EG', entityType: 'CLINIC', slug: 'clinic-1', entityId: 'cln_1', version: 1_800_000_001_000 });
    expect(Object.keys(p)).toEqual(['items', 'nextCursor', 'asOf']); expect(new Date(p.asOf).toISOString()).toBe(p.asOf);
  });
  it('a renamed slug (newer updatedAt) reappears after the stored cursor, so the consumer sees the change', async () => {
    const first = mk(rows); const p1 = await first.h.slugSnapshot({ limit: 5 }); expect(p1.nextCursor).toBeNull();
    const renamed = rows.map((r) => (r.id === 'gs_002' ? { ...r, slug: 'renamed', updatedAt: at(1_800_000_100_000) } : r));
    const cursorAfterAll = (await mk(rows).h.slugSnapshot({ limit: 4 })).nextCursor!;
    const p2 = await mk(renamed).h.slugSnapshot({ after: cursorAfterAll });
    expect(p2.items.map((i) => i.slug)).toEqual(['clinic-5', 'renamed']);
  });
  it('filters: single slug lookup, market and entity type', async () => {
    const { h, findMany } = mk([...rows, row(9, { entityType: 'DOCTOR', slug: 'dr-nine', entityId: 'doc_9', market: 'AE' })]);
    expect((await h.slugSnapshot({ entityType: 'CLINIC', slug: 'clinic-3' })).items.map((i) => i.entityId)).toEqual(['cln_3']);
    expect((await h.slugSnapshot({ market: 'AE' })).items.map((i) => i.slug)).toEqual(['dr-nine']);
    expect(findMany.mock.calls.at(-1)![0].where).toMatchObject({ market: 'AE' });
  });
  it('limit defaults to 200, is capped at 500 and the query asks for one extra row', async () => {
    const { h, findMany } = mk(rows);
    await h.slugSnapshot(); expect(findMany.mock.calls[0][0].take).toBe(OWNER_SLUG_LIMIT.default + 1);
    await expect(h.slugSnapshot({ limit: OWNER_SLUG_LIMIT.max + 1 })).rejects.toMatchObject({ status: 400 });
  });
  it('rejects malformed input before touching the database', async () => {
    const { h, findMany } = mk(rows);
    for (const bad of [{ market: 'egypt' }, { entityType: 'PATIENT' }, { slug: 'Bad Slug' }, { limit: 0 }, { limit: 1.5 }, { after: '%%%' }, { after: Buffer.from('nodot').toString('base64url') }, { after: 'x'.repeat(201) }]) {
      await expect(h.slugSnapshot(bad as never)).rejects.toMatchObject({ status: 400 });
    }
    expect(findMany).not.toHaveBeenCalled();
  });
  it('exposes no write: the handle holds no create, update or delete call', () => {
    const src = Object.getOwnPropertyNames(GrowthOwnerHandle.prototype); expect(src.sort()).toEqual(['constructor', 'slugSnapshot', 'widgetPolicy']);
  });
});

describe('growthOwner.widgetPolicy', () => {
  it('returns the ACTIVE version with scope fields, merged over the proposed default so the document is complete', async () => {
    const { h, resolve } = mk([], policyRow());
    const a = (await h.widgetPolicy({ market: 'EG' }))!;
    expect(resolve).toHaveBeenCalledWith('WIDGET_POLICY', { market: 'EG' });
    expect(a).toMatchObject({ version: 3, scope: 'MARKET', scopeId: 'EG', versionId: 'gcv_1', publishedAt: '2027-01-01T00:00:00.000Z' });
    expect(a.policy).toEqual({ ...(GROWTH_DEFAULT_PAYLOADS.WIDGET_POLICY as object), maxOriginsPerOrg: 5 });
    expect(Object.keys(a).sort()).toEqual(['policy', 'publishedAt', 'scope', 'scopeId', 'version', 'versionId']);
  });
  it('a GLOBAL version reports an empty scopeId', async () => {
    const { h } = mk([], policyRow({ scope: 'GLOBAL', scopeId: '' }));
    expect(await h.widgetPolicy()).toMatchObject({ scope: 'GLOBAL', scopeId: '' });
  });
  it('null when only the proposed default is in force (the caller uses its in-process default)', async () => {
    expect(await mk([], policyRow({ source: 'PROPOSED_DEFAULT' })).h.widgetPolicy()).toBeNull();
    expect(await mk([], policyRow({ effectiveFrom: null })).h.widgetPolicy()).toBeNull();
  });
  it('v1 ignores entityType and entityId and rejects a malformed market', async () => {
    const { h, resolve } = mk([], policyRow());
    await h.widgetPolicy({ entityType: 'CLINIC', entityId: 'cln_1' }); expect(resolve).toHaveBeenCalledWith('WIDGET_POLICY', { market: undefined });
    await expect(h.widgetPolicy({ market: 'egypt' })).rejects.toMatchObject({ status: 400 });
  });
});

describe('growthOwner exposure (platform catalogue) matches this implementation', () => {
  it('the catalogue exposes exactly the two methods this handle implements, as reads, on the marketplace', () => {
    const ex = SERVICE_HANDLE_EXPOSURE.growthOwner;
    expect(ex.zone).toBe('MARKETPLACE'); expect(ex.command).toEqual([]); expect([...ex.read].sort()).toEqual(['slugSnapshot', 'widgetPolicy']);
    for (const m of ex.read) expect(typeof (GrowthOwnerHandle.prototype as unknown as Record<string, unknown>)[m]).toBe('function');
    expect(typeof (SVC as Record<string, unknown>).growthOwner).toBe('symbol');
  });
});
