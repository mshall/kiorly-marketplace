import { PrismaClient } from '@kiorly/prisma-client';
import { adapterFromUrl } from '@kiorly/platform/prisma/client-factory';
import { EmpiService } from '@kiorly/platform/empi/empi.service';

/** V4.2 items 4-5: server-held evidence, derived assurance, maker-checker. Real PostgreSQL, two service instances model two replicas. */
describe('EMPI service (real PostgreSQL)', () => {
  let c1: PrismaClient; let c2: PrismaClient; let a: EmpiService; let b: EmpiService;
  const uniq = () => Math.random().toString(36).slice(2, 10);
  const SRC = `branch_desk_${Math.random().toString(36).slice(2, 8)}`;
  beforeAll(async () => {
    c1 = new PrismaClient({ adapter: adapterFromUrl() }); c2 = new PrismaClient({ adapter: adapterFromUrl() });
    a = new EmpiService(c1 as never); b = new EmpiService(c2 as never);
    await c1.$executeRawUnsafe(`INSERT INTO "EmpiVerifierSource" ("sourceRef","allowedKinds","status","createdAt","allowedMethods","holderBindingAllowed") VALUES ('${SRC}', ARRAY['contact_otp','document_examined','holder_verified_in_person'], 'ACTIVE', '2026-12-09T00:00:00Z', ARRAY['desk','sms','x'], TRUE)`);
  });
  afterAll(async () => { await c1.$disconnect(); await c2.$disconnect(); });

  const verified = async () => {
    const m = await a.createMaster('op-1');
    const e = await a.recordEvidence('verifier-1', m.kupid, { sourceRef: SRC, kind: 'holder_verified_in_person', method: 'desk', evidenceRef: `case_${uniq()}`, holderBound: true });
    const d = await a.recordEvidence('verifier-1', m.kupid, { sourceRef: SRC, kind: 'document_examined', method: 'desk', evidenceRef: `case_${uniq()}`, holderBound: true });
    return { kupid: m.kupid, evidenceIds: [e.evidenceId, d.evidenceId] };
  };

  it('derives assurance from stored evidence only: OTP never verifies identity', async () => {
    const m = await a.createMaster('op-1');
    const r = await a.recordEvidence('v', m.kupid, { sourceRef: SRC, kind: 'contact_otp', method: 'sms' });
    expect(['IA0', 'IA1', 'IA2']).toContain(r.assessment.level);
    await expect(a.linkLocal('op-1', { kupid: m.kupid, orgRef: `o_${uniq()}`, localPatientRef: 'p' })).rejects.toMatchObject({ response: { code: 'LINK_NOT_AUTHORIZED' } });
  });

  it('rejects unregistered or disabled sources, disallowed kinds and over-long validity', async () => {
    const m = await a.createMaster('op-1');
    const rec = (sourceRef: string, kind: never, validDays?: number) => a.recordEvidence('v', m.kupid, { sourceRef, kind, method: 'x', evidenceRef: 'case_x', validDays });
    await expect(rec('nobody', 'document_examined' as never)).rejects.toMatchObject({ response: { code: 'EVIDENCE_SOURCE_UNREGISTERED' } });
    await expect(rec(SRC, 'authoritative_electronic' as never)).rejects.toMatchObject({ response: { code: 'EVIDENCE_KIND_NOT_ALLOWED' } });
    await expect(rec(SRC, 'contact_otp' as never, 9999)).rejects.toMatchObject({ response: { code: 'EVIDENCE_VALIDITY_INVALID' } });
  });

  it('links after verification; revoking evidence downgrades and revokes document bindings', async () => {
    const { kupid, evidenceIds } = await verified();
    const org = `o_${uniq()}`;
    await a.linkLocal('op-1', { kupid, orgRef: org, localPatientRef: 'p1' });
    expect((await b.resolve('op-2', org, 'p1')).kupid).toBe(kupid);
    const doc = await a.bindDocument('op-1', kupid, { namespace: 'EG:NATIONAL_ID', documentType: 'NATIONAL_ID', valueBlindIndex: `bi_${uniq()}` });
    for (const id of evidenceIds) await a.revokeEvidence('op-1', id, 'forged paper');
    const [row] = await c1.$queryRawUnsafe<{ revokedAt: string | null }[]>(`SELECT "revokedAt" FROM "EmpiDocumentBinding" WHERE "documentId"='${doc.documentId}'`);
    expect(row!.revokedAt).not.toBeNull();
    await expect(a.revokeEvidence('op-1', evidenceIds[0]!, 'again')).rejects.toMatchObject({ response: { code: 'EVIDENCE_ALREADY_REVOKED' } });
    await expect(a.linkLocal('op-1', { kupid, orgRef: org, localPatientRef: 'p2' })).rejects.toMatchObject({ response: { code: 'LINK_NOT_AUTHORIZED' } });
  });

  it('revocation racing a document bind never leaves an active binding on revoked evidence', async () => {
    const { kupid, evidenceIds } = await verified();
    await Promise.allSettled([
      a.bindDocument('op-1', kupid, { namespace: 'EG:NATIONAL_ID', documentType: 'NATIONAL_ID', valueBlindIndex: `bi_${uniq()}` }),
      (async () => { for (const id of evidenceIds) await b.revokeEvidence('op-2', id, 'race'); })(),
    ]);
    const [n] = await c1.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM "EmpiDocumentBinding" WHERE kupid='${kupid}' AND "revokedAt" IS NULL`);
    expect(Number(n!.n)).toBe(0);
  });

  it('maker cannot decide; two checkers race and the merge happens once; unmerge also needs a second person', async () => {
    const [s, t] = [await a.createMaster('op-1'), await a.createMaster('op-1')];
    const { proposalId } = await a.propose('maker', { kind: 'MERGE', sourceKupid: s.kupid, survivorKupid: t.kupid, reason: 'duplicate' });
    await expect(a.propose('maker', { kind: 'MERGE', sourceKupid: s.kupid, survivorKupid: t.kupid, reason: 'dup' })).rejects.toMatchObject({ response: { code: 'PROPOSAL_ALREADY_OPEN' } });
    await expect(a.decide('maker', proposalId, 'APPROVE')).rejects.toMatchObject({ response: { code: 'MAKER_CHECKER_REQUIRED' } });
    const res = await Promise.allSettled([a.decide('c1', proposalId, 'APPROVE'), b.decide('c2', proposalId, 'APPROVE')]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const mergeId = (res.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ mergeId: string }>).value.mergeId;
    const u = await a.propose('c1', { kind: 'UNMERGE', mergeId, reason: 'not the same person' });
    await expect(a.decide('c1', u.proposalId, 'APPROVE')).rejects.toMatchObject({ response: { code: 'MAKER_CHECKER_REQUIRED' } });
    expect((await b.decide('c2', u.proposalId, 'APPROVE'))!.status).toBe('APPROVED');
    const [m] = await c1.$queryRawUnsafe<{ status: string }[]>(`SELECT status FROM "EmpiMaster" WHERE kupid='${s.kupid}'`);
    expect(m!.status).toBe('ACTIVE');
  });
});
