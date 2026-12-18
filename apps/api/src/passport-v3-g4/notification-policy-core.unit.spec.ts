import { DEDUPE_WINDOW_MS, LOCK_SCREEN_COPY, buildLockScreenPayload, decideSend, dedupeKey, effectiveLocale, lockScreenViolations, type SendFacts } from './notification-policy-core';
import { newIntentRef } from './link-intent-core';
import { INTENT_KINDS, entryFor } from './route-registry-core';

const AT = new Date('2027-01-10T22:30:00Z');
const base = (o: Partial<SendFacts> = {}): SendFacts => ({ kind: 'LAB_RESULT', locale: 'ar', at: AT, intentExpiresAt: new Date(AT.getTime() + 48 * 3_600_000), alreadySent: false, pushEnabled: true, quiet: null, quietEndsAt: () => null, hasBinding: true, ...o });

describe('notification policy', () => {
  it('lock screen payload is neutral for every kind and locale and carries only the opaque reference', () => {
    for (const k of INTENT_KINDS) for (const l of ['ar', 'en', 'fr', 'es'] as const) {
      const ref = newIntentRef(); const p = buildLockScreenPayload(k, l, ref);
      expect(lockScreenViolations(p)).toEqual([]);
      expect(JSON.stringify({ ...p, data: {}, collapseId: '' })).not.toMatch(/lab|pharm|dental|radiolog|imaging|result|invoice|prescri|nurs|diagnos|\d{4}/i);
      expect(p.data).toEqual({ i: ref, v: 1 });
    }
    expect(Object.keys(LOCK_SCREEN_COPY).sort()).toEqual(['ACTION', 'REMINDER', 'UPDATE']);
  });
  it('the lock screen text of a lab result equals the text of a receipt (the reason for care is not revealed)', () => {
    const r = newIntentRef();
    expect(buildLockScreenPayload('LAB_RESULT', 'en', r).body).toBe(buildLockScreenPayload('PHARMACY_RECEIPT', 'en', r).body);
  });
  it('unreviewed fr and es fall back to English; ar and en stay', () => {
    expect(effectiveLocale('fr')).toBe('en'); expect(effectiveLocale('es')).toBe('en'); expect(effectiveLocale('ar')).toBe('ar');
    expect(buildLockScreenPayload('LAB_RESULT', 'fr', newIntentRef()).body).toBe(LOCK_SCREEN_COPY.UPDATE.en);
  });
  it('the validator rejects health details, extra fields, URLs and raw object ids', () => {
    const ok = buildLockScreenPayload('LAB_RESULT', 'en', newIntentRef());
    expect(lockScreenViolations({ ...ok, body: 'Your HIV test result is ready' }).join()).toMatch(/neutral/);
    expect(lockScreenViolations({ ...ok, subtitle: 'x' }).join()).toMatch(/field not allowed: subtitle/);
    expect(lockScreenViolations({ ...ok, data: { i: ok.data.i, v: 1, resultId: 'r1' } }).join()).toMatch(/data field not allowed: resultId/);
    expect(lockScreenViolations({ ...ok, data: { i: 'https://evil.example/x', v: 1 } }).join()).toMatch(/opaque intent reference/);
    expect(lockScreenViolations(null)).not.toEqual([]);
  });
  it('dedupe: same person, kind, object and window collapse; others do not', () => {
    const a = dedupeKey('s', 'LAB_RESULT', 'o1', AT);
    expect(dedupeKey('s', 'LAB_RESULT', 'o1', new Date(AT.getTime() + 60_000))).toBe(a);
    expect(dedupeKey('s', 'LAB_RESULT', 'o2', AT)).not.toBe(a);
    expect(dedupeKey('t', 'LAB_RESULT', 'o1', AT)).not.toBe(a);
    expect(dedupeKey('s', 'IMAGING_REPORT', 'o1', AT)).not.toBe(a);
    expect(dedupeKey('s', 'LAB_RESULT', 'o1', new Date(AT.getTime() + DEDUPE_WINDOW_MS[entryFor('LAB_RESULT').notify] + 1))).not.toBe(a);
  });
  it('decision order and quiet hours', () => {
    expect(decideSend(base())).toEqual({ action: 'SEND' });
    expect(decideSend(base({ alreadySent: true }))).toEqual({ action: 'SUPPRESS', reason: 'DUPLICATE' });
    expect(decideSend(base({ pushEnabled: false }))).toEqual({ action: 'SUPPRESS', reason: 'PUSH_DISABLED' });
    expect(decideSend(base({ hasBinding: false }))).toEqual({ action: 'SUPPRESS', reason: 'NO_BINDING' });
    expect(decideSend(base({ intentExpiresAt: AT }))).toEqual({ action: 'SUPPRESS', reason: 'INTENT_EXPIRED' });
    const until = new Date('2027-01-11T07:00:00Z');
    const quiet = { startHour: 21, endHour: 9, tzOffsetMinutes: 120 };
    expect(decideSend(base({ quiet, quietEndsAt: () => until }))).toEqual({ action: 'DEFER', until });
    expect(decideSend(base({ quiet, quietEndsAt: () => until, intentExpiresAt: until }))).toEqual({ action: 'SUPPRESS', reason: 'EXPIRED_WHILE_QUIET' });
    expect(decideSend(base({ quiet: null, quietEndsAt: () => until }))).toEqual({ action: 'SEND' });
  });
});
