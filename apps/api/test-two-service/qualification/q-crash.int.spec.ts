import 'reflect-metadata';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createCtx, TestCtx } from '../../test/harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';
import { testDatabaseUrl } from '../../test/db-url';
import { providerDbUrl, providerPrisma } from '../../test/two-service';

/**
 * S-130..S-132 and I-131: a REAL process crash. A second Node process boots the compiled API on the test database and calls the service; a trigger makes the
 * audit insert (inside the same transaction) wait; the process is then killed with SIGKILL. Nothing half-written may remain and the same call must succeed.
 */
const API = path.resolve(__dirname, '../..');
const DIST = path.join(API, '.crash-dist');
const CHILD = `
const dist = process.argv[1];
(async () => {
  require('reflect-metadata');
  const { NestFactory } = require('@nestjs/core');
  // As the marketplace service boots in the two-service stack: the service module with every provider port remote (the env is inherited from the jest process, which holds the two-service env while its context is open).
  const sp = require('@kiorly/platform/service-profile/service-profile-public');
  sp.useAppModule(require(dist + '/app.module').AppModule);
  const app = await NestFactory.createApplicationContext(sp.createServiceModule('marketplace', require(dist + '/service-bootstrap').serviceExtras('marketplace')), { logger: false });
  // A file under @kiorly/platform/ is the package's compiled module (moved out of apps/api/src); the same CommonJS instance the compiled app.module loads.
  const [file, cls, method, args] = JSON.parse(process.argv[2]);
  const svc = app.get(require(file.startsWith('@kiorly/platform/') ? file : dist + '/' + file)[cls], { strict: false });
  process.stdout.write('READY\\n');
  process.stdin.once('data', () => { svc[method](...args).then(() => process.stdout.write('DONE\\n'), (e) => { process.stdout.write('ERR ' + e.message + '\\n'); }); });
})().catch((e) => { process.stdout.write('ERR ' + e.stack + '\\n'); process.exitCode = 1; });
`;
type H = { Authorization: string };
const SC = '/api/v1/surgical-care';
const RA = '/api/v1/revenue-assurance';
const HASH = 'a'.repeat(64);

describe('qualification: the process is killed in the middle of a write', () => {
  let c: TestCtx;
  let p1: H, p2: H, cl1: H, co1: H, ops: H, ops2: H, fin: H, fin2: H, hp_a: H, hp_b: H, ag_x: H, ag_y: H;
  let pkgId: string;
  const get = (h: H, path: string) => c.http().get(`${RA}${path}`).set(h);
  const post = (h: H, path: string, body: unknown = {}) => c.http().post(`${RA}${path}`).set(h).send(body as object);
  const sc = (h: H, path: string, body: unknown = {}) => c.http().post(`${SC}${path}`).set(h).send(body as object);
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  const gate = async (key: string) => { await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200); };

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });

  beforeEach(async () => {
    await c.reset();
    p1 = await c.as('sub_p1'); p2 = await c.as('sub_p2');
    cl1 = await c.as('sub_cl1', { roles: ['clinician'] });
    co1 = await c.as('sub_co1', { roles: ['coordinator'] });
    ops = await mfa('adm1', ['super_admin', 'ops_admin']); ops2 = await mfa('adm2', ['ops_admin']);
    fin = await mfa('fin1', ['finance']); fin2 = await mfa('fin2', ['finance']);
    hp_a = await mfa('sub_hp_a', ['hospital_partner']); hp_b = await mfa('sub_hp_b', ['hospital_partner']);
    ag_x = await mfa('sub_ag_x', ['agency_partner']); ag_y = await mfa('sub_ag_y', ['agency_partner']);
    for (const sub of ['sub_p1', 'sub_p2']) await c.http().put('/api/v1/me/profile').set(await c.as(sub)).send({ nameEn: 'Synthetic Person', dateOfBirth: '1980-01-01', gender: 'FEMALE' }).expect(200);
    await gate('kiorly.surgical_care'); await gate('kiorly.revenue_assurance');
    await seedEligibility(c, ['sub_cl1'], ['fac_a', 'fac_b'], ['proc_knee']);
    await sc(ops, '/ops/scopes', { sub: 'sub_hp_a', kind: 'FACILITY', ref: 'fac_a' }).expect(201);
    await sc(ops, '/ops/scopes', { sub: 'sub_hp_b', kind: 'FACILITY', ref: 'fac_b' }).expect(201);
    await post(ops, '/access/agency', { sub: 'sub_ag_x', agencyRef: 'org_agency_x' }).expect(201);
    await post(ops, '/access/agency', { sub: 'sub_ag_y', agencyRef: 'org_agency_y' }).expect(201);
    await sc(ops, '/procedures/draft', { procedureId: 'proc_knee', specialty: 'ORTHOPAEDICS', nameEn: 'Knee arthroscopy', nameAr: 'منظار ركبة' }).expect(201);
    await sc(cl1, '/procedures/proc_knee/publish', { market: 'EG' }).expect(201);
    const comp = (componentId: string, kind: string, unitPriceMinor: number, recipient: string) => ({ componentId, kind, description: componentId, responsibleProviderRef: recipient, quantity: 1, unitPriceMinor, currency: 'EGP', inclusion: 'INCLUDED', clinicallyNecessary: kind === 'MEDICAL', mandatory: true, settlementRecipientRef: recipient, availability: 'AVAILABLE' });
    const pkg = await sc(ops, '/packages', { templateId: 'pkg_knee', operatingModel: 'COMPLETE_MEDICAL', market: 'EG', procedureId: 'proc_knee', currency: 'EGP', components: [comp('surg', 'MEDICAL', 100_000, 'fac_a'), comp('hotel', 'NON_MEDICAL', 40_000, 'org_agency_x')] }).expect(201);
    pkgId = pkg.body.id;
    await sc(ops2, `/packages/${pkgId}/publish`).expect(201);
  });

  /** A synthetic surgical case with an accepted quotation. */
  const acceptedCase = async (patient: H = p1) => {
    const id = (await sc(patient, '/cases', { market: 'EG', procedureId: 'proc_knee', preferredLanguage: 'en' }).expect(201)).body.id as string;
    await sc(ops, `/cases/${id}/coordinator`, { coordinatorRef: 'sub_co1' }).expect(201);
    await sc(ops, `/cases/${id}/clinician`, { clinicianRef: 'sub_cl1', reason: 'initial assignment' }).expect(201);
    await sc(ops, `/cases/${id}/facility`, { facilityRef: 'fac_a', orgRef: 'org_a' }).expect(201);
    await sc(cl1, `/cases/${id}/assessment`, { state: 'COMPLETED' }).expect(201);
    const q = (await sc(co1, `/cases/${id}/quotations`, { templateDbId: pkgId, depositRequiredMinor: 5_000, validUntil: '2999-12-31' }).expect(201)).body;
    await sc(patient, `/quotations/${q.quotationId}/accept`).expect(201);
    return id;
  };
  const policy = async () => {
    const r = await post(fin, '/attribution/policies', { market: 'EG', windowDays: 180, effectiveFrom: '2026-01-01' }).expect(201);
    await post(fin, `/attribution/policies/${r.body.id}/approve`, { legalApprovalRef: 'LEGAL-1' }).expect(403); // maker cannot check
    await post(fin2, `/attribution/policies/${r.body.id}/approve`, { legalApprovalRef: 'LEGAL-1' }).expect(201);
  };
  const agreement = async (over: Record<string, unknown> = {}) => {
    const r = await post(fin, '/agreements', {
      agreementKey: 'agr_hosp_a', providerPartyRef: 'KIOREX', payerPartyRef: 'fac_a', partnerKind: 'HOSPITAL', market: 'EG', currency: 'EGP', feeType: 'PERCENT',
      coveredSources: ['KIOREX_MARKETPLACE'], basisComponents: ['MEDICAL'], terms: { rateBps: 500, existingPatientExcluded: true, settlementDays: 30, reportingDays: 1, remedies: ['PAYMENT_REMINDER'] },
      signedDocumentRef: 'doc-1', signedDocumentHash: HASH, legalApprovalRef: 'LEGAL-1', effectiveFrom: '2026-01-01', ...over,
    }).expect(201);
    await post(fin2, `/agreements/${r.body.id}/approve`).expect(201);
    return r.body as { id: string; agreementKey: string };
  };
  const attribute = (caseId: string, over: Record<string, unknown> = {}) => post(ops, `/cases/${caseId}/attribution`, { source: 'KIOREX_MARKETPLACE', authoritativeAt: new Date(Date.now() - 86_400_000).toISOString(), evidenceSource: 'BOOKING_SYSTEM', evidenceRef: 'inq-1', ...over });
  const hospitalDone = (caseId: string, originRef = 'adm-1') => post(hp_a, `/partner/cases/${caseId}/evidence`, { category: 'PROCEDURE_COMPLETED', originRef, occurredAt: '2026-12-01T10:00:00Z', evidenceRef: 'ward-record' }).expect(201);
  const externalRef = async (caseId: string) => (await c.prisma.raCase.findUniqueOrThrow({ where: { caseId } })).externalRef;
  const invoiced = async () => {
    await policy(); await agreement();
    const id = await acceptedCase();
    await attribute(id).expect(201);
    await hospitalDone(id);
    const fee = (await post(fin, `/cases/${id}/fees`, { agreementKey: 'agr_hosp_a' }).expect(201)).body;
    await post(fin, `/fees/${fee.id}/invoice`, { invoiceRef: 'INV-1' }).expect(201);
    await post(fin, `/fees/${fee.id}/invoice/approve`).expect(403);
    await post(fin2, `/fees/${fee.id}/invoice/approve`).expect(201);
    return { id, feeId: fee.id as string };
  };

  beforeAll(() => {
    execFileSync('npx', ['tsc', '-p', 'tsconfig.build.json', '--outDir', DIST, '--incremental', 'false'], { cwd: API, stdio: 'pipe' });
    writeFileSync(path.join(DIST, 'package.json'), '{"type":"commonjs"}');
  }, 600_000);
  afterAll(() => { if (existsSync(DIST)) rmSync(DIST, { recursive: true, force: true }); delete process.env.KX_IDENTITY_MERGE_ENABLED; });

  const sleeping = async (zone: 'marketplace' | 'provider' = 'marketplace') => Number((await (zone === 'provider' ? providerPrisma() : c.prisma).$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'PgSleep'`))[0]!.n);
  const until = async (check: () => Promise<boolean> | boolean, what: string, ms = 90_000) => {
    const t = Date.now();
    while (!(await check())) { if (Date.now() - t > ms) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 100)); }
  };

  /** Runs one service call in a separate process and kills that process while its transaction is open. */
  const killDuring = async (file: string, cls: string, method: string, args: unknown[], zone: 'marketplace' | 'provider' = 'marketplace') => {
    const db = zone === 'provider' ? providerPrisma() : c.prisma; // identity governance runs on the service that owns the registry rows: the provider's database
    const child = spawn(process.execPath, ['-e', CHILD, DIST, JSON.stringify([file, cls, method, args])], { cwd: API, env: { ...process.env, DATABASE_URL: zone === 'provider' ? providerDbUrl() : testDatabaseUrl(), JOBS_ENABLED: 'false' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    try {
      await until(() => { if (out.includes('ERR ') || child.exitCode !== null) throw new Error(`child failed: ${out.slice(0, 1500)}`); return out.includes('READY'); }, 'child boot');
      await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION kx_stall() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(6); RETURN NEW; END $$`);
      await db.$executeRawUnsafe(`CREATE TRIGGER kx_stall BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION kx_stall()`);
      child.stdin.write('go\n');
      await until(async () => { if (/DONE|ERR /.test(out)) throw new Error(`call ended before the kill: ${out.slice(0, 800)}`); return (await sleeping(zone)) > 0; }, 'write in progress');
      child.kill('SIGKILL');
      await until(async () => (await sleeping(zone)) === 0, 'database releases the dead transaction');
    } finally {
      child.kill('SIGKILL');
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS kx_stall ON "AuditLog"`);
    }
  };
  const RA_FILE = 'revenue-assurance';
  const finUser = { sub: 'fin1', roles: ['finance'] };

  it('[S-130] attribution: nothing remains after the kill and the retry records it once', async () => {
    await policy();
    const id = await acceptedCase();
    const input = { source: 'KIOREX_MARKETPLACE', authoritativeAt: new Date(Date.now() - 86_400_000).toISOString(), evidenceSource: 'booking', evidenceRef: 'bk-1' };
    await killDuring(`${RA_FILE}/ra-core.service`, 'RaCoreService', 'recordAttribution', [{ sub: 'adm1', roles: ['super_admin', 'ops_admin'] }, id, input]);
    expect(await c.prisma.raAttribution.count()).toBe(0);
    await attribute(id).expect(201);
    expect(await c.prisma.raAttribution.count()).toBe(1);
  }, 300_000);

  it('[S-131] completion report: nothing remains after the kill and the retry records it once', async () => {
    await policy(); await agreement();
    const id = await acceptedCase();
    await attribute(id).expect(201);
    const before = await c.prisma.raEvidence.count();
    await killDuring(`${RA_FILE}/ra-core.service`, 'RaCoreService', 'partnerEvidence', [{ sub: 'sub_hp_a', roles: ['hospital_partner'] }, id, { category: 'PROCEDURE_COMPLETED', originRef: 'adm-1', occurredAt: '2026-12-01T10:00:00Z', evidenceRef: 'ward-record' }]);
    expect(await c.prisma.raEvidence.count()).toBe(before);
    await hospitalDone(id);
    expect(await c.prisma.raEvidence.count()).toBe(before + 1);
  }, 300_000);

  it('[S-132] fee posting: no fee, no event after the kill; the retry posts exactly one', async () => {
    await policy(); await agreement();
    const id = await acceptedCase();
    await attribute(id).expect(201);
    await hospitalDone(id);
    await killDuring(`${RA_FILE}/ra-finance.service`, 'RaFinanceService', 'postFee', [finUser, id, 'agr_hosp_a']);
    expect([await c.prisma.raFee.count(), await c.prisma.raFeeEvent.count(), await c.prisma.raContractSnapshot.count()]).toEqual([0, 0, 0]);
    await post(fin, `/cases/${id}/fees`, { agreementKey: 'agr_hosp_a' }).expect(201);
    expect(await c.prisma.raFee.count()).toBe(1);
  }, 300_000);

  it('[I-131] identity merge: neither record changes after the kill, and the same proposal can still be approved', async () => {
    process.env.KX_IDENTITY_MERGE_ENABLED = 'true';
    const idp = (h: H, p: string, body: unknown) => c.http().post(`/api/v1/identity${p}`).set(h).send(body as object);
    const mk = async (n: string) => (await idp(ops, '/facilities', { market: 'EG', kind: 'HOSPITAL', nameEn: `Synthetic Hospital ${n}`, nameAr: 'مستشفى تجريبي', licenceAuthority: `SYN_${n}`, licenceNumber: 'F-1' }).expect(201)).body.id as string;
    const source = await mk('OLD'); const target = await mk('NEW');
    const p = (await idp(ops, '/governance/proposals/merge', { entityType: 'FACILITY', sourceId: source, targetId: target, reason: 'same hospital', evidenceRefs: ['doc:licence-1'] }).expect(201)).body;
    const admin = await mfa('adm_other', ['super_admin']);
    await killDuring('@kiorly/platform/organization-registry/identity-governance.service', 'IdentityGovernanceService', 'approve', [{ sub: 'adm_other', roles: ['super_admin'] }, p.id, p.contentHash], 'provider');
    expect(await c.prisma.identityMergeRecord.count()).toBe(0);
    await idp(admin, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(201);
    expect(await c.prisma.identityMergeRecord.count()).toBe(1);
  }, 300_000);
});
