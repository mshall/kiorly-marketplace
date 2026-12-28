import { createPrismaClient } from '@kiorly/platform/prisma/client-factory';
import { markDemoRows } from '@kiorly/platform/common/demo-data';
import { resetDemoData } from '../prisma/demo/demo-reset';

/**
 * Q-535 / C10 S3f against a real private database: `seed-demo --reset` now removes the demo rows through the PLATFORM-owned
 * demo-data path (DemoMarker rows only, removeDemoRows in one transaction). The seed still marks what it creates; the reset
 * deletes exactly those rows (PatientProfile included) and never a real row, including a lookalike created after marking.
 */
const prisma = createPrismaClient() as any;
const DEMO_SUB = '01HZKXD0000000000000001001';
const AWS_DEMO_SUB = 'a1b2c3d4-aws-cognito-demo-sub';
const REAL_SUB = '01J9REALPATIENT000000000001';

async function seedDemoShapedRows() {
  // DEMO rows shaped like seed-demo writes them (local persona sub + an AWS-mapped Cognito sub passed in extraSubs).
  await prisma.patientProfile.create({ data: { sub: DEMO_SUB, phone: '+201000001001', nameEn: 'Demo Patient' } });
  await prisma.patientProfile.create({ data: { sub: AWS_DEMO_SUB, phone: '+201000001002', nameEn: 'Demo Patient (AWS sub)' } });
  await prisma.consentRecord.create({ data: { id: 'demo_cr_1001_1', sub: DEMO_SUB, purpose: 'REMINDERS', granted: true } });
  await prisma.dependant.create({ data: { id: 'demo_dep_1', guardianSub: DEMO_SUB, nameEn: 'Demo Child', dateOfBirth: new Date('2018-01-01'), relationship: 'son' } });
  await prisma.ledgerTx.create({ data: { id: 'demo_tx_1', idempotencyKey: 'demo:cap:1', kind: 'CAPTURE', entries: { create: [{ id: 'demo_le_1', account: 'a', debitMinor: 5 }, { id: 'demo_le_2', account: 'b', creditMinor: 5 }] } } });
  await prisma.flagGateEvidence.create({ data: { flagKey: 'kiorly.telemedicine', gateId: 'DEV-ONLY-NOT-A-REAL-GATE', approver: 'DEMO SEED', approvedOn: new Date(), documentUrl: 'x', recordedBy: 'DEMO_SEED' } });
  // REAL rows, including ones that LOOK like demo rows by id or content.
  await prisma.patientProfile.create({ data: { sub: REAL_SUB, phone: '+201199999999', nameEn: 'Real Patient' } });
  await prisma.consentRecord.create({ data: { id: 'real_cr_1', sub: REAL_SUB, purpose: 'REMINDERS', granted: true } });
  await prisma.dependant.create({ data: { id: 'real_dep_1', guardianSub: REAL_SUB, nameEn: 'Real Child', dateOfBirth: new Date('2019-01-01'), relationship: 'daughter' } });
  await prisma.ledgerTx.create({ data: { id: 'real_tx_1', idempotencyKey: 'real:cap:1', kind: 'CAPTURE', entries: { create: [{ id: 'real_le_1', account: 'a', debitMinor: 9 }, { id: 'real_le_2', account: 'b', creditMinor: 9 }] } } });
  await prisma.flagGateEvidence.create({ data: { flagKey: 'kiorly.telemedicine', gateId: 'GOV-2027-01', approver: 'A Human', approvedOn: new Date(), documentUrl: 'y', recordedBy: 'human' } });
}

const cleanup = () => prisma.$executeRawUnsafe(`TRUNCATE "DemoMarker", "LedgerEntry", "LedgerTx", "Dependant", "PatientProfile", "FlagGateEvidence", "ConsentRecord" CASCADE`);

describe('Q-535 demo reset through the PLATFORM demo-data path (private database)', () => {
  beforeAll(async () => { await cleanup(); await seedDemoShapedRows(); });
  afterAll(async () => { await cleanup(); await prisma.$disconnect(); });

  it('the seed marks what it created, for local and AWS-mapped subs, and deletes nothing while marking', async () => {
    const marked = await markDemoRows(prisma, { extraSubs: [AWS_DEMO_SUB] });
    expect(marked).toMatchObject({ PatientProfile: 2, Dependant: 1, LedgerTx: 1, FlagGateEvidence: 1 });
    expect(await prisma.patientProfile.count({ where: { sub: { in: [DEMO_SUB, AWS_DEMO_SUB, REAL_SUB] } } })).toBe(3);
    expect(await prisma.demoMarker.count()).toBe(5); // 2 PatientProfile + Dependant + LedgerTx + FlagGateEvidence
  });

  it('a real-looking row created AFTER marking is not marked and must survive the reset', async () => {
    await prisma.dependant.create({ data: { id: 'demo_dep_created_later_by_real_user', guardianSub: REAL_SUB, nameEn: 'Lookalike', dateOfBirth: new Date('2020-01-01'), relationship: 'son' } });
    expect(await prisma.demoMarker.findMany({ where: { rowId: { contains: 'real' } } })).toEqual([]);
  });

  it('--reset removes exactly the marked demo rows (both demo PatientProfile rows) and every real row survives', async () => {
    const done = await resetDemoData(prisma);
    expect(done).toMatchObject({ PatientProfile: 2, Dependant: 1, LedgerTx: 1, LedgerEntry: 2, FlagGateEvidence: 1 });
    expect(await prisma.patientProfile.findMany({ select: { sub: true } })).toEqual([{ sub: REAL_SUB }]);
    // the append-only consent audit is never touched: demo and real consent rows both remain
    expect((await prisma.consentRecord.findMany()).map((r: any) => r.id).sort()).toEqual(['demo_cr_1001_1', 'real_cr_1']);
    // marked demo dependant gone; both the real dependant and the lookalike created after marking remain
    expect((await prisma.dependant.findMany()).map((r: any) => r.id).sort()).toEqual(['demo_dep_created_later_by_real_user', 'real_dep_1']);
    expect((await prisma.ledgerTx.findMany()).map((r: any) => r.id)).toEqual(['real_tx_1']);
    expect((await prisma.ledgerEntry.findMany()).map((r: any) => r.id).sort()).toEqual(['real_le_1', 'real_le_2']);
    expect((await prisma.flagGateEvidence.findMany()).map((r: any) => r.gateId)).toEqual(['GOV-2027-01']);
    expect(await prisma.demoMarker.count()).toBe(0);
  });

  it('a second reset is idempotent: nothing marked, nothing deleted', async () => {
    expect(await resetDemoData(prisma)).toEqual({});
    expect((await prisma.patientProfile.findMany({ select: { sub: true } })).map((r: any) => r.sub)).toEqual([REAL_SUB]);
  });
});
