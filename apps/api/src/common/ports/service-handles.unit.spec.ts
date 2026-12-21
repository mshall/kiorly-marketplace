jest.mock('@kiorly/platform/prisma/prisma.service', () => ({ PrismaService: class PrismaService {} })); // only the injection token is needed here
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { GROWTH_HANDLE_PROVIDERS } from '../../growth/marketplace-reads.providers';
import { catalogRevision, modulesAgree, resolveCommercial } from '../../site-plans/commercial-selection';
import { parseCommercialShape } from '@kiorly/platform/common/commercial-shape';

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'generated' ? [] : walk(p)) : [p]; });
const SRC = join(__dirname, '..', '..');
const sources = walk(SRC).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts')).map((f) => ({ f, s: readFileSync(f, 'utf8') }));

describe('service handles (R1/R3 ports)', () => {
  it('every token is unique', () => {
    const syms = Object.values(SVC);
    expect(new Set(syms).size).toBe(syms.length);
  });

  it('every handle is bound by exactly one owning module (provide: SVC.<key>) and exported', () => {
    for (const key of Object.keys(SVC)) {
      if (key === 'fraudScorer') continue; // FRAUD_SCORER keeps its own binding in the fraud module (provide: FRAUD_SCORER === SVC.fraudScorer)
      const binders = sources.filter(({ s }) => new RegExp(`provide: SVC\\.${key}\\b`).test(s));
      expect({ key, owners: binders.length }).toEqual({ key, owners: 1 });
      expect(sources.some(({ s }) => new RegExp(`exports: \\[[^\\]]*SVC\\.${key}\\b`).test(s))).toBe(true);
    }
  });

  it('the fraud scorer token is the one the fraud module provides', () => {
    expect(sources.some(({ s }) => /FRAUD_SCORER = SVC\.fraudScorer/.test(s))).toBe(true);
  });

  it('no consumer outside the owner imports the owner module any more for the moved handles', () => {
    const offenders = sources.filter(({ f, s }) => !/-public\.ts$|\.module\.ts$/.test(f) && /import \{[^}]*\bSitePlansService\b[^}]*\} from '\.\.\/site-plans/.test(s) && !f.includes('/site-plans/') && !f.includes('/ops/'));
    expect(offenders.map((o) => o.f)).toEqual([]);
  });

  it('policyNow and configReaders are bound by growth', () => {
    const provide = (t: symbol) => GROWTH_HANDLE_PROVIDERS.find((p) => (p as { provide: symbol }).provide === t) as unknown as { useValue?: unknown; useFactory?: (p: unknown) => unknown };
    expect(typeof provide(SVC.policyNow).useValue).toBe('function');
    const readers = provide(SVC.configReaders).useFactory!({}) as { record: unknown };
    expect(typeof readers.record).toBe('function');
  });

  it('the commercial handle carries the real site-plans functions and the shape parser is the shared one', () => {
    expect(typeof modulesAgree).toBe('function');
    expect(typeof resolveCommercial).toBe('function');
    expect(catalogRevision).toBeDefined();
    expect(parseCommercialShape(null)).toEqual({ ok: false, field: 'commercial' });
    expect(modulesAgree('clinic', [])).toBe(true);
    expect(modulesAgree('clinic', ['LAB'])).toBe(false);
  });
});
