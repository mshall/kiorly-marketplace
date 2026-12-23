import 'reflect-metadata';
import { createCtx, TestCtx } from '../test/harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';
import { SurgicalCareService } from '../src/surgical-care/surgical-care.service';

/**
 * V4.2 Wave 1 item 7: adversarial tests on the REAL database. Synthetic fixtures only; no PHI, no live Pay, no live travel.
 * Flags are opened only through the fixture gate; production launch stays locked OFF.
 */
type H = { Authorization: string };
const BASE = '/api/v1/surgical-care';

describe('surgical-care V4.2 closure', () => {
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


  const EVIDENCE = (over: Record<string, unknown> = {}) => ({
    credentials: [{ credentialId: 'c1', orgRef: 'org_a', staffRef: 'sub_cl1', kind: 'PROFESSIONAL_LICENCE', issuer: 'syndicate', number: 'X1', status: 'VERIFIED', expiresOn: '2999-01-01' }],
    privilegeRight: { right: 'PERFORM_SURGERY', requires: [{ anyOf: ['PROFESSIONAL_LICENCE'] }] },
    facilityPrivilege: { facilityRef: 'fac_a', procedureRef: 'proc_knee', staffRef: 'sub_cl1', status: 'ACTIVE', validFrom: '2020-01-01', provenance: 'DOCUMENT_VERIFIED' },
    facilityEligibility: { facilityRef: 'fac_a', procedureCategory: 'ORTHOPAEDICS', status: 'APPROVED', provenance: 'DOCUMENT_VERIFIED' },
    checklist: [{ id: 'anaesthesia', kind: 'ANESTHESIA', required: true, completed: true, completedByRole: 'CLINICIAN' }],
    emergencyArrangementConfirmed: true, ...over,
  });
  const ready = async () => {
    await assignAll(); await assess();
    await post(cl1, `/cases/${caseId}/clinical-evidence`, EVIDENCE()).expect(201);
    await post(ops2, `/cases/${caseId}/clinical-evidence/verify`, { identityVerified: true }).expect(201);
    await post(cl1, `/cases/${caseId}/clinical-consent`, { docVersion: 'v1' }).expect(201);
    await post(cl1, `/cases/${caseId}/readiness/approve`, {}).expect(201);
  };
  const accepted = async () => {
    await assignAll(); await assess();
    const q = (await issue()).body;
    await post(p1, `/quotations/${q.quotationId}/accept`, {}).expect(201);
    return q as { quotationId: string; patientPayableMinor: number };
  };
  const svc = () => c.get(SurgicalCareService);
  const pay = (over: Record<string, unknown> = {}) => svc().onPaySubjectEvent({ paymentId: 'pay_1', subjectId: caseId, state: 'SUCCEEDED', amountMinor: 50_000, refundedMinor: 0, currency: 'EGP', ...over } as never);
  const net = async () => (await c.prisma.surgicalPaymentEntry.aggregate({ where: { caseId }, _sum: { amountMinor: true } }))._sum.amountMinor ?? 0;
  const payState = async () => ((await dbCase()).domainStates as { payment: string }).payment;

  describe('step-up from real token claims', () => {
    it('sensitive ops refuse a token without fresh MFA claims; a client MFA boolean is worthless', async () => {
      await assignAll();
      const plain = await c.as('adm1', { roles: ['ops_admin'] });
      const stale = await mfa('adm1', ['ops_admin'], 900);
      for (const h of [plain, stale]) {
        const r = await post(h, `/cases/${caseId}/clinician`, { clinicianRef: 'sub_cl2', reason: 'takeover attempt', mfa: true, stepUp: true });
        expect(r.status).toBe(401);
        expect(r.body.code).toBe('STEP_UP_REQUIRED');
        expect((await post(h, '/ops/scopes', { sub: 'sub_tp_a', kind: 'FACILITY', ref: 'fac_a' })).status).toBe(401);
      }
      expect((await dbCase()).clinicianRef).toBe('sub_cl1');
    });
  });

  describe('authorization re-checked under the row lock', () => {
    /** Runs `change` after the pre-check and before the locked section: the deterministic form of the race. */
    const interleave = (change: () => Promise<unknown>) => {
      const s = svc() as unknown as { withCase: (...a: unknown[]) => Promise<unknown> };
      const orig = s.withCase.bind(s);
      const spy = jest.spyOn(s, 'withCase').mockImplementation(async (...a: unknown[]) => { spy.mockRestore(); await change(); return orig(...a); });
    };
    it('a coordinator removed mid-request cannot issue a quotation or place a hold', async () => {
      await assignAll(); await assess();
      const away = () => c.prisma.surgicalCase.update({ where: { id: caseId }, data: { coordinatorRef: 'sub_co2' } });
      interleave(away);
      expect((await issue()).status).toBe(404);
      await c.prisma.surgicalCase.update({ where: { id: caseId }, data: { coordinatorRef: 'sub_co1' } });
      interleave(away);
      const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
      expect((await post(co1, `/cases/${caseId}/facility-hold`, { resourceKey: 'or1', startsAt: at(24), endsAt: at(26), ttlMinutes: 30 })).status).toBe(404);
      expect(await c.prisma.surgicalQuotation.count({ where: { caseId } })).toBe(0);
      expect(await c.prisma.surgicalFacilityHold.count({ where: { caseId } })).toBe(0);
    });
    it('a representative revoked mid-request cannot accept', async () => {
      await assignAll(); await assess();
      const q = (await issue()).body;
      await post(ops, `/cases/${caseId}/representatives`, { sub: 'sub_guardian', role: 'GUARDIAN', scopes: ['QUOTE_ACCEPT'] }).expect(201);
      interleave(() => c.prisma.surgicalCaseRepresentative.updateMany({ where: { caseId }, data: { active: false } }));
      expect((await post(guardian, `/quotations/${q.quotationId}/accept`, {})).status).toBe(404);
      expect((await c.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId: q.quotationId } })).status).toBe('ISSUED');
    });
  });

  describe('clinical evidence registry', () => {
    it('versions are immutable in the database and verification binds to one version', async () => {
      await ready();
      const v = await c.prisma.surgicalEvidenceVersion.findFirstOrThrow({ where: { caseId } });
      await expect(c.prisma.surgicalEvidenceVersion.update({ where: { id: v.id }, data: { dataJson: {} } })).rejects.toThrow(/append-only/);
      await expect(c.prisma.surgicalEvidenceVersion.delete({ where: { id: v.id } })).rejects.toThrow(/append-only/);
      await expect(c.prisma.surgicalEvidenceEvent.deleteMany({ where: { caseId } })).rejects.toThrow(/append-only/);
      await post(cl1, `/cases/${caseId}/clinical-evidence`, EVIDENCE()).expect(201);
      expect((await dbCase()).medicalReadiness).not.toBe('APPROVED');
      expect((await post(cl1, `/cases/${caseId}/readiness/approve`, {})).body.code).toBe('READINESS_EVIDENCE_UNVERIFIED');
    });
    it('a patient whose master identity was suspended after verification cannot be approved as ready (V4.3 section 75)', async () => {
      await assignAll(); await assess();
      await post(cl1, `/cases/${caseId}/clinical-evidence`, EVIDENCE()).expect(201);
      await post(ops2, `/cases/${caseId}/clinical-evidence/verify`, { identityVerified: true }).expect(201);
      await post(cl1, `/cases/${caseId}/clinical-consent`, { docVersion: 'v1' }).expect(201);
      const kupid = 'kupid_surgicaltest1';
      await c.prisma.$executeRaw`INSERT INTO "EmpiMaster" ("kupid","status","createdAt") VALUES (${kupid},'SUSPENDED','2026-01-01T00:00:00.000Z')`;
      await c.prisma.$executeRaw`INSERT INTO "EmpiSubject" ("subjectKey","subjectSub","kupid","createdAt") VALUES ('sub_p1','sub_p1',${kupid},'2026-01-01T00:00:00.000Z')`;
      const r = await post(cl1, `/cases/${caseId}/readiness/approve`, {});
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(r.body)).toMatch(/identity/i);
      expect((await dbCase()).medicalReadiness).not.toBe('APPROVED');
    });
    it('downgrade / revocation withdraws readiness on every case of that clinician and blocks re-approval', async () => {
      await ready();
      expect((await post(cl1, '/clinical-evidence/invalidate', { clinicianRef: 'sub_cl1', kind: 'REVOKED', reason: 'licence suspended' })).status).toBe(403);
      const r = await post(ops, '/clinical-evidence/invalidate', { clinicianRef: 'sub_cl1', kind: 'DOWNGRADED', reason: 'privilege downgraded' }).expect(201);
      expect(r.body.casesReevaluated).toBe(1);
      expect((await dbCase()).medicalReadiness).toBe('PENDING');
      const again = await post(cl1, `/cases/${caseId}/readiness/approve`, {});
      expect(again.body.code).toBe('READINESS_EVIDENCE_REVOKED');
      expect((await post(cl1, `/cases/${caseId}/procedure-phase`, { phase: 'PRE_OPERATIVE' })).status).not.toBe(201);
    });
    it('reassignment invalidates the previous clinician’s evidence', async () => {
      await ready();
      await post(ops, `/cases/${caseId}/clinician`, { clinicianRef: 'sub_cl2', reason: 'specialty mismatch' }).expect(201);
      expect(await c.prisma.surgicalEvidenceEvent.count({ where: { caseId, kind: 'INVALIDATED' } })).toBe(1);
      expect((await dbCase()).medicalReadiness).toBe('PENDING');
    });
  });

  describe('facility resource registry', () => {
    const at = (h: number) => new Date(Date.now() + h * 3_600_000);
    it('refuses unregistered or deactivated resources', async () => {
      await assignAll();
      const slot = { startsAt: at(24).toISOString(), endsAt: at(26).toISOString(), ttlMinutes: 30 };
      expect((await post(co1, `/cases/${caseId}/facility-hold`, { resourceKey: 'invented', ...slot })).body.code).toBe('RESOURCE_NOT_REGISTERED');
      await post(ops, '/ops/facility-resources', { facilityRef: 'fac_a', resourceKey: 'or1', kind: 'THEATRE', active: false }).expect(201);
      expect((await post(co1, `/cases/${caseId}/facility-hold`, { resourceKey: 'or1', ...slot })).body.code).toBe('RESOURCE_NOT_REGISTERED');
      expect((await post(co1, '/ops/facility-resources', { facilityRef: 'fac_a', resourceKey: 'or3', kind: 'THEATRE' })).status).toBe(403);
    });
    it('the database itself refuses overlapping live reservations under concurrency', async () => {
      const row = (i: number) => c.prisma.surgicalFacilityHold.create({ data: { caseId: `raw_${i}`, facilityRef: 'fac_a', resourceKey: 'or1', startsAt: at(24), endsAt: at(26), expiresAt: at(1), createdBy: 'raw' } });
      const rs = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => row(i)));
      expect(rs.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    });
  });

  describe('surgical reservations on the practitioner calendar', () => {
    const entries = () => c.prisma.professionalCalendarEntry.findMany({ where: { source: 'SURGICAL' } });
    const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    const slot = { resourceKey: 'or1', startsAt: at(24), endsAt: at(26), ttlMinutes: 30 };
    const surgeon = () => c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_cl1' } });
    const other = async (startsAt: string, endsAt: string) => c.prisma.professionalCalendarEntry.create({ data: { practitionerId: (await surgeon()).id, source: 'CLINIC', sourceRef: 'busy', category: 'APPOINTMENT', startsAt, endsAt, blockedFrom: startsAt, blockedTo: endsAt, state: 'CONFIRMED', createdBy: 'seed' } });

    it('a hold takes the surgeon\u2019s time, confirm keeps it, cancel frees it', async () => {
      await gate('kiorly.professional_workspace'); await gate('kiorly.professional_calendar');
      await assignAll(); await assess();
      await post(co1, `/cases/${caseId}/facility-hold`, slot).expect(201);
      expect((await entries()).map((e) => e.state)).toEqual(['HELD']);
      await post(co1, `/cases/${caseId}/facility-hold/confirm`).expect(201);
      expect((await entries()).map((e) => e.state)).toEqual(['CONFIRMED']);
      await post(co1, `/cases/${caseId}/facility-hold/cancel`).expect(201);
      expect((await entries()).map((e) => e.state)).toEqual(['CANCELLED']);
    });

    it('a surgeon busy elsewhere refuses the reservation and leaves no facility hold', async () => {
      await gate('kiorly.professional_workspace'); await gate('kiorly.professional_calendar');
      await assignAll(); await assess();
      await other(at(25), at(27));
      expect((await post(co1, `/cases/${caseId}/facility-hold`, slot)).body.code).toBe('PRACTITIONER_NOT_AVAILABLE');
      expect(await c.prisma.surgicalFacilityHold.count({ where: { caseId } })).toBe(0);
    });

    it('with the flag off nothing changes', async () => {
      await assignAll(); await assess();
      await other(at(25), at(27));
      await post(co1, `/cases/${caseId}/facility-hold`, slot).expect(201);
      expect(await entries()).toEqual([]);
    });
  });

  describe('immutable quotation versions', () => {
    it('content of an issued quotation cannot change or be deleted; re-issue is a new revision that names the one it replaces', async () => {
      await assignAll(); await assess();
      const first = (await issue()).body;
      const second = (await issue({ depositRequiredMinor: 6_000 })).body;
      expect(first.revision).toBe(1);
      expect(second).toMatchObject({ revision: 2, supersedesQuotationId: first.quotationId });
      for (const data of [{ patientPayableMinor: 1 }, { linesJson: [] }, { depositRequiredMinor: 1 }, { validUntil: new Date('2999-01-01') }, { quoteHash: 'x' }]) {
        await expect(c.prisma.surgicalQuotation.update({ where: { quotationId: second.quotationId }, data })).rejects.toThrow(/immutable/);
      }
      await expect(c.prisma.surgicalQuotation.delete({ where: { quotationId: first.quotationId } })).rejects.toThrow(/immutable/);
    });
  });

  describe('amending an accepted quotation', () => {
    it('needs a reason and the patient’s acceptance; the old one stays in force until then and settlement is re-measured', async () => {
      const q = await accepted();
      await pay();
      expect((await issue()).status).toBe(409);
      await c.prisma.surgicalPackageTemplate.update({ where: { id: pkgId }, data: { componentsJson: [{ componentId: 'surg', kind: 'MEDICAL', description: 'Surgeon fee', responsibleProviderRef: 'h1', quantity: 1, unitPriceMinor: 60_000, currency: 'EGP', inclusion: 'INCLUDED', clinicallyNecessary: true, mandatory: true, settlementRecipientRef: 'h1', availability: 'AVAILABLE' }] } });
      const next = (await issue({ amendmentReason: 'implant changed' }).then((r) => { expect(r.status).toBe(201); return r; })).body;
      expect((await c.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId: q.quotationId } })).status).toBe('ACCEPTED');
      await post(p1, `/quotations/${next.quotationId}/accept`, {}).expect(201);
      expect((await c.prisma.surgicalQuotation.findUniqueOrThrow({ where: { quotationId: q.quotationId } })).status).toBe('SUPERSEDED');
      expect(await payState()).toBe('PARTIAL');
      await pay({ paymentId: 'pay_diff', amountMinor: 10_000 });
      expect(await payState()).toBe('SETTLED');
    });
  });

  describe('Kiorly Pay lifecycle with ledger allocation', () => {
    it('pending and failed never settle; partial then balance settle; duplicates post once', async () => {
      const q = await accepted();
      await pay({ state: 'PROCESSING' });
      expect(await net()).toBe(0);
      await pay({ paymentId: 'pay_f', state: 'FAILED' });
      expect(await net()).toBe(0);
      await pay({ amountMinor: 5_000 }); await pay({ amountMinor: 5_000 });
      expect(await net()).toBe(5_000);
      expect(await payState()).toBe('PARTIAL');
      await pay({ paymentId: 'pay_2', amountMinor: q.patientPayableMinor - 5_000 });
      expect(await payState()).toBe('SETTLED');
      const entries = await c.prisma.surgicalPaymentEntry.findMany({ where: { caseId } });
      for (const e of entries) expect(Object.values(e.allocationJson as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(e.amountMinor);
      // a late "pending" never regresses a settled payment
      await pay({ state: 'PROCESSING', amountMinor: 5_000 });
      expect((await c.prisma.surgicalPaymentState.findUniqueOrThrow({ where: { paymentId: 'pay_1' } })).state).toBe('SUCCEEDED');
    });
    it('partial refunds, dispute, won, and chargeback move the ledger by deltas only', async () => {
      await accepted();
      await pay();
      await pay({ state: 'PARTIALLY_REFUNDED', refundedMinor: 10_000 });
      await pay({ state: 'PARTIALLY_REFUNDED', refundedMinor: 20_000 }); await pay({ state: 'PARTIALLY_REFUNDED', refundedMinor: 10_000 });
      expect(await net()).toBe(30_000);
      expect(await payState()).toBe('PARTIAL');
      await pay({ state: 'PARTIALLY_REFUNDED', refundedMinor: 20_000, disputeState: 'OPEN' });
      expect(await payState()).toBe('PENDING');
      await pay({ state: 'PARTIALLY_REFUNDED', refundedMinor: 20_000, disputeState: 'WON' });
      expect(await payState()).toBe('PARTIAL');
      await pay({ state: 'REFUNDED', refundedMinor: 50_000, disputeState: 'LOST' });
      expect(await net()).toBe(0);
      expect(await payState()).toBe('REFUNDED');
      expect(await c.prisma.surgicalPaymentEntry.count({ where: { caseId, kind: 'CHARGEBACK' } })).toBe(1);
      await expect(c.prisma.surgicalPaymentEntry.deleteMany({ where: { caseId } })).rejects.toThrow(/append-only/);
    });
    it('a settlement that does not match is recorded as a discrepancy and posts nothing', async () => {
      await accepted();
      await expect(pay({ amountMinor: 123 })).rejects.toThrow();
      expect(await net()).toBe(0);
      expect((await c.prisma.surgicalPaymentState.findUniqueOrThrow({ where: { paymentId: 'pay_1' } })).state).toBe('DISCREPANCY');
    });
    it('finance reads the ledger; unrelated roles do not', async () => {
      await accepted(); await pay();
      const r = await get(fin, `/cases/${caseId}/finance/ledger`).expect(200);
      expect(r.body).toMatchObject({ netPaidMinor: 50_000, currency: 'EGP' });
      expect(JSON.stringify(r.body)).not.toMatch(/intake|evidence/i);
      for (const h of [co2, cl2, tp_a, hp_a]) expect([403, 404]).toContain((await get(h, `/cases/${caseId}/finance/ledger`)).status);
    });
  });

  describe('role workspaces', () => {
    it('each participant gets only their sections, with Arabic and English labels', async () => {
      await ready();
      const view = async (h: H) => (await get(h, `/cases/${caseId}/workspace`).expect(200)).body;
      const patient = await view(p1), clin = await view(cl1), coord = await view(co1), o = await view(ops);
      expect([patient.viewerRole, clin.viewerRole, coord.viewerRole, o.viewerRole]).toEqual(['patient', 'clinician', 'coordinator', 'ops']);
      expect(clin.evidence).toBeDefined(); expect(coord.evidence).toBeUndefined(); expect(patient.evidence).toBeUndefined();
      expect(coord.facility).toBeDefined(); expect(patient.payments).toBeDefined(); expect(clin.payments).toBeUndefined();
      expect(patient.labels.ar.title).toMatch(/[؀-ۿ]/); expect(patient.labels.en.title).toBeTruthy();
    });
  });
});
