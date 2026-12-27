/**
 * P12-02-5c: `lead-reveal.service.ts` SECURITY sites (`LEAD_REVEAL_LINK` at :126, `LEAD_REVEAL_OTP` at :197) through `SecureSendService`.
 * FIXTURE_TESTED, synthetic recipients, synthetic codes/tokens only; no real provider, no database.
 *
 * The LOCAL golden is written first and is green against the unchanged source: it pins the exact `hub.sendWithFailover` call the two sites make today
 * (base object, insertion order, targets map, explicit order, stored channel / cleared hash on a hub failure). The REMOTE suite pins the swap.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Logger, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { encryptField } from '@kiorly/platform/common/crypto';
import { ApiError } from '@kiorly/platform/common/errors';
import { SlidingWindowLimiter } from '@kiorly/platform/common/rate-limit';
import { MemoryPortStateStore, PortClients, PortError, PortRegistry, PortUnavailableError, assertSendSecureInput } from '@kiorly/platform/service-ports/service-ports-public';
import { NotifyDirectHandlers } from '@kiorly/platform/service-ports/notify-direct-handlers';
import { SecureSendService } from '../common/ports/secure-send.service';
import { LINK_TEMPLATE_ID, OTP_TEMPLATE_ID, OTP_RESEND_MS, hashOtp, hashToken, linkMessage, otpMessage } from './lead-reveal';
import { LeadRevealService } from './lead-reveal.service';

type Row = Record<string, any>;

const PHONE = '+201012345678';
const EMAIL = 'lead.golden@example.com';
const IP = '203.0.113.7';
const TOKEN = 'T'.repeat(43); // 43 url-safe characters, shape-valid; synthetic
const ADMIN = { sub: 'admin_1', name: 'Golden Admin' } as unknown as AuthUser;

/** In-memory stand-in for the Prisma service slice `LeadRevealService` touches (synthetic rows only; `$transaction` runs the callback on the same store). */
function makeRig(o: { email?: string | null; secure?: unknown; } = {}) {
  const revealRows: Row[] = [];
  const auditLogs: Row[] = [];
  const leadEvents: Row[] = [];
  const requests = new Map<string, Row>();
  const leads = new Map<string, Row>();
  const partnerEnrolments = new Map<string, Row>();
  const enrolments: Row[] = [];

  const applyData = (row: Row, data: Row) => {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && 'increment' in (v as object)) row[k] = (row[k] ?? 0) + (v as { increment: number }).increment;
      else row[k] = v;
    }
    return row;
  };
  const matches = (row: Row, where: Row): boolean => {
    for (const [k, v] of Object.entries(where)) {
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        const w = v as Row;
        if ('not' in w) { if (row[k] === w.not) return false; }
        else if ('gt' in w) { if (!(row[k] != null && row[k] > w.gt)) return false; }
        else if ('lte' in w) { if (!(row[k] != null && row[k] <= w.lte)) return false; }
        else throw new Error(`unsupported where operator on ${k}`);
      } else if (row[k] !== v) return false;
    }
    return true;
  };
  const findReveal = (where: Row) => revealRows.find((r) => (where.id !== undefined && r.id === where.id) || (where.tokenHash !== undefined && r.tokenHash === where.tokenHash));

  const prisma: Row = {
    leadOnboardingRequest: {
      findUnique: async ({ where }: Row) => { const r = requests.get(where.id); return r ? { ...r } : null; },
      findUniqueOrThrow: async ({ where }: Row) => { const r = requests.get(where.id); if (!r) throw new Error('not found'); return { ...r }; },
      updateMany: async ({ where, data }: Row) => { const hit = [...requests.values()].filter((r) => matches(r, where)); hit.forEach((r) => applyData(r, data)); return { count: hit.length }; },
    },
    lead: { findUnique: async ({ where }: Row) => { const l = leads.get(where.id); return l ? { ...l } : null; } },
    leadEnrolmentReveal: {
      findUnique: async ({ where }: Row) => { const r = findReveal(where); return r ? { ...r } : null; },
      findFirst: async ({ where }: Row) => { const r = revealRows.find((x) => matches(x, where)); return r ? { ...r } : null; },
      count: async ({ where }: Row) => revealRows.filter((r) => matches(r, where)).length,
      create: async ({ data }: Row) => {
        const row: Row = { status: 'ACTIVE', otpSends: 0, otpSentAt: null, otpHash: null, otpExpiresAt: null, otpFails: 0, failsTotal: 0, revealedAt: null, linkChannel: null, linkSentAt: null, createdAt: new Date(), ...data };
        revealRows.push(row);
        return row;
      },
      update: async ({ where, data }: Row) => { const r = findReveal(where); if (!r) throw new Error('not found'); return applyData(r, data); },
      updateMany: async ({ where, data }: Row) => { const hit = revealRows.filter((r) => matches(r, where)); hit.forEach((r) => applyData(r, data)); return { count: hit.length }; },
    },
    auditLog: { create: async ({ data }: Row) => { auditLogs.push(data); return data; } },
    leadEvent: { create: async ({ data }: Row) => { leadEvents.push(data); return data; } },
    $queryRawUnsafe: async () => [],
    $executeRawUnsafe: async () => 0,
    $transaction: async (fn: (tx: Row) => Promise<unknown>) => fn(prisma),
  };
  const providerAccess = {
    partnerEnrolment: jest.fn((_tx?: unknown) => ({
      findUnique: async ({ where }: Row) => partnerEnrolments.get(where.id) ?? null,
      update: async ({ where, data }: Row) => { const e = partnerEnrolments.get(where.id); if (!e) throw new Error('not found'); Object.assign(e, data); return e; },
    })),
  };
  const serviceHandles = {
    create: jest.fn(async (_actor: string, input: Row) => {
      const e: Row = { id: `enr_${enrolments.length + 1}`, kind: input.kind, code: `kxe_SECRET_ENROLMENT_CODE_${enrolments.length + 1}`, status: 'ACTIVE' };
      enrolments.push(e); partnerEnrolments.set(e.id, e);
      return e;
    }),
  };
  const hub = {
    sendWithFailover: jest.fn(async (_base: Row, targets: Row, opts: Row) => ({ ok: true, channel: opts.order.find((c: string) => targets[c] === undefined ? false : true), attempts: [], row: {} })),
    send: jest.fn(async () => ({ ok: true })),
    channelMode: () => 'mock',
  };

  requests.set('req_1', { id: 'req_1', leadId: 'lead_1', status: 'APPROVED', mode: 'CONNECTED', kind: 'LAB', enrolmentId: null, legalName: 'Golden Lab', contactRef: 'ref-1' });
  leads.set('lead_1', { id: 'lead_1', ref: 'KL-0001', phoneEnc: encryptField(PHONE), emailEnc: o.email === null ? null : encryptField(o.email ?? EMAIL), locale: 'en', market: 'EG' });
  partnerEnrolments.set('enr_seed', { id: 'enr_seed', status: 'ACTIVE', kind: 'LAB', expiresAt: new Date(Date.now() + 86_400_000) });
  const revealRow = (token: string, over: Row = {}): Row => {
    const row: Row = { id: 'ler_1', requestId: 'req_1', leadId: 'lead_1', enrolmentId: 'enr_seed', tokenHash: hashToken(token), codeEnc: encryptField('kxe_SECRET_ENROLMENT_CODE_1'), expiresAt: new Date(Date.now() + 3_600_000), status: 'ACTIVE', otpSends: 0, otpSentAt: null, otpHash: null, otpExpiresAt: null, otpFails: 0, failsTotal: 0, createdAt: new Date(), revealedAt: null, createdBy: 'admin_1', ...over };
    revealRows.push(row);
    return row;
  };
  const svc = new LeadRevealService(prisma as never, hub as never, serviceHandles as never, providerAccess as never, undefined, o.secure as never);
  return { svc, hub, prisma, providerAccess, serviceHandles, enrollments: enrolments, revealRows, revealRow, auditLogs, leadEvents };
}

const SAVED: Record<string, string | undefined> = {};
beforeEach(() => {
  SAVED.RATE_LIMIT_STORE = process.env.RATE_LIMIT_STORE;
  SAVED.SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE = process.env.SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE;
  process.env.RATE_LIMIT_STORE = 'memory'; // the service's plain in-memory limiter for a unit test (never production)
  delete process.env.SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE;
});
afterEach(() => {
  for (const k of Object.keys(SAVED)) { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; }
  jest.restoreAllMocks();
});

describe('LOCAL golden (flag unset): the exact hub.sendWithFailover call each site makes today', () => {
  it('site 1 link, e-mail address given: EMAIL/WHATSAPP/SMS targets, order EMAIL first, the same base object; channel and sent time stored', async () => {
    const r = makeRig();
    const res = await r.svc.sendSecure(ADMIN, 'req_1');
    expect(r.hub.sendWithFailover).toHaveBeenCalledTimes(1);
    expect(r.hub.send).not.toHaveBeenCalled();
    const [base, targets, opts] = r.hub.sendWithFailover.mock.calls[0] as [Row, Row, Row];
    expect(Object.keys(base)).toEqual(['templateId', 'locale', 'subject', 'body', 'messageClass', 'market']); // today's object, byte for byte
    expect(base.templateId).toBe(LINK_TEMPLATE_ID);
    expect(base.locale).toBe('en');
    expect(base.messageClass).toBe('TRANSACTIONAL');
    expect(base.market).toBe('EG');
    expect(base.subject).toBe(linkMessage('en', 'x').subject);
    const m = /^Your Kiorly onboarding code is ready\. Open this secure link within 24 hours, then confirm your phone with a code we send you: (http:\/\/localhost:4000\/api\/v1\/public\/lead-enrolment#[A-Za-z0-9_-]{43}) \. The link works once\.$/.exec(base.body as string);
    expect(m).not.toBeNull();
    expect(targets).toEqual({ WHATSAPP: PHONE, SMS: PHONE, EMAIL: EMAIL });
    expect(opts).toEqual({ order: ['EMAIL', 'WHATSAPP', 'SMS'] });
    expect(res).toMatchObject({ sent: true, channel: 'EMAIL' });
    expect(typeof res.revealId).toBe('string');
    const row = r.revealRows.find((x) => x.id === res.revealId)!;
    expect(row.linkChannel).toBe('EMAIL');
    expect(row.linkSentAt).toBeInstanceOf(Date);
    expect(JSON.stringify(res)).not.toContain(m![1]!); // the token is never in the answer
    expect(r.auditLogs.map((a) => a.action)).toEqual(expect.arrayContaining(['lead_enrolment_reveal.secure_link_sent', 'lead_enrolment_reveal.enrolment_issued']));
    expect(r.leadEvents.map((e) => e.data.action)).toContain('SECURE_LINK_SENT');
  });

  it('site 1 link, no e-mail address: phone targets only and WHATSAPP first', async () => {
    const r = makeRig({ email: null });
    const res = await r.svc.sendSecure(ADMIN, 'req_1');
    const [base, targets, opts] = r.hub.sendWithFailover.mock.calls[0] as [Row, Row, Row];
    expect(targets).toEqual({ WHATSAPP: PHONE, SMS: PHONE });
    expect(opts).toEqual({ order: ['WHATSAPP', 'SMS'] });
    expect(base.subject).toBe(linkMessage('en', 'x').subject);
    expect(res).toMatchObject({ sent: true, channel: 'WHATSAPP' });
  });

  it('site 1 link, hub failure: link revoked and the admin answer unchanged (NOT_DELIVERED), show-once code left for the existing path', async () => {
    const r = makeRig();
    r.hub.sendWithFailover.mockResolvedValueOnce({ ok: false, channel: undefined, attempts: [], row: undefined } as never);
    const res = await r.svc.sendSecure(ADMIN, 'req_1');
    expect(res).toMatchObject({ sent: false, channel: null, reason: 'NOT_DELIVERED' });
    const row = r.revealRows.find((x) => x.id === res.revealId)!;
    expect(row.status).toBe('REVOKED');
    expect(row.codeEnc).toBeNull();
    expect(r.auditLogs.map((a) => a.action)).toContain('lead_enrolment_reveal.secure_link_failed');
    expect(r.leadEvents.map((e) => e.data.action)).toContain('SECURE_LINK_FAILED');
  });

  it('site 2 one-time code: the same SECURITY base object (variables { code }), WHATSAPP then SMS, hash of that code stored', async () => {
    const r = makeRig();
    const row = r.revealRow(TOKEN);
    const res = await r.svc.sendOtp(TOKEN, IP);
    expect(r.hub.sendWithFailover).toHaveBeenCalledTimes(1);
    expect(r.hub.send).not.toHaveBeenCalled();
    const [base, targets, opts] = r.hub.sendWithFailover.mock.calls[0] as [Row, Row, Row];
    const otp = base.variables.code as string;
    expect(otp).toMatch(/^[0-9]{6}$/);
    expect(Object.keys(base)).toEqual(['templateId', 'locale', 'subject', 'body', 'messageClass', 'market', 'variables']);
    expect(base).toEqual({ templateId: OTP_TEMPLATE_ID, locale: 'en', subject: otpMessage('en', otp).subject, body: otpMessage('en', otp).body, messageClass: 'SECURITY', market: 'EG', variables: { code: otp } });
    expect(targets).toEqual({ WHATSAPP: PHONE, SMS: PHONE });
    expect(opts).toEqual({ order: ['WHATSAPP', 'SMS'] });
    expect(res).toMatchObject({ sent: true, expiresInSec: 600, sendsLeft: 2 });
    expect(res.phoneMasked).toMatch(/\*\*\*\*/);
    expect(JSON.stringify(res)).not.toContain(PHONE);
    expect(JSON.stringify(res)).not.toContain(otp);
    expect(row.otpSends).toBe(1);
    expect(row.otpHash).toBe(hashOtp(hashToken(TOKEN), otp));
    expect(row.otpSentAt).toBeInstanceOf(Date);
  });

  it('site 2 one-time code, hub failure: the claimed hash is cleared and the user-facing 502 OTP_NOT_SENT is unchanged', async () => {
    const r = makeRig();
    const row = r.revealRow(TOKEN);
    r.hub.sendWithFailover.mockResolvedValueOnce({ ok: false, channel: undefined, attempts: [], row: undefined } as never);
    const err = await r.svc.sendOtp(TOKEN, IP).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).getStatus()).toBe(502);
    expect((err as ApiError).code).toBe('OTP_NOT_SENT');
    expect(row.otpSends).toBe(1);
    expect(row.otpHash).toBeNull();
    expect(row.otpExpiresAt).toBeNull();
    expect(r.auditLogs.filter((a) => a.action === 'lead_enrolment_reveal.otp_sent')).toHaveLength(0);
  });
});

// ───────────────────────────── REMOTE (flag SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE=true) ─────────────────────────────

const REMOTE = { SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE: 'true' } as NodeJS.ProcessEnv;
const SENT_EMAIL = { outcome: 'SENT', channel: 'EMAIL', messageLogId: 'ml_1' };
const SENT_WHATSAPP = { outcome: 'SENT', channel: 'WHATSAPP', messageLogId: 'ml_2' };

/** The service with a `SecureSendService` over a fake `notify.sendSecure` (records every call and its options). */
function remoteRig(answer: (input: Row, opts: Row) => unknown | Promise<unknown> = () => SENT_EMAIL, o: { email?: string | null } = {}) {
  const rig = makeRig(o);
  const calls: Array<[Row, Row]> = [];
  const sendSecure = jest.fn(async (input: Row, opts: Row) => { calls.push([JSON.parse(JSON.stringify(input)), { ...opts }]); return answer(input, opts); });
  const secure = new SecureSendService(rig.hub as never, { get: () => ({ sendSecure }) } as never);
  secure.env = REMOTE;
  const svc = new LeadRevealService(rig.prisma as never, rig.hub as never, rig.serviceHandles as never, rig.providerAccess as never, undefined, secure as never);
  return { ...rig, svc, secure, sendSecure, calls };
}

const spyAllLogs = () => {
  const lines: string[] = [];
  for (const m of ['log', 'warn', 'error', 'debug', 'verbose'] as const) jest.spyOn(Logger.prototype, m).mockImplementation((...args: unknown[]) => { lines.push(args.map((a) => String(a)).join(' ')); });
  return lines;
};

describe('REMOTE site 1 (link): one notify.sendSecure LEAD_REVEAL_LINK call, never the hub', () => {
  it('builds the contract-valid failover input, keys it by the reveal row, stores the returned channel; no token, code or recipient in logs, answer or audit', async () => {
    const lines = spyAllLogs();
    const r = remoteRig();
    const res = await r.svc.sendSecure(ADMIN, 'req_1');
    expect(r.hub.sendWithFailover).not.toHaveBeenCalled();
    expect(r.hub.send).not.toHaveBeenCalled();
    expect(r.sendSecure).toHaveBeenCalledTimes(1);
    const [input, opts] = r.calls[0]!;
    expect(opts).toEqual({ idempotencyKey: `lead-reveal-link:${res.revealId}` });
    expect(() => assertSendSecureInput(input)).not.toThrow();
    expect(input).toMatchObject({ purpose: 'LEAD_REVEAL_LINK', templateId: LINK_TEMPLATE_ID, locale: 'en', market: 'EG', subject: linkMessage('en', 'x').subject });
    expect(input.targets).toEqual([{ channel: 'EMAIL', kind: 'EMAIL', value: EMAIL }, { channel: 'WHATSAPP', kind: 'PHONE_E164', value: PHONE }, { channel: 'SMS', kind: 'PHONE_E164', value: PHONE }]);
    for (const k of ['messageClass', 'data', 'issuedAt', 'recipient', 'sub', 'variables']) expect(input).not.toHaveProperty(k);
    const token = /#([A-Za-z0-9_-]{43})/.exec(input.body as string)![1]!; // the caller renders the body: the owner gets the real link
    expect(res).toMatchObject({ sent: true, channel: 'EMAIL' });
    const row = r.revealRows.find((x) => x.id === res.revealId)!;
    expect(row.linkChannel).toBe('EMAIL');
    expect(row.linkSentAt).toBeInstanceOf(Date);
    expect(row.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token); // only the hash is stored
    const logs = lines.join('\n');
    for (const s of [token, PHONE, EMAIL, 'kxe_SECRET_ENROLMENT_CODE_1']) expect(logs).not.toContain(s);
    expect(JSON.stringify(res)).not.toContain(token);
    expect(JSON.stringify(res)).not.toContain('kxe_SECRET_ENROLMENT_CODE_1');
    const stored = JSON.stringify({ audit: r.auditLogs, trail: r.leadEvents });
    expect(stored).not.toContain(token);
    expect(stored).not.toContain('kxe_SECRET_ENROLMENT_CODE_1');
  });

  it('no e-mail address: the contract input has the two phone targets only, in the site order', async () => {
    const r = remoteRig(() => SENT_WHATSAPP, { email: null });
    const res = await r.svc.sendSecure(ADMIN, 'req_1');
    const [input, opts] = r.calls[0]!;
    expect(() => assertSendSecureInput(input)).not.toThrow();
    expect(input.targets).toEqual([{ channel: 'WHATSAPP', kind: 'PHONE_E164', value: PHONE }, { channel: 'SMS', kind: 'PHONE_E164', value: PHONE }]);
    expect(opts).toEqual({ idempotencyKey: `lead-reveal-link:${res.revealId}` });
    expect(res).toMatchObject({ sent: true, channel: 'WHATSAPP' });
  });

  it.each([
    ['owner down (network)', () => { throw new PortUnavailableError('PORT_NETWORK'); }, 'NOT_DELIVERED'],
    ['owner rate limit (429)', () => { throw new PortError(429, 'DIRECT_SEND_RATE_LIMITED'); }, 'NOT_DELIVERED'],
    ['a FAILED answer', () => ({ outcome: 'FAILED', channel: 'EMAIL', messageLogId: 'ml_9' }), 'NOT_DELIVERED'],
    ['a SUPPRESSED answer', () => ({ outcome: 'SUPPRESSED', channel: null, messageLogId: null }), 'NOT_DELIVERED'],
    ['a timeout (UNKNOWN)', () => { throw new PortUnavailableError('PORT_TIMEOUT'); }, 'DELIVERY_UNKNOWN'],
  ])('%s: link revoked, admin told (%s), one call, never queued and no automatic resend', async (_n, answer, reason) => {
    const r = remoteRig(answer);
    const res = await r.svc.sendSecure(ADMIN, 'req_1');
    expect(res).toMatchObject({ sent: false, channel: null, reason });
    expect(r.sendSecure).toHaveBeenCalledTimes(1);
    expect(r.hub.sendWithFailover).not.toHaveBeenCalled();
    const row = r.revealRows.find((x) => x.id === res.revealId)!;
    expect(row.status).toBe('REVOKED');
    expect(row.codeEnc).toBeNull();
    expect(r.auditLogs.map((a) => a.action)).toContain('lead_enrolment_reveal.secure_link_failed');
  });
});

describe('REMOTE site 2 (one-time code): one notify.sendSecure LEAD_REVEAL_OTP call per attempt, never the hub', () => {
  it('SECURITY input: variables { code }, no messageClass, WHATSAPP/SMS targets, the site locale/market; key = reveal row + attempt number', async () => {
    const r = remoteRig(() => SENT_WHATSAPP);
    const row = r.revealRow(TOKEN);
    const res = await r.svc.sendOtp(TOKEN, IP);
    expect(r.hub.sendWithFailover).not.toHaveBeenCalled();
    expect(r.hub.send).not.toHaveBeenCalled();
    expect(r.sendSecure).toHaveBeenCalledTimes(1);
    const [input, opts] = r.calls[0]!;
    const otp = input.variables.code as string;
    expect(otp).toMatch(/^[0-9]{6}$/);
    expect(() => assertSendSecureInput(input)).not.toThrow();
    expect(input).toMatchObject({ purpose: 'LEAD_REVEAL_OTP', templateId: OTP_TEMPLATE_ID, locale: 'en', market: 'EG', subject: otpMessage('en', otp).subject, body: otpMessage('en', otp).body, variables: { code: otp } });
    expect(input.targets).toEqual([{ channel: 'WHATSAPP', kind: 'PHONE_E164', value: PHONE }, { channel: 'SMS', kind: 'PHONE_E164', value: PHONE }]);
    expect(input).not.toHaveProperty('messageClass');
    expect(input).not.toHaveProperty('issuedAt');
    expect(input).not.toHaveProperty('sub');
    expect(opts).toEqual({ idempotencyKey: 'lead-reveal-otp:lead_1:ler_1:1' });
    expect(res).toMatchObject({ sent: true, expiresInSec: 600, sendsLeft: 2 });
    expect(row.otpSends).toBe(1);
    expect(row.otpHash).toBe(hashOtp(hashToken(TOKEN), otp));
  });

  it.each([
    ['owner down (network)', () => { throw new PortUnavailableError('PORT_NETWORK'); }, 502, 'OTP_NOT_SENT', false],
    ['owner rate limit (429)', () => { throw new PortError(429, 'DIRECT_SEND_RATE_LIMITED'); }, 502, 'OTP_NOT_SENT', false],
    ['retryable provider failure (502)', () => { throw new PortError(502, 'DIRECT_SEND_RETRYABLE_FAILURE'); }, 502, 'OTP_NOT_SENT', false],
    ['a FAILED answer', () => ({ outcome: 'FAILED', channel: 'SMS', messageLogId: 'ml_9' }), 502, 'OTP_NOT_SENT', false],
    ['a SUPPRESSED answer', () => ({ outcome: 'SUPPRESSED', channel: null, messageLogId: null }), 502, 'OTP_NOT_SENT', false],
  ])('%s: user-facing 502 OTP_NOT_SENT, claimed hash cleared, one call, no queue, no resend', async (_n, answer, status, code, keepsHash) => {
    const r = remoteRig(answer);
    const row = r.revealRow(TOKEN);
    const err = await r.svc.sendOtp(TOKEN, IP).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).getStatus()).toBe(status);
    expect((err as ApiError).code).toBe(code);
    expect(r.sendSecure).toHaveBeenCalledTimes(1);
    expect(r.hub.sendWithFailover).not.toHaveBeenCalled();
    expect(keepsHash ? row.otpHash : !row.otpHash).toBe(true); // known non-delivery: cleared
    expect(r.auditLogs.filter((a) => a.action === 'lead_enrolment_reveal.otp_sent')).toHaveLength(0);
  });

  it('timeout = UNKNOWN: 503 OTP_STATUS_UNKNOWN, the stored hash is kept so a code that arrives still verifies, one call and no resend', async () => {
    const r = remoteRig(() => { throw new PortUnavailableError('PORT_TIMEOUT'); });
    const row = r.revealRow(TOKEN);
    const err = await r.svc.sendOtp(TOKEN, IP).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).getStatus()).toBe(503);
    expect((err as ApiError).code).toBe('OTP_STATUS_UNKNOWN');
    expect(r.sendSecure).toHaveBeenCalledTimes(1);
    expect(r.hub.sendWithFailover).not.toHaveBeenCalled();
    const otp = r.calls[0]![0].variables.code as string;
    expect(row.otpSends).toBe(1);
    expect(row.otpHash).toBe(hashOtp(hashToken(TOKEN), otp)); // UNKNOWN: not cleared, the code may have been delivered
    // a second request inside the resend window is refused before any send: no resend, no new key
    const tooSoon = await r.svc.sendOtp(TOKEN, IP).catch((e: unknown) => e);
    expect((tooSoon as ApiError).getStatus()).toBe(429);
    expect((tooSoon as ApiError).code).toBe('OTP_TOO_SOON');
    expect(r.sendSecure).toHaveBeenCalledTimes(1);
    // the code that may have arrived is the one the verifier accepts
    const revealed = await r.svc.reveal(TOKEN, otp, IP);
    expect(revealed.code).toBe('kxe_SECRET_ENROLMENT_CODE_1');
  });
});

describe('REMOTE key rules: a new code is a new attempt = a new key; a new link never collides with an old one', () => {
  const unthrottle = (r: ReturnType<typeof remoteRig>, row: Row) => r.prisma.leadEnrolmentReveal.update({ where: { id: row.id }, data: { otpSentAt: new Date(Date.now() - OTP_RESEND_MS - 1000) } });

  it('three OTP sends on one link use attempt numbers 1, 2, 3 (different keys, each contract-valid, no raw address in a key)', async () => {
    const r = remoteRig(() => SENT_WHATSAPP);
    const row = r.revealRow(TOKEN);
    const codes: string[] = [];
    for (let n = 1; n <= 3; n++) {
      await r.svc.sendOtp(TOKEN, IP);
      codes.push(r.calls[n - 1]![0].variables.code as string);
      await unthrottle(r, row);
    }
    expect(r.calls.map(([, o]) => o.idempotencyKey)).toEqual(['lead-reveal-otp:lead_1:ler_1:1', 'lead-reveal-otp:lead_1:ler_1:2', 'lead-reveal-otp:lead_1:ler_1:3']);
    for (const [, o] of r.calls) expect(o.idempotencyKey).toMatch(/^[A-Za-z0-9][A-Za-z0-9:_.-]{7,119}$/);
    for (const [, o] of r.calls) for (const s of [PHONE, EMAIL, ...codes]) expect(o.idempotencyKey).not.toContain(s);
    expect(row.otpSends).toBe(3);
    // the 4th send on the link is the existing OTP_LIMIT, before any port call
    const err = await r.svc.sendOtp(TOKEN, IP).catch((e: unknown) => e);
    expect((err as ApiError).code).toBe('OTP_LIMIT');
    expect(r.sendSecure).toHaveBeenCalledTimes(3);
  });

  it('two links for the same lead (new reveal row, otpSends restarts at 0) give different keys: the stored answer of the old link never swallows the new code', async () => {
    const r = remoteRig(() => SENT_WHATSAPP);
    r.revealRow(TOKEN, { id: 'ler_1' });
    r.revealRow('U'.repeat(43), { id: 'ler_2' });
    await r.svc.sendOtp(TOKEN, IP);
    await r.svc.sendOtp('U'.repeat(43), IP);
    expect(r.calls.map(([, o]) => o.idempotencyKey)).toEqual(['lead-reveal-otp:lead_1:ler_1:1', 'lead-reveal-otp:lead_1:ler_2:1']);
    expect(r.calls[0]![1].idempotencyKey).not.toBe(r.calls[1]![1].idempotencyKey);
  });

  it('two admin link sends create two reveal rows and two different link keys (one logical message per reveal row)', async () => {
    const r = remoteRig();
    const a = await r.svc.sendSecure(ADMIN, 'req_1');
    const b = await r.svc.sendSecure(ADMIN, 'req_1');
    expect(a.sent).toBe(true);
    expect(b.sent).toBe(true);
    expect(a.revealId).not.toBe(b.revealId);
    expect(r.calls.map(([, o]) => o.idempotencyKey)).toEqual([`lead-reveal-link:${a.revealId}`, `lead-reveal-link:${b.revealId}`]);
    expect(r.revealRows.find((x) => x.id === a.revealId)!.status).toBe('REVOKED'); // the older link was revoked by the new one, as today
    expect(r.revealRows.find((x) => x.id === b.revealId)!.status).toBe('ACTIVE');
  });
});

describe('latest code only (the verifier accepts the latest code per link)', () => {
  it('after a second code is sent, the first code is refused (400 OTP_INVALID) and only the latest reveals', async () => {
    const r = remoteRig(() => SENT_WHATSAPP);
    const row = r.revealRow(TOKEN);
    const otps: string[] = [];
    // Send a code; repeat (after the 60 s window) until at least two distinct codes were generated, so an older code exists to test with.
    for (let n = 1; n <= 3; n++) {
      await r.svc.sendOtp(TOKEN, IP);
      otps.push(r.calls[n - 1]![0].variables.code as string);
      await r.prisma.leadEnrolmentReveal.update({ where: { id: row.id }, data: { otpSentAt: new Date(Date.now() - OTP_RESEND_MS - 1000) } });
      if (new Set(otps).size >= 2) break;
    }
    const latest = otps.at(-1)!;
    const older = otps.find((x) => x !== latest)!;
    expect(latest).not.toBe(older);
    const wrong = await r.svc.reveal(TOKEN, older, IP).catch((e: unknown) => e);
    expect(wrong).toBeInstanceOf(ApiError);
    expect((wrong as ApiError).getStatus()).toBe(400);
    expect((wrong as ApiError).code).toBe('OTP_INVALID');
    const ok = await r.svc.reveal(TOKEN, latest, IP);
    expect(ok.code).toBe('kxe_SECRET_ENROLMENT_CODE_1');
    expect(row.status).toBe('REVEALED');
  });
});

/** The actual Marketplace service over the pinned BC 0.64.0 owner handler (through the real `PortClients`): proof that a SECURITY send leaves no code/link anywhere at rest. */
function pinnedSite() {
  const registry = new PortRegistry();
  const store = new MemoryPortStateStore();
  const limiter = new SlidingWindowLimiter();
  const messages: Row[] = [];
  const ownerHub = { send: jest.fn(async (m: Row) => { messages.push(m); return { ok: true, id: 'ml_1', retryable: false }; }) };
  new NotifyDirectHandlers(registry as never, ownerHub as never, undefined, limiter as never, { SEPARATION_PORT_NOTIFY_SENDSECURE_SERVE: 'true' } as never).onModuleInit();
  const enqueue = jest.fn(async (_p: unknown, _i: unknown) => undefined);
  const transport = { call: jest.fn(async () => { throw new Error('the in-process owner path must not reach HTTP'); }) };
  const ports = new PortClients(registry as never, store as never, transport as never, { enqueue, register: () => undefined } as never, {} as never);
  ports.env = {};
  const client = ports.get('notify');
  const captured: Row[] = [];
  const proxy = { get: () => ({ sendSecure: async (input: unknown, opts: any) => { captured.push(JSON.parse(JSON.stringify(input))); return client.sendSecure(input, opts); } }) };
  const rig = makeRig();
  const secure = new SecureSendService(rig.hub as never, proxy as never);
  secure.env = REMOTE;
  const svc = new LeadRevealService(rig.prisma as never, rig.hub as never, rig.serviceHandles as never, rig.providerAccess as never, undefined, secure as never);
  return { ...rig, svc, store, limiter, messages, enqueue, transport, captured, ownerHub };
}

describe('pinned owner end to end: the code, the link token and the enrolment code are in no outbox, idempotency record, log line or mock row', () => {
  it('link: masked mock log body, redacted stored answer, keyed body hash, no token/code/recipient in any log or answer; no outbox row', async () => {
    const lines = spyAllLogs();
    const r = pinnedSite();
    const res = await r.svc.sendSecure(ADMIN, 'req_1');
    expect(res.sent).toBe(true);
    expect(r.hub.sendWithFailover).not.toHaveBeenCalled();
    expect(r.transport.call).not.toHaveBeenCalled();
    expect(r.enqueue).not.toHaveBeenCalled();
    expect(r.captured).toHaveLength(1);
    const input = r.captured[0]!;
    const token = /#([A-Za-z0-9_-]{43})/.exec(input.body as string)![1]!;
    const key = `idem:notify.sendSecure:lead-reveal-link:${res.revealId}`;
    const slot = await r.store.read(key);
    expect(slot?.state).toBe('DONE');
    expect((slot as { body?: unknown } | undefined)?.body).toEqual({ outcome: 'SENT', channel: 'EMAIL', messageLogId: 'ml_1' });
    expect(JSON.stringify(slot)).not.toContain(token);
    expect(JSON.stringify(slot)).not.toContain('kxe_SECRET_ENROLMENT_CODE_1');
    expect(JSON.stringify(slot)).not.toContain(PHONE);
    expect(JSON.stringify(slot)).not.toContain(EMAIL);
    expect(slot?.bodyHash).not.toBe(createHash('sha256').update(JSON.stringify(input)).digest('hex')); // HMAC over non-secret fields only
    // the hub got the real body for the adapter, and a fixed masked body for the mock MessageLog row
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]!.body).toContain(token);
    expect(r.messages[0]!.logBody).toBe('[redacted:LEAD_REVEAL_LINK]');
    expect(String(r.messages[0]!.logBody)).not.toContain(token);
    const logs = lines.join('\n');
    for (const s of [token, 'kxe_SECRET_ENROLMENT_CODE_1', PHONE, EMAIL]) expect(logs).not.toContain(s);
    const stored = JSON.stringify({ res, audit: r.auditLogs, trail: r.leadEvents });
    for (const s of [token, 'kxe_SECRET_ENROLMENT_CODE_1', PHONE, EMAIL]) expect(stored).not.toContain(s);
  });

  it('one-time code: masked mock log body, stored answer without the code, keyed body hash, no code/phone in any log, answer, audit or trail; no outbox row', async () => {
    const lines = spyAllLogs();
    const r = pinnedSite();
    r.revealRow(TOKEN);
    const res = await r.svc.sendOtp(TOKEN, IP);
    expect(res).toMatchObject({ sent: true, sendsLeft: 2 });
    expect(r.hub.sendWithFailover).not.toHaveBeenCalled();
    expect(r.transport.call).not.toHaveBeenCalled();
    expect(r.enqueue).not.toHaveBeenCalled();
    expect(r.captured).toHaveLength(1);
    const input = r.captured[0]!;
    const otp = input.variables.code as string;
    const slot = await r.store.read('idem:notify.sendSecure:lead-reveal-otp:lead_1:ler_1:1');
    expect(slot?.state).toBe('DONE');
    expect((slot as { body?: unknown } | undefined)?.body).toEqual({ outcome: 'SENT', channel: 'WHATSAPP', messageLogId: 'ml_1' });
    expect(JSON.stringify(slot)).not.toContain(otp);
    expect(JSON.stringify(slot)).not.toContain(PHONE);
    expect(slot?.bodyHash).not.toBe(createHash('sha256').update(JSON.stringify(input)).digest('hex'));
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]!.body).toContain(otp);
    expect(r.messages[0]!.logBody).toBe('[redacted:LEAD_REVEAL_OTP]');
    expect(String(r.messages[0]!.logBody)).not.toContain(otp);
    const logs = lines.join('\n');
    for (const s of [otp, PHONE, EMAIL, TOKEN]) expect(logs).not.toContain(s);
    const stored = JSON.stringify({ res, audit: r.auditLogs, trail: r.leadEvents, reveal: r.revealRows });
    for (const s of [otp, PHONE, EMAIL, TOKEN]) expect(stored).not.toContain(s);
  });
});


describe('DI composition: LeadsModule provides SecureSendService and PortClients comes from the container (never imported by the feature module)', () => {
  it('LeadsModule lists SecureSendService beside LeadRevealService and does not import ServicePortsModule', () => {
    const src = readFileSync(resolve(__dirname, 'leads.module.ts'), 'utf8');
    expect(src).toMatch(/providers: \[[^\]]*DirectSendService[^\]]*SecureSendService[^\]]*LeadRevealService/);
    expect(src).not.toMatch(/ServicePortsModule/);
    expect(src).not.toMatch(/imports:/);
  });

  it('boots with PortClients provided by another module, resolves it lazily and crosses to notify.sendSecure (hub never called)', async () => {
    const prev = process.env.SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE;
    process.env.SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE = 'true';
    try {
      const sendSecure = jest.fn(async () => SENT_WHATSAPP);
      const fakePorts = { get: () => ({ sendSecure }) };
      const hub = { sendWithFailover: jest.fn(), send: jest.fn() };
      // PortClients lives in a DIFFERENT module than the feature providers, exactly as ServicePortsModule does in a service entry point.
      @Module({ providers: [{ provide: PortClients, useValue: fakePorts }], exports: [PortClients] }) class PortsHost {}
      @Module({ providers: [SecureSendService, { provide: MessagingHub, useValue: hub }] }) class LeadsLike {}
      const mod = await Test.createTestingModule({ imports: [PortsHost, LeadsLike] }).compile();
      await mod.init();
      try {
        const svc = mod.get(SecureSendService);
        expect(svc.isRemote()).toBe(true);
        const r = await svc.send({ purpose: 'LEAD_REVEAL_OTP', key: 'lead-reveal-otp:lead_1:ler_1:1', msg: { templateId: OTP_TEMPLATE_ID, locale: 'en', subject: 's', body: 'b', messageClass: 'SECURITY', market: 'EG', variables: { code: '482913' } }, targets: { WHATSAPP: PHONE, SMS: PHONE }, order: ['WHATSAPP', 'SMS'] });
        expect(r).toEqual({ ok: true, channel: 'WHATSAPP' });
        expect(sendSecure).toHaveBeenCalledTimes(1);
        expect((sendSecure.mock.calls[0] as unknown[])[1]).toEqual({ idempotencyKey: 'lead-reveal-otp:lead_1:ler_1:1' });
        expect(hub.sendWithFailover).not.toHaveBeenCalled();
      } finally { await mod.close(); }
    } finally {
      if (prev === undefined) delete process.env.SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE; else process.env.SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE = prev;
    }
  });

  it('without any PortClients in the container (the monolith) a REMOTE flag is a typed refusal, never a hub call', async () => {
    const prev = process.env.SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE;
    process.env.SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE = 'true';
    try {
      const hub = { sendWithFailover: jest.fn(), send: jest.fn() };
      @Module({ providers: [SecureSendService, { provide: MessagingHub, useValue: hub }] }) class Bare {}
      const mod = await Test.createTestingModule({ imports: [Bare] }).compile();
      await mod.init();
      try {
        const r = await mod.get(SecureSendService).send({ purpose: 'LEAD_REVEAL_OTP', key: 'lead-reveal-otp:lead_1:ler_1:1', msg: { templateId: OTP_TEMPLATE_ID, locale: 'en', subject: 's', body: 'b', messageClass: 'SECURITY', market: 'EG', variables: { code: '482913' } }, targets: { WHATSAPP: PHONE, SMS: PHONE }, order: ['WHATSAPP', 'SMS'] });
        expect(r).toEqual({ ok: false, error: 'DIRECT_SEND_NOT_CONFIGURED' });
        expect(hub.sendWithFailover).not.toHaveBeenCalled();
      } finally { await mod.close(); }
    } finally {
      if (prev === undefined) delete process.env.SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE; else process.env.SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE = prev;
    }
  });
});
