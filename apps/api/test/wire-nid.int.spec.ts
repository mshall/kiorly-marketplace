import { createCtx, TestCtx } from './harness';
import { ProvidersService } from '@kiorly/platform/providers/providers-public';

/** E10 wiring: advisory national-ID check on profile update (FIXTURE_TESTED). Registration never depends on it; the number is never audited. */
describe('national-ID check wiring (KX_WIRE_NID)', () => {
  let c: TestCtx; let svc: ProvidersService; let auth: { Authorization: string };
  const NID = '29001011234561'; const NID_NOTFOUND = '29001011234560';
  const put = (nationalId: string) => c.http().put('/api/v1/me/profile').set(auth).send({ nationalId });
  const checks = () => c.prisma.auditLog.findMany({ where: { action: 'patient.nid_check' } });
  beforeAll(async () => { c = await createCtx(); svc = c.get(ProvidersService); });
  afterAll(async () => { delete process.env.KX_WIRE_NID; await c.close(); });
  beforeEach(async () => { await c.reset(); delete process.env.KX_WIRE_NID; svc.useDeps({ env: { ...process.env, CHANNEL_ENV: 'staging' } as never, doc: null }); auth = await c.as('sub_amira'); });

  it('flag OFF (default): the profile saves exactly as before, no provider call, no check row', async () => {
    const r = await put(NID); expect(r.status).toBe(200); expect(r.body.nationalIdLast4).toBe(NID.slice(-4));
    expect(await c.prisma.providerAudit.count()).toBe(0); expect(await checks()).toHaveLength(0);
    expect((await put('123')).status).toBe(400);
  });

  it('wiring ON, family OFF: the profile still saves and the check is recorded as UNAVAILABLE', async () => {
    process.env.KX_WIRE_NID = 'true';
    expect((await put(NID)).status).toBe(200);
    expect((await checks()).map((r) => (r.metadata as { result: string }).result)).toEqual(['UNAVAILABLE']); expect(await c.prisma.providerAudit.count()).toBe(0);
  });

  it('wiring ON and family ON (fixture): MATCH and NOT_FOUND are recorded as advisory codes, a repeat is ALREADY_CHECKED, the number never appears in any audit row', async () => {
    process.env.KX_WIRE_NID = 'true';
    svc.useDeps({ env: { ...process.env, CHANNEL_ENV: 'staging', PROVIDERS_IDENTITY_NID_ENABLED: '1' } as never, doc: null });
    expect((await put(NID)).status).toBe(200); expect((await put(NID_NOTFOUND)).status).toBe(200); expect((await put(NID)).status).toBe(200);
    const res = (await checks()).map((r) => (r.metadata as { result: string }).result).sort();
    expect(res).toEqual(['ALREADY_CHECKED', 'MATCH', 'NOT_FOUND']);
    const all = JSON.stringify([await checks(), await c.prisma.providerAudit.findMany()]);
    expect(all).not.toContain(NID); expect(all).not.toContain(NID_NOTFOUND);
  });
});
