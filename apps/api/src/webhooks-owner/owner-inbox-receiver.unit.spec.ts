/**
 * Q-139 red-first contract for the Marketplace-owned public receiver (group 3): with the default-OFF flag
 * `SEPARATION_WEBHOOK_RECEIVER_OWNER_INBOX=true` the five public signed receivers must stop writing the PLATFORM tables
 * (`WebhookReceipt`, `InboundEventInbox`, `AuditLog`) and persist dedupe/receipt state in the replicated-kernel
 * `InboxEvent` table that exists in the Marketplace database. These tests are written before the receiver exists.
 */
import { signWebhook } from '@kiorly/platform/common/hmac';
import { ApiError } from '@kiorly/platform/common/errors';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { PATIENT_IDENTITY_EVENT_TYPES as PLATFORM_PATIENT_IDENTITY_EVENT_TYPES } from '@kiorly/platform/webhooks/patient-identity-events';
import { OWNER_INBOX_RECEIVER_CONSUMER, OwnerInboxWebhookReceiver, PATIENT_IDENTITY_EVENT_TYPES } from './owner-inbox-receiver';

const SECRET = 'q139-owner-inbox-test-secret';
// Partner-secret fixtures are synthetic and assembled from parts at run time (review B2: a contiguous secret-shaped literal
// next to `secret:` trips the gitleaks generic-api-key rule; the old literals stay in commit bc1041b6 and are listed in .gitleaksignore).
const PARTNER_FIXTURE_SECRET = ['q139', 'partner', 'fixture'].join('-');
const RADIOLOGY_FIXTURE_SECRET = ['q139', 'radiology', 'fixture'].join('-');
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const k of ['KIORLY_WEBHOOK_SECRET', 'NODE_ENV', 'KX_INBOUND_DLQ_ENABLED']) saved[k] = process.env[k];
});
beforeEach(() => {
  process.env.KIORLY_WEBHOOK_SECRET = SECRET;
  process.env.NODE_ENV = 'test';
  delete process.env.KX_INBOUND_DLQ_ENABLED;
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

type Row = Record<string, any>;

/** A Prisma stub that ONLY exposes the replicated-kernel `inboxEvent` delegate; any PLATFORM delegate is a hard failure. */
function fakePrisma() {
  const rows = new Map<string, Row>();
  const calls: Array<{ method: string; args: any }> = [];
  const key = (consumer: string, eventId: string) => `${consumer}:${eventId}`;
  const inboxEvent = {
    createMany: jest.fn(async (args: { data: Row[]; skipDuplicates?: boolean }) => {
      calls.push({ method: 'inboxEvent.createMany', args });
      let count = 0;
      for (const row of args.data) {
        const k = key(row.consumer, row.eventId);
        if (rows.has(k)) continue;
        rows.set(k, { ...row });
        count++;
      }
      return { count };
    }),
    update: jest.fn(async (args: { where: { consumer_eventId: { consumer: string; eventId: string } }; data: Row }) => {
      calls.push({ method: 'inboxEvent.update', args });
      const k = key(args.where.consumer_eventId.consumer, args.where.consumer_eventId.eventId);
      const prev = rows.get(k);
      if (!prev) throw new Error('inboxEvent.update: row not found');
      rows.set(k, { ...prev, ...args.data });
      return rows.get(k);
    }),
    deleteMany: jest.fn(async (args: { where: { consumer: string; eventId: string } }) => {
      calls.push({ method: 'inboxEvent.deleteMany', args });
      const k = key(args.where.consumer, args.where.eventId);
      const had = rows.delete(k);
      return { count: had ? 1 : 0 };
    }),
  };
  const platform = ['webhookReceipt', 'inboundEventInbox', 'auditLog', 'payWebhookInbox'];
  const prisma: any = new Proxy(
    { inboxEvent },
    {
      get(target: any, prop: string | symbol) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string' && platform.includes(prop)) throw new Error(`PLATFORM delegate touched by the owner-inbox receiver: ${prop}`);
        throw new Error(`unexpected Prisma delegate touched by the owner-inbox receiver: ${String(prop)}`);
      },
    },
  );
  return { prisma, rows, calls, inboxEvent };
}

function signed(raw: string, secret = SECRET) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return { raw, headers: { signature: signWebhook(secret, timestamp, raw), timestamp } };
}

function registryWith(type: string, handler: (env: any, ctx: any) => Promise<string> | string) {
  const registry = new WebhookRouteRegistry();
  registry.on(type, handler as any);
  return registry;
}

const partnersStub = (auth: any = null) => ({ webhookAuth: jest.fn(async () => auth) }) as any;

describe('Q-139 group 3: Marketplace-owned public receiver (replicated-kernel inbox)', () => {
  it('rejects an unsigned request with 401 INVALID_SIGNATURE before touching any table', async () => {
    const { prisma, inboxEvent } = fakePrisma();
    const receiver = new OwnerInboxWebhookReceiver(prisma, partnersStub(), registryWith('ReferralLinkCreated', async () => 'APPLIED'));
    const raw = JSON.stringify({ eventId: 'ev-unsigned', type: 'ReferralLinkCreated', data: {} });
    await expect(receiver.receive(raw, { signature: 'sha256=deadbeef', timestamp: String(Math.floor(Date.now() / 1000)) })).rejects.toMatchObject({ code: 'INVALID_SIGNATURE', status: 401 });
    expect(inboxEvent.createMany).not.toHaveBeenCalled();
    expect(inboxEvent.update).not.toHaveBeenCalled();
  });

  it('persists a signed kiorly event to InboxEvent (never WebhookReceipt/InboundEventInbox/AuditLog), routes it locally and marks it PROCESSED', async () => {
    const { prisma, rows, inboxEvent } = fakePrisma();
    const seen: Array<{ env: any; ctx: any }> = [];
    const registry = registryWith('ReferralLinkCreated', async (env, ctx) => { seen.push({ env, ctx }); return 'APPLIED'; });
    const receiver = new OwnerInboxWebhookReceiver(prisma, partnersStub(), registry);
    const raw = JSON.stringify({ eventId: 'ev-q139-1', type: 'ReferralLinkCreated', aggregateId: 'agg-1', data: { linkCode: 'Q139', orgRef: 'org-1' } });
    const { headers } = signed(raw);

    const answer = await receiver.receive(raw, headers);

    expect(answer).toEqual({ status: 'APPLIED' });
    expect(inboxEvent.createMany).toHaveBeenCalledTimes(1);
    const row = inboxEvent.createMany.mock.calls[0][0].data[0];
    expect(row).toMatchObject({ consumer: OWNER_INBOX_RECEIVER_CONSUMER, eventId: 'ev-q139-1', type: 'ReferralLinkCreated', status: 'RECEIVED', sourceDb: 'MARKETPLACE' });
    expect(row.payload).toMatchObject({ source: 'kiorly', registrationId: null, identityValid: false });
    expect(row.payload.env).toMatchObject({ eventId: 'ev-q139-1', type: 'ReferralLinkCreated', data: { linkCode: 'Q139', orgRef: 'org-1' } });
    expect(seen).toHaveLength(1);
    expect(seen[0].env).toMatchObject({ eventId: 'ev-q139-1', type: 'ReferralLinkCreated' });
    expect(seen[0].ctx).toMatchObject({ registrationId: null, source: 'kiorly', identityValid: false });
    expect(inboxEvent.update).toHaveBeenCalledTimes(1);
    const after = rows.get(`${OWNER_INBOX_RECEIVER_CONSUMER}:ev-q139-1`)!;
    expect(after.status).toBe('PROCESSED');
    expect(after.processedAt).toBeInstanceOf(Date);
  });

  it('answers DUPLICATE for a re-delivered eventId and does not route it a second time', async () => {
    const { prisma, inboxEvent } = fakePrisma();
    const handler = jest.fn(async () => 'APPLIED');
    const receiver = new OwnerInboxWebhookReceiver(prisma, partnersStub(), registryWith('ReferralLinkCreated', handler));
    const raw = JSON.stringify({ eventId: 'ev-q139-dup', type: 'ReferralLinkCreated', data: {} });
    const { headers } = signed(raw);

    expect(await receiver.receive(raw, headers)).toEqual({ status: 'APPLIED' });
    expect(await receiver.receive(raw, headers)).toEqual({ status: 'DUPLICATE' });

    expect(inboxEvent.createMany).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(inboxEvent.update).toHaveBeenCalledTimes(1);
  });

  it('on a route failure removes the InboxEvent row (sender retry re-delivers) and answers 500 WEBHOOK_PROCESSING_FAILED', async () => {
    const { prisma, rows, inboxEvent } = fakePrisma();
    let fail = true;
    const handler = jest.fn(async () => { if (fail) throw new Error('route down'); return 'APPLIED'; });
    const receiver = new OwnerInboxWebhookReceiver(prisma, partnersStub(), registryWith('CommissionChargeCreated', handler));
    const raw = JSON.stringify({ eventId: 'ev-q139-retry', type: 'CommissionChargeCreated', data: {} });
    const { headers } = signed(raw);

    await expect(receiver.receive(raw, headers)).rejects.toMatchObject({ code: 'WEBHOOK_PROCESSING_FAILED', status: 500 });
    expect(rows.has(`${OWNER_INBOX_RECEIVER_CONSUMER}:ev-q139-retry`)).toBe(false);
    expect(inboxEvent.deleteMany).toHaveBeenCalledTimes(1);
    expect(inboxEvent.update).not.toHaveBeenCalled();

    fail = false;
    expect(await receiver.receive(raw, headers)).toEqual({ status: 'APPLIED' });
    expect(handler).toHaveBeenCalledTimes(2);
    expect(rows.get(`${OWNER_INBOX_RECEIVER_CONSUMER}:ev-q139-retry`)!.status).toBe('PROCESSED');
  });

  it('answers 400 INVALID_ENVELOPE for a malformed body and writes nothing', async () => {
    const { prisma, inboxEvent } = fakePrisma();
    const receiver = new OwnerInboxWebhookReceiver(prisma, partnersStub(), registryWith('ReferralLinkCreated', async () => 'APPLIED'));
    for (const raw of ['not-json', JSON.stringify({ eventId: 'ev-bad', type: '' }), JSON.stringify({ eventId: 'ev-bad', type: 'X', data: [] })]) {
      await expect(receiver.receive(raw, signed(raw).headers)).rejects.toMatchObject({ status: 400 });
    }
    expect(inboxEvent.createMany).not.toHaveBeenCalled();
  });

  it('answers IGNORED for an unregistered event type and marks the InboxEvent row PROCESSED (forward compatibility)', async () => {
    const { prisma, rows } = fakePrisma();
    const receiver = new OwnerInboxWebhookReceiver(prisma, partnersStub(), registryWith('ReferralLinkCreated', async () => 'APPLIED'));
    const raw = JSON.stringify({ eventId: 'ev-q139-unknown', type: 'SOME_FUTURE_EVENT', data: {} });
    expect(await receiver.receive(raw, signed(raw).headers)).toEqual({ status: 'IGNORED' });
    expect(rows.get(`${OWNER_INBOX_RECEIVER_CONSUMER}:ev-q139-unknown`)!.status).toBe('PROCESSED');
  });

  it('verifies a partner source through the partner registry and carries its registrationId to the route context', async () => {
    const { prisma, rows } = fakePrisma();
    const seen: any[] = [];
    const partners = partnersStub({ secret: PARTNER_FIXTURE_SECRET, registrationId: 'reg-42' });
    const receiver = new OwnerInboxWebhookReceiver(prisma, partners, registryWith('LAB_X', async (_env, ctx) => { seen.push(ctx); return 'APPLIED'; }));
    const raw = JSON.stringify({ eventId: 'ev-q139-partner', type: 'LAB_X', data: {} });
    const { headers } = signed(raw, PARTNER_FIXTURE_SECRET);
    expect(await receiver.receive(raw, { ...headers, clientKey: 'ck-1' }, 'lab')).toEqual({ status: 'APPLIED' });
    expect(partners.webhookAuth).toHaveBeenCalledWith('LAB', 'ck-1');
    expect(seen[0]).toMatchObject({ registrationId: 'reg-42', source: 'lab' });
    expect(rows.get(`${OWNER_INBOX_RECEIVER_CONSUMER}:ev-q139-partner`)!.payload).toMatchObject({ source: 'lab', registrationId: 'reg-42' });
  });

  it('refuses a radiology event type the registry did not permit (403 EVENT_NOT_PERMITTED) before any write', async () => {
    const { prisma, inboxEvent } = fakePrisma();
    const partners = partnersStub({ secret: RADIOLOGY_FIXTURE_SECRET, registrationId: 'reg-rad' });
    const receiver = new OwnerInboxWebhookReceiver(prisma, partners, registryWith('ReferralLinkCreated', async () => 'APPLIED'));
    const raw = JSON.stringify({ eventId: 'ev-q139-rad', type: 'ReferralLinkCreated', data: {} });
    const { headers } = signed(raw, RADIOLOGY_FIXTURE_SECRET);
    await expect(receiver.receive(raw, { ...headers, clientKey: 'ck-rad' }, 'radiology')).rejects.toMatchObject({ code: 'EVENT_NOT_PERMITTED', status: 403 });
    expect(inboxEvent.createMany).not.toHaveBeenCalled();
  });

  it('N2 drift guard: the local patient-identity event set equals the platform helper set', () => {
    expect([...PATIENT_IDENTITY_EVENT_TYPES].sort()).toEqual([...PLATFORM_PATIENT_IDENTITY_EVENT_TYPES].sort());
  });

  it('is an ApiError on every rejection path (never a raw TypeError escaping to a 500)', async () => {
    const { prisma } = fakePrisma();
    const receiver = new OwnerInboxWebhookReceiver(prisma, partnersStub(), registryWith('ReferralLinkCreated', async () => 'APPLIED'));
    const raw = JSON.stringify({ eventId: 'ev-q139-api', type: 'ReferralLinkCreated', data: {} });
    const err = await receiver.receive(raw, { signature: 'sha256=00', timestamp: '1' }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
  });
});
