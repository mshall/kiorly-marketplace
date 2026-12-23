import 'reflect-metadata';
import { createCtx, TestCtx } from '../test/harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';
import { SurgicalCareController, SurgicalTravelController } from '../src/surgical-care/surgical-care.controller';
import { PayOrchestratorService } from '@kiorly/platform/pay/pay-public';

/**
 * V4.1 Phase D closure (D1–D5): adversarial tests on the REAL database. Synthetic fixtures only; no PHI, no live Pay, no live travel.
 * Flags are opened only through the fixture gate; production launch stays locked OFF.
 */
type H = { Authorization: string };
const BASE = '/api/v1/surgical-care';

describe('surgical-care closure (D1–D5)', () => {
  let c: TestCtx;
  let p1: H, p2: H, cl1: H, cl2: H, co1: H, co2: H, ops: H, ops2: H, fin: H, hp_a: H, hp_b: H, tp_a: H, guardian: H;
  const post = (h: H, path: string, body: unknown = {}) => c.http().post(`${BASE}${path}`).set(h).send(body as object);
  const get = (h: H, path: string) => c.http().get(`${BASE}${path}`).set(h);
  /** A token carrying real step-up claims (acr + auth_time), as Passport issues after MFA. */
  const mfa = async (sub: string, roles: string[], age = 0) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) - age } })}` });
  const gate = async (key: string) => {
    await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  };

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });

  let caseId: string;
  let pkgId: string;
  beforeEach(async () => {
    await c.reset();
    p1 = await c.as('sub_p1'); p2 = await c.as('sub_p2'); guardian = await c.as('sub_guardian');
    cl1 = await c.as('sub_cl1', { roles: ['clinician'] }); cl2 = await c.as('sub_cl2', { roles: ['clinician'] });
    co1 = await c.as('sub_co1', { roles: ['coordinator'] }); co2 = await c.as('sub_co2', { roles: ['coordinator'] });
    ops = await mfa('adm1', ['super_admin', 'ops_admin']); ops2 = await mfa('adm2', ['ops_admin']);
    fin = await c.as('sub_fin', { roles: ['finance'] });
    hp_a = await c.as('sub_hp_a', { roles: ['hospital_partner'] }); hp_b = await c.as('sub_hp_b', { roles: ['hospital_partner'] });
    tp_a = await c.as('sub_tp_a', { roles: ['travel_partner'] });
    for (const sub of ['sub_p1', 'sub_p2', 'sub_guardian']) await c.http().put('/api/v1/me/profile').set(await c.as(sub)).send({ nameEn: 'Synthetic Person', dateOfBirth: '1980-01-01', gender: 'FEMALE' }).expect(200);
    await gate('kiorly.surgical_care'); await gate('kiorly.surgical_travel');
    await seedEligibility(c, ['sub_cl1', 'sub_cl2'], ['fac_a', 'fac_b'], ['proc_knee', 'proc_hip']);
    // scopes (ops only)
    await post(ops, '/ops/scopes', { sub: 'sub_hp_a', kind: 'FACILITY', ref: 'fac_a' }).expect(201);
    await post(ops, '/ops/scopes', { sub: 'sub_hp_b', kind: 'FACILITY', ref: 'fac_b' }).expect(201);
    await post(ops, '/ops/scopes', { sub: 'sub_tp_a', kind: 'TRAVEL_PARTNER', ref: 'tp_a' }).expect(201);
    for (const [facilityRef, resourceKey] of [['fac_a', 'or1'], ['fac_a', 'or2'], ['fac_a', 'or9'], ['fac_a', 'orx'], ['fac_b', 'or1']]) await post(ops, '/ops/facility-resources', { facilityRef, resourceKey, kind: 'THEATRE' }).expect(201);
    // catalogue: maker (ops) drafts, a clinical reviewer (clinician) publishes — not the drafter
    await post(ops, '/procedures/draft', { procedureId: 'proc_knee', specialty: 'ORTHOPAEDICS', nameEn: 'Knee arthroscopy', nameAr: 'منظار ركبة' }).expect(201);
    await post(cl1, '/procedures/proc_knee/publish', { market: 'EG' }).expect(201);
    const pkg = await post(ops, '/packages', { templateId: 'pkg_knee', operatingModel: 'MEDICAL_ONLY', market: 'EG', procedureId: 'proc_knee', currency: 'EGP', components: [{ componentId: 'surg', kind: 'MEDICAL', description: 'Surgeon fee', responsibleProviderRef: 'h1', quantity: 1, unitPriceMinor: 50_000, currency: 'EGP', inclusion: 'INCLUDED', clinicallyNecessary: true, mandatory: true, settlementRecipientRef: 'h1', availability: 'AVAILABLE' }] }).expect(201);
    pkgId = pkg.body.id;
    await post(ops2, `/packages/${pkgId}/publish`).expect(201);
    const created = await post(p1, '/cases', { market: 'EG', procedureId: 'proc_knee', preferredLanguage: 'en' }).expect(201);
    caseId = created.body.id;
  });

  const EVID_SHAPE = { credentials: [], privilegeRight: {}, facilityPrivilege: {}, facilityEligibility: {}, checklist: [], emergencyArrangementConfirmed: true };
  const assignAll = async () => {
    await post(ops, `/cases/${caseId}/coordinator`, { coordinatorRef: 'sub_co1' }).expect(201);
    await post(ops, `/cases/${caseId}/clinician`, { clinicianRef: 'sub_cl1', reason: 'initial assignment' }).expect(201);
    await post(ops, `/cases/${caseId}/facility`, { facilityRef: 'fac_a', orgRef: 'org_a' }).expect(201);
  };
  const dbCase = (id = caseId) => c.prisma.surgicalCase.findUniqueOrThrow({ where: { id } });
  const issue = async (body: object = {}) => post(co1, `/cases/${caseId}/quotations`, { templateDbId: pkgId, depositRequiredMinor: 5_000, validUntil: '2999-12-31', ...body });
  const assess = async () => { await post(cl1, `/cases/${caseId}/assessment`, { state: 'COMPLETED' }).expect(201); };

  // ───────────────────────────── D1 ─────────────────────────────
  describe('D1 object-level authorization', () => {
    it('refuses to open a case until the person has a name, date of birth and sex (V4.3 sections 20-22)', async () => {
      const nobody = await c.as('sub_nobody');
      const r = await post(nobody, '/cases', { market: 'EG' }).expect(400);
      expect(JSON.stringify(r.body)).toContain('REGISTRATION_INCOMPLETE');
      expect(await c.prisma.surgicalCase.count({ where: { patientSub: 'sub_nobody' } })).toBe(0);
    });

    it('create binds the authenticated patient; body patientSub/orgRef/clinicianRef are not trusted', async () => {
      const r = await post(p1, '/cases', { patientSub: 'sub_p2', orgRef: 'org_victim', clinicianRef: 'sub_cl2', market: 'EG' }).expect(201);
      const row = await dbCase(r.body.id);
      expect(row.patientSub).toBe('sub_p1');
      expect(row.orgRef).toBeNull();
      expect(row.clinicianRef).toBeNull();
    });

    it('patient A cannot read, list or act on patient B’s case; guessed ids look like missing ones', async () => {
      const other = await post(p2, '/cases', { market: 'EG' }).expect(201);
      expect((await get(p1, `/cases/${other.body.id}`)).status).toBe(404);
      expect((await get(p1, `/cases/${other.body.id}/workspace`)).status).toBe(404);
      const list = await get(p1, '/cases').expect(200);
      expect(list.body.map((x: { id: string }) => x.id)).toEqual([caseId]);
      expect((await post(p1, `/cases/${other.body.id}/complication`, {})).status).toBe(404);
      expect((await get(p1, '/cases/does_not_exist')).status).toBe(404);
    });

    it('role alone is not access: unassigned clinician and coordinator see nothing; query-string scope is ignored', async () => {
      await assignAll();
      expect((await get(cl2, `/cases/${caseId}`)).status).toBe(404);
      expect((await get(co2, `/cases/${caseId}`)).status).toBe(404);
      expect((await get(cl1, `/cases/${caseId}`)).status).toBe(200);
      const own = await get(co1, '/cases?coordinatorRef=sub_co2&orgRef=org_zzz').expect(200);
      expect(own.body.map((x: { id: string }) => x.id)).toEqual([caseId]);
      const none = await get(co2, '/cases?coordinatorRef=sub_co1&orgRef=org_a').expect(200);
      expect(none.body).toEqual([]);
    });

    it('every ops/admin/finance operation denies patient, clinician, partner callers with no persistence', async () => {
      await assignAll();
      const before = { procs: await c.prisma.surgicalProcedure.count(), pkgs: await c.prisma.surgicalPackageTemplate.count(), audit: await c.prisma.auditLog.count() };
      const denied: Array<[H, string, string, object?]> = [
        [p1, 'post', '/procedures/draft', { procedureId: 'x', specialty: 'S', nameEn: 'a', nameAr: 'b' }],
        [p1, 'post', '/procedures/proc_knee/publish', { market: 'EG' }],
        [p1, 'post', '/packages', {}], [p1, 'post', `/packages/${pkgId}/publish`],
        [p1, 'post', `/cases/${caseId}/coordinator`, { coordinatorRef: 'sub_p1' }],
        [cl1, 'post', `/cases/${caseId}/coordinator`, { coordinatorRef: 'sub_cl1' }],
        [co1, 'post', `/cases/${caseId}/clinician`, { clinicianRef: 'sub_cl2', reason: 'x' }],
        [p1, 'post', `/cases/${caseId}/clinician`, { clinicianRef: 'sub_p1', reason: 'x' }],
        [cl1, 'post', `/cases/${caseId}/insurance`, { state: 'AUTHORIZED' }],
        [p1, 'post', `/cases/${caseId}/insurance`, { state: 'AUTHORIZED', evidenceRef: 'e1' }],
        [p1, 'post', `/cases/${caseId}/quotations`, { templateDbId: pkgId, depositRequiredMinor: 1, validUntil: '2999-12-31' }],
        [p1, 'get', '/ops/control-center'], [co1, 'get', '/ops/control-center'], [cl1, 'get', '/ops/control-center'],
        [p1, 'post', '/finance/scenario', {}], [cl1, 'post', '/finance/refund-preview', { lines: [], reason: 'X' }], [p1, 'post', '/finance/economics', { snapshot: {} }],
        [p1, 'get', '/partners/hospital/fac_a/cases'], [hp_b, 'get', '/partners/hospital/fac_a/cases'], [co1, 'get', '/partners/hospital/fac_a/cases'],
        [p1, 'post', '/ops/scopes', { sub: 'sub_p1', kind: 'FACILITY', ref: 'fac_a' }], [co1, 'post', '/ops/scopes', { sub: 'sub_co1', kind: 'FACILITY', ref: 'fac_a' }],
        [p1, 'post', `/cases/${caseId}/payment-fixture`, { paymentRef: 'pay_1' }], [co1, 'post', `/cases/${caseId}/payment-fixture`, { paymentRef: 'pay_1' }],
        [p1, 'post', `/cases/${caseId}/representatives`, { sub: 'sub_guardian', role: 'GUARDIAN' }],
        [tp_a, 'get', '/partners/hospital/fac_a/cases'], [tp_a, 'get', `/cases/${caseId}`],
      ];
      for (const [h, m, path, body] of denied) {
        const r = m === 'get' ? await get(h, path) : await post(h, path, body ?? {});
        expect([403, 404]).toContain(r.status);
      }
      expect({ procs: await c.prisma.surgicalProcedure.count(), pkgs: await c.prisma.surgicalPackageTemplate.count(), audit: await c.prisma.auditLog.count() }).toEqual(before);
      const row = await dbCase();
      expect(row.coordinatorRef).toBe('sub_co1'); expect(row.clinicianRef).toBe('sub_cl1');
      expect((row.domainStates as { insurance?: string }).insurance).not.toBe('AUTHORIZED');
    });

    it('maker-checker: the drafter cannot publish their own procedure or package; reviewer identity comes from the principal, not the body', async () => {
      await post(ops, '/procedures/draft', { procedureId: 'proc_hip', specialty: 'ORTHOPAEDICS', nameEn: 'Hip', nameAr: 'ورك' }).expect(201);
      expect((await post(ops, '/procedures/proc_hip/publish', { market: 'EG', clinicalReviewBy: 'md_forged' })).status).toBe(403);
      const pub = await post(cl2, '/procedures/proc_hip/publish', { market: 'EG', clinicalReviewBy: 'md_forged' }).expect(201);
      expect(pub.body.clinicalReviewBy).toBe('sub_cl2');
      const pk = await post(ops, '/packages', { templateId: 'pkg_x', operatingModel: 'MEDICAL_ONLY', market: 'EG', procedureId: 'proc_hip', currency: 'EGP', components: [{ componentId: 'surg', kind: 'MEDICAL', description: 'Fee', responsibleProviderRef: 'h1', quantity: 1, unitPriceMinor: 100, currency: 'EGP', inclusion: 'INCLUDED', clinicallyNecessary: true, mandatory: true, settlementRecipientRef: 'h1', availability: 'AVAILABLE' }] }).expect(201);
      expect((await post(ops, `/packages/${pk.body.id}/publish`)).status).toBe(403);
    });

    it('partner views are facility/partner scoped and carry no intake or clinical evidence', async () => {
      await assignAll();
      await post(p1, `/cases/${caseId}/complication`, {}).expect(201);
      const a = await get(hp_a, '/partners/hospital/fac_a/cases').expect(200);
      expect(a.body.cases.map((x: { id: string }) => x.id)).toContain(caseId);
      expect(JSON.stringify(a.body)).not.toMatch(/intakeJson|clinicalEvidence|patientSub/);
      expect((await get(hp_b, '/partners/hospital/fac_a/cases')).status).toBe(403);
      expect((await get(hp_a, '/partners/hospital/fac_b/cases')).status).toBe(403);
      expect([403, 404]).toContain((await get(hp_a, `/cases/${caseId}`)).status); // partners never read the raw case
    });

    it('travel: partner sees only own scoped reservations; nested clinical keys are refused on write and stripped on read', async () => {
      await assignAll(); await assess();
      const bad = await post(co1, '/travel/reservations'.replace('/travel', '/travel'), { caseId, kind: 'ACCOMMODATION', partnerId: 'tp_a', payload: { checkIn: '2999-02-01', checkOut: '2999-02-05', roomType: 'standard', occupancy: 1, notes: { diagnosis: 'x' } } });
      expect(bad.status).toBe(400);
      const ok = await post(co1, '/travel/reservations', { caseId, kind: 'ACCOMMODATION', partnerId: 'tp_a', resourceKey: 'room:1', status: 'HOLD', holdTtlMinutes: 30, payload: { checkIn: '2999-02-01', checkOut: '2999-02-05', roomType: 'standard', occupancy: 1 } });
      expect(ok.status).toBe(201);
      expect((await post(p1, '/travel/reservations', { caseId, kind: 'ACCOMMODATION', partnerId: 'tp_a', payload: {} })).status).toBe(403);
      const mine = await get(tp_a, '/travel/partners/tp_a/reservations').expect(200);
      expect(mine.body.reservations).toHaveLength(1);
      expect(JSON.stringify(mine.body)).not.toMatch(/patientSub|intakeJson|"diagnosis"/);
      expect((await get(tp_a, '/travel/partners/tp_other/reservations')).status).toBe(403);
      expect((await get(p1, '/travel/partners/tp_a/reservations')).status).toBe(403);
      // another partner cannot confirm someone else’s hold
      const tp_b = await c.as('sub_tp_b', { roles: ['travel_partner'] });
      await post(ops, '/ops/scopes', { sub: 'sub_tp_b', kind: 'TRAVEL_PARTNER', ref: 'tp_b' }).expect(201);
      expect((await post(tp_b, `/travel/reservations/${ok.body.id}/confirm`, { confirmationRef: 'x' })).status).toBe(403);
      expect((await c.prisma.surgicalTravelReservation.findUniqueOrThrow({ where: { id: ok.body.id } })).status).toBe('HOLD');
    });

    it('every route of both controllers rejects an unauthenticated caller and, with the flag OFF, every authorised role gets FEATURE_DISABLED', async () => {
      const routes = routesOf();
      expect(routes.length).toBeGreaterThan(40);
      for (const r of routes) {
        const un = await c.http()[r.method](`/api/v1${r.path}`).send({});
        expect([401, 403]).toContain(un.status);
      }
      await c.flags.revokeGate('t', 'kiorly.surgical_care', 'test');
      await c.flags.revokeGate('t', 'kiorly.surgical_travel', 'test');
      const before = await c.prisma.surgicalCase.count();
      for (const r of routes) for (const h of [ops, p1, cl1]) {
        const res = await c.http()[r.method](`/api/v1${r.path}`).set(h).send({});
        expect({ route: `${r.method} ${r.path}`, status: res.status, code: res.body?.code }).toEqual({ route: `${r.method} ${r.path}`, status: 403, code: 'FEATURE_DISABLED' });
      }
      expect(await c.prisma.surgicalCase.count()).toBe(before);
    });
  });

  // ───────────────────────────── D2 ─────────────────────────────
  describe('D2 authoritative clinical evidence', () => {
    it('forged readiness evidence / reserved fields in the public intake payload are refused', async () => {
      const r = await post(p1, '/cases', { market: 'EG', intakeJson: { readinessEvidence: { patientIdentityVerified: true, clinicalAssessmentComplete: true }, chiefComplaintText: 'knee pain' } });
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('RESERVED_INTAKE_FIELD');
      const nested = await post(p1, '/cases', { market: 'EG', intakeJson: { a: { b: { facilityHoldExpiresAt: '2999-01-01' } } } });
      expect(nested.status).toBe(400);
    });

    it('only the assigned clinician records assessment/consent/evidence; no self-assignment, no takeover, ops cannot act as clinician', async () => {
      await assignAll();
      for (const h of [cl2, ops, co1, p1]) {
        expect([403, 404]).toContain((await post(h, `/cases/${caseId}/assessment`, { state: 'COMPLETED' })).status);
        expect([403, 404]).toContain((await post(h, `/cases/${caseId}/clinical-consent`, { docVersion: 'v1' })).status);
        expect([403, 404]).toContain((await post(h, `/cases/${caseId}/readiness/approve`, {})).status);
        expect([403, 404]).toContain((await post(h, `/cases/${caseId}/clinical-evidence`, EVID_SHAPE)).status);
      }
      let row = await dbCase();
      expect(row.clinicianRef).toBe('sub_cl1');
      expect((row.domainStates as { clinicalAssessment: string }).clinicalAssessment).toBe('NOT_STARTED');
      expect(row.clinicalConsentRecorded).toBe(false);
      // explicit reassignment: reason required, audited, resets consent/readiness for re-review
      await assess();
      await post(cl1, `/cases/${caseId}/clinical-consent`, { docVersion: 'v1' }).expect(201);
      expect((await post(ops, `/cases/${caseId}/clinician`, { clinicianRef: 'sub_cl2' })).status).toBe(400);
      await post(ops, `/cases/${caseId}/clinician`, { clinicianRef: 'sub_cl2', reason: 'specialty mismatch' }).expect(201);
      row = await dbCase();
      expect(row.clinicianRef).toBe('sub_cl2');
      expect(row.clinicalConsentRecorded).toBe(false);
      expect(await c.prisma.auditLog.count({ where: { action: 'surgical.clinician_reassigned', resourceId: caseId } })).toBe(1);
    });

    it('body actor / clinicianApproved spoofing is ignored; phase, discharge, return-home, follow-up derive the actor from the principal', async () => {
      await assignAll();
      const spoof = { actor: 'CLINICIAN', clinicianApproved: true, phase: 'PRE_OPERATIVE', approve: true, plan: { a: 1 } };
      for (const path of ['/procedure-phase', '/discharge-plan', '/return-home', '/follow-up/start', '/follow-up/complete', '/travel-clearance', '/second-opinion']) {
        for (const h of [p1, co2, hp_a, tp_a]) {
          const r = await post(h, `/cases/${caseId}${path}`, spoof);
          expect([403, 404]).toContain(r.status);
        }
      }
      const row = await dbCase();
      const d = row.domainStates as Record<string, string>;
      expect(d.travelClearance).not.toBe('APPROVED');
      expect(d.procedurePhase ?? 'NONE').toBe('NONE');
    });

    it('readiness needs authoritative evidence (not intake), consent, accepted quote and settled payment; legitimate path then succeeds; revoked consent re-blocks', async () => {
      await assignAll();
      expect((await post(cl1, `/cases/${caseId}/readiness/approve`, {})).status).toBe(400);
      await assess();
      const ev = {
        credentials: [{ credentialId: 'c1', orgRef: 'org_a', staffRef: 'sub_cl1', kind: 'PROFESSIONAL_LICENCE', issuer: 'syndicate', number: 'X1', status: 'VERIFIED', expiresOn: '2999-01-01' }],
        privilegeRight: { right: 'PERFORM_SURGERY', requires: [{ anyOf: ['PROFESSIONAL_LICENCE'] }] },
        facilityPrivilege: { facilityRef: 'fac_a', procedureRef: 'proc_knee', staffRef: 'sub_cl1', status: 'ACTIVE', validFrom: '2020-01-01', provenance: 'DOCUMENT_VERIFIED' },
        facilityEligibility: { facilityRef: 'fac_a', procedureCategory: 'ORTHOPAEDICS', status: 'APPROVED', provenance: 'DOCUMENT_VERIFIED' },
        checklist: [{ id: 'anaesthesia', kind: 'ANESTHESIA', required: true, completed: true, completedByRole: 'CLINICIAN' }],
        emergencyArrangementConfirmed: true,
      };
      // forged: wrong staff
      const forged = await post(cl1, `/cases/${caseId}/clinical-evidence`, { ...ev, facilityPrivilege: { ...ev.facilityPrivilege, staffRef: 'sub_other' } });
      expect(forged.status).toBe(400);
      await post(cl1, `/cases/${caseId}/clinical-evidence`, ev).expect(201);
      // the clinician cannot verify their own evidence; verification (identity + credential check) is a separate ops principal
      expect((await post(cl1, `/cases/${caseId}/clinical-evidence/verify`, { identityVerified: true })).status).toBe(403);
      expect((await post(cl1, `/cases/${caseId}/readiness/approve`, {})).status).toBe(400); // unverified evidence is not authoritative
      await post(ops2, `/cases/${caseId}/clinical-evidence/verify`, { identityVerified: true }).expect(201);
      await post(cl1, `/cases/${caseId}/clinical-consent`, { docVersion: 'v1' }).expect(201);
      expect((await dbCase()).clinicianRef).toBe('sub_cl1');
      // commercial prerequisites (documented orchestration), reached only through their own authorities
      const q = await issue(); expect(q.status).toBe(201);
      await post(p1, `/quotations/${q.body.quotationId}/accept`, { actor: 'GUARDIAN' }).expect(201);
      const env = process.env.SURGICAL_FIXTURE_PAYMENT;
      process.env.SURGICAL_FIXTURE_PAYMENT = 'synthetic';
      try { await post(ops, `/cases/${caseId}/payment-fixture`, { paymentRef: 'pay_fx_1' }).expect(201); } finally { if (env === undefined) delete process.env.SURGICAL_FIXTURE_PAYMENT; else process.env.SURGICAL_FIXTURE_PAYMENT = env; }
      const ok = await post(cl1, `/cases/${caseId}/readiness/approve`, {});
      expect(ok.status).toBe(201);
      expect((await dbCase()).medicalReadiness).toBe('APPROVED');
      // clinical consent is revocable; revocation withdraws readiness (re-review)
      await post(cl1, `/cases/${caseId}/clinical-consent/revoke`, { reason: 'patient withdrew' }).expect(201);
      const after = await dbCase();
      expect(after.clinicalConsentRecorded).toBe(false);
      expect(after.medicalReadiness).not.toBe('APPROVED');
    });

    it('legacy cases carrying self-reported readinessEvidence are never promoted to authoritative evidence', async () => {
      await assignAll(); await assess();
      await c.prisma.surgicalCase.update({ where: { id: caseId }, data: { intakeJson: { readinessEvidence: { patientIdentityVerified: true, privilegeRight: {}, facilityPrivilege: {}, facilityEligibility: {}, checklist: {} } } } });
      const r = await post(cl1, `/cases/${caseId}/readiness/approve`, {});
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('READINESS_EVIDENCE_MISSING');
    });
  });

  // ───────────────────────────── D3 ─────────────────────────────
  describe('D3 quotation authority', () => {
    it('only the assigned coordinator/ops issue; medicalApprovalBy and caseId in the body are ignored; needs an authoritative assessment; expiry and template match are enforced', async () => {
      await assignAll();
      expect((await issue()).status).toBe(409); // no clinical assessment yet → no medical approval to bind
      await assess();
      expect((await post(co2, `/cases/${caseId}/quotations`, { templateDbId: pkgId, depositRequiredMinor: 1, validUntil: '2999-12-31' })).status).toBe(404);
      expect((await issue({ validUntil: '2001-01-01' })).status).toBe(400);
      expect((await issue({ depositRequiredMinor: 99_999_999 })).status).toBe(400);
      const q = await issue({ caseId: 'forged_case', medicalApprovalBy: 'md_forged' }).then((r) => { expect(r.status).toBe(201); return r.body; });
      expect(q.caseId).toBe(caseId);
      expect(q.medicalApprovalBy).toBe('sub_cl1');
      expect(q.quoteHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('acceptance authority is derived: case patient, or a verified representative; body role claims and other patients are refused', async () => {
      await assignAll(); await assess();
      const q = (await issue()).body;
      for (const body of [{}, { actor: 'GUARDIAN' }, { actor: 'REPRESENTATIVE' }]) expect((await post(p2, `/quotations/${q.quotationId}/accept`, body)).status).toBe(404);
      expect((await post(guardian, `/quotations/${q.quotationId}/accept`, { actor: 'GUARDIAN' })).status).toBe(404);
      expect((await post(ops, `/quotations/${q.quotationId}/accept`, {})).status).toBe(403);
      expect((await post(co1, `/quotations/${q.quotationId}/accept`, {})).status).toBe(403);
      expect((await c.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId: q.quotationId } })).status).toBe('ISSUED');
      await post(ops, `/cases/${caseId}/representatives`, { sub: 'sub_guardian', role: 'GUARDIAN', scopes: ['QUOTE_ACCEPT'] }).expect(201);
      const ok = await post(guardian, `/quotations/${q.quotationId}/accept`, { actor: 'PATIENT' }).expect(201);
      expect(ok.body.acceptedAs).toBe('GUARDIAN');
      const row = await c.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId: q.quotationId } });
      expect(row).toMatchObject({ status: 'ACCEPTED', acceptedBySub: 'sub_guardian', acceptedAs: 'GUARDIAN', frozen: true });
      expect(row.acceptedHash).toBe(row.quoteHash);
    });

    it('accept is atomic + idempotent under parallel requests; accepted quotes are immutable', async () => {
      await assignAll(); await assess();
      const q = (await issue()).body;
      const rs = await Promise.all(Array.from({ length: 6 }, () => post(p1, `/quotations/${q.quotationId}/accept`, {})));
      expect(rs.every((r) => [200, 201].includes(r.status))).toBe(true);
      expect(await c.prisma.auditLog.count({ where: { action: 'surgical.quotation_accepted', resourceId: q.quotationId } })).toBe(1);
      const first = await c.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId: q.quotationId } });
      await post(p1, `/quotations/${q.quotationId}/accept`, {});
      expect((await c.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId: q.quotationId } })).acceptedAt?.getTime()).toBe(first.acceptedAt?.getTime());
      // a second issue after acceptance must not replace/alter the accepted one
      const again = await issue();
      expect(again.status).toBe(409);
    });

    it('decline authority is derived like acceptance; a declined quote is final, idempotent, audited once, and an accepted quote cannot be declined', async () => {
      await assignAll(); await assess();
      const q = (await issue()).body;
      expect((await post(p2, `/quotations/${q.quotationId}/decline`)).status).toBe(404);
      expect((await post(guardian, `/quotations/${q.quotationId}/decline`)).status).toBe(404);
      expect((await post(ops, `/quotations/${q.quotationId}/decline`)).status).toBe(403);
      expect((await post(co1, `/quotations/${q.quotationId}/decline`)).status).toBe(403);
      expect((await c.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId: q.quotationId } })).status).toBe('ISSUED');
      const rs = await Promise.all(Array.from({ length: 4 }, () => post(p1, `/quotations/${q.quotationId}/decline`)));
      expect(rs.every((r) => [200, 201].includes(r.status) && r.body.status === 'DECLINED')).toBe(true);
      expect(await c.prisma.auditLog.count({ where: { action: 'surgical.quotation_declined', resourceId: q.quotationId } })).toBe(1);
      const accept = await post(p1, `/quotations/${q.quotationId}/accept`, {});
      expect(accept.status).toBeGreaterThanOrEqual(400);
      expect((await c.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId: q.quotationId } })).status).toBe('DECLINED');
      // a coordinator may issue a new revision; the patient can then accept it and can no longer decline it
      const q2 = (await issue()).body;
      await post(p1, `/quotations/${q2.quotationId}/accept`, {}).expect(201);
      const late = await post(p1, `/quotations/${q2.quotationId}/decline`);
      expect(late.status).toBe(409);
      expect((await c.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId: q2.quotationId } })).status).toBe('ACCEPTED');
    });

    it('an expired quote cannot be accepted (server clock), is marked EXPIRED once, and expire is idempotent', async () => {
      await assignAll(); await assess();
      const q = (await issue({ validUntil: new Date(Date.now() + 1_500).toISOString() })).body;
      await new Promise((res) => setTimeout(res, 1_700));
      const r = await post(p1, `/quotations/${q.quotationId}/accept`, { on: '2000-01-01T00:00:00Z', nowIso: '2000-01-01T00:00:00Z' });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('QUOTATION_EXPIRED');
      expect((await c.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId: q.quotationId } })).status).toBe('EXPIRED');
      expect((await post(co1, `/quotations/${q.quotationId}/expire`)).status).toBe(201);
      expect((await c.prisma.surgicalCase.findUniqueOrThrow({ where: { id: caseId } })).journeyStatus).not.toBe('PATIENT_ACCEPTED');
    });
  });

  // ───────────────────────────── D4 ─────────────────────────────
  describe('D4 facility hold integrity', () => {
    const slot = (h0: number, h1: number) => ({ startsAt: new Date(Date.now() + h0 * 3_600_000).toISOString(), endsAt: new Date(Date.now() + h1 * 3_600_000).toISOString() });
    const second = async (facility = 'fac_a') => {
      const r = await post(p2, '/cases', { market: 'EG' }).expect(201);
      await post(ops, `/cases/${r.body.id}/coordinator`, { coordinatorRef: 'sub_co1' }).expect(201);
      await post(ops, `/cases/${r.body.id}/facility`, { facilityRef: facility, orgRef: 'org_x' }).expect(201);
      return r.body.id as string;
    };

    it('overlapping intervals on the same facility resource conflict without leaking the other case; adjacent/other-resource/other-facility succeed', async () => {
      await assignAll();
      const other = await second();
      await post(co1, `/cases/${caseId}/facility-hold`, { resourceKey: 'or1', ...slot(24, 28), ttlMinutes: 30 }).expect(201);
      const clash = await post(co1, `/cases/${other}/facility-hold`, { resourceKey: 'or1', ...slot(26, 30), ttlMinutes: 30 });
      expect(clash.status).toBe(409);
      expect(JSON.stringify(clash.body)).not.toContain(caseId);
      await post(co1, `/cases/${other}/facility-hold`, { resourceKey: 'or1', ...slot(28, 32), ttlMinutes: 30 }).expect(201); // adjacent
      const third = await second();
      await post(co1, `/cases/${third}/facility-hold`, { resourceKey: 'or2', ...slot(24, 28), ttlMinutes: 30 }).expect(201);
      const fourth = await second('fac_b');
      await post(co1, `/cases/${fourth}/facility-hold`, { resourceKey: 'or1', ...slot(24, 28), ttlMinutes: 30 }).expect(201);
    });

    it('a confirmed booking blocks overlap even after the hold TTL; an expired hold does not', async () => {
      await assignAll();
      const other = await second();
      await post(co1, `/cases/${caseId}/facility-hold`, { resourceKey: 'or1', ...slot(24, 28), ttlMinutes: 30 }).expect(201);
      await post(co1, `/cases/${caseId}/facility-hold/confirm`, {}).expect(201);
      await c.prisma.surgicalFacilityHold.updateMany({ where: { caseId }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await post(co1, `/cases/${other}/facility-hold`, { resourceKey: 'or1', ...slot(25, 27), ttlMinutes: 30 })).status).toBe(409);
      // expired (unconfirmed) peer frees the slot
      const third = await second();
      await post(co1, `/cases/${third}/facility-hold`, { resourceKey: 'or9', ...slot(24, 28), ttlMinutes: 30 }).expect(201);
      await c.prisma.surgicalFacilityHold.updateMany({ where: { caseId: third }, data: { expiresAt: new Date(Date.now() - 1000) } });
      const fourth = await second();
      await post(co1, `/cases/${fourth}/facility-hold`, { resourceKey: 'or9', ...slot(25, 27), ttlMinutes: 30 }).expect(201);
    });

    it('server clock only: client time, past/inverted intervals and unbounded TTL are refused; expire ignores client nowIso', async () => {
      await assignAll();
      expect((await post(co1, `/cases/${caseId}/facility-hold`, { resourceKey: 'or1', ...slot(-5, -1), ttlMinutes: 30 })).status).toBe(400);
      expect((await post(co1, `/cases/${caseId}/facility-hold`, { resourceKey: 'or1', ...slot(5, 2), ttlMinutes: 30 })).status).toBe(400);
      expect((await post(co1, `/cases/${caseId}/facility-hold`, { resourceKey: 'or1', ...slot(24, 28), ttlMinutes: 100_000 })).status).toBe(400);
      expect((await post(co1, `/cases/${caseId}/facility-hold`, { resourceKey: 'or1', ...slot(24, 28), expiresAt: '2000-01-01T00:00:00Z' })).status).toBe(400); // client expiry no longer accepted
      await post(co1, `/cases/${caseId}/facility-hold`, { resourceKey: 'or1', ...slot(24, 28), ttlMinutes: 30 }).expect(201);
      await post(co1, `/cases/${caseId}/facility-hold/expire`, { nowIso: '2999-01-01T00:00:00Z' }).expect(201);
      const h = await c.prisma.surgicalFacilityHold.findFirstOrThrow({ where: { caseId } });
      expect(h.status).toBe('HOLD'); // malicious future clock did not expire it
    });

    it('parallel attempts for one slot: exactly one wins; retry of the winner is idempotent', async () => {
      await assignAll();
      const ids = [caseId, await second(), await second(), await second(), await second()];
      const sl = slot(40, 44);
      const rs = await Promise.all(ids.map((id) => post(co1, `/cases/${id}/facility-hold`, { resourceKey: 'orx', ...sl, ttlMinutes: 30 })));
      expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409)).toHaveLength(4);
      expect(await c.prisma.surgicalFacilityHold.count({ where: { resourceKey: 'orx', status: 'HOLD' } })).toBe(1);
      const winner = ids[rs.findIndex((r) => r.status === 201)]!;
      expect((await post(co1, `/cases/${winner}/facility-hold`, { resourceKey: 'orx', ...sl, ttlMinutes: 30 })).status).toBe(201);
      expect(await c.prisma.surgicalFacilityHold.count({ where: { resourceKey: 'orx', status: 'HOLD' } })).toBe(1);
    });

    it('travel hold/confirm use the server clock; expired holds cannot be confirmed; overlapping partner resource conflicts', async () => {
      await assignAll(); await assess();
      const mk = (resourceKey: string, ci: string, co: string, extra: object = {}) => post(co1, '/travel/reservations', { caseId, kind: 'ACCOMMODATION', partnerId: 'tp_a', resourceKey, status: 'HOLD', holdTtlMinutes: 30, payload: { checkIn: ci, checkOut: co, roomType: 'standard', occupancy: 1 }, ...extra });
      const a = await mk('room:1', '2999-02-01', '2999-02-05'); expect(a.status).toBe(201);
      expect((await mk('room:1', '2999-02-03', '2999-02-08')).status).toBe(409);
      expect((await mk('room:1', '2999-02-05', '2999-02-08')).status).toBe(201);
      await c.prisma.surgicalTravelReservation.update({ where: { id: a.body.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
      const r = await post(tp_a, `/travel/reservations/${a.body.id}/confirm`, { confirmationRef: 'c1', nowIso: '2000-01-01T00:00:00Z' });
      expect(r.status).toBe(409);
      expect((await c.prisma.surgicalTravelReservation.findUniqueOrThrow({ where: { id: a.body.id } })).status).not.toBe('CONFIRMED');
    });
  });

  // ───────────────────────────── D5 ─────────────────────────────
  describe('D5 payment orchestration', () => {
    const withEnv = async (vars: Record<string, string | undefined>, fn: () => Promise<void>) => {
      const saved: Record<string, string | undefined> = {};
      for (const k of Object.keys(vars)) { saved[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
      try { await fn(); } finally { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
    };

    it('fixture payment endpoint fails closed unless explicitly synthetic; production-like environments never reach it, whatever the input', async () => {
      await assignAll();
      const payload = { paymentRef: 'pay_x' };
      await withEnv({ SURGICAL_FIXTURE_PAYMENT: undefined }, async () => { expect((await post(ops, `/cases/${caseId}/payment-fixture`, payload)).status).toBe(403); });
      for (const env of ['production', 'prod', 'pilot', 'live', 'staging-unknown']) {
        await withEnv({ SURGICAL_FIXTURE_PAYMENT: 'synthetic', KIORLY_ENV: env }, async () => {
          const r = await post(ops, `/cases/${caseId}/payment-fixture`, payload);
          expect(r.status).toBe(403); expect(r.body.code).toBe('PAYMENT_FIXTURE_FORBIDDEN');
        });
      }
      await withEnv({ SURGICAL_FIXTURE_PAYMENT: 'synthetic', SECRET_ENVIRONMENT: 'prod' }, async () => { expect((await post(ops, `/cases/${caseId}/payment-fixture`, payload)).status).toBe(403); });
      await withEnv({ SURGICAL_FIXTURE_PAYMENT: 'synthetic', KX_PAY_ENVIRONMENT: 'LIVE' }, async () => { expect((await post(ops, `/cases/${caseId}/payment-fixture`, payload)).status).toBe(403); });
      expect(((await dbCase()).domainStates as { payment?: string }).payment).not.toBe('SETTLED');
      expect(await c.prisma.surgicalPaymentReceipt.count()).toBe(0);
    });

    const subjectEvent = (over: Record<string, unknown> = {}) => ({ paymentId: 'pay_kp_1', subjectType: 'SURGICAL_CASE', subjectId: caseId, state: 'SUCCEEDED', amountMinor: 5_000, refundedMinor: 0, currency: 'EGP', purpose: 'ORCHESTRATED', bookingId: null, orderRef: null, occurredAt: new Date().toISOString(), ...over });
    const deliver = (ev: object) => (c.get(PayOrchestratorService) as unknown as { dispatchSubjectEvent(e: object): Promise<void> }).dispatchSubjectEvent(ev);

    it('settlement happens only through Kiorly Pay subject events correlated to case, accepted quote, amount and currency; replays are idempotent', async () => {
      await assignAll(); await assess();
      const q = (await issue()).body;
      // before acceptance: no settlement
      await expect(deliver(subjectEvent())).rejects.toBeDefined();
      await post(p1, `/quotations/${q.quotationId}/accept`, {}).expect(201);
      await expect(deliver(subjectEvent({ amountMinor: 1 }))).rejects.toBeDefined();
      await expect(deliver(subjectEvent({ currency: 'USD' }))).rejects.toBeDefined();
      await expect(deliver(subjectEvent({ subjectId: 'unknown_case' }))).rejects.toBeDefined();
      await deliver(subjectEvent({ state: 'FAILED' }));
      expect(((await dbCase()).domainStates as { payment?: string }).payment).not.toBe('SETTLED');
      await deliver(subjectEvent());
      await deliver(subjectEvent()); // replay
      const row = await dbCase();
      expect((row.domainStates as { payment: string }).payment).toBe('PARTIAL');
      expect(await c.prisma.surgicalPaymentReceipt.count({ where: { paymentId: 'pay_kp_1' } })).toBe(1);
      // the same provider event id cannot settle a different case
      const other = (await post(p2, '/cases', { market: 'EG' }).expect(201)).body.id;
      await expect(deliver(subjectEvent({ subjectId: other }))).rejects.toBeDefined();
    });

    it('flag OFF: the Pay consumer changes nothing', async () => {
      await assignAll(); await assess();
      const q = (await issue()).body;
      await post(p1, `/quotations/${q.quotationId}/accept`, {}).expect(201);
      await c.flags.revokeGate('t', 'kiorly.surgical_care', 'test');
      await deliver(subjectEvent());
      expect(await c.prisma.surgicalPaymentReceipt.count()).toBe(0);
      expect(((await dbCase()).domainStates as { payment?: string }).payment).not.toBe('PARTIAL');
    });

    it('clinical escalation is never blocked by a payment state', async () => {
      await assignAll();
      await c.prisma.surgicalCase.update({ where: { id: caseId }, data: { domainStates: { payment: 'REFUND_PENDING' } } });
      await post(p1, `/cases/${caseId}/complication`, {}).expect(201);
      expect((await dbCase()).journeyStatus).toBe('COMPLICATION_ESCALATED');
    });
  });
});

/** Route list from the Nest metadata of both controllers (path + method), with :params replaced by synthetic ids. */
function routesOf(): Array<{ method: 'get' | 'post'; path: string }> {
  const out: Array<{ method: 'get' | 'post'; path: string }> = [];
  for (const ctl of [SurgicalCareController, SurgicalTravelController]) {
    const base = Reflect.getMetadata('path', ctl) as string;
    for (const name of Object.getOwnPropertyNames(ctl.prototype)) {
      if (name === 'constructor') continue;
      const fn = (ctl.prototype as unknown as Record<string, object>)[name]!;
      const m = Reflect.getMetadata('method', fn) as number | undefined;
      const p = Reflect.getMetadata('path', fn) as string | undefined;
      if (m === undefined || p === undefined) continue;
      out.push({ method: m === 0 ? 'get' : 'post', path: `/${base}/${p}`.replace(/:[A-Za-z]+/g, 'x1') });
    }
  }
  return out;
}
