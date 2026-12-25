import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * W428 (25 Dec 2026): the STRICT form of rule R4 (a SHARED module touches a table that `boundaries/generated/model-databases.json` assigns to one zone).
 * The marketplace's own R4 (module-dependency-map.mjs, infers an owner from who touches a table) is 0; the workspace scanner `boundary-r1-r6.mjs` run with
 * `--ownership model-databases.json` is stricter and counts 7 (MEASURED 25 Dec 2026, marketplace main 8b64e371, platform 0.12.0; 1 after W433 on platform 0.15.x; 0 once the pin reaches 0.16.0, which carries the provider access port). This spec is the SHRINK-ONLY debt
 * register for those 7 (1 left): a new strict R4 site fails (fix it through the owner port, never add a row without a reviewed refactor plan), and a row that is no longer true
 * fails until it is deleted. It is not an exemption: nothing here is excluded from R1-R6 or from the scanners.
 *
 *  - `address` (CLOSED by the pin move to platform 0.21.0 in the W517 P1 release, W526, which carries the 0.16.0 provider access port; the row is deleted and must not come back). Former finding: the shared address library writes the PROVIDER-owned BookingVisitAddress through the raw Prisma service, while PatientAddress already goes through
 *    PROVIDER_OWNED_ACCESS. Refactor: add `bookingVisitAddress` to PROVIDER_OWNED_ACCESS_OPS with its owner-port catalogue and handler (backend-components), then route the five calls.
 *  - `ops` (6, CLOSED by W433, 25 Dec 2026): the marketplace-only growth features (activity policy, provider follow-up) moved from the SHARED ops package module into the MARKETPLACE
 *    module `growth-ops` (platform 0.15.0); the customer-success fingerprint reads GrowthActivityPolicyVersion through ZoneReads. The register is now 1 row and the rows must not come back.
 */
const API = path.resolve(__dirname, '..');
const load = async (f: string) => import(pathToFileURL(path.join(API, 'scripts', f)).href);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export const KNOWN_STRICT_R4: readonly string[] = [];

async function strictR4(): Promise<string[]> {
  const { scan, loadJson, makeZoneOf } = (await load('module-dependency-map.mjs')) as Any;
  const sc = scan();
  const zoneOf = makeZoneOf(loadJson('classification.json'));
  const databases = loadJson('generated/model-databases.json') as Record<string, string>;
  const decisions = (loadJson('table-ownership.json')?.decisions ?? {}) as Record<string, { owner?: string }>;
  const zoneOwner = (model: string): string => {
    const v = decisions[model]?.owner ?? databases[model];
    return v === 'MARKETPLACE' || v === 'PROVIDER' ? v : 'SHARED';
  };
  expect(Object.keys(databases).length).toBeGreaterThan(100); // fail closed on an empty ownership map
  expect(sc.access.length).toBeGreaterThan(500); // and on an empty scan
  const out = new Set<string>();
  for (const a of sc.access as Array<{ module: string; file: string; model: string }>) {
    if (zoneOf(a.module) === 'SHARED' && zoneOwner(a.model) !== 'SHARED') out.add(`${a.file}|${a.model}`);
  }
  return [...out].sort();
}

describe('W428 strict R4 debt register (shrink only)', () => {
  it('no new SHARED file touches a zone-owned table, and every register row is still true', async () => {
    const found = await strictR4();
    const known = [...KNOWN_STRICT_R4].sort();
    expect({ newSites: found.filter((x) => !known.includes(x)) }).toEqual({ newSites: [] });
    expect({ staleRows: known.filter((x) => !found.includes(x)) }).toEqual({ staleRows: [] });
  });

  it('the register is duplicate free', () => {
    expect(new Set(KNOWN_STRICT_R4).size).toBe(KNOWN_STRICT_R4.length);
  });

  it('the six ops rows closed by W433 are not in the register and the Growth tables are touched only by growth-ops (and the shared reads through ZoneReads)', async () => {
    expect(KNOWN_STRICT_R4.filter((r) => r.startsWith('ops/'))).toEqual([]);
    const found = await strictR4();
    expect(found.filter((x) => /Growth(ActivityPolicyVersion|ProviderFollowUp)/.test(x))).toEqual([]);
  });
});
