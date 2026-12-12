import { createCtx, TestCtx } from './harness';

/**
 * Depth Master 03.2 / T18 regression fixtures: the closed-market notification form keeps its delivered behaviour
 * (consent, invalid input, neutral duplicates, retries, withdrawal before launch) and the optional second step stays separate from any marketing consent.
 */
describe('launch notification regression (T18)', () => {
  let c: TestCtx; let ops: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); ops = await c.as('ops_a', { roles: ['ops_admin'] }); });
  const post = (b: object) => c.http().post('/api/v1/launch-interest').send(b);
  const ok = { market: 'EG', service: 'lab', contact: '01012345678', consent: true };

  it('invalid input is refused with a code and writes nothing', async () => {
    const cases: [object, string][] = [
      [{ ...ok, consent: false }, 'CONSENT_REQUIRED'], [{ ...ok, consent: 'true' }, 'CONSENT_REQUIRED'],
      [{ ...ok, contact: '12345' }, 'INVALID_CONTACT'], [{ ...ok, contact: 'a@b' }, 'INVALID_CONTACT'], [{ ...ok, contact: '01312345678' }, 'INVALID_CONTACT'],
      [{ ...ok, service: 'knee pain' }, 'VALIDATION_ERROR'], [{ ...ok, district: '12 Tahrir St, flat 3' }, 'INVALID_DISTRICT'],
    ];
    for (const [b] of cases) await post(b).expect(400);
    expect(await c.prisma.launchInterest.count()).toBe(0);
  });

  it('a duplicate or retried request answers exactly like the first and keeps one row', async () => {
    const first = await post(ok).expect(201);
    const again = await post({ ...ok, contact: '+20 101 234 5678' }).expect(201);
    const retry = await post({ ...ok, contact: '٠١٠١٢٣٤٥٦٧٨' }).expect(201);
    for (const r of [again, retry]) { expect(Object.keys(r.body).sort()).toEqual(['status', 'withdrawToken']); expect(r.body.status).toBe(first.body.status); expect(r.body.withdrawToken).not.toBe(first.body.withdrawToken); }
    await c.http().post('/api/v1/launch-interest/withdraw').send({ token: again.body.withdrawToken }).expect(200);
    expect((await c.prisma.launchInterest.findFirstOrThrow({})).withdrawnAt).toBeNull(); // the decoy token withdrew nothing
    await c.http().post('/api/v1/launch-interest/withdraw').send({ token: first.body.withdrawToken }).expect(200);
    expect((await c.prisma.launchInterest.findFirstOrThrow({})).withdrawnAt).not.toBeNull();
    await post(ok).expect(201); // fresh consent reactivates
    expect(await c.prisma.launchInterest.count()).toBe(1);
  });

  it('a different service by the same person is a separate consent; an e-mail address works too', async () => {
    await post(ok).expect(201);
    await post({ ...ok, service: 'dental' }).expect(201);
    await post({ ...ok, contact: 'Sara@Example.com' }).expect(201);
    expect(await c.prisma.launchInterest.count()).toBe(3);
  });

  it('withdrawal before launch removes the person from the counts; a repeated withdrawal is harmless; signing up again needs a fresh consent', async () => {
    const t = (await post(ok).expect(201)).body.withdrawToken;
    expect((await c.http().post('/api/v1/launch-interest/withdraw').send({ token: t }).expect(200)).body.status).toBe('WITHDRAWN');
    expect((await c.http().post('/api/v1/launch-interest/withdraw').send({ token: t }).expect(200)).body.status).toBe('ALREADY_WITHDRAWN');
    expect((await c.http().get('/api/v1/admin/availability/EG/interest').set(ops).expect(200)).body).toEqual([]);
    await c.http().post('/api/v1/launch-interest/withdraw').send({ token: 'short' }).expect(400);
    await post({ ...ok, consent: false }).expect(400); // no consent, no reactivation
    expect((await c.prisma.launchInterest.findFirstOrThrow({})).withdrawnAt).not.toBeNull();
    await post(ok).expect(201);
    expect((await c.prisma.launchInterest.findFirstOrThrow({})).withdrawnAt).toBeNull();
    expect(await c.prisma.launchInterest.count()).toBe(1);
  });

  it('the contact is stored encrypted and never returned', async () => {
    const r = await post(ok).expect(201);
    expect(JSON.stringify(r.body)).not.toContain('1012345678');
    const row = await c.prisma.launchInterest.findFirstOrThrow({});
    expect(row.contactEnc).not.toContain('1012345678');
  });

  describe('optional second step', () => {
    it('saves coarse preferences on the existing consent, refuses free text, and never touches marketing consent', async () => {
      const t = (await post(ok).expect(201)).body.withdrawToken;
      await c.http().post('/api/v1/launch-interest/preferences').send({ token: t, region: 'giza', district: 'dokki', service: 'dental', channel: 'SMS' }).expect(200);
      const row = await c.prisma.launchInterest.findFirstOrThrow({});
      expect(row).toMatchObject({ region: 'giza', district: 'dokki', prefService: 'dental', preferredChannel: 'SMS' });
      expect(row.prefsAt).not.toBeNull();
      expect((row as unknown as Record<string, unknown>).marketingConsentedAt ?? null).toBeNull();
      for (const bad of [{ region: 'Atlantis' }, { district: '12 Tahrir St, flat 3' }, { service: 'I have diabetes' }, { channel: 'WHATSAPP' }, { channel: 'EMAIL' }]) {
        await c.http().post('/api/v1/launch-interest/preferences').send({ token: t, ...bad }).expect(400);
      }
      expect(await c.prisma.launchInterest.count()).toBe(1);
    });

    it('a withdrawn or unknown token answers alike and writes nothing', async () => {
      const t = (await post(ok).expect(201)).body.withdrawToken;
      await c.http().post('/api/v1/launch-interest/withdraw').send({ token: t }).expect(200);
      const a = await c.http().post('/api/v1/launch-interest/preferences').send({ token: t, region: 'cairo' }).expect(200);
      const b = await c.http().post('/api/v1/launch-interest/preferences').send({ token: 'z'.repeat(32), region: 'cairo' }).expect(200);
      expect(a.body).toEqual({ status: 'NOT_ACTIVE' });
      expect(b.body).toEqual(a.body);
      expect((await c.prisma.launchInterest.findFirstOrThrow({})).region).toBeNull();
    });

    it('demand by region hides small groups and shows verified supply beside the rest', async () => {
      const contacts = Array.from({ length: 6 }, (_, i) => `0101234000${i}`);
      for (const [i, ct] of contacts.entries()) {
        const t = (await post({ ...ok, contact: ct }).expect(201)).body.withdrawToken;
        await c.http().post('/api/v1/launch-interest/preferences').send({ token: t, region: i < 5 ? 'cairo' : 'aswan', service: 'lab' }).expect(200);
      }
      const d = (await c.http().get('/api/v1/admin/availability/EG/demand').set(ops).expect(200)).body;
      expect(d.cells).toEqual([{ region: 'cairo', district: null, service: 'lab', waiting: 5, suppressed: false, verifiedSupply: expect.any(Number) }]);
      expect(d.other).toEqual({ waiting: null, suppressed: true });
      expect(JSON.stringify(d)).not.toContain('aswan');
      await c.http().get('/api/v1/admin/availability/EG/demand').expect(401);
    });
  });
});
