import { PrismaClient } from '@kiorly/prisma-client';
import { adapterFromUrl } from '@kiorly/platform/prisma/client-factory';
import { EmpiService } from '@kiorly/platform/empi/empi.service';

/**
 * V4.3 items 12-14, real PostgreSQL. A "crash between steps" is a temporary trigger that aborts one specific write, so everything the
 * operation wrote before it must disappear with it. Two clients model two replicas.
 */
describe('EMPI integrity: atomic writes, merge approval, source administration', () => {
  let c1: PrismaClient; let c2: PrismaClient; let a: EmpiService; let b: EmpiService;
  const uniq = () => Math.random().toString(36).slice(2, 10);
  const SRC = `src_${uniq()}`;
  const newSource = (svc: EmpiService, sourceRef: string) => svc.registerSource('maker', {
    sourceRef, ownerRef: 'branch-ops', allowedKinds: ['holder_verified_in_person', 'document_examined', 'contact_otp'], allowedMethods: ['desk'], holderBindingAllowed: true,
  });

  beforeAll(async () => {
    c1 = new PrismaClient({ adapter: adapterFromUrl() }); c2 = new PrismaClient({ adapter: adapterFromUrl() });
    a = new EmpiService(c1 as never); b = new EmpiService(c2 as never);
    await newSource(a, SRC); await a.approveSource('checker', SRC);
  });
  afterAll(async () => { await c1.$disconnect(); await c2.$disconnect(); });

  async function crashing<T>(table: string, op: 'INSERT' | 'UPDATE', when: string, fn: () => Promise<T>) {
    const name = `crash_${uniq()}`;
    await c1.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'injected crash'; END $f$`);
    await c1.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE ${op} ON "${table}" FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION ${name}()`);
    try { await expect(fn()).rejects.toThrow(/injected crash/); }
    finally { await c1.$executeRawUnsafe(`DROP TRIGGER ${name} ON "${table}"`); await c1.$executeRawUnsafe(`DROP FUNCTION ${name}()`); }
  }
  const count = async (sql: string) => Number((await c1.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM ${sql}`))[0]!.n);
  const master = async (kupid: string) => (await c1.$queryRawUnsafe<{ status: string }[]>(`SELECT status FROM "EmpiMaster" WHERE kupid='${kupid}'`))[0]!.status;
  const proposal = async (id: string) => (await c1.$queryRawUnsafe<{ status: string; mergeId: string | null }[]>(`SELECT status,"mergeId" FROM "EmpiMergeProposal" WHERE "proposalId"='${id}'`))[0]!;
  const evidence = (kupid: string, kind: 'holder_verified_in_person' | 'document_examined', sourceRef = SRC) =>
    a.recordEvidence('verifier', kupid, { sourceRef, kind, method: 'desk', evidenceRef: `case_${uniq()}`, holderBound: true });
  const verified = async (sourceRef = SRC) => {
    const m = await a.createMaster('op');
    const e = [await evidence(m.kupid, 'holder_verified_in_person', sourceRef), await evidence(m.kupid, 'document_examined', sourceRef)];
    return { kupid: m.kupid, ids: e.map((x) => x.evidenceId) };
  };
  const bind = (svc: EmpiService, kupid: string) => svc.bindDocument('op', kupid, { namespace: 'EG:NATIONAL_ID', documentType: 'NATIONAL_ID', valueBlindIndex: `bi_${uniq()}` });
  const activeDocs = (kupid: string) => count(`"EmpiDocumentBinding" WHERE kupid='${kupid}' AND "revokedAt" IS NULL`);
  const proposeMerge = async () => {
    const [s, t] = [await a.createMaster('op'), await a.createMaster('op')];
    const { proposalId } = await a.propose('maker', { kind: 'MERGE', sourceKupid: s.kupid, survivorKupid: t.kupid, reason: 'duplicate' });
    return { s: s.kupid, t: t.kupid, proposalId };
  };

  describe('item 12: one transaction per state change', () => {
    it('evidence, link and document writes disappear when their audit write fails', async () => {
      const { kupid } = await verified();
      const before = await count(`"EmpiEvidence" WHERE kupid='${kupid}'`);
      await crashing('EmpiAudit', 'INSERT', `NEW.action = 'EVIDENCE_RECORDED' AND NEW.kupid = '${kupid}'`, () => evidence(kupid, 'document_examined'));
      expect(await count(`"EmpiEvidence" WHERE kupid='${kupid}'`)).toBe(before);
      const org = `o_${uniq()}`;
      await crashing('EmpiAudit', 'INSERT', `NEW.action = 'MAPPING_LINKED' AND NEW."operatorRef" = 'op-crash'`, () => a.linkLocal('op-crash', { kupid, orgRef: org, localPatientRef: 'p' }));
      expect(await count(`"EmpiMapping" WHERE "orgRef"='${org}'`)).toBe(0);
      await crashing('EmpiAudit', 'INSERT', `NEW.action = 'DOCUMENT_BOUND' AND NEW.kupid = '${kupid}'`, () => bind(a, kupid));
      expect(await activeDocs(kupid)).toBe(0);
    });

    it('revocation and the downgrade it causes are all or nothing', async () => {
      const { kupid, ids } = await verified();
      await bind(a, kupid);
      await crashing('EmpiDocumentBinding', 'UPDATE', `NEW.kupid = '${kupid}'`, async () => { for (const id of ids) await a.revokeEvidence('op', id, 'forged'); });
      expect(await activeDocs(kupid)).toBe(1);
      // Whatever lowered assurance below IA3 did not commit without revoking the binding.
      expect((await a.assess(kupid)).level).toMatch(/IA3|IA4/);
    });
  });

  describe('item 13: approval and its effect commit together', () => {
    it.each([
      ['before the merge', 'EmpiMaster', 'UPDATE', (p: { s: string }) => `NEW.kupid = '${p.s}'`],
      ['after the merge, before the final status write', 'EmpiMergeProposal', 'UPDATE', (p: { proposalId: string }) => `NEW."proposalId" = '${p.proposalId}' AND NEW."mergeId" IS NOT NULL`],
      ['during the audit', 'EmpiAudit', 'INSERT', (p: { s: string }) => `NEW.action = 'MASTER_MERGED' AND NEW.kupid = '${p.s}'`],
      ['during event publication', 'OutboxEvent', 'INSERT', (p: { s: string }) => `NEW."aggregateId" = '${p.s}'`],
    ] as const)('crash %s leaves nothing applied and a retry succeeds', async (_n, table, op, when) => {
      const p = await proposeMerge();
      await crashing(table, op, when(p), () => a.decide('checker', p.proposalId, 'APPROVE'));
      expect(await proposal(p.proposalId)).toEqual({ status: 'PROPOSED', mergeId: null });
      expect(await master(p.s)).toBe('ACTIVE');
      expect(await count(`"EmpiMergeLineage" WHERE "sourceKupid"='${p.s}'`)).toBe(0);
      expect(await count(`"OutboxEvent" WHERE "aggregateId"='${p.s}'`)).toBe(0);

      const { mergeId } = await a.decide('checker', p.proposalId, 'APPROVE');
      expect(await proposal(p.proposalId)).toEqual({ status: 'APPROVED', mergeId });
      expect(await master(p.s)).toBe('MERGED');
      expect(await count(`"OutboxEvent" WHERE "aggregateId"='${p.s}' AND type='EmpiMergeApplied'`)).toBe(1);
      await expect(a.decide('checker', p.proposalId, 'APPROVE')).rejects.toMatchObject({ response: { code: 'PROPOSAL_ALREADY_DECIDED' } });
    });

    it('unmerge recovers the same way', async () => {
      const p = await proposeMerge();
      const { mergeId } = await a.decide('checker', p.proposalId, 'APPROVE');
      const u = await a.propose('maker', { kind: 'UNMERGE', mergeId: mergeId!, reason: 'different people' });
      await crashing('EmpiAudit', 'INSERT', `NEW.action = 'MASTER_UNMERGED' AND NEW.kupid = '${p.s}'`, () => a.decide('checker', u.proposalId, 'APPROVE'));
      expect((await proposal(u.proposalId)).status).toBe('PROPOSED');
      expect(await master(p.s)).toBe('MERGED');
      await a.decide('checker', u.proposalId, 'APPROVE');
      expect(await master(p.s)).toBe('ACTIVE');
    });

    it('conflicting merges decided at once: one applies, the other is SUPERSEDED, lineage stays consistent', async () => {
      for (let round = 0; round < 3; round++) {
        const [x, y] = [await a.createMaster('op'), await a.createMaster('op')];
        const p1 = await a.propose('maker', { kind: 'MERGE', sourceKupid: x.kupid, survivorKupid: y.kupid, reason: 'dup' });
        const p2 = await a.propose('maker', { kind: 'MERGE', sourceKupid: y.kupid, survivorKupid: x.kupid, reason: 'dup' });
        const res = await Promise.allSettled([a.decide('c1', p1.proposalId, 'APPROVE'), b.decide('c2', p2.proposalId, 'APPROVE')]);
        expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect([(await proposal(p1.proposalId)).status, (await proposal(p2.proposalId)).status].sort()).toEqual(['APPROVED', 'SUPERSEDED']);
        expect(await count(`"EmpiMergeLineage" WHERE "sourceKupid" IN ('${x.kupid}','${y.kupid}') AND "undoneAt" IS NULL`)).toBe(1);
      }
    });

    it('a merge racing revocation and a document bind on the same identity stays consistent', async () => {
      for (let round = 0; round < 3; round++) {
        const { kupid, ids } = await verified();
        const t = await a.createMaster('op');
        const { proposalId } = await a.propose('maker', { kind: 'MERGE', sourceKupid: kupid, survivorKupid: t.kupid, reason: 'dup' });
        const [merged] = await Promise.allSettled([a.decide('checker', proposalId, 'APPROVE'), bind(b, kupid), (async () => { for (const id of ids) await b.revokeEvidence('op', id, 'race'); })()]);
        expect(merged!.status).toBe('fulfilled');
        expect(await master(kupid)).toBe('MERGED');
        expect(await activeDocs(kupid)).toBe(0);
      }
    });
  });

  describe('item 14: verification sources', () => {
    it('is PENDING until a different person approves it, and only then attests', async () => {
      const ref = `src_${uniq()}`;
      await newSource(a, ref);
      const m = await a.createMaster('op');
      await expect(evidence(m.kupid, 'document_examined', ref)).rejects.toMatchObject({ response: { code: 'EVIDENCE_SOURCE_UNREGISTERED' } });
      await expect(a.approveSource('maker', ref)).rejects.toMatchObject({ response: { code: 'MAKER_CHECKER_REQUIRED' } });
      await expect(newSource(a, ref)).rejects.toMatchObject({ response: { code: 'SOURCE_ALREADY_EXISTS' } });
      await a.approveSource('checker', ref);
      expect((await evidence(m.kupid, 'document_examined', ref)).assessment.level).toBe('IA3');
      expect(await count(`"EmpiAudit" WHERE "refId"='${ref}' AND action IN ('SOURCE_REGISTERED','SOURCE_APPROVED')`)).toBe(2);
    });

    it('does not take the caller’s word for method, holder binding or reference', async () => {
      const ref = `src_${uniq()}`;
      await a.registerSource('maker', { sourceRef: ref, ownerRef: 'sms', allowedKinds: ['contact_otp', 'document_examined'], allowedMethods: ['sms'] });
      await a.approveSource('checker', ref);
      const m = await a.createMaster('op');
      const rec = (x: Record<string, unknown>) => a.recordEvidence('v', m.kupid, { sourceRef: ref, kind: 'contact_otp', method: 'sms', ...x } as never);
      await expect(rec({ method: 'courier' })).rejects.toMatchObject({ response: { code: 'EVIDENCE_METHOD_NOT_ALLOWED' } });
      await expect(rec({ holderBound: true })).rejects.toMatchObject({ response: { code: 'EVIDENCE_HOLDER_BINDING_NOT_ALLOWED' } });
      await expect(rec({ kind: 'document_examined' })).rejects.toMatchObject({ response: { code: 'EVIDENCE_REF_REQUIRED' } });
      await rec({ kind: 'document_examined', evidenceRef: `case_${ref}` });
      const other = await a.createMaster('op');
      await expect(a.recordEvidence('v', other.kupid, { sourceRef: ref, kind: 'document_examined', method: 'sms', evidenceRef: `case_${ref}` }))
        .rejects.toMatchObject({ response: { code: 'EVIDENCE_REF_CONFLICT' } });
    });

    it('disabling downgrades every identity it attested and revokes their bindings; an interrupted run is completed by repeating it', async () => {
      const ref = `src_${uniq()}`;
      await newSource(a, ref); await a.approveSource('checker', ref);
      const [p, q] = [await verified(ref), await verified(ref)];
      await bind(a, p.kupid); await bind(a, q.kupid);
      // The database's own ordering, which the sweep follows (collation differs between Postgres images, so JavaScript order is not the same).
      const [{ kupid: last }] = await c1.$queryRawUnsafe<[{ kupid: string }]>(`SELECT kupid FROM "EmpiMaster" WHERE kupid IN ('${p.kupid}','${q.kupid}') ORDER BY kupid DESC LIMIT 1`);
      await crashing('EmpiDocumentBinding', 'UPDATE', `NEW.kupid = '${last}'`, () => a.disableSource('checker', ref, 'compromised'));
      expect((await a.assess(last)).level).toBe('IA0'); // the source stopped counting before the sweep finished
      expect(await a.disableSource('checker', ref, 'compromised')).toMatchObject({ status: 'DISABLED', reassessedIdentities: 2, revokedBindings: 1 });
      expect((await activeDocs(p.kupid)) + (await activeDocs(q.kupid))).toBe(0);
    });
  });
});
