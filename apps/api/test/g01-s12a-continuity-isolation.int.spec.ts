import { signKiorlyRequest } from '@kiorly/contracts';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { createCtx, TestCtx } from './harness';

/**
 * G01 S12 R029 and R030 (lane s12a) on a real database: two owners, three organisations. An approved share or export works for the organisation it names and never exposes
 * another organisation, and the access history and data export of an owner never carry another organisation's identity or another owner's rows. Synthetic data only.
 *  - a read by an organisation that the share does not name gets the uniform refusal and writes NO access event, for either owner;
 *  - the owner history shows roles and outcomes only (no organisation id, no other owner, no record content); the export carries four fields per event.
 */
describe('S12 continuity: two owners, three organisations, database-level isolation', () => {
  let c: TestCtx;
  const api = '/api/v1/me/continuity';
  const P = '/api/v1/partner/continuity';
  const CLINIC = { key: 'kx_dev_client', secret: 'kx_dev_webhook_secret' };
  const mfa = () => ({ acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) });
  const gate = async () => {
    const admin = { Authorization: `Bearer ${await c.token({ sub: 'root_1', roles: ['super_admin'], claims: mfa() })}` };
    await c.http().put('/api/v1/admin/flags/kiorly.continuity/gate').set(admin).send({ gateId: 'GCARE1', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    c.flags.invalidate();
  };
  const sign = (path: string, org?: string) => {
    const s = signKiorlyRequest({ clientKey: CLINIC.key, clientSecret: CLINIC.secret, method: 'GET', path, body: '' });
    return { ...s.headers, ...(org ? { 'X-Kiorly-Org-Ref': org } : {}) } as Record<string, string>;
  };
  const get = (path: string, org?: string) => c.http().get(path).set(sign(path, org));
  let seq = 0;
  const rec = (sub: string, title: string) => c.prisma.sharedRecord.create({ data: { id: `kx_rec_s12a${++seq}`, sub, kind: 'VISIT_SUMMARY', dependantId: null, clinicId: 'clinic_a', sourceRef: `src_s12a${seq}`, title, signedAt: new Date('2027-02-01T10:00:00Z'), status: 'ACTIVE' } as never });
  const share = async (sub: string, org: string, recordIds: string[]) => (await c.http().post(`${api}/shares`).set(await c.as(sub)).send({ recipientKind: 'ORGANISATION', recipient: org, recordIds, days: 7, purpose: 'CONTINUITY_OF_CARE' }).expect(201)).body as { id: string };

  beforeAll(async () => { c = await createCtx(); }, 120_000);
  afterAll(async () => { await c.close(); });

  it('an organisation reads only what its share names; every other organisation is refused uniformly and leaves no event; histories and the export never cross owners or name organisations', async () => {
    await c.reset();
    await gate();
    for (const [sub, phone] of [['sub_a', '+201000000011'], ['sub_b', '+201000000012']]) await c.prisma.patientProfile.create({ data: { sub, nameEn: 'Synthetic Person', phone, market: 'EG' } });
    const a1 = await rec('sub_a', 'A-ONE'); const a2 = await rec('sub_a', 'A-TWO'); const b1 = await rec('sub_b', 'B-ONE');
    const sAX = await share('sub_a', 'org_x', [a1.id]); const sAY = await share('sub_a', 'org_y', [a2.id]); const sBY = await share('sub_b', 'org_y', [b1.id]);

    // the approved reads work for the named organisation and carry only the named records
    expect(((await get(`${P}/shares`, 'org_x').expect(200)).body as Array<{ id: string }>).map((s) => s.id)).toEqual([sAX.id]);
    expect(((await get(`${P}/shares`, 'org_y').expect(200)).body as Array<{ id: string }>).map((s) => s.id).sort()).toEqual([sAY.id, sBY.id].sort());
    expect((await get(`${P}/shares`, 'org_z').expect(200)).body).toEqual([]);
    const titles = (b: { items: Array<{ title: string }> }) => b.items.map((i) => i.title);
    expect(titles((await get(`${P}/shares/${sAX.id}`, 'org_x').expect(200)).body)).toEqual(['A-ONE']);
    expect(titles((await get(`${P}/shares/${sAY.id}`, 'org_y').expect(200)).body)).toEqual(['A-TWO']);
    expect(titles((await get(`${P}/shares/${sBY.id}`, 'org_y').expect(200)).body)).toEqual(['B-ONE']);

    // every cross-organisation read is refused with one answer and writes no event against any owner
    const before = await c.prisma.recordAccessEvent.count();
    const refusals = [
      await get(`${P}/shares/${sAY.id}`, 'org_x').expect(404), await get(`${P}/shares/${sBY.id}`, 'org_x').expect(404),
      await get(`${P}/shares/${sAX.id}`, 'org_y').expect(404), await get(`${P}/shares/${sAX.id}`, 'org_z').expect(404),
    ];
    expect(new Set(refusals.map((r) => JSON.stringify(r.body))).size).toBe(1);
    expect(await c.prisma.recordAccessEvent.count()).toBe(before);
    const events = await c.prisma.recordAccessEvent.findMany({});
    expect(events.filter((e) => e.actorSub === 'org:org_x').every((e) => e.grantId === sAX.id)).toBe(true);
    expect(events.filter((e) => e.actorSub === 'org:org_y').every((e) => [sAY.id, sBY.id].includes(e.grantId as string))).toBe(true);
    expect(events.filter((e) => e.actorSub === 'org:org_z')).toEqual([]);
    for (const e of events.filter((x) => x.grantId === sBY.id)) expect(e.ownerSub).toBe('sub_b');
    for (const e of events.filter((x) => [sAX.id, sAY.id].includes(x.grantId as string))) expect(e.ownerSub).toBe('sub_a');

    // the owner history: own events only, roles and outcomes only, no organisation identity, no other owner, no record content
    const allowed = ['action', 'actorRole', 'at', 'code', 'outcome', 'self', 'shareId'];
    const histA = (await c.http().get(`${api}/access-history`).set(await c.as('sub_a')).expect(200)).body as Array<Record<string, unknown>>;
    const histB = (await c.http().get(`${api}/access-history`).set(await c.as('sub_b')).expect(200)).body as Array<Record<string, unknown>>;
    for (const e of [...histA, ...histB]) for (const k of Object.keys(e)) expect(allowed).toContain(k);
    expect(histA.filter((e) => e.actorRole === 'SHARE_RECIPIENT')).toHaveLength(2);
    expect(histB.filter((e) => e.actorRole === 'SHARE_RECIPIENT')).toHaveLength(1);
    for (const e of histA) expect([sAX.id, sAY.id, null, undefined]).toContain(e.shareId ?? null);
    for (const e of histB) expect([sBY.id, null, undefined]).toContain(e.shareId ?? null);
    const textA = JSON.stringify(histA); const textB = JSON.stringify(histB);
    for (const bad of ['org_x', 'org_y', 'org_z', 'org:', 'sub_b', sBY.id, 'B-ONE', 'A-ONE', 'A-TWO']) expect(textA).not.toContain(bad);
    for (const bad of ['org_x', 'org_y', 'org_z', 'org:', 'sub_a', sAX.id, sAY.id, 'A-ONE', 'A-TWO', 'B-ONE']) expect(textB).not.toContain(bad);

    // the data export of the owner: four fields per event, nothing of another owner or organisation
    const exp = (await c.get(PatientService).exportContributions('sub_a')) as { continuity?: { accessHistory: Array<Record<string, unknown>> } };
    expect(exp.continuity?.accessHistory.length).toBeGreaterThan(0);
    expect(exp.continuity!.accessHistory).toHaveLength(await c.prisma.recordAccessEvent.count({ where: { ownerSub: 'sub_a' } })); // exactly the owner's rows, none of sub_b
    expect(await c.prisma.recordAccessEvent.count({ where: { ownerSub: 'sub_b' } })).toBeGreaterThan(0);
    for (const e of exp.continuity!.accessHistory) expect(Object.keys(e).sort()).toEqual(['action', 'actorRole', 'at', 'outcome']);
    const text = JSON.stringify(exp);
    for (const bad of ['org_x', 'org_y', 'org:', 'sub_b', sBY.id, 'B-ONE']) expect(text).not.toContain(bad);
  }, 120_000);
});
