jest.mock('@kiorly/platform/prisma/prisma.service', () => ({ PrismaService: class PrismaService {} })); // the real one pulls ESM-only Nest into a unit run; only the injection token is needed here
import { MARKETPLACE_OWNED_DELEGATES, READ_OPS, readViews } from '@kiorly/platform/common/ports/owner-reads.port';
import { MARKETPLACE_READ_PROVIDERS } from '../../growth/marketplace-reads.providers';

const fakeDelegate = () => ({ findMany: jest.fn(async () => [1]), findFirst: jest.fn(), findUnique: jest.fn(), count: jest.fn(async () => 2), groupBy: jest.fn(), aggregate: jest.fn(), update: jest.fn(), updateMany: jest.fn(async () => ({ count: 4 })), create: jest.fn(), delete: jest.fn() });
const fakePrisma = (names: readonly string[]) => Object.fromEntries(names.map((n) => [n, fakeDelegate()])) as never;

describe('owner read ports, batch 2', () => {
  it('MARKETPLACE_OWNED_READS exposes one read-only view per delegate', async () => {
    for (const names of [MARKETPLACE_OWNED_DELEGATES]) {
      const prisma = fakePrisma(names);
      const views = readViews(prisma, names as never) as Record<string, Record<string, unknown>>;
      expect(Object.keys(views).sort()).toEqual([...names].sort());
      for (const n of names) {
        expect(Object.keys(views[n]!).sort()).toEqual([...READ_OPS].sort());
        expect(views[n]!['updateMany']).toBeUndefined();
      }
      expect(await (views[names[0]!]!['findMany'] as () => Promise<unknown>)()).toEqual([1]);
    }
    expect(MARKETPLACE_READ_PROVIDERS).toHaveLength(1);
  });
});
