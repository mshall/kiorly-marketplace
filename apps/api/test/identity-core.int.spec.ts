import 'reflect-metadata';
import { signControlPlaneRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';

/** Identity framework waves 1 and 6 on the real database. Synthetic data only. */
describe('universal identity: indexes, duplicates, merge/unmerge, migration', () => {
  let c: TestCtx;
  type H = { Authorization: string };
  let a: H, b: H, orgSteward: H, providerSteward: H, opsAdmin: H, noMfa: H;
  const BASE = '/api/v1/identity';
  const post = (h: H, path: string, body: unknown = {}) => c.http().post(`${BASE}${path}`).set(h).send(body as object);
  const get = (h: H, path: string) => c.http().get(`${BASE}${path}`).set(h);
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorex:acr:mfa', amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_IDENTITY_MERGE_ENABLED; delete process.env.KX_IDENTITY_MIGRATION_APPLY_ENABLED; await c.close(); });
  beforeEach(async () => {
    await c.reset();
    process.env.KX_IDENTITY_MERGE_ENABLED = 'true';
    process.env.KX_IDENTITY_MIGRATION_APPLY_ENABLED = 'true';
    a = await mfa('steward_a', ['super_admin']); b = await mfa('steward_b', ['super_admin']);
    orgSteward = await mfa('steward_org', ['identity_org_steward']); providerSteward = await mfa('steward_prov', ['identity_provider_steward']);
    opsAdmin = await mfa('ops1', ['ops_admin']); noMfa = await c.as('steward_c', { roles: ['super_admin'], noStepUp: true });
  });

  const org = (n: string, over: Record<string, unknown> = {}) => ({ market: 'EG', classifications: ['MEDICAL_TOURISM_COMPANY'], legalName: `Synthetic Travel ${n}`, legalNameAr: `شركة تجريبية ${n}`, registrationAuthority: 'SYN', registrationNumber: n, ...over });
  const createOrg = async (n: string, over: Record<string, unknown> = {}) => (await post(a, '/organizations', org(n, over)).expect(201)).body;
  const propose = (h: H, kind: string, body: Record<string, unknown>) => post(h, `/governance/proposals/${kind}`, { reason: 'same legal entity', evidenceRefs: ['doc:commercial-register-1'], ...body });
  const merge = async (sourceId: string, targetId: string) => {
    const p = (await propose(a, 'merge', { entityType: 'ORGANIZATION', sourceId, targetId }).expect(201)).body;
    return post(b, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash });
  };

  it('keeps stewardship domains apart and closed to commercial operations', async () => {
    await post(opsAdmin, '/organizations', org('1')).expect(403);
    await post(providerSteward, '/organizations', org('1')).expect(403);
    const o = (await post(orgSteward, '/organizations', org('1')).expect(201)).body;
    await get(providerSteward, `/records/ORGANIZATION/${o.id}`).expect(403);
    await get(opsAdmin, `/records/ORGANIZATION/${o.id}`).expect(403);
    await post(orgSteward, '/organizations', org('1')).expect(409);
    expect((await get(orgSteward, '/governance/queues').expect(200)).body.domains.map((d: { entityType: string }) => d.entityType)).toEqual(['ORGANIZATION', 'FACILITY', 'BRANCH']);
  });

  it('needs a second person to verify and indexes branches, facilities and workers', async () => {
    const o = await createOrg('1');
    await post(a, `/records/ORGANIZATION/${o.id}/status`, { status: 'VERIFIED', reason: 'checked' }).expect(403);
    await post(noMfa, `/records/ORGANIZATION/${o.id}/status`, { status: 'VERIFIED', reason: 'checked' }).expect(401);
    await post(b, `/records/ORGANIZATION/${o.id}/status`, { status: 'VERIFIED', reason: 'checked' }).expect(201);
    const f = (await post(a, '/facilities', { market: 'EG', kind: 'HOSPITAL', nameEn: 'Synthetic Hospital', nameAr: 'مستشفى تجريبي', licenceAuthority: 'SYN', licenceNumber: 'F-1' }).expect(201)).body;
    // Even the first operator needs a second person.
    const op = (await post(a, `/facilities/${f.id}/operator`, { organizationId: o.id, reason: 'operating licence names it', evidenceRefs: ['doc:licence-1'] }).expect(201)).body;
    expect(op.status).toBe('PENDING');
    await post(a, `/governance/proposals/${op.id}/approve`, { contentHash: op.contentHash }).expect(403);
    await post(b, `/governance/proposals/${op.id}/approve`, { contentHash: op.contentHash }).expect(201);
    await post(a, '/branches', { organizationId: o.id, facilityId: f.id, market: 'EG', nameEn: 'Synthetic Branch', nameAr: 'فرع تجريبي' }).expect(201);
    await post(a, '/branches', { organizationId: 'missing', market: 'EG', nameEn: 'Synthetic Branch', nameAr: 'فرع تجريبي' }).expect(404);
    await post(a, '/workforce', { market: 'EG', nameEn: 'Synthetic Driver', nameAr: 'سائق تجريبي', category: 'DRIVER' }).expect(201);
    await post(a, '/registrations', { entityType: 'ORGANIZATION', entityId: o.id, market: 'SA', authority: 'SYN_SA', scheme: 'COMMERCIAL_REGISTER', value: 'CR-009' }).expect(201);
    await post(a, '/registrations', { entityType: 'ORGANIZATION', entityId: o.id, market: 'SA', authority: 'SYN_SA', scheme: 'COMMERCIAL_REGISTER', value: 'cr 9' }).expect(409);
    const hit = (await post(a, '/resolve', { entityType: 'ORGANIZATION', market: 'SA', authority: 'SYN_SA', value: 'CR 9' }).expect(201)).body;
    expect(hit.matches).toEqual([{ id: o.id, status: 'VERIFIED' }]);
  });

  it('raises candidates from names and identifiers but never from a shared brand, and keeps distinct legal entities apart', async () => {
    const one = await createOrg('100', { legalName: 'Nile Health', legalNameAr: 'صحة النيل', tradingNames: ['Brand'] });
    const two = await createOrg('200', { legalName: 'Nile  Health', legalNameAr: 'صحة النيل ٢' });
    await createOrg('300', { legalName: 'Other', legalNameAr: 'أخرى', tradingNames: ['Brand'] });
    expect((await post(a, '/governance/duplicates/scan', { entityType: 'ORGANIZATION' }).expect(201)).body).toMatchObject({ pairs: 1, created: 1 });
    const [cand] = (await get(a, '/governance/duplicates?entityType=ORGANIZATION').expect(200)).body;
    expect(cand).toMatchObject({ strength: 'WEAK', reasons: ['SAME_NAME'] });
    expect((await propose(a, 'merge', { entityType: 'ORGANIZATION', sourceId: one.id, targetId: two.id }).expect(409)).body.code).toBe('DISTINCT_LEGAL_IDENTIFIERS');
    await post(a, `/governance/duplicates/${cand.id}/dismiss`, { note: 'separate companies' }).expect(201);
    expect((await post(a, '/governance/duplicates/scan', { entityType: 'ORGANIZATION' }).expect(201)).body.created).toBe(0);
  });

  it('merges only with a second reviewer of the exact content, and unmerge restores what moved', async () => {
    const source = await createOrg('0007', { registrationAuthority: 'SYN_OLD' });
    const target = await createOrg('7');
    const mapping = (await post(a, '/mappings', { entityType: 'ORGANIZATION', canonicalId: source.id, product: 'KIORLY_CLINIC', localId: 'clinic-1' }).expect(201)).body;
    const branch = (await post(a, '/branches', { organizationId: source.id, market: 'EG', nameEn: 'Synthetic Branch', nameAr: 'فرع تجريبي' }).expect(201)).body;

    const p = (await propose(a, 'merge', { entityType: 'ORGANIZATION', sourceId: source.id, targetId: target.id }).expect(201)).body;
    await post(a, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(403);
    await post(b, `/governance/proposals/${p.id}/approve`, { contentHash: 'f'.repeat(64) }).expect(409);
    const both = await Promise.all([1, 2].map(() => post(b, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash })));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await c.prisma.identityMergeRecord.count()).toBe(1);
    expect(await c.prisma.identityMapping.findUniqueOrThrow({ where: { id: mapping.id } })).toMatchObject({ canonicalId: target.id, originalCanonicalId: source.id });
    expect((await c.prisma.registryBranch.findUniqueOrThrow({ where: { id: branch.id } })).organizationId).toBe(target.id);
    expect(await c.prisma.outboxEvent.count({ where: { type: 'IdentityMerged' } })).toBe(1);
    await post(b, `/records/ORGANIZATION/${source.id}/status`, { status: 'VERIFIED', reason: 'again' }).expect(409);

    const merged = (await get(a, `/records/ORGANIZATION/${source.id}`).expect(200)).body;
    const u = (await propose(a, 'unmerge', { mergeRecordId: merged.merges[0].id }).expect(201)).body;
    await post(b, `/governance/proposals/${u.id}/approve`, { contentHash: u.contentHash }).expect(201);
    expect(await c.prisma.masterOrganization.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ status: 'DRAFT', mergedIntoId: null });
    expect((await c.prisma.identityMapping.findUniqueOrThrow({ where: { id: mapping.id } })).canonicalId).toBe(source.id);
    expect((await c.prisma.registryBranch.findUniqueOrThrow({ where: { id: branch.id } })).organizationId).toBe(source.id);
  });

  it('is launch-locked, and marks a proposal stale when a record changed after review', async () => {
    const source = await createOrg('0007', { registrationAuthority: 'SYN_OLD' });
    const target = await createOrg('7');
    process.env.KX_IDENTITY_MERGE_ENABLED = 'false';
    expect((await merge(source.id, target.id)).body.code).toBe('FEATURE_DISABLED');
    expect((await c.prisma.masterOrganization.findUniqueOrThrow({ where: { id: source.id } })).status).toBe('DRAFT');
    expect(await c.prisma.identityProposal.count({ where: { status: 'PENDING' } })).toBe(1);
    process.env.KX_IDENTITY_MERGE_ENABLED = 'true';
    const p = (await propose(a, 'merge', { entityType: 'ORGANIZATION', sourceId: source.id, targetId: target.id }).expect(201)).body;
    await post(b, `/records/ORGANIZATION/${source.id}/status`, { status: 'SUSPENDED', reason: 'dispute' }).expect(201);
    expect((await post(b, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(409)).body.code).toBe('PROPOSAL_STALE');
    expect((await c.prisma.identityProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('STALE');
  });

  it('renames a legal entity by correction without a new identity, and refuses uncorrectable fields', async () => {
    const o = await createOrg('1');
    await propose(a, 'correction', { entityType: 'ORGANIZATION', id: o.id, changes: { status: 'VERIFIED' } }).expect(400);
    const p = (await propose(a, 'correction', { entityType: 'ORGANIZATION', id: o.id, changes: { legalName: 'Synthetic Renamed' } }).expect(201)).body;
    await post(b, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(201);
    const d = (await get(a, `/records/ORGANIZATION/${o.id}`).expect(200)).body;
    expect(d.record.legalName).toBe('Synthetic Renamed');
    expect(d.previousNames[0].legalName).toBe('Synthetic Travel 1');
  });

  it('discovers and dry-runs without touching identities, applies only exact identifier matches, and rolls back', async () => {
    const o = await createOrg('55');
    const records = [
      { entityType: 'ORGANIZATION', product: 'KIORLY_LAB', localId: 'l-1', name: 'Anything', authority: 'SYN', number: '055' },
      { entityType: 'ORGANIZATION', product: 'KIORLY_LAB', localId: 'l-2', name: 'Synthetic Travel 55' },
      { entityType: 'ORGANIZATION', product: 'KIORLY_LAB', localId: 'l-3', name: 'Unknown Co' },
    ];
    const run = (await post(a, '/migration/dry-runs', { records }).expect(201)).body;
    expect(run.summary).toEqual({ MATCH_IDENTIFIER: 1, REVIEW_NAME: 1, NEW: 1 });
    expect(await c.prisma.identityMapping.count()).toBe(0);
    expect(await c.prisma.masterOrganization.count()).toBe(1);
    await post(providerSteward, '/migration/dry-runs', { records }).expect(403);
    await get(providerSteward, `/migration/runs/${run.id}`).expect(403);
    const decide = async (kind: string) => {
      const p = (await post(a, `/migration/runs/${run.id}/proposals`, { kind, reason: 'reviewed the report', evidenceRefs: [`run:${run.id}`] }).expect(201)).body;
      await post(a, `/migration/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(403);
      return (await post(b, `/migration/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(201)).body.result;
    };
    expect(await decide('MIGRATION_APPLY')).toMatchObject({ created: 1 });
    expect((await c.prisma.identityMapping.findMany()).map((m) => [m.localId, m.canonicalId, m.status])).toEqual([['l-1', o.id, 'ACTIVE']]);
    expect(await decide('MIGRATION_ROLLBACK')).toMatchObject({ revoked: 1 });
    expect((await c.prisma.identityMapping.findFirstOrThrow()).status).toBe('REVOKED');
    const platform = (await post(a, '/migration/dry-runs', { platformSource: 'LAB_FACILITIES' }));
    expect(platform.body.code).toBe('MIGRATION_BATCH_SIZE'); // nothing to discover on an empty database
  });

  it('a merged practitioner stops being eligible and gets no new affiliation; the account follows the survivor', async () => {
    const mk = async (licenceAuthority: string, extra: Record<string, unknown> = {}) => (await post(a, '/practitioners', { market: 'EG', nameEn: 'Synthetic Surgeon', nameAr: 'جراح تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority, licenceNumber: 'L1', ...extra }).expect(201)).body;
    const source = await mk('SYN_OLD', { accountSub: 'sub_x' });
    const target = await mk('SYN');
    const p = (await propose(a, 'merge', { entityType: 'PRACTITIONER', sourceId: source.id, targetId: target.id }).expect(201)).body;
    const subject = await mfa('sub_x', ['super_admin']);
    expect((await post(subject, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(403)).body.code).toBe('IDENTITY_SELF_APPROVAL');
    await post(b, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(201);
    expect((await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { id: target.id } })).accountSub).toBe('sub_x');
    expect(await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ status: 'MERGED', accountSub: null });
    await post(b, `/records/PRACTITIONER/${source.id}/status`, { status: 'VERIFIED', reason: 'again' }).expect(409);
  });

  it('answers a product resolver on exact keys only, for that product, with ids and status', async () => {
    const o = await createOrg('55');
    const call = (product: string, key: string, record: Record<string, unknown>) => {
      const path = '/api/v1/identity-resolver/matches';
      const raw = JSON.stringify({ contractVersion: '1', product, kind: 'ORGANIZATION', localOrgId: 'org-1', localId: 'org-1', market: 'EG', licences: [], ...record });
      const sig = signControlPlaneRequest({ productKey: `ff_${key}_dev`, productSecret: 'ff_dev_secret_change_me', method: 'POST', path, body: raw });
      return c.http().post(path).set(sig.headers).set('content-type', 'application/json').send(raw);
    };
    expect((await call('LAB', 'kiorly-lab', { licences: [{ authority: 'SYN', number: '0055' }] }).expect(200)).body).toEqual({ matches: [{ canonicalId: o.id, status: 'DRAFT', matchedBy: 'LICENCE' }] });
    expect((await call('LAB', 'kiorly-lab', { nameEn: 'Synthetic Travel 55' }).expect(200)).body).toEqual({ matches: [] });
    await call('CLINIC', 'kiorly-lab', {}).expect(403);
    await c.http().post('/api/v1/identity-resolver/matches').send({}).expect(401);
  });

  it('keeps the legal profile behind a second person and accepts only listed address and contact fields', async () => {
    const o = await createOrg('1');
    const bad = await propose(a, 'correction', { entityType: 'ORGANIZATION', id: o.id, changes: { contacts: [{ type: 'MAIN', nationalId: '29001010100011' }] } }).expect(400);
    expect(bad.body.code).toBe('PROFILE_FIELD_INVALID');
    const changes = { addresses: [{ type: 'REGISTERED', city: 'Cairo', country: 'EG' }], contacts: [{ type: 'MAIN', email: 'desk@example.test' }], effectiveFrom: '2020-01-01T00:00:00Z' };
    const p = (await propose(a, 'correction', { entityType: 'ORGANIZATION', id: o.id, changes }).expect(201)).body;
    await post(b, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(201);
    const d = (await get(a, `/records/ORGANIZATION/${o.id}`).expect(200)).body;
    expect(d.record.addresses).toEqual(changes.addresses);
    expect(d.record.effectiveFrom).toBe('2020-01-01T00:00:00.000Z');
    expect(d.control).toEqual([]);
  });

  it('shows each steward the waiting items of its own domains as ids and states', async () => {
    const o = await createOrg('1');
    await c.prisma.identityRelationship.create({ data: { type: 'OWNS', sourceKind: 'ACCOUNT', sourceId: 'acct_1', targetKind: 'ORGANIZATION', targetId: o.id, permissions: [], status: 'UNDER_VERIFICATION', requestedBy: 'acct_1', requestedSide: 'SOURCE' } });
    await c.prisma.identityCredential.create({ data: { subjectKind: 'PRACTITIONER', subjectId: 'x', type: 'LICENCE', issuer: 'SYN', number: '1', scope: [], effectiveFrom: new Date(), evidenceRef: 'doc:1', submittedBy: 'acct_1' } });
    const forOrg = (await get(orgSteward, '/governance/queues').expect(200)).body;
    expect(forOrg.ownershipDisputes).toHaveLength(1);
    expect(forOrg.credentialVerification).toEqual([]);
    expect(forOrg.patientConflicts).toBeNull();
    const forProvider = (await get(providerSteward, '/governance/queues').expect(200)).body;
    expect(forProvider.credentialVerification).toHaveLength(1);
    expect(forProvider.ownershipDisputes).toEqual([]);
    expect((await get(a, '/governance/queues').expect(200)).body.patientConflicts).toBe(0);
  });

  it('reports a dry run: plan, duplicates inside the sources and ambiguity, and lists runs per domain', async () => {
    await createOrg('1');
    const rec = (localId: string, number: string) => ({ entityType: 'ORGANIZATION', product: 'KIORLY_LAB', localId, market: 'EG', name: 'Synthetic Other', authority: 'SYN', number });
    const run = (await post(orgSteward, '/migration/dry-runs', { records: [rec('a', '1'), rec('b', '7'), rec('c', '7')] }).expect(201)).body;
    const report = (await get(orgSteward, `/migration/runs/${run.id}/summary`).expect(200)).body;
    expect(report.plan).toEqual({ mapOnApply: 1, alreadyMapped: 0, needsReview: 0, notInRegistry: 2 });
    expect(report.duplicatesInSources).toHaveLength(1);
    expect(report.duplicatesInSources[0].map((r: { localId: string }) => r.localId).sort()).toEqual(['b', 'c']);
    expect((await get(orgSteward, '/migration/runs').expect(200)).body).toHaveLength(1);
    expect((await get(providerSteward, '/migration/runs').expect(200)).body).toHaveLength(0);
    await get(providerSteward, `/migration/runs/${run.id}/summary`).expect(403);
  });


  it('holds merges while a record is disputed, and only a second person closes the dispute', async () => {
    const x = await createOrg('1'); const y = await createOrg('2', { registrationAuthority: 'SYN2' });
    const p = (await propose(a, 'merge', { entityType: 'ORGANIZATION', sourceId: x.id, targetId: y.id }).expect(201)).body;
    const body = { entityType: 'ORGANIZATION', entityId: x.id, reason: 'representative says these differ', evidenceRefs: ['doc:letter-1'] };
    const d = (await post(a, '/disputes', body).expect(201)).body;
    await post(a, '/disputes', body).expect(409);
    const blocked = await post(b, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(409);
    expect(blocked.body.code).toBe('IDENTITY_DISPUTE_OPEN');
    expect((await get(orgSteward, '/governance/queues').expect(200)).body.domains.find((q: { entityType: string }) => q.entityType === 'ORGANIZATION').disputes).toHaveLength(1);
    await post(a, `/disputes/${d.id}/resolve`, { outcome: 'DISMISSED', resolution: 'checked' }).expect(403);
    await post(b, `/disputes/${d.id}/resolve`, { outcome: 'DISMISSED', resolution: 'checked' }).expect(201);
    await post(b, `/governance/proposals/${p.id}/approve`, { contentHash: p.contentHash }).expect(201);
  });

  it('keeps departments and cost centres inside their own organization', async () => {
    const x = await createOrg('1'); const y = await createOrg('2');
    const unit = (over: Record<string, unknown> = {}) => ({ kind: 'DEPARTMENT', code: 'CARD', nameEn: 'Cardiology', nameAr: 'القلب', ...over });
    const parent = (await post(a, `/organizations/${x.id}/units`, unit()).expect(201)).body;
    await post(a, `/organizations/${x.id}/units`, unit()).expect(409);
    await post(a, `/organizations/${y.id}/units`, unit({ parentId: parent.id })).expect(400);
    await post(a, `/organizations/${x.id}/units`, unit({ code: 'CARD-1', parentId: parent.id })).expect(201);
    await post(a, `/units/${parent.id}/deactivate`, { reason: 'closed' }).expect(409);
    expect((await get(a, `/records/ORGANIZATION/${x.id}`).expect(200)).body.units).toHaveLength(2);
    await post(providerSteward, `/organizations/${x.id}/units`, unit({ code: 'Z' })).expect(403);
  });

});
