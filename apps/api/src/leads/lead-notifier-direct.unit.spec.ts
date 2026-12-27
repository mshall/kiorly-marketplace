/**
 * P12-02-5a slice 1: the four `lead-notifier.ts` sites (LEAD_ACK_AND_TEAM_NOTICE) through `DirectSendService`.
 * The LOCAL parity oracle is `src/direct-send-local-golden.unit.spec.ts` (unchanged, still green); this file pins the helper wiring and the REMOTE behaviour.
 * FIXTURE_TESTED, synthetic addresses only.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { PortUnavailableError, assertSendDirectInput } from '@kiorly/platform/service-ports/service-ports-public';
import { DirectSendService } from '../common/ports/direct-send.service';
import { LeadNotifier, ackMessage } from './lead-notifier';

type Call = [Record<string, unknown>, { idempotencyKey: string; tier?: string; queue?: boolean }];
const REMOTE = { SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'true' } as NodeJS.ProcessEnv;
const SENT = { outcome: 'SENT', channel: 'EMAIL', messageLogId: 'ml_1', retryable: false, invalidToken: false };
const cfg = { notifications: { applicantAck: true, teamAlert: true } } as never;
const notice = { id: 'lead1', ref: 'KL-0001', providerType: 'CLINIC', mode: 'SELF', locale: 'ar' as const, email: 'applicant@example.com' };
const staffEn = { sub: 'sub-en', email: 'en@example.com', locale: 'en' };
const staffAr = { sub: 'sub-ar', email: 'ar@example.com', locale: 'ar' };

const build = (staff: unknown[], env: NodeJS.ProcessEnv, answer: (c: Call, i: number) => unknown = () => SENT) => {
  const events: { data: { data: Record<string, unknown> } }[] = [];
  const prisma = { opsStaffContact: { findMany: async () => staff, findFirst: async () => staff[0] ?? null }, leadEvent: { create: async (a: never) => { events.push(a); return {}; } } };
  const hub = { send: jest.fn(async () => ({ ok: true })), channelMode: () => 'mock' };
  const calls: Call[] = [];
  const sendDirect = jest.fn(async (input: Record<string, unknown>, opts: Call[1]) => { calls.push([input, opts]); return answer([input, opts], calls.length - 1); });
  const direct = new DirectSendService(hub as never, { get: () => ({ sendDirect }) } as never);
  direct.env = env;
  return { n: new LeadNotifier(hub as never, prisma as never, direct), hub, calls, events };
};

describe('REMOTE: every site crosses to notify.sendDirect, never the hub', () => {
  it('site 3 applicant acknowledgement', async () => {
    const { n, hub, calls, events } = build([], REMOTE);
    expect(await n.onNewLead(notice, cfg)).toEqual({ ack: true, team: 0 });
    expect(hub.send).not.toHaveBeenCalled();
    const [input, opts] = calls[0]!;
    expect(() => assertSendDirectInput(input)).not.toThrow();
    expect(opts).toEqual({ idempotencyKey: 'lead-ack:lead1', tier: 'notice' });
    expect(input).toMatchObject({ purpose: 'LEAD_ACK_AND_TEAM_NOTICE', locale: 'ar', subject: ackMessage(notice).subject, body: ackMessage(notice).body, targets: [{ channel: 'EMAIL', kind: 'EMAIL', value: 'applicant@example.com' }] });
    expect(input).not.toHaveProperty('messageClass');
    expect(events[0]!.data.data).toEqual({ to: 'applicant', channel: 'EMAIL', ok: true });
  });
  it('site 4 team alert: one call and one distinct key per staff member, sub passed', async () => {
    const { n, calls, events } = build([staffEn, staffAr], REMOTE);
    expect(await n.onNewLead({ ...notice, email: undefined }, cfg)).toEqual({ ack: false, team: 2 });
    expect(calls.map(([, o]) => o.idempotencyKey)).toEqual(['lead-team:lead1:sub-en', 'lead-team:lead1:sub-ar']);
    for (const [i] of calls) expect(() => assertSendDirectInput(i)).not.toThrow();
    expect(calls[0]![0]).toMatchObject({ sub: 'sub-en', locale: 'en', targets: [{ value: 'en@example.com' }] });
    expect(events.map((e) => e.data.data)).toEqual([{ to: 'team', channel: 'EMAIL', sent: 2 }]);
  });
  it('site 5 assignee', async () => {
    const { n, calls, events } = build([staffEn], REMOTE);
    expect(await n.onOnboardingAssigned({ leadId: 'lead1', requestId: 'req1', ref: 'KL-0001', assigneeSub: 'sub-en', providerType: 'CLINIC', mode: 'SELF' })).toEqual({ sent: true });
    expect(calls[0]![1]).toEqual({ idempotencyKey: 'lead-assigned:lead1:req1:0:sub-en', tier: 'notice' });
    expect(() => assertSendDirectInput(calls[0]![0])).not.toThrow();
    expect(events[0]!.data.data).toEqual({ to: 'assignee', channel: 'EMAIL', sent: 1, requestId: 'req1' });
  });
  it('site 6 reminder and escalation use different keys for the same lead and person', async () => {
    const { n, calls } = build([], REMOTE);
    const base = { leadId: 'lead1', ref: 'KL-0001', providerType: 'CLINIC', mode: 'SELF', since: new Date('2026-12-27T00:00:00Z'), target: 'owner' as const };
    await n.onLeadReminder({ ...base, level: 'REMIND' }, [{ ...staffEn }]);
    await n.onLeadReminder({ ...base, level: 'ESCALATE', target: 'super_admins' }, [{ ...staffEn }]);
    expect(calls.map(([, o]) => o.idempotencyKey)).toEqual(['lead-remind:lead1:REMIND:1798329600000:sub-en', 'lead-remind:lead1:ESCALATE:1798329600000:sub-en']);
    for (const [i] of calls) expect(() => assertSendDirectInput(i)).not.toThrow();
  });
  it('the four sites use four different key prefixes (a reminder can never collide with an acknowledgement)', async () => {
    const { n, calls } = build([staffEn], REMOTE);
    await n.onNewLead(notice, cfg);
    await n.onOnboardingAssigned({ leadId: 'lead1', requestId: 'req1', ref: 'KL-0001', assigneeSub: 'sub-en', providerType: 'CLINIC', mode: 'SELF' });
    await n.onLeadReminder({ leadId: 'lead1', ref: 'KL-0001', providerType: 'CLINIC', mode: 'SELF', since: new Date(), target: 'owner', level: 'REMIND' }, [staffEn]);
    const prefixes = calls.map(([, o]) => o.idempotencyKey.split(':')[0]);
    expect(new Set(prefixes)).toEqual(new Set(['lead-ack', 'lead-team', 'lead-assigned', 'lead-remind']));
    for (const [, o] of calls) expect(o.idempotencyKey).toMatch(/^[A-Za-z0-9][A-Za-z0-9:_.-]{7,119}$/);
  });
});

describe('REMOTE: keys across notification cycles (a repeat cycle must not replay the stored answer)', () => {
  const base = { leadId: 'lead1', ref: 'KL-0001', providerType: 'CLINIC', mode: 'SELF', target: 'owner' as const, level: 'REMIND' as const };
  const keysOf = async (run: (n: LeadNotifier) => Promise<unknown>) => { const { n, calls } = build([staffEn], REMOTE); await run(n); return calls.map(([, o]) => o.idempotencyKey); };
  it('reminder: a new cycle (different since) gives a different key; the same since gives the identical key', async () => {
    const c1 = await keysOf((n) => n.onLeadReminder({ ...base, since: new Date('2026-12-27T00:00:00Z') }, [staffEn]));
    const c1again = await keysOf((n) => n.onLeadReminder({ ...base, since: new Date('2026-12-27T00:00:00Z') }, [staffEn]));
    const c2 = await keysOf((n) => n.onLeadReminder({ ...base, since: new Date('2026-12-28T00:00:00Z') }, [staffEn]));
    expect(c1again).toEqual(c1);
    expect(c2).not.toEqual(c1);
  });
  it('assignee: assigning the same person again later (A to B to A) is a new notice; a retry of one assignment keeps its key', async () => {
    const a = { leadId: 'lead1', requestId: 'req1', ref: 'KL-0001', assigneeSub: 'sub-en', providerType: 'CLINIC', mode: 'SELF' };
    const first = await keysOf((n) => n.onOnboardingAssigned({ ...a, assignedAt: new Date('2026-12-27T01:00:00Z') }));
    const retry = await keysOf((n) => n.onOnboardingAssigned({ ...a, assignedAt: new Date('2026-12-27T01:00:00Z') }));
    const later = await keysOf((n) => n.onOnboardingAssigned({ ...a, assignedAt: new Date('2026-12-27T05:00:00Z') }));
    expect(retry).toEqual(first);
    expect(later).not.toEqual(first);
  });
  it('acknowledgement and team alert happen once per lead creation, so their keys stay per lead (and per staff member)', async () => {
    const k1 = await keysOf((n) => n.onNewLead(notice, cfg));
    const k2 = await keysOf((n) => n.onNewLead(notice, cfg));
    expect(k2).toEqual(k1);
    expect(await keysOf((n) => n.onNewLead({ ...notice, id: 'lead2' }, cfg))).not.toEqual(k1);
  });
});

describe('REMOTE: owner answers and owner down', () => {
  it('queued: counted as not sent, recorded as queued, nothing thrown, hub untouched', async () => {
    const queued = { queued: true, reason: 'PORT_NETWORK' };
    const { n, hub, events } = build([staffEn, staffAr], REMOTE, () => queued);
    expect(await n.onNewLead(notice, cfg)).toEqual({ ack: false, team: 0 });
    expect(events.map((e) => e.data.data)).toEqual([{ to: 'applicant', channel: 'EMAIL', ok: false, queued: true }, { to: 'team', channel: 'EMAIL', sent: 0, queued: 2 }]);
    const a = await n.onOnboardingAssigned({ leadId: 'lead1', requestId: 'req1', ref: 'KL-0001', assigneeSub: 'sub-en', providerType: 'CLINIC', mode: 'SELF' });
    expect(a).toEqual({ sent: false });
    expect(events.at(-1)!.data.data).toEqual({ to: 'assignee', channel: 'EMAIL', sent: 0, requestId: 'req1', queued: 1 });
    const r = await n.onLeadReminder({ leadId: 'lead1', ref: 'KL-0001', providerType: 'CLINIC', mode: 'SELF', since: new Date('2026-12-27T00:00:00Z'), target: 'owner', level: 'REMIND' }, [staffEn, staffAr]);
    expect(r).toEqual({ sent: 0 });
    expect(events.at(-1)!.data.data).toMatchObject({ level: 'REMIND', recipients: 2, sent: 0, queued: 2 });
    expect(hub.send).not.toHaveBeenCalled();
  });
  it('SUPPRESSED and FAILED count as not sent and are not queued', async () => {
    const { n, events } = build([staffEn, staffAr], REMOTE, (_c, i) => (i === 0 ? { outcome: 'SUPPRESSED' } : { outcome: 'FAILED', retryable: false }));
    expect(await n.onNewLead({ ...notice, email: undefined }, cfg)).toEqual({ ack: false, team: 0 });
    expect(events[0]!.data.data).toEqual({ to: 'team', channel: 'EMAIL', sent: 0 });
  });
  it('a thrown port error is swallowed by the helper: the applicant request never fails', async () => {
    const { n } = build([staffEn], REMOTE, () => { throw new PortUnavailableError('PORT_CIRCUIT_OPEN'); });
    await expect(n.onNewLead(notice, cfg)).resolves.toEqual({ ack: false, team: 0 });
  });
});

describe('LOCAL through the helper is the hub, unchanged', () => {
  it('flag off: the hub gets the call, the port gets none', async () => {
    const { n, hub, calls } = build([staffEn], {});
    expect(await n.onNewLead(notice, cfg)).toEqual({ ack: true, team: 1 });
    expect(hub.send).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(0);
  });
  it('without a helper (built by hand) the hub is called directly', async () => {
    const hub = { send: jest.fn(async () => ({ ok: true })) };
    const n = new LeadNotifier(hub as never, { opsStaffContact: { findMany: async () => [] }, leadEvent: { create: async () => ({}) } } as never);
    expect(await n.onNewLead(notice, cfg)).toEqual({ ack: true, team: 0 });
    expect(hub.send).toHaveBeenCalledTimes(1);
  });
});
