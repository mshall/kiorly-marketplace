import { createCtx, TestCtx } from './harness';
import { ProvidersService } from '@kiorly/platform/providers/providers-public';
import { decryptField } from '@kiorly/platform/common/crypto';

/** Wiring of the maps provider port into the patient address book (FIXTURE_TESTED only): off = the old path unchanged, on = through the port, provider flag still required. */
describe('maps wiring (KX_WIRE_MAPS)', () => {
  let c: TestCtx; let svc: ProvidersService; let auth: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); svc = c.get(ProvidersService); });
  afterAll(async () => { delete process.env.KX_WIRE_MAPS; await c.close(); });
  beforeEach(async () => { await c.reset(); delete process.env.KX_WIRE_MAPS; svc.useDeps({ env: { ...process.env, CHANNEL_ENV: 'staging' } as never, doc: null }); auth = await c.as('sub_amira'); });
  const add = async (district: string) => (await c.http().post('/api/v1/me/addresses').set(auth).send({ label: 'Home', governorate: 'Cairo', district, street: 'Private Street 12' }).expect(201)).body.id as string;
  const lines = async (id: string) => JSON.parse(decryptField((await c.prisma.patientAddress.findUniqueOrThrow({ where: { id } })).addressEnc!));

  it('flag OFF (default): the legacy adapter pins the address and the provider layer is never called', async () => {
    const l = await lines(await add('Nasr City'));
    expect(l.pinSource).toBe('GEOCODED'); expect(typeof l.lat).toBe('number');
    expect(await c.prisma.providerAudit.count()).toBe(0);
  });

  it('wiring ON but the provider family flag OFF: the address is still saved, without a pin, and nothing is called', async () => {
    process.env.KX_WIRE_MAPS = 'true';
    const l = await lines(await add('Nasr City'));
    expect(l.pinSource).toBeUndefined(); expect(l.lat).toBeUndefined();
    expect(await c.prisma.providerAudit.count()).toBe(0);
  });

  it('wiring ON and family ON (fixture): pinned through the port, SIMULATED, audit row without the street or district', async () => {
    process.env.KX_WIRE_MAPS = 'true';
    svc.useDeps({ env: { ...process.env, CHANNEL_ENV: 'staging', PROVIDERS_MAPS_ENABLED: '1' } as never, doc: null });
    const l = await lines(await add('Nasr City'));
    expect(l.pinSource).toBe('GEOCODED'); expect(typeof l.lat).toBe('number');
    const rows = await c.prisma.providerAudit.findMany(); expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ family: 'maps', provenance: 'SIMULATED', operation: 'geocode', outcome: 'OK' });
    expect(JSON.stringify(rows)).not.toMatch(/Private Street|Nasr/);
  });
});
