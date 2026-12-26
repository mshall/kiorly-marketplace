import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MARKETPLACE_OWNED_ACCESS_OPS, MARKETPLACE_OWNED_DELEGATES } from '@kiorly/platform/common/ports/owner-reads.port';

/**
 * W542 (25 Dec 2026), D09 wave 6, P5 gate G3 (zero readers, writers and consumers), Marketplace side. Companion of the W471 register
 * (`vertical-booking-boundary-register.unit.spec.ts`), which only sweeps non-spec files under `apps/api/src`. This one sweeps the WHOLE repository
 * (every source, spec, e2e, script, registry and schema file outside immutable migration history and docs) for the vertical-booking table name in its
 * three spellings (Prisma delegate, model or table, snake case), and pins the exact set of known sites per file.
 *
 * SHRINK ONLY: a new file, a higher count, or a row that is no longer true fails. There is no exemption list and nothing is excluded from the sweep except
 * the immutable migration history and docs; the guard files themselves are swept like every other file (this file builds the name from parts, so it holds none).
 * The only permitted form of a read is the owner port (`zoneReads.of(<name>)`), which the sweep does not count.
 *
 * Every row below is either removed by the reviewed P5a flip PR (schema, registers, test seeds: they need the model to exist, so they leave WITH the model)
 * or is a guard that must name what it guards. Nothing here is a runtime reader or writer: the marketplace has zero direct code access today.
 */
const ROOT = path.resolve(__dirname, '..', '..', '..');
const NAME = ['Vertical', 'Booking'].join(''); // the table and model name; built from parts so this file is not itself a site
const SPELLINGS = [NAME, NAME[0].toLowerCase() + NAME.slice(1), ['vertical', 'booking'].join('_')];
const TOKEN = new RegExp(`(?<![A-Za-z0-9_])(${SPELLINGS.join('|')})(?![A-Za-z0-9_])`, 'g');
export const PORT_FORM = new RegExp(`\\.of\\(\\s*'${NAME}'\\s*\\)`, 'g');
const SOURCE = /\.(ts|tsx|js|mjs|cjs|json|sql|yml|yaml|prisma|sh)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'gen', 'vendor', '.state', 'coverage', 'build', '.next', '.turbo', 'Docs']);

export type Kind = 'schema' | 'registry' | 'test' | 'e2e-seed' | 'guard';
export interface Row { count: number; kind: Kind; leaves: string }
/** Exact table-name tokens per file (owner-port form not counted). `leaves` says where the row goes away. */
export const KNOWN_REFERENCES: Readonly<Record<string, Row>> = {
  'apps/api/boundaries/data-split.json': { count: 1, kind: 'registry', leaves: 'P5b (the permanent drop): the retired-table declaration (rule D7b) because the immutable legacy history still creates the table; it leaves with the drop PR, never earlier' },
  'apps/api/src/care-hub/care-visits.unit.spec.ts': { count: 3, kind: 'test', leaves: 'stays: stand-in for the owner port in the calendar unit test (names the port key, not a local read); recount only' },
  'apps/api/test/care-hub-vertical-read.int.spec.ts': { count: 2, kind: 'test', leaves: 'stays: names the owner-port key and the in-memory owner double (P5: no local model to seed any more); recount only' },
  'apps/api/test/flag-off.contract.cases.ts': { count: 1, kind: 'test', leaves: 'comment only; goes when the P4 switch note is retired after P5' },
  'apps/web/e2e/reliability/stack.mjs': { count: 3, kind: 'e2e-seed', leaves: 'raw SQL seed of the single-database reliability e2e stack (the stack applies the IMMUTABLE legacy history, which still creates the table); moves to the owner database seed when the stack splits' },
  'apps/api/src/vertical-booking-boundary-register.unit.spec.ts': { count: 21, kind: 'guard', leaves: 'W471 guard: must name what it guards; shrinks with the flip (placement assertions change to PROVIDER)' },
};
/** Platform ownership lists (backend-components, pin in libs.lock.json) that still name the delegate under a MARKETPLACE token. They shrank to none with the backend-components contract release (0.34.0). */
export const KNOWN_PLATFORM_LIST_ENTRIES: readonly string[] = []; // P5: platform 0.34.0 removed both entries (contract step); the guard now fails if either comes back

function isHistory(rel: string): boolean {
  return /(^|\/)prisma\/(split\/[^/]+\/)?migrations(\/|$)/.test(rel) || /(^|\/)prisma\/generated(\/|$)/.test(rel);
}

export function sweep(root: string): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !isHistory(rel)) walk(p); continue; }
      if (!SOURCE.test(e.name) || isHistory(rel)) continue;
      const text = fs.readFileSync(p, 'utf8');
      const n = (text.match(TOKEN) ?? []).length - (text.match(PORT_FORM) ?? []).length;
      if (n > 0) out[rel] = n;
    }
  };
  walk(root);
  return out;
}

export function diff(found: Record<string, number>, known: Readonly<Record<string, { count: number }>>) {
  const newFiles = Object.keys(found).filter((f) => !(f in known)).sort();
  const grown = Object.keys(found).filter((f) => f in known && found[f] > known[f].count).sort();
  const shrunk = Object.keys(known).filter((f) => (found[f] ?? 0) < known[f].count).sort(); // stale or lower: lower the row (shrink only)
  return { newFiles, grown, shrunk };
}

describe('W542 vertical booking reference register, whole repository (shrink only, P5 gate G3 Marketplace side)', () => {
  it('every table-name token in the repository is a known row with the exact count: no new file, no growth, no stale row', () => {
    expect(diff(sweep(ROOT), KNOWN_REFERENCES)).toEqual({ newFiles: [], grown: [], shrunk: [] });
  });

  it('the live code has no direct access: every known row is a schema, registry, test, e2e seed or guard file, none is runtime source', () => {
    for (const [f, row] of Object.entries(KNOWN_REFERENCES)) {
      expect(f).toMatch(/(^apps\/api\/(prisma|boundaries|test|test-two-service)\/|\.(unit|int|e2e)\.spec\.ts$|^apps\/web\/e2e\/)/);
      expect(row.count).toBeGreaterThan(0);
      expect(row.leaves.length).toBeGreaterThan(10);
    }
  });

  it('the only runtime read of the table is the owner port, in the registered care-hub reader', () => {
    const src = path.join(ROOT, 'apps', 'api', 'src');
    const readers: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (!(e.name === 'generated' && path.basename(d) === 'prisma')) walk(p); } else if (/\.ts$/.test(e.name) && !/\.spec\.ts$/.test(e.name) && new RegExp(PORT_FORM.source).test(fs.readFileSync(p, 'utf8'))) readers.push(path.relative(src, p).split(path.sep).join('/'));
      }
    };
    walk(src);
    expect(readers).toEqual(['care-hub/care-visits.ts']);
  });

  it('the list-driven binding names no table itself and the platform lists that still carry the delegate are exactly the known ones (shrinks with the contract release)', () => {
    const binding = fs.readFileSync(path.join(ROOT, 'apps', 'api', 'src', 'growth', 'marketplace-reads.providers.ts'), 'utf8');
    expect(binding.match(TOKEN) ?? []).toEqual([]);
    expect(binding).toContain('MARKETPLACE_OWNED_DELEGATES');
    expect(binding).toContain('MARKETPLACE_OWNED_ACCESS_OPS');
    const delegate = SPELLINGS[1];
    const carrying = [
      (MARKETPLACE_OWNED_ACCESS_OPS as Record<string, unknown>)[delegate] !== undefined ? 'MARKETPLACE_OWNED_ACCESS_OPS' : null,
      (MARKETPLACE_OWNED_DELEGATES as readonly string[]).includes(delegate) ? 'MARKETPLACE_OWNED_DELEGATES' : null,
    ].filter((x): x is string => x !== null).sort();
    expect(carrying).toEqual([...KNOWN_PLATFORM_LIST_ENTRIES].sort());
  });

  describe('the sweep can fail (planted sites in a scratch tree)', () => {
    let tmp: string;
    const put = (rel: string, text: string) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
    const d = SPELLINGS[1];
    beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w542-')); });
    afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

    it('catches the delegate, the quoted table in SQL, snake case, in source, spec, e2e and json files', () => {
      put('apps/api/src/a.ts', `this.prisma.${d}.findMany();`);
      put('apps/api/src/b.unit.spec.ts', `await c.prisma.${d}.create({});`);
      put('apps/web/e2e/x.mjs', `await sql('DELETE FROM "${NAME}"');`);
      put('apps/api/boundaries/m.json', `{ "${NAME}": "MARKETPLACE" }`);
      put('scripts/y.sh', `psql -c "select 1 from ${SPELLINGS[2]}"`);
      expect(Object.keys(sweep(tmp)).sort()).toEqual(['apps/api/boundaries/m.json', 'apps/api/src/a.ts', 'apps/api/src/b.unit.spec.ts', 'apps/web/e2e/x.mjs', 'scripts/y.sh']);
    });

    it('does not count the owner-port form, derived identifiers, events, migration history or docs', () => {
      put('apps/api/src/ok.ts', `this.zoneReads.of('${NAME}').findMany({});`);
      put('apps/api/src/derived.ts', `const x = firstVerticalBookingAt; const y = verticalBookingsInWindow; const z = '${NAME}Held';`);
      put('apps/api/prisma/migrations/1/migration.sql', `CREATE TABLE "${NAME}" ();`);
      put('apps/api/prisma/split/marketplace/migrations/2/migration.sql', `DROP TABLE "${NAME}";`);
      put('Docs/a.ts', `p.${d}`);
      put('apps/api/src/prisma/generated/c.ts', `export type ${NAME} = 1;`);
      expect(sweep(tmp)).toEqual({});
    });

    it('a new file, a higher count and a lower count are all reported', () => {
      const known = { 'apps/a.ts': { count: 2 }, 'apps/gone.ts': { count: 1 } };
      expect(diff({ 'apps/a.ts': 3, 'apps/new.ts': 1 }, known)).toEqual({ newFiles: ['apps/new.ts'], grown: ['apps/a.ts'], shrunk: ['apps/gone.ts'] });
      expect(diff({ 'apps/a.ts': 1, 'apps/gone.ts': 1 }, known)).toEqual({ newFiles: [], grown: [], shrunk: ['apps/a.ts'] });
      expect(diff({ 'apps/a.ts': 2, 'apps/gone.ts': 1 }, known)).toEqual({ newFiles: [], grown: [], shrunk: [] });
    });
  });
});
