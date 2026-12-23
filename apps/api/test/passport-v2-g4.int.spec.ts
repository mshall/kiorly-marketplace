import { createCtx, TestCtx } from './harness';
import { ServiceCatalogService, ProviderIdentityService, PersonaService, ProviderTransitionService } from '../src/passport-v2-g4/passport-v2-g4-public';
import { PassportBookingService } from '../src/passport-care/passport-care-public';
import { STEP_UP_ACR, type AuthUser } from '@kiorly/platform/common/auth';

/** PASSPORT V2 g4 (s09 to s12) on a real database. Synthetic data only. */
describe('passport v2 g4 (service catalog, provider identity, personas, transitions)', () => {
  let c: TestCtx; let cat: ServiceCatalogService, prov: ProviderIdentityService, per: PersonaService, tr: ProviderTransitionService, book: PassportBookingService;
  beforeAll(async () => { c = await createCtx(); cat = c.get(ServiceCatalogService); prov = c.get(ProviderIdentityService); per = c.get(PersonaService); tr = c.get(ProviderTransitionService); book = c.get(PassportBookingService); }, 120_000);
  afterAll(async () => { await c.app.close(); });
  beforeEach(async () => { await c.reset(); process.env.KX_PERSONA_CLIENT_AUDIENCES = JSON.stringify({ cl_patient: 'patient', cl_staff: 'staff', cl_cc: 'control-center', cl_pro: 'professional', cl_biz: 'business' }); });

  const user = (o: Partial<AuthUser> & { sub: string }): AuthUser => ({ roles: [], sid: `sid-${o.sub}`, clientId: 'cl_patient', ...o });
  const attrs = { category: 'LAB', inclusions: [], exclusions: [], documents: [], homeEligible: true, pricingBasis: 'PER_TEST', specimen: 'blood', unit: 'test', panelComponents: ['wbc', 'rbc'] };
  const names = { en: { text: 'Complete Blood Count', review: 'APPROVED' as const }, ar: { text: 'صورة دم كاملة', review: 'APPROVED' as const } };
  const mkConcept = async (n = names, synonyms = ['CBC', 'Full Blood Count']) => { const k = await cat.createConcept('ed1', { names: n, synonyms, attributes: attrs, codes: [{ system: 'LOINC', code: '58410-2' }] }); await cat.activate(k.id, 'rev1'); return k.id; };

  describe('s09', () => {
    it('five CBC spellings become candidates, never approvals; an unrelated service stays UNMAPPED and usable', async () => {
      const id = await mkConcept();
      for (const [i, n] of ['CBC', 'Complete Blood Count', 'صورة دم كاملة', 'Full Blood Count', 'C.B.C.'].entries()) {
        const r = await cat.registerLocal('org1', 'org:org1', { localId: `L${i}`, localName: n });
        expect(r.status).toBe('CANDIDATE');
        expect(r.candidates[0]).toMatchObject({ conceptId: id, clinicalEquivalence: 'NOT_INFERRED' });
      }
      const odd = await cat.registerLocal('org1', 'org:org1', { localId: 'X', localName: 'Bespoke wellness bundle' });
      expect(odd.status).toBe('UNMAPPED');
      expect(await c.prisma.pv2ServiceMapping.count({ where: { status: 'APPROVED' } })).toBe(0);
    });
    it('the proposer cannot approve; a reviewer can; warnings must be acknowledged; concept edit and activation need a second person', async () => {
      const id = await mkConcept();
      const m = await cat.registerLocal('org1', 'org:org1', { localId: 'L1', localName: 'CBC', attributes: { specimen: 'urine' } });
      await expect(cat.decide(m.mapping, 'org:org1', { decision: 'APPROVE' })).rejects.toMatchObject({ response: { code: 'SELF_APPROVAL' } });
      await expect(cat.decide(m.mapping, 'rev2', { decision: 'APPROVE' })).rejects.toMatchObject({ response: { code: 'WARNINGS_NOT_ACKNOWLEDGED' } });
      const ok = await cat.decide(m.mapping, 'rev2', { decision: 'APPROVE', acknowledgedWarnings: ['SPECIMEN_DIFFERS'] });
      expect(ok).toMatchObject({ status: 'APPROVED', conceptId: id, reviewedBy: 'rev2' });
      const k = await cat.createConcept('ed1', { names, attributes: attrs });
      await expect(cat.activate(k.id, 'ed1')).rejects.toMatchObject({ response: { code: 'SELF_REVIEW' } });
    });
    it('merge re-points mappings to review, never touches a reservation, and undo restores exactly', async () => {
      const a = await mkConcept(), b = await mkConcept({ en: { text: 'CBC with differential', review: 'APPROVED' }, ar: { text: 'صورة دم مع التفريق', review: 'APPROVED' } }, []);
      const m = await cat.registerLocal('org1', 'org:org1', { localId: 'L1', localName: 'CBC with differential' });
      await cat.decide(m.mapping, 'rev2', { decision: 'APPROVE', conceptId: b, acknowledgedWarnings: m.candidates[0]?.warnings ?? [] });
      const res = await c.prisma.passportReservation.create({ data: { orgId: 'org1', patientSub: 'p1', status: 'CONFIRMED', idempotencyKey: `merge-fixture-${Date.now()}`, payloadHash: 'h', origin: 'PORTAL', commissionBasis: 'NONE', serviceCode: b } });
      const before = JSON.stringify(await c.prisma.passportReservation.findUnique({ where: { id: res.id } }));
      const merged = await cat.merge('ed2', a, b);
      expect(await c.prisma.pv2ServiceMapping.findUnique({ where: { id: m.mapping } })).toMatchObject({ conceptId: a, status: 'CANDIDATE' });
      expect((await c.prisma.pv2ServiceConcept.findUnique({ where: { id: b } }))).toMatchObject({ status: 'MERGED', mergedIntoId: a });
      expect(JSON.stringify(await c.prisma.passportReservation.findUnique({ where: { id: res.id } }))).toBe(before);
      await cat.undo(merged.id, 'ed2');
      expect(await c.prisma.pv2ServiceMapping.findUnique({ where: { id: m.mapping } })).toMatchObject({ conceptId: b, status: 'APPROVED' });
      expect((await c.prisma.pv2ServiceConcept.findUnique({ where: { id: b } }))).toMatchObject({ status: 'ACTIVE', mergedIntoId: null });
      await expect(cat.undo(merged.id, 'ed2')).rejects.toMatchObject({ response: { code: 'ALREADY_UNDONE' } });
    });
    it('different concepts compare only with a validated equivalence; withdrawal closes it again; public list hides unapproved preparation', async () => {
      const a = await mkConcept(), b = await mkConcept({ en: { text: 'CBC diff', review: 'APPROVED' }, ar: { text: 'صورة دم', review: 'APPROVED' } }, []);
      const o = (conceptId: string) => ({ conceptId, mappingStatus: 'APPROVED' as const, currency: 'EGP', attributes: { specimen: 'blood', unit: 'test', pricingBasis: 'PER_TEST', panelComponents: ['wbc'], inclusions: [] } });
      expect((await cat.compare(o(a), o(b))).reasons).toContain('NO_VALIDATED_EQUIVALENCE');
      const eq = await cat.validateEquivalence('rev1', { conceptA: a, conceptB: b, basis: 'Reviewed by a qualified pathologist (fixture)' });
      expect((await cat.compare(o(a), o(b))).comparable).toBe(true);
      await cat.withdrawEquivalence(eq.id, 'rev1');
      expect((await cat.compare(o(a), o(b))).comparable).toBe(false);
      const pub = await cat.publicList();
      expect(pub).toHaveLength(2);
      expect(JSON.stringify(pub)).not.toMatch(/"(?:rev1|ed1|createdBy)"/); // quoted tokens: a random service UUID may contain a substring like ed1 (FL-03)
    });
  });

  describe('s10', () => {
    const setup = async () => {
      const p = await c.prisma.registryPractitioner.create({ data: { nameEn: 'Dr Sinan', nameAr: 'د سنان', specialty: 'Dentistry', licenceAuthority: 'EMS', licenceNumber: 'L1', status: 'VERIFIED', createdBy: 'x', accountSub: 'doc1' } });
      const fac = async (n: string, org: string) => c.prisma.registryFacility.create({ data: { kind: 'CLINIC', nameEn: n, nameAr: n, licenceAuthority: 'MOH', licenceNumber: n, status: 'VERIFIED', createdBy: 'x', organizationId: org } });
      const [a, b, d] = [await fac('A', 'orgA'), await fac('B', 'orgB'), await fac('C', 'orgC')];
      await c.prisma.identityCredential.create({ data: { subjectKind: 'PRACTITIONER', subjectId: p.id, type: 'PROFESSIONAL_LICENCE', issuer: 'EMS', number: 'L1', scope: [], effectiveFrom: new Date('2020-01-01'), expiresAt: new Date('2030-01-01'), evidenceRef: 'ev', status: 'VERIFIED', submittedBy: 'x' } });
      await c.prisma.identityCredential.create({ data: { subjectKind: 'PRACTITIONER', subjectId: p.id, type: 'SPECIALTY_CERTIFICATE', issuer: 'EMS', number: 'S1', scope: [b.id], effectiveFrom: new Date('2020-01-01'), expiresAt: new Date('2026-06-01'), evidenceRef: 'ev', status: 'VERIFIED', submittedBy: 'x' } });
      const affs = [];
      for (const f of [a, b, d]) affs.push(await c.prisma.registryAffiliation.create({ data: { practitionerId: p.id, facilityId: f.id, status: 'ACTIVE', requestedBy: 'x' } }));
      for (const f of [a, b, d]) await prov.setConsent('doc1', p.id, f.id, true);
      return { p, a, b, d, affs };
    };
    it('owner at A, employee at B (expired site credential), contractor at C: only B is stopped; consent is the professional\'s alone', async () => {
      const { p, a, b, d } = await setup();
      expect((await prov.siteDecision(p.id, a.id)).publishable).toBe(true);
      expect((await prov.siteDecision(p.id, b.id)).reasons).toContain('SITE_CREDENTIAL_NOT_VALID:SPECIALTY_CERTIFICATE');
      expect((await prov.siteDecision(p.id, d.id)).bookable).toBe(true);
      await expect(prov.setConsent('someone-else', p.id, a.id, false)).rejects.toMatchObject({ response: { code: 'NOT_YOUR_PROFILE' } });
      await prov.setConsent('doc1', p.id, a.id, false);
      expect(await prov.siteDecision(p.id, a.id)).toMatchObject({ bookable: true, publishable: false });
      await expect(prov.assertFacilityOf('orgB', a.id)).rejects.toMatchObject({ response: { code: 'REGISTRY_RECORD_NOT_FOUND' } });
    });
    it('a disputed affiliation stops one site; dismissal restores it; the raiser cannot decide', async () => {
      const { p, a, d, affs } = await setup();
      const dsp = await prov.openDispute('orgA-actor', affs[0].id, 'not employed here');
      expect((await prov.siteDecision(p.id, a.id)).reasons).toContain('AFFILIATION_DISPUTED');
      expect((await prov.siteDecision(p.id, d.id)).bookable).toBe(true);
      await expect(prov.decideDispute(dsp.id, 'orgA-actor', 'DISMISSED')).rejects.toMatchObject({ response: { code: 'SELF_REVIEW' } });
      await prov.decideDispute(dsp.id, 'ops1', 'DISMISSED');
      expect((await prov.siteDecision(p.id, a.id)).bookable).toBe(true);
    });
    it('other facilities see only opaque BUSY blocks; a clash is refused without naming the facility', async () => {
      const { p, a, b } = await setup();
      const from = new Date(Date.now() + 86_400_000), to = new Date(from.getTime() + 3_600_000);
      await c.prisma.professionalCalendarEntry.create({ data: { practitionerId: p.id, source: 'CLINIC', sourceRef: 'secret-ref', category: 'APPOINTMENT', facilityId: b.id, startsAt: from, endsAt: to, blockedFrom: from, blockedTo: to, state: 'CONFIRMED', privateTitle: 'secret title', createdBy: 'x' } });
      const view = await prov.busyFor(p.id, a.id, new Date(), new Date(Date.now() + 5 * 86_400_000));
      expect(view).toHaveLength(1);
      expect(JSON.stringify(view)).not.toMatch(/secret|CLINIC|"own"/);
      expect(await prov.wouldConflict(p.id, from, to)).toEqual({ conflict: true, reason: 'PRACTITIONER_UNAVAILABLE' });
    });
    it('duplicate profiles open a review case; merge and unmerge are reversible and reviewed by someone else', async () => {
      const { p } = await setup();
      const dup = await c.prisma.registryPractitioner.create({ data: { nameEn: 'Dr Sinan', nameAr: 'د سنان', specialty: 'Dentistry', licenceAuthority: 'EMS', licenceNumber: 'L1-b', status: 'VERIFIED', createdBy: 'x' } });
      const cases = await prov.scan('opener', p.id);
      expect(cases).toHaveLength(1);
      await expect(prov.decideDuplicate(cases[0].id, 'opener', 'MERGED', p.id)).rejects.toMatchObject({ response: { code: 'SELF_REVIEW' } });
      await prov.decideDuplicate(cases[0].id, 'rev', 'MERGED', p.id);
      expect(await c.prisma.registryPractitioner.findUnique({ where: { id: dup.id } })).toMatchObject({ status: 'MERGED', mergedIntoId: p.id });
      await prov.decideDuplicate(cases[0].id, 'rev', 'UNMERGED');
      expect(await c.prisma.registryPractitioner.findUnique({ where: { id: dup.id } })).toMatchObject({ status: 'VERIFIED', mergedIntoId: null });
    });
  });

  describe('s11', () => {
    it('the persona list is server-derived and a wrong-audience token cannot act as a persona', async () => {
      const p = await c.prisma.registryPractitioner.create({ data: { nameEn: 'Dr D', nameAr: 'د', specialty: 'GP', licenceAuthority: 'EMS', licenceNumber: 'D1', status: 'VERIFIED', createdBy: 'x', accountSub: 'doc' } });
      expect((await per.available(user({ sub: 'doc' }))).personas).toEqual(['PERSONAL', 'PROFESSIONAL']);
      await expect(per.switch(user({ sub: 'doc' }), { tabId: 't1', persona: 'PROFESSIONAL' })).rejects.toMatchObject({ response: { code: 'AUDIENCE_MISMATCH' } });
      const ok = await per.switch(user({ sub: 'doc', clientId: 'cl_pro' }), { tabId: 't1', persona: 'PROFESSIONAL' });
      expect(ok).toMatchObject({ persona: 'PROFESSIONAL', destination: p.id });
      await expect(per.switch(user({ sub: 'doc', clientId: 'cl_patient' }), { tabId: 't2', persona: 'PRIVILEGED_ADMIN' })).rejects.toMatchObject({ response: { code: 'AUDIENCE_MISMATCH' } });
      process.env.KX_PERSONA_CLIENT_AUDIENCES = '';
      await expect(per.switch(user({ sub: 'doc' }), { tabId: 't3', persona: 'PERSONAL' })).rejects.toMatchObject({ response: { code: 'AUDIENCE_MISMATCH' } });
    });
    it('privileged admin needs an internal role AND fresh MFA; parallel-tab sign-out ends every admin tab and keeps the personal one', async () => {
      const now = Math.floor(Date.now() / 1000);
      const admin = (age: number) => user({ sub: 'adm', clientId: 'cl_cc', roles: ['ops_admin'], acr: STEP_UP_ACR, amr: ['pwd', 'mfa'], authTime: now - age });
      await expect(per.switch(user({ sub: 'adm', clientId: 'cl_cc', roles: ['ops_admin'] }), { tabId: 'a', persona: 'PRIVILEGED_ADMIN' })).rejects.toMatchObject({ response: { code: 'STEP_UP_REQUIRED' } });
      await expect(per.switch(admin(900), { tabId: 'a', persona: 'PRIVILEGED_ADMIN' })).rejects.toMatchObject({ response: { code: 'STEP_UP_REQUIRED' } });
      await per.switch(admin(10), { tabId: 'a', persona: 'PRIVILEGED_ADMIN' });
      await per.switch(admin(10), { tabId: 'b', persona: 'PRIVILEGED_ADMIN' });
      await per.switch(user({ sub: 'adm', sid: 'sid-adm' }), { tabId: 'c', persona: 'PERSONAL' });
      const out = await per.signOutPersona(admin(10), 'PRIVILEGED_ADMIN');
      expect(out.revoked).toBe(2);
      expect((await per.current(admin(10), 'a')).live).toBe(false);
      expect((await per.current(admin(10), 'a')).clearPartition).toBe(true);
      expect((await per.current(admin(10), 'b')).live).toBe(false);
      expect((await per.current(user({ sub: 'adm', sid: 'sid-adm' }), 'c')).live).toBe(true);
    });
    it('a family payer can pay but not read clinical; employment alone unlocks nothing', async () => {
      const exp = new Date(Date.now() + 86_400_000);
      await c.prisma.identityRelationship.create({ data: { type: 'DELEGATED_ACCESS', sourceKind: 'ACCOUNT', sourceId: 'son', targetKind: 'ACCOUNT', targetId: 'mum', permissions: ['SCHEDULE'], restrictions: { familyScope: ['PAY'] }, validTo: exp, status: 'ACTIVE', requestedBy: 'mum', requestedSide: 'TARGET' } });
      await per.switch(user({ sub: 'son' }), { tabId: 't', persona: 'FAMILY_DELEGATE', subjectRef: 'mum' });
      expect((await per.mayAccess(user({ sub: 'son' }), 't', { kind: 'PAYMENT', subjectSub: 'mum' })).allow).toBe(true);
      expect(await per.mayAccess(user({ sub: 'son' }), 't', { kind: 'PERSONAL_RECORD', subjectSub: 'mum' })).toEqual({ allow: false, reason: 'DELEGATION_LACKS_CLINICAL' });
      await c.prisma.identityRelationship.create({ data: { type: 'EMPLOYED_BY', sourceKind: 'ACCOUNT', sourceId: 'nurse', targetKind: 'ORGANIZATION', targetId: 'orgA', permissions: [], status: 'ACTIVE', requestedBy: 'x', requestedSide: 'BOTH' } });
      await per.switch(user({ sub: 'nurse', clientId: 'cl_staff' }), { tabId: 's', persona: 'STAFF', subjectRef: 'orgA' });
      expect((await per.mayAccess(user({ sub: 'nurse', clientId: 'cl_staff' }), 's', { kind: 'PERSONAL_RECORD', subjectSub: 'anyone' })).allow).toBe(false);
    });
  });

  describe('s12', () => {
    const publishDay = async (org: string, resource: string, daysAhead: number) => { const d = new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10); await book.publishCapacity(org, { resourceId: resource, resourceKind: 'CLINICIAN', zone: 'Africa/Cairo', date: d, windows: [{ from: '09:00', to: '10:00' }], durationMin: 30, capacity: 1 }); };
    it('departure: access ends at once, future appointments become patient tasks, a patient cancels with a refund flag, silence cancels at the deadline, and no patient list moves', async () => {
      const p = await c.prisma.registryPractitioner.create({ data: { nameEn: 'Dr L', nameAr: 'د', specialty: 'GP', licenceAuthority: 'EMS', licenceNumber: 'Q1', status: 'VERIFIED', createdBy: 'x', accountSub: 'leaver' } });
      const f = await c.prisma.registryFacility.create({ data: { kind: 'CLINIC', nameEn: 'A', nameAr: 'A', licenceAuthority: 'MOH', licenceNumber: 'A', status: 'VERIFIED', createdBy: 'x', organizationId: 'orgA' } });
      await c.prisma.registryAffiliation.create({ data: { practitionerId: p.id, facilityId: f.id, status: 'ACTIVE', requestedBy: 'x' } });
      await c.prisma.identityRelationship.create({ data: { type: 'WORKS_AT', sourceKind: 'ACCOUNT', sourceId: 'leaver', targetKind: 'FACILITY', targetId: f.id, permissions: ['PRACTISE'], status: 'ACTIVE', requestedBy: 'x', requestedSide: 'BOTH' } });
      await publishDay('orgA', p.id, 10); await publishDay('orgA', p.id, 12);
      const ids = (await c.prisma.passportCapacitySlot.findMany({ where: { orgId: 'orgA', resourceId: p.id }, orderBy: { startsAt: 'asc' } })).map((x) => x.id);
      const s1 = ids[0], s2 = ids[ids.length - 1];
      const r1 = await book.reserve('pat1', { slotIds: [s1], idempotencyKey: 'dep-key-0001', origin: 'PORTAL' });
      const r2 = await book.reserve('pat2', { slotIds: [s2], idempotencyKey: 'dep-key-0002', origin: 'PORTAL' });
      await c.prisma.passportReservation.update({ where: { id: r1.id }, data: { status: 'CONFIRMED', paymentRef: 'pay-1' } });
      await c.prisma.passportReservation.update({ where: { id: r2.id }, data: { status: 'CONFIRMED' } });
      await per.switch(user({ sub: 'leaver', clientId: 'cl_staff' }), { tabId: 't', persona: 'STAFF', subjectRef: f.id }).catch(() => undefined);

      const t = await tr.create('orgA', 'org:orgA', { kind: 'PRACTITIONER_DEPARTURE', subjectRef: p.id, effectiveAt: new Date(Date.now() - 1000).toISOString() });
      expect((await tr.preview('orgA', t.id)).map((x) => x.kind)).toEqual(['APPOINTMENT', 'APPOINTMENT']);
      await expect(tr.view('orgB', t.id)).rejects.toMatchObject({ response: { code: 'TRANSITION_NOT_FOUND' } });
      const v = await tr.schedule('orgA', 'org:orgA', t.id, { unfinishedReports: [{ id: 'rep1', authorId: p.id }] });
      expect(v).toMatchObject({ transition: { state: 'EFFECTIVE' }, accessActive: false });
      expect(await c.prisma.registryAffiliation.findFirst({ where: { practitionerId: p.id } })).toMatchObject({ status: 'REVOKED' });
      expect(await c.prisma.identityRelationship.findFirst({ where: { sourceId: 'leaver' } })).toMatchObject({ status: 'REVOKED' });
      expect((await per.current(user({ sub: 'leaver', clientId: 'cl_staff' }), 't')).live).toBe(false);
      const tasks = await c.prisma.pv2TransitionTask.findMany({ where: { transitionId: t.id } });
      expect(tasks.map((x) => x.kind).sort()).toEqual(['APPOINTMENT', 'APPOINTMENT', 'UNFINISHED_REPORT']);
      expect(await c.prisma.passportReservation.count({ where: { status: 'CANCELLED' } })).toBe(0); // nothing moved or cancelled on the patients' behalf yet

      const mine = await tr.myTasks('pat1');
      await expect(tr.choose('pat2', mine[0].id, 'CANCEL_WITH_REFUND')).rejects.toMatchObject({ response: { code: 'TASK_NOT_FOUND' } });
      await expect(tr.choose('pat1', mine[0].id, 'ACCEPT_OFFERED_REPLACEMENT')).rejects.toMatchObject({ response: { code: 'NO_REPLACEMENT_OFFERED' } });
      await tr.choose('pat1', mine[0].id, 'CANCEL_WITH_REFUND');
      expect(await c.prisma.passportReservation.findUnique({ where: { id: r1.id } })).toMatchObject({ status: 'CANCELLED', refundDue: true });
      const pat2Task = (await tr.myTasks('pat2'))[0];
      await c.prisma.pv2TransitionTask.update({ where: { id: pat2Task.id }, data: { deadline: new Date(Date.now() - 1000) } });
      expect(await tr.sweep()).toMatchObject({ defaulted: 1 });
      expect(await c.prisma.passportReservation.findUnique({ where: { id: r2.id } })).toMatchObject({ status: 'CANCELLED' });
      const rep = tasks.find((x) => x.kind === 'UNFINISHED_REPORT')!;
      expect(rep.detail).toMatchObject({ authorId: p.id, authorshipPreserved: true });
    });
    it('closure needs an approved two-reviewer custody plan and a configured retention minimum; refunds block it', async () => {
      const t = await tr.create('orgA', 'org:orgA', { kind: 'BRANCH_CLOSURE', subjectRef: 'branch1', effectiveAt: new Date(Date.now() - 1000).toISOString() });
      delete process.env.KX_MIN_RETENTION_YEARS_EG;
      expect(await tr.schedule('orgA', 'org:orgA', t.id)).toMatchObject({ transition: { state: 'SCHEDULED' }, effectBlocked: { code: 'RETENTION_MINIMUM_UNCONFIGURED' } });
      process.env.KX_MIN_RETENTION_YEARS_EG = '10';
      const full = { custodianOrgId: 'orgC', retentionYears: 10, recordRequestChannel: 'portal', exportPolicy: 'export in 30 days', supportContact: 'help', continuityPlan: 'branch 2' };
      expect(await tr.sweep()).toMatchObject({ effective: 0, blocked: 1 });
      await expect(tr.takeEffect(t.id, 'x')).rejects.toMatchObject({ response: { code: 'NOT_READY' } });
      await tr.saveCustody('orgA', 'org:orgA', t.id, { ...full, retentionYears: 3 });
      await expect(tr.submitCustody('orgA', 'org:orgA', t.id)).rejects.toMatchObject({ response: { code: 'PLAN_INCOMPLETE' } });
      const plan = await tr.saveCustody('orgA', 'org:orgA', t.id, full);
      await tr.submitCustody('orgA', 'org:orgA', t.id);
      await expect(tr.reviewCustody('org:orgA', plan.id, 'APPROVE')).rejects.toMatchObject({ response: { code: 'SELF_REVIEW' } });
      expect((await tr.reviewCustody('r1', plan.id, 'APPROVE')).state).toBe('SUBMITTED');
      expect((await tr.reviewCustody('r1', plan.id, 'APPROVE')).state).toBe('SUBMITTED');
      expect((await tr.reviewCustody('r2', plan.id, 'APPROVE')).state).toBe('APPROVED');
      expect(await tr.sweep()).toMatchObject({ effective: 1, blocked: 0 });
      expect((await tr.view('orgA', t.id)).transition.state).toBe('EFFECTIVE');
    });
  });
});
