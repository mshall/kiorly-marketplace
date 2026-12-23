import { createCtx, TestCtx } from './harness';

/**
 * AH-C1 P1 (continuity): the RECEIPTS part of the timeline reads payments from the Pay owner through SVC.payReads. Shared by the marketplace-only suite (payments seeded in the one test
 * database, answered by the fake provider's real PayReadsHandle over the signed wire) and the two-service suite (payments exist ONLY in the provider database). Synthetic data only.
 */
export function continuityReceiptsCases(name: string, seedPrisma: (c: TestCtx) => any) {
  describe(name, () => {
    let c: TestCtx;
    const api = '/api/v1/me/continuity';
    const mfa = () => ({ acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) });
    beforeAll(async () => { c = await createCtx(); }, 120_000);
    afterAll(async () => { await c.close(); });
    beforeEach(async () => {
      await c.reset();
      const admin = { Authorization: `Bearer ${await c.token({ sub: 'root_1', roles: ['super_admin'], claims: mfa() })}` };
      await c.http().put('/api/v1/admin/flags/kiorly.continuity/gate').set(admin).send({ gateId: 'GCARE1', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
      c.flags.invalidate();
      for (const sub of ['sub_rc_a', 'sub_rc_b']) await c.prisma.patientProfile.create({ data: { sub, nameEn: 'Synthetic Person', phone: sub === 'sub_rc_a' ? '+201000000011' : '+201000000012', preferredLocale: 'en', market: 'EG' } as never });
    });

    it('lists this account captured and refunded payments as receipts with the facility, never another account or an unpaid one', async () => {
      const pp = seedPrisma(c);
      const pay = (id: string, sub: string, status: string, clinicId: string, at: string) => pp.paymentIntent.create({ data: { id, sub, clinicId, amountMinor: 4000, psp: 'mock', status, createdAt: new Date(at), ...(status !== 'FAILED' && status !== 'CREATED' ? { capturedAt: new Date(at) } : {}) } });
      await pay('pay_rc1', 'sub_rc_a', 'CAPTURED', 'clinic_x', '2027-01-02T10:00:00Z');
      await pay('pay_rc2', 'sub_rc_a', 'REFUNDED', 'clinic_y', '2027-01-03T10:00:00Z');
      await pay('pay_rc3', 'sub_rc_a', 'FAILED', 'clinic_z', '2027-01-04T10:00:00Z');
      await pay('pay_rc4', 'sub_rc_b', 'CAPTURED', 'clinic_x', '2027-01-05T10:00:00Z');
      const a = { Authorization: `Bearer ${await c.token({ sub: 'sub_rc_a', roles: ['patient'], claims: {} })}` };
      const t = (await c.http().get(`${api}/timeline`).set(a).expect(200)).body;
      const receipts = t.items.filter((i: { category: string }) => i.category === 'RECEIPTS');
      expect(receipts.map((i: { id: string }) => i.id).sort()).toEqual(['pay_rc1', 'pay_rc2']);
      expect(receipts.find((i: { id: string }) => i.id === 'pay_rc1')).toMatchObject({ facilityRef: 'clinic_x', sourceType: 'MARKETPLACE' });
      expect(receipts.find((i: { id: string }) => i.id === 'pay_rc2')).toMatchObject({ facilityRef: 'clinic_y', status: 'REFUNDED' });
      expect(JSON.stringify(t)).not.toContain('pay_rc4');
    });
  });
}
