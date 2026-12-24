import { SlugService } from './slug.service';

/** growth.slug-projection.v1 (kiorly-contracts 2.1.0): the producer side. Public slug and opaque ids only; synthetic data, no database. */
type Enq = { type: string; aggregateType: string; aggregateId: string; payload: Record<string, unknown>; dedupeKey: string };
const T0 = 1_800_000_000_000;

function mk(opts: { existing?: Record<string, unknown> | null; failEnqueue?: boolean } = {}) {
  const enqueued: Array<{ client: unknown; e: Enq }> = [];
  const outbox = { enqueue: jest.fn(async (client: unknown, e: Enq) => { if (opts.failEnqueue) throw new Error('outbox down'); enqueued.push({ client, e }); return {}; }) };
  const tx = { growthSlugHistory: { deleteMany: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() }, growthSlug: { update: jest.fn(async (a: { data: { slug: string } }) => ({ ...a.data, updatedAt: new Date(T0 + 5000) })) } };
  const prisma = {
    growthSlug: {
      findUnique: jest.fn(async (a: { where: Record<string, unknown> }) => ('market_entityType_entityId' in a.where ? (opts.existing ?? null) : null)),
      create: jest.fn(async (a: { data: { slug: string } }) => ({ ...a.data, updatedAt: new Date(T0) })),
      deleteMany: jest.fn(async () => ({ count: 1 })),
    },
    growthSlugHistory: { findUnique: jest.fn(async () => null), deleteMany: jest.fn(async () => ({ count: 0 })) },
    $transaction: jest.fn(async (arg: unknown) => (typeof arg === 'function' ? (arg as (t: unknown) => Promise<unknown>)(tx) : Promise.all(arg as Promise<unknown>[]))),
  };
  return { svc: new SlugService(prisma as never, undefined, outbox as never), enqueued, outbox, prisma, tx };
}

describe('SlugService emits the growth slug projection events', () => {
  it('ensure creates a slug and enqueues one upserted event with the contract fields (version = epoch ms of the row update)', async () => {
    const { svc, enqueued } = mk();
    const slug = await svc.ensure({ entityType: 'CLINIC', entityId: 'cln_1', name: 'Nile Clinic', market: 'EG' });
    expect(enqueued).toHaveLength(1);
    const { e } = enqueued[0];
    expect(e.type).toBe('growth.slug.upserted.v1');
    expect(e.aggregateType).toBe('GrowthSlug');
    expect(e.aggregateId).toBe('EG:CLINIC:cln_1');
    expect(e.payload).toMatchObject({ market: 'EG', entityType: 'CLINIC', slug, entityId: 'cln_1', version: T0 });
    expect(Object.keys(e.payload).sort()).toEqual(['entityId', 'entityType', 'market', 'occurredAt', 'slug', 'version']);
    expect(e.dedupeKey).toBe(`growth-slug:upserted:EG:CLINIC:cln_1:${T0}`);
  });
  it('ensure of an entity that already has a slug emits nothing', async () => {
    const { svc, enqueued } = mk({ existing: { id: 'gs_1', slug: 'nile-clinic' } });
    expect(await svc.ensure({ entityType: 'CLINIC', entityId: 'cln_1', market: 'EG' })).toBe('nile-clinic');
    expect(enqueued).toHaveLength(0);
  });
  it('rename enqueues inside the caller transaction (same client as the slug update), so the change and the event commit together', async () => {
    const { svc, enqueued, tx } = mk({ existing: { id: 'gs_1', slug: 'old-name', entityId: 'cln_1' } });
    await svc.rename({ entityType: 'CLINIC', entityId: 'cln_1', newSlug: 'new-name', market: 'EG' });
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].client).toBe(tx);
    expect(enqueued[0].e.payload).toMatchObject({ slug: 'new-name', entityId: 'cln_1', version: T0 + 5000 });
  });
  it('rename to the same slug emits nothing', async () => {
    const { svc, enqueued } = mk({ existing: { id: 'gs_1', slug: 'same-name', entityId: 'cln_1' } });
    await svc.rename({ entityType: 'CLINIC', entityId: 'cln_1', newSlug: 'same-name', market: 'EG' });
    expect(enqueued).toHaveLength(0);
  });
  it('release enqueues a removed event that carries the withdrawn slug and the entity id; releasing an entity without a slug emits nothing', async () => {
    const a = mk({ existing: { id: 'gs_1', slug: 'old-name', entityId: 'cln_1' } });
    await a.svc.release('CLINIC', 'cln_1', 'EG');
    expect(a.enqueued).toHaveLength(1);
    expect(a.enqueued[0].e.type).toBe('growth.slug.removed.v1');
    expect(a.enqueued[0].e.aggregateId).toBe('EG:CLINIC:cln_1');
    expect(a.enqueued[0].e.payload).toMatchObject({ market: 'EG', entityType: 'CLINIC', slug: 'old-name', entityId: 'cln_1' });
    const b = mk();
    await b.svc.release('CLINIC', 'cln_2', 'EG');
    expect(b.enqueued).toHaveLength(0);
  });
  it('outside a transaction a failed enqueue never undoes the slug (the owner snapshot read repairs it)', async () => {
    const { svc, outbox } = mk({ failEnqueue: true });
    await expect(svc.ensure({ entityType: 'CLINIC', entityId: 'cln_3', name: 'Giza Clinic', market: 'EG' })).resolves.toMatch(/^[a-z0-9-]+$/);
    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
  });
  it('without an outbox the service behaves as before (the dependency is optional)', async () => {
    const prisma = { growthSlug: { findUnique: jest.fn(async () => null), create: jest.fn(async (a: { data: { slug: string } }) => ({ ...a.data, updatedAt: new Date(T0) })) }, growthSlugHistory: { findUnique: jest.fn(async () => null) } };
    await expect(new SlugService(prisma as never).ensure({ entityType: 'LAB', entityId: 'lab_1', name: 'Delta Lab', market: 'EG' })).resolves.toMatch(/^[a-z0-9-]+$/);
  });
});
