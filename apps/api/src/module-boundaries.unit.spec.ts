import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLATFORM_SRC, isVirtualDir, listVirtual, readVirtual, resolveVirtual, walkVirtual } from '../test/platform-src';

/**
 * Module-boundary test: bounded contexts reach each other ONLY through `<module>/<module>-public.ts` façades
 * (plus the shared kernel: common/, prisma/). No product imports another product's source, no @aws-sdk outside platform/adapters.
 * The SHARED zone lives in @kiorly/platform: the scan covers the virtual union of apps/api/src and the package's shipped sources, and a
 * `@kiorly/platform/<module>/...` import counts as a cross-module import exactly like the former relative path did.
 */
const SHARED = new Set(['common', 'prisma']);
const modOf = (rel: string) => rel.split('/')[0];

describe('module boundaries', () => {
  const all = walkVirtual('', (r) => r.endsWith('.ts') && !r.endsWith('.spec.ts'));
  const importsOf = (f: { abs: string }) => [...readFileSync(f.abs, 'utf8').matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  const read = readVirtual;

  it('cross-module imports go through *-public façades only', () => {
    const violations: string[] = [];
    for (const f of all) {
      if (!f.rel.includes('/')) continue; // root files (app.module, main) may import module publics; checked below
      const mod = modOf(f.rel);
      for (const spec of importsOf(f)) {
        const rel = resolveVirtual(f.rel, spec);
        if (rel === undefined || rel.startsWith('..')) continue;
        const tmod = modOf(rel);
        if (tmod === mod || SHARED.has(tmod)) continue;
        if (!rel.includes('/')) continue; // a root-level package entry
        if (!/-public$/.test(rel.split('/').pop()!)) violations.push(`${f.rel} -> ${spec}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('root files import module façades (or module classes) only, never module internals', () => {
    const bad: string[] = [];
    for (const f of all.filter((x) => !x.rel.includes('/'))) {
      for (const spec of importsOf(f)) {
        const target = resolveVirtual(f.rel, spec);
        if (target === undefined || !target.includes('/')) continue;
        const [m, file] = target.split('/');
        if (SHARED.has(m)) continue;
        if (!/(-public|\.module|\.controller)$/.test(file) && file !== 'health.module') bad.push(`${f.rel} -> ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('every bounded context exposes a *-public façade', () => {
    const mods = listVirtual().filter((d) => isVirtualDir(d) && !SHARED.has(d) && d !== 'health' && d !== 'ops' && d !== 'webhooks' && d !== 'phase2');
    expect(mods.length).toBeGreaterThan(50); // the union covers the consumer's modules and the package's modules
    // package modules keep their own facade names: kiorly-link ships kiorly-public.ts
    const FACADE: Record<string, string> = { 'kiorly-link': 'kiorly-public.ts' };
    for (const m of mods) expect(listVirtual(m)).toContain(FACADE[m] ?? `${m}-public.ts`);
  });

  it('the guard really sees the package: moved modules appear in the scan, and no path exists in both trees', () => {
    expect(all.some((f) => f.zone === 'package' && f.rel === 'pay/pay-public.ts')).toBe(true);
    expect(all.some((f) => f.zone === 'consumer' && f.rel === 'trust/trust-public.ts')).toBe(true);
    const dup = walkVirtual('').filter((f) => f.zone === 'consumer' && existsSync(join(PLATFORM_SRC, f.rel)));
    expect(dup.map((f) => f.rel)).toEqual([]);
  });

  it('the growth family (growth, public-site; the widget moved to the provider service) is registered, façaded, and reaches other contexts only through *-public', () => {
    const app = read('app.module.ts');
    for (const [dir, cls] of [['growth', 'GrowthModule'], ['public-site', 'PublicSiteModule']] as const) {
      expect(listVirtual(dir)).toContain(`${dir}-public.ts`);
      expect(app).toMatch(new RegExp(`import \\{[^}]*\\b${cls}\\b[^}]*\\} from '(?:\\./|@kiorly/platform/)${dir}/${dir}-public'`)); // the import list grows by one name per package; the module is imported from its façade only
      expect(app).toMatch(new RegExp(`imports: \\[[^\\]]*\\b${cls}\\b`));
    }
    // nothing outside the growth family imports growth internals (only growth-public); the family never reaches into booking/pay internals
    for (const f of all) {
      if (['growth', 'public-site', 'widget', 'platform'].includes(modOf(f.rel))) continue; // platform: adapter folders are named after their consumer, the façade re-exports them
      for (const spec of importsOf(f).filter((x) => /\/(growth|public-site|widget)\//.test(x))) expect(`${f.rel} -> ${spec}`).toMatch(/-public$/);
    }
  });

  it('GRW-P2-X1: the Phase 2 stub modules are registered in app.module, each with a *-public barrel in its own folder', () => {
    const app = read('app.module.ts');
    const stubs: Array<[string, string, string]> = [['growth/campaigns', 'campaigns', 'CampaignsModule'], ['growth/referral', 'referral', 'ReferralModule'], ['growth/rewards', 'rewards', 'RewardsModule'], ['growth/lifecycle', 'lifecycle', 'LifecycleModule'], ['growth/integrations', 'integrations', 'IntegrationsModule'], ['assistant', 'assistant', 'AssistantModule']];
    for (const [dir, name, cls] of stubs) {
      expect(listVirtual(dir)).toContain(`${name}-public.ts`);
      expect(app).toMatch(new RegExp(`imports: \\[[^\\]]*\\b${cls}\\b`));
    }
    // the growth barrel re-exports the folders (no root file reaches into a sub-folder); the assistant is its own MARKETPLACE module (Q-032), imported from its façade, and the SHARED ai-gateway barrel no longer re-exports it
    expect(read('growth/growth-public.ts')).toContain("from './campaigns/campaigns-public'");
    expect(app).toMatch(/import \{ AssistantModule \} from '\.\/assistant\/assistant-public'/);
    expect(read('ai-gateway/ai-gateway-public.ts')).not.toMatch(/assistant/i);
  });

  it('no AWS SDK outside src/platform/adapters; no imports of other products\' source', () => {
    for (const f of all) {
      for (const spec of importsOf(f)) {
        if (spec.startsWith('@aws-sdk/')) expect(f.rel.startsWith('platform/adapters')).toBe(true);
        expect(spec).not.toMatch(/clinics-management|kiorly-(pharmacy|lab)|kiorly-account|_legacy/);
      }
    }
  });
});
