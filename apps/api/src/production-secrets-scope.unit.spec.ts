import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KIORLY_DEV_SECRET_DEFAULTS, assertProductionSecrets } from '@kiorly/platform/common/security';
import { createHmac } from 'node:crypto';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';
import { MARKETPLACE_OWNED_SECRETS, assertMarketplaceProductionSecrets } from './production-secrets-scope';

const ALL_SEVEN = Object.keys(KIORLY_DEV_SECRET_DEFAULTS);
const OWNED = [...MARKETPLACE_OWNED_SECRETS];
const EXPECTED = ['FIELD_ENCRYPTION_KEY', 'KIORLY_CLIENT_SECRET', 'KIORLY_RECORD_SHARE_HMAC_SECRET', 'KIORLY_WEBHOOK_SECRET', 'RX_VERIFY_HMAC_SECRET', 'WHATSAPP_WEBHOOK_SECRET'];
const FOREIGN_OF_SEVEN = ALL_SEVEN.filter((n) => !EXPECTED.includes(n));

const strong = (k: string): string => `prod-owned-${k.toLowerCase().replace(/_/g, '')}-9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d`;
const prodEnv = (names: string[], extra: Record<string, string> = {}): Record<string, string> => ({
  NODE_ENV: 'production',
  ...Object.fromEntries(names.map((k) => [k, strong(k)])),
  ...extra,
});

describe('Q-773 Marketplace ownedSecrets boot guard adoption (names only, no values read from real env)', () => {
  it('pins the exact Marketplace-owned list: frozen, unique, all known BC guard names, only PSP_FAKE_WEBHOOK_SECRET excluded of the seven', () => {
    expect(OWNED.slice().sort()).toEqual(EXPECTED.slice().sort());
    expect(new Set(OWNED).size).toBe(OWNED.length);
    expect(Object.isFrozen(MARKETPLACE_OWNED_SECRETS)).toBe(true);
    for (const n of OWNED) expect(ALL_SEVEN).toContain(n);
    expect(OWNED).not.toContain('PSP_FAKE_WEBHOOK_SECRET');
    expect(FOREIGN_OF_SEVEN).toEqual(['PSP_FAKE_WEBHOOK_SECRET']);
  });

  it('production real-payment boot passes with ONLY Marketplace owned secrets set and PSP_FAKE_WEBHOOK_SECRET unset (unscoped legacy call refuses the same env)', () => {
    const env = prodEnv(OWNED, { PAYMENT_MODE: 'real' });
    expect('PSP_FAKE_WEBHOOK_SECRET' in env).toBe(false);
    const freshInitialEnv = { ...env };
    expect(() => assertMarketplaceProductionSecrets(env)).not.toThrow();
    expect(() => assertProductionSecrets(freshInitialEnv)).toThrow('PSP_FAKE_WEBHOOK_SECRET');
  });

  it('review B1: non-real payment mode in production refuses missing, blank, dev-default and placeholder PSP_FAKE_WEBHOOK_SECRET (names only, no value echo)', () => {
    for (const payEnv of [{ PAYMENT_MODE: 'mock' }, { PSP_MODE: 'sandbox-fake' }] as Record<string, string>[]) {
      const base = prodEnv(OWNED, payEnv);
      const missing = { ...base }; delete missing.PSP_FAKE_WEBHOOK_SECRET;
      for (const env of [missing, { ...base, PSP_FAKE_WEBHOOK_SECRET: '   ' }, { ...base, PSP_FAKE_WEBHOOK_SECRET: KIORLY_DEV_SECRET_DEFAULTS.PSP_FAKE_WEBHOOK_SECRET }]) {
        expect(() => assertMarketplaceProductionSecrets(env)).toThrow('PSP_FAKE_WEBHOOK_SECRET');
      }
      const sentinel = 'FAKE-PSP-SENTINEL-VALUE-445566_change_me';
      let msg = '';
      try { assertMarketplaceProductionSecrets({ ...base, PSP_FAKE_WEBHOOK_SECRET: sentinel }); } catch (e) { msg = (e as Error).message; }
      expect(msg).toContain('PSP_FAKE_WEBHOOK_SECRET');
      expect(msg).not.toContain('FAKE-PSP-SENTINEL-VALUE-445566');
      expect(msg).not.toContain(sentinel);
    }
  });

  it('review B1: non-real payment mode ACCEPTS a strong PSP_FAKE_WEBHOOK_SECRET value, and real mode with Business-only/unset stays allowed', () => {
    expect(() => assertMarketplaceProductionSecrets(prodEnv(OWNED, { PAYMENT_MODE: 'mock', PSP_FAKE_WEBHOOK_SECRET: strong('PSP_FAKE_WEBHOOK_SECRET') }))).not.toThrow();
    expect(() => assertMarketplaceProductionSecrets(prodEnv(OWNED, { PAYMENT_MODE: 'real', KIORLY_DEPLOYMENT_PROFILE: 'business-only' }))).not.toThrow();
    // Legacy staging override semantics preserved for this non-field secret (never applicable to FIELD_ENCRYPTION_KEY)
    expect(() => assertMarketplaceProductionSecrets(prodEnv(OWNED, { PAYMENT_MODE: 'mock', ALLOW_INSECURE_DEFAULT_SECRETS: 'true' }))).not.toThrow();
  });

  it('every declared owned secret refuses boot when missing, blank or at its published dev default — also under business-only profile (no exemption)', () => {
    const base = prodEnv(OWNED, { KIORLY_DEPLOYMENT_PROFILE: 'business-only', PAYMENT_MODE: 'real', KIORLY_BASE_URL: 'https://clinic.example.invalid' });
    for (const name of OWNED) {
      const missing = { ...base }; delete missing[name];
      expect(() => assertMarketplaceProductionSecrets(missing)).toThrow(name);
      expect(() => assertMarketplaceProductionSecrets({ ...base, [name]: '   ' })).toThrow(name);
      try {
        assertMarketplaceProductionSecrets({ ...base, [name]: KIORLY_DEV_SECRET_DEFAULTS[name] });
        throw new Error('expected refusal');
      } catch (e) {
        const msg = (e as Error).message;
        expect(msg).toContain(name);
        expect(msg).not.toContain(KIORLY_DEV_SECRET_DEFAULTS[name]);
      }
    }
  });

  it('a foreign partner-owned secret at a dev/placeholder value still refuses boot even though omitted from ownedSecrets', () => {
    for (const [name, value] of [['KIORLY_LAB_CLIENT_SECRET', 'foreign-lab-change_me-sentinel-112233'], ['KIORLY_PHARMACY_CLIENT_SECRET', 'foreign-pharm-change_me-sentinel-445566']] as const) {
      let msg = '';
      try { assertMarketplaceProductionSecrets({ ...prodEnv(OWNED), [name]: value }); } catch (e) { msg = (e as Error).message; }
      expect(msg).toContain(name);
      expect(msg).not.toContain(value);
    }
  });

  it('error messages carry variable names only and never secret values (placeholder-sentinel value check)', () => {
    const sentinel = 'SENTINEL-SECRET-VALUE-998877_change_me_END';
    let msg = '';
    try { assertMarketplaceProductionSecrets({ ...prodEnv(OWNED), KIORLY_WEBHOOK_SECRET: sentinel }); } catch (e) { msg = (e as Error).message; }
    expect(msg).toContain('KIORLY_WEBHOOK_SECRET');
    expect(msg).not.toContain('SENTINEL-SECRET-VALUE-998877');
    expect(msg).not.toContain(sentinel);
  });

  it('local development environment is unchanged (non-production passes)', () => {
    expect(() => assertMarketplaceProductionSecrets({ NODE_ENV: 'development' })).not.toThrow();
  });

  it('review round-2 B1: real payment mode refuses explicit published dev-default or placeholder PSP_FAKE_WEBHOOK_SECRET, and preserves a strong explicit one (names only, no value echo)', () => {
    const badVals = [KIORLY_DEV_SECRET_DEFAULTS.PSP_FAKE_WEBHOOK_SECRET, 'psp_fake_secret_change_me', 'psp-extra_change_me-445566'];
    for (const v of badVals) {
      const env = prodEnv(OWNED, { PAYMENT_MODE: 'real', PSP_FAKE_WEBHOOK_SECRET: v });
      let msg = '';
      try { assertMarketplaceProductionSecrets(env); } catch (e) { msg = (e as Error).message; }
      expect(msg).toContain('PSP_FAKE_WEBHOOK_SECRET');
      expect(msg).not.toContain(v);
    }
    const strongFake = strong('PSP_FAKE_WEBHOOK_SECRET');
    const keepEnv = prodEnv(OWNED, { PAYMENT_MODE: 'real', PSP_FAKE_WEBHOOK_SECRET: strongFake });
    expect(() => assertMarketplaceProductionSecrets(keepEnv)).not.toThrow();
    expect(keepEnv.PSP_FAKE_WEBHOOK_SECRET).toBe(strongFake);
  });

  it('review round-2 B1: real payment mode with PSP_FAKE_WEBHOOK_SECRET unset or blank sets a random per-process value so FakePspAdapter rejects the published default signature', () => {
    for (const blank of [undefined, '   ']) {
      const env = prodEnv(OWNED, { PAYMENT_MODE: 'real' });
      if (blank !== undefined) env.PSP_FAKE_WEBHOOK_SECRET = blank;
      expect(() => assertMarketplaceProductionSecrets(env)).not.toThrow();
      expect(env.PSP_FAKE_WEBHOOK_SECRET).toMatch(/^[0-9a-f]{64}$/);
      expect(env.PSP_FAKE_WEBHOOK_SECRET).not.toBe(KIORLY_DEV_SECRET_DEFAULTS.PSP_FAKE_WEBHOOK_SECRET);
      const once = env.PSP_FAKE_WEBHOOK_SECRET;
      assertMarketplaceProductionSecrets(env);
      expect(env.PSP_FAKE_WEBHOOK_SECRET).toBe(once);
    }

    const saved: Record<string, string | undefined> = {
      NODE_ENV: process.env.NODE_ENV, PAYMENT_MODE: process.env.PAYMENT_MODE, PSP_MODE: process.env.PSP_MODE,
      PSP_FAKE_WEBHOOK_SECRET: process.env.PSP_FAKE_WEBHOOK_SECRET,
    };
    for (const k of OWNED) saved[k] = process.env[k];
    try {
      process.env.NODE_ENV = 'production';
      process.env.PAYMENT_MODE = 'real';
      delete process.env.PSP_MODE;
      delete process.env.PSP_FAKE_WEBHOOK_SECRET;
      for (const k of OWNED) process.env[k] = strong(k);
      assertMarketplaceProductionSecrets();
      expect(process.env.PSP_FAKE_WEBHOOK_SECRET).toMatch(/^[0-9a-f]{64}$/);
      const adapter = new FakePspAdapter('paymob');
      const raw = JSON.stringify({ type: 'payment.captured', paymentId: 'pay_synthetic_q773', amount: 50000 });
      const forged = createHmac('sha256', KIORLY_DEV_SECRET_DEFAULTS.PSP_FAKE_WEBHOOK_SECRET).update(raw).digest('hex');
      expect(adapter.verifyWebhook(raw, { 'x-psp-signature': forged })).toBeNull();
      const validSig = FakePspAdapter.sign(raw);
      expect(adapter.verifyWebhook(raw, { 'x-psp-signature': validSig })).not.toBeNull();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  });

  it('service-bootstrap.ts calls the scoped helper once and no bare unscoped assertProductionSecrets call', () => {
    const src = readFileSync(join(__dirname, 'service-bootstrap.ts'), 'utf8');
    expect(src).toContain("import { assertMarketplaceProductionSecrets } from './production-secrets-scope';");
    expect(src.split('assertMarketplaceProductionSecrets(').length - 1).toBe(1);
    expect(src).not.toContain('assertProductionSecrets');
  });
});
