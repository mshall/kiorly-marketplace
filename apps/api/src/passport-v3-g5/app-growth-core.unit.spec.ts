import { APP_EVENT_DICTIONARY, computeAppGrowth, consentAllows, MIN_CELL, selectView, suppressCells, validateAppEvent, type AppGrowthCost, type StoredEvent } from './app-growth-core';

const NOW = new Date('2027-03-20T12:00:00Z');
const W = { from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-31T00:00:00Z') };
const at = (s: string) => new Date(`${s}T10:00:00Z`);
const ev = (type: string, subjectRef: string, day: string, props: Record<string, string | boolean> = {}, o: Partial<StoredEvent> = {}): StoredEvent =>
  ({ type, subjectRef, occurredAt: at(day), channel: 'MOBILE', synthetic: false, staff: false, props, market: 'EG', ...o });
const raw = (o: Record<string, unknown> = {}) => ({ eventId: 'evt_00000001', type: 'store.click', version: 1, subject: { kind: 'WEB_VISITOR', id: 'vis_1' }, occurredAt: '2026-12-10T10:00:00Z', channel: 'WEB', market: 'EG', synthetic: false, staff: false, consent: 'GRANTED', props: { store: 'PLAY', landingRef: 'lp_1' }, ...o });
const byId = (r: ReturnType<typeof computeAppGrowth>) => Object.fromEntries(r.metrics.map((m) => [m.id, m]));
const addDays = (day: string, n: number) => new Date(at(day).getTime() + n * 86_400_000).toISOString().slice(0, 10);

describe('v3 s11 safe event validation', () => {
  it('has unique versioned events and a closed envelope', () => {
    expect(new Set(APP_EVENT_DICTIONARY.map((d) => `${d.type}@${d.version}`)).size).toBe(APP_EVENT_DICTIONARY.length);
    expect(validateAppEvent(raw(), NOW)).toMatchObject({ ok: true, props: { store: 'PLAY' } });
    expect(validateAppEvent(raw({ extra: 1 }), NOW)).toMatchObject({ ok: false, code: 'FIELD_NOT_ALLOWED' });
  });
  it.each([
    [{ props: { store: 'PLAY', landingRef: 'lp_1', diagnosis: 'diabetes' } }, 'PROP_BANNED'],
    [{ props: { store: 'PLAY', landingRef: 'lp_1', documentName: 'lab.pdf' } }, 'PROP_BANNED'],
    [{ props: { store: 'PLAY', landingRef: 'lp_1', searchQuery: 'cardiologist near me' } }, 'PROP_BANNED'],
    [{ props: { store: 'PLAY', landingRef: 'lp_1', lat: '30.04' } }, 'PROP_BANNED'],
    [{ props: { store: 'PLAY', landingRef: 'lp_1', district: 'Maadi' } }, 'PROP_BANNED'],
    [{ props: { store: 'PLAY', landingRef: 'lp_1', clinicalNote: 'x' } }, 'PROP_BANNED'],
    [{ props: { store: 'PLAY', landingRef: 'sara@example.com' } }, 'PROP_REF_INVALID'], [{ props: { store: 'PLAY', landingRef: 'https://x.test/?t=abc' } }, 'PROP_REF_INVALID'],
    [{ props: { store: 'PLAY', landingRef: '30.0444,31.2357' } }, 'PROP_REF_INVALID'], [{ props: { store: 'PLAY', landingRef: '+20 100 123 4567' } }, 'PROP_REF_INVALID'],
    [{ props: { store: 'GALAXY', landingRef: 'lp_1' } }, 'PROP_ENUM'], [{ props: { store: 'PLAY' } }, 'PROP_REQUIRED'], [{ props: { store: 'PLAY', landingRef: 'lp_1', x: 1 } }, 'PROP_NOT_IN_DICTIONARY'],
    [{ market: 'Cairo' }, 'MARKET_INVALID'], [{ consent: 'MAYBE' }, 'CONSENT_INVALID'], [{ subject: { kind: 'ACCOUNT', id: 'a' } }, 'SUBJECT_INVALID'],
    [{ occurredAt: '2027-12-01T00:00:00Z' }, 'OCCURRED_AT_IN_FUTURE'], [{ synthetic: undefined }, 'MARKERS_REQUIRED'],
  ])('rejects %j as %s', (patch, code) => { expect(validateAppEvent(raw(patch), NOW)).toMatchObject({ ok: false, code }); });
  it('attribution must be deterministic and consistent: no visitor link without a route, no route without a visitor', () => {
    const fo = (p: Record<string, unknown>) => validateAppEvent(raw({ type: 'app.first_open', subject: { kind: 'INSTALLATION', id: 'inst_1' }, props: p }), NOW);
    expect(fo({ store: 'PLAY', attribution: 'UNAVAILABLE' })).toMatchObject({ ok: true });
    expect(fo({ store: 'PLAY', attribution: 'UNAVAILABLE', visitorRef: 'vis_1' })).toMatchObject({ ok: false, code: 'ATTRIBUTION_INCONSISTENT' });
    expect(fo({ store: 'PLAY', attribution: 'DETERMINISTIC_LINK' })).toMatchObject({ ok: false, code: 'ATTRIBUTION_INCONSISTENT' });
    expect(fo({ store: 'PLAY', attribution: 'FINGERPRINT', visitorRef: 'vis_1' })).toMatchObject({ ok: false, code: 'PROP_ENUM' });
    expect(fo({ store: 'PLAY', attribution: 'DETERMINISTIC_LINK', visitorRef: 'vis_1' })).toMatchObject({ ok: true });
  });
  it('only GRANTED consent is stored', () => { expect(consentAllows('GRANTED')).toBe(true); expect(consentAllows('DENIED')).toBe(false); expect(consentAllows('UNKNOWN')).toBe(false); });
  it('no dictionary property can be a location, a search or a document name', () => {
    for (const d of APP_EVENT_DICTIONARY) for (const k of Object.keys(d.props)) expect(k).not.toMatch(/^(lat|lng|lon|geo\w*|location|search\w*|query|document\w*|diagnos\w*|clinical\w*)$/i);
  });
});

describe('v3 s11 small-cell suppression', () => {
  it('hides cells below k', () => { expect(suppressCells([{ key: 'a', value: 50 }, { key: 'b', value: 3 }, { key: 'c', value: 0 }], MIN_CELL, false)).toEqual([{ key: 'a', value: 50, suppressed: false }, { key: 'b', value: null, suppressed: true }, { key: 'c', value: 0, suppressed: false }]); });
  it('complementary: a single hidden cell with a published total also hides the next smallest', () => {
    const r = suppressCells([{ key: 'a', value: 50 }, { key: 'b', value: 3 }, { key: 'c', value: 20 }], MIN_CELL, true);
    expect(r.filter((c) => c.suppressed).map((c) => c.key).sort()).toEqual(['b', 'c']);
    expect(r.find((c) => c.key === 'a')!.value).toBe(50);
  });
  it('two hidden cells need no complement', () => { expect(suppressCells([{ key: 'a', value: 50 }, { key: 'b', value: 3 }, { key: 'c', value: 2 }], MIN_CELL, true).filter((c) => c.suppressed)).toHaveLength(2); });
});

/** Independent synthetic population: counts are derived from the generator constants, never from the code under test. */
function population() {
  const events: StoredEvent[] = []; const N_VIS = 200; const CLICK = 120; const OPENS_ATTR = 60; const OPENS_UNATTR = 20; const ACTIVATED = 50;
  for (let i = 0; i < N_VIS; i++) events.push(ev('web.landing_view', `vis_${i}`, '2026-12-05', { landingRef: 'lp_1' }, { channel: 'WEB' }));
  for (let i = 0; i < CLICK; i++) events.push(ev('store.click', `vis_${i}`, '2026-12-05', { store: 'PLAY', landingRef: 'lp_1' }, { channel: 'WEB' }));
  for (let i = 0; i < OPENS_ATTR; i++) events.push(ev('app.first_open', `inst_${i}`, '2026-12-06', { store: 'PLAY', attribution: 'DETERMINISTIC_LINK', visitorRef: `vis_${i}` }));
  for (let i = OPENS_ATTR; i < OPENS_ATTR + OPENS_UNATTR; i++) events.push(ev('app.first_open', `inst_${i}`, '2026-12-06', { store: 'APP_STORE', attribution: 'UNAVAILABLE' }));
  // Attributed first open whose visitor never clicked a store button (e.g. a typed referral code): not counted as web-to-app conversion.
  events.push(ev('app.first_open', 'inst_code', '2026-12-06', { store: 'PLAY', attribution: 'REFERRAL_CODE', visitorRef: 'vis_nonclick' }));
  for (let i = 0; i < ACTIVATED; i++) events.push(ev('passport.activated', `acc_${i}`, '2026-12-07', { personRef: `per_${i}` }));
  // Accounts 0..39 first session on 2026-12-07; 0..24 return on day 7; 0..11 on day 30; 0..10 on day 90 (cohort 0..39).
  for (let i = 0; i < 40; i++) {
    const first = '2026-12-07'; const p = { personRef: `per_${i}`, installationRef: `inst_${i}`, deviceRef: `dev_${i % 35}` };
    events.push(ev('app.session', `acc_${i}`, first, p, { occurredAt: new Date(`${first}T08:00:00Z`) }));
    if (i < 25) events.push(ev('app.session', `acc_${i}`, addDays(first, 7), p));
    if (i < 12) events.push(ev('app.session', `acc_${i}`, addDays(first, 30), p));
    if (i < 11) events.push(ev('app.session', `acc_${i}`, addDays(first, 90), p));
  }
  // Late cohort: first session 2026-12-30 -> day 90 (2027-03-30) has not ended before NOW, day 7 and day 30 have.
  for (let i = 100; i < 115; i++) events.push(ev('app.session', `acc_${i}`, '2026-12-30', { personRef: `per_${i}`, installationRef: `inst_${i}`, deviceRef: `dev_${i}` }));
  // Teaser / opt-in
  for (let i = 0; i < 40; i++) events.push(ev('teaser.impression', `acc_${i}`, '2026-12-10', { surface: 'HOME_CARD', personRef: `per_${i}` }));
  for (let i = 0; i < 12; i++) events.push(ev('marketplace.opt_in', `per_${i}`, '2026-12-11', { accountRef: `acc_${i}` }));
  for (let i = 0; i < 15; i++) events.push(ev('waitlist.confirmed', `wl_${i}`, '2026-12-08', { scope: 'EARLY_ACCESS', service: 'DOCTOR' }));
  for (let i = 0; i < 3; i++) events.push(ev('waitlist.withdrawn', `wl_${i}`, '2026-12-09'));
  for (let i = 0; i < 20; i++) events.push(ev('provider.connected', `rel_${i}a`, '2026-12-08', { personRef: `per_${i}`, orgRef: 'org_1' }));
  for (let i = 0; i < 14; i++) events.push(ev('provider.connected', `rel_${i}b`, '2026-12-08', { personRef: `per_${i}`, orgRef: 'org_2' }));
  for (let i = 0; i < 2; i++) events.push(ev('provider.disconnected', `rel_${i}b`, '2026-12-09', { personRef: `per_${i}`, orgRef: 'org_2' }));
  // Bookings: 30 first confirmed, 4 later cancelled, 18 completed.
  for (let i = 0; i < 30; i++) events.push(ev('booking.marketplace_confirmed', `bk_${i}`, '2026-12-12', { personRef: `per_${i}` }));
  for (let i = 0; i < 4; i++) events.push(ev('booking.cancelled', `bk_${i}`, '2026-12-13'));
  for (let i = 10; i < 28; i++) events.push(ev('booking.marketplace_completed', `bk_${i}`, '2026-12-14', { personRef: `per_${i}` }));
  for (let i = 0; i < 6; i++) events.push(ev('booking.marketplace_confirmed', `bk_r${i}`, '2026-12-20', { personRef: `per_${i + 10}` })); // repeat for people 10..15
  for (let i = 0; i < 11; i++) events.push(ev('booking.direct_rebooked', `bk_d${i}`, '2026-12-21', { personRef: `per_${i}`, orgRef: 'org_1' }));
  // Contamination that must not appear in commercial figures.
  for (let i = 0; i < 25; i++) events.push(ev('passport.activated', `acc_syn_${i}`, '2026-12-07', { personRef: `per_syn_${i}` }, { synthetic: true }));
  for (let i = 0; i < 5; i++) events.push(ev('app.session', `acc_staff_${i}`, '2026-12-07', { personRef: `per_staff_${i}`, installationRef: `inst_staff_${i}`, deviceRef: `dev_staff_${i}` }, { staff: true }));
  return events;
}

describe('v3 s11 dashboard totals match independent synthetic counts', () => {
  const r = computeAppGrowth(population(), W, 'COMMERCIAL', { now: NOW, duplicatesDropped: 3, consentDropped: 2 }); const m = byId(r);
  it('web to app counts only deterministic first opens by real store clickers; store clicks are not installs', () => {
    expect(m.web_to_app_conversion).toMatchObject({ status: 'MEASURED', numerator: 60, denominator: 120, value: 0.5 });
    expect(m.first_open_installations!.value).toBe(81); // 60 + 20 + 1 code
    expect(m.attributed_first_opens!.value).toBe(61); expect(m.unattributed_first_opens!.value).toBe(20);
    expect(m.installations_from_historic_downloads).toMatchObject({ status: 'UNAVAILABLE', value: null });
    expect(r.attribution).toMatchObject({ confidence: 'PARTIAL', deterministicRoutesOnly: true });
  });
  it('active units are separated and synthetic and staff are excluded', () => {
    expect(m.passport_activations!.value).toBe(50);
    expect(m.mau_accounts!.value).toBe(55); expect(m.mau_people!.value).toBe(55); expect(m.mau_installations!.value).toBe(55);
    expect(m.mau_devices!.value).toBe(35 + 15); // 40 accounts share 35 devices
    expect(r.exclusions).toMatchObject({ staff: 5, duplicates: 3, consentDropped: 2, cancelledBookings: 4 }); expect(r.exclusions.synthetic).toBe(25);
  });
  it('retention counts mature cohorts only and reports day 90 as not evaluable for an immature cohort', () => {
    expect(m.retention_d7).toMatchObject({ status: 'MEASURED', numerator: 25, denominator: 55 - 0 });
    expect(m.retention_d30).toMatchObject({ numerator: 12, denominator: 55 });
    expect(m.retention_d90).toMatchObject({ numerator: 11, denominator: 40 }); expect(m.retention_d90!.note).toMatch(/15 accounts are not yet mature/);
  });
  it('provider connections net of disconnects, multi-provider, waitlist net of withdrawals', () => {
    expect(m.active_provider_connections!.value).toBe(20 + 14 - 2); expect(m.multi_provider_people!.value).toBe(12);
    expect(m.early_access_entries!.value).toBe(12);
  });
  it('opt-in rate, bookings net of cancellations, repeat and direct rebooking', () => {
    expect(m.marketplace_opt_in_rate).toMatchObject({ numerator: 12, denominator: 40 }); expect(m.marketplace_opt_ins!.value).toBe(12);
    expect(m.first_confirmed_marketplace_bookings!.value).toBe(26 + 0); // people 4..29 (people 0..3 cancelled)
    expect(m.first_completed_marketplace_bookings!.value).toBe(18);
    expect(m.repeat_marketplace_bookings).toMatchObject({ status: 'SUPPRESSED', value: null }); expect(m.direct_rebooking!.value).toBe(11);
  });
  it('the funnel never merges units and never contains a forecast', () => {
    expect(r.forecastsIncluded).toBe(false);
    const f = Object.fromEntries(r.funnel.map((c) => [c.key, c.value]));
    expect(f.store_click_visitors).toBe(120); expect(f.first_open_installations).toBe(81); expect(f.passport_activated_accounts).toBe(50);
  });
  it('TEST_SYNTHETIC view shows only the synthetic traffic and is labelled not commercial', () => {
    const t = computeAppGrowth(population(), W, 'TEST_SYNTHETIC', { now: NOW }); expect(t.label).toBe('TEST_SYNTHETIC_NOT_COMMERCIAL');
    expect(byId(t).passport_activations!.value).toBe(25); expect(selectView(population(), 'TEST_SYNTHETIC').every((e) => e.synthetic && !e.staff)).toBe(true);
  });
});

describe('v3 s11 suppression and unavailable attribution', () => {
  it('small counts are suppressed, empty rates are unavailable, and no unattributed open is guessed into conversion', () => {
    const few: StoredEvent[] = [ev('store.click', 'v1', '2026-12-05', { store: 'PLAY', landingRef: 'lp' }), ev('app.first_open', 'i1', '2026-12-06', { store: 'PLAY', attribution: 'UNAVAILABLE' }), ev('passport.activated', 'a1', '2026-12-07', { personRef: 'p1' })];
    const m = byId(computeAppGrowth(few, W, 'COMMERCIAL', { now: NOW }));
    expect(m.web_to_app_conversion).toMatchObject({ status: 'SUPPRESSED', value: null }); expect(m.passport_activations).toMatchObject({ status: 'SUPPRESSED', value: null });
    expect(m.unattributed_first_opens).toMatchObject({ status: 'SUPPRESSED', value: null });
    expect(m.retention_d7).toMatchObject({ status: 'UNAVAILABLE' });
    expect(computeAppGrowth(few, W, 'COMMERCIAL', { now: NOW }).attribution.confidence).toBe('NONE');
    expect(computeAppGrowth([], W, 'COMMERCIAL', { now: NOW }).attribution.confidence).toBe('NONE');
  });
});

describe('v3 s11 incremental cost per acquired patient needs a comparator', () => {
  const cost = (n: number): AppGrowthCost[] => [{ category: 'MESSAGING', amountMinor: n, occurredAt: at('2026-12-10'), synthetic: false }];
  const cohorts = (nt: number, nh: number, ta: number, ha: number): StoredEvent[] => {
    const out: StoredEvent[] = [];
    for (let i = 0; i < nt; i++) { out.push(ev('cohort.assigned', `t_${i}`, '2026-12-02', { cohort: 'TREATED' })); if (i < ta) out.push(ev('passport.activated', `ta_${i}`, '2026-12-08', { personRef: `t_${i}` })); }
    for (let i = 0; i < nh; i++) { out.push(ev('cohort.assigned', `h_${i}`, '2026-12-02', { cohort: 'HOLDOUT' })); if (i < ha) out.push(ev('passport.activated', `ha_${i}`, '2026-12-08', { personRef: `h_${i}` })); }
    return out;
  };
  it('no cost, no comparator, or no incremental effect give UNAVAILABLE with a reason, never a number', () => {
    expect(byId(computeAppGrowth(cohorts(100, 100, 40, 10), W, 'COMMERCIAL', { now: NOW })).incremental_cost_per_acquired_patient).toMatchObject({ status: 'UNAVAILABLE' });
    expect(byId(computeAppGrowth(cohorts(100, 3, 40, 1), W, 'COMMERCIAL', { now: NOW, costs: cost(100000) })).incremental_cost_per_acquired_patient!.reason).toMatch(/comparator/);
    expect(byId(computeAppGrowth(cohorts(100, 100, 10, 10), W, 'COMMERCIAL', { now: NOW, costs: cost(100000) })).incremental_cost_per_acquired_patient!.reason).toMatch(/measured incremental effect/);
  });
  it('treated 40/100 vs holdout 10/100 gives 30 incremental patients; 90,000 minor units gives 3,000 each', () => {
    const c = byId(computeAppGrowth(cohorts(100, 100, 40, 10), W, 'COMMERCIAL', { now: NOW, costs: cost(90000) })).incremental_cost_per_acquired_patient!;
    expect(c).toMatchObject({ status: 'MEASURED', value: 3000, numerator: 90000, denominator: 30 });
  });
  it('synthetic cost lines are not mixed into commercial figures', () => {
    const synth: AppGrowthCost[] = [{ category: 'MESSAGING', amountMinor: 999999, occurredAt: at('2026-12-10'), synthetic: true }];
    expect(byId(computeAppGrowth(cohorts(100, 100, 40, 10), W, 'COMMERCIAL', { now: NOW, costs: synth })).incremental_cost_per_acquired_patient).toMatchObject({ status: 'UNAVAILABLE' });
  });
});
