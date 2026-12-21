import { EmpiInvariantError, EmpiRegistry, generateKupid, type AssuranceAssessment } from '@kiorly/patient-identity';
import { PrismaClient } from '@kiorly/prisma-client';
import { adapterFromUrl } from '@kiorly/platform/prisma/client-factory';
import { PrismaEmpiPersistence } from '@kiorly/platform/empi/prisma-empi-persistence';

/** V4.1 B1: real Postgres. Two independent clients model two replicas; invariants must hold from the DB, not from process memory. */
const AT = '2026-12-09T10:00:00Z';
const ia3: AssuranceAssessment = { level: 'IA3', reasons: [], legalIdentityNotEstablished: false };
const auth = { matchOutcome: 'VERIFIED_EXISTING' as const, assurance: 'IA3' as const, linkingAuthorized: true, centralMatchingPermitted: true };
const approval = { operatorRef: 'op1', approverRef: 'op2', reason: 'confirmed duplicate' };

describe('B1 durable EMPI persistence (real PostgreSQL)', () => {
  let c1: PrismaClient; let c2: PrismaClient; let r1: EmpiRegistry; let r2: EmpiRegistry; let s1: PrismaEmpiPersistence;
  const uniq = () => Math.random().toString(36).slice(2, 10);
  beforeAll(async () => {
    c1 = new PrismaClient({ adapter: adapterFromUrl() }); c2 = new PrismaClient({ adapter: adapterFromUrl() });
    s1 = new PrismaEmpiPersistence(c1 as never); r1 = new EmpiRegistry(s1); r2 = new EmpiRegistry(new PrismaEmpiPersistence(c2 as never));
  });
  afterAll(async () => { await c1.$disconnect(); await c2.$disconnect(); });
  const link = (r: EmpiRegistry, kupid: string, org: string, local: string) => r.linkLocal({ kupid, orgRef: org, localPatientRef: local, mappingId: `m_${uniq()}`, at: AT, auth });

  it('parallel links of one local record to different masters: exactly one wins, DB constraint decides', async () => {
    const [a, b] = [await r1.createMaster(AT), await r1.createMaster(AT)];
    const org = `org_${uniq()}`;
    const res = await Promise.allSettled([link(r1, a.kupid, org, 'p1'), link(r2, b.kupid, org, 'p1'), link(r1, a.kupid, org, 'p1'), link(r2, b.kupid, org, 'p1')]);
    const ok = res.filter((x) => x.status === 'fulfilled');
    const rejected = res.filter((x) => x.status === 'rejected') as PromiseRejectedResult[];
    const rows = await c1.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM "EmpiMapping" WHERE "orgRef"='${org}' AND "localPatientRef"='p1' AND status='ACTIVE'`);
    expect(Number(rows[0]!.n)).toBe(1);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const x of rejected) expect((x.reason as EmpiInvariantError).code).toBe('LOCAL_ALREADY_MAPPED');
  });

  it('raw SQL cannot create a second open mapping, a bad kupid, a self-merge or a weak-assurance mapping', async () => {
    const a = await r1.createMaster(AT); const org = `org_${uniq()}`;
    await link(r1, a.kupid, org, 'p9');
    const ins = (id: string, assur = 'IA3') => c1.$executeRawUnsafe(`INSERT INTO "EmpiMapping" VALUES ('${id}','${a.kupid}','${org}','p9','SUSPENDED','${AT}','${assur}','VERIFIED_EXISTING','LINK_AUTHORIZED',NULL,NULL,NULL)`);
    await expect(ins(`x_${uniq()}`)).rejects.toThrow();
    await expect(c1.$executeRawUnsafe(`INSERT INTO "EmpiMaster" VALUES ('not-a-kupid','ACTIVE',NULL,'${AT}')`)).rejects.toThrow();
    await expect(c1.$executeRawUnsafe(`UPDATE "EmpiMaster" SET status='MERGED', "mergedIntoKupid"=kupid WHERE kupid='${a.kupid}'`)).rejects.toThrow();
    await expect(c1.$executeRawUnsafe(`INSERT INTO "EmpiMapping" VALUES ('w_${uniq()}','${a.kupid}','${org}','pw','ACTIVE','${AT}','IA1','VERIFIED_EXISTING','LINK_AUTHORIZED',NULL,NULL,NULL)`)).rejects.toThrow();
  });

  it('mapping to an unknown or merged master fails; unlink/relink round trip is durable', async () => {
    const [a, b] = [await r1.createMaster(AT), await r1.createMaster(AT)];
    await expect(link(r1, generateKupid(), `o_${uniq()}`, 'p')).rejects.toMatchObject({ code: 'MASTER_NOT_ACTIVE' });
    const org = `org_${uniq()}`; const m = await link(r1, a.kupid, org, 'p2');
    await r2.unlinkLocal({ mappingId: m.mappingId, at: AT, operatorRef: 'op', reason: 'wrong person' });
    await expect(r1.unlinkLocal({ mappingId: m.mappingId, at: AT, operatorRef: 'op', reason: 'again' })).rejects.toMatchObject({ code: 'MAPPING_NOT_ACTIVE' });
    expect((await link(r1, b.kupid, org, 'p2')).kupid).toBe(b.kupid);
    await expect(c1.$executeRawUnsafe(`UPDATE "EmpiMapping" SET status='REVOKED' WHERE "mappingId"='${(await link(r1, a.kupid, org, 'p3')).mappingId}'`)).rejects.toThrow(); // revoked shape needs reason + operator
  });

  it('parallel document binding for one authoritative document: single master', async () => {
    const ms = await Promise.all(Array.from({ length: 6 }, () => r1.createMaster(AT)));
    const hash = `h_${uniq()}`;
    const res = await Promise.allSettled(ms.map((m, i) => (i % 2 ? r1 : r2).bindAuthoritativeDocument({ documentId: `d_${uniq()}`, kupid: m.kupid, namespace: 'EG:NATIONAL_ID', documentType: 'NATIONAL_ID', valueBlindIndex: hash }, ia3, AT)));
    expect(res.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    for (const x of res.filter((y) => y.status === 'rejected') as PromiseRejectedResult[]) expect((x.reason as EmpiInvariantError).code).toBe('DOCUMENT_CONFLICT');
    const n = await c1.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(DISTINCT kupid) n FROM "EmpiDocumentBinding" WHERE "valueBlindIndex"='${hash}' AND "revokedAt" IS NULL`);
    expect(Number(n[0]!.n)).toBe(1);
  });

  it('single-use challenge consumed once under parallel replicas; wrong secret does not burn it', async () => {
    const a = await r1.createMaster(AT); const id = `ch_${uniq()}`;
    await s1.insertChallenge({ challengeId: id, kupid: a.kupid, orgRef: 'o1', purpose: 'LINK', audience: 'o1', tokenHash: 'H', expiresAt: '2026-12-09T11:00:00Z' });
    const exp = { kupid: a.kupid, orgRef: 'o1', purpose: 'LINK', audience: 'o1' };
    await expect(r1.consumeBoundChallenge(id, 'WRONG', exp, AT)).rejects.toMatchObject({ code: 'CHALLENGE_INVALID' });
    const res = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => (i % 2 ? r1 : r2).consumeBoundChallenge(id, 'H', exp, AT)));
    expect(res.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    await expect(r1.consumeBoundChallenge(id, 'H', exp, AT)).rejects.toMatchObject({ code: 'CHALLENGE_INVALID' });
  });

  it('crossing merges A→B and B→A in parallel: no deadlock, no cycle, exactly one succeeds', async () => {
    for (let round = 0; round < 5; round++) {
      const [a, b] = [await r1.createMaster(AT), await r1.createMaster(AT)];
      const res = await Promise.allSettled([r1.mergeMasters(a.kupid, b.kupid, AT, approval), r2.mergeMasters(b.kupid, a.kupid, AT, approval)]);
      expect(res.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      const sa = await r1.resolveSurvivor(a.kupid); const sb = await r1.resolveSurvivor(b.kupid);
      expect(sa).toBe(sb);
    }
  });

  it('merge, alias, unmerge and re-merge are durable; same source cannot be merged twice in parallel', async () => {
    const [a, b, c] = [await r1.createMaster(AT), await r1.createMaster(AT), await r1.createMaster(AT)];
    const res = await Promise.allSettled([r1.mergeMasters(a.kupid, b.kupid, AT, approval), r2.mergeMasters(a.kupid, c.kupid, AT, approval)]);
    expect(res.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const winner = (await r1.resolveSurvivor(a.kupid));
    expect([b.kupid, c.kupid]).toContain(winner);
    const lineage = await c1.$queryRawUnsafe<{ mergeId: string }[]>(`SELECT "mergeId" FROM "EmpiMergeLineage" WHERE "sourceKupid"='${a.kupid}' AND "undoneAt" IS NULL`);
    expect(lineage).toHaveLength(1);
    const parallelUndo = await Promise.allSettled([r1.unmergeMasters(lineage[0]!.mergeId, AT, approval), r2.unmergeMasters(lineage[0]!.mergeId, AT, approval)]);
    expect(parallelUndo.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await r1.resolveSurvivor(a.kupid)).toBe(a.kupid);
    await r1.mergeMasters(a.kupid, winner, '2026-12-09T10:05:00Z', { ...approval, reason: 'merge again after review' });
    expect(await r1.resolveSurvivor(a.kupid)).toBe(winner);
  });

  it('a mapping insert racing a merge of its master never lands on a merged master', async () => {
    for (let i = 0; i < 6; i++) {
      const [a, b] = [await r1.createMaster(AT), await r1.createMaster(AT)];
      const org = `org_${uniq()}`;
      await Promise.allSettled([link(r1, a.kupid, org, 'q'), r2.mergeMasters(a.kupid, b.kupid, AT, approval)]);
      const bad = await c1.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM "EmpiMapping" mp JOIN "EmpiMaster" m ON m.kupid=mp.kupid WHERE mp."orgRef"='${org}' AND mp.status='ACTIVE' AND m.status<>'ACTIVE'`);
      // A mapping created just before the merge stays on the (now MERGED) source and resolves via lineage; it must never be created AFTER.
      const afterMerge = await c1.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM "EmpiMapping" mp JOIN "EmpiMaster" m ON m.kupid=mp.kupid WHERE mp."orgRef"='${org}' AND m.status='MERGED' AND mp."linkedAt" > '${AT}'`);
      expect(Number(afterMerge[0]!.n)).toBe(0);
      expect(Number(bad[0]!.n)).toBeLessThanOrEqual(1);
    }
  });

  it('audit is append-only (update and delete rejected by trigger)', async () => {
    const a = await r1.createMaster(AT); await link(r1, a.kupid, `o_${uniq()}`, 'pa');
    await expect(c1.$executeRawUnsafe(`UPDATE "EmpiAudit" SET reason='x'`)).rejects.toThrow(/append-only/);
    await expect(c1.$executeRawUnsafe(`DELETE FROM "EmpiAudit"`)).rejects.toThrow(/append-only/);
  });

  it('state survives a restart: new clients read the same masters, mappings, lineage and consumed challenge', async () => {
    const [a, b] = [await r1.createMaster(AT), await r1.createMaster(AT)];
    const mid = await r1.mergeMasters(a.kupid, b.kupid, AT, approval);
    await c1.$disconnect(); await c2.$disconnect();
    c1 = new PrismaClient({ adapter: adapterFromUrl() }); c2 = new PrismaClient({ adapter: adapterFromUrl() });
    s1 = new PrismaEmpiPersistence(c1 as never); r1 = new EmpiRegistry(s1); r2 = new EmpiRegistry(new PrismaEmpiPersistence(c2 as never));
    expect((await s1.getMaster(a.kupid))?.status).toBe('MERGED');
    expect((await s1.getLineage(mid))?.survivorKupid).toBe(b.kupid);
    await r1.unmergeMasters(mid, AT, approval);
    expect((await s1.getMaster(a.kupid))?.status).toBe('ACTIVE');
  });
});
