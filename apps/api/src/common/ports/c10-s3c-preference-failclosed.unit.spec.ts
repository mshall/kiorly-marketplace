/**
 * Q-306 C10 slice S3c part 1: the two `NotificationPreference` reads of the Marketplace (`growth/lifecycle/send-gate.service.ts`, `passport-v3-g4/link-notification.service.ts`)
 * go through the comms owner port (`COMMS_OWNER_PORT`, backend-components 0.41.0+) instead of the Prisma delegate, and fail closed: an owner that refuses, times out or answers
 * something malformed means "not enabled", so the send is blocked. A subject without a stored row keeps today's default (the owner answers `source: 'DEFAULT'`, enabled, no own
 * quiet hours). FIXTURE_TESTED, synthetic subjects only.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { commsOwnerPort } from '@kiorly/platform/comms-owner-port';
import { NotificationPreferenceReads, PREFERENCE_UNKNOWN } from './notification-preference-reads';
import { SendGateService, type SendRequest } from '../../growth/lifecycle/send-gate.service';
import { quietWindow, defaultQuiet } from '../../growth/lifecycle/quiet-hours';
import { LinkNotificationService } from '../../passport-v3-g4/link-notification.service';
import { refHash } from '../../passport-v3-g4/link-intent-core';

type Answer = commsOwnerPort.PreferencesAnswer;
const SUB = 'sub-q306';
const ASOF = '2027-03-10T10:00:00.000Z';
const row = (channel: commsOwnerPort.CommsChannel, enabled: boolean, quietStart: number | null = null, quietEnd: number | null = null): Answer =>
  ({ items: [{ channel, enabled, quietStart, quietEnd, source: 'ROW' }], asOf: ASOF });
const byDefault = (channel: commsOwnerPort.CommsChannel): Answer => ({ items: [{ channel, enabled: true, quietStart: null, quietEnd: null, source: 'DEFAULT' }], asOf: ASOF });
const portOf = (answer: () => Promise<unknown>) => ({ getPreferences: jest.fn(answer) }) as unknown as commsOwnerPort.CommsOwnerPort & { getPreferences: jest.Mock };
const unavailable = () => Promise.reject(new commsOwnerPort.CommsOwnerPortError(503, commsOwnerPort.COMMS_OWNER_ERROR.UNAVAILABLE, 'owner timed out', true));
const never = () => new Promise<never>(() => undefined);
const forbiddenDelegate = () => ({ findUnique: jest.fn(async () => { throw new Error('the NotificationPreference delegate must not be read'); }), findMany: jest.fn(async () => { throw new Error('the NotificationPreference delegate must not be read'); }) });

const MALFORMED: Array<[string, () => Promise<unknown>]> = [
  ['a null answer', async () => null],
  ['no items', async () => ({ asOf: ASOF })],
  ['an item for another channel only', async () => row('EMAIL', true)],
  ['a non-boolean enabled', async () => ({ items: [{ channel: 'PUSH', enabled: 'yes', quietStart: null, quietEnd: null, source: 'ROW' }], asOf: ASOF })],
  ['an hour outside 0 to 23', async () => row('PUSH', true, 25, 7)],
  ['a non-integer hour', async () => row('PUSH', true, 21.5, 7)],
];
const FAILURES: Array<[string, () => Promise<unknown>]> = [
  ['the owner is unavailable (typed 503, timeout)', unavailable],
  ['the owner throws an untyped error', () => Promise.reject(new Error('socket hang up'))],
  ['the owner refuses the call (400)', () => Promise.reject(new commsOwnerPort.CommsOwnerPortError(400, commsOwnerPort.COMMS_OWNER_ERROR.BAD_INPUT, 'sub is malformed'))],
  ...MALFORMED,
];

describe('NotificationPreferenceReads: the one Marketplace reader of a channel switch, fail closed', () => {
  it('asks the owner for exactly one subject and one channel', async () => {
    const port = portOf(async () => row('PUSH', true));
    await new NotificationPreferenceReads(port).channel(SUB, 'PUSH');
    expect(port.getPreferences).toHaveBeenCalledTimes(1);
    expect(port.getPreferences).toHaveBeenCalledWith({ sub: SUB, channel: 'PUSH' });
  });

  it('a stored opt-out is not enabled', async () => {
    expect(await new NotificationPreferenceReads(portOf(async () => row('SMS', false))).channel(SUB, 'SMS')).toEqual({ enabled: false, known: true, quietStart: null, quietEnd: null });
  });

  it('a stored row keeps its own quiet hours', async () => {
    expect(await new NotificationPreferenceReads(portOf(async () => row('PUSH', true, 22, 7))).channel(SUB, 'PUSH')).toEqual({ enabled: true, known: true, quietStart: 22, quietEnd: 7 });
  });

  it('no stored row: the owner default (enabled, no own quiet hours), the same as the missing row today', async () => {
    expect(await new NotificationPreferenceReads(portOf(async () => byDefault('PUSH'))).channel(SUB, 'PUSH')).toEqual({ enabled: true, known: true, quietStart: null, quietEnd: null });
  });

  it.each(FAILURES)('%s: not enabled, not known', async (_name, answer) => {
    expect(await new NotificationPreferenceReads(portOf(answer)).channel(SUB, 'PUSH')).toEqual(PREFERENCE_UNKNOWN);
  });

  it('an owner that never answers is cut at the deadline: not enabled, not known', async () => {
    const reads = new NotificationPreferenceReads(portOf(never));
    reads.deadlineMs = 20;
    expect(await reads.channel(SUB, 'PUSH')).toEqual(PREFERENCE_UNKNOWN);
  });

  it('no port wired: not enabled, not known (never a local read, never "enabled")', async () => {
    expect(await new NotificationPreferenceReads(undefined).channel(SUB, 'PUSH')).toEqual(PREFERENCE_UNKNOWN);
    expect(PREFERENCE_UNKNOWN).toEqual({ enabled: false, known: false, quietStart: null, quietEnd: null });
  });
});

// ─────────────────────────── send-gate.service.ts (evaluate) ───────────────────────────
const DAY = new Date('2027-03-10T10:00:00Z'); // 12:00 Cairo, outside the policy quiet window
const policy = { versionId: 'v1', version: 1, source: 'ACTIVE', caps: { perDay: 1, perWeek: 3 }, quiet: defaultQuiet('EG'), holdoutBps: 0, journeys: {} };
const gateFor = (port: ReturnType<typeof portOf> | undefined) => {
  const notificationPreference = forbiddenDelegate();
  const prisma = { notificationPreference };
  const profileOps = {
    profileFacts: async () => ({ exists: true, live: true, hasPhone: true, hasEmail: true, market: 'EG' }),
    contactChannels: async (_sub: string, channels: readonly string[]) => new Map(channels.map((c): [string, { hasAddress: boolean; suppressed: boolean }] => [c, { hasAddress: c !== 'INAPP', suppressed: false }])),
  };
  const engagement = { activeDevices: async () => [], marketingSentSince: async () => [] };
  const prefCentre = { consentDefaults: async () => ({ maxMarketingPerDay: 1, maxMarketingPerWeek: 3 }) };
  const gate = new SendGateService(
    prisma as never, { hasConsent: async () => true } as never, engagement as never, prefCentre as never,
    { marketOf: async () => 'EG' } as never, new NotificationPreferenceReads(port), profileOps as never,
    { byDedupeKey: async () => null, byId: async () => null } as never,
    { activeDevices: async () => [] } as never,
  );
  return { gate, notificationPreference };
};
const request = (channel: SendRequest['channel'], messageClass = 'TRANSACTIONAL'): SendRequest => ({
  sub: SUB, def: { key: 'q306' } as never, step: { step: 1, kind: 'BOOKING_RECOVERY', messageClass, purpose: 'SERVICE' } as never, channel,
  anchorId: 'a1', anchorParams: {}, now: DAY, policy: policy as never, marketingFlagOn: true, journeyEnabled: true,
});

describe('send gate: the channel switch comes from the comms owner, fail closed', () => {
  it('(1) the owner answers opted-out: the send is blocked (CHANNEL_OPTED_OUT)', async () => {
    const { gate } = gateFor(portOf(async () => row('SMS', false)));
    const { outcome, input } = await gate.evaluate(request('SMS'));
    expect(input.channelOptedOut).toBe(true);
    expect(outcome).toMatchObject({ decision: 'SKIP', reason: 'CHANNEL_OPTED_OUT' });
  });

  it.each(FAILURES)('(2) %s: treated as opted out, the send is blocked', async (_name, answer) => {
    const { gate } = gateFor(portOf(answer));
    const { outcome, input } = await gate.evaluate(request('SMS'));
    expect(input.channelOptedOut).toBe(true);
    expect(outcome).toMatchObject({ decision: 'SKIP', reason: 'CHANNEL_OPTED_OUT' });
  });

  it('(2) no port wired: the send is blocked', async () => {
    const { outcome } = await gateFor(undefined).gate.evaluate(request('SMS'));
    expect(outcome).toMatchObject({ decision: 'SKIP', reason: 'CHANNEL_OPTED_OUT' });
  });

  it('(3) no stored row: the same facts as the missing row today (not opted out, the policy quiet window), and the send goes', async () => {
    const { gate } = gateFor(portOf(async () => byDefault('SMS')));
    const { outcome, input } = await gate.evaluate(request('SMS'));
    expect(input.channelOptedOut).toBe(false);
    expect(input.quiet).toEqual(quietWindow(policy.quiet, null));
    expect(outcome).toEqual({ decision: 'SEND', reason: 'OK' });
  });

  it('a stored row with own quiet hours still overrides the policy window', async () => {
    const { input } = await gateFor(portOf(async () => row('SMS', true, 23, 6))).gate.evaluate(request('SMS'));
    expect(input.quiet).toEqual(quietWindow(policy.quiet, { start: 23, end: 6 }));
  });

  it('SECURITY still bypasses an opt-out, including a failed read (unchanged gate rule)', async () => {
    const { outcome } = await gateFor(portOf(unavailable)).gate.evaluate(request('SMS', 'SECURITY'));
    expect(outcome).toEqual({ decision: 'SEND', reason: 'OK' });
  });

  it('INAPP needs no switch (opt-out and quiet hours never apply to the inbox): no owner call', async () => {
    const port = portOf(unavailable);
    const { outcome } = await gateFor(port).gate.evaluate(request('INAPP'));
    expect(port.getPreferences).not.toHaveBeenCalled();
    expect(outcome).toEqual({ decision: 'SEND', reason: 'OK' });
  });

  it('(4) the NotificationPreference delegate is never read', async () => {
    const { gate, notificationPreference } = gateFor(portOf(async () => byDefault('SMS')));
    await gate.evaluate(request('SMS'));
    expect(notificationPreference.findUnique).not.toHaveBeenCalled();
    expect(notificationPreference.findMany).not.toHaveBeenCalled();
  });
});

// ─────────────────────────── link-notification.service.ts (plan) ───────────────────────────
const REF = 'li_AAAAAAAAAAAAAAAAAAAAAA';
const NOON = new Date('2026-12-27T12:00:00Z');
const linkFor = (port: ReturnType<typeof portOf> | undefined) => {
  const notificationPreference = forbiddenDelegate();
  const dedupe = { findUnique: jest.fn(async () => null), create: jest.fn(async () => ({})), upsert: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({ count: 1 })) };
  const prisma = {
    passportV3LinkIntent: { findUnique: async () => ({ id: 'int1', refHash: refHash(REF), state: 'ISSUED', kind: 'PHARMACY_RECEIPT', objectRef: 'obj1', subjectSub: SUB, expiresAt: new Date('2027-01-20T00:00:00Z') }) },
    notificationPreference,
    passportV3PushBinding: { findMany: async () => [{ deviceTokenId: 'd1' }] },
    passportV3NotifyDedupe: dedupe,
  };
  const hub = { send: jest.fn(async () => ({ ok: true })), channelMode: () => 'mock' };
  const devices = { devicesByIds: async ({ sub, ids }: { sub: string; ids: string[] }) => ({ items: ids.map((id) => ({ id, platform: 'IOS', token: `token-${id}`, appVersion: null, locale: null, createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() })), asOf: 'x' }), revokeDevice: async () => ({ revoked: true, asOf: 'x' }) };
  return { svc: new LinkNotificationService(prisma as never, hub as never, new NotificationPreferenceReads(port), undefined, devices as never), notificationPreference, dedupe };
};

describe('link notification: the PUSH switch comes from the comms owner, fail closed', () => {
  it('(1) the owner answers opted-out: suppressed (PUSH_DISABLED)', async () => {
    const { svc } = linkFor(portOf(async () => row('PUSH', false)));
    expect((await svc.plan({ sub: SUB, ref: REF, at: NOON }, NOON)).decision).toEqual({ action: 'SUPPRESS', reason: 'PUSH_DISABLED' });
  });

  it.each(FAILURES)('(2) %s: suppressed (PUSH_DISABLED), the send key is never claimed', async (_name, answer) => {
    const { svc, dedupe } = linkFor(portOf(answer));
    expect((await svc.plan({ sub: SUB, ref: REF, at: NOON }, NOON)).decision).toEqual({ action: 'SUPPRESS', reason: 'PUSH_DISABLED' });
    expect(dedupe.create).not.toHaveBeenCalled();
    expect(dedupe.updateMany).not.toHaveBeenCalled();
  });

  it('(2) no port wired: suppressed (PUSH_DISABLED)', async () => {
    expect((await linkFor(undefined).svc.plan({ sub: SUB, ref: REF, at: NOON }, NOON)).decision).toEqual({ action: 'SUPPRESS', reason: 'PUSH_DISABLED' });
  });

  it('(3) no stored row: enabled with the configured quiet window, the same as the missing row today (SEND at noon)', async () => {
    const { svc } = linkFor(portOf(async () => byDefault('PUSH')));
    expect((await svc.plan({ sub: SUB, ref: REF, at: NOON }, NOON)).decision).toEqual({ action: 'SEND' });
  });

  it('a stored row with own quiet hours covering 14:00 Cairo (12:00 UTC) defers the push', async () => {
    const { svc } = linkFor(portOf(async () => row('PUSH', true, 13, 15)));
    expect((await svc.plan({ sub: SUB, ref: REF, at: NOON }, NOON)).decision).toMatchObject({ action: 'DEFER' });
  });

  it('(4) the NotificationPreference delegate is never read', async () => {
    const { svc, notificationPreference } = linkFor(portOf(async () => byDefault('PUSH')));
    await svc.plan({ sub: SUB, ref: REF, at: NOON }, NOON);
    expect(notificationPreference.findUnique).not.toHaveBeenCalled();
    expect(notificationPreference.findMany).not.toHaveBeenCalled();
  });
});

describe('(4) source pin: the two converted files hold no NotificationPreference delegate call', () => {
  it.each(['growth/lifecycle/send-gate.service.ts', 'passport-v3-g4/link-notification.service.ts'])('%s', (file) => {
    const text = readFileSync(resolve(__dirname, '../..', file), 'utf8');
    expect(text).not.toMatch(/\b(?:prisma|tx|db|client|trx)\s*\??\.\s*notificationPreference\b/);
  });
});
