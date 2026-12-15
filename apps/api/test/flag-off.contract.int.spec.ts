import { createCtx, futureSlot, productHeaders, seedProvider, TestCtx } from './harness';
import { FLAG_CATALOGUE, KIORLY_OWN_FLAGS } from '../src/control-plane/control-plane-public';

/**
 * Flag-OFF contract (ADR-023, KX-08 §08): for EVERY Kiorly flag, OFF => the capability's NEW-action endpoint answers
 * 403 { code: FEATURE_DISABLED, key, scope }; reads of existing data keep working; reversible with no migration.
 */
describe('flag-OFF contract per Kiorly flag', () => {
  let c: TestCtx;
  let auth: { Authorization: string }; let admin: { Authorization: string }; let admin2: { Authorization: string };
  let pid: string; let doneBooking: string; let confirmedBooking: string;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    c.kiorly.slots = [futureSlot(72), futureSlot(73)];
    pid = await seedProvider(c, { depositAmount: 100 });
    auth = await c.as('sub_amira');
    admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    admin2 = await c.as('adm2', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' });
    const h = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(72) });
    await c.http().post(`/api/v1/bookings/${h.body.id}/confirm`).set(auth).send({ marketplaceConsent: true });
    confirmedBooking = h.body.id;
    const h2 = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(73) });
    await c.http().post(`/api/v1/bookings/${h2.body.id}/confirm`).set(auth).send({ marketplaceConsent: true });
    await c.webhook('COMPLETED', { externalReference: h2.body.id });
    doneBooking = h2.body.id;
  });

  const turnOff = async (key: string, scope: 'GLOBAL' | 'MARKET' = 'GLOBAL') => {
    const body = { scope, ...(scope === 'MARKET' ? { scopeId: 'EG' } : {}), value: 'OFF', reason: 'contract test', ticket: 'T-9', emergency: true };
    await c.http().put(`/api/v1/admin/flags/${key}/values`).set(admin).send(body).expect(200);
  };
  const turnOn = (key: string, scope: 'GLOBAL' | 'MARKET' = 'GLOBAL') =>
    c.http().put(`/api/v1/admin/flags/${key}/values`).set(admin).send({ scope, ...(scope === 'MARKET' ? { scopeId: 'EG' } : {}), value: 'ON', reason: 'restore', ticket: 'T-9' }).expect(200);
  const recordGate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'TEST-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);

  /** flag -> request that performs a NEW action guarded by it */
  const actions: Record<string, () => any> = {
    'kiorex.marketplace': () => c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(74) }),
    'kiorex.pay_deposits': () => c.http().post(`/api/v1/bookings/${confirmedBooking}/deposit-checkout`).set(auth),
    'kiorex.reviews': () => c.http().post(`/api/v1/bookings/${doneBooking}/review`).set(auth).send({ rating: 5 }),
    'kiorex.family_accounts': () => c.http().post('/api/v1/me/dependants').set(auth).send({ nameEn: 'Kid', dateOfBirth: new Date(Date.now() - 3 * 365 * 86400_000).toISOString().slice(0, 10), relationship: 'CHILD' }),
    'kiorex.health_passport': () => c.http().post('/api/v1/me/passport/tokens').set(auth).send({ purpose: 'IDENTITY_SHARE' }),
    'kiorex.record_vault': () => c.http().post('/api/v1/me/vault/uploads').set(auth),
    'kiorex.whatsapp_booking': () => c.http().post('/api/v1/channels/whatsapp/booking-intents'),
    'kiorex.sponsored_listings': () => c.http().get('/api/v1/search/sponsored'),
    'kiorex.pharmacy_orders': () => c.http().post('/api/v1/pharmacy/orders').set(auth),
    'kiorex.workflow_automation': () => c.http().post('/api/v1/admin/automation/executions').set(admin).send({ tenant: 'flagoff', workflowId: 'ops.stale_followup', eventId: `flagoff-${Math.random().toString(36).slice(2, 10)}`, title: 'flag-off probe', dryRun: true }),
    'kiorex.lab_bookings': () => c.http().post('/api/v1/lab/bookings').set(auth),
    'kiorex.identity_relationships': () => c.http().get('/api/v1/identity/relationships').set(auth),
    'kiorex.telemedicine': () => c.http().post('/api/v1/telemedicine/sessions').set(auth),
    'dental.marketplace': () => c.http().get('/api/v1/search/providers?careType=DENTAL'), // KDE: no Dental category/route while OFF
    'dental.patient_app': () => c.http().get('/api/v1/me/dental').set(auth), // Kiorly Dental completion: no dental plan, visits or link while OFF (counsel sign-off needed)
    'kiorex.comms_ingress': () => c.http().post('/api/v1/comms/v1/requests').send({}), // ADR-101: the contract's own 403 COMMS_DISABLED (asserted in comms-ingress.int.spec), not FEATURE_DISABLED
    'kiorex.comms_web_push': () => c.http().post('/api/v1/comms/v1/requests').send({}), // ADR-101 (contracts 1.40.0): OFF degrades (WEB_PUSH unavailable, the chain moves on), asserted in comms-web-push.int.spec; never a 403
    'kiorex.lab_identity_events': () => c.http().get('/api/v1/admin/lab/result-holds/count'), // G-P1-07 (contracts 1.42.0): OFF changes nothing (merges acknowledged, results as before), asserted in lab-identity-events.int.spec; never a 403
    'kiorex.radiology_bookings': () => c.http().get('/api/v1/imaging/facilities').set(auth), // R-P0-10: no centre listed, no booking, no referral stored while OFF
    'kiorex.ai_navigation': () => c.http().post('/api/v1/navigation/symptoms').set(auth).send({ text: 'skin rash' }),
    // Diagnostics programme (ADR-100..104): all launch-locked; the ones that depend on other locked flags record those fixture gates first
    'kiorex.diagnostic_wallet': () => c.http().post('/api/v1/me/wallet/external-reports').set(auth).send({}),
    'kiorex.lab_compare': async () => { await recordGate('kiorex.lab_bookings'); return c.http().get('/api/v1/lab/compare?tests=CBC').set(auth); },
    'kiorex.lab_orders': async () => { await recordGate('kiorex.lab_bookings'); await recordGate('kiorex.telemedicine'); return c.http().post('/api/v1/me/lab-orders/claim-code').set(auth); },
    'kiorex.lab_order_intake': async () => { for (const k of ['kiorex.lab_bookings', 'kiorex.telemedicine', 'kiorex.lab_orders']) await recordGate(k); return c.http().post('/api/v1/lab-orders/intake').send({}); },
    // wc-patient (contracts 1.56.0 S16): no plan or estimate is accepted in the app while OFF (plans are accepted in person)
    'kiorex.patient_plan_acceptance': () => c.http().post('/api/v1/me/care/providers/vp1.x/plans/p1/acceptance').set(auth).send({ planVersion: 1, estimateSha256: 'a'.repeat(64) }),
    // wc-patient (contracts 1.58.0 / 1.59.0): the grant check is a signed product call (OFF = 403 FEATURE_DISABLED after authentication) and the vertical events are acknowledged and
    // recorded when OFF, never refused; both are asserted in vertical-events.int.spec.ts
    'kiorex.vertical_grant_verify': () => c.http().post('/api/v1/vertical/grants/verify').send({}),
    'kiorex.vertical_events': () => c.http().get('/api/v1/health/live'),
    'kiorex.survey_page': () => c.http().get('/api/v1/surveys/sv1notatoken'), // 1.63.0: the shared survey page shows nothing while OFF
    'kiorex.onboarding_kpis': () => c.http().get('/api/v1/admin/onboarding-kpis').set(admin), // OB-19: the funnel dashboard (the alarm scrape keeps working)
    'kiorex.provider_success': () => c.http().get('/api/v1/admin/provider-success').set(admin), // OB-36: dashboard and evaluation
    'kiorex.provider_success_nudges': () => c.http().get('/api/v1/health/live'), // OB-36: OFF sends no reminder (behaviour, tested in test/provider-success.int.spec.ts), never a 403
    'kiorex.patient_feedback': () => c.http().get(`/api/v1/feedback/services/booking/${doneBooking}`).set(auth), // 1.64.0: the review form
    'kiorex.onboarding_document_intelligence': async () => { // N-1: the fixture document reader (409 DOC_INTEL_NOT_CONFIGURED when ON without fixture mode)
      await c.prisma.partnerConnection.upsert({ where: { id: 'pc_flagoff_doc' }, create: { id: 'pc_flagoff_doc', kind: 'CLINIC', orgRef: 'org_flagoff_doc', name: 'Flag-off clinic', statusTokenHash: 'x', status: 'IN_REVIEW' }, update: {} });
      return c.http().post('/api/v1/admin/onboarding/partners/pc_flagoff_doc/document-intelligence').set(admin).send({ documentRef: 'd', mimeType: 'application/pdf', byteLength: 1 });
    },
    'kiorex.provider_ops_center': () => c.http().post('/api/v1/admin/provider-ops/sweep').set(admin).send({}), // OB-15: changes 403 while OFF, reads stay
    'kiorex.provider_provisioning': () => c.http().post('/api/v1/admin/provisioning/applications/pap_flagoff/start').set(admin).send({}), // OB-21 (ON: 404 unknown application)
    'kiorex.enterprise_onboarding': async () => { await recordGate('kiorex.provider_provisioning'); /* parent flag */ return c.http().post('/api/v1/admin/enterprise-onboarding').set(admin).send({ parentApplicationId: 'pap_flagoff' }); }, // OB-21 Mode D
    'kiorex.onboarding_whatsapp': () => c.http().get('/api/v1/health/live'), // N-3: OFF = onboarding updates by e-mail only (degrades, never 403)
    'kiorex.review_ai_moderation': () => c.http().get('/api/v1/health/live'), // 1.64.0: AI second opinion off = lexicon and humans only (degrades, never 403)
    'kiorex.provider_applicant_portal': () => c.http().post('/api/v1/applicant/drafts').set(auth).send({}), // OB-14: no new applications while OFF
    'kiorex.onboarding_ai_consultant': () => c.http().get('/api/v1/health/live'), // OB-35: OFF = the deterministic checklist (degrades, never 403)
    'kiorex.wallet_ocr': async () => { await recordGate('kiorex.diagnostic_wallet'); await recordGate('ai_assistant'); /* parent, launch-locked since contracts 1.70.1 */ return c.http().post('/api/v1/me/wallet/external-reports/x/ocr').set(auth); },
    // ADR-110: activation landing / redeem (depends on Clinic patients.marketplace_acquisition)
    'kiorex.patient_acquisition_activation': async () => {
      await recordGate('patients.marketplace_acquisition');
      return c.http().get('/api/v1/patient-acquisition/activate/kxpa1.notatoken.00');
    },
    // Surgical Care & Medical Travel (programme 2026-12-08) — launch-locked; fixture gates only
    'kiorex.surgical_care': () => c.http().get('/api/v1/surgical-care/procedures?market=EG').set(auth),
    'kiorex.surgical_travel': async () => {
      await recordGate('kiorex.surgical_care');
      return c.http().post('/api/v1/surgical-care/travel/reservations').set(auth).send({
        caseId: 'case_flagoff',
        kind: 'ACCOMMODATION',
        partnerId: 'tp_flagoff',
        payload: { clinicalAssessmentComplete: true, procedureScheduleConfirmed: true, checkIn: '2027-01-10', checkOut: '2027-01-12' },
      });
    },
    'kiorex.revenue_assurance': async () => { await recordGate('kiorex.surgical_care'); return c.http().get('/api/v1/revenue-assurance/agreements').set(admin); },
    // E34 insurance programme 2026-12-08 (contracts 1.81.0): scaffolds stay OFF
    'kiorex.patient_insurance': () => c.http().post('/api/v1/me/insurance/memberships').set(auth).send({ insurerName: 'Test Insurer', memberNumber: '12345678' }),
    'kiorex.insurance_control_center': () => c.http().get('/api/v1/admin/insurance-control/partners').set(admin),
    // V4.2 patient experience: launch-locked, OFF
    'kiorex.resolution_center': () => c.http().get('/api/v1/me/resolution/cases').set(auth),
    'kiorex.patient_care_hub': () => c.http().get('/api/v1/me/care/loops').set(auth),
    // Depth Master 06.04-06.08: launch-locked, OFF
    'kiorex.continuity': () => c.http().get('/api/v1/me/continuity/timeline').set(auth),
    // Professional operating system (identity waves 4 and 5)
    'kiorex.professional_workspace': () => c.http().get('/api/v1/professional/me/home').set(auth),
    'kiorex.professional_profiles': async () => { await recordGate('kiorex.professional_workspace'); return c.http().get('/api/v1/professional/public/practitioners'); },
  };

  it('every Kiorly flag of the catalogue has a contract action (none forgotten)', () => {
    // Rev 2.3 home-visit flags list gate ids (GHV1+GHV2, GPR1) and have their own contract suite: test/flag-off.home-visits.contract.int.spec.ts
    const rev23 = ['kiorex.home_visits', 'kiorex.category.physiotherapy', 'kiorex.category.nursing', 'kiorex.visit_tracking'];
    // Growth flags (contracts 1.10.0) are registered in Wave 1 before any endpoint they guard exists; each package that adds a guarded
    // endpoint adds its OFF contract to its own spec (growth.attribution: B/C, ssr: E, widgets: G, ...). test/growth-flags.int.spec.ts asserts the registrations.
    const growth = KIORLY_OWN_FLAGS.filter((k) => k.startsWith('growth.') || k === 'kiorex.whatsapp_ai_assistant');
    expect(growth.length).toBeGreaterThanOrEqual(10);
    // Patient reliability (contracts 1.66.0) flags list gate ids (GREL1, GREL2) and have their OFF contract in test/reliability.int.spec.ts
    const reliability = ['kiorex.patient_reliability', 'kiorex.valued_patient_badge', 'kiorex.reliability_deposit_rule'];
    // kiorex.professional_calendar guards a behaviour of booking, not a route (OFF = booking unchanged, never a 403): test/professional.int.spec.ts
    // kiorex.revenue_advisor_ai guards only the model's wording of the advisor (OFF = rule-based, never a 403): test/revenue-assurance.int.spec.ts
    const behaviour = ['kiorex.professional_calendar', 'kiorex.revenue_advisor_ai'];
    expect(Object.keys(actions).sort()).toEqual(KIORLY_OWN_FLAGS.filter((k) => !rev23.includes(k) && !growth.includes(k) && !reliability.includes(k) && !behaviour.includes(k)).sort());
    expect(KIORLY_OWN_FLAGS.length).toBe(FLAG_CATALOGUE.filter((f) => f.product === 'kiorex' || f.key === 'dental.marketplace' || f.key === 'dental.patient_app').length);
  });

  const guarded = Object.keys(actions).filter((k) => k !== 'kiorex.ai_navigation' && k !== 'kiorex.comms_ingress' && k !== 'kiorex.comms_web_push' && k !== 'kiorex.lab_identity_events' && k !== 'kiorex.vertical_grant_verify' && k !== 'kiorex.vertical_events' && k !== 'kiorex.review_ai_moderation' && k !== 'kiorex.onboarding_whatsapp' && k !== 'kiorex.onboarding_ai_consultant' && k !== 'kiorex.provider_success_nudges'); // AI degrades to rules instead of 403 (see ai test)

  it.each(guarded)('%s OFF (global) → 403 FEATURE_DISABLED {key, scope}; reversible', async (key) => {
    const meta = FLAG_CATALOGUE.find((f) => f.key === key)!;
    if (meta.launchLocked) await recordGate(key); // fixture-only gate so we test the toggle, not the lock
    const before = await actions[key]();
    expect(before.body?.code).not.toBe('FEATURE_DISABLED'); // ON by default (launch-locked fixture gate recorded)
    await turnOff(key);
    const r = await actions[key]();
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ code: 'FEATURE_DISABLED', scope: 'GLOBAL' });
    expect(r.body.key ?? r.body.blockedBy).toBeTruthy();
    expect(r.body.key).toBe(key);
    await turnOn(key);
    const after = await actions[key]();
    expect(after.body?.code).not.toBe('FEATURE_DISABLED');
  });

  it.each(guarded.filter((k) => FLAG_CATALOGUE.find((f) => f.key === k)!.scopes.includes('MARKET')))('%s OFF at market scope reports scope MARKET', async (key) => {
    if (FLAG_CATALOGUE.find((f) => f.key === key)!.launchLocked) await recordGate(key);
    await turnOff(key, 'MARKET');
    const r = await actions[key]();
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ code: 'FEATURE_DISABLED', key, scope: 'MARKET' });
  });

  it('launch-locked Kiorly flags are OFF by default with scope GATE until evidence is recorded (ADR-024)', async () => {
    for (const key of ['kiorex.pharmacy_orders', 'kiorex.lab_bookings', 'kiorex.telemedicine']) {
      const r = await actions[key]();
      expect(r.status).toBe(403);
      expect(r.body).toMatchObject({ code: 'FEATURE_DISABLED', scope: 'GATE' });
    }
    // with the gate recorded the guard opens (request without a body is then a 400 validation error, not 403)
    await recordGate('kiorex.telemedicine');
    expect((await actions['kiorex.telemedicine']()).status).toBe(400);
  });

  it('dependent flags: kiorex.marketplace OFF also stops kiorex.reviews and kiorex.pay_deposits (dependsOn)', async () => {
    await turnOff('kiorex.marketplace');
    const r = await actions['kiorex.reviews']();
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ code: 'FEATURE_DISABLED', scope: 'DEPENDENCY', blockedBy: 'kiorex.marketplace' });
  });

  it('OFF never hides data: bookings, reviews, vault, profile, dependants, provider profiles stay readable', async () => {
    for (const k of guarded) if (!FLAG_CATALOGUE.find((f) => f.key === k)!.launchLocked) await turnOff(k);
    await c.http().get('/api/v1/bookings').set(auth).expect(200);
    await c.http().get(`/api/v1/bookings/${confirmedBooking}`).set(auth).expect(200);
    await c.http().get(`/api/v1/bookings/${confirmedBooking}/calendar.ics`).set(auth).expect(200);
    await c.http().get('/api/v1/me/vault').set(auth).expect(200);
    await c.http().get('/api/v1/me/dependants').set(auth).expect(200);
    await c.http().get(`/api/v1/providers/${pid}/reviews`).expect(200);
    await c.http().get(`/api/v1/providers/${pid}`).expect(200);
    await c.http().post('/api/v1/me/export').set(auth).expect(200);
  });

  it('in-flight work is honoured when kiorex.marketplace is OFF: confirmed bookings can still be cancelled and Kiorly events still apply', async () => {
    await turnOff('kiorex.marketplace');
    await c.http().post(`/api/v1/bookings/${confirmedBooking}/cancel`).set(auth).send({}).expect(200);
    expect((await c.webhook('COMPLETED', { externalReference: doneBooking })).status).toBe(200);
  });

  it('kiorex.pay_deposits OFF: deposit-required visit types are bookable without a deposit (new intents)', async () => {
    await turnOff('kiorex.pay_deposits');
    const h = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(75) }).expect(201);
    expect(h.body.depositStatus).toBe('NONE');
  });

  it('kiorex.ai_navigation: launch-locked flag OFF → keyword fallback (never an error); safety emergency routing is not a flag', async () => {
    const r = await actions['kiorex.ai_navigation']().expect(200);
    expect(r.body).toMatchObject({ source: 'RULES', ai: false });
    expect(r.body.specialties[0].code).toBe('dermatology');
    await c.http().post('/api/v1/navigation/symptoms').set(auth).send({ text: 'chest pain' }).expect(200).then((x) => expect(x.body.emergency.number).toBe('123'));
  });

  it('product snapshot reflects every Kiorly flag OFF for the Kiorly product', async () => {
    await turnOff('kiorex.reviews');
    const path = '/api/v1/control/v1/flags/snapshot';
    const s = await c.http().get(`${path}?product=kiorex`).set(productHeaders('kiorex', path)).expect(200);
    expect(s.body.flags.find((f: any) => f.key === 'kiorex.reviews').values.global).toBe('OFF');
    void admin2;
  });
});
