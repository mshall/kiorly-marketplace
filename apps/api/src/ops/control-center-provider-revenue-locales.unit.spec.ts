import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROV_REVENUE_COPY } from '@kiorly/platform/ops/control-center-provider-revenue-copy';

/** The ops console renders the revenue block from apps/ops/src/i18n/controlCenterIntel.json; this keeps it identical to the API copy file (EN and AR). */
const ns = JSON.parse(readFileSync(join(__dirname, '../../../ops/src/i18n/controlCenterIntel.json'), 'utf8')) as Record<'en' | 'ar', { controlCenter: { prov: { revenue: Record<string, unknown> } } }>;

describe('Provider 360 revenue copy: ops locale wiring', () => {
  for (const lang of ['en', 'ar'] as const) {
    it(`${lang}: title, statuses, mrrClass, rules, labels and reasons match control-center-provider-revenue-copy.ts`, () => {
      const rev = ns[lang].controlCenter.prov.revenue;
      const c = PROV_REVENUE_COPY[lang];
      expect(rev.title).toBe(c.title);
      expect(rev.statuses).toEqual(c.statuses);
      expect(rev.mrrClass).toEqual(c.mrrClass);
      expect(rev.rules).toEqual(c.rules);
      expect(rev.labels).toEqual(c.labels);
      expect(rev.reasons).toEqual(c.reasons);
    });
  }
  it('en and ar namespaces have the same key set', () => {
    const flat = (o: unknown, p = ''): string[] => (o && typeof o === 'object' ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => flat(v, p ? `${p}.${k}` : k)) : [p]);
    expect(flat(ns.ar).sort()).toEqual(flat(ns.en).sort());
  });
  it('no retired brand name in the new namespace', () => {
    expect(JSON.stringify(ns).toLowerCase()).not.toContain(['kior', 'ex'].join(''));
  });
});
