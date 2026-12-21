import { createCtx, TestCtx } from './harness';
import { staff, V1 } from './control-center-ao-helpers';
import { computeMigrationMappingsDigest } from '@kiorly/platform/ops/control-center-migration';

/**
 * FINAL-013 / CLOSE-001: marketplace durable structured seat assignment apply under a Passport-fetched MAPR.
 * Separate assignment tables only (ControlCenterSeatAssignment*). No IdP tables. LEGACY_BROAD unchanged.
 * Synthetic subjects only. Passport record comes from PASSPORT_MAPR_READER (fake in harness), never body.maprApproval.
 */
const APPLY = `${V1}/admin/internal/control-center/seat-assignments/apply`;
const LIST = `${V1}/admin/internal/control-center/seat-assignments`;
const APPROVAL_ID = 'MAPR-01JF0000000000000000000000';
const ISSUER = 'http://localhost:4400';

describe('CLOSE-001 MAPR seat assignment apply (HTTP + persistence)', () => {
  let c: TestCtx;
  const prevElevation = process.env.CONTROL_CENTER_ELEVATION_ENABLED;
  const prevLegacy = process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE;
  const prevKx = process.env.KX_ENV;

  beforeAll(async () => {
    c = await createCtx();
  });
  afterAll(async () => {
    if (prevElevation === undefined) delete process.env.CONTROL_CENTER_ELEVATION_ENABLED;
    else process.env.CONTROL_CENTER_ELEVATION_ENABLED = prevElevation;
    if (prevLegacy === undefined) delete process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE;
    else process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE = prevLegacy;
    if (prevKx === undefined) delete process.env.KX_ENV;
    else process.env.KX_ENV = prevKx;
    await c.close();
  });
  beforeEach(async () => {
    await c.reset();
    delete process.env.CONTROL_CENTER_ELEVATION_ENABLED;
    delete process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE;
    process.env.KX_ENV = 'test';
  });

  const mappingA = {
    passportSub: 'sub_org_a_holder',
    fromRoles: ['super_admin', 'ops_admin'],
    toRoles: ['platform_owner', 'ops_admin'],
  };
  const digestA = computeMigrationMappingsDigest([mappingA]);

  const seedPassportRecord = () => {
    c.passportMapr.seed({
      approvalId: APPROVAL_ID,
      migrationRequestId: 'MREQ-int',
      requestedBy: 'owner_requester',
      approvedBy: 'owner_approver',
      mappings: [mappingA],
      mappingsDigest: digestA,
      targetEnvironment: 'test',
      identityRealm: `passport:${ISSUER}`,
      policyVersion: 'cc-mig-approval-v1',
      approvalStatus: 'approved',
      executionStatus: 'executed',
      executedAt: '2026-12-14T09:00:00.000Z',
      executedBy: 'owner_requester',
    });
  };

  const applyBody = (overrides: Record<string, unknown> = {}) => ({
    approvalId: APPROVAL_ID,
    mappingsDigest: digestA,
    mappings: [mappingA],
    namedPlatformOwnerSubs: ['sub_org_a_holder'],
    ...overrides,
  });

  it('dry-run then apply under Passport-fetched MAPR; replays idempotently; org rows stay isolated', async () => {
    seedPassportRecord();
    const owner = await staff(c, 'owner_apply', ['platform_owner']);

    const dry = await c.http().post(APPLY).set(owner).send(applyBody({ dryRun: true }));
    expect([dry.status, dry.body.status, dry.body.legacyBroadUnchanged]).toEqual([200, 'DRY_RUN', true]);
    expect(dry.body.structuredAssignmentsDigest).toMatch(/^[0-9a-f]{64}$/);

    const applied = await c.http().post(APPLY).set(owner).send(applyBody({ structuredAssignmentsDigest: dry.body.structuredAssignmentsDigest }));
    expect([applied.status, applied.body.status, applied.body.legacyBroadUnchanged]).toEqual([200, 'APPLIED', true]);
    expect(applied.body.approvalId).toBe(APPROVAL_ID);
    expect(applied.body.assignments.length).toBeGreaterThanOrEqual(2);
    expect(applied.body.assignments.every((a: { passportSub: string }) => a.passportSub === 'sub_org_a_holder')).toBe(true);
    expect(applied.body.provenance?.source).toBe('passport');

    const runs = await c.prisma.controlCenterSeatAssignmentApplyRun.findMany();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.approvalId).toBe(APPROVAL_ID);
    expect(runs[0]!.deploymentEnv).toBe('test');
    expect(runs[0]!.structuredDigest).toBe(dry.body.structuredAssignmentsDigest);

    const seats = await c.prisma.controlCenterSeatAssignment.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { role: 'asc' },
    });
    expect(seats.map((s) => s.role).sort()).toEqual(['ops_admin', 'platform_owner']);
    expect(seats.every((s) => s.source === 'mapr_apply' && s.approvalId === APPROVAL_ID)).toBe(true);

    await c.prisma.controlCenterSeatAssignment.create({
      data: {
        id: 'kx_csa_orgb_fixture',
        passportSub: 'sub_org_b_holder',
        role: 'ops_admin',
        productScope: 'marketplace',
        countries: ['EG'],
        verticals: ['*'],
        organizations: ['org_b'],
        tenants: ['tenant_b'],
        resources: ['*'],
        permissions: [],
        status: 'ACTIVE',
        env: 'test',
        policyVersion: 'cc-mig-sec04-v1',
        approvalId: 'MAPR-01JF0000000000000000000001',
        mappingsDigest: 'b'.repeat(64),
        applyRunId: runs[0]!.id,
        source: 'mapr_apply',
      },
    });
    await c.prisma.controlCenterSeatAssignment.updateMany({
      where: { passportSub: 'sub_org_a_holder', status: 'ACTIVE' },
      data: { status: 'SUPERSEDED' },
    });
    await c.prisma.controlCenterSeatAssignment.create({
      data: {
        id: 'kx_csa_orga_fixture',
        passportSub: 'sub_org_a_holder',
        role: 'ops_admin',
        productScope: 'marketplace',
        countries: ['EG'],
        verticals: ['*'],
        organizations: ['org_a'],
        tenants: ['tenant_a'],
        resources: ['*'],
        permissions: [],
        status: 'ACTIVE',
        env: 'test',
        policyVersion: 'cc-mig-sec04-v1',
        approvalId: APPROVAL_ID,
        mappingsDigest: digestA,
        applyRunId: runs[0]!.id,
        source: 'mapr_apply',
      },
    });

    const listA = await c.http().get(`${LIST}?passportSub=sub_org_a_holder`).set(owner);
    expect(listA.status).toBe(200);
    expect(listA.body.assignments).toHaveLength(1);
    expect(listA.body.assignments[0]).toMatchObject({
      organizations: ['org_a'],
      tenants: ['tenant_a'],
      passportSub: 'sub_org_a_holder',
    });
    expect(listA.body.authority).toBe('PASSPORT');

    const listB = await c.http().get(`${LIST}?passportSub=sub_org_b_holder`).set(owner);
    expect(listB.status).toBe(200);
    expect(listB.body.assignments).toHaveLength(1);
    expect(listB.body.assignments[0]).toMatchObject({
      organizations: ['org_b'],
      tenants: ['tenant_b'],
    });

    const replay = await c.http().post(APPLY).set(owner).send(applyBody({ structuredAssignmentsDigest: dry.body.structuredAssignmentsDigest }));
    expect([replay.status, replay.body.status]).toEqual([200, 'ALREADY_APPLIED']);
    expect(await c.prisma.controlCenterSeatAssignmentApplyRun.count()).toBe(1);

    expect(process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE).toBeUndefined();
    expect(await c.prisma.auditLog.count({
      where: { action: 'internal.control_center_seat_assignment_applied', actor: 'owner_apply' },
    })).toBe(1);
  });

  it('elevation OFF refuses apply at the emergency gate; no rows written', async () => {
    seedPassportRecord();
    const owner = await staff(c, 'owner_frozen', ['platform_owner']);
    process.env.CONTROL_CENTER_ELEVATION_ENABLED = 'false';
    const r = await c.http().post(APPLY).set(owner).send(applyBody());
    expect([r.status, r.body.code, r.body.capability]).toEqual([403, 'FEATURE_DISABLED', 'elevation']);
    expect(await c.prisma.controlCenterSeatAssignmentApplyRun.count()).toBe(0);
    expect(await c.prisma.controlCenterSeatAssignment.count()).toBe(0);
  });

  it('refuses inline maprApproval (CLIENT_AUTHORITY_REJECTED); Passport seed required', async () => {
    const owner = await staff(c, 'owner_no_mapr', ['platform_owner']);
    const fabricated = {
      approvalId: APPROVAL_ID,
      status: 'approved',
      mappingsDigest: digestA,
      targetEnvironment: 'test',
      identityRealm: `passport:${ISSUER}`,
      policyVersion: 'cc-mig-approval-v1',
      approvalStatus: 'approved',
      executionStatus: 'executed',
    };
    const r = await c.http().post(APPLY).set(owner).send(applyBody({ maprApproval: fabricated }));
    expect([r.status, r.body.code]).toEqual([400, 'CLIENT_AUTHORITY_REJECTED']);
    expect(await c.prisma.controlCenterSeatAssignmentApplyRun.count()).toBe(0);

    seedPassportRecord();
    const noSeed = await c.http().post(APPLY).set(owner).send(applyBody());
    expect([noSeed.status, noSeed.body.code]).toEqual([400, 'STRUCTURED_DIGEST_REQUIRED']);
  });

  it('requires step-up MFA on apply', async () => {
    seedPassportRecord();
    const owner = await staff(c, 'owner_nostep', ['platform_owner'], { mfa: false });
    const r = await c.http().post(APPLY).set(owner).send(applyBody());
    expect([r.status, r.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);
  });
});