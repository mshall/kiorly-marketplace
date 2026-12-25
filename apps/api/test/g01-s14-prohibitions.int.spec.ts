import { ConsoleLogger, Logger } from '@nestjs/common';
import { createCtx, TestCtx } from './harness';
import { decryptField } from '@kiorly/platform/common/crypto';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { PayControlPlaneService } from '@kiorly/platform/pay/orchestration/pay-control-plane.service';
import { PayOrchestratorService } from '@kiorly/platform/pay/orchestration/pay-orchestrator.service';
import { GrowthConfigService } from '../src/growth/growth-public';
import { __resetPaySecrets } from '@kiorly/platform/pay/pay-secrets';
import { account, activate, API, baseDoc, signed } from './pay-orchestration-fixtures';
import type { PayControlPlaneDoc } from '@kiorly/platform/pay/orchestration/types';

/**
 * G01 section S14 prohibition rows R010, R042, R043, R062 (W439, 26 Dec 2026), as NEGATIVE tests on the real services and a real private Postgres: each forbidden path is attempted and must be refused
 * (or must leave nothing behind). R017 (disguised strings) is covered in `src/naming-gate.unit.spec.ts` (the naming gate and its classifier).
 *
 * Card secrets are synthetic and built at run time (a test card number written whole in the source would trip the secret scanner). FIXTURE_TESTED on a green run: no PSP, no bank, no real card.
 */
const PAN = ['4111', '1111', '1111', '1111'].join('');
const CVV = ['7', '3', '7'].join('');
const TRACK = ['%B', PAN, '^TEST/CARD^30121010000000?'].join('');

describe('G01 S14 prohibitions (negative tests)', () => {
  let c: TestCtx;
  const P = 'kiorly-clinic';

  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.KX_PAY_WEBHOOK_INBOX = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.KX_PAY_WEBHOOK_INBOX; delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); __resetPaySecrets(); c.get(GrowthConfigService).invalidate(); });

  // ───────────── R010: no live claim from SDK presence ─────────────
  describe('R010 no live claim based on SDK presence', () => {
    const live = (mutate: (a: ReturnType<typeof account>) => void, o: Parameters<typeof account>[2] = {}): PayControlPlaneDoc => {
      const d = baseDoc(); const a = account('acct_live_eg', 'paymob', { environment: 'LIVE', lifecycle: 'CONFIGURED', ...o }); mutate(a);
      d.providerAccounts = [a]; d.merchants[0].accounts = [{ providerAccountId: 'acct_live_eg', status: 'ACTIVE' }]; d.routing.rules = [];
      return d;
    };
    const propose = (d: PayControlPlaneDoc) => c.get(PayControlPlaneService).propose({ sub: 'super_a', roles: ['super_admin'] }, d, { reason: 'try to go live' });

    it('an adapter that is merely present (code and keys) cannot be declared production-approved without sandbox verification and an accepted contract', async () => {
      const d = live((a) => { a.capabilities[0].layers = { ...a.capabilities[0].layers, sandboxVerified: false, contractApproved: false, productionApproved: true }; });
      await expect(propose(d)).rejects.toMatchObject({ response: expect.objectContaining({ code: 'PAY_CONTROL_PLANE_INVALID', errors: expect.arrayContaining([expect.stringContaining('production approval needs sandbox verification and contract approval first')]) }) });
    });

    it('a LIVE account cannot be ACTIVE without a recorded certification and a recorded commercial approval', async () => {
      const d = live(() => undefined, { lifecycle: 'ACTIVE' });
      await expect(propose(d)).rejects.toMatchObject({ response: expect.objectContaining({ errors: expect.arrayContaining([expect.stringContaining('a LIVE account can be ACTIVE only with certifiedAt and commercialApprovedAt recorded')]) }) });
    });

    it('a new LIVE account may only start as REGISTERED or CONFIGURED (never straight to ACTIVE), and nothing was stored by the refused proposals', async () => {
      await activate(c, baseDoc());
      const before = await c.prisma.growthConfigVersion.count();
      const d = live(() => undefined, { lifecycle: 'ACTIVE', certifiedAt: '2026-12-01T00:00:00Z', commercialApprovedAt: '2026-12-02T00:00:00Z' });
      await expect(propose(d)).rejects.toMatchObject({ response: expect.objectContaining({ errors: expect.arrayContaining([expect.stringContaining('must start as REGISTERED or CONFIGURED')]) }) });
      expect(await c.prisma.growthConfigVersion.count()).toBe(before);
    });

    it('a payment through a simulated provider is recorded as SIMULATED on its attempt: the books never say "live" for it', async () => {
      const d = baseDoc(); d.routing.rules = [{ id: 'route_s14', match: {}, order: ['acct_synth_eg'] }];
      await activate(c, d);
      const r = await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'invoice', id: 'inv_10' }, amount: { amountMinor: 1000, currency: 'EGP' }, method: 'card' }).expect(201);
      const att = await c.prisma.paymentAttempt.findMany({ where: { paymentId: r.body.id } });
      expect(att.length).toBeGreaterThan(0);
      expect(att.every((x) => x.environment === 'SIMULATED')).toBe(true);
    });
  });

  // ───────────── R042 / R043: card secrets ─────────────
  describe('R042 and R043 card secrets never reach logs or storage', () => {
    const intent = (id: string) => c.prisma.paymentIntent.create({ data: { id, clinicId: 'cl_cs', amountMinor: 10000, currency: 'EGP', psp: 'paymob', pspRef: `ref_${id}`, purpose: 'LINK' } });
    const send = (ev: Record<string, unknown>, sign = true) => { const raw = JSON.stringify(ev); return c.http().post('/api/v1/pay/webhooks/paymob').set('content-type', 'application/json').set('x-psp-signature', sign ? FakePspAdapter.sign(raw) : 'bad').send(raw); };
    const dirty = (id: string, eventId: string, extra: Record<string, unknown> = {}) => ({
      eventId, type: 'payment.captured', pspRef: `ref_${id}`, paymentId: id, amountMinor: 10000, currency: 'EGP', occurredAt: new Date().toISOString(),
      card: { brand: 'visa', last4: '1111', threeDs: 'PASSED', number: PAN, pan: PAN, cvv: CVV, cvc: CVV, track2: TRACK }, source: { cardNumber: PAN, securityCode: CVV }, memo: `customer paid with ${PAN.slice(0, 4)} ${PAN.slice(4, 8)} ${PAN.slice(8, 12)} ${PAN.slice(12)}`, meta: { note: PAN }, ...extra,
    });

    /** Runs `fn` while every write to stdout, stderr and the console is recorded. */
    const captureOutput = async (fn: () => Promise<void>): Promise<string> => {
      const out: string[] = []; const o = process.stdout.write.bind(process.stdout); const e = process.stderr.write.bind(process.stderr);
      const keep = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
      const rec = (chunk: unknown) => { out.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')); return true; };
      process.stdout.write = rec as never; process.stderr.write = rec as never;
      for (const k of Object.keys(keep) as Array<keyof typeof keep>) console[k] = ((...a: unknown[]) => { out.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); }) as never;
      Logger.overrideLogger(new ConsoleLogger({ logLevels: ['error', 'warn', 'log', 'debug', 'verbose'] })); // the test application runs with logging off: switch it on so this test can see what the code would write
      try { new Logger('w439-canary').warn('canary-w439-visible'); await fn(); } finally { Logger.overrideLogger(false); process.stdout.write = o as never; process.stderr.write = e as never; Object.assign(console, keep); }
      return out.join('\n');
    };
    const hasSecret = (text: string) => text.includes(PAN) || text.includes(PAN.slice(0, 4) + ' ' + PAN.slice(4, 8)) || text.includes(TRACK) || new RegExp(`"(cvv|cvc)"\\s*:\\s*"?${CVV}`, 'i').test(text);

    it('R042 logs: a capture, a rejected amount, an unsigned event and a refused request that all carry card secrets write none of them to any log', async () => {
      await intent('pay_cs1'); await intent('pay_cs2');
      const log = await captureOutput(async () => {
        await send(dirty('pay_cs1', 'cs1')).expect(200);
        await send(dirty('pay_cs2', 'cs2', { amountMinor: 1 })).expect(200); // business rejection: dead-lettered
        await send(dirty('pay_cs1', 'cs3'), false).expect(400); // bad signature
        await c.http().post('/api/v1/pay/webhooks/paymob').set('content-type', 'application/json').send(`{"card":{"number":"${PAN}","cvv":"${CVV}"`).expect((r) => { if (r.status < 400) throw new Error(`expected an error, got ${r.status}`); }); // malformed JSON
        await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'invoice', id: 'inv_cs' }, amount: { amountMinor: 1000, currency: 'EGP' }, card: { number: PAN, cvv: CVV } }).expect((r) => { if (r.status < 400) throw new Error(`expected a refusal, got ${r.status}`); });
      });
      expect(log).toContain('canary-w439-visible'); // positive control: the capture does see log lines
      expect(log.length).toBeGreaterThan(40);
      expect(hasSecret(log)).toBe(false);
    });

    it('R042 responses and audit trail: an error answer never echoes card secrets back, and no audit row carries them', async () => {
      await intent('pay_cs3');
      const bad = await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'invoice', id: 'inv_cs2' }, amount: { amountMinor: 1000, currency: 'EGP' }, card: { number: PAN, cvv: CVV } });
      expect(bad.status).toBeGreaterThanOrEqual(400);
      expect(hasSecret(JSON.stringify(bad.body))).toBe(false);
      await send(dirty('pay_cs3', 'cs4', { amountMinor: 1 })).expect(200);
      const audits = await c.prisma.auditLog.findMany();
      expect(hasSecret(JSON.stringify(audits))).toBe(false);
    });

    it.each([['inbox on', 'true'], ['inbox off', 'false']])('R043 storage (%s): after a payment whose event carried card secrets, no table of the database holds the card number, the security code or track data, not even encrypted', async (_label, flag) => {
      process.env.KX_PAY_WEBHOOK_INBOX = flag;
      await intent('pay_cs4'); await intent('pay_cs5');
      await send(dirty('pay_cs4', 'cs5')).expect(200);
      await send(dirty('pay_cs5', 'cs6', { amountMinor: 1 })).expect(flag === 'true' ? 200 : 409); // dead letter keeps the event for replay: the riskiest place
      // 1. every text and json column of every table, in clear
      const cols = await c.prisma.$queryRaw<Array<{ table_name: string; column_name: string }>>`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'json', 'jsonb')`;
      const found: string[] = [];
      for (const { table_name, column_name } of cols) {
        const n = await c.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${table_name}" WHERE "${column_name}"::text LIKE $1 OR "${column_name}"::text LIKE $2`, `%${PAN}%`, `%${TRACK.slice(0, 12)}%`);
        if (Number(n[0].n) > 0) found.push(`${table_name}.${column_name}`);
      }
      expect(found).toEqual([]);
      // 2. the encrypted copies of the event must not hold them either (what is encrypted is still stored)
      const rows = await c.prisma.payWebhookInbox.findMany();
      expect(rows.length).toBe(flag === 'true' ? 2 : 0);
      for (const r of rows) {
        expect(hasSecret(decryptField(r.eventEnc))).toBe(false);
        if (r.rawEnc) expect(hasSecret(decryptField(r.rawEnc))).toBe(false);
      }
      // 3. what is kept about the card is the allowed set only
      const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: 'pay_cs4' } });
      expect(p).toMatchObject({ cardBrand: 'visa', cardLast4: '1111', threeDsStatus: 'PASSED' });
      process.env.KX_PAY_WEBHOOK_INBOX = 'true';
    });
  });

  // ───────────── R062: no fallback to another tender without authorisation ─────────────
  describe('R062 no automatic switch to another provider, method or tender', () => {
    const docTokens = (): PayControlPlaneDoc => {
      const d = baseDoc(); d.routing.rules = [{ id: 'route_s14', match: {}, order: ['acct_synth_eg', 'acct_paymob_eg'] }];
      d.failoverPolicy = { version: 'fp-s14-1', pairs: [{ from: 'acct_synth_eg', to: 'acct_paymob_eg' }] }; // failover IS approved here: only for a definitive refusal BEFORE the provider acted
      d.providerAccounts[1].capabilities.push({ capability: 'TOKEN_CHARGE', methods: ['card'], layers: { ...d.providerAccounts[1].capabilities[0].layers } });
      return d;
    };
    const charge = (tokenId: string, key: string) => signed(c, P, 'POST', `${API}/saved-methods/${tokenId}/charges`, { orgId: 'org_1', subject: { type: 'subscription', id: `sub_${key}` }, amount: { amountMinor: 5000, currency: 'EGP' }, initiator: 'MIT' }, key);

    it('a declined saved-method charge ends there: one provider call, no charge on the payer\'s other saved method, no second provider, no new payment', async () => {
      const d = docTokens(); d.providerAccounts[0].capabilities.push({ capability: 'TOKEN_CHARGE', methods: ['card'], layers: { ...d.providerAccounts[0].capabilities[0].layers } });
      await activate(c, d);
      const orch = c.get(PayOrchestratorService);
      const t1 = await orch.registerToken({ ownerKind: 'ORGANISATION', ownerRef: 'org_1', providerAccountId: 'acct_synth_eg', providerTokenRef: 'syn_token_a', mitConsentRef: 'consent:org_1:a' });
      const t2 = await orch.registerToken({ ownerKind: 'ORGANISATION', ownerRef: 'org_1', providerAccountId: 'acct_synth_eg', providerTokenRef: 'syn_token_b', mitConsentRef: 'consent:org_1:b' });
      SyntheticPspAdapter.script.set('acct_synth_eg', ['reject']);
      const r = await charge(t1.id, 'renew-s14-0001');
      expect(r.status).toBe(201);
      expect(r.body.status).toBe('FAILED');
      expect(SyntheticPspAdapter.calls.filter((x) => x.op === 'token_charge')).toHaveLength(1);
      expect(SyntheticPspAdapter.calls.filter((x) => x.account !== 'acct_synth_eg')).toHaveLength(0);
      expect(await c.prisma.paymentIntent.count()).toBe(1);
      expect(await c.prisma.paymentAttempt.count()).toBe(1);
      expect(t2.id).not.toBe(t1.id); // the second saved method existed and stayed untouched
      expect(await c.prisma.ledgerTx.count()).toBe(0);
    });

    it('a merchant-initiated charge without the payer\'s recorded consent is refused, and is not retried as a payer-present charge', async () => {
      await activate(c, docTokens());
      const orch = c.get(PayOrchestratorService);
      const t = await orch.registerToken({ ownerKind: 'ORGANISATION', ownerRef: 'org_1', providerAccountId: 'acct_synth_eg', providerTokenRef: 'syn_token_nc' });
      const r = await charge(t.id, 'renew-s14-0002');
      expect(r.status).toBe(409);
      expect(JSON.stringify(r.body)).toContain('MIT_CONSENT_MISSING');
      expect(SyntheticPspAdapter.calls).toHaveLength(0);
      expect(await c.prisma.paymentIntent.count()).toBe(0);
    });

    it('with failover approved, an unknown outcome or a plain decline is never sent to the next provider (only a definitive refusal before the provider acted is)', async () => {
      await activate(c, docTokens());
      for (const [i, outcome] of (['reject', 'timeout', 'unavailable'] as const).entries()) {
        SyntheticPspAdapter.reset(); SyntheticPspAdapter.script.set('acct_synth_eg', [outcome]);
        const r = await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'invoice', id: `inv_fo_${i}` }, amount: { amountMinor: 2000, currency: 'EGP' }, method: 'card' }, `failover-key-${i}-0001`).expect(201);
        const attempts = await c.prisma.paymentAttempt.findMany({ where: { paymentId: r.body.id } });
        expect(attempts.map((a) => a.providerAccountId)).toEqual(['acct_synth_eg']);
      }
    });
  });
});
