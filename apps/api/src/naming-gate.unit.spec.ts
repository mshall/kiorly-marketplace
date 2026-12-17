import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ENV_ORIGINS } from './common/hosts';
import { callbackUrls, displayWebhook } from './pay/pay-url-registry';
import { PSP_NAMES } from './pay/psp-config';

/**
 * Branding regression gate (workstream A), part of the normal unit suite so CI runs it without a workflow edit.
 * Kiorly is the only brand: no legacy name in generated callback URLs, the origin registry's canonical side, translations, OpenAPI text, docs or bundle config
 * beyond the narrow reviewed allow-list (scripts/naming-allowlist.json: owner, reason, removal condition per entry).
 */
const scripts = path.resolve(__dirname, '../../../scripts');
const load = <T>(f: string) => import(pathToFileURL(path.join(scripts, f)).href) as Promise<T>;
type Gate = { runGate: () => string[]; loadAllowlist: () => { owner: string; reason: string; removal: string }[]; i18nValueViolations: () => string[] };
type Inv = { classify: (file: string, token: string, line: string) => [string, string] };

describe('branding regression gate', () => {
  it('the repository has no unauthorized legacy naming (inventory growth, blocking classes, stale allow-list entries, translations)', async () => {
    const { runGate } = await load<Gate>('naming-gate.mjs');
    expect(runGate()).toEqual([]);
  });
  it('every allow-list entry carries owner, reason and a removal condition', async () => {
    const { loadAllowlist } = await load<Gate>('naming-gate.mjs');
    const a = loadAllowlist();
    expect(a.length).toBeGreaterThan(0);
    for (const e of a) { expect(e.owner.length).toBeGreaterThan(3); expect(e.reason.length).toBeGreaterThan(10); expect(e.removal.length).toBeGreaterThan(10); }
  });
  it('translations carry no legacy name in any value', async () => {
    expect((await load<Gate>('naming-gate.mjs')).i18nValueViolations()).toEqual([]);
  });
  it('generated callback URLs contain no legacy name in any environment and for every provider (canonical configuration)', () => {
    for (const envId of Object.keys(ENV_ORIGINS)) {
      const env = { KX_ENV: envId, PUBLIC_BASE_URL: ENV_ORIGINS[envId as keyof typeof ENV_ORIGINS].api.canonical, WEB_BASE_URL: ENV_ORIGINS[envId as keyof typeof ENV_ORIGINS].web.canonical };
      for (const psp of PSP_NAMES.filter((p) => p !== 'kiorex_pay')) {
        const u = callbackUrls(psp, 'p1', env); const d = displayWebhook(psp, env);
        for (const url of [...Object.values(u), d.url]) expect(url).not.toMatch(/kiorex/i);
        expect(d.problems).toEqual([]);
      }
    }
  });
  it('the displayed webhook URL never carries the legacy host, even when the deployment still does', () => {
    for (const envId of Object.keys(ENV_ORIGINS)) {
      const d = displayWebhook('paymob', { KX_ENV: envId, PUBLIC_BASE_URL: ENV_ORIGINS[envId as keyof typeof ENV_ORIGINS].api.legacy[0] });
      expect(d.url).not.toMatch(/kiorex/i);
    }
  });
  it('the classifier catches a newly introduced legacy host and user-visible brand text (negative controls)', async () => {
    const { classify } = await load<Inv>('naming-inventory.mjs');
    expect(classify('apps/web/src/pages/New.tsx', 'Kiorex', "const t = 'Welcome to Kiorex';")[0]).toBe('USER_VISIBLE_DEFECT');
    expect(classify('apps/api/src/pay/new.ts', 'https://api.test.kiorex.com', "const u = 'https://api.test.kiorex.com/x';")[0]).toBe('PUBLIC_URL');
    expect(classify('Docs/NEW.md', 'api.test.kiorex.com', 'Register https://api.test.kiorex.com/api/v1/pay/webhooks/paymob')[0]).toBe('PUBLIC_URL');
    expect(classify('apps/api/prisma/migrations/2026_x/migration.sql', 'kiorex', 'x')[0]).toBe('IMMUTABLE_HISTORICAL_RECORD');
  });
});
