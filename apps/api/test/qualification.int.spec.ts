import { createCtx, TestCtx } from './harness';

/** V4.3 sections 89-90: nothing is called certified or live without proof a second person approved. */
describe('integration and device qualification', () => {
  let c: TestCtx;
  const A = '/api/v1/admin/qualification';
  const mfa = async (sub: string, roles = ['ops_admin']) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  const device = { category: 'BARCODE_SCANNER', manufacturer: 'Acme', model: 'S1', protocol: 'HID' };

  beforeAll(async () => { c = await createCtx(); }, 120_000);
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  const level = async (id: string) => (await c.http().get(A).set(await mfa('reader', ['support'])).expect(200)).body.devices.find((d: { id: string }) => d.id === id).level as string;

  it('a device is unverified until a second person approves proof, and drops again when it is revoked', async () => {
    const id = (await c.http().post(`${A}/devices`).set(await mfa('maker')).send(device).expect(201)).body.id as string;
    await c.http().post(`${A}/devices`).set(await mfa('maker')).send(device).expect(409);
    const proof = (await c.http().post(`${A}/evidence`).set(await mfa('maker')).send({ subjectKind: 'DEVICE', subjectRef: id, level: 'REAL_DEVICE', environment: 'TEST', evidenceRef: 'report-1' }).expect(201)).body.id as string;
    expect(await level(id)).toBe('UNVERIFIED');
    await c.http().post(`${A}/evidence/${proof}/approve`).set(await mfa('maker')).expect(403);
    await c.http().post(`${A}/evidence/${proof}/approve`).set({ Authorization: `Bearer ${await c.token({ sub: 'checker', roles: ['ops_admin'] })}` }).expect(401);
    await c.http().post(`${A}/evidence/${proof}/approve`).set(await mfa('checker')).expect(200);
    expect(await level(id)).toBe('REAL_DEVICE');
    await c.http().post(`${A}/evidence/${proof}/revoke`).set(await mfa('maker')).expect(200);
    expect(await level(id)).toBe('UNVERIFIED');
  });

  it('proof cannot make a mocked integration look live, and roles are enforced', async () => {
    await c.http().post(`${A}/evidence`).set(await mfa('maker')).send({ subjectKind: 'INTEGRATION', subjectRef: 'PAYMOB', level: 'CERTIFIED', environment: 'TEST', evidenceRef: 'report-2' }).expect(400);
    const proof = (await c.http().post(`${A}/evidence`).set(await mfa('maker')).send({ subjectKind: 'INTEGRATION', subjectRef: 'PAYMOB', level: 'LIVE_VERIFIED', environment: 'PRODUCTION', evidenceRef: 'report-2' }).expect(201)).body.id;
    await c.http().post(`${A}/evidence/${proof}/approve`).set(await mfa('checker')).expect(200);
    await c.http().put(`${A}/integrations/PAYMOB`).set(await mfa('maker')).send({ ownerRef: 'payments team' }).expect(200);
    const paymob = (await c.http().get(A).set(await mfa('maker')).expect(200)).body.integrations.find((i: { key: string }) => i.key === 'PAYMOB');
    expect(paymob).toMatchObject({ status: 'FIXTURE', owner: 'payments team' });
    await c.http().get(A).set({ Authorization: `Bearer ${await c.token({ sub: 'p', roles: ['patient'] })}` }).expect(403);
    await c.http().post(`${A}/devices`).set(await mfa('s', ['support'])).send(device).expect(403);
  });
});
