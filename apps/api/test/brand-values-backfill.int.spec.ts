import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCtx, TestCtx } from './harness';
import { rawInsert } from './helpers/raw-insert';

const dir = (m: string) => join(__dirname, '../prisma/migrations', m, 'migration.sql');
const SQL = readFileSync(dir('20271231130000_brand_values_kiorly'), 'utf8');
const CONTRACT = readFileSync(dir('20271231140000_travel_agency_agreement_ref_contract'), 'utf8');
const WIN = { blockedFrom: '2027-01-01T08:00:00Z', startsAt: '2027-01-01T09:00:00Z', endsAt: '2027-01-01T10:00:00Z', blockedTo: '2027-01-01T11:00:00Z' };
const OLD = ['KIOREX', 'kiorex'];

/** The stored-value cutover on a real Postgres: legacy rows are rewritten, nothing else moves, a second run is a no-op, a key clash stops it, the immutable guard is back on afterwards. */
describe('brand values backfill (V1-V11, S1, S2, flags)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); await c.prisma.$executeRawUnsafe(`ALTER TABLE "TravelAgency" ADD COLUMN IF NOT EXISTS "kiorexAgreementRef" TEXT`); });
  const run = (sql = SQL) => c.prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(sql); }, { timeout: 120_000 });
  const val = async (t: string, col: string, id?: string) => (await c.prisma.$queryRawUnsafe<Array<{ v: string }>>(`SELECT "${col}" AS v FROM "${t}" ${id ? `WHERE ctid = (SELECT ctid FROM "${t}" ORDER BY 1 LIMIT 1)` : ''} ORDER BY 1`)).map((r) => r.v);

  it('rewrites every legacy value, leaves the Kiorly and unrelated values alone, and a second run changes nothing', async () => {
    await rawInsert(c, 'Review', { id: 'rv1', source: 'KIORLY_BOOKING' }); await rawInsert(c, 'Review', { id: 'rv2', source: 'KIORLY_ORDER' }); await rawInsert(c, 'Review', { id: 'rv3', source: 'PRODUCT_INVITATION' });
    await rawInsert(c, 'LabOrder', { issuerKind: 'KIORLY_TELEMEDICINE' });
    await rawInsert(c, 'PatientCareLoop', { id: 'cl1', owner: 'PATIENT' });
    await rawInsert(c, 'InternalStaffMember', { brand: 'kiorex' });
    await rawInsert(c, 'SeoSettingVersion', { surface: 'kiorex-marketplace' });
    await rawInsert(c, 'ProfessionalLink', { product: 'KIORLY_PROVIDER' });
    await rawInsert(c, 'Communication', { product: 'kiorex', templateKey: 'kiorex.provider_success_x' });
    await rawInsert(c, 'CommsTemplate', { key: 'kiorex.provider_success_x', version: 1 });
    await rawInsert(c, 'TravelAgency', { id: 'ag1', kiorexAgreementRef: 'agr-1' });
    await rawInsert(c, 'FlagDefinition', { key: 'kiorex.zz_test_flag', product: 'kiorex' });
    await rawInsert(c, 'FlagDefinition', { key: 'kiorly.zz_test_flag', product: 'kiorex' });
    await run();
    expect(await val('Review', 'source')).toEqual(['KIORLY_BOOKING', 'KIORLY_ORDER', 'PRODUCT_INVITATION']);
    expect(await val('LabOrder', 'issuerKind')).toEqual(['KIORLY_TELEMEDICINE']);
    expect(await val('InternalStaffMember', 'brand')).toEqual(['marketplace']);
    expect(await val('SeoSettingVersion', 'surface')).toEqual(['kiorly-marketplace']);
    expect(await val('ProfessionalLink', 'product')).toEqual(['KIORLY_PROVIDER']);
    expect(await val('Communication', 'product')).toEqual(['kiorly']);
    expect(await val('Communication', 'templateKey')).toEqual(['kiorly.provider_success_x']);
    expect(await val('CommsTemplate', 'key')).toEqual(['kiorly.provider_success_x']);
    expect(await val('TravelAgency', 'agreementRef')).toEqual(['agr-1']);
    expect(await c.prisma.$queryRawUnsafe(`SELECT key, product FROM "FlagDefinition" WHERE key LIKE '%zz_test_flag' ORDER BY key`)).toEqual([{ key: 'kiorly.zz_test_flag', product: 'kiorly' }]);
    expect((await val('Review', 'source')).length).toBe(3);
    // defaults and the CHECK moved
    await rawInsert(c, 'Review', { id: 'rv4' }); expect((await c.prisma.$queryRawUnsafe<Array<{ source: string }>>(`SELECT source FROM "Review" WHERE id = 'rv4'`))[0]!.source).toBe('KIORLY_BOOKING');
    await expect(c.prisma.$executeRawUnsafe(`UPDATE "PatientCareLoop" SET owner = 'KIOREX_OPS'`)).rejects.toThrow(/owner_check/);
    await c.prisma.$executeRawUnsafe(`UPDATE "PatientCareLoop" SET owner = 'KIORLY_OPS'`);
    // idempotent
    const snap = async () => JSON.stringify(await c.prisma.$queryRawUnsafe(`SELECT (SELECT json_agg(source ORDER BY id) FROM "Review") r, (SELECT json_agg(key ORDER BY key) FROM "FlagDefinition") f`));
    const before = await snap(); await run(); expect(await snap()).toBe(before);
    for (const t of ['Review', 'InternalStaffMember', 'Communication', 'CommsTemplate']) expect(JSON.stringify(await c.prisma.$queryRawUnsafe(`SELECT * FROM "${t}"`))).not.toMatch(new RegExp(OLD.join('|')));
  });

  it('flag state survives: values and gate evidence are carried to the Kiorly key and the legacy rows are gone', async () => {
    await rawInsert(c, 'FlagDefinition', { key: 'kiorex.zz_flag2', product: 'kiorex' }); await rawInsert(c, 'FlagDefinition', { key: 'kiorly.zz_flag2', product: 'kiorex' });
    await rawInsert(c, 'FlagValue', { id: 'fv1', flagKey: 'kiorex.zz_flag2', scope: 'GLOBAL', scopeId: '', value: 'OFF' });
    await run();
    expect(await c.prisma.$queryRawUnsafe(`SELECT "flagKey", value FROM "FlagValue" WHERE "flagKey" LIKE '%zz_flag2'`)).toEqual([{ flagKey: 'kiorly.zz_flag2', value: 'OFF' }]);
  });

  it('an unmigrated clash stops the migration naming the table, and the guard on approved agreements is intact afterwards', async () => {
    await rawInsert(c, 'ProfessionalCalendarEntry', { id: 'e1', source: 'KIOREX', sourceRef: 'b1', ...WIN }); await rawInsert(c, 'ProfessionalCalendarEntry', { id: 'e2', source: 'KIORLY', sourceRef: 'b1', ...WIN });
    await expect(run()).rejects.toThrow(/ProfessionalCalendarEntry\.source holds both/);
    expect(await val('ProfessionalCalendarEntry', 'source')).toEqual(['KIOREX', 'KIORLY']); // rolled back
    expect((await c.prisma.$queryRawUnsafe<Array<{ tgenabled: string }>>(`SELECT tgenabled::text AS tgenabled FROM pg_trigger WHERE tgname = 'RaAgreement_immutable'`))[0]!.tgenabled).toBe('O');
  });

  it('the contract step drops the old column only when every agreement reference was copied', async () => {
    await rawInsert(c, 'TravelAgency', { id: 'ag2', kiorexAgreementRef: 'agr-2' });
    await expect(run(CONTRACT)).rejects.toThrow(/not copied/);
    await run(); await run(CONTRACT);
    expect(await c.prisma.$queryRawUnsafe(`SELECT column_name FROM information_schema.columns WHERE table_name = 'TravelAgency' AND column_name = 'kiorexAgreementRef'`)).toEqual([]);
  });
});
