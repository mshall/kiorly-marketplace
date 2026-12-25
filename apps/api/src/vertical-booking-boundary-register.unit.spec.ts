import fs from 'node:fs';
import path from 'node:path';

/**
 * W471 (25 Dec 2026), D09 wave 6 (docs: workspace `_docs/service-separation/VERTICAL_BOOKING_MOVE_PLAN_2026-12-25.md`, step P0).
 * `VerticalBooking` is moving to the PROVIDER zone (expand then contract). The only writer is the provider; the marketplace side has exactly ONE touch today:
 * the healthcare calendar in `care-hub/care-hub.service.ts` (a direct read, MEASURED 25 Dec 2026, marketplace main 3fad58d5). This is the SHRINK-ONLY register of that
 * set: a new marketplace site that reads or writes the table fails (use `ZoneReads.of('VerticalBooking')`, the provider-owned read port), and a row that is no longer
 * true fails until deleted. The placement assertion records the pre-move state: step P2 of the plan flips it to PROVIDER in the same PR that changes the ownership maps.
 * It is not an exemption: nothing here is excluded from R1-R6 or from the scanners.
 */
const API = path.resolve(__dirname, '..');
const SRC = path.join(API, 'src');

/**
 * Marketplace files that may mention the model. This is a plain text sweep on purpose: the module-dependency-map access scanner only sees `this.prisma.<model>` and is
 * BLIND to the alias form `const p = this.prisma; p.verticalBooking` that care-hub uses (MEASURED: it lists 0 VerticalBooking accesses while the file reads it), so the
 * scanner cannot be the register for this model.
 */
export const KNOWN_VERTICAL_BOOKING_TEXT_FILES: readonly string[] = [
  'care-hub/care-hub.service.ts',
  // W433 (coordinator decision, option 2): field-name-only file, no table, no Prisma, no SQL. It reads the package-defined CsOrgFacts fields
  // `firstVerticalBookingAt` and `verticalBookingsInWindow`, which the text sweep matches by substring. Moved from the shared ops package with the Growth follow-up family.
  'growth-ops/provider-followup-facts.ts',
];
/** Placement recorded before the move (plan step P2 changes this to PROVIDER together with the maps). */
export const PRE_MOVE_PLACEMENT = 'MARKETPLACE';

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    // `src/prisma/generated` is the gitignored Prisma client that exists after `prisma generate` (CI, a bootstrapped checkout); it is not source
    if (e.isDirectory()) { if (!(e.name === 'generated' && path.basename(dir) === 'prisma')) walk(p, out); }
    else if (e.name.endsWith('.ts') && !/\.spec\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

export function textSites(root: string): string[] {
  return walk(root)
    // word boundaries: the MODEL name only, not a field such as `firstVerticalBookingAt` (the moved growth-ops follow-up facts, W433, read that provider fact column and never the model)
    .filter((f) => /\b(verticalBooking|VerticalBooking|vertical_booking)\b/.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(root, f).split(path.sep).join('/'))
    .sort();
}

describe('W471 VerticalBooking boundary register (shrink only)', () => {
  it('no marketplace source file outside the known one mentions the model, and the known row is still true (raw SQL and aliases included)', () => {
    const found = textSites(SRC);
    const known = [...KNOWN_VERTICAL_BOOKING_TEXT_FILES].sort();
    expect({ newFiles: found.filter((x) => !known.includes(x)) }).toEqual({ newFiles: [] });
    expect({ staleRows: known.filter((x) => !found.includes(x)) }).toEqual({ staleRows: [] });
  });

  it('the text sweep itself finds a planted site (the check can fail)', () => {
    const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'w471-'));
    try {
      fs.mkdirSync(path.join(tmp, 'x'));
      fs.writeFileSync(path.join(tmp, 'x', 'a.ts'), 'export const q = `SELECT 1 FROM "VerticalBooking"`;');
      fs.writeFileSync(path.join(tmp, 'x', 'b.spec.ts'), 'p.verticalBooking.findMany()');
      fs.mkdirSync(path.join(tmp, 'prisma', 'generated'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'prisma', 'generated', 'client.ts'), 'export type VerticalBooking = unknown;');
      expect(textSites(tmp)).toEqual(['x/a.ts']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('the pre-move placement is recorded: databases map, decisions file and database map agree', () => {
    const rd = (f: string) => JSON.parse(fs.readFileSync(path.join(API, 'boundaries', f), 'utf8'));
    expect(rd('generated/model-databases.json').VerticalBooking).toBe(PRE_MOVE_PLACEMENT);
    expect(rd('table-ownership.json').decisions.VerticalBooking.owner).toBe(PRE_MOVE_PLACEMENT);
    expect(rd('table-database-map.json').models.VerticalBooking.db).toBe(PRE_MOVE_PLACEMENT);
  });

  it('the siblings that already moved stay provider-owned', () => {
    const maps = JSON.parse(fs.readFileSync(path.join(API, 'boundaries', 'generated', 'model-databases.json'), 'utf8'));
    expect(maps.VerticalFormReceipt).toBe('PROVIDER');
    expect(maps.VerticalPlanAcceptance).toBe('PROVIDER');
  });

  it('the register is duplicate free', () => {
    expect(new Set(KNOWN_VERTICAL_BOOKING_TEXT_FILES).size).toBe(KNOWN_VERTICAL_BOOKING_TEXT_FILES.length);
  });
});
