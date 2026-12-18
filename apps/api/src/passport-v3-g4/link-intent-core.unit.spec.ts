import { decideRedeem, isIntentRef, newIntentRef, previewPublic, refHash, issueWindow, clearOnContextChange, type CallerContext, type IntentFacts } from './link-intent-core';
import { entryFor } from './route-registry-core';

const NOW = new Date('2027-01-10T10:00:00Z');
const later = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
const facts = (o: Partial<IntentFacts> = {}): IntentFacts => ({ kind: 'LAB_RESULT', state: 'ISSUED', expiresAt: later(24), subjectSub: 'sub-a', objectRef: 'obj-1', redeemedBySub: null, minBuild: 1, ...o });
const ctx = (o: Partial<CallerContext> = {}): CallerContext => ({ now: NOW, sub: 'sub-a', persona: 'PERSONAL', subjectRef: 'sub-a', build: null, delegations: [], confirmed: false, ...o });

describe('opaque link intents', () => {
  it('references are random, opaque and hashed for storage', () => {
    const a = newIntentRef(), b = newIntentRef();
    expect(a).not.toBe(b);
    expect(isIntentRef(a)).toBe(true);
    expect(a).not.toMatch(/sub|lab|result|http|\./i);
    expect(refHash(a)).toMatch(/^[0-9a-f]{64}$/);
    for (const bad of ['', 'li_short', 'https://x', `${a}/`, `${a}?a=1`, 'li_' + 'a'.repeat(23), null, 5]) expect(isIntentRef(bad)).toBe(false);
  });
  it('public preview is identical whatever the reference is and discloses nothing', () => {
    expect(previewPublic()).toEqual({ action: 'OPEN_IN_KIORLY', signInRequired: true, webCompletion: true });
    expect(JSON.stringify(previewPublic())).not.toMatch(/LAB|kind|expires|REVOKED|EXPIRED/);
  });
  it('owner opens own object: route returned, nothing executed', () => {
    const r = decideRedeem(facts(), ctx());
    expect(r).toEqual({ ok: true, route: '/results/obj-1', confirmScreen: false, consume: false, replay: false, viaDelegation: false });
  });
  it('signed out: keep only the reference, consume nothing', () => {
    expect(decideRedeem(facts(), ctx({ sub: null, persona: null, subjectRef: null }))).toEqual({ ok: false, code: 'SIGN_IN_REQUIRED', preserve: true });
  });
  it('expired and revoked win over everything, even for the right person', () => {
    expect(decideRedeem(facts({ expiresAt: NOW }), ctx())).toEqual({ ok: false, code: 'EXPIRED' });
    expect(decideRedeem(facts({ state: 'REVOKED' }), ctx())).toEqual({ ok: false, code: 'REVOKED' });
    expect(decideRedeem(facts({ state: 'REVOKED', expiresAt: NOW }), ctx({ sub: null, persona: null, subjectRef: null }))).toEqual({ ok: false, code: 'REVOKED' });
  });
  it('a native client whose app has no destination screen yet, or is below the issued minimum build, is sent to the secure web route; a browser always passes', () => {
    expect(decideRedeem(facts(), ctx({ build: 10 }))).toEqual({ ok: false, code: 'UNSUPPORTED_BUILD', webRoute: '/web/results' }); // lab result: no native screen yet
    expect(decideRedeem(facts({ kind: 'CLINIC_APPOINTMENT', minBuild: 50 }), ctx({ build: 49 }))).toEqual({ ok: false, code: 'UNSUPPORTED_BUILD', webRoute: '/web/appointment' });
    expect(decideRedeem(facts({ kind: 'CLINIC_APPOINTMENT', minBuild: 50 }), ctx({ build: 50 })).ok).toBe(true);
    expect(decideRedeem(facts({ minBuild: 50 }), ctx({ build: null })).ok).toBe(true);
  });
  it('wrong person: no disclosure of the owner, no route', () => {
    const r = decideRedeem(facts(), ctx({ sub: 'sub-b', subjectRef: 'sub-b' }));
    expect(r).toEqual({ ok: false, code: 'WRONG_SUBJECT' });
  });
  it('owner signed in under another context must switch first', () => {
    expect(decideRedeem(facts(), ctx({ persona: 'FAMILY_DELEGATE', subjectRef: 'kid-1' }))).toEqual({ ok: false, code: 'SWITCH_REQUIRED', switchTo: { persona: 'PERSONAL', subjectRef: 'sub-a' } });
    expect(decideRedeem(facts(), ctx({ persona: 'PROFESSIONAL', subjectRef: 'prac-1' })).ok).toBe(false);
  });
  describe('delegated access', () => {
    const del = (scopes: ('PAY' | 'SCHEDULE' | 'CLINICAL')[], validTo: Date | null = null) => [{ principalSub: 'sub-a', scopes, validTo }];
    const me = { sub: 'guardian', persona: 'FAMILY_DELEGATE' as const, subjectRef: 'sub-a' };
    it('needs the right scope, an active delegation, the delegate context and an explicit confirmation', () => {
      expect(decideRedeem(facts(), ctx({ ...me, delegations: del(['CLINICAL']) }))).toEqual({ ok: false, code: 'DELEGATED_CONFIRM_REQUIRED' });
      const ok = decideRedeem(facts(), ctx({ ...me, delegations: del(['CLINICAL']), confirmed: true }));
      expect(ok).toMatchObject({ ok: true, viaDelegation: true, route: '/results/obj-1' });
    });
    it('PAY-only delegation cannot open a result; expired delegation is refused', () => {
      expect(decideRedeem(facts(), ctx({ ...me, delegations: del(['PAY']), confirmed: true }))).toEqual({ ok: false, code: 'DELEGATION_INVALID' });
      expect(decideRedeem(facts(), ctx({ ...me, delegations: del(['CLINICAL'], new Date(NOW.getTime() - 1)), confirmed: true }))).toEqual({ ok: false, code: 'DELEGATION_INVALID' });
    });
    it('a delegate in the wrong context is asked to switch (never rendered silently)', () => {
      expect(decideRedeem(facts(), ctx({ sub: 'guardian', persona: 'PERSONAL', subjectRef: 'guardian', delegations: del(['CLINICAL']), confirmed: true }))).toEqual({ ok: false, code: 'SWITCH_REQUIRED', switchTo: { persona: 'FAMILY_DELEGATE', subjectRef: 'sub-a' } });
    });
    it('no delegation at all is a plain wrong subject', () => {
      expect(decideRedeem(facts(), ctx({ ...me, delegations: [] , confirmed: true }))).toEqual({ ok: false, code: 'WRONG_SUBJECT' });
    });
  });
  describe('one-time claims and confirmation screens', () => {
    const inv = (o: Partial<IntentFacts> = {}) => facts({ kind: 'PROVIDER_INVITE', subjectSub: null, ...o });
    it('opening an invitation shows the confirmation and consumes nothing (a link preview or bot cannot claim it)', () => {
      expect(decideRedeem(inv(), ctx())).toMatchObject({ ok: true, confirmScreen: true, consume: false, route: '/connect/obj-1' });
    });
    it('only the confirmed call consumes; a replay by the same account is idempotent; anyone else is refused', () => {
      expect(decideRedeem(inv(), ctx({ confirmed: true }))).toMatchObject({ ok: true, consume: true });
      expect(decideRedeem(inv({ state: 'REDEEMED', redeemedBySub: 'sub-a' }), ctx({ confirmed: true }))).toMatchObject({ ok: true, replay: true, consume: false });
      expect(decideRedeem(inv({ state: 'REDEEMED', redeemedBySub: 'sub-a' }), ctx({ sub: 'sub-b', subjectRef: 'sub-b', confirmed: true }))).toEqual({ ok: false, code: 'ALREADY_REDEEMED' });
    });
    it('payment and check-in intents lead to a confirmation screen and never execute', () => {
      for (const k of ['PAYMENT_CHECKOUT', 'ARRIVAL_CHECKIN', 'SHARING_CONSENT'] as const) {
        const r = decideRedeem(facts({ kind: k }), ctx());
        expect(r).toMatchObject({ ok: true, confirmScreen: true });
        expect(entryFor(k).confirm).toBe('EXPLICIT');
      }
      // a payment link is not one-time: opening it twice consumes nothing
      expect(decideRedeem(facts({ kind: 'PAYMENT_CHECKOUT' }), ctx({ confirmed: true }))).toMatchObject({ ok: true, consume: false });
    });
    it('marketplace invitation needs a personal context, not a business or staff hat', () => {
      expect(decideRedeem(inv({ kind: 'MARKETPLACE_INVITE' }), ctx({ persona: 'STAFF', subjectRef: 'org-1' }))).toMatchObject({ ok: false, code: 'SWITCH_REQUIRED' });
    });
  });
  it('issue window never exceeds the registry lifetime and can only be shortened', () => {
    expect(issueWindow('ARRIVAL_CHECKIN', NOW).getTime() - NOW.getTime()).toBe(6 * 3_600_000);
    expect(issueWindow('ARRIVAL_CHECKIN', NOW, 99 * 3_600_000).getTime() - NOW.getTime()).toBe(6 * 3_600_000);
    expect(issueWindow('ARRIVAL_CHECKIN', NOW, 60_000).getTime() - NOW.getTime()).toBe(60_000);
    expect(issueWindow('ARRIVAL_CHECKIN', NOW, -5).getTime() - NOW.getTime()).toBe(6 * 3_600_000);
  });
  it('logout and persona change clear the pending reference and push bindings of that context only', () => {
    expect(clearOnContextChange({ ref: 'x', partition: 'p1' }, 'ALL')).toEqual({ clearPending: true, revokePushPartition: 'ALL' });
    expect(clearOnContextChange({ ref: 'x', partition: 'p1' }, { partition: 'p1' })).toEqual({ clearPending: true, revokePushPartition: 'p1' });
    expect(clearOnContextChange({ ref: 'x', partition: 'p1' }, { partition: 'p2' })).toEqual({ clearPending: false, revokePushPartition: 'p2' });
  });
});
