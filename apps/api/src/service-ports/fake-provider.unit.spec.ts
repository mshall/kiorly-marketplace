jest.mock('@kiorly/platform/prisma/prisma.service', () => ({ PrismaService: class PrismaService {} })); // only the injection token is needed
import { FakeProvider } from '../../test/fake-provider';
import { HttpPortTransport } from '@kiorly/platform/service-ports/http-port-transport';
import { OwnerPortRemote, remoteBookingIntentReads, remoteBookingIntentTx, remoteOwnedReads, remoteProviderIndexWrites, remoteServiceHandle } from '@kiorly/platform/service-ports/owner-port-clients';

/** The fake provider is the test peer of every marketplace suite that needs provider behaviour: it must speak the real wire (signature, allow-list, idempotency) and be honest about what it was not told. */
describe('FakeProvider (signed HTTP peer for marketplace tests)', () => {
  const fake = new FakeProvider();
  const bookingIntent = { findMany: jest.fn(async (_a?: unknown) => [{ id: 'bi1' }]), count: jest.fn(async () => 4), updateMany: jest.fn(async (_a?: unknown) => ({ count: 2 })) };
  const registryFacility = { findMany: jest.fn(async (_a?: unknown) => [{ id: 'p1' }]), updateMany: jest.fn(async (_a?: unknown) => ({ count: 1 })) };
  let remote: OwnerPortRemote;

  beforeAll(async () => {
    await fake.start();
    fake.attach({ bookingIntent, registryFacility, provider: { updateMany: jest.fn(async (_a?: unknown) => ({ count: 1 })) } } as never);
    remote = new OwnerPortRemote(new HttpPortTransport({ env: { ...fake.env(), SEPARATION_PORT_CALLER: 'marketplace' }, retries: 0, sleep: async () => {} }));
  });
  afterAll(async () => { await fake.stop(); });
  beforeEach(() => { fake.reset(); jest.clearAllMocks(); });

  it('a handle method the test configured is answered and recorded with its decoded arguments', async () => {
    fake.on('catalog', 'getRow', async (id: string) => ({ id, nameEn: 'Dr Fake' }));
    const catalog = remoteServiceHandle(remote, 'catalog') as { getRow(id: string): Promise<{ id: string; nameEn: string }> };
    expect(await catalog.getRow('lst_1')).toEqual({ id: 'lst_1', nameEn: 'Dr Fake' });
    expect(fake.callsOf('catalog', 'getRow')).toEqual([{ key: 'catalog', method: 'getRow', args: ['lst_1'] }]);
  });

  it('a handle method nobody configured is a definitive 501 naming it, never an empty success', async () => {
    const catalog = remoteServiceHandle(remote, 'catalog') as { search(q: unknown): Promise<unknown> };
    const err = await catalog.search({ q: 'x' }).then(() => null, (e: unknown) => e) as { status?: number; response?: { code?: string } } | null;
    expect(err?.status).toBe(501);
    expect(err?.response?.code).toBe('FAKE_PROVIDER_NOT_CONFIGURED');
  });

  it('configuring a method that is not exposed on the provider handle port fails the test immediately', () => {
    expect(() => fake.on('catalog', 'dropEverything', async () => null)).toThrow(/not exposed/);
    expect(() => fake.on('nope', 'x', async () => null)).toThrow(/not an exposed service handle/);
  });

  it('data plane: owned reads, the booking-intent token ports and the provider index write run over the attached database client', async () => {
    const views = remoteOwnedReads(remote, 'PROVIDER') as unknown as { registryFacility: { findMany(a?: unknown): Promise<unknown[]> } };
    expect(await views.registryFacility.findMany({ where: { id: 'p1' } })).toEqual([{ id: 'p1' }]);
    expect(registryFacility.findMany).toHaveBeenCalledWith({ where: { id: 'p1' } });
    expect(await (remoteBookingIntentReads(remote) as unknown as { findMany(a?: unknown): Promise<unknown[]> }).findMany({})).toEqual([{ id: 'bi1' }]);
    const tx = remoteBookingIntentTx(remote);
    expect(await tx.count(undefined, { where: { sub: 's' } })).toBe(4);
    expect(await tx.updateMany(undefined, { where: { id: 'b' }, data: { acquisitionOrigin: 'X' } as never })).toEqual({ count: 2 });
    expect(await remoteProviderIndexWrites(remote).updateMany({ where: { id: 'p1' }, data: { nextSlotAt: null } as never })).toEqual({ count: 1 });
  });

  it('a request signed with another secret is refused by the same verification code the real provider uses', async () => {
    const bad = new OwnerPortRemote(new HttpPortTransport({ env: { ...fake.env(), SEPARATION_PORT_SECRET: 'another-pair-secret-0123456789abcdef-zz', SEPARATION_PORT_CALLER: 'marketplace' }, retries: 0, sleep: async () => {} }));
    fake.on('catalog', 'getRow', async () => ({}));
    await expect((remoteServiceHandle(bad, 'catalog') as { getRow(id: string): Promise<unknown> }).getRow('x')).rejects.toBeDefined();
    expect(fake.callsOf('catalog')).toEqual([]);
  });
});
