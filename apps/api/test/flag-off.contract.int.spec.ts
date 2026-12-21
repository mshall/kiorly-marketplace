import { createCtx, productHeaders, TestCtx } from './harness';
import { FLAG_CATALOGUE, KIORLY_OWN_FLAGS } from '@kiorly/platform/control-plane/control-plane-public';

/**
 * Flag-OFF contract (ADR-023, KX-08 §08): for EVERY Kiorly flag, OFF => the capability's NEW-action endpoint answers
 * 403 { code: FEATURE_DISABLED, key, scope }; reads of existing data keep working; reversible with no migration.
 */
describe('flag-OFF contract per Kiorly flag', () => {
  let c: TestCtx;
  let auth: { Authorization: string }; let admin: { Authorization: string }; let admin2: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    auth = await c.as('sub_amira');
    admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    admin2 = await c.as('adm2', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' });
  });

  const turnOff = async (key: string, scope: 'GLOBAL' | 'MARKET' = 'GLOBAL') => {
    const body = { scope, ...(scope === 'MARKET' ? { scopeId: 'EG' } : {}), value: 'OFF', reason: 'contract test', ticket: 'T-9', emergency: true };
    await c.http().put(`/api/v1/admin/flags/${key}/values`).set(admin).send(body).expect(200);
  };
  const turnOn = (key: string, scope: 'GLOBAL' | 'MARKET' = 'GLOBAL') =>
    c.http().put(`/api/v1/admin/flags/${key}/values`).set(admin).send({ scope, ...(scope === 'MARKET' ? { scopeId: 'EG' } : {}), value: 'ON', reason: 'restore', ticket: 'T-9' }).expect(200);
  const recordGate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'TEST-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);

  /**
   * Stage 4: flags whose capability is a PROVIDER-served route (the provider service owns it; the gateway sends it there). Their route-level contract (403 FEATURE_DISABLED on the new-action endpoint) is
   * parked verbatim in test-two-service/flag-off.contract.int.spec.ts and moves to kiorly-provider-services. Here the same OFF / MARKET / GATE / DEPENDENCY behaviour is asserted on the shared flag
   * service that produces the 403 body, so no flag loses its contract.
   */
  const PROVIDER_FLAGS = ['kiorly.marketplace', 'kiorly.pay_deposits', 'kiorly.sponsored_listings', 'kiorly.pharmacy_orders', 'kiorly.lab_bookings', 'kiorly.telemedicine', 'dental.marketplace', 'dental.patient_app', 'kiorly.radiology_bookings', 'kiorly.patient_plan_acceptance', 'kiorly.vertical_grant_verify', 'kiorly.survey_page', 'kiorly.onboarding_kpis', 'kiorly.provider_success', 'kiorly.onboarding_document_intelligence', 'kiorly.provider_ops_center', 'kiorly.provider_provisioning', 'kiorly.enterprise_onboarding', 'kiorly.provider_applicant_portal', 'kiorly.professional_workspace', 'kiorly.professional_profiles'];

  /** flag -> request that performs a NEW action guarded by it */
  // Reviews and patient feedback are marketplace routes (trust and feedback modules). The flag guard runs before the booking lookup, so an unknown booking id is enough for the OFF contract.
  const actions: Record<string, () => any> = {
    'kiorly.reviews': () => c.http().post('/api/v1/bookings/bk_none/review').set(auth).send({ rating: 5 }),
    'kiorly.patient_feedback': () => c.http().get('/api/v1/feedback/services/booking/bk_none').set(auth), // 1.64.0: the review form
    'kiorly.family_accounts': () => c.http().post('/api/v1/me/dependants').set(auth).send({ nameEn: 'Kid', dateOfBirth: new Date(Date.now() - 3 * 365 * 86400_000).toISOString().slice(0, 10), relationship: 'CHILD' }),
    'kiorly.health_passport': () => c.http().post('/api/v1/me/passport/tokens').set(auth).send({ purpose: 'IDENTITY_SHARE' }),
    'kiorly.record_vault': () => c.http().post('/api/v1/me/vault/uploads').set(auth),
    'kiorly.whatsapp_booking': () => c.http().post('/api/v1/channels/whatsapp/booking-intents'),
    'kiorly.workflow_automation': () => c.http().post('/api/v1/admin/automation/executions').set(admin).send({ tenant: 'flagoff', workflowId: 'ops.stale_followup', eventId: `flagoff-${Math.random().toString(36).slice(2, 10)}`, title: 'flag-off probe', dryRun: true }),
    'kiorly.identity_relationships': () => c.http().get('/api/v1/identity/relationships').set(auth),
    'kiorly.comms_ingress': () => c.http().post('/api/v1/comms/v1/requests').send({}), // ADR-101: the contract's own 403 COMMS_DISABLED (asserted in comms-ingress.int.spec), not FEATURE_DISABLED
    'kiorly.comms_web_push': () => c.http().post('/api/v1/comms/v1/requests').send({}), // ADR-101 (contracts 1.40.0): OFF degrades (WEB_PUSH unavailable, the chain moves on), asserted in comms-web-push.int.spec; never a 403
    'kiorly.lab_identity_events': () => c.http().get('/api/v1/admin/lab/result-holds/count'), // G-P1-07 (contracts 1.42.0): OFF changes nothing (merges acknowledged, results as before), asserted in lab-identity-events.int.spec; never a 403
    'kiorly.ai_navigation': () => c.http().post('/api/v1/navigation/symptoms').set(auth).send({ text: 'skin rash' }),
    // Diagnostics programme (ADR-100..104): all launch-locked; the ones that depend on other locked flags record those fixture gates first
    'kiorly.diagnostic_wallet': () => c.http().post('/api/v1/me/wallet/external-reports').set(auth).send({}),
    'kiorly.lab_compare': async () => { await recordGate('kiorly.lab_bookings'); return c.http().get('/api/v1/lab/compare?tests=CBC').set(auth); },
    'kiorly.lab_orders': async () => { await recordGate('kiorly.lab_bookings'); await recordGate('kiorly.telemedicine'); return c.http().post('/api/v1/me/lab-orders/claim-code').set(auth); },
    'kiorly.lab_order_intake': async () => { for (const k of ['kiorly.lab_bookings', 'kiorly.telemedicine', 'kiorly.lab_orders']) await recordGate(k); return c.http().post('/api/v1/lab-orders/intake').send({}); },
    'kiorly.vertical_events': () => c.http().get('/api/v1/health/live'),
    'kiorly.provider_success_nudges': () => c.http().get('/api/v1/health/live'), // OB-36: OFF sends no reminder (behaviour, tested in test/provider-success.int.spec.ts), never a 403
    'kiorly.onboarding_whatsapp': () => c.http().get('/api/v1/health/live'), // N-3: OFF = onboarding updates by e-mail only (degrades, never 403)
    'kiorly.review_ai_moderation': () => c.http().get('/api/v1/health/live'), // 1.64.0: AI second opinion off = lexicon and humans only (degrades, never 403)
    'kiorly.onboarding_ai_consultant': () => c.http().get('/api/v1/health/live'), // OB-35: OFF = the deterministic checklist (degrades, never 403)
    'kiorly.wallet_ocr': async () => { await recordGate('kiorly.diagnostic_wallet'); await recordGate('ai_assistant'); /* parent, launch-locked since contracts 1.70.1 */ return c.http().post('/api/v1/me/wallet/external-reports/x/ocr').set(auth); },
    // ADR-110: activation landing / redeem (depends on Clinic patients.marketplace_acquisition)
    'kiorly.patient_acquisition_activation': async () => {
      await recordGate('patients.marketplace_acquisition');
      return c.http().get('/api/v1/patient-acquisition/activate/kxpa1.notatoken.00');
    },
    // Surgical Care & Medical Travel (programme 2026-12-08) — launch-locked; fixture gates only
    'kiorly.surgical_care': () => c.http().get('/api/v1/surgical-care/procedures?market=EG').set(auth),
    'kiorly.surgical_travel': async () => {
      await recordGate('kiorly.surgical_care');
      return c.http().post('/api/v1/surgical-care/travel/reservations').set(auth).send({
        caseId: 'case_flagoff',
        kind: 'ACCOMMODATION',
        partnerId: 'tp_flagoff',
        payload: { clinicalAssessmentComplete: true, procedureScheduleConfirmed: true, checkIn: '2027-01-10', checkOut: '2027-01-12' },
      });
    },
    'kiorly.revenue_assurance': async () => { await recordGate('kiorly.surgical_care'); return c.http().get('/api/v1/revenue-assurance/agreements').set(admin); },
    // E34 insurance programme 2026-12-08 (contracts 1.81.0): scaffolds stay OFF
    'kiorly.patient_insurance': () => c.http().post('/api/v1/me/insurance/memberships').set(auth).send({ insurerName: 'Test Insurer', memberNumber: '12345678' }),
    'kiorly.insurance_control_center': () => c.http().get('/api/v1/admin/insurance-control/partners').set(admin),
    // V4.2 patient experience: launch-locked, OFF
    'kiorly.resolution_center': () => c.http().get('/api/v1/me/resolution/cases').set(auth),
    'kiorly.patient_care_hub': () => c.http().get('/api/v1/me/care/loops').set(auth),
    // Depth Master 06.04-06.08: launch-locked, OFF
    'kiorly.continuity': () => c.http().get('/api/v1/me/continuity/timeline').set(auth),
    'kiorly.family_hub': () => c.http().get('/api/v1/me/family-hub/overview').set(auth),
  };

  it('every Kiorly flag of the catalogue has a contract action (none forgotten)', () => {
    // Rev 2.3 home-visit flags list gate ids (GHV1+GHV2, GPR1) and have their own contract suite: test/flag-off.home-visits.contract.int.spec.ts
    const rev23 = ['kiorly.home_visits', 'kiorly.category.physiotherapy', 'kiorly.category.nursing', 'kiorly.visit_tracking'];
    // Growth flags (contracts 1.10.0) are registered in Wave 1 before any endpoint they guard exists; each package that adds a guarded
    // endpoint adds its OFF contract to its own spec (growth.attribution: B/C, ssr: E, widgets: G, ...). test/growth-flags.int.spec.ts asserts the registrations.
    const growth = KIORLY_OWN_FLAGS.filter((k) => k.startsWith('growth.') || k === 'kiorly.whatsapp_ai_assistant');
    expect(growth.length).toBeGreaterThanOrEqual(10);
    // Patient reliability (contracts 1.66.0) flags list gate ids (GREL1, GREL2) and have their OFF contract in test/reliability.int.spec.ts
    const reliability = ['kiorly.patient_reliability', 'kiorly.valued_patient_badge', 'kiorly.reliability_deposit_rule'];
    // kiorly.professional_calendar guards a behaviour of booking, not a route (OFF = booking unchanged, never a 403): test/professional.int.spec.ts
    // kiorly.revenue_advisor_ai guards only the model's wording of the advisor (OFF = rule-based, never a 403): test/revenue-assurance.int.spec.ts
    // control_center.exception_feed_v1 guards a read feed: OFF answers 200 status DISABLED with no items, never a 403 (test/control-center-exception-feed-unit-economics.int.spec.ts)
    const behaviour = ['kiorly.professional_calendar', 'kiorly.revenue_advisor_ai', 'control_center.exception_feed_v1'];
    expect([...Object.keys(actions), ...PROVIDER_FLAGS].sort()).toEqual(KIORLY_OWN_FLAGS.filter((k) => !rev23.includes(k) && !growth.includes(k) && !reliability.includes(k) && !behaviour.includes(k)).sort());
    expect(KIORLY_OWN_FLAGS.length).toBe(FLAG_CATALOGUE.filter((f) => f.product === 'kiorly' || f.key === 'dental.marketplace' || f.key === 'dental.patient_app').length);
  });

  const guarded = Object.keys(actions).filter((k) => k !== 'kiorly.ai_navigation' && k !== 'kiorly.comms_ingress' && k !== 'kiorly.comms_web_push' && k !== 'kiorly.lab_identity_events' && k !== 'kiorly.vertical_grant_verify' && k !== 'kiorly.vertical_events' && k !== 'kiorly.review_ai_moderation' && k !== 'kiorly.onboarding_whatsapp' && k !== 'kiorly.onboarding_ai_consultant' && k !== 'kiorly.provider_success_nudges'); // AI degrades to rules instead of 403 (see ai test)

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

  const ctxFor = (market = 'EG') => ({ market });
  const prepare = async (key: string) => {
    const seen = new Set<string>();
    const walk = async (k: string) => {
      if (seen.has(k)) return; seen.add(k);
      const def = FLAG_CATALOGUE.find((f) => f.key === k)!;
      for (const p of (def as { dependsOn?: readonly string[] }).dependsOn ?? []) await walk(p);
      if (def.launchLocked) await recordGate(k); // fixture-only gate so the toggle is tested, not the lock
    };
    await walk(key);
  };

  // The provider-served flags: the shared flag service answers exactly what the route guard turns into 403 { code: FEATURE_DISABLED, key, scope }.
  it.each(PROVIDER_FLAGS)('%s (provider-served): OFF (global) evaluates OFF with scope GLOBAL; reversible', async (key) => {
    await prepare(key); c.flags.invalidate();
    expect((await c.flags.evaluate(key, ctxFor())).effective).toBe(true); // ON by default (launch-locked: fixture gate recorded)
    await turnOff(key); c.flags.invalidate();
    expect(await c.flags.evaluate(key, ctxFor())).toMatchObject({ effective: false, scope: 'GLOBAL' });
    await turnOn(key); c.flags.invalidate();
    expect((await c.flags.evaluate(key, ctxFor())).effective).toBe(true);
  });

  it.each(PROVIDER_FLAGS.filter((k) => FLAG_CATALOGUE.find((f) => f.key === k)!.scopes.includes('MARKET')))('%s (provider-served): OFF at market scope evaluates OFF with scope MARKET', async (key) => {
    await prepare(key); c.flags.invalidate();
    await turnOff(key, 'MARKET'); c.flags.invalidate();
    expect(await c.flags.evaluate(key, ctxFor())).toMatchObject({ effective: false, scope: 'MARKET' });
  });

  it('launch-locked provider-served flags are OFF by default with scope GATE until evidence is recorded (ADR-024)', async () => {
    for (const key of ['kiorly.pharmacy_orders', 'kiorly.lab_bookings', 'kiorly.telemedicine']) {
      expect(await c.flags.evaluate(key, ctxFor())).toMatchObject({ effective: false, scope: 'GATE' });
    }
    await recordGate('kiorly.telemedicine'); c.flags.invalidate();
    expect((await c.flags.evaluate('kiorly.telemedicine', ctxFor())).effective).toBe(true);
  });

  it('dependent flags: kiorly.marketplace OFF also stops kiorly.reviews and kiorly.pay_deposits (dependsOn)', async () => {
    await turnOff('kiorly.marketplace'); c.flags.invalidate();
    for (const key of ['kiorly.reviews', 'kiorly.pay_deposits']) {
      expect(await c.flags.evaluate(key, ctxFor())).toMatchObject({ effective: false, scope: 'DEPENDENCY', blockedBy: 'kiorly.marketplace' });
    }
  });

  it('dependent flags (route level): kiorly.marketplace OFF also stops kiorly.reviews with scope DEPENDENCY, blockedBy kiorly.marketplace', async () => {
    await turnOff('kiorly.marketplace');
    const r = await actions['kiorly.reviews']();
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ code: 'FEATURE_DISABLED', scope: 'DEPENDENCY', blockedBy: 'kiorly.marketplace' });
  });

  it('OFF never hides data (marketplace reads): vault, dependants, provider reviews and the data export stay readable with every unlocked flag OFF', async () => {
    for (const k of guarded) if (!FLAG_CATALOGUE.find((f) => f.key === k)!.launchLocked) await turnOff(k);
    await c.http().get('/api/v1/me/vault').set(auth).expect(200);
    await c.http().get('/api/v1/me/dependants').set(auth).expect(200);
    await c.http().get('/api/v1/providers/lst_none/reviews').expect(200);
    await c.http().post('/api/v1/me/export').set(auth).expect(200);
  });

  it('kiorly.ai_navigation: launch-locked flag OFF → keyword fallback (never an error); safety emergency routing is not a flag', async () => {
    const r = await actions['kiorly.ai_navigation']().expect(200);
    expect(r.body).toMatchObject({ source: 'RULES', ai: false });
    expect(r.body.specialties[0].code).toBe('dermatology');
    await c.http().post('/api/v1/navigation/symptoms').set(auth).send({ text: 'chest pain' }).expect(200).then((x) => expect(x.body.emergency.number).toBe('123'));
  });

  it('product snapshot reflects every Kiorly flag OFF for the Kiorly product', async () => {
    await turnOff('kiorly.reviews');
    const path = '/api/v1/control/v1/flags/snapshot';
    const s = await c.http().get(`${path}?product=kiorly`).set(productHeaders('kiorly', path)).expect(200);
    expect(s.body.flags.find((f: any) => f.key === 'kiorly.reviews').values.global).toBe('OFF'); // wire name: products still read the legacy key (FLAG_WIRE_KEY_NAMES)
    void admin2;
  });
});
