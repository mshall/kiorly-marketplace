import { createCtx, productHeaders, TestCtx } from './harness';

/**
 * Kiorly Pay WS5 product flags (contracts 1.49.0-1.53.0) are catalogued in Kiorly: launch-locked and OFF by default, a super admin can record their gate
 * (it answered 404 FLAG_NOT_FOUND before), and each product reads its own flag from its signed snapshot.
 */
const SNAP = '/api/v1/control/v1/flags/snapshot';
const FLAGS: [string, string][] = [['clinic.kiorly_pay_gateway', 'kiorly-clinic'], ['pharmacy.kiorly_pay', 'kiorly-pharmacy'], ['lab.kiorly_pay', 'kiorly-lab'], ['radiology.kiorly_pay', 'kiorly-radiology'], ['dental.kiorly_pay', 'kiorly-dental']];

describe('Kiorly Pay product flags in the Kiorly marketplace flag catalogue', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });
  const snap = (product: string) => c.http().get(`${SNAP}?product=${product}`).set(productHeaders(product, SNAP));

  it.each(FLAGS)('%s: in the product snapshot, OFF and launch-locked; its gate can be recorded by a super admin', async (key, product) => {
    const before = (await snap(product).expect(200)).body.flags.find((f: { key: string }) => f.key === key);
    expect(before).toMatchObject({ class: 'LAUNCH_LOCKED', launchLocked: true, gateSatisfied: false });
    expect(JSON.stringify(before.values)).not.toContain('"ON"'); // OFF everywhere (no global, market or org value turns it on)
    const sa = await c.as('sa_flags', { roles: ['super_admin'] });
    const r = await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(sa).send({ gateId: 'TEST-FIXTURE-NOT-A-REAL-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' });
    expect(r.status).toBe(200);
    const def = await c.prisma.flagDefinition.findUnique({ where: { key } });
    expect(def).toMatchObject({ launchLocked: true });
    const after = (await snap(product).expect(200)).body.flags.find((f: { key: string }) => f.key === key);
    expect(after).toMatchObject({ gateSatisfied: true });
    expect(JSON.stringify(after.values)).not.toContain('"ON"'); // a recorded gate does not switch it on
  });
});
