import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import * as os from 'node:os';
import { createCtx, TestCtx } from '../harness';

/**
 * Identity PART 28/29: representative synthetic registry and measured latency, throughput, errors, connections and lock waits through the real API.
 * In-process API, one Node process, one local PostgreSQL. Runs only with QUAL_PERF=1. Output: QUAL_OUT/performance.json.
 */
type H = { Authorization: string };
const run = process.env.QUAL_PERF ? describe : describe.skip;
const SCALE = { practitioners: 100_000, workforce: 100_000, organizations: 10_000, facilities: 25_000, hospitals: 1_000, agencies: 500, affiliations: 150_000, relationships: 200_000 };
const ID = '/api/v1/identity';
const PRO = '/api/v1/professional';

run('qualification: identity scale and performance', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });

  it('measures at representative scale', async () => {
    await c.reset();
    const post = (h: H, url: string, body: unknown = {}) => c.http().post(url).set(h).send(body as object);
    const get = (h: H, url: string) => c.http().get(url).set(h);
    const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
    const ops = await mfa('adm1', ['super_admin', 'ops_admin']);
    for (const k of ['kiorly.identity_relationships', 'kiorly.professional_workspace', 'kiorly.professional_profiles', 'kiorly.surgical_care']) await c.http().put(`/api/v1/admin/flags/${k}/gate`).set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);

    const sql = (q: string) => c.prisma.$executeRawUnsafe(q);
    const load0 = Date.now();
    await sql(`INSERT INTO "RegistryPractitioner" (id,"accountSub",market,"nameEn","nameAr",specialty,"licenceAuthority","licenceNumber",status,"createdBy","verifiedBy","updatedAt") SELECT 'p'||i, 'sub_p'||i, 'EG', 'Synthetic Doctor '||i, 'طبيب '||i, 'ORTHOPAEDICS', 'SYN', 'L'||i, 'VERIFIED', 'seed', 'seed2', now() FROM generate_series(1,${SCALE.practitioners}) i`);
    await sql(`INSERT INTO "WorkforceIdentity" (id,"accountSub",market,"nameEn","nameAr",category,status,"createdBy","updatedAt") SELECT 'w'||i, 'sub_w'||i, 'EG', 'Synthetic Worker '||i, 'عامل '||i, 'NURSE', 'VERIFIED', 'seed', now() FROM generate_series(1,${SCALE.workforce}) i`);
    await sql(`INSERT INTO "MasterOrganization" (id,market,classifications,"legalName","legalNameAr","registrationAuthority","registrationNumber",status,"createdBy","updatedAt") SELECT 'o'||i, 'EG', ARRAY[CASE WHEN i<=${SCALE.agencies} THEN 'MEDICAL_TOURISM_COMPANY' ELSE 'CLINIC_ORGANIZATION' END], 'Synthetic Org '||i, 'منظمة '||i, 'SYN', 'R'||i, 'VERIFIED', 'seed', now() FROM generate_series(1,${SCALE.organizations}) i`);
    await sql(`INSERT INTO "RegistryFacility" (id,market,kind,"nameEn","nameAr","licenceAuthority","licenceNumber","procedureCapabilities",status,"createdBy","organizationId","updatedAt") SELECT 'f'||i, 'EG', CASE WHEN i<=${SCALE.hospitals} THEN 'HOSPITAL' ELSE 'CLINIC' END, 'Synthetic Site '||i, 'موقع '||i, 'SYN', 'F'||i, ARRAY['proc_knee'], 'VERIFIED', 'seed', 'o'||(1+(i % ${SCALE.organizations})), now() FROM generate_series(1,${SCALE.facilities}) i`);
    await sql(`INSERT INTO "RegistryAffiliation" (id,"practitionerId","facilityId",status,"requestedBy","decidedBy","updatedAt") SELECT 'a'||i, 'p'||(1+(i % ${SCALE.practitioners})), 'f'||(1+((i*7 + i/${SCALE.practitioners}) % ${SCALE.facilities})), 'ACTIVE', 'seed', 'seed2', now() FROM generate_series(0,${SCALE.affiliations}-1) i`);
    await sql(`INSERT INTO "RegistryPrivilege" (id,"affiliationId","procedureId",status,"grantedBy","evidenceRef","updatedAt") SELECT 'v'||i, 'a'||i, 'proc_knee', 'ACTIVE', 'seed2', 'syn', now() FROM generate_series(0,${SCALE.affiliations}-1) i`);
    await sql(`INSERT INTO "IdentityRelationship" (id,type,"sourceKind","sourceId","targetKind","targetId",permissions,status,"requestedBy","requestedSide","decidedBy","updatedAt") SELECT 'r'||i, 'MEMBER_OF', 'ACCOUNT', 'sub_p'||(1+(i % ${SCALE.practitioners})), 'ORGANIZATION', 'o'||(1+((i*13 + i/${SCALE.practitioners}) % ${SCALE.organizations})), ARRAY['SCHEDULE','VIEW_ORG'], 'ACTIVE', 'seed', 'SOURCE', 'seed2', now() FROM generate_series(0,${SCALE.relationships}-1) i`);
    await sql(`ANALYZE`);
    ops.Authorization = (await mfa('adm1', ['super_admin', 'ops_admin'])).Authorization;
    const loadSeconds = Math.round((Date.now() - load0) / 1000);

    const pct = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor((q / 100) * s.length))]! * 10) / 10; };
    const results: Record<string, unknown> = {};
    const server = c.app.getHttpServer();
    await new Promise<void>((r) => (server.listening ? r() : server.listen(0, () => r())));
    const rnd = (n: number) => 1 + Math.floor(Math.random() * n);
    const measure = async (name: string, total: number, concurrency: number, fn: (i: number) => PromiseLike<{ status: number }>, ok: number[] = [200, 201]) => {
      const lat: number[] = []; const bad: Record<number, number> = {}; let next = 0; let maxActive = 0; let maxLockWaits = 0;
      const sample = setInterval(() => { void c.prisma.$queryRawUnsafe<Array<{ a: bigint; l: bigint }>>(`SELECT count(*) FILTER (WHERE state='active') a, count(*) FILTER (WHERE wait_event_type='Lock') l FROM pg_stat_activity WHERE datname=current_database()`).then((r) => { maxActive = Math.max(maxActive, Number(r[0]!.a)); maxLockWaits = Math.max(maxLockWaits, Number(r[0]!.l)); }).catch(() => undefined); }, 100);
      const cpu0 = process.cpuUsage(); const t0 = performance.now();
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (next < total) { const i = next++; const t = performance.now(); const r = await fn(i); lat.push(performance.now() - t); if (!ok.includes(r.status)) bad[r.status] = (bad[r.status] ?? 0) + 1; }
      }));
      const wall = (performance.now() - t0) / 1000; const cpu = process.cpuUsage(cpu0); clearInterval(sample);
      const errors = Object.values(bad).reduce((s, n) => s + n, 0);
      results[name] = { requests: total, concurrency, p50Ms: pct(lat, 50), p95Ms: pct(lat, 95), p99Ms: pct(lat, 99), throughputPerSec: Math.round((total / wall) * 10) / 10, errorRate: errors / total, ...(errors ? { errorStatuses: bad } : {}), apiCpuCores: Math.round(((cpu.user + cpu.system) / 1e6 / wall) * 100) / 100, maxActiveDbSessions: maxActive, maxLockWaits };
    };

    const N = 300; const C = 20;
    const members = await Promise.all(Array.from({ length: 50 }, async (_, i) => ({ id: i * 97 + 1, h: await c.as(`sub_p${i * 97 + 1}`, { roles: ['clinician'] }) })));
    const m = (i: number) => members[i % members.length]!;
    await measure('identityLookup', N, C, () => get(ops, `${ID}/records/PRACTITIONER/p${rnd(SCALE.practitioners)}`));
    await measure('organizationResolution', N, C, () => post(ops, `${ID}/resolve`, { entityType: 'ORGANIZATION', market: 'EG', authority: 'SYN', value: `R${rnd(SCALE.organizations)}` }));
    await measure('practitionerResolution', N, C, () => post(ops, `${ID}/resolve`, { entityType: 'PRACTITIONER', market: 'EG', authority: 'SYN', value: `L${rnd(SCALE.practitioners)}` }));
    await measure('membershipLookup', N, C, (i) => get(m(i).h, `${ID}/relationships`));
    await measure('relationshipGraphOfOrganization', N, C, () => get(ops, `${ID}/relationships?kind=ORGANIZATION&id=o${rnd(SCALE.organizations)}`));
    await measure('authorizationEvaluation', N, C, (i) => post(m(i).h, `${ID}/authorize`, { permission: 'SCHEDULE', organizationId: `o${rnd(SCALE.organizations)}` }));
    await measure('eligibilityEvaluation', N, C, () => { const a = Math.floor(Math.random() * SCALE.affiliations); return get(ops, `/api/v1/surgical-care/registry/eligibility?practitionerId=p${1 + (a % SCALE.practitioners)}&facilityId=f${1 + ((a * 7 + Math.floor(a / SCALE.practitioners)) % SCALE.facilities)}&procedureId=proc_knee`); });
    await measure('professionalHome', N, C, (i) => get(m(i).h, `${PRO}/me/home`));
    await measure('professionalFinance', N, C, (i) => get(m(i).h, `${PRO}/me/finance`));
    await measure('publicProfileSearch', 100, 10, () => get(m(0).h, `${PRO}/public/practitioners?market=EG`));
    await measure('availabilityOwnCalendar', N, C, (i) => get(m(i).h, `${PRO}/me/calendar?from=2027-06-07T00:00:00Z&to=2027-06-14T00:00:00Z`));
    await measure('schedulingHoldDistinctSlots', N, C, (i) => post(m(i).h, `${PRO}/me/calendar/blocks`, { startsAt: new Date(Date.UTC(2028, 0, 1) + i * 7_200_000).toISOString(), endsAt: new Date(Date.UTC(2028, 0, 1) + i * 7_200_000 + 3_600_000).toISOString() }));
    await measure('schedulingContentionOneSlot', 200, 40, () => post(members[0]!.h, `${PRO}/me/calendar/blocks`, { startsAt: '2029-01-01T10:00:00Z', endsAt: '2029-01-01T11:00:00Z' }), [201, 409]);
    await measure('organizationCreation', 200, C, (i) => post(ops, `${ID}/organizations`, { market: 'EG', classifications: ['CLINIC_ORGANIZATION'], legalName: `Perf ${i}`, legalNameAr: `أداء ${i}`, registrationAuthority: 'PERF', registrationNumber: `N${i}` }));
    await measure('practitionerCreation', 200, C, (i) => post(ops, `${ID}/practitioners`, { market: 'EG', nameEn: `Perf ${i}`, nameAr: `أداء ${i}`, specialty: 'ORTHOPAEDICS', licenceAuthority: 'PERF', licenceNumber: `N${i}` }));

    const scan0 = performance.now();
    const scan = await post(ops, `${ID}/governance/duplicates/scan`, { entityType: 'ORGANIZATION' });
    const duplicateScan = { status: scan.status, ms: Math.round(performance.now() - scan0), body: scan.body };

    const db = (await c.prisma.$queryRawUnsafe<Array<{ bytes: bigint; audit: bigint; rows: bigint; hit: number | null; deadlocks: bigint; name: string }>>(`SELECT current_database() name, pg_database_size(current_database()) bytes, pg_total_relation_size('"AuditLog"') audit, (SELECT count(*) FROM "AuditLog") "rows", (SELECT round(100.0*blks_hit/nullif(blks_hit+blks_read,0),2)::float FROM pg_stat_database WHERE datname=current_database()) hit, (SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()) deadlocks`))[0]!;
    const outbox = await c.prisma.outboxEvent.count();

    writeFileSync(`${process.env.QUAL_OUT}/performance.json`, JSON.stringify({
      note: 'Measured on one shared developer machine under other load, API in the test process, local PostgreSQL in a container. Not a capacity claim.',
      host: { cpus: os.cpus().length, memoryGb: Math.round(os.totalmem() / 2 ** 30), loadAverage: os.loadavg().map((x) => Math.round(x)), node: process.version },
      scale: SCALE, patientIdentities: 'not loaded into this database; matching at 1,000,000 identities is measured separately by qualification/sim/empi.mjs', loadSeconds,
      measurements: results, duplicateScanOrganizations: duplicateScan,
      database: { bytes: Number(db.bytes), auditBytes: Number(db.audit), auditRows: Number(db.rows), cacheHitPercent: db.hit, deadlocks: Number(db.deadlocks), outboxRows: outbox },
      notMeasured: ['event propagation and queue latency: identity events are record-only, no consumer', 'API memory per request', 'multi-node behaviour'],
    }, null, 2));

    // backup and restore drill on the loaded database
    const url = process.env.DATABASE_URL!.replace(/\?.*$/, '');
    const dbName = url.split('/').pop()!;
    const box = process.env.QUAL_PG_CONTAINER ?? 'kx-qual-pg';
    const sh = (s: string) => execSync(`docker exec ${box} sh -c "${s}"`, { maxBuffer: 1 << 26 }).toString().trim();
    const counts = (d: string) => sh(`psql -U postgres -d ${d} -Atc 'select (select count(*) from \\"RegistryPractitioner\\"),(select count(*) from \\"IdentityRelationship\\"),(select count(*) from \\"AuditLog\\"),(select count(*) from _prisma_migrations)'`);
    const t0 = Date.now(); sh(`pg_dump -U postgres -Fc ${dbName} -f /tmp/q.dump`); const dumpS = (Date.now() - t0) / 1000;
    sh(`createdb -U postgres q_restore`);
    const t1 = Date.now(); sh(`pg_restore -U postgres -d q_restore --exit-on-error /tmp/q.dump`); const restoreS = (Date.now() - t1) / 1000;
    const before = counts(dbName); const after = counts('q_restore');
    const size = sh('stat -c %s /tmp/q.dump');
    sh('dropdb -U postgres q_restore; rm /tmp/q.dump');
    writeFileSync(`${process.env.QUAL_OUT}/dr-restore.json`, JSON.stringify({ numTotalTests: 1, testResults: [{ name: 'dr-restore', assertionResults: [{ fullName: 'restore of a dump of the loaded identity database matches row and migration counts', status: before === after ? 'passed' : 'failed' }] }], drill: { dumpSeconds: dumpS, restoreSeconds: restoreS, dumpBytes: Number(size), countsPractitionerRelationshipAuditMigrations: { source: before, restored: after } } }, null, 2));
    expect(after).toBe(before);
  }, 3_600_000);
});
