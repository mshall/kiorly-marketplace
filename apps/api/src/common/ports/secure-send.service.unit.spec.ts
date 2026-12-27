/**
 * P12-02-5c: `SecureSendService` (LOCAL branch = the exact `hub.sendWithFailover` call; REMOTE branch = `notify.sendSecure`).
 * FIXTURE_TESTED, synthetic addresses/codes only (example.com, reserved numbers). The owner contract is imported (`assertSendSecureInput`), never re-implemented.
 * The owner-side behaviour (budget, redacted mock body, keyed body hash) is exercised against the pinned handler class through the real `PortClients` in-process path:
 * the helper's own env is REMOTE (it crosses to the port) while the port's env selects its LOCAL in-process dispatch.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { SlidingWindowLimiter } from '@kiorly/platform/common/rate-limit';
import { MESSAGING_CHANNELS_DEFAULT, failoverOrderFor } from '@kiorly/platform/messaging/messaging-public';
import {
  MemoryPortStateStore, PORT_DEFS, PortClients, PortError, PortNotWiredError, PortRegistry, PortUnavailableError, assertSendSecureInput,
} from '@kiorly/platform/service-ports/service-ports-public';
import { NotifyDirectHandlers } from '@kiorly/platform/service-ports/notify-direct-handlers';
import { SecureSendService, type SecureSendArgs, type SecureSendMessage } from './secure-send.service';

type Row = Record<string, any>;
const REMOTE = { SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE: 'true' } as NodeJS.ProcessEnv;
const PHONE = '+201000000000';
const EMAIL = 'person@example.com';
const CODE = '482913';
const LINK_TOKEN = 'L'.repeat(43);

const msg = (o: Partial<SecureSendMessage> = {}): SecureSendMessage => ({ templateId: 'lead_enrolment_link', locale: 'en', subject: 'Subject', body: 'Body text', messageClass: 'TRANSACTIONAL', market: 'EG', ...o });
const linkArgs = (o: Partial<SecureSendArgs> = {}): SecureSendArgs => ({
  purpose: 'LEAD_REVEAL_LINK', key: 'lead-reveal-link:ler_abc123', msg: msg(), targets: { EMAIL, WHATSAPP: PHONE, SMS: PHONE }, order: ['EMAIL', 'WHATSAPP', 'SMS'], ...o,
});
const otpArgs = (o: Partial<SecureSendArgs> = {}): SecureSendArgs => ({
  purpose: 'LEAD_REVEAL_OTP', key: 'lead-reveal-otp:lead_1:ler_abc123:1',
  msg: msg({ templateId: 'lead_enrolment_otp', subject: 'Your Kiorly verification code', body: `Your Kiorly verification code is ${CODE}. It is valid for 10 minutes. Never share it.`, messageClass: 'SECURITY', variables: { code: CODE } }),
  targets: { WHATSAPP: PHONE, SMS: PHONE }, order: ['WHATSAPP', 'SMS'], ...o,
});
const HUB_ANSWER = { ok: true, channel: 'EMAIL', attempts: [{ channel: 'EMAIL', ok: true }], row: { id: 'row_1' } };
const SENT = { outcome: 'SENT', channel: 'EMAIL', messageLogId: 'ml_1' };

const build = (env: NodeJS.ProcessEnv, answer: () => unknown = () => SENT) => {
  const hub = { sendWithFailover: jest.fn(async (_b: unknown, _t: unknown, _o: unknown) => HUB_ANSWER), send: jest.fn() };
  const sendSecure = jest.fn(async (_i: unknown, _o: unknown) => answer());
  const get = jest.fn(() => ({ sendSecure }));
  const svc = new SecureSendService(hub as never, { get } as never);
  svc.env = env;
  return { svc, hub, sendSecure, get };
};

const HUB_FAILURE = { ok: false, channel: undefined, attempts: [], row: undefined };
const portsWithFailure = (err: unknown) => {
  const enqueue = jest.fn(async (_p: unknown, _i: unknown) => undefined);
  const transport = { call: jest.fn(async () => { throw err; }) };
  const ports = new PortClients({ get: () => async () => ({}) } as never, new MemoryPortStateStore() as never, transport as never, { enqueue, register: () => undefined } as never, {} as never);
  ports.env = REMOTE;
  const hub = { sendWithFailover: jest.fn(), send: jest.fn() };
  const svc = new SecureSendService(hub as never, ports);
  svc.env = REMOTE;
  return { svc, hub, enqueue, transport };
};

/** The real pinned owner handler (BC 0.64.0) answering in process through the real `PortClients`, with a memory state store and an in-memory limiter. */
const pinnedOwner = () => {
  const registry = new PortRegistry();
  const store = new MemoryPortStateStore();
  const limiter = new SlidingWindowLimiter();
  const messages: Row[] = [];
  const hub = { send: jest.fn(async (m: Row) => { messages.push(m); return { ok: true, id: 'ml_1', retryable: false }; }) };
  new NotifyDirectHandlers(registry as never, hub as never, undefined, limiter as never, { SEPARATION_PORT_NOTIFY_SENDSECURE_SERVE: 'true' } as never).onModuleInit();
  const enqueue = jest.fn(async (_p: unknown, _i: unknown) => undefined);
  const transport = { call: jest.fn(async () => { throw new Error('the in-process owner path must not reach the HTTP transport'); }) };
  const ports = new PortClients(registry as never, store as never, transport as never, { enqueue, register: () => undefined } as never, {} as never);
  ports.env = {}; // port-level LOCAL: the in-process registry answers (the helper's env below is the caller switch, REMOTE)
  const client = ports.get('notify');
  const captured: Row[] = [];
  const proxy = { get: () => ({ sendSecure: async (input: unknown, opts: any) => { captured.push(JSON.parse(JSON.stringify(input))); return client.sendSecure(input, opts); } }) };
  const callerHub = { sendWithFailover: jest.fn(), send: jest.fn() };
  const svc = new SecureSendService(callerHub as never, proxy as never);
  svc.env = REMOTE;
  return { svc, registry, store, limiter, messages, enqueue, transport, captured, callerHub, hub };
};

/** The real pinned owner handler with the REAL default messaging config (`MESSAGING_CHANNELS_DEFAULT`), recording every attempted channel and its class. */
const orderOwner = (sendImpl: (m: Row) => unknown) => {
  const registry = new PortRegistry();
  const store = new MemoryPortStateStore();
  const limiter = new SlidingWindowLimiter();
  const attempts: Row[] = [];
  const hub = { config: jest.fn(async () => MESSAGING_CHANNELS_DEFAULT()), send: jest.fn(async (m: Row) => { attempts.push(m); return sendImpl(m); }) };
  new NotifyDirectHandlers(registry as never, hub as never, undefined, limiter as never, { SEPARATION_PORT_NOTIFY_SENDSECURE_SERVE: 'true' } as never).onModuleInit();
  const enqueue = jest.fn(async (_p: unknown, _i: unknown) => undefined);
  const transport = { call: jest.fn(async () => { throw new Error('the in-process owner path must not reach the HTTP transport'); }) };
  const ports = new PortClients(registry as never, store as never, transport as never, { enqueue, register: () => undefined } as never, {} as never);
  ports.env = {};
  const client = ports.get('notify');
  const captured: Row[] = [];
  const proxy = { get: () => ({ sendSecure: async (input: unknown, opts: any) => { captured.push(JSON.parse(JSON.stringify(input))); return client.sendSecure(input, opts); } }) };
  const callerHub = { sendWithFailover: jest.fn(), send: jest.fn() };
  const svc = new SecureSendService(callerHub as never, proxy as never);
  svc.env = REMOTE;
  return { svc, registry, store, limiter, attempts, enqueue, transport, captured, callerHub, hub };
};

afterEach(() => { jest.restoreAllMocks(); });

describe('LOCAL branch (flag unset or false): the hub call the site makes today, untouched', () => {
  it.each([[{}], [{ SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE: 'false' }]])('hands the hub the same message, targets and order and returns its answer untouched (%j)', async (env) => {
    const { svc, hub, get } = build(env as NodeJS.ProcessEnv);
    const a = linkArgs();
    const r = await svc.send(a);
    expect(get).not.toHaveBeenCalled();
    expect(hub.sendWithFailover).toHaveBeenCalledTimes(1);
    expect(hub.sendWithFailover.mock.calls[0]![0]).toBe(a.msg); // identity: the object the site built
    expect(hub.sendWithFailover.mock.calls[0]![1]).toBe(a.targets);
    expect(hub.sendWithFailover.mock.calls[0]![2]).toEqual({ order: ['EMAIL', 'WHATSAPP', 'SMS'] });
    expect(r).toBe(HUB_ANSWER);
  });
  it('a hub failure answer is returned as it is (the site decides NOT_DELIVERED / 502 as today)', async () => {
    const hub = { sendWithFailover: jest.fn(async () => HUB_FAILURE), send: jest.fn() };
    const svc = new SecureSendService(hub as never);
    svc.env = {};
    const r = await svc.send(otpArgs());
    expect(r).toBe(HUB_FAILURE);
    expect(r.ok).toBe(false);
  });
  it('a value other than true/false is a start-up error, never a silent mode', () => {
    const { svc } = build({ SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE: 'yes' });
    expect(() => svc.isRemote()).toThrow(/must be true or false/);
  });
});

describe('REMOTE branch: request construction', () => {
  it('link: never calls the hub; one port call with the idempotency key; contract-valid failover targets, fixed class omitted, default market, no issuedAt/data', async () => {
    const { svc, hub, sendSecure } = build(REMOTE);
    const r = await svc.send(linkArgs({ msg: msg({ market: undefined }) }));
    expect(hub.sendWithFailover).not.toHaveBeenCalled();
    expect(sendSecure).toHaveBeenCalledTimes(1);
    const [input, opts] = sendSecure.mock.calls[0] as [Row, Row];
    expect(opts).toEqual({ idempotencyKey: 'lead-reveal-link:ler_abc123' });
    expect(() => assertSendSecureInput(input)).not.toThrow();
    expect(input).toMatchObject({
      purpose: 'LEAD_REVEAL_LINK', templateId: 'lead_enrolment_link', locale: 'en', market: 'EG', subject: 'Subject', body: 'Body text',
      targets: [{ channel: 'EMAIL', kind: 'EMAIL', value: EMAIL }, { channel: 'WHATSAPP', kind: 'PHONE_E164', value: PHONE }, { channel: 'SMS', kind: 'PHONE_E164', value: PHONE }],
    });
    for (const k of ['messageClass', 'data', 'issuedAt', 'recipient', 'sub']) expect(input).not.toHaveProperty(k);
    expect(r).toEqual({ ok: true, channel: 'EMAIL' });
  });
  it('link without an e-mail address: two targets, phone kinds PHONE_E164, no EMAIL entry', async () => {
    const { svc, sendSecure } = build(REMOTE);
    await svc.send(linkArgs({ targets: { WHATSAPP: PHONE, SMS: PHONE }, order: ['WHATSAPP', 'SMS'] }));
    const input = sendSecure.mock.calls[0]![0] as Row;
    expect(() => assertSendSecureInput(input)).not.toThrow();
    expect(input.targets).toEqual([{ channel: 'WHATSAPP', kind: 'PHONE_E164', value: PHONE }, { channel: 'SMS', kind: 'PHONE_E164', value: PHONE }]);
  });
  it('OTP: SECURITY variables { code } travel, messageClass stays off the request, WHATSAPP and SMS targets, site locale and market kept', async () => {
    const { svc, hub, sendSecure } = build(REMOTE);
    const r = await svc.send(otpArgs({ key: 'lead-reveal-otp:lead_1:ler_abc123:1', msg: msg({ templateId: 'lead_enrolment_otp', locale: 'ar', subject: 'رمز التحقق من كيورلي', body: `رمز التحقق من كيورلي: ${CODE}. صالح 10 دقائق. لا تشاركه مع أحد.`, messageClass: 'SECURITY', market: 'SA', variables: { code: CODE } }), targets: { WHATSAPP: PHONE, SMS: PHONE }, order: ['WHATSAPP', 'SMS'] }));
    expect(hub.sendWithFailover).not.toHaveBeenCalled();
    expect(sendSecure).toHaveBeenCalledTimes(1);
    const [input, opts] = sendSecure.mock.calls[0] as [Row, Row];
    expect(opts).toEqual({ idempotencyKey: 'lead-reveal-otp:lead_1:ler_abc123:1' });
    expect(() => assertSendSecureInput(input)).not.toThrow();
    expect(input).toMatchObject({ purpose: 'LEAD_REVEAL_OTP', templateId: 'lead_enrolment_otp', locale: 'ar', market: 'SA', variables: { code: CODE }, targets: [{ channel: 'WHATSAPP', kind: 'PHONE_E164', value: PHONE }, { channel: 'SMS', kind: 'PHONE_E164', value: PHONE }] });
    expect(input).not.toHaveProperty('messageClass');
    expect(input).not.toHaveProperty('issuedAt');
    expect(input).not.toHaveProperty('sub');
    expect(r).toEqual({ ok: true, channel: 'EMAIL' });
  });
  it('the pinned contract refuses a SECURITY purpose on the durable op and a non-SECURITY purpose on sendSecure (structural separation)', () => {
    expect(() => assertSendSecureInput({ purpose: 'LEAD_ACK_AND_TEAM_NOTICE', templateId: 't1', locale: 'en', market: 'EG', targets: [{ channel: 'EMAIL', kind: 'EMAIL', value: EMAIL }], body: 'b' })).toThrow();
    expect(() => assertSendSecureInput({ purpose: 'LEAD_REVEAL_OTP', templateId: 't1', locale: 'en', market: 'EG', targets: [{ channel: 'EMAIL', kind: 'EMAIL', value: EMAIL }], body: 'b', messageClass: 'SECURITY' })).toThrow(); // messageClass is never a request field
  });
});

describe('REMOTE branch: refusals before the call (Marketplace side, never a production 400)', () => {
  it.each([
    ['a phone number that is not E.164', linkArgs({ targets: { EMAIL, SMS: '0100000000' }, order: ['EMAIL', 'SMS'] }), 'DIRECT_SEND_BAD_INPUT'],
    ['an e-mail address on a phone target', linkArgs({ targets: { WHATSAPP: EMAIL }, order: ['WHATSAPP'] }), 'DIRECT_SEND_BAD_INPUT'],
    ['an empty body', linkArgs({ msg: msg({ body: '' }) }), 'DIRECT_SEND_BAD_INPUT'],
    ['an unknown locale', linkArgs({ msg: msg({ locale: 'xx' }) }), 'DIRECT_SEND_BAD_INPUT'],
    ['a missing target for the purpose', linkArgs({ targets: {}, order: [] }), 'DIRECT_SEND_BAD_INPUT'],
    ['a code variable too long', otpArgs({ msg: msg({ templateId: 'lead_enrolment_otp', messageClass: 'SECURITY', variables: { code: '9'.repeat(501) } }) }), 'DIRECT_SEND_BAD_INPUT'],
  ])('%s', async (_n, args, code) => {
    const { svc, hub, sendSecure } = build(REMOTE);
    expect(await svc.send(args as SecureSendArgs)).toEqual({ ok: false, error: code });
    expect(sendSecure).not.toHaveBeenCalled();
    expect(hub.sendWithFailover).not.toHaveBeenCalled();
  });
  it('a bad idempotency key is refused (too short, bad characters)', async () => {
    const { svc, sendSecure } = build(REMOTE);
    for (const key of ['short', 'has space in it', 'a@b.example:lead']) expect(await svc.send(linkArgs({ key }))).toEqual({ ok: false, error: 'DIRECT_SEND_BAD_KEY' });
    expect(sendSecure).not.toHaveBeenCalled();
  });
  it('REMOTE without PortClients is a typed refusal, never a hub call', async () => {
    const hub = { sendWithFailover: jest.fn(), send: jest.fn() };
    const svc = new SecureSendService(hub as never);
    svc.env = REMOTE;
    expect(await svc.send(otpArgs())).toEqual({ ok: false, error: 'DIRECT_SEND_NOT_CONFIGURED' });
    expect(hub.sendWithFailover).not.toHaveBeenCalled();
  });
  it('C1: an order that disagrees with the pinned owner purpose order is refused before any call (fail closed, never silently sent in another order)', async () => {
    const { svc, hub, sendSecure } = build(REMOTE);
    // LOCAL would try WHATSAPP first with this order, but the owner's closed purpose order for LEAD_REVEAL_LINK is EMAIL, WHATSAPP, SMS.
    expect(await svc.send(linkArgs({ order: ['WHATSAPP', 'SMS', 'EMAIL'] }))).toEqual({ ok: false, error: 'DIRECT_SEND_ORDER_MISMATCH' });
    // LOCAL would try SMS first, but LEAD_REVEAL_OTP is pinned to WHATSAPP, SMS.
    expect(await svc.send(otpArgs({ order: ['SMS', 'WHATSAPP'] }))).toEqual({ ok: false, error: 'DIRECT_SEND_ORDER_MISMATCH' });
    // a site order that drops a target present in the request is a divergence too (owner would attempt it).
    expect(await svc.send(linkArgs({ order: ['EMAIL', 'WHATSAPP'] }))).toEqual({ ok: false, error: 'DIRECT_SEND_ORDER_MISMATCH' });
    expect(sendSecure).not.toHaveBeenCalled();
    expect(hub.sendWithFailover).not.toHaveBeenCalled();
  });
  it('C1: a class that disagrees with the pinned owner purpose class is refused before any call', async () => {
    const { svc, hub, sendSecure } = build(REMOTE);
    expect(await svc.send(linkArgs({ msg: msg({ messageClass: 'SECURITY' }) }))).toEqual({ ok: false, error: 'DIRECT_SEND_CLASS_MISMATCH' });
    expect(await svc.send(otpArgs({ msg: msg({ templateId: 'lead_enrolment_otp', subject: 's', body: 'b', messageClass: 'TRANSACTIONAL', variables: { code: CODE } }) }))).toEqual({ ok: false, error: 'DIRECT_SEND_CLASS_MISMATCH' });
    expect(await svc.send(otpArgs({ msg: msg({ templateId: 'lead_enrolment_otp', subject: 's', body: 'b', messageClass: undefined, variables: { code: CODE } }) }))).toEqual({ ok: false, error: 'DIRECT_SEND_CLASS_MISMATCH' });
    expect(sendSecure).not.toHaveBeenCalled();
    expect(hub.sendWithFailover).not.toHaveBeenCalled();
  });
});

describe('REMOTE branch: answer and error mapping (never throws, never logs a secret)', () => {
  const answers: [string, unknown, unknown][] = [
    ['SENT with a channel', { outcome: 'SENT', channel: 'WHATSAPP', messageLogId: 'ml_2' }, { ok: true, channel: 'WHATSAPP' }],
    ['SENT without a usable channel is not a success', { outcome: 'SENT', channel: null, messageLogId: 'ml_2' }, { ok: false, error: 'DIRECT_SEND_BAD_ANSWER' }],
    ['FAILED (a non-retryable answer)', { outcome: 'FAILED', channel: 'WHATSAPP', messageLogId: 'ml_3' }, { ok: false, error: 'SEND_FAILED' }],
    ['SUPPRESSED', { outcome: 'SUPPRESSED', channel: null, messageLogId: null }, { ok: false, error: 'ADDRESS_SUPPRESSED' }],
    ['a queued answer (sendSecure is not durable: never queued)', { queued: true, reason: 'PORT_NETWORK' }, { ok: false, error: 'DIRECT_SEND_BAD_ANSWER' }],
    ['an answer of no known shape', { nope: 1 }, { ok: false, error: 'DIRECT_SEND_BAD_ANSWER' }],
  ];
  it.each(answers)('%s', async (_n, answer, expected) => {
    const { svc } = build(REMOTE, () => answer);
    expect(await svc.send(otpArgs())).toEqual(expected);
  });
  it.each([
    ['owner unavailable (network)', new PortUnavailableError('PORT_NETWORK'), { ok: false, error: 'OWNER_UNAVAILABLE' }],
    ['owner 5xx / rate limited upstream', new PortUnavailableError('PORT_5XX'), { ok: false, error: 'OWNER_UNAVAILABLE' }],
    ['circuit open', new PortUnavailableError('PORT_CIRCUIT_OPEN'), { ok: false, error: 'OWNER_UNAVAILABLE' }],
    ['timeout: UNKNOWN outcome', new PortUnavailableError('PORT_TIMEOUT'), { ok: false, error: 'OWNER_UNAVAILABLE', unknown: true }],
    ['first call still running: UNKNOWN outcome', new PortUnavailableError('PORT_IN_FLIGHT'), { ok: false, error: 'OWNER_UNAVAILABLE', unknown: true }],
    ['op not wired at the owner (501)', new PortNotWiredError('notify', 'sendSecure'), { ok: false, error: 'DIRECT_SEND_NOT_WIRED' }],
    ['owner rate limit (429)', new PortError(429, 'DIRECT_SEND_RATE_LIMITED'), { ok: false, error: 'DIRECT_SEND_RATE_LIMITED' }],
    ['retryable provider failure (502)', new PortError(502, 'DIRECT_SEND_RETRYABLE_FAILURE'), { ok: false, error: 'DIRECT_SEND_RETRYABLE_FAILURE' }],
    ['caller not allowed (403)', new PortError(403, 'DIRECT_SEND_CALLER_NOT_ALLOWED'), { ok: false, error: 'DIRECT_SEND_CALLER_NOT_ALLOWED' }],
    ['anything else', new Error('boom for person@example.com with code 482913 and token ' + LINK_TOKEN), { ok: false, error: 'DIRECT_SEND_ERROR' }],
  ])('%s becomes a typed result, not a throw', async (_n, err, expected) => {
    const { svc } = build(REMOTE, () => { throw err; });
    expect(await svc.send(otpArgs())).toEqual(expected);
  });
  it('warn lines carry the purpose and a code only: no recipient, code, link token, body or key', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const secrets = [PHONE, EMAIL, CODE, LINK_TOKEN, 'Body text', 'lead-reveal-otp:lead_1:ler_abc123:1'];
    const cases: Array<[string, () => unknown]> = [
      ['error', () => { throw new Error(`boom ${PHONE} ${CODE} ${LINK_TOKEN} ${EMAIL}`); }],
      ['answer', () => ({ outcome: 'FAILED', channel: 'SMS', messageLogId: `ml_${CODE}` })],
      ['refusal', () => ({ outcome: 'SUPPRESSED' })],
    ];
    for (const [name, answer] of cases) {
      const { svc } = build(REMOTE, answer);
      await svc.send(name === 'refusal' ? linkArgs() : otpArgs());
    }
    const lines = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(lines).toContain('purpose=LEAD_REVEAL_OTP');
    expect(lines).toContain('purpose=LEAD_REVEAL_LINK');
    for (const s of secrets) expect(lines).not.toContain(s);
  });
  it('a contract refusal logs the purpose and the code only (no recipient or body)', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc } = build(REMOTE);
    await svc.send(otpArgs({ msg: msg({ templateId: 'lead_enrolment_otp', body: '', messageClass: 'SECURITY', variables: { code: CODE } }) }));
    const lines = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(lines).toContain('purpose=LEAD_REVEAL_OTP');
    expect(lines).toContain('DIRECT_SEND_BAD_INPUT');
    for (const s of [PHONE, EMAIL, CODE, 'Body text']) expect(lines).not.toContain(s);
  });
});

describe('REMOTE branch with the real PortClients (non-durable op: never queued)', () => {
  it('pinned op definition: sendSecure is non-durable, one transport attempt, 8 s timeout, keyed body hash', () => {
    const op = PORT_DEFS.notify.ops.sendSecure;
    expect(op).toMatchObject({ mutating: true, retries: 0, timeoutMs: 8000 });
    expect(op.durable ?? false).toBe(false); // non-durable: PortClients can never enqueue it
    expect(typeof op.hashBody).toBe('function');
  });
  it('owner down: OWNER_UNAVAILABLE, one transport call, zero outbox rows, hub untouched', async () => {
    const { svc, hub, enqueue, transport } = portsWithFailure(new PortUnavailableError('PORT_NETWORK'));
    expect(await svc.send(otpArgs())).toEqual({ ok: false, error: 'OWNER_UNAVAILABLE' });
    expect(transport.call).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled(); // owner down = 503 to the caller, nothing queued
    expect(hub.sendWithFailover).not.toHaveBeenCalled();
  });
  it('timeout: OWNER_UNAVAILABLE with unknown=true, one call, zero outbox rows, no automatic resend', async () => {
    const { svc, hub, enqueue, transport } = portsWithFailure(new PortUnavailableError('PORT_TIMEOUT'));
    expect(await svc.send(otpArgs())).toEqual({ ok: false, error: 'OWNER_UNAVAILABLE', unknown: true });
    expect(transport.call).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled();
    expect(hub.sendWithFailover).not.toHaveBeenCalled();
  });
});

describe('C1: default-order parity through the real pinned handler with the REAL default messaging config (MESSAGING_CHANNELS_DEFAULT)', () => {
  it('the default class orders would send the SECURE purposes differently — the owner purpose tables override them', () => {
    expect(failoverOrderFor(MESSAGING_CHANNELS_DEFAULT() as never, 'TRANSACTIONAL')).toEqual(['WHATSAPP', 'SMS', 'EMAIL']);
    expect(failoverOrderFor(MESSAGING_CHANNELS_DEFAULT() as never, 'SECURITY')).toEqual(['SMS', 'WHATSAPP']);
  });
  it('LEAD_REVEAL_LINK with e-mail: EMAIL is attempted FIRST (the default TRANSACTIONAL order puts EMAIL last), then WHATSAPP, then SMS; every attempt is TRANSACTIONAL', async () => {
    const o = orderOwner(() => ({ ok: false, error: 'PROVIDER_DOWN', retryable: false }));
    const r = await o.svc.send(linkArgs());
    expect(o.attempts.map((m) => m.channel)).toEqual(['EMAIL', 'WHATSAPP', 'SMS']);
    expect(o.attempts.map((m) => m.messageClass)).toEqual(['TRANSACTIONAL', 'TRANSACTIONAL', 'TRANSACTIONAL']);
    expect(o.attempts[0]).toMatchObject({ channel: 'EMAIL', to: EMAIL, templateId: 'lead_enrolment_link' });
    expect(o.attempts[1]).toMatchObject({ channel: 'WHATSAPP', to: PHONE });
    expect(o.attempts[2]).toMatchObject({ channel: 'SMS', to: PHONE });
    expect(o.captured[0]!.targets.map((t: Row) => t.channel)).toEqual(['EMAIL', 'WHATSAPP', 'SMS']);
    expect(r).toEqual({ ok: false, error: 'SEND_FAILED' });
    expect(o.hub.send).toHaveBeenCalledTimes(3);
    expect(o.enqueue).not.toHaveBeenCalled();
  });
  it('LEAD_REVEAL_LINK with e-mail: EMAIL fails, WHATSAPP accepts → SENT over WHATSAPP (the e-mail target was attempted, not skipped)', async () => {
    const o = orderOwner((m) => (m.channel === 'EMAIL' ? { ok: false, error: 'PROVIDER_DOWN', retryable: false } : { ok: true, id: 'ml_2', retryable: false }));
    const r = await o.svc.send(linkArgs());
    expect(o.attempts.map((m) => m.channel)).toEqual(['EMAIL', 'WHATSAPP']);
    expect(r).toEqual({ ok: true, channel: 'WHATSAPP' });
  });
  it('LEAD_REVEAL_LINK without e-mail: WHATSAPP then SMS, TRANSACTIONAL (EMAIL not attempted)', async () => {
    const o = orderOwner(() => ({ ok: false, error: 'PROVIDER_DOWN', retryable: false }));
    const r = await o.svc.send(linkArgs({ targets: { WHATSAPP: PHONE, SMS: PHONE }, order: ['WHATSAPP', 'SMS'] }));
    expect(o.attempts.map((m) => m.channel)).toEqual(['WHATSAPP', 'SMS']);
    expect(o.attempts.map((m) => m.messageClass)).toEqual(['TRANSACTIONAL', 'TRANSACTIONAL']);
    expect(o.captured[0]!.targets.map((t: Row) => t.channel)).toEqual(['WHATSAPP', 'SMS']);
    expect(r).toEqual({ ok: false, error: 'SEND_FAILED' });
  });
  it('LEAD_REVEAL_OTP: WHATSAPP first then SMS (the default SECURITY order would try SMS first), every attempt SECURITY, code variable travels', async () => {
    const o = orderOwner(() => ({ ok: false, error: 'PROVIDER_DOWN', retryable: false }));
    const r = await o.svc.send(otpArgs());
    expect(o.attempts.map((m) => m.channel)).toEqual(['WHATSAPP', 'SMS']);
    expect(o.attempts.map((m) => m.messageClass)).toEqual(['SECURITY', 'SECURITY']);
    expect(o.captured[0]!.variables).toEqual({ code: CODE });
    expect(o.captured[0]!.targets.map((t: Row) => t.channel)).toEqual(['WHATSAPP', 'SMS']);
    expect(r).toEqual({ ok: false, error: 'SEND_FAILED' });
    expect(o.enqueue).not.toHaveBeenCalled();
  });
  it('LEAD_REVEAL_OTP first channel accepts: exactly one attempt over WHATSAPP and the answer maps to {ok:true, channel:WHATSAPP}', async () => {
    const o = orderOwner(() => ({ ok: true, id: 'ml_9', retryable: false }));
    const r = await o.svc.send(otpArgs());
    expect(o.attempts.map((m) => m.channel)).toEqual(['WHATSAPP']);
    expect(r).toEqual({ ok: true, channel: 'WHATSAPP' });
  });
});

describe('pinned owner handler (BC 0.64.0) through the real PortClients: budget, no stored 429, no code at rest', () => {
  const opt = (n: number, code = CODE) => otpArgs({ key: `lead-reveal-otp:lead_1:ler_abc123:${n}`, msg: msg({ templateId: 'lead_enrolment_otp', subject: 'Your Kiorly verification code', body: `Your Kiorly verification code is ${code}. It is valid for 10 minutes. Never share it.`, messageClass: 'SECURITY', variables: { code } }) });

  it('the 4th send of an hour to one recipient and purpose answers 429, is NOT stored, and a retry is refused again (nothing cached, no fourth provider call)', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const o = pinnedOwner();
    for (let n = 1; n <= 3; n++) expect(await o.svc.send(opt(n, ['111111', '222222', '333333'][n - 1]!))).toEqual({ ok: true, channel: 'WHATSAPP' });
    expect(o.hub.send).toHaveBeenCalledTimes(3);
    expect(o.enqueue).not.toHaveBeenCalled();
    // every successful answer is stored redacted: three fields only, never the code
    for (let n = 1; n <= 3; n++) {
      const slot = await o.store.read(`idem:notify.sendSecure:lead-reveal-otp:lead_1:ler_abc123:${n}`);
      expect(slot?.state).toBe('DONE');
      expect((slot as { body?: unknown } | undefined)?.body).toEqual({ outcome: 'SENT', channel: 'WHATSAPP', messageLogId: 'ml_1' });
      expect(JSON.stringify(slot)).not.toContain(['111111', '222222', '333333'][n - 1]!);
    }
    const fourth = await o.svc.send(opt(4, '444444'));
    expect(fourth).toEqual({ ok: false, error: 'DIRECT_SEND_RATE_LIMITED' });
    expect(await o.store.read('idem:notify.sendSecure:lead-reveal-otp:lead_1:ler_abc123:4')).toBeUndefined(); // 429 is cacheable:false -> the key is released
    // retry of the same key is refused again (not a replay of a stored 429) and sends nothing
    expect(await o.svc.send(opt(4, '444444'))).toEqual({ ok: false, error: 'DIRECT_SEND_RATE_LIMITED' });
    expect(await o.store.read('idem:notify.sendSecure:lead-reveal-otp:lead_1:ler_abc123:4')).toBeUndefined();
    expect(o.hub.send).toHaveBeenCalledTimes(3);
    expect(o.enqueue).not.toHaveBeenCalled();
    const lines = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(lines).toContain('purpose=LEAD_REVEAL_OTP');
    expect(lines).toContain('DIRECT_SEND_RATE_LIMITED');
    for (const s of [PHONE, '111111', '222222', '333333', '444444']) expect(lines).not.toContain(s);
  });

  it('the stored idempotency record of a SECURITY send: keyed body hash (not sha256 of the body), redacted answer; the mock log body is masked; no outbox row', async () => {
    const o = pinnedOwner();
    expect(await o.svc.send(opt(1))).toEqual({ ok: true, channel: 'WHATSAPP' });
    const key = 'idem:notify.sendSecure:lead-reveal-otp:lead_1:ler_abc123:1';
    const slot = await o.store.read(key);
    expect(slot?.state).toBe('DONE');
    const plain = createHash('sha256').update(JSON.stringify(o.captured[0])).digest('hex');
    expect(slot?.bodyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(slot?.bodyHash).not.toBe(plain); // the code/link are outside the hashed value (F1)
    expect(JSON.stringify(slot)).not.toContain(CODE);
    expect(JSON.stringify(slot)).not.toContain(PHONE);
    // the hub (mock MessageLog writer) gets the real body for the adapter but a masked logBody for the stored row
    expect(o.messages).toHaveLength(1);
    expect(o.messages[0]!.body).toContain(CODE);
    expect(o.messages[0]!.logBody).toBe('[redacted:LEAD_REVEAL_OTP]');
    expect(JSON.stringify(o.messages[0]!.logBody)).not.toContain(CODE);
    expect(o.enqueue).not.toHaveBeenCalled();
    expect(o.transport.call).not.toHaveBeenCalled();
  });

  it('a replayed key returns the same redacted answer without a second provider send (and the stored answer has no code)', async () => {
    const o = pinnedOwner();
    const a = opt(1);
    await o.svc.send(a);
    await o.svc.send(a); // same key, same non-secret fields (even with a different code the key would be the same attempt)
    expect(o.hub.send).toHaveBeenCalledTimes(1);
    expect(await o.store.read('idem:notify.sendSecure:lead-reveal-otp:lead_1:ler_abc123:1')).toMatchObject({ state: 'DONE' });
  });
});
