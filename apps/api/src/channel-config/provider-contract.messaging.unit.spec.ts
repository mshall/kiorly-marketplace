import { createHmac } from 'node:crypto';
import { startMock, idempotent, type MockServer } from '../../test/provider-mocks/server';
import { startSmtpMock, type SmtpMock } from '../../test/provider-mocks/smtp';
import { selfSignedLocalhost } from '../../test/provider-mocks/tls';
import { providerEnv } from '@kiorly/platform/common/providers/env';
import { HttpMessagingTransport, mappingFor } from '@kiorly/platform/common/providers/real-adapters';
import { signV4 } from '@kiorly/platform/common/providers/vendors/sigv4';
import { signTwilio } from '@kiorly/platform/common/providers/vendors/twilio-sms';
import { signMetaBody } from '@kiorly/platform/common/providers/vendors/meta-whatsapp';
import { setAggregatorConfig } from '@kiorly/platform/common/providers/vendors/sms-aggregator';
import { signedWebhookHeaders } from '@kiorly/platform/common/providers/webhook';
import { effectiveMessagingConfig } from '@kiorly/platform/messaging/messaging-config';
import { MetaWhatsappAdapter } from '@kiorly/platform/messaging/whatsapp/meta.adapter';
import { WaTemplateRegistry } from '@kiorly/platform/messaging/whatsapp/wa-templates';
import { MemoryWaWindowStore } from '@kiorly/platform/messaging/whatsapp/wa-window';
import { SmtpEmailAdapter } from '@kiorly/platform/messaging/smtp.adapter';
import { testBlocked } from '@kiorly/platform/messaging/test-mode.adapter';
import { providerProblems } from '@kiorly/platform/common/providers/env';
import { smtpSend, smtpConfigFromEnv, SmtpError } from '@kiorly/platform/common/providers/vendors/smtp';

/**
 * CONTRACT tests for the messaging adapters, through their real transport against a local mock of each provider API (HTTP on loopback, a real SMTP server on loopback).
 * No real provider is contacted; every credential is a made-up test string.
 */
const http = { fetchImpl: fetch as never, sleep: async () => undefined, random: () => 0 };
const cfg = effectiveMessagingConfig(undefined);

describe('WhatsApp Cloud API (Meta) adapter against a local Graph mock', () => {
  let m: MockServer; const TOKEN = 'EAAcontract_token'; const APP = 'meta_app_secret_0123456789';
  const store = { get: async () => null, apply: async () => true, upsertDefinition: async () => undefined };
  beforeAll(async () => {
    let fail503 = 0;
    m = await startMock((r) => {
      if (r.headers.authorization !== `Bearer ${TOKEN}`) return { status: 401, json: { error: { code: 190, message: 'Invalid OAuth access token' } } };
      if (r.path === '/106540352242922/messages') {
        if (r.json?.to === '201000000503' && fail503++ < 1) return { status: 503, json: {} };
        if (r.json?.to === '201000000131') return { status: 400, json: { error: { code: 131030, message: 'recipient not in allowed list' } } };
        if (r.json?.to === '201000000429') return { status: 429, json: { error: { code: 130429, message: 'rate' } } };
        return { json: { messaging_product: 'whatsapp', messages: [{ id: `wamid.CONTRACT_${r.json?.to}` }] } };
      }
      return undefined;
    });
  });
  afterAll(() => m.close());
  const mk = (token = TOKEN) => {
    const env = providerEnv('WHATSAPP', { WHATSAPP_MODE: 'real', WHATSAPP_PROVIDER: 'meta', WHATSAPP_API_URL: m.url, WHATSAPP_API_KEY: token, WHATSAPP_SENDER_ID: '106540352242922', WHATSAPP_WEBHOOK_SECRET: APP, WHATSAPP_VERIFY_TOKEN: 'vt_contract' });
    const templates = new WaTemplateRegistry({}); templates.load({ BOOKING_CONFIRMED: { templateId: 'TODO_NEEDS_HUMAN_booking_confirmed', en: 'Your visit with {doctor} is confirmed for {time}.', ar: 'تم تأكيد زيارتك مع {doctor} في {time}.' } } as never);
    return new MetaWhatsappAdapter({ env, http, window: new MemoryWaWindowStore(), templates, status: store as never });
  };
  const msg = (to: string, p: object = {}) => ({ channel: 'WHATSAPP' as const, to, templateId: 'TODO_NEEDS_HUMAN_booking_confirmed', locale: 'en', body: 'x', messageId: `m_${to}`, variables: { doctor: 'Dr A', time: '10:00' }, ...p });
  it('sends an approved template with bearer auth to /<phone-number-id>/messages (recipient without + sign) and returns the wamid', async () => {
    const r = await mk().send(msg('+201001234567'), { config: cfg, market: 'EG', now: Date.now() });
    expect(r).toMatchObject({ ok: true, providerRef: 'wamid.CONTRACT_201001234567', provider: 'meta' });
    const q = m.calls('/106540352242922/messages')[0]; expect(q.json).toMatchObject({ messaging_product: 'whatsapp', type: 'template', to: '201001234567' });
    expect(q.headers['idempotency-key']).toBe('m_+201001234567');
  });
  it('retries a 503 and succeeds; a 131030 (recipient not allowed) is final and flags the recipient; 429 throttles; a wrong token is a non-retryable auth failure', async () => {
    const a = mk();
    expect((await a.send(msg('+201000000503'), { config: cfg, market: 'EG', now: Date.now() })).ok).toBe(true);
    expect(m.requests.filter((x) => x.json?.to === '201000000503')).toHaveLength(2);
    const rej = await a.send(msg('+201000000131'), { config: cfg, market: 'EG', now: Date.now() });
    expect(rej).toMatchObject({ ok: false, recipientRejected: true, retryable: false }); expect(m.requests.filter((x) => x.json?.to === '201000000131')).toHaveLength(1);
    const th = await mk().send(msg('+201000000429'), { config: cfg, market: 'EG', now: Date.now() }); expect(th).toMatchObject({ ok: false, retryable: true }); expect(th.error).toMatch(/^THROTTLED/);
    expect(await mk('EAAwrong').send(msg('+201001111111'), { config: cfg, market: 'EG', now: Date.now() })).toMatchObject({ ok: false, retryable: false });
  });
  it('verifies X-Hub-Signature-256 on webhooks and answers the verify-token handshake only for the right token', () => {
    const map = mappingFor('WHATSAPP', providerEnv('WHATSAPP', { WHATSAPP_MODE: 'real', WHATSAPP_PROVIDER: 'meta' }));
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: '106540352242922' }, statuses: [{ id: 'wamid.X', status: 'delivered', timestamp: '1800000000' }] } }] }] });
    expect(map.verifyWebhook({ secret: APP, rawBody: body, headers: { 'x-hub-signature-256': signMetaBody(APP, body) } })).toBe(true);
    expect(map.verifyWebhook({ secret: APP, rawBody: `${body} `, headers: { 'x-hub-signature-256': signMetaBody(APP, body) } })).toBe(false);
    expect(map.verifyWebhook({ secret: APP, rawBody: body, headers: {} })).toBe(false);
    expect(map.parseStatusWebhook(body)).toEqual([expect.objectContaining({ providerRef: 'wamid.X', status: 'DELIVERED' })]);
    expect(map.verifyChallenge!({ 'hub.mode': 'subscribe', 'hub.verify_token': 'vt_contract', 'hub.challenge': '1158201444' }, 'vt_contract')).toBe('1158201444');
    expect(map.verifyChallenge!({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1' }, 'vt_contract')).toBeNull();
  });
});

describe('Amazon SES adapter against a local SES v2 mock (SigV4 verified by the mock)', () => {
  let m: MockServer; const AK = 'AKIACONTRACT0000TEST'; const SKEY = 'contractSecretAccessKey0000000000000000';
  const REGION_URL = 'https://email.eu-central-1.amazonaws.com';
  /** Rewrites ONLY the origin to the local mock; the request is still signed for the AWS host, which is what the mock re-computes and compares. */
  const toMock = ((url: string, init?: RequestInit) => fetch(String(url).replace(REGION_URL, m.url), init)) as never;
  beforeAll(async () => {
    const idem = idempotent();
    m = await startMock((r) => {
      if (r.method !== 'POST' || r.path !== '/v2/email/outbound-emails') return undefined;
      const when = r.headers['x-amz-date']; const now = new Date(`${when.slice(0, 4)}-${when.slice(4, 6)}-${when.slice(6, 8)}T${when.slice(9, 11)}:${when.slice(11, 13)}:${when.slice(13, 15)}Z`);
      const want = signV4({ method: 'POST', url: `${REGION_URL}${r.path}`, body: r.body, region: 'eu-central-1', service: 'ses', accessKeyId: AK, secretAccessKey: SKEY, headers: { 'content-type': 'application/json' }, now });
      if (r.headers.authorization !== want.authorization) return { status: 403, json: { message: 'The request signature we calculated does not match' } };
      if (r.json?.Destination?.ToAddresses?.[0] === 'bounce@example.org') return { status: 400, json: { message: 'Email address is not verified', code: 'MessageRejected' } };
      return idem(r, () => ({ json: { MessageId: `ses-contract-${r.json?.EmailTags?.[0]?.Value ?? 'x'}` } }));
    });
  });
  afterAll(() => m.close());
  const env = (key = `${AK}:${SKEY}`) => providerEnv('EMAIL', { EMAIL_MODE: 'real', EMAIL_PROVIDER: 'ses', EMAIL_API_URL: REGION_URL, EMAIL_API_KEY: key, EMAIL_SENDER_ID: 'care@example.org', EMAIL_WEBHOOK_SECRET: 'sns_basic_password_0123' });
  const t = (e = env()) => new HttpMessagingTransport('EMAIL', e, { fetchImpl: toMock, sleep: async () => undefined, random: () => 0 });
  it('sends with a valid SigV4 signature, UTF-8 subject and body, and the message id as the idempotency key; marketing carries one-click unsubscribe headers', async () => {
    const r = await t().send({ to: 'p@example.org', body: 'مرحبا', subject: 'تأكيد الموعد', reference: 'm1', templateId: 'T', locale: 'ar', unsubscribeUrl: 'https://kiorex.example/u/abc', unsubscribeMailto: 'unsub@example.org' });
    expect(r).toEqual({ ok: true, providerRef: 'ses-contract-m1' });
    const q = m.calls('/v2/email')[0]; expect(q.headers['idempotency-key']).toBe('m1');
    expect(q.json.Content.Simple.Headers).toEqual(expect.arrayContaining([{ Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' }]));
    expect(q.json.Content.Simple.Subject).toEqual({ Data: 'تأكيد الموعد', Charset: 'UTF-8' });
  });
  it('a wrong secret key fails the signature check (403, not retried); a rejected address is a final error', async () => {
    const bad = await t(env(`${AK}:wrongSecret`)).send({ to: 'p@example.org', body: 'x', reference: 'm2', templateId: 'T', locale: 'en' });
    expect(bad).toMatchObject({ ok: false, error: 'PROVIDER_UNAUTHORIZED_403' }); expect(m.requests.filter((x) => x.json?.EmailTags?.[0]?.Value === 'm2')).toHaveLength(1);
    expect(await t().send({ to: 'bounce@example.org', body: 'x', reference: 'm3', templateId: 'T', locale: 'en' })).toMatchObject({ ok: false });
  });
  it('parses SNS bounce, complaint and delivery notifications and checks the basic-auth password', () => {
    const map = mappingFor('EMAIL', env()); const note = (o: unknown) => JSON.stringify({ Type: 'Notification', Message: JSON.stringify(o) });
    expect(map.parseStatusWebhook(note({ eventType: 'Delivery', mail: { messageId: 'a' }, delivery: { timestamp: '2026-11-30T10:00:00Z' } }))[0]).toMatchObject({ providerRef: 'a', status: 'DELIVERED' });
    const b = map.parseStatusWebhook(note({ eventType: 'Bounce', mail: { messageId: 'b' }, bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'Gone@Example.org' }] } }))[0];
    expect(b).toMatchObject({ status: 'FAILED', suppress: [{ address: 'gone@example.org', reason: 'BOUNCE' }] });
    expect(map.parseStatusWebhook(note({ eventType: 'Complaint', mail: { messageId: 'c' }, complaint: { complainedRecipients: [{ emailAddress: 'x@example.org' }] } }))[0].suppress).toEqual([{ address: 'x@example.org', reason: 'COMPLAINT' }]);
    const auth = `Basic ${Buffer.from('sns:sns_basic_password_0123').toString('base64')}`;
    expect(map.verifyWebhook({ secret: 'sns_basic_password_0123', rawBody: '{}', headers: { authorization: auth } })).toBe(true);
    expect(map.verifyWebhook({ secret: 'sns_basic_password_0123', rawBody: '{}', headers: { authorization: 'Basic eDp3cm9uZw==' } })).toBe(false);
  });
});

describe('Twilio-style SMS adapter against a local Messages API mock', () => {
  // SID is built at runtime: a literal AC + 32 hex is a secret-scanner pattern
  let m: MockServer; const SID = `AC${'0123456789abcdef'.repeat(2)}`; const TOKEN = 'twilio_auth_token_contract';
  const PUBLIC = 'https://api.kiorex.example/api/v1/messaging/webhooks/sms';
  beforeAll(async () => {
    m = await startMock((r) => {
      if (r.headers.authorization !== `Basic ${Buffer.from(`${SID}:${TOKEN}`).toString('base64')}`) return { status: 401, json: { code: 20003, message: 'Authenticate' } };
      if (r.method === 'POST' && r.path === `/2010-04-01/Accounts/${SID}/Messages.json`) {
        if (r.form?.get('To') === '+201000000500') return { status: 500, json: {} };
        return { status: 201, json: { sid: `SM${r.form?.get('To')?.replace(/\D/g, '')}`, status: 'queued' } };
      }
      return undefined;
    });
  });
  afterAll(() => m.close());
  const env = (key = `${SID}:${TOKEN}`, retries = 1) => ({ ...providerEnv('SMS', { SMS_MODE: 'real', SMS_PROVIDER: 'twilio', SMS_API_URL: m.url, SMS_API_KEY: key, SMS_SENDER_ID: '+15005550006', SMS_WEBHOOK_PUBLIC_URL: PUBLIC, SMS_WEBHOOK_SECRET: 'whs_0123456789abcdef' }), maxRetries: retries });
  it('posts a form-encoded message with Basic auth, status callback and the message id as idempotency key', async () => {
    const r = await new HttpMessagingTransport('SMS', env(), http).send({ to: '+201001234567', body: 'رمز التحقق 123456', reference: 'sms1', templateId: 'OTP', locale: 'ar' });
    expect(r).toEqual({ ok: true, providerRef: 'SM201001234567' });
    const q = m.calls('/2010-04-01')[0]; expect(q.form!.get('From')).toBe('+15005550006'); expect(q.form!.get('StatusCallback')).toBe(PUBLIC); expect(q.form!.get('Body')).toBe('رمز التحقق 123456'); expect(q.headers['idempotency-key']).toBe('sms1');
  });
  it('retries a 500, never retries a refused credential, and does not echo the credential', async () => {
    const r500 = await new HttpMessagingTransport('SMS', env(), http).send({ to: '+201000000500', body: 'x', reference: 'sms2', templateId: 'T', locale: 'en' });
    expect(r500.ok).toBe(false); expect(m.requests.filter((x) => x.form?.get('To') === '+201000000500')).toHaveLength(2);
    const bad = await new HttpMessagingTransport('SMS', env(`${SID}:wrong`), http).send({ to: '+201001234567', body: 'x', reference: 'sms3', templateId: 'T', locale: 'en' });
    expect(bad).toMatchObject({ ok: false, error: 'PROVIDER_UNAUTHORIZED_401' }); expect(JSON.stringify(bad)).not.toContain('wrong');
  });
  it('verifies X-Twilio-Signature over the public URL and sorted params, and parses the status callback', () => {
    const map = mappingFor('SMS', env()); const raw = 'MessageSid=SM1&MessageStatus=delivered&To=%2B201001234567';
    expect(map.verifyWebhook({ secret: TOKEN, rawBody: raw, headers: { 'x-twilio-signature': signTwilio(TOKEN, PUBLIC, raw) }, publicUrl: PUBLIC })).toBe(true);
    expect(map.verifyWebhook({ secret: TOKEN, rawBody: `${raw}&X=1`, headers: { 'x-twilio-signature': signTwilio(TOKEN, PUBLIC, raw) }, publicUrl: PUBLIC })).toBe(false);
    expect(map.verifyWebhook({ secret: TOKEN, rawBody: raw, headers: { 'x-twilio-signature': signTwilio(TOKEN, PUBLIC, raw) }, publicUrl: 'https://evil.example/hook' })).toBe(false);
    expect(map.parseStatusWebhook(raw)).toEqual([{ providerRef: 'SM1', status: 'DELIVERED' }]);
    expect(map.parseStatusWebhook('MessageSid=SM2&MessageStatus=undelivered&ErrorCode=30003')).toEqual([{ providerRef: 'SM2', status: 'FAILED', error: 'TWILIO_30003' }]);
  });
});

describe('Regional SMS aggregator adapter (wire format from configuration) against a local aggregator mock', () => {
  let m: MockServer; const KEY = 'agg_token_contract';
  beforeAll(async () => {
    process.env.SMS_AGGREGATOR_CONFIG = JSON.stringify({ path: '/api/v2/send', encoding: 'json', auth: 'bearer', toFormat: 'local', unicode: { arabic: 'unicode', latin: 'gsm' }, response: { idPath: 'data.messageId', okPath: 'status', okValues: ['OK'] }, dlr: { verify: 'hmac', hmacHeader: 'x-dlr-signature' } });
    setAggregatorConfig(undefined);
    m = await startMock((r) => {
      if (r.headers.authorization !== `Bearer ${KEY}`) return { status: 401, json: { status: 'ERR', error: 'bad token' } };
      if (r.path === '/api/v2/send') { if (r.json?.to === '01000000000') return { json: { status: 'ERR' } }; return { json: { status: 'OK', data: { messageId: `AGG-${r.json?.reference}` } } }; }
      return undefined;
    });
  });
  afterAll(async () => { delete process.env.SMS_AGGREGATOR_CONFIG; await m.close(); });
  const env = (key = KEY) => ({ ...providerEnv('SMS', { SMS_MODE: 'real', SMS_PROVIDER: 'aggregator', SMS_API_URL: m.url, SMS_API_KEY: key, SMS_SENDER_ID: 'KIOREX', SMS_WEBHOOK_SECRET: 'dlr_secret_0123456789' }), maxRetries: 0 });
  it('maps the neutral message to the configured wire format (local number format, Unicode switch for Arabic) and reads the configured id path', async () => {
    const r = await new HttpMessagingTransport('SMS', env(), http).send({ to: '+201001234567', body: 'مرحبا', reference: 'r1', templateId: 'T', locale: 'ar' });
    expect(r).toEqual({ ok: true, providerRef: 'AGG-r1' });
    expect(m.calls('/api/v2/send')[0].json).toMatchObject({ to: '01001234567', from: 'KIOREX', text: 'مرحبا', language: 'unicode', reference: 'r1' });
  });
  it('treats an aggregator-level rejection inside a 2xx as a failure, and a refused token as unauthorized', async () => {
    expect((await new HttpMessagingTransport('SMS', env(), http).send({ to: '+201000000000', body: 'x', reference: 'r2', templateId: 'T', locale: 'en' })).ok).toBe(false);
    expect(await new HttpMessagingTransport('SMS', env('bad'), http).send({ to: '+201001234567', body: 'x', reference: 'r3', templateId: 'T', locale: 'en' })).toMatchObject({ ok: false, error: 'PROVIDER_UNAUTHORIZED_401' });
  });
  it('verifies the delivery-report signature and parses the report', () => {
    const map = mappingFor('SMS', env()); const raw = JSON.stringify({ id: 'AGG-r1', status: 'delivered' }); const sig = createHmac('sha256', 'dlr_secret_0123456789').update(raw).digest('hex');
    expect(map.verifyWebhook({ secret: 'dlr_secret_0123456789', rawBody: raw, headers: { 'x-dlr-signature': sig } })).toBe(true);
    expect(map.verifyWebhook({ secret: 'dlr_secret_0123456789', rawBody: raw, headers: { 'x-dlr-signature': 'x' } })).toBe(false);
    expect(map.parseStatusWebhook(raw)).toEqual([{ providerRef: 'AGG-r1', status: 'DELIVERED' }]);
  });
});

describe('Neutral gateway webhook signature (generic SMS / e-mail / WhatsApp gateway)', () => {
  it('signs and verifies with a timestamp window', () => {
    const map = mappingFor('SMS', providerEnv('SMS', {})); const body = '{"events":[{"id":"1","status":"delivered"}]}';
    expect(map.verifyWebhook({ secret: 'gw_secret_0123456789ab', rawBody: body, headers: signedWebhookHeaders('gw_secret_0123456789ab', body) })).toBe(true);
    expect(map.verifyWebhook({ secret: 'gw_secret_0123456789ab', rawBody: body, headers: signedWebhookHeaders('gw_secret_0123456789ab', body, Math.floor(Date.now() / 1000) - 1000) })).toBe(false);
  });
});

describe('SMTP TLS server name (Node 26: an IP servername throws ERR_INVALID_ARG_VALUE)', () => {
  it('names a host by SNI, never an IP address', async () => {
    const { sniFor } = await import('@kiorly/platform/common/providers/vendors/smtp');
    expect(sniFor('smtp.example.org')).toEqual({ servername: 'smtp.example.org' });
    expect(sniFor('127.0.0.1')).toEqual({});
    expect(sniFor('::1')).toEqual({});
  });
});

describe('SMTP adapter against a local SMTP server', () => {
  const env = (o: Record<string, string>) => ({ EMAIL_MODE: 'real', EMAIL_PROVIDER: 'smtp', EMAIL_SENDER_ID: 'Kiorly Care <care@example.org>', SMTP_HOST: '127.0.0.1', SMTP_SECURE: 'none', SMTP_USER: 'relay-user', SMTP_PASSWORD: 'relay-pass', EMAIL_TIMEOUT_MS: '3000', ...o });
  const tls = selfSignedLocalhost();
  let smtp: SmtpMock | null = null;
  afterEach(async () => { await smtp?.close(); smtp = null; });
  const msg = (p: object = {}) => ({ channel: 'EMAIL' as const, to: 'patient@example.org', templateId: 'T', locale: 'ar', body: 'مرحبا بك', subject: 'تأكيد الموعد', messageId: 'm1', ...p });
  const adapter = (e: Record<string, string>) => new SmtpEmailAdapter({ env: e, send: (c, mm) => smtpSend({ ...c, rejectUnauthorized: false }, mm) });

  it('delivers over AUTH PLAIN: envelope, UTF-8 base64 body, Message-ID returned as the provider reference', async () => {
    smtp = await startSmtpMock({ user: 'relay-user', password: 'relay-pass', authMechs: ['PLAIN'] });
    const r = await adapter(env({ SMTP_PORT: String(smtp.port) })).send(msg(), { config: cfg, market: 'EG', now: Date.now() });
    expect(r).toMatchObject({ ok: true, provider: 'smtp' }); expect(r.providerRef).toMatch(/^[0-9a-f]{24}@example\.org$/);
    expect(smtp.messages).toHaveLength(1); expect(smtp.messages[0]).toMatchObject({ from: 'care@example.org', to: ['patient@example.org'], user: 'relay-user' });
    const d = smtp.messages[0].data; expect(d).toContain('Subject: =?UTF-8?B?'); expect(d).toContain(`Message-ID: <${r.providerRef}>`);
    expect(Buffer.from(d.split('\n\n')[1].replace(/\s/g, ''), 'base64').toString('utf8')).toBe('مرحبا بك');
  });
  it('falls back to AUTH LOGIN and refuses wrong credentials without a retry (permanent)', async () => {
    smtp = await startSmtpMock({ user: 'relay-user', password: 'relay-pass', authMechs: ['LOGIN'] });
    expect((await adapter(env({ SMTP_PORT: String(smtp.port) })).send(msg(), { config: cfg, market: 'EG', now: 0 })).ok).toBe(true);
    const bad = await adapter(env({ SMTP_PORT: String(smtp.port), SMTP_PASSWORD: 'wrong' })).send(msg(), { config: cfg, market: 'EG', now: 0 });
    expect(bad).toMatchObject({ ok: false, error: 'PROVIDER_SMTP_535', retryable: false }); expect(JSON.stringify(bad)).not.toContain('wrong');
  });
  it('classifies a mailbox that does not exist (550) as a rejected recipient and a 451 as retryable', async () => {
    smtp = await startSmtpMock({ user: 'relay-user', password: 'relay-pass', rejectRcpt: true });
    expect(await adapter(env({ SMTP_PORT: String(smtp.port) })).send(msg(), { config: cfg, market: 'EG', now: 0 })).toMatchObject({ ok: false, error: 'PROVIDER_SMTP_550', recipientRejected: true, retryable: false });
    await smtp.close(); smtp = await startSmtpMock({ user: 'relay-user', password: 'relay-pass', tempFail: true });
    expect(await adapter(env({ SMTP_PORT: String(smtp.port) })).send(msg(), { config: cfg, market: 'EG', now: 0 })).toMatchObject({ ok: false, error: 'PROVIDER_SMTP_451', retryable: true });
  });
  it('maps an unreachable relay to a retryable network error', async () => {
    const r = await adapter(env({ SMTP_PORT: '1' })).send(msg(), { config: cfg, market: 'EG', now: 0 });
    expect(r).toMatchObject({ ok: false, retryable: true }); expect(r.error).toMatch(/^PROVIDER_(NETWORK|TIMEOUT)/);
  });
  it('marketing mail needs the one-click unsubscribe (headers added); transactional mail never carries them; header injection is refused before any connection', async () => {
    smtp = await startSmtpMock({ user: 'relay-user', password: 'relay-pass' });
    const a = adapter(env({ SMTP_PORT: String(smtp.port) }));
    expect(await a.send(msg({ messageClass: 'MARKETING' }), { config: cfg, market: 'EG', now: 0 })).toMatchObject({ ok: false, error: 'EMAIL_UNSUBSCRIBE_MISSING' });
    expect(smtp.messages).toHaveLength(0);
    await a.send(msg({ messageClass: 'MARKETING', unsubscribeUrl: 'https://kiorex.example/u/1' }), { config: cfg, market: 'EG', now: 0 });
    expect(smtp.messages[0].data).toContain('List-Unsubscribe: <https://kiorex.example/u/1>'); expect(smtp.messages[0].data).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
    await a.send(msg({ messageClass: 'TRANSACTIONAL' }), { config: cfg, market: 'EG', now: 0 }); expect(smtp.messages[1].data).not.toContain('List-Unsubscribe');
    const n = smtp.commands.length;
    expect(await a.send(msg({ subject: 'hi\r\nBcc: attacker@example.org' }), { config: cfg, market: 'EG', now: 0 })).toMatchObject({ ok: false });
    expect(smtp.commands.length).toBe(n);
  });
  it('dot-stuffs the body so a line that is a single dot cannot end the message early', async () => {
    smtp = await startSmtpMock({ user: 'relay-user', password: 'relay-pass' });
    await adapter(env({ SMTP_PORT: String(smtp.port) })).send(msg({ body: 'a\n.\nb', html: '<p>a</p>' }), { config: cfg, market: 'EG', now: 0 });
    expect(smtp.messages).toHaveLength(1); expect(smtp.messages[0].data).toContain('multipart/alternative');
  });
  (tls ? it : it.skip)('negotiates STARTTLS before AUTH, and implicit TLS on 465-style ports', async () => {
    smtp = await startSmtpMock({ mode: 'starttls', tls: tls!, user: 'relay-user', password: 'relay-pass' });
    expect((await adapter(env({ SMTP_PORT: String(smtp.port), SMTP_SECURE: 'starttls' })).send(msg(), { config: cfg, market: 'EG', now: 0 })).ok).toBe(true);
    expect(smtp.commands.indexOf('STARTTLS')).toBeGreaterThan(-1); expect(smtp.commands.indexOf('STARTTLS')).toBeLessThan(smtp.commands.indexOf('AUTH'));
    await smtp.close(); smtp = await startSmtpMock({ mode: 'implicit', tls: tls!, user: 'relay-user', password: 'relay-pass' });
    expect((await adapter(env({ SMTP_PORT: String(smtp.port), SMTP_SECURE: 'tls' })).send(msg(), { config: cfg, market: 'EG', now: 0 })).ok).toBe(true);
  });
  it('refuses to send credentials in clear to a non-loopback host, and validates its configuration (names only)', async () => {
    await expect(smtpSend({ ...smtpConfigFromEnv(env({ SMTP_HOST: 'mail.example.org', SMTP_PORT: '25' })) }, { from: 'a@example.org', to: 'b@example.org', subject: 's', text: 't', messageId: 'x@example.org' })).rejects.toBeInstanceOf(SmtpError);
    const e = env({ SMTP_HOST: '', SMTP_PASSWORD: '' }); const p = providerProblems('EMAIL', e);
    expect(p).toEqual(expect.arrayContaining(['SMTP_HOST is required when EMAIL_PROVIDER=smtp', 'SMTP_PASSWORD is required when SMTP_USER is set']));
    expect(providerProblems('EMAIL', env({ SMTP_PORT: '2525' }))).toEqual([]);
    expect(providerProblems('EMAIL', env({ SMTP_HOST: 'mail.example.org', SMTP_SECURE: 'none' }))).toContain('SMTP_SECURE=none is only allowed for a loopback host');
  });
});

describe('Sandbox test mode (the switch for rehearsing a real vendor)', () => {
  it('blocks every recipient that is not on the allow-list, compares phones by digits and e-mail case-insensitively, and is off by default', () => {
    const e = { WHATSAPP_TEST_MODE: 'true', WHATSAPP_TEST_ALLOWLIST: '+20 100 123 4567, 201009999999', EMAIL_TEST_MODE: 'true', EMAIL_TEST_ALLOWLIST: 'Founder@Example.org' };
    expect(testBlocked('WHATSAPP', '+201001234567', e)).toBe(false); expect(testBlocked('WHATSAPP', '201009999999', e)).toBe(false); expect(testBlocked('WHATSAPP', '+201112223334', e)).toBe(true);
    expect(testBlocked('EMAIL', 'founder@example.org', e)).toBe(false); expect(testBlocked('EMAIL', 'patient@example.org', e)).toBe(true);
    expect(testBlocked('SMS', '+201112223334', e)).toBe(false); // SMS test mode is off here
    expect(testBlocked('SMS', '+201112223334', { SMS_TEST_MODE: 'true' })).toBe(true); // on with an empty list = nobody
  });
});
