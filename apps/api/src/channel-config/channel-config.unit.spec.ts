import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock, type MockServer } from '../../test/provider-mocks/server';
import { signV4 } from '@kiorly/platform/common/providers/vendors/sigv4';
import { providerProblems } from '@kiorly/platform/common/providers/env';
import { vendorPspProblems } from '@kiorly/platform/common/providers/problems';
import { keyModeProblem } from '@kiorly/platform/pay/psp-config';
import { bootChannelConfig } from '@kiorly/platform/channel-config/boot';
import { ChannelConfigError, founderValues, hydrateChannelConfig, runtimeChannelEnv, validateChannelConfig, type ChannelConfigDoc } from '@kiorly/platform/channel-config/channel-config';
import { goLiveChecklist } from '@kiorly/platform/channel-config/checklists';
import { decideFailure, isRetryableError, reportDeliveryFailure, setFailureSink } from '@kiorly/platform/channel-config/dead-letter';
import { CHANNELS, PROVIDERS, providersFor } from '@kiorly/platform/channel-config/provider-catalog';
import { AwsSecretsManagerBackend, EnvSecretBackend, HuaweiCsmsBackend, looksLikeSecretValue, parseSecretRef, redact, SecretResolver, type SecretBackend } from '@kiorly/platform/channel-config/secret-ref';

const staging = { CHANNEL_ENV: 'staging', NODE_ENV: 'production' };
const ref = (n: string) => `aws-sm:/kiorex/staging/${n}`;
const doc = (channels: Record<string, unknown>, environment = 'staging'): unknown => ({ version: 1, environment, channels });
const stripeOk = { mode: 'sandbox', order: ['stripe'], providers: { stripe: { secretKey: ref('stripe-secret-key'), webhookSecret: ref('stripe-webhook-secret'), publicBaseUrl: 'https://api.example.org' } } };
const probs = (d: unknown, env: Record<string, string> = staging) => validateChannelConfig(d, env).problems;

describe('secret references', () => {
  it('parses the three named stores and secret: (bound by SECRET_STORE), refuses a bare path and everything else', () => {
    expect(parseSecretRef('aws-sm:/kiorex/prod/stripe-secret-key')).toMatchObject({ store: 'aws-sm', path: '/kiorex/prod/stripe-secret-key' });
    expect(parseSecretRef('huawei-csms:/kiorex/prod/stripe-secret-key#apiKey')).toMatchObject({ store: 'huawei-csms', jsonKey: 'apiKey' });
    expect(parseSecretRef('env:STRIPE_SECRET_KEY')).toMatchObject({ store: 'env' });
    expect(parseSecretRef('/kiorex/prod/stripe-secret-key')).toBeNull(); // J-OPEN-1: a bare path names no store and is refused, never read from AWS by default
    expect(parseSecretRef('secret:/kiorex/prod/stripe-secret-key', { SECRET_STORE: 'huawei-csms' })).toMatchObject({ store: 'huawei-csms', path: '/kiorex/prod/stripe-secret-key' });
    expect(parseSecretRef('secret:/kiorex/prod/stripe-secret-key', { SECRET_STORE: 'aws-sm' })).toMatchObject({ store: 'aws-sm' });
    expect(parseSecretRef('secret:/kiorex/prod/stripe-secret-key', {})).toMatchObject({ store: 'unbound' }); // no binding: resolves to NO_BACKEND (fail closed)
    for (const bad of ['sk_test_abcdefghijklmnop', 'aws-sm:kiorex/prod/x', 'env:lower', 'file:/etc/passwd', 'aws-sm:/a/b', 'aws-sm:/kiorex/prod/x#bad key', '', 42, null]) expect(parseSecretRef(bad as never)).toBeNull();
  });
  it('recognises credential-looking values and never treats a reference as one; redact hides the value', () => {
    for (const v of ['sk_live_abcdefghijklmnop', 'whsec_abcdef123456', 'egy_sk_test_abc', 'AKIAABCDEFGHIJKLMNOP', 'EAAGabcdefghijklmnopqrstuvwxyz', `AC${'abcdef0123456789'.repeat(2)}:tok`, 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MDEyMzQ1Njc4OTA=']) expect(looksLikeSecretValue(v)).toBe(true);
    for (const v of ['aws-sm:/kiorex/prod/x-y', 'https://api.example.org', 'care@example.org', 'smtp.example.org', '106540352242922', '111,222']) expect(looksLikeSecretValue(v)).toBe(false);
    expect(redact('hunter2')).toBe('[redacted:7]'); expect(redact('')).toBe('[unset]'); expect(redact(null)).toBe('[unset]');
  });
  it('resolves through backends with a TTL cache, JSON keys, and typed failures that never carry a value', async () => {
    let reads = 0; let t = 0;
    const b: SecretBackend = { store: 'aws-sm', get: async (p) => { reads++; return p.endsWith('missing') ? null : p.endsWith('json') ? '{"apiKey":"k-1"}' : p.endsWith('boom') ? Promise.reject(new Error('secret=hunter2')) : 'value-1'; } };
    const r = new SecretResolver([b, new EnvSecretBackend({ FOO_KEY: 'from-env' })], { ttlMs: 1000, now: () => t });
    expect(await r.resolve('aws-sm:/kiorex/dev/a')).toBe('value-1'); await r.resolve('aws-sm:/kiorex/dev/a'); expect(reads).toBe(1);
    t = 2000; await r.resolve('aws-sm:/kiorex/dev/a'); expect(reads).toBe(2);
    expect(await r.resolve('aws-sm:/kiorex/dev/json#apiKey')).toBe('k-1'); expect(await r.resolve('env:FOO_KEY')).toBe('from-env');
    await expect(r.resolve('aws-sm:/kiorex/dev/missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(r.resolve('aws-sm:/kiorex/dev/json#nokey')).rejects.toMatchObject({ code: 'BAD_JSON_KEY' });
    const e = await r.resolve('aws-sm:/kiorex/dev/boom').catch((x) => x); expect(e.code).toBe('BACKEND_ERROR'); expect(String(e.message)).not.toContain('hunter2');
    await expect(r.resolve('huawei-csms:/kiorex/dev/a')).rejects.toMatchObject({ code: 'NO_BACKEND' });
    expect(await r.describe('aws-sm:/kiorex/dev/a')).toEqual({ ref: 'aws-sm:/kiorex/dev/a', store: 'aws-sm', state: 'SET' }); expect((await r.describe('aws-sm:/kiorex/dev/missing')).state).toBe('MISSING'); expect((await r.describe('nonsense')).state).toBe('INVALID');
  });
});

describe('secret backends against local mocks of AWS Secrets Manager and Huawei CSMS', () => {
  let aws: MockServer; let csms: MockServer;
  const AK = 'AKIACONTRACT0000TEST'; const SK = 'contractSecretAccessKey0000000000000000';
  beforeAll(async () => {
    aws = await startMock((r) => {
      const when = r.headers['x-amz-date']; const now = new Date(`${when.slice(0, 4)}-${when.slice(4, 6)}-${when.slice(6, 8)}T${when.slice(9, 11)}:${when.slice(11, 13)}:${when.slice(13, 15)}Z`);
      const want = signV4({ method: 'POST', url: `http://${r.headers.host}${r.path}`, body: r.body, region: 'eu-central-1', service: 'secretsmanager', accessKeyId: AK, secretAccessKey: SK, headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'secretsmanager.GetSecretValue' }, now });
      if (r.headers.authorization !== want.authorization) return { status: 400, json: { __type: 'InvalidSignatureException' } };
      if (r.headers['x-amz-target'] !== 'secretsmanager.GetSecretValue') return { status: 400, json: { __type: 'UnknownOperationException' } };
      if (r.json?.SecretId === 'kiorex/prod/stripe-secret-key') return { json: { Name: r.json.SecretId, SecretString: 'sk_test_from_aws_mock' } };
      return { status: 400, json: { __type: 'ResourceNotFoundException', Message: "Secrets Manager can't find the specified secret." } };
    });
    csms = await startMock((r) => {
      if (r.headers['x-auth-token'] !== 'iam-token-contract') return { status: 401, json: { error_code: 'CSMS.0401' } };
      if (r.path === '/v1/proj123/secrets/kiorex-prod-stripe-secret-key/versions/latest') return { json: { version: { id: 'v1', secret_string: 'sk_test_from_csms_mock', version_stages: ['SYSCURRENT'] } } };
      return { status: 404, json: { error_code: 'CSMS.0404' } };
    });
  });
  afterAll(async () => { await aws.close(); await csms.close(); });
  it('AWS: signs GetSecretValue (SigV4, service secretsmanager), returns the secret string, null for a missing secret', async () => {
    const b = new AwsSecretsManagerBackend({ region: 'eu-central-1', baseUrl: aws.url, credentials: async () => ({ accessKeyId: AK, secretAccessKey: SK }) });
    expect(await b.get('/kiorex/prod/stripe-secret-key')).toBe('sk_test_from_aws_mock'); expect(await b.get('/kiorex/prod/other')).toBeNull();
    const bad = new AwsSecretsManagerBackend({ region: 'eu-central-1', baseUrl: aws.url, credentials: async () => ({ accessKeyId: AK, secretAccessKey: 'wrong' }) });
    await expect(bad.get('/kiorex/prod/stripe-secret-key')).rejects.toThrow();
  });
  it('Huawei CSMS: maps the path to a secret name, sends the IAM token, reads version.secret_string, null for a missing secret, error for a bad token', async () => {
    const mk = (token = 'iam-token-contract') => new HuaweiCsmsBackend({ region: 'af-north-1', projectId: 'proj123', baseUrl: csms.url, token: async () => token });
    expect(HuaweiCsmsBackend.secretName('/kiorex/prod/stripe-secret-key')).toBe('kiorex-prod-stripe-secret-key');
    expect(await mk().get('/kiorex/prod/stripe-secret-key')).toBe('sk_test_from_csms_mock'); expect(await mk().get('/kiorex/prod/absent')).toBeNull();
    await expect(mk('bad').get('/kiorex/prod/stripe-secret-key')).rejects.toThrow();
  });
  it('the resolver reaches both through the same reference grammar', async () => {
    const r = new SecretResolver([new AwsSecretsManagerBackend({ region: 'eu-central-1', baseUrl: aws.url, credentials: async () => ({ accessKeyId: AK, secretAccessKey: SK }) }), new HuaweiCsmsBackend({ region: 'af-north-1', projectId: 'proj123', baseUrl: csms.url, token: async () => 'iam-token-contract' })]);
    expect(await r.resolve('aws-sm:/kiorex/prod/stripe-secret-key')).toBe('sk_test_from_aws_mock'); expect(await r.resolve('huawei-csms:/kiorex/prod/stripe-secret-key')).toBe('sk_test_from_csms_mock');
  });
});

describe('per-environment channel configuration (fail closed)', () => {
  it('accepts a valid sandbox document and an all-simulated one', () => {
    expect(probs(doc({ payments: stripeOk }))).toEqual([]);
    expect(probs(doc(Object.fromEntries(CHANNELS.map((c) => [c, { mode: 'simulated' }]))))).toEqual([]);
  });
  it('enforces the environment policy: live only in prod, sandbox never in prod, the document must match the running environment', () => {
    expect(probs(doc({ payments: { ...stripeOk, mode: 'live' } }))).toEqual(expect.arrayContaining([expect.stringContaining('live is only allowed in prod')]));
    const prodDoc = doc({ payments: { mode: 'sandbox', order: ['paymob'] } }, 'prod');
    expect(probs(prodDoc, { CHANNEL_ENV: 'prod' })).toEqual(expect.arrayContaining([expect.stringContaining('sandbox is not allowed in prod')]));
    expect(probs(doc({ payments: stripeOk }, 'prod'), staging)).toEqual(expect.arrayContaining([expect.stringContaining('runs as "staging"')]));
    expect(runtimeChannelEnv({ NODE_ENV: 'production' })).toBe('prod'); expect(runtimeChannelEnv({ NODE_ENV: 'test' })).toBe('test'); expect(runtimeChannelEnv({})).toBe('dev'); expect(runtimeChannelEnv({ CHANNEL_ENV: 'staging' })).toBe('staging');
    expect(validateChannelConfig(doc({ sms: { mode: 'simulated' } }, 'prod'), { CHANNEL_ENV: 'prod' }).warnings.join(' ')).toContain('simulated in prod');
  });
  it('Stripe offers no live mode at all (test-mode provider)', () => {
    expect(probs(doc({ payments: { ...stripeOk, mode: 'live' } }, 'prod'), { CHANNEL_ENV: 'prod' })).toEqual(expect.arrayContaining([expect.stringContaining('stripe does not offer live')]));
  });
  it('refuses inline secrets (names only, never the value) and malformed references', () => {
    const p = probs(doc({ payments: { ...stripeOk, providers: { stripe: { ...stripeOk.providers.stripe, secretKey: 'sk_test_abcdefghijklmnopqrstuvwxyz', webhookSecret: 'whsec_inline' } } } }));
    expect(p.filter((x) => x.includes('secret REFERENCE'))).toHaveLength(2); expect(p.join(' ')).not.toContain('sk_test_abcdefgh'); expect(p.join(' ')).not.toContain('whsec_inline');
    const leak = probs(doc({ payments: { ...stripeOk, providers: { stripe: { ...stripeOk.providers.stripe, publicBaseUrl: 'sk_live_abcdefghijklmnop' } } } }));
    expect(leak.join(' ')).toContain('publicBaseUrl: looks like a credential value');
  });
  it('requires every required field in a real mode (but not when simulated), validates formats, rejects unknown keys and providers', () => {
    const missing = probs(doc({ payments: { mode: 'sandbox', order: ['paymob'], providers: { paymob: { secretKey: ref('paymob-secret-key') } } } }));
    for (const k of ['publicKey', 'hmacSecret', 'integrationIds', 'publicBaseUrl']) expect(missing.join(' ')).toContain(`paymob.${k}: required in sandbox`);
    expect(probs(doc({ payments: { mode: 'simulated', order: ['paymob'] } }))).toEqual([]);
    expect(probs(doc({ email: { mode: 'sandbox', order: ['ses'], providers: { ses: { apiUrl: 'https://example.org', accessKey: ref('ses-smtp-credentials'), senderId: 'not-an-email', webhookSecret: ref('ses-webhook-secret'), testAllowlist: 'a@example.org' } } } }))).toEqual(expect.arrayContaining([expect.stringContaining('apiUrl: invalid format'), expect.stringContaining('senderId: invalid format')]));
    expect(probs(doc({ sms: { mode: 'simulated', order: ['nope'] } }))).toEqual(expect.arrayContaining([expect.stringContaining('unknown provider')]));
    expect(probs(doc({ fax: { mode: 'simulated' } }))).toEqual(expect.arrayContaining([expect.stringContaining('unknown channel')]));
    expect(probs({ version: 1, environment: 'staging', channels: {}, extra: 1 })).toEqual(expect.arrayContaining(['extra: unknown top-level key']));
    expect(probs(doc({ sms: { mode: 'sandbox', order: ['twilio'], providers: { twilio: { apiKey: ref('sms-api-key'), senderId: '+15005550006', publicWebhookUrl: 'https://api.example.org/hook', testAllowlist: '+201001234567', surprise: 'x' } } } }))).toEqual(['channels.sms.providers.twilio.surprise: unknown field']);
    expect(probs('nope')).toEqual(['config: must be a JSON object']);
  });
  it('sandbox messaging needs an allow-list; failover providers belong to MESSAGING_CHANNELS; the bot rides on whatsapp_messages', () => {
    const tw = { apiKey: ref('sms-api-key'), senderId: '+15005550006', publicWebhookUrl: 'https://api.example.org/hook' };
    expect(probs(doc({ sms: { mode: 'sandbox', order: ['twilio'], providers: { twilio: tw } } })).join(' ')).toContain('testAllowlist: required in sandbox');
    expect(probs(doc({ sms: { mode: 'sandbox', order: ['twilio', 'aggregator'], providers: { twilio: { ...tw, testAllowlist: '+201001234567' } } } })).join(' ')).toContain('one primary provider here');
    expect(probs(doc({ whatsapp_bot: { mode: 'sandbox' }, whatsapp_messages: { mode: 'simulated' } })).join(' ')).toContain('whatsapp_messages must be configured at sandbox or higher');
    const wa = { mode: 'sandbox', order: ['meta'], providers: { meta: { accessToken: ref('whatsapp-access-token'), phoneNumberId: '106540352242922', appSecret: ref('whatsapp-app-secret'), verifyToken: ref('whatsapp-verify-token'), testAllowlist: '+201001234567' } } };
    expect(probs(doc({ whatsapp_messages: wa, whatsapp_bot: { mode: 'sandbox' } }))).toEqual([]);
    expect(probs(doc({ whatsapp_messages: wa, whatsapp_bot: { mode: 'sandbox', providers: { meta: { assistantApiKey: ref('assistant-api-key') } } } }))).toEqual([]);
  });
  it('hydrates the exact environment the existing adapters read, resolving references, (the WABA id included)', async () => {
    const r = new SecretResolver([new EnvSecretBackend({ SK: 'sk_test_hydrated', WH: 'whsec_hydrated_value', AT: 'EAAtoken_hydrated', AS: 'app_secret_hydrated_0123', VT: 'verify_token_hydrated' })]);
    const d = doc({
      payments: { mode: 'sandbox', order: ['stripe', 'kiorly_pay'], providers: { stripe: { secretKey: 'env:SK', webhookSecret: 'env:WH', publicBaseUrl: 'https://api.example.org' }, kiorly_pay: { apiUrl: 'https://pay.example.org', apiKey: 'env:SK', webhookSecret: 'env:WH', publicBaseUrl: 'https://api.example.org' } } },
      whatsapp_messages: { mode: 'live', order: ['meta'], providers: { meta: { accessToken: 'env:AT', phoneNumberId: '106540352242922', appSecret: 'env:AS', verifyToken: 'env:VT', wabaId: '1234567890123' } } },
      email: { mode: 'simulated', order: ['ses'] },
    }, 'prod') as ChannelConfigDoc;
    const h = await hydrateChannelConfig(d, r);
    expect(h.unresolved).toEqual([]);
    expect(h.env).toMatchObject({ PAYMENT_MODE: 'real', PAYMENT_PROVIDER: 'vendor', PAYMENT_ENABLED_PSPS: 'stripe,kiorly_pay', PAYMENT_ENVIRONMENT: 'sandbox', STRIPE_SECRET_KEY: 'sk_test_hydrated', STRIPE_WEBHOOK_SECRET: 'whsec_hydrated_value', KIORLYPAY_API_URL: 'https://pay.example.org', PUBLIC_BASE_URL: 'https://api.example.org', WHATSAPP_MODE: 'real', WHATSAPP_PROVIDER: 'meta', WHATSAPP_TEST_MODE: 'false', WHATSAPP_API_KEY: 'EAAtoken_hydrated', WHATSAPP_SENDER_ID: '106540352242922', WHATSAPP_VERIFY_TOKEN: 'verify_token_hydrated', EMAIL_MODE: 'mock' });
    expect(h.env.WHATSAPP_WABA_ID).toBe('1234567890123'); expect(h.messagingConfigPatch).toEqual({});
    const unresolved = await hydrateChannelConfig({ ...d, channels: { payments: { mode: 'sandbox', order: ['stripe'], providers: { stripe: { secretKey: 'env:MISSING_ONE', webhookSecret: 'env:WH' } } } } } as ChannelConfigDoc, r);
    expect(unresolved.unresolved).toEqual(['channels.payments.providers.stripe.secretKey (NOT_FOUND)']);
  });
  it('the hydrated sandbox environment passes the SAME startup validators the runtime uses (Stripe test key + whsec), and a live key in sandbox is refused', async () => {
    const r = new SecretResolver([new EnvSecretBackend({ SK: 'sk_test_ok', WH: 'whsec_ok_value_123' })]);
    const d = doc({ payments: { mode: 'sandbox', order: ['stripe'], providers: { stripe: { secretKey: 'env:SK', webhookSecret: 'env:WH', publicBaseUrl: 'https://api.example.org' } } } }) as ChannelConfigDoc;
    const env = { ...staging, ...(await hydrateChannelConfig(d, r)).env };
    expect(vendorPspProblems(env as never)).toEqual([]); expect(keyModeProblem('stripe', 'sandbox', env)).toBeNull();
    expect(keyModeProblem('stripe', 'sandbox', { ...env, STRIPE_SECRET_KEY: 'sk_live_x' })).toContain('LIVE key'); expect(keyModeProblem('stripe', 'live', { ...env, STRIPE_SECRET_KEY: 'sk_live_x' })).toContain('TEST-MODE provider');
    expect(vendorPspProblems({ ...env, STRIPE_SECRET_KEY: 'sk_live_x' } as never)).toEqual(expect.arrayContaining([expect.stringContaining('LIVE key')]));
    expect(providerProblems('PAYMENT', {})).toEqual([]);
  });
});

describe('boot gate', () => {
  const file = (o: unknown) => { const dir = mkdtempSync(join(tmpdir(), 'kx-chan-')); const f = join(dir, 'c.json'); writeFileSync(f, JSON.stringify(o)); return f; };
  it('no document = nothing changes', async () => { const env: Record<string, string> = { NODE_ENV: 'development' }; expect(await bootChannelConfig(env, new SecretResolver([]))).toMatchObject({ applied: false, set: [] }); expect(env).toEqual({ NODE_ENV: 'development' }); });
  it('applies a valid document to the environment', async () => {
    const env: Record<string, string> = { ...staging, CHANNEL_CONFIG_FILE: file(doc({ email: { mode: 'simulated', order: ['ses'] }, payments: stripeOk })), SK: 'sk_test_boot', WH: 'whsec_boot_value_12' };
    const doc2 = JSON.parse(JSON.stringify(doc({ payments: { ...stripeOk, providers: { stripe: { ...stripeOk.providers.stripe, secretKey: 'env:SK', webhookSecret: 'env:WH' } } } }))); env.CHANNEL_CONFIG_JSON = JSON.stringify(doc2);
    const out = await bootChannelConfig(env, new SecretResolver([new EnvSecretBackend(env)]));
    expect(out.applied).toBe(true); expect(env).toMatchObject({ PAYMENT_MODE: 'real', STRIPE_SECRET_KEY: 'sk_test_boot' });
  });
  it('FAILS CLOSED: an invalid document, an unresolved secret or a wrong-environment document aborts with paths only', async () => {
    const env1: Record<string, string> = { ...staging, CHANNEL_CONFIG_JSON: JSON.stringify(doc({ payments: { ...stripeOk, mode: 'live' } })) };
    await expect(bootChannelConfig(env1, new SecretResolver([]))).rejects.toBeInstanceOf(ChannelConfigError);
    const env2: Record<string, string> = { ...staging, CHANNEL_CONFIG_JSON: JSON.stringify(doc({ payments: stripeOk })) };
    await expect(bootChannelConfig(env2, new SecretResolver([]))).rejects.toThrow(/secret reference did not resolve: channels\.payments\.providers\.stripe\.secretKey \(NO_BACKEND\)/);
    expect(env2.PAYMENT_MODE).toBeUndefined();
    await expect(bootChannelConfig({ ...staging, CHANNEL_CONFIG_JSON: '{not json' }, new SecretResolver([]))).rejects.toThrow(/not readable JSON/);
    await expect(bootChannelConfig({ CHANNEL_ENV: 'prod', CHANNEL_CONFIG_JSON: JSON.stringify(doc({}, 'staging')) }, new SecretResolver([]))).rejects.toThrow(/runs as "prod"/);
  });
});

describe('catalogue, founder values and go-live checklists', () => {
  it('every channel has at least one provider and the five required channels are covered with the requested candidates', () => {
    for (const c of CHANNELS) expect(providersFor(c).length).toBeGreaterThan(0);
    expect(providersFor('payments').map((p) => p.id)).toEqual(expect.arrayContaining(['paymob', 'fawry', 'stripe', 'kiorly_pay']));
    expect(providersFor('email').map((p) => p.id)).toEqual(expect.arrayContaining(['ses', 'smtp']));
    expect(providersFor('sms').map((p) => p.id)).toEqual(expect.arrayContaining(['aggregator', 'twilio']));
    expect(providersFor('whatsapp_messages').map((p) => p.id)).toContain('meta');
  });
  it('every secret field names its secret-store purpose, and no catalogue entry carries a value', () => {
    for (const p of PROVIDERS) for (const f of p.fields) { if (f.secret) expect(f.purpose).toMatch(/^[a-z0-9-]+$/); expect(JSON.stringify(f)).not.toMatch(/sk_(test|live)_[A-Za-z0-9]{8}/); }
  });
  it('founder values lists what to bring per provider', () => {
    const v = founderValues('payments', 'paymob'); expect(v.filter((x) => x.kind === 'secret-reference').map((x) => x.key)).toEqual(['secretKey', 'publicKey', 'hmacSecret', 'fingerprintPepper']);
    expect(v.find((x) => x.key === 'integrationIds')).toMatchObject({ kind: 'setting', required: 'required' }); expect(founderValues('payments', 'nope')).toEqual([]);
  });
  it('checklists evaluate the automatic items from state and keep the human items pending', () => {
    const base = { mode: 'sandbox' as const, configProblems: [], secrets: { accessToken: 'SET' as const, appSecret: 'SET' as const, verifyToken: 'MISSING' as const }, runtimeProblems: [], runtimeMode: 'real' as const };
    const items = goLiveChecklist('whatsapp_messages', 'meta', base); const by = (id: string) => items.find((i) => i.id === id)!;
    expect(by('config-valid').state).toBe('PASS'); expect(by('secrets-resolve').state).toBe('FAIL'); expect(by('runtime-ready').state).toBe('PASS'); expect(by('templates-approved').state).toBe('PENDING'); expect(by('mode-live').state).toBe('PENDING');
    expect(by('consent-quiet-hours')).toBeDefined(); expect(by('dead-letter-drill')).toBeDefined(); expect(by('rollback')).toBeDefined(); expect(by('approval').owner).toBe('founder');
    expect(goLiveChecklist('payments', 'stripe', { ...base, mode: 'simulated' }).find((i) => i.id === 'secrets-resolve')!.state).toBe('NA');
    expect(goLiveChecklist('payments', 'stripe', base).find((i) => i.id === 'consent-quiet-hours')).toBeUndefined();
    expect(goLiveChecklist('payments', 'stripe', { ...base, mode: 'live', configProblems: ['x'] }).find((i) => i.id === 'config-valid')!.state).toBe('FAIL');
    expect(goLiveChecklist('sms', 'nope', base)).toEqual([]);
  });
});

describe('retry and dead-letter policy', () => {
  const now = new Date('2026-11-30T10:00:00Z');
  it('retries a transient failure with exponential backoff and dies after the attempt budget; a permanent failure dies at once', () => {
    expect(decideFailure({ priorAttempts: 0, retryable: true, now })).toEqual({ action: 'RETRY', attempt: 1, nextAttemptAt: new Date('2026-11-30T10:01:00Z') });
    expect(decideFailure({ priorAttempts: 1, retryable: true, now })).toMatchObject({ action: 'RETRY', attempt: 2, nextAttemptAt: new Date('2026-11-30T10:02:00Z') });
    expect(decideFailure({ priorAttempts: 3, retryable: true, now })).toMatchObject({ action: 'RETRY', attempt: 4, nextAttemptAt: new Date('2026-11-30T10:08:00Z') });
    expect(decideFailure({ priorAttempts: 4, retryable: true, now })).toEqual({ action: 'DEAD', attempt: 5, reason: 'ATTEMPTS_EXHAUSTED' });
    expect(decideFailure({ priorAttempts: 0, retryable: false, now })).toEqual({ action: 'DEAD', attempt: 1, reason: 'NOT_RETRYABLE' });
    expect(decideFailure({ priorAttempts: 20, retryable: true, now, policy: { maxAttempts: 99, baseDelayMs: 1000, maxDelayMs: 5000 } })).toMatchObject({ nextAttemptAt: new Date(now.getTime() + 5000) });
  });
  it('classifies stored error codes: provider outages and throttles retry, bad recipients, unapproved templates and test-mode blocks do not', () => {
    for (const e of ['PROVIDER_TIMEOUT', 'PROVIDER_NETWORK', 'PROVIDER_RATE_LIMITED_429', 'PROVIDER_PROVIDER_UNAVAILABLE_503', 'THROTTLED:META_130429', 'RATE_BUDGET', 'PROVIDER_SMTP_451', 'SEND_FAILED:PROVIDER_TIMEOUT']) expect(isRetryableError(e)).toBe(true);
    for (const e of ['PROVIDER_SMTP_550', 'WA_TEMPLATE_NOT_APPROVED', 'TEST_MODE_RECIPIENT_BLOCKED', 'PROVIDER_UNAUTHORIZED_401', 'META_131030', 'EMAIL_UNSUBSCRIBE_MISSING', 'NO_RECIPIENT', undefined]) expect(isRetryableError(e as never)).toBe(false);
  });
  it('the failure sink is best effort: a throwing sink never breaks delivery, and no sink is a no-op', async () => {
    await expect(reportDeliveryFailure({ messageId: 'm', channel: 'SMS', error: 'x', retryable: true })).resolves.toBeUndefined();
    const seen: string[] = []; setFailureSink(async (f) => { seen.push(f.messageId ?? ''); throw new Error('db down'); });
    await expect(reportDeliveryFailure({ messageId: 'm1', channel: 'SMS', error: 'x', retryable: true })).resolves.toBeUndefined(); expect(seen).toEqual(['m1']); setFailureSink(null);
  });
});

describe('example documents shipped in env/channels validate for their environment', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as typeof import('node:fs'); const path = require('node:path') as typeof import('node:path');
  const dir = path.resolve(__dirname, '../../env/channels');
  for (const [file, env] of [['dev.example.json', 'dev'], ['test.example.json', 'test'], ['staging.example.json', 'staging'], ['staging.sandbox.example.json', 'staging'], ['prod.example.json', 'prod'], ['prod.live.example.json', 'prod']] as const) {
    it(`${file}`, () => {
      const d = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      expect(validateChannelConfig(d, { CHANNEL_ENV: env }).problems).toEqual([]);
    });
  }
});

describe('documentation stays generated from the catalogue', () => {
  it('Docs/CHANNEL_CONFIGURATION.md founder-values section equals the generated text', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs') as typeof import('node:fs'); const path = require('node:path') as typeof import('node:path');
    const { FOUNDER_VALUES_BEGIN, FOUNDER_VALUES_END, founderValuesMarkdown } = require('@kiorly/platform/channel-config/docs') as typeof import('@kiorly/platform/channel-config/docs');
    const doc = fs.readFileSync(path.resolve(__dirname, '../../../../Docs/CHANNEL_CONFIGURATION.md'), 'utf8');
    const a = doc.indexOf(FOUNDER_VALUES_BEGIN); const b = doc.indexOf(FOUNDER_VALUES_END);
    expect(a).toBeGreaterThan(-1); expect(doc.slice(a + FOUNDER_VALUES_BEGIN.length, b).trim()).toBe(founderValuesMarkdown().trim());
  });
});
