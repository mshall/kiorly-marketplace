import { describe, expect, it } from '@jest/globals';
import { ALLOWED_ACTIONS, AREAS, currentStatus, decideDispatch, decideJoin, describeArea, NOTICE_VERSION, patientVisible, scopeKey, STATUSES, validateJoin, type DispatchFact } from './coming-soon-core';
import { VISIBILITIES, type Visibility } from './stage-core';

const ok = { market: 'eg', city: 'cairo', district: 'maadi', area: 'LAB_TESTS', kind: 'NOTIFY_ME', interests: ['DENTAL'], noticeVersion: NOTICE_VERSION };

describe('P06 join validation', () => {
  it('normalises and defaults marketing to false', () => {
    const v = validateJoin(ok); expect(v.ok).toBe(true);
    if (v.ok) expect(v.value).toMatchObject({ market: 'EG', city: 'cairo', district: 'maadi', marketingConsent: false });
  });
  it('rejects unknown fields, contacts, free text interests and health-like interests', () => {
    expect(validateJoin({ ...ok, contacts: ['x'] })).toMatchObject({ ok: false, code: 'FIELD_NOT_ALLOWED' });
    expect(validateJoin({ ...ok, interests: ['diabetes'] })).toMatchObject({ ok: false, code: 'INTEREST_NOT_ALLOWED' });
    expect(validateJoin({ ...ok, area: 'CARDIOLOGY' })).toMatchObject({ ok: false, code: 'AREA_INVALID' });
    expect(validateJoin({ ...ok, kind: 'MARKETING' })).toMatchObject({ ok: false, code: 'KIND_INVALID' });
    expect(validateJoin({ ...ok, noticeVersion: 'old' })).toMatchObject({ ok: false, code: 'NOTICE_VERSION_UNKNOWN' });
    expect(validateJoin({ ...ok, marketingConsent: 'yes' })).toMatchObject({ ok: false, code: 'MARKETING_FLAG_INVALID' });
  });
  it('scope key is stable and case-insensitive', () => { expect(scopeKey({ market: 'eg', city: 'Cairo', area: 'DENTAL' })).toBe(scopeKey({ market: 'EG', city: 'cairo', district: '', area: 'DENTAL' })); });
});

describe('P06 availability is honest', () => {
  it('no booking button unless open for this person', () => {
    for (const a of AREAS) for (const v of VISIBILITIES) for (const aud of ['PUBLIC', 'INVITED'] as const) {
      const c = describeArea(a, v, aud);
      if (c.canBook) { expect(v === 'ACTIVE' || ((v === 'BETA' || v === 'INVITE_ONLY') && aud === 'INVITED')).toBe(true); expect(c.canJoin).toBe(false); }
    }
  });
  it('hidden and internal are not listed for patients', () => { expect(patientVisible('HIDDEN')).toBe(false); expect(patientVisible('INTERNAL_TEST')).toBe(false); expect(patientVisible('COMING_SOON')).toBe(true); });
  it('laboratory invite-only: public may ask for early access only; invited person books', () => {
    expect(describeArea('LAB_TESTS', 'INVITE_ONLY', 'PUBLIC')).toMatchObject({ canBook: false, canJoin: true, kindsOffered: ['EARLY_ACCESS'] });
    expect(describeArea('LAB_TESTS', 'INVITE_ONLY', 'INVITED').canBook).toBe(true);
  });
  it('paused and maintenance cannot be joined', () => { for (const v of ['PAUSED', 'MAINTENANCE'] as Visibility[]) expect(describeArea('DENTAL', v, 'PUBLIC').canJoin).toBe(false); });
});

describe('P06 join decision and status', () => {
  it('unverified contact is pending; verified is joined', () => {
    expect(decideJoin('COMING_SOON', 'PUBLIC', 'NOTIFY_ME', false)).toMatchObject({ allowed: true, status: 'PENDING_VERIFICATION' });
    expect(decideJoin('COMING_SOON', 'PUBLIC', 'NOTIFY_ME', true).status).toBe('JOINED');
  });
  it('early access is not offered while merely coming soon', () => { expect(decideJoin('COMING_SOON', 'PUBLIC', 'EARLY_ACCESS', true)).toMatchObject({ allowed: false, reason: 'KIND_NOT_OFFERED' }); });
  it('cannot join an active, hidden or paused scope', () => { for (const v of ['ACTIVE', 'HIDDEN', 'PAUSED'] as Visibility[]) expect(decideJoin(v, 'PUBLIC', 'NOTIFY_ME', true).allowed).toBe(false); });
  it('derived status follows the current scope state', () => {
    expect(currentStatus({ status: 'JOINED', kind: 'NOTIFY_ME' }, 'ACTIVE', 'PUBLIC')).toBe('ELIGIBLE');
    expect(currentStatus({ status: 'JOINED', kind: 'NOTIFY_ME' }, 'HIDDEN', 'PUBLIC')).toBe('UNAVAILABLE');
    expect(currentStatus({ status: 'JOINED', kind: 'NOTIFY_ME' }, null, 'PUBLIC')).toBe('UNAVAILABLE');
    expect(currentStatus({ status: 'INVITED', kind: 'EARLY_ACCESS' }, 'BETA', 'PUBLIC')).toBe('INVITED');
    expect(currentStatus({ status: 'WITHDRAWN', kind: 'NOTIFY_ME' }, 'ACTIVE', 'PUBLIC')).toBe('WITHDRAWN');
    expect(currentStatus({ status: 'PENDING_VERIFICATION', kind: 'NOTIFY_ME' }, 'COMING_SOON', 'PUBLIC')).toBe('PENDING_VERIFICATION');
  });
  it('every status has edit or withdraw paths, and withdrawn can rejoin', () => {
    for (const s of STATUSES) expect(ALLOWED_ACTIONS[s].length).toBeGreaterThan(0);
    expect(ALLOWED_ACTIONS.WITHDRAWN).toContain('REJOIN');
    for (const s of STATUSES) if (s !== 'WITHDRAWN') expect(ALLOWED_ACTIONS[s]).toContain('WITHDRAW');
  });
});

describe('P06 dispatch is decided immediately before a test notification', () => {
  const SK = 'EG|cairo||LAB_TESTS';
  const row = (id: string, o: Partial<DispatchFact> = {}): DispatchFact => ({ id, sub: `s-${id}`, scopeKey: SK, kind: 'NOTIFY_ME', status: 'JOINED', marketingConsent: false, noticeVersion: NOTICE_VERSION, notifiedAt: null, ...o });
  const run = (rows: DispatchFact[], o: { purpose?: 'ONE_TIME_NOTICE' | 'MARKETING'; supp?: string[]; vis?: Visibility | null; cap?: number; kind?: 'ANY' | 'NOTIFY_ME' | 'EARLY_ACCESS' } = {}) =>
    decideDispatch({ scopeKey: SK, kind: o.kind ?? 'ANY', purpose: o.purpose ?? 'ONE_TIME_NOTICE', cap: o.cap ?? 100 }, rows, new Set(o.supp ?? []), () => (o.vis === undefined ? 'ACTIVE' : o.vis), () => 'PUBLIC');
  const reasons = (d: ReturnType<typeof run>) => Object.fromEntries(d.map((x) => [x.id, x.reason ?? 'SEND']));
  it('sends to the eligible and suppresses withdrawn, suppressed, pending, moved, and already notified', () => {
    const d = run([row('a'), row('b', { status: 'WITHDRAWN' }), row('c', { sub: 'supp' }), row('d', { status: 'PENDING_VERIFICATION' }), row('e', { scopeKey: 'EG|giza||LAB_TESTS' }), row('f', { notifiedAt: new Date() })], { supp: ['supp'] });
    expect(reasons(d)).toEqual({ a: 'SEND', b: 'WITHDRAWN', c: 'SUPPRESSED', d: 'PENDING_VERIFICATION', e: 'SCOPE_MOVED', f: 'ALREADY_NOTIFIED' });
  });
  it('withdrawal immediately before dispatch wins over scheduling-time state', () => { expect(run([row('a', { status: 'WITHDRAWN' })])[0].reason).toBe('WITHDRAWN'); });
  it('does not notify when the area is not live for the person now', () => { expect(run([row('a')], { vis: 'COMING_SOON' })[0].reason).toBe('AREA_NOT_ELIGIBLE'); expect(run([row('a')], { vis: null })[0].reason).toBe('AREA_NOT_ELIGIBLE'); });
  it('marketing needs its own consent and a notice is not marketing', () => {
    expect(run([row('a')], { purpose: 'MARKETING' })[0].reason).toBe('MARKETING_NOT_CONSENTED');
    expect(run([row('a', { marketingConsent: true })], { purpose: 'MARKETING' })[0].decision).toBe('WOULD_SEND');
    expect(run([row('a', { marketingConsent: true })])[0].decision).toBe('WOULD_SEND');
  });
  it('one person with two records gets one message; caps apply; kinds filter', () => {
    const d = run([row('a', { sub: 'same' }), row('b', { sub: 'same', kind: 'EARLY_ACCESS' })]);
    expect(reasons(d)).toEqual({ a: 'SEND', b: 'DUPLICATE' });
    expect(reasons(run([row('a'), row('b'), row('c')], { cap: 2 }))).toEqual({ a: 'SEND', b: 'SEND', c: 'CAP_REACHED' });
    expect(run([row('a', { kind: 'EARLY_ACCESS' })], { kind: 'NOTIFY_ME' })[0].reason).toBe('KIND_MISMATCH');
  });
  it('outdated notice versions are not contacted', () => { expect(run([row('a', { noticeVersion: 'x' })])[0].reason).toBe('NOTICE_OUTDATED'); });
});
