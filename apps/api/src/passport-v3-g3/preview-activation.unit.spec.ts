import { egOverlayConfig, egOverlayModes, EG_OVERLAY_RULES, SlotBook, acceptNewQuote, commissionEligible, directCareAfter, mayPublishListing, newCheckout, onPaymentCallback, onProviderSuspended, onQuoteChange, onVisibilityRollback, optIn, participationMove, pauseEffects, reconcile, reservationSource, startPayment, tickExpiry, type OptInInput } from './activation-core';
import { seal } from './config-core';
import { fixturePersonas, previewConfig, syntheticPopulation } from './preview-core';
import { evaluateModule, type ConfigDoc, type EvalContext } from './visibility-core';

const NOW = new Date('2026-12-19T10:00:00Z');
const personas = fixturePersonas('test', egOverlayModes);
const P = (n: string): EvalContext => personas.find((p) => p.name === n)!.ctx;
const overlay = egOverlayConfig(1, NOW);

describe('s08 Egyptian TEST overlay (fixture only)', () => {
  it('doctors and dental active, lab invite only, imaging/pharmacy/nursing coming soon, second district unavailable, UAE and Saudi hidden', () => {
    const v = (c: EvalContext) => evaluateModule(overlay, 'DISCOVER', c).visibility;
    expect(v(P('new-independent-user'))).toBe('ACTIVE');
    expect(v({ ...P('new-independent-user'), vertical: 'dental' })).toBe('ACTIVE');
    expect(v(P('lab-invite-only-invited'))).toBe('INVITE_ONLY');
    expect(v({ ...P('lab-invite-only-invited'), invited: false })).toBe('HIDDEN');
    for (const vert of ['imaging', 'pharmacy', 'nursing']) expect(v({ ...P('new-independent-user'), vertical: vert, marketMode: egOverlayModes('EG', vert, 'nasr-city') })).toBe('COMING_SOON');
    for (const vert of ['doctor', 'dental', 'lab', 'imaging', 'pharmacy', 'nursing']) expect(v({ ...P('second-district'), vertical: vert, marketMode: egOverlayModes('EG', vert, 'maadi'), invited: true })).toBe('HIDDEN');
    expect(v(P('uae-patient'))).toBe('HIDDEN'); expect(v(P('saudi-patient'))).toBe('HIDDEN'); expect(v(P('traveller-egypt-patient-in-uae'))).toBe('HIDDEN');
  });
  it('commerce only where active; teaser never offers booking; old build is not forced to update', () => {
    expect(evaluateModule(overlay, 'DISCOVER', P('new-independent-user')).allowNewCommerce).toBe(true);
    const soon = evaluateModule(overlay, 'DISCOVER', { ...P('new-independent-user'), vertical: 'imaging', marketMode: 'DISABLED' });
    expect(soon.nav).toBe('TEASER'); expect(soon.allowNewCommerce).toBe(false);
    expect(evaluateModule(overlay, 'PASSPORT', P('old-build')).visibility).toBe('ACTIVE');
    expect(overlay.rules).toHaveLength(EG_OVERLAY_RULES.length);
  });
  it('services, regions are independent: pausing one vertical leaves the other', () => {
    const paused = seal({ ...overlay, version: 2, rules: [...overlay.rules, { id: 'pause-dental', module: 'DISCOVER', visibility: 'PAUSED', scope: { env: 'test', country: 'EG', vertical: 'dental' } }] });
    expect(evaluateModule(paused, 'DISCOVER', { ...P('new-independent-user'), vertical: 'dental' }).visibility).toBe('PAUSED');
    expect(evaluateModule(paused, 'DISCOVER', P('new-independent-user')).visibility).toBe('ACTIVE');
  });
});

describe('s07 preview', () => {
  const pop = syntheticPopulation(7, 3000, 'test', egOverlayModes);
  const input = (cand: ConfigDoc, cur: ConfigDoc | null = overlay) => ({ current: cur, candidate: cand, population: pop, personas, now: NOW, owner: 'ops-1', reason: 'widen to Maadi doctors' });
  it('is deterministic and counts the impacted synthetic audience', () => {
    const cand = seal({ ...overlay, version: 2, effectiveAt: NOW.toISOString(), rules: overlay.rules.filter((r) => r.id !== 'eg-maadi-unavailable') });
    const a = previewConfig(input(cand)); const b = previewConfig(input(cand));
    expect(a).toEqual(b); expect(a.population).toBe(3000);
    expect(a.diff.removed).toEqual(['eg-maadi-unavailable']);
  });
  it('widening needs a second approver; narrowing and kill switch do not; releasing a kill does', () => {
    const wider = seal({ ...overlay, version: 2, rules: [...overlay.rules.filter((r) => r.id !== 'ae-hidden'), { id: 'ae-open', module: 'DISCOVER', visibility: 'WAITLIST', scope: { env: 'test', country: 'AE' } }] });
    const w = previewConfig(input(wider)); expect(w.errors).toEqual([]);
    const killed = seal({ ...overlay, version: 2, kill: { modules: ['*'] } });
    const k = previewConfig(input(killed)); expect(k.needsSecondApprover).toBe(false); expect(k.impactedPeople).toBeGreaterThan(0);
    const lift = previewConfig(input(seal({ ...overlay, version: 3, kill: null }), killed)); expect(lift.approvalReasons).toContain('KILL_SWITCH_RELEASE'); expect(lift.needsSecondApprover).toBe(true);
    const open = previewConfig(input(seal({ ...overlay, version: 4 }), seal({ ...overlay, version: 3, rules: [] }))); expect(open.needsSecondApprover).toBe(true);
  });
  it('requires owner, reason, a rising version, bounded expiry and a non past effective time', () => {
    const cand = seal({ ...overlay, version: 1 });
    expect(previewConfig({ ...input(cand), owner: '', reason: '' }).errors).toEqual(expect.arrayContaining(['OWNER_REQUIRED', 'REASON_REQUIRED_MIN_10_CHARS', 'VERSION_MUST_INCREASE']));
    expect(previewConfig(input(seal({ ...overlay, version: 2, effectiveAt: '2026-12-01T00:00:00Z' }))).errors).toContain('EFFECTIVE_TIME_IN_THE_PAST');
    expect(previewConfig(input(seal({ ...overlay, version: 2, effectiveAt: NOW.toISOString(), expiresAt: '2027-03-01T00:00:00Z' }))).errors).toContain('EXPIRY_TOO_FAR');
  });
  it('shows each synthetic persona before and after and records the rollback target', () => {
    const r = previewConfig(input(seal({ ...overlay, version: 2, effectiveAt: NOW.toISOString() })));
    expect(r.personas.map((p) => p.name)).toContain('uae-patient'); expect(r.rollbackTarget).toBe(1);
  });
});

describe('s08 participation: the person chooses', () => {
  const ok: OptInInput = { decisionAllowsParticipation: true, identityVerified: true, basis: 'USER_CHOICE', termsVersionShown: 't2', termsVersionAccepted: 't2', currentTermsVersion: 't2', requiredFields: ['phone', 'city'], onProfile: ['phone'], supplied: ['city'], actingFor: null };
  it('succeeds only with user choice, verified identity, current terms and only the missing fields supplied', () => {
    expect(optIn(ok)).toMatchObject({ ok: true, next: 'OPTED_IN' });
    expect(optIn({ ...ok, basis: 'AUTOMATIC' }).errors).toContain('AUTO_ENROLMENT_FORBIDDEN');
    expect(optIn({ ...ok, basis: 'PASSPORT_ACTIVATION' }).ok).toBe(false);
    expect(optIn({ ...ok, identityVerified: false }).errors).toContain('VERIFIED_IDENTITY_REQUIRED');
    expect(optIn({ ...ok, termsVersionShown: 't1', termsVersionAccepted: 't1' }).errors).toContain('CURRENT_TERMS_MUST_BE_SHOWN_FIRST');
    expect(optIn({ ...ok, termsVersionAccepted: null }).errors).toContain('CURRENT_TERMS_NOT_ACCEPTED');
    expect(optIn({ ...ok, supplied: [] })).toMatchObject({ ok: false, missingFields: ['city'] });
    expect(optIn({ ...ok, decisionAllowsParticipation: false }).errors).toContain('NOT_AVAILABLE_IN_THIS_REGION_OR_SERVICE');
  });
  it('delegation and consent are re-evaluated for a dependent', () => {
    expect(optIn({ ...ok, actingFor: { delegationActive: true, consentCoversMarketplace: true } }).ok).toBe(true);
    expect(optIn({ ...ok, actingFor: { delegationActive: false, consentCoversMarketplace: true } }).errors).toContain('DELEGATION_OR_CONSENT_NOT_VALID_FOR_MARKETPLACE');
    expect(optIn({ ...ok, actingFor: { delegationActive: true, consentCoversMarketplace: false } }).ok).toBe(false);
  });
  it('declining or withdrawing never removes direct care; transitions are legal only along the machine; listings need provider consent', () => {
    expect(directCareAfter('DECLINED')).toEqual({ appointments: true, records: true, receipts: true, payInvoices: true });
    expect(participationMove('NOT_ASKED', 'OPTED_IN').ok).toBe(false); expect(participationMove('TERMS_SHOWN', 'DECLINED').ok).toBe(true); expect(participationMove('OPTED_IN', 'WITHDRAWN').ok).toBe(true);
    expect(mayPublishListing({ providerConsentRecorded: false, approvedListing: true })).toBe(false); expect(mayPublishListing({ providerConsentRecorded: true, approvedListing: true })).toBe(true);
  });
  it('keeps source and agreement per reservation and never turns a historic direct relationship into a commission', () => {
    expect(reservationSource('DISCOVER', 'agr-3', 4)).toEqual({ source: 'DISCOVER', agreementVersion: 'agr-3', configVersion: 4 });
    expect(() => reservationSource('DISCOVER', null, 4)).toThrow();
    const base = { source: 'DISCOVER' as const, agreementVersion: 'agr-3', optedInAt: new Date('2026-12-01'), bookedAt: new Date('2026-12-10'), priorDirectRelationship: false };
    expect(commissionEligible(base).eligible).toBe(true);
    expect(commissionEligible({ ...base, priorDirectRelationship: true }).reason).toBe('HISTORIC_DIRECT_RELATIONSHIP');
    expect(commissionEligible({ ...base, source: 'DIRECT' }).eligible).toBe(false);
    expect(commissionEligible({ ...base, optedInAt: null }).eligible).toBe(false);
  });
});

describe('s08 checkout survives races, changes, late callbacks, suspension and rollback', () => {
  const exp = new Date(NOW.getTime() + 10 * 60_000);
  const co = (id = 'c1', src: 'PORTAL' | 'DISCOVER' = 'DISCOVER') => newCheckout(id, 'slot1', src, 1, 50_000, 1, exp);
  it('last slot: portal and Discover race, first claim wins, loser is offered alternatives, no double booking', () => {
    const book = new SlotBook(); const a = book.claim('slot1', 'portal-1', 'PORTAL'); const b = book.claim('slot1', 'disc-1', 'DISCOVER');
    expect([a.won, b.won]).toEqual([true, false]); expect(b.offerAlternatives).toBe(true); expect(book.ownerOf('slot1')).toBe('portal-1');
    expect(book.claim('slot1', 'portal-1', 'PORTAL').won).toBe(true);
    expect(book.release('slot1', 'disc-1')).toBe(false); expect(book.release('slot1', 'portal-1')).toBe(true); expect(book.claim('slot1', 'disc-1', 'DISCOVER').won).toBe(true);
  });
  it('price change mid checkout needs re-quote and charges nothing at the old price', () => {
    const c = onQuoteChange(co(), { priceVersion: 2, priceMinor: 60_000, eligibilityVersion: 1, eligible: true });
    expect(c.state).toBe('REQUOTE_REQUIRED'); expect(startPayment(c, NOW, true).state).toBe('REQUOTE_REQUIRED'); expect(c.draftPreserved).toBe(true);
    const d = acceptNewQuote(c, { priceVersion: 2, priceMinor: 60_000, eligibilityVersion: 1 }); expect(d).toMatchObject({ state: 'HELD', quotedMinor: 60_000 }); expect(startPayment(d, NOW, true).state).toBe('PAYMENT_PENDING');
  });
  it('eligibility lost before payment blocks; after payment it never undoes a confirmed booking', () => {
    expect(onQuoteChange(co(), { priceVersion: 1, priceMinor: 50_000, eligibilityVersion: 2, eligible: false }).state).toBe('BLOCKED_NEW_COMMERCE');
    const paid = onPaymentCallback(startPayment(co(), NOW, true), { key: 'k', status: 'SUCCEEDED', amountMinor: 50_000, at: NOW }, { slotStillMine: true, slotFreeNow: false, newCommerceAllowed: true });
    expect(paid.state).toBe('CONFIRMED'); expect(onQuoteChange(paid, { priceVersion: 9, priceMinor: 1, eligibilityVersion: 9, eligible: false }).state).toBe('CONFIRMED');
  });
  it('delayed callback: confirmed if slot still free, refund due if lost; duplicates ignored; failure captures nothing', () => {
    const pending = startPayment(co(), NOW, true); const late = new Date(exp.getTime() + 60_000);
    const free = onPaymentCallback(pending, { key: 'k1', status: 'SUCCEEDED', amountMinor: 50_000, at: late }, { slotStillMine: false, slotFreeNow: true, newCommerceAllowed: true });
    expect(free.state).toBe('CONFIRMED'); expect(free.capturedMinor).toBe(50_000);
    const lost = onPaymentCallback(pending, { key: 'k2', status: 'SUCCEEDED', amountMinor: 50_000, at: late }, { slotStillMine: false, slotFreeNow: false, newCommerceAllowed: true });
    expect(lost.state).toBe('REFUND_DUE'); expect(lost.paymentCaptured).toBe(true);
    const dup = onPaymentCallback(free, { key: 'k1', status: 'SUCCEEDED', amountMinor: 50_000, at: late }, { slotStillMine: true, slotFreeNow: true, newCommerceAllowed: true });
    expect(dup.capturedMinor).toBe(50_000); expect(dup.log.at(-1)).toBe('DUPLICATE_CALLBACK_IGNORED');
    expect(onPaymentCallback(pending, { key: 'k3', status: 'FAILED', amountMinor: 0, at: NOW }, { slotStillMine: true, slotFreeNow: false, newCommerceAllowed: true })).toMatchObject({ state: 'HELD', paymentCaptured: false });
  });
  it('hold expiry before payment, and payment not started when commerce is stopped', () => {
    expect(tickExpiry(co(), new Date(exp.getTime() + 1)).state).toBe('EXPIRED'); expect(startPayment(co(), new Date(exp.getTime() + 1), true).state).toBe('EXPIRED');
    expect(startPayment(co(), NOW, false).state).toBe('BLOCKED_NEW_COMMERCE');
  });
  it('provider suspension keeps confirmed appointments with reschedule and refund support; unpaid ones stop', () => {
    const confirmed = { ...co(), state: 'CONFIRMED' as const, paymentCaptured: true, capturedMinor: 50_000 };
    expect(onProviderSuspended(confirmed)).toMatchObject({ state: 'PROVIDER_CANCELLED_SUPPORT', support: 'RESCHEDULE_AND_REFUND_OPTIONS' });
    expect(onProviderSuspended(co())).toMatchObject({ state: 'BLOCKED_NEW_COMMERCE', support: 'NONE' });
    expect(onProviderSuspended({ ...co(), paymentCaptured: true, capturedMinor: 1 }).state).toBe('REFUND_DUE');
  });
  it('rollback or pause during a booking: payment in flight and confirmed continue, a draft is kept and the person is returned safely', () => {
    expect(onVisibilityRollback(startPayment(co(), NOW, true), false)).toMatchObject({ state: 'PAYMENT_PENDING', safeReturn: null });
    expect(onVisibilityRollback(co(), false)).toMatchObject({ state: 'BLOCKED_NEW_COMMERCE', safeReturn: 'HOME_OR_EXISTING_APPOINTMENTS', draftPreserved: true });
    expect(onVisibilityRollback(co(), true).safeReturn).toBeNull();
  });
  it('pause preserves obligations and the books reconcile', () => {
    const e = pauseEffects(); expect(e.preserves).toEqual(expect.arrayContaining(['CONFIRMED_APPOINTMENTS', 'REFUNDS', 'RESULTS', 'COMPLAINTS', 'STATEMENTS', 'RESCHEDULING'])); expect(e.stops).toContain('NEW_MARKETPLACE_BOOKING');
    const ok = reconcile([{ checkoutId: 'a', settledMinor: 50_000, refundedMinor: 0, refundPendingMinor: 0, state: 'CONFIRMED' }, { checkoutId: 'b', settledMinor: 30_000, refundedMinor: 10_000, refundPendingMinor: 20_000, state: 'REFUND_DUE' }]);
    expect(ok).toMatchObject({ settled: 80_000, refunded: 10_000, refundPending: 20_000, netKept: 50_000, balanced: true });
    expect(reconcile([{ checkoutId: 'x', settledMinor: 10, refundedMinor: 20, refundPendingMinor: 0, state: 'CONFIRMED' }]).problems).toEqual(['OVER_REFUND:x']);
    expect(reconcile([{ checkoutId: 'y', settledMinor: 10, refundedMinor: 0, refundPendingMinor: 0, state: 'REFUND_DUE' }]).balanced).toBe(false);
  });
});
