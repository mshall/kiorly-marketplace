/**
 * P12-02-5c: `lead-reveal.service.ts` SECURITY sites (`LEAD_REVEAL_LINK` at :126, `LEAD_REVEAL_OTP` at :197) through `SecureSendService`.
 * FIXTURE_TESTED, synthetic recipients, synthetic codes/tokens only; no real provider, no database.
 *
 * The LOCAL golden is written first and is green against the unchanged source: it pins the exact `hub.sendWithFailover` call the two sites make today
 * (base object, insertion order, targets map, explicit order, stored channel / cleared hash on a hub failure). The REMOTE suite pins the swap.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { encryptField } from '@kiorly/platform/common/crypto';
import { ApiError } from '@kiorly/platform/common/errors';
import { LINK_TEMPLATE_ID, OTP_TEMPLATE_ID, OTP_RESEND_MS, hashOtp, hashToken, linkMessage, otpMessage } from './lead-reveal';
import { LeadRevealService } from './lead-reveal.service';

type Row = Record<string, any>;

const PHONE = '+201012345678';
const EMAIL = 'lead.golden@example.com';
const IP = '203.0.113.7';
const TOKEN = 'T'.repeat(43); // 43 url-safe characters, shape-valid; synthetic
const ADMIN = { sub: 'admin_1', name: 'Golden Admin' } as unknown as AuthUser;

/** In-memory stand-in for the Prisma service slice `LeadRevealService` touches (synthetic rows only; `$transaction` runs the callback on the same store). */
function makeRig(o: { email?: string | null; } = {}) {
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
  const svc = new LeadRevealService(prisma as never, hub as never, serviceHandles as never, providerAccess as never);
  return { svc, hub, prisma, providerAccess, enrollments: enrolments, revealRows, revealRow, auditLogs, leadEvents };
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
