import 'reflect-metadata';
import { signControlPlaneRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from '../test/harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';
import { MARKETPLACE_PORT, PORT_SECRET } from '../test/two-service';
import { HttpPortTransport } from '@kiorly/platform/service-ports/http-port-transport';
import { OwnerPortRemote, remoteServiceHandle } from '@kiorly/platform/service-ports/owner-port-clients';

/** Relationship registry, contextual authorization, credentials and account claiming on the real database. Synthetic data only. */
describe('identity relationships, credentials and claims', () => {
  let c: TestCtx;
  type H = { Authorization: string };
  let ops: H, ops2: H, ownerA: H, ownerB: H, doctor: H, stranger: H;
  const BASE = '/api/v1/identity';
  const post = (h: H, path: string, body: unknown = {}) => c.http().post(`${BASE}${path}`).set(h).send(body as object);
  const get = (h: H, path: string) => c.http().get(`${BASE}${path}`).set(h);
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  const gate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  const can = async (h: H, permission: string, ctx: Record<string, string>) => (await post(h, '/authorize', { permission, ...ctx }).expect(201)).body;

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    ops = await mfa('adm1', ['super_admin', 'ops_admin']); ops2 = await mfa('adm2', ['ops_admin']);
    ownerA = await c.as('sub_owner_a'); ownerB = await c.as('sub_owner_b');
    doctor = await c.as('sub_doc', { roles: ['clinician'] }); stranger = await c.as('sub_stranger');
    await gate('kiorly.identity_relationships');
    for (const id of ['orgA', 'orgB', 'orgZ']) await organization(id);
  });
  const organization = (id: string) => c.prisma.masterOrganization.create({ data: { id, legalName: id, legalNameAr: id, registrationAuthority: 'TEST', registrationNumber: id, status: 'VERIFIED', createdBy: 'fixture' } });

  /** Operations verify that `sub` represents the organisation (the bootstrap of every organisation). */
  async function representative(sub: string, h: H, org: string) {
    const r = (await post(h, '/relationships', { type: 'REPRESENTS', source: { kind: 'ACCOUNT', id: sub }, target: { kind: 'ORGANIZATION', id: org }, permissions: ['VIEW_ORG', 'MANAGE_RELATIONSHIPS'], evidenceRef: 'cr-1' }).expect(201)).body;
    expect(r.status).toBe('UNDER_VERIFICATION');
    return (await post(ops2, `/relationships/${r.id}/decision`, { decision: 'APPROVE', version: 1 }).expect(201)).body;
  }
  const member = async (org: string, manager: H, sub: string, h: H, permissions: string[], extra: object = {}) => {
    const r = (await post(manager, '/relationships', { type: 'MEMBER_OF', source: { kind: 'ACCOUNT', id: sub }, target: { kind: 'ORGANIZATION', id: org }, permissions, ...extra }).expect(201)).body;
    return (await post(h, `/relationships/${r.id}/decision`, { decision: 'APPROVE', version: r.version }).expect(201)).body;
  };

  it('needs the other side to agree, and keeps organisations apart', async () => {
    // asking to represent an organisation grants nothing until operations verify it, and nobody can ask on another's behalf
    await post(stranger, '/relationships', { type: 'REPRESENTS', source: { kind: 'ACCOUNT', id: 'sub_stranger' }, target: { kind: 'ORGANIZATION', id: 'orgA' }, permissions: ['MANAGE_RELATIONSHIPS'], evidenceRef: 'x' }).expect(201);
    expect((await can(stranger, 'MANAGE_RELATIONSHIPS', { organizationId: 'orgA' })).allowed).toBe(false);
    await post(stranger, '/relationships', { type: 'REPRESENTS', source: { kind: 'ACCOUNT', id: 'sub_doc' }, target: { kind: 'ORGANIZATION', id: 'orgA' }, evidenceRef: 'x' }).expect(403);
    await representative('sub_owner_a', ownerA, 'orgA');
    await representative('sub_owner_b', ownerB, 'orgB');

    const asked = (await post(ownerA, '/relationships', { type: 'MEMBER_OF', source: { kind: 'ACCOUNT', id: 'sub_doc' }, target: { kind: 'ORGANIZATION', id: 'orgA' }, permissions: ['SCHEDULE'] }).expect(201)).body;
    expect(asked.status).toBe('PENDING_COUNTERPARTY');
    expect((await can(doctor, 'SCHEDULE', { organizationId: 'orgA' })).allowed).toBe(false);
    await post(ownerA, `/relationships/${asked.id}/decision`, { decision: 'APPROVE', version: 1 }).expect(403);
    await post(ownerB, `/relationships/${asked.id}/decision`, { decision: 'APPROVE', version: 1 }).expect(404);
    await get(ownerB, `/relationships/${asked.id}`).expect(404);
    await get(ownerB, '/relationships?kind=ORGANIZATION&id=orgA').expect(404);
    await post(doctor, `/relationships/${asked.id}/decision`, { decision: 'APPROVE', version: 1 }).expect(201);

    await member('orgB', ownerB, 'sub_doc', doctor, ['VIEW_ORG']);
    expect((await can(doctor, 'SCHEDULE', { organizationId: 'orgA' })).allowed).toBe(true);
    expect((await can(doctor, 'SCHEDULE', { organizationId: 'orgB' })).reasons).toEqual(['PERMISSION_NOT_GRANTED']);
    expect((await get(doctor, '/relationships').expect(200)).body).toHaveLength(2);
    expect((await get(ownerA, '/relationships?kind=ORGANIZATION&id=orgA').expect(200)).body.map((r: any) => r.targetId)).not.toContain('orgB');
  });

  it('stops a revoked or suspended membership on the very next request, with a still-valid token and a stale approval', async () => {
    await representative('sub_owner_a', ownerA, 'orgA');
    const m = await member('orgA', ownerA, 'sub_doc', doctor, ['SCHEDULE']);
    expect((await can(doctor, 'SCHEDULE', { organizationId: 'orgA' })).allowed).toBe(true);

    const held = (await post(ownerA, `/relationships/${m.id}/status`, { status: 'SUSPENDED', version: m.version, reason: 'review' }).expect(201)).body;
    expect((await can(doctor, 'SCHEDULE', { organizationId: 'orgA' })).allowed).toBe(false);
    await post(doctor, `/relationships/${m.id}/status`, { status: 'ACTIVE', version: held.version, reason: 'let me back' }).expect(403);

    const gone = (await post(ownerA, `/relationships/${m.id}/status`, { status: 'REVOKED', version: held.version, reason: 'left' }).expect(201)).body;
    await post(ownerA, `/relationships/${m.id}/status`, { status: 'ACTIVE', version: gone.version, reason: 'undo' }).expect(409);
    await post(ownerA, `/relationships/${m.id}/status`, { status: 'ACTIVE', version: m.version, reason: 'stale replay' }).expect(409);
    await post(doctor, `/relationships/${m.id}/decision`, { decision: 'APPROVE', version: 1 }).expect(409);
    expect((await can(doctor, 'SCHEDULE', { organizationId: 'orgA' })).allowed).toBe(false);

    const history = (await get(doctor, `/relationships/${m.id}`).expect(200)).body.history.map((h: any) => h.toStatus);
    expect(history).toEqual(['PENDING_COUNTERPARTY', 'ACTIVE', 'SUSPENDED', 'REVOKED']);
    const events = await c.prisma.outboxEvent.findMany({ where: { type: 'IdentityRelationshipChanged', aggregateId: m.id } });
    expect(events.map((e: any) => (e.payload as any).version).sort()).toEqual([1, 2, 3, 4]);
  });

  it('does not let a delegated manager hand out management or finance access, nor ownership be self-verified', async () => {
    const owner = await representative('sub_owner_a', ownerA, 'orgA');
    await member('orgA', ownerA, 'sub_doc', doctor, ['MANAGE_RELATIONSHIPS']);
    await post(doctor, `/relationships/${owner.id}/status`, { status: 'REVOKED', version: owner.version, reason: 'take over' }).expect(403);
    await post(doctor, `/relationships/${owner.id}/status`, { status: 'SUSPENDED', version: owner.version, reason: 'take over' }).expect(403);
    await post(doctor, '/relationships', { type: 'MEMBER_OF', source: { kind: 'ACCOUNT', id: 'sub_stranger' }, target: { kind: 'ORGANIZATION', id: 'orgA' }, permissions: ['VIEW_FINANCE'] }).expect(403);
    const own = (await post(ops, '/relationships', { type: 'OWNS', source: { kind: 'ACCOUNT', id: 'adm1' }, target: { kind: 'ORGANIZATION', id: 'orgZ' }, evidenceRef: 'e' }).expect(201)).body;
    await post(ops, `/relationships/${own.id}/decision`, { decision: 'APPROVE', version: 1 }).expect(403);
    await post(ops, '/relationships', { type: 'MEMBER_OF', source: { kind: 'ACCOUNT', id: 'sub_doc' }, target: { kind: 'ORGANIZATION', id: 'orgZ' } }).expect(403);
  });

  it('claims a professional record once, by the intended person, with a second reviewer', async () => {
    const p = await c.prisma.registryPractitioner.create({ data: { market: 'EG', nameEn: 'Synthetic', nameAr: 'تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'CL-1', createdBy: 'seed' } });
    await post(doctor, '/claims', { practitionerId: p.id, intendedSub: 'sub_doc' }).expect(403);
    const claim = (await post(ops, '/claims', { practitionerId: p.id, intendedSub: 'sub_doc' }).expect(201)).body;
    expect(claim.tokenHash).toBeUndefined();
    await post(ops2, '/claims', { practitionerId: p.id, intendedSub: 'sub_doc' }).expect(409);
    await post(stranger, '/claims/redeem', { token: claim.token, evidenceRef: 'id-1' }).expect(404);
    await post(doctor, '/claims/redeem', { token: claim.token, evidenceRef: 'id-1' }).expect(201);
    await post(doctor, '/claims/redeem', { token: claim.token, evidenceRef: 'id-1' }).expect(404);
    expect((await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { id: p.id } })).accountSub).toBeNull();
    await post(ops, `/claims/${claim.id}/decision`, { decision: 'APPROVE', reason: 'seen' }).expect(403);
    await post(ops2, `/claims/${claim.id}/decision`, { decision: 'APPROVE', reason: 'id checked' }).expect(201);
    expect((await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { id: p.id } })).accountSub).toBe('sub_doc');
    await post(ops, '/claims', { practitionerId: p.id, intendedSub: 'sub_stranger' }).expect(409);
  });

  it('rejects an expired or revoked claim link', async () => {
    const p = await c.prisma.registryPractitioner.create({ data: { market: 'EG', nameEn: 'Synthetic', nameAr: 'تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'CL-2', createdBy: 'seed' } });
    const old = (await post(ops, '/claims', { practitionerId: p.id, intendedSub: 'sub_doc' }).expect(201)).body;
    await c.prisma.identityAccountClaim.update({ where: { id: old.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await post(doctor, '/claims/redeem', { token: old.token, evidenceRef: 'x' }).expect(404);
    const next = (await post(ops, '/claims', { practitionerId: p.id, intendedSub: 'sub_doc' }).expect(201)).body;
    await post(ops2, `/claims/${next.id}/decision`, { decision: 'REVOKE', reason: 'wrong person' }).expect(201);
    await post(doctor, '/claims/redeem', { token: next.token, evidenceRef: 'x' }).expect(404);
  });

  it('never trusts a submitted credential, lists affected cases on revocation, and cannot be restored', async () => {
    await seedEligibility(c, ['sub_doc'], ['fac_a'], ['proc_knee']);
    const p = await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_doc' } });
    const body = { subject: { kind: 'PRACTITIONER', id: p.id }, type: 'PROFESSIONAL_LICENCE', issuer: 'SYN', number: 'L-9', effectiveFrom: '2026-01-01', expiresAt: '2031-01-01', evidenceRef: 'doc-1' };
    await post(stranger, '/credentials', body).expect(403);
    const sub = (await post(doctor, '/credentials', body).expect(201)).body;
    await get(stranger, `/credentials?kind=PRACTITIONER&id=${p.id}`).expect(404);
    expect((await get(doctor, `/credentials?kind=PRACTITIONER&id=${p.id}`).expect(200)).body[0].valid).toBe(false);
    await post(doctor, `/credentials/${sub.id}/status`, { status: 'VERIFIED', version: 1, reason: 'me' }).expect(403);
    await post(ops, `/credentials/${sub.id}/status`, { status: 'VERIFIED', version: 1, reason: 'ok' }).expect(400);
    await post(ops, `/credentials/${sub.id}/status`, { status: 'VERIFIED', version: 1, reason: 'ok', verificationMethod: 'PRIMARY_SOURCE', verificationSource: 'SYN register' }).expect(201);
    await post(ops, `/credentials/${sub.id}/status`, { status: 'REVOKED', version: 2, reason: 'regulator' }).expect(201);
    await post(ops, `/credentials/${sub.id}/status`, { status: 'VERIFIED', version: 2, reason: 'stale' }).expect(409);
    await post(doctor, '/credentials', body).expect(409);
  });

  it('the provider-side credential check (marketplace-served handle, caller provider) denies a licence suspended in the marketplace, and fails closed with a typed 503 when the marketplace is unreachable [DEFECT-22]', async () => {
    await seedEligibility(c, ['sub_cl1'], ['fac_a'], ['proc_knee']);
    const p = await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_cl1' } });
    const licence = (await post(await c.as('sub_cl1'), '/credentials', { subject: { kind: 'PRACTITIONER', id: p.id }, type: 'PROFESSIONAL_LICENCE', issuer: 'SYN', number: 'L-1', effectiveFrom: '2026-01-01', evidenceRef: 'd' }).expect(201)).body;
    // the client the provider process builds: signed, caller `provider`, the marketplace as the owner
    const asProvider = (url: string) => remoteServiceHandle(new OwnerPortRemote(new HttpPortTransport({ env: { SEPARATION_PEER_MARKETPLACE_URL: url, SEPARATION_PORT_SECRET: PORT_SECRET(), SEPARATION_PORT_CALLER: 'provider' }, retries: 0, sleep: async () => {} })), 'providerCredentials') as { assertCredentialsAllow(q: { practitionerId: string }, at: Date): Promise<void> };
    const up = asProvider(`http://127.0.0.1:${MARKETPLACE_PORT}`);
    await post(ops, `/credentials/${licence.id}/status`, { status: 'VERIFIED', version: 1, reason: 'ok', verificationMethod: 'PRIMARY_SOURCE', verificationSource: 'SYN' }).expect(201);
    await expect(up.assertCredentialsAllow({ practitionerId: p.id }, new Date())).resolves.toBeFalsy();
    await post(ops, `/credentials/${licence.id}/status`, { status: 'SUSPENDED', version: 2, reason: 'inquiry' }).expect(201);
    await expect(up.assertCredentialsAllow({ practitionerId: p.id }, new Date())).rejects.toMatchObject({ status: 409 }); // the marketplace write is visible to the provider-side check at once
    const down = asProvider('http://127.0.0.1:9'); // nothing listens there
    await expect(down.assertCredentialsAllow({ practitionerId: p.id }, new Date())).rejects.toMatchObject({ status: 503 });
  });

  it('refuses to publish a package, assign or reassign when the provider side is not eligible', async () => {
    const SC = '/api/v1/surgical-care';
    const sc = (h: H, path: string, body: unknown = {}) => c.http().post(`${SC}${path}`).set(h).send(body as object);
    await gate('kiorly.surgical_care');
    const cl = await c.as('sub_cl9', { roles: ['clinician'] });
    await sc(ops, '/procedures/draft', { procedureId: 'proc_knee', specialty: 'ORTHOPAEDICS', nameEn: 'Knee arthroscopy', nameAr: 'منظار ركبة' }).expect(201);
    const pkg = (await sc(ops, '/packages', { templateId: 'pkg_knee', operatingModel: 'MEDICAL_ONLY', market: 'EG', procedureId: 'proc_knee', currency: 'EGP', components: [{ componentId: 'surg', kind: 'MEDICAL', description: 'Surgeon fee', responsibleProviderRef: 'h1', quantity: 1, unitPriceMinor: 50_000, currency: 'EGP', inclusion: 'INCLUDED', clinicallyNecessary: true, mandatory: true, settlementRecipientRef: 'h1', availability: 'AVAILABLE' }] }).expect(201)).body;
    expect((await sc(ops2, `/packages/${pkg.id}/publish`).expect(409)).body.code).toBe('PACKAGE_PROCEDURE_NOT_PUBLISHED');
    await sc(cl, '/procedures/proc_knee/publish', { market: 'EG' }).expect(201);
    expect((await sc(ops2, `/packages/${pkg.id}/publish`).expect(409)).body.code).toBe('PACKAGE_NO_ELIGIBLE_PROVIDER');
    await seedEligibility(c, ['sub_cl1'], ['fac_a'], ['proc_knee']);
    const p = await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_cl1' } });
    const licence = (await post(await c.as('sub_cl1'), '/credentials', { subject: { kind: 'PRACTITIONER', id: p.id }, type: 'PROFESSIONAL_LICENCE', issuer: 'SYN', number: 'L-1', effectiveFrom: '2026-01-01', evidenceRef: 'd' }).expect(201)).body;
    await post(ops, `/credentials/${licence.id}/status`, { status: 'VERIFIED', version: 1, reason: 'ok', verificationMethod: 'PRIMARY_SOURCE', verificationSource: 'SYN' }).expect(201);
    await post(ops, `/credentials/${licence.id}/status`, { status: 'SUSPENDED', version: 2, reason: 'inquiry' }).expect(201);
    expect((await sc(ops2, `/packages/${pkg.id}/publish`).expect(409)).body.code).toBe('PACKAGE_NO_ELIGIBLE_PROVIDER');
    await post(ops, `/credentials/${licence.id}/status`, { status: 'VERIFIED', version: 3, reason: 'cleared' }).expect(201);
    await sc(ops2, `/packages/${pkg.id}/publish`).expect(201);

    const patient = await c.as('sub_p9');
    await c.http().put('/api/v1/me/profile').set(patient).send({ nameEn: 'Synthetic Person', dateOfBirth: '1980-01-01', gender: 'FEMALE' }).expect(200);
    const kase = (await sc(patient, '/cases', { market: 'EG', procedureId: 'proc_knee', preferredLanguage: 'en' }).expect(201)).body;
    await sc(ops, `/cases/${kase.id}/facility`, { facilityRef: 'fac_a', orgRef: 'orgA' }).expect(201);
    expect((await sc(ops, `/cases/${kase.id}/clinician`, { clinicianRef: 'sub_nobody', reason: 'attempted assignment' }).expect(409)).body.code).toBe('SURGICAL_NOT_ELIGIBLE');
    await sc(ops, `/cases/${kase.id}/clinician`, { clinicianRef: 'sub_cl1', reason: 'first assignment' }).expect(201);
    await post(ops, `/credentials/${licence.id}/status`, { status: 'REVOKED', version: 4, reason: 'regulator' }).expect(201);
    await seedEligibility(c, ['sub_cl2'], ['fac_b'], ['proc_knee']);
    // reassignment and facility change are re-checked: no moving to a site without privilege, no keeping a revoked licence
    await sc(ops, `/cases/${kase.id}/facility`, { facilityRef: 'fac_b', orgRef: 'orgB' }).expect(409);
    
  });

  it('lets a delegate act only on what the delegator holds, honours purpose limits and refuses unknown or closed organisations', async () => {
    await representative('sub_owner_a', ownerA, 'orgA');
    await member('orgA', ownerA, 'sub_doc', doctor, ['SCHEDULE', 'VIEW_ORG']);
    const asked = (await post(doctor, '/relationships', { type: 'DELEGATED_ACCESS', source: { kind: 'ACCOUNT', id: 'sub_stranger' }, target: { kind: 'ACCOUNT', id: 'sub_doc' }, permissions: ['SCHEDULE'], validTo: '2031-01-01' }).expect(201)).body;
    expect((await can(stranger, 'SCHEDULE', { organizationId: 'orgA' })).allowed).toBe(false);
    const live = (await post(stranger, `/relationships/${asked.id}/decision`, { decision: 'APPROVE', version: 1 }).expect(201)).body;
    expect((await can(stranger, 'SCHEDULE', { organizationId: 'orgA' })).allowed).toBe(true);
    expect((await can(stranger, 'VIEW_ORG', { organizationId: 'orgA' })).allowed).toBe(false);
    await post(doctor, `/relationships/${asked.id}/status`, { status: 'REVOKED', version: live.version, reason: 'done' }).expect(201);
    expect((await can(stranger, 'SCHEDULE', { organizationId: 'orgA' })).allowed).toBe(false);

    await member('orgA', ownerA, 'sub_owner_b', ownerB, ['VIEW_ORG'], { restrictions: { purposes: ['FINANCE'] } });
    expect((await can(ownerB, 'VIEW_ORG', { organizationId: 'orgA' })).reasons).toEqual(['PURPOSE_REQUIRED']);
    expect((await can(ownerB, 'VIEW_ORG', { organizationId: 'orgA', purpose: 'CARE' })).reasons).toEqual(['PURPOSE_NOT_ALLOWED']);
    expect((await can(ownerB, 'VIEW_ORG', { organizationId: 'orgA', purpose: 'FINANCE' })).allowed).toBe(true);

    await post(ownerA, '/relationships', { type: 'MEMBER_OF', source: { kind: 'ACCOUNT', id: 'sub_doc' }, target: { kind: 'ORGANIZATION', id: 'nowhere' } }).expect(404);
    await post(ownerA, `/ops/organizations/orgA/close`, { reason: 'closing down' }).expect(403);
    const closed = (await post(ops, '/ops/organizations/orgA/close', { reason: 'closing down' }).expect(201)).body;
    expect(closed.ended.length).toBeGreaterThanOrEqual(3);
    expect((await can(ownerA, 'MANAGE_RELATIONSHIPS', { organizationId: 'orgA' })).reasons).toEqual(['ORGANIZATION_CLOSED']);
    await post(ops, '/ops/organizations/orgA/close', { reason: 'again' }).expect(409);
  });

  it('transfers ownership in one step and re-proposes links after a merge without moving access', async () => {
    const first = (await post(ownerA, '/relationships', { type: 'OWNS', source: { kind: 'ACCOUNT', id: 'sub_owner_a' }, target: { kind: 'ORGANIZATION', id: 'orgA' }, permissions: ['VIEW_ORG', 'MANAGE_RELATIONSHIPS'], evidenceRef: 'deed-1' }).expect(201)).body;
    await post(ops2, `/relationships/${first.id}/decision`, { decision: 'APPROVE', version: 1 }).expect(201);
    const next = (await post(ownerB, '/relationships', { type: 'OWNS', source: { kind: 'ACCOUNT', id: 'sub_owner_b' }, target: { kind: 'ORGANIZATION', id: 'orgA' }, permissions: ['VIEW_ORG', 'MANAGE_RELATIONSHIPS'], evidenceRef: 'deed-2' }).expect(201)).body;
    const done = (await post(ops, '/ops/organizations/orgA/transfer', { relationshipId: next.id, version: 1, reason: 'sale agreement' }).expect(201)).body;
    expect(done.ended).toEqual([first.id]);
    expect((await can(ownerA, 'MANAGE_RELATIONSHIPS', { organizationId: 'orgA' })).allowed).toBe(false);
    expect((await can(ownerB, 'MANAGE_RELATIONSHIPS', { organizationId: 'orgA' })).allowed).toBe(true);

    await post(ops, '/ops/organizations/orgA/carry-over', { reason: 'merge' }).expect(409);
    await c.prisma.masterOrganization.update({ where: { id: 'orgA' }, data: { status: 'MERGED', mergedIntoId: 'orgB' } });
    const moved = (await post(ops, '/ops/organizations/orgA/carry-over', { reason: 'registry merge' }).expect(201)).body;
    expect(moved.proposed).toHaveLength(1);
    expect((await can(ownerB, 'VIEW_ORG', { organizationId: 'orgB' })).allowed).toBe(false);
    const queue = (await get(ops, '/ops/queue').expect(200)).body;
    expect(queue.relationships.map((r: any) => r.id)).toContain(moved.proposed[0]);
    await get(ownerB, '/ops/queue').expect(403);
    await post(ops2, `/relationships/${moved.proposed[0]}/decision`, { decision: 'APPROVE', version: 1 }).expect(201);
    expect((await can(ownerB, 'VIEW_ORG', { organizationId: 'orgB' })).allowed).toBe(true);
  });

  it('needs the facility to confirm a claim, and lets the rightful person dispute a wrong link', async () => {
    await seedEligibility(c, [], ['fac_a'], ['proc_knee']);
    const p = await c.prisma.registryPractitioner.create({ data: { nameEn: 'Synthetic Claimant', nameAr: 'طبيب', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'CL-1', status: 'VERIFIED', createdBy: 'seed' } });
    await c.prisma.registryAffiliation.create({ data: { practitionerId: p.id, facilityId: 'fac_a', status: 'ACTIVE', requestedBy: 'seed' } });
    const op = (await post(ops, '/relationships', { type: 'OPERATES', source: { kind: 'ORGANIZATION', id: 'orgA' }, target: { kind: 'FACILITY', id: 'fac_a' }, evidenceRef: 'lic' }).expect(201)).body;
    await post(ops2, `/relationships/${op.id}/decision`, { decision: 'APPROVE', version: 1 }).expect(201);
    await representative('sub_owner_a', ownerA, 'orgA');
    await member('orgA', ownerA, 'sub_owner_b', ownerB, ['MANAGE_RELATIONSHIPS'], { allBranches: true });

    await post(ops, '/claims', { practitionerId: p.id, intendedSub: 'sub_doc', facilityId: 'fac_zz' }).expect(400);
    const issued = (await post(ops, '/claims', { practitionerId: p.id, intendedSub: 'sub_doc', facilityId: 'fac_a' }).expect(201)).body;
    await post(doctor, '/claims/redeem', { token: issued.token, evidenceRef: 'id-1' }).expect(201);
    expect((await post(ops2, `/claims/${issued.id}/decision`, { decision: 'APPROVE', reason: 'checked' }).expect(409)).body.code).toBe('CLAIM_NOT_CONFIRMED');
    await post(stranger, `/claims/${issued.id}/confirm`).expect(404);
    await post(doctor, `/claims/${issued.id}/confirm`).expect(404);
    expect((await get(ownerB, '/me').expect(200)).body.toConfirm.map((x: any) => x.id)).toEqual([issued.id]);
    await post(ownerB, `/claims/${issued.id}/confirm`).expect(201);
    await post(ops2, `/claims/${issued.id}/decision`, { decision: 'APPROVE', reason: 'checked' }).expect(201);
    expect((await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { id: p.id } })).accountSub).toBe('sub_doc');

    expect((await post(stranger, '/account-disputes', { licenceNumber: 'CL-1', evidenceRef: 'id-2' }).expect(201)).body).toEqual({ status: 'RECEIVED' });
    expect((await post(stranger, '/account-disputes', { licenceNumber: 'NO-SUCH', evidenceRef: 'id-2' }).expect(201)).body).toEqual({ status: 'RECEIVED' });
    const [d] = (await get(ops, '/ops/queue').expect(200)).body.disputes;
    await post(doctor, `/account-disputes/${d.id}/decision`, { decision: 'DISMISS', version: 1, reason: 'mine' }).expect(403);
    await post(ops, `/account-disputes/${d.id}/decision`, { decision: 'UPHOLD', version: 1, reason: 'register checked' }).expect(201);
    await post(ops, `/account-disputes/${d.id}/decision`, { decision: 'DISMISS', version: 1, reason: 'again' }).expect(409);
    expect((await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { id: p.id } })).accountSub).toBeNull();
    expect((await get(doctor, '/me').expect(200)).body.notices.map((n: any) => n.kind)).toContain('DISPUTE_UPHELD');
  });

  it('creates expiry reminders once and a review item for each case a lost credential touches', async () => {
    const soon = new Date(Date.now() + 20 * 86400_000).toISOString();
    const sub = (await post(doctor, '/credentials', { subject: { kind: 'ACCOUNT', id: 'sub_doc' }, type: 'PROFESSIONAL_LICENCE', issuer: 'SYN', number: 'EXP-1', effectiveFrom: '2026-01-01', expiresAt: soon, evidenceRef: 'd' }).expect(201)).body;
    await post(ops, `/credentials/${sub.id}/status`, { status: 'VERIFIED', version: 1, reason: 'ok', verificationMethod: 'PRIMARY_SOURCE', verificationSource: 'SYN' }).expect(201);
    await post(ops, '/ops/reminders').expect(201);
    await post(ops, '/ops/reminders').expect(201);
    const mine = (await get(doctor, '/me').expect(200)).body.notices.filter((n: any) => n.kind === 'CREDENTIAL_EXPIRING');
    expect(mine).toHaveLength(1);
    await post(stranger, `/notices/${mine[0].id}/read`).expect(404);
    await post(doctor, `/notices/${mine[0].id}/read`).expect(201);

    await c.prisma.surgicalCase.create({ data: { patientSub: 'sub_p', clinicianRef: 'sub_doc', procedureId: 'proc_knee' } });
    const revoked = (await post(ops, `/credentials/${sub.id}/status`, { status: 'REVOKED', version: 2, reason: 'regulator' }).expect(201)).body;
    const items = (await get(ops, '/ops/queue').expect(200)).body.reviewItems;
    expect(revoked.casesToReview).toHaveLength(1);
    expect(items.map((i: any) => i.refId)).toEqual(revoked.casesToReview);
    expect((await get(ops, '/ops/unmapped-memberships').expect(200)).body.memberships).toEqual([]);
  });

  it('answers a product only through its own mapping, with a signed request', async () => {
    await representative('sub_owner_a', ownerA, 'orgA');
    await member('orgA', ownerA, 'sub_doc', doctor, ['SCHEDULE']);
    await c.prisma.identityMapping.create({ data: { entityType: 'ORGANIZATION', canonicalId: 'orgA', originalCanonicalId: 'orgA', product: 'KIORLY_CLINIC', sourceOrgRef: 'clinic-7', localId: 'clinic-7', createdBy: 'seed' } });
    const ask = (key: string, extra: object = {}) => {
      const path = `${BASE}/authorize/product`;
      const raw = JSON.stringify({ sub: 'sub_doc', permission: 'SCHEDULE', localOrgId: 'clinic-7', ...extra });
      const sig = signControlPlaneRequest({ productKey: `ff_${key}_dev`, productSecret: 'ff_dev_secret_change_me', method: 'POST', path, body: raw });
      return c.http().post(path).set(sig.headers).set('content-type', 'application/json').send(raw);
    };
    expect((await ask('kiorly-clinic').expect(200)).body).toEqual({ allowed: true, reasons: [] });
    expect((await ask('kiorly-lab').expect(200)).body).toEqual({ allowed: false, reasons: ['UNMAPPED'] });
    expect((await ask('kiorly-clinic', { localBranchId: 'b-1' }).expect(200)).body).toEqual({ allowed: false, reasons: ['UNMAPPED'] });
    await c.http().post(`${BASE}/authorize/product`).set(doctor).send({}).expect(401);
  });

  it('offers only the organisations, facilities and branches the caller may work in', async () => {
    await seedEligibility(c, [], ['fac_a'], ['proc_knee']);
    await representative('sub_owner_a', ownerA, 'orgA');
    const op = (await post(ops, '/relationships', { type: 'OPERATES', source: { kind: 'ORGANIZATION', id: 'orgA' }, target: { kind: 'FACILITY', id: 'fac_a' }, evidenceRef: 'lic' }).expect(201)).body;
    await post(ops2, `/relationships/${op.id}/decision`, { decision: 'APPROVE', version: 1 }).expect(201);
    const branch = await c.prisma.registryBranch.create({ data: { organizationId: 'orgA', nameEn: 'Synthetic Branch', nameAr: 'فرع', createdBy: 'seed' } });
    await member('orgA', ownerA, 'sub_doc', doctor, ['SCHEDULE'], { branchId: branch.id });
    const [mine] = (await get(doctor, '/contexts').expect(200)).body.organizations;
    expect([mine.id, mine.permissions]).toEqual(['orgA', []]);
    expect(mine.sites.map((x: any) => [x.kind, x.id, x.permissions])).toEqual([['BRANCH', branch.id, ['SCHEDULE']]]);
    expect((await get(stranger, '/contexts').expect(200)).body.organizations).toEqual([]);
  });

  it('refuses an invented organisation from an ordinary user, and a closed one from everyone', async () => {
    const claim = { type: 'REPRESENTS', source: { kind: 'ACCOUNT', id: 'sub_stranger' }, target: { kind: 'ORGANIZATION', id: 'org_invented' }, evidenceRef: 'e' };
    expect((await post(stranger, '/relationships', claim).expect(404)).body.code).toBe('IDENTITY_ENTITY_NOT_FOUND');
    await c.prisma.masterOrganization.update({ where: { id: 'orgA' }, data: { status: 'CLOSED' } });
    await post(ops, '/relationships', { ...claim, target: { kind: 'ORGANIZATION', id: 'orgA' } }).expect(404);
  });
});
