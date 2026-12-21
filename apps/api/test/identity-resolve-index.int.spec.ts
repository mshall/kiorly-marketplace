import { identifierKey } from '@kiorly/platform/organization-registry/normalize';
import { createCtx, TestCtx } from './harness';

/** D-QUAL-12: exact-identifier resolution reads through the expression index, and its coarse bucket never loses a value identifierKey() calls equal. */
describe('identity resolution by identifier uses the index', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  // Pairs that must stay equal: spacing, punctuation, case, leading zeros, Arabic and Persian digits, full-width forms, Arabic letters.
  const SAME: Array<[string, string]> = [['LIC-001/7', 'lic 1007'.replace('1007', '1 007')], ['١٢٣٤', '1234'], ['۰۰۵۰', '50'], ['ＡＢ－１０', 'ab10'], ['س-100', 'س100'], ['000', '0'], ['SYN.10.0', 'syn 10 0']];

  it('puts equal numbers in the same bucket', async () => {
    for (const [x, y] of SAME) {
      expect(identifierKey(x)).toBe(identifierKey(y));
      const [r] = await c.prisma.$queryRaw<Array<{ same: boolean }>>`SELECT kx_identifier_bucket(${x}) = kx_identifier_bucket(${identifierKey(y)}) AS "same"`;
      expect([x, y, r!.same]).toEqual([x, y, true]);
    }
  });

  it('answers only the exact number among neighbours of the same bucket, and the planner can use the index', async () => {
    await c.prisma.registryPractitioner.createMany({ data: ['LIC-17', 'LIC-107', 'LIC-170', 'LIC-0017'].map((licenceNumber, i) => ({ id: `p${i}`, market: 'EG', licenceAuthority: 'EMS', licenceNumber, nameEn: 'Synthetic', nameAr: 'تجريبي', specialty: 'SURGERY', createdBy: 'seed' })) });
    const h = { Authorization: `Bearer ${await c.token({ sub: 'steward', roles: ['super_admin'] })}` };
    const res = await c.http().post('/api/v1/identity/resolve').set(h).send({ entityType: 'PRACTITIONER', market: 'EG', authority: 'EMS', value: 'lic 107' }).expect(201);
    expect(res.body.matches.map((m: { id: string }) => m.id)).toEqual(['p1']);
    const plan = await c.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      return tx.$queryRawUnsafe<Array<Record<string, string>>>(`EXPLAIN SELECT "id" FROM "RegistryPractitioner" WHERE "market" = 'EG' AND "licenceAuthority" = 'EMS' AND kx_identifier_bucket("licenceNumber") = kx_identifier_bucket('LIC107')`);
    });
    expect(JSON.stringify(plan)).toContain('RegistryPractitioner_identifier_bucket_idx');
  });
});
