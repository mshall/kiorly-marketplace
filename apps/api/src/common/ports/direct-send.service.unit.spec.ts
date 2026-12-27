/**
 * P12-02-5a: `DirectSendService` (LOCAL branch = the hub unchanged; REMOTE branch = `notify.sendDirect`). FIXTURE_TESTED, synthetic addresses only (example.com, reserved numbers).
 * The owner contract is imported (`assertSendDirectInput`), never re-implemented here.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { MemoryPortStateStore, PortClients, PortError, PortNotWiredError, PortUnavailableError, assertSendDirectInput } from '@kiorly/platform/service-ports/service-ports-public';
import { DIRECT_SEND_LOCAL_PURPOSES_ENV, DirectSendService, directKey, keyPart, localPurposes, type DirectSendMessage } from './direct-send.service';

const REMOTE = { SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'true' } as NodeJS.ProcessEnv;
const msg = (o: Partial<DirectSendMessage> = {}): DirectSendMessage => ({ channel: 'EMAIL', to: 'person@example.com', templateId: 'site_lead_ack', locale: 'en', subject: 'Subject', body: 'Body text', messageClass: 'TRANSACTIONAL', ...o });
const build = (env: NodeJS.ProcessEnv, answer: () => unknown = () => ({ outcome: 'SENT', channel: 'EMAIL', messageLogId: 'ml_1', retryable: false, invalidToken: false })) => {
  const hub = { send: jest.fn(async (_m: unknown) => ({ ok: true, providerRef: 'hub-ref' })), channelMode: () => 'mock' };
  const sendDirect = jest.fn(async (_i: unknown, _o: unknown) => answer());
  const get = jest.fn(() => ({ sendDirect }));
  const svc = new DirectSendService(hub as never, { get } as never);
  svc.env = env;
  return { svc, hub, sendDirect, get };
};
const KEY = 'lead-ack:lead1';

afterEach(() => { jest.restoreAllMocks(); });

describe('LOCAL branch (flag unset, false, or purpose forced local)', () => {
  it.each([[{}], [{ SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'false' }]])('hands the hub the same object and returns its answer untouched (%j)', async (env) => {
    const { svc, hub, get } = build(env as NodeJS.ProcessEnv);
    const m = msg();
    const r = await svc.send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key: KEY, msg: m });
    expect(hub.send).toHaveBeenCalledTimes(1);
    expect(hub.send.mock.calls[0]![0]).toBe(m); // identity: byte for byte today's call
    expect(r).toEqual({ ok: true, providerRef: 'hub-ref' });
    expect(get).not.toHaveBeenCalled();
  });
  it('a purpose listed in the LOCAL list stays local even when the flag is on', async () => {
    const { svc, hub, sendDirect } = build({ ...REMOTE, [DIRECT_SEND_LOCAL_PURPOSES_ENV]: 'LEAD_ACK_AND_TEAM_NOTICE, AI_COST_ALERT' });
    await svc.send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key: KEY, msg: msg() });
    expect(hub.send).toHaveBeenCalledTimes(1);
    expect(sendDirect).not.toHaveBeenCalled();
    expect(svc.isRemote('AVAILABILITY_NOTICE')).toBe(true);
  });
  it('an unknown purpose in the LOCAL list is a start-up error', () => {
    expect(() => localPurposes({ [DIRECT_SEND_LOCAL_PURPOSES_ENV]: 'LEAD_ACK_AND_TEAM_NOTICE,TYPO' })).toThrow(/unknown purpose/);
    expect(localPurposes({}).size).toBe(0);
  });
});

describe('REMOTE branch: request construction', () => {
  it('never calls the hub; one port call with the key and the purpose tier; input accepted by the owner contract; fixed class omitted; default market', async () => {
    const { svc, hub, sendDirect } = build(REMOTE);
    const r = await svc.send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key: KEY, msg: msg({ sub: 'sub-1' }) });
    expect(hub.send).not.toHaveBeenCalled();
    expect(sendDirect).toHaveBeenCalledTimes(1);
    const [input, opts] = sendDirect.mock.calls[0] as [Record<string, unknown>, Record<string, unknown>];
    expect(opts).toEqual({ idempotencyKey: KEY, tier: 'notice' });
    expect(() => assertSendDirectInput(input)).not.toThrow();
    expect(input).toMatchObject({ purpose: 'LEAD_ACK_AND_TEAM_NOTICE', market: 'EG', targets: [{ channel: 'EMAIL', kind: 'EMAIL', value: 'person@example.com' }], sub: 'sub-1', body: 'Body text', subject: 'Subject' });
    expect(input).not.toHaveProperty('messageClass'); // fixed TRANSACTIONAL: passing it would be a 400
    expect(input).not.toHaveProperty('recipient');
    expect(r).toEqual({ ok: true, id: 'ml_1' });
  });
  it('a purpose that allows a choice of class keeps the site class; the site market wins over the default', async () => {
    const { svc, sendDirect } = build(REMOTE);
    await svc.send({ site: 'AVAILABILITY_NOTICE', key: 'launch-notice:r1', msg: msg({ channel: 'SMS', to: '+201000000000', messageClass: 'TRANSACTIONAL', market: 'SA' }) });
    const input = sendDirect.mock.calls[0]![0] as Record<string, unknown>;
    expect(() => assertSendDirectInput(input)).not.toThrow();
    expect(input).toMatchObject({ messageClass: 'TRANSACTIONAL', market: 'SA', targets: [{ channel: 'SMS', kind: 'PHONE_E164', value: '+201000000000' }] });
  });
  it('an unsafe sub is left out instead of failing the send', async () => {
    const { svc, sendDirect } = build(REMOTE);
    await svc.send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key: KEY, msg: msg({ sub: 'a|b' }) });
    expect(sendDirect.mock.calls[0]![0]).not.toHaveProperty('sub');
  });
  it('queue false carries no tier (OPS_LEAD_ALERT: the caller owns its retry)', async () => {
    const { svc, sendDirect } = build(REMOTE);
    await svc.send({ site: 'OPS_LEAD_ALERT', key: 'ops-alert:n1:EMAIL:1', msg: msg(), queue: false });
    expect(sendDirect.mock.calls[0]![1]).toEqual({ idempotencyKey: 'ops-alert:n1:EMAIL:1', queue: false });
  });
  it('P12-02-5d: forwards the named template variables (OPS_LEAD_ALERT WhatsApp template values) and the contract accepts the map', async () => {
    const { svc, hub, sendDirect } = build(REMOTE);
    await svc.send({ site: 'OPS_LEAD_ALERT', key: 'ops-alert:n1:WHATSAPP:1', queue: false, msg: msg({ channel: 'WHATSAPP', to: '+201000000000', subject: undefined, variables: { org: 'Alert Lab', kindLabel: 'Lab' } }) });
    expect(hub.send).not.toHaveBeenCalled();
    const [input, opts] = sendDirect.mock.calls[0] as [Record<string, unknown>, Record<string, unknown>];
    expect(opts).toEqual({ idempotencyKey: 'ops-alert:n1:WHATSAPP:1', queue: false });
    expect(() => assertSendDirectInput(input)).not.toThrow();
    expect(input).toMatchObject({ purpose: 'OPS_LEAD_ALERT', variables: { org: 'Alert Lab', kindLabel: 'Lab' }, targets: [{ channel: 'WHATSAPP', kind: 'PHONE_E164', value: '+201000000000' }] });
    expect(input).not.toHaveProperty('subject');
    expect(input).not.toHaveProperty('messageClass');
  });
  it('P12-02-5d: a variable map the contract refuses is a Marketplace-side refusal, never a send', async () => {
    const { svc, sendDirect } = build(REMOTE);
    const r = await svc.send({ site: 'OPS_LEAD_ALERT', key: 'ops-alert:n1:WHATSAPP:1', queue: false, msg: msg({ channel: 'WHATSAPP', to: '+201000000000', subject: undefined, variables: { org: 5 } as never }) });
    expect(r).toEqual({ ok: false, error: 'DIRECT_SEND_BAD_INPUT' });
    expect(sendDirect).not.toHaveBeenCalled();
  });
  it('mutation guard: a fixed-class purpose with a class passed through would be refused by the contract', () => {
    expect(() => assertSendDirectInput({ purpose: 'LEAD_ACK_AND_TEAM_NOTICE', templateId: 't1', locale: 'en', market: 'EG', targets: [{ channel: 'EMAIL', kind: 'EMAIL', value: 'p@example.com' }], body: 'b', messageClass: 'TRANSACTIONAL', issuedAt: new Date().toISOString() })).toThrow();
  });
});

describe('REMOTE branch: refusals before the call (Marketplace side, never a production 400)', () => {
  it.each([
    ['empty body', { body: '' }, 'DIRECT_SEND_BAD_INPUT'],
    ['an e-mail address on a phone channel', { channel: 'SMS' as const, to: 'person@example.com' }, 'DIRECT_SEND_BAD_INPUT'],
    ['a phone number that is not E.164', { channel: 'WHATSAPP' as const, to: '0100000000' }, 'DIRECT_SEND_BAD_INPUT'],
    ['an unknown locale', { locale: 'xx' }, 'DIRECT_SEND_BAD_INPUT'],
  ])('%s', async (_n, over, code) => {
    const { svc, sendDirect } = build(REMOTE);
    expect(await svc.send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key: KEY, msg: msg(over as Partial<DirectSendMessage>) })).toEqual({ ok: false, error: code });
    expect(sendDirect).not.toHaveBeenCalled();
  });
  it('a bad idempotency key is refused (too short, bad characters)', async () => {
    const { svc, sendDirect } = build(REMOTE);
    for (const key of ['short', 'has space in it', 'a@b.example:lead']) expect(await svc.send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key, msg: msg() })).toEqual({ ok: false, error: 'DIRECT_SEND_BAD_KEY' });
    expect(sendDirect).not.toHaveBeenCalled();
  });
  it('REMOTE without PortClients is a typed refusal, never a hub call', async () => {
    const hub = { send: jest.fn() };
    const svc = new DirectSendService(hub as never);
    svc.env = REMOTE;
    expect(await svc.send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key: KEY, msg: msg() })).toEqual({ ok: false, error: 'DIRECT_SEND_NOT_CONFIGURED' });
    expect(hub.send).not.toHaveBeenCalled();
  });
});

describe('REMOTE branch: answer and error mapping (never throws)', () => {
  const answers: [string, unknown, unknown][] = [
    ['SENT', { outcome: 'SENT', messageLogId: 'ml_2' }, { ok: true, id: 'ml_2' }],
    ['ACCEPTED', { outcome: 'ACCEPTED', messageLogId: null }, { ok: true }],
    ['SUPPRESSED', { outcome: 'SUPPRESSED' }, { ok: false, error: 'ADDRESS_SUPPRESSED' }],
    ['FAILED not retryable', { outcome: 'FAILED', retryable: false }, { ok: false, error: 'SEND_FAILED', retryable: false }],
    ['FAILED with a dead token', { outcome: 'FAILED', retryable: false, invalidToken: true }, { ok: false, error: 'SEND_FAILED', retryable: false, invalidToken: true }],
    ['queued (owner unreachable, durable)', { queued: true, reason: 'PORT_NETWORK' }, { ok: false, queued: true, error: 'QUEUED' }],
    ['an answer of no known shape', { nope: 1 }, { ok: false, error: 'DIRECT_SEND_BAD_ANSWER' }],
  ];
  it.each(answers)('%s', async (_n, answer, expected) => {
    const { svc } = build(REMOTE, () => answer);
    expect(await svc.send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key: KEY, msg: msg() })).toEqual(expected);
  });
  it.each([
    ['owner unavailable', new PortUnavailableError('PORT_CIRCUIT_OPEN'), 'OWNER_UNAVAILABLE'],
    ['op not wired at the owner', new PortNotWiredError('notify', 'sendDirect'), 'DIRECT_SEND_NOT_WIRED'],
    ['caller not allowed', new PortError(403, 'DIRECT_SEND_CALLER_NOT_ALLOWED'), 'DIRECT_SEND_CALLER_NOT_ALLOWED'],
    ['idempotency key reused with a different body', new PortError(409, 'IDEMPOTENCY_KEY_REUSED'), 'IDEMPOTENCY_KEY_REUSED'],
    ['anything else', new Error('boom with person@example.com'), 'DIRECT_SEND_ERROR'],
  ])('%s becomes a typed result, not a throw', async (_n, err, code) => {
    const { svc } = build(REMOTE, () => { throw err; });
    expect(await svc.send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key: KEY, msg: msg() })).toEqual({ ok: false, error: code });
  });
  it('logs the purpose and a code only: no recipient, no body, no key', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc } = build(REMOTE, () => { throw new Error('boom person@example.com'); });
    await svc.send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key: KEY, msg: msg({ body: 'SECRET-BODY' }) });
    const lines = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(lines).toContain('purpose=LEAD_ACK_AND_TEAM_NOTICE');
    for (const s of ['person@example.com', 'SECRET-BODY', KEY]) expect(lines).not.toContain(s);
  });
});

describe('REMOTE branch with the real PortClients (owner down)', () => {
  it('a durable call with the owner down is queued once, in the notice tier, by key; the helper reports queued', async () => {
    const enqueue = jest.fn(async (_p: unknown, _i: unknown) => undefined);
    const transport = { call: jest.fn(async () => { throw new PortUnavailableError('PORT_NETWORK'); }) };
    const ports = new PortClients({ get: () => async () => ({}) } as never, new MemoryPortStateStore() as never, transport as never, { enqueue, register: () => undefined } as never, {} as never);
    ports.env = REMOTE;
    const hub = { send: jest.fn() };
    const svc = new DirectSendService(hub as never, ports);
    svc.env = REMOTE;
    const r = await svc.send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key: KEY, msg: msg() });
    expect(r).toEqual({ ok: false, queued: true, error: 'QUEUED' });
    expect(hub.send).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]![1]).toMatchObject({ type: 'svc.port.notify.sendDirect:notice', dedupeKey: `svc.port:notify.sendDirect:${KEY}` });
  });
  it('queue false with the owner down is a typed OWNER_UNAVAILABLE and no outbox row', async () => {
    const enqueue = jest.fn();
    const transport = { call: jest.fn(async () => { throw new PortUnavailableError('PORT_5XX'); }) };
    const ports = new PortClients({ get: () => async () => ({}) } as never, new MemoryPortStateStore() as never, transport as never, { enqueue, register: () => undefined } as never, {} as never);
    ports.env = REMOTE;
    const svc = new DirectSendService({ send: jest.fn() } as never, ports);
    svc.env = REMOTE;
    expect(await svc.send({ site: 'OPS_LEAD_ALERT', key: 'ops-alert:n1:EMAIL:1', msg: msg(), queue: false })).toEqual({ ok: false, error: 'OWNER_UNAVAILABLE' });
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe('idempotency key parts', () => {
  it('keeps a short safe id readable and replaces anything else with h plus 16 hex (no raw address in a key)', () => {
    expect(keyPart('lead_01HX-1.a')).toBe('lead_01HX-1.a');
    expect(keyPart('person@example.com')).toMatch(/^h[0-9a-f]{16}$/);
    expect(keyPart('person@example.com')).not.toBe(keyPart('other@example.com'));
    expect(directKey('lead-team', 'lead1', 'person@example.com')).not.toContain('example.com');
  });
});
