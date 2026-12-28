import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * AH-C2 Assistant cluster note (Clinic `_docs/separation/AH_C2_ASSISTANT_CLUSTER_MARKETPLACE_DESIGN_2026-12-28.md`) section 8, T1 and T2, as green regression guards
 * (coordinator ruling Q-068 option A, folded into Q-090). The note names `boundaries/assistant-cluster-placement.unit.spec.ts`; it lives under `src/` because the unit
 * project only runs `src/**\/*.unit.spec.ts`. Static: committed boundary files and the schema, no database.
 *  T1: the 7 Assistant* models are MARKETPLACE (zone MARKETPLACE, basis declared) in `table-database-map.json` and `generated/model-databases.json`.
 *  T2: the cluster is FK-closed: every relation that touches an Assistant* model stays inside the cluster and inside one database; a placement that moves only
 *      `AssistantEscalation` is reported as a cross-database relation by the same function `data-split check` uses.
 */
const API = path.resolve(__dirname, '..');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const load = async (f: string): Promise<Any> => import(pathToFileURL(path.join(API, 'scripts', f)).href);
const boundary = (f: string) => JSON.parse(readFileSync(path.join(API, 'boundaries', f), 'utf8'));

export const ASSISTANT_CLUSTER = ['AssistantConfirmation', 'AssistantCostDimDaily', 'AssistantEscalation', 'AssistantLink', 'AssistantSession', 'AssistantToolCall', 'AssistantTurn'] as const;
const IN_CLUSTER = new Set<string>(ASSISTANT_CLUSTER);
const each = <T>(v: (n: string) => T) => Object.fromEntries(ASSISTANT_CLUSTER.map((n) => [n, v(n)]));

describe('T1 assistant-cluster-placement: the 7 Assistant* models are owned by MARKETPLACE', () => {
  it('table-database-map.json: db MARKETPLACE, zone MARKETPLACE, basis declared for each of the 7', () => {
    const map = boundary('table-database-map.json').models as Record<string, unknown>;
    expect(each((n) => map[n])).toEqual(each(() => ({ db: 'MARKETPLACE', zone: 'MARKETPLACE', basis: 'declared' })));
  });

  it('generated/model-databases.json: MARKETPLACE for each of the 7', () => {
    const dbs = boundary('generated/model-databases.json') as Record<string, string>;
    expect(each((n) => dbs[n])).toEqual(each(() => 'MARKETPLACE'));
  });

  it('table-ownership.json declares each of the 7 MARKETPLACE (the source of basis declared)', () => {
    const decisions = boundary('table-ownership.json').decisions as Record<string, { owner?: string }>;
    expect(each((n) => decisions[n]?.owner)).toEqual(each(() => 'MARKETPLACE'));
  });
});

describe('T2 assistant-cluster-placement: the cluster is FK-closed and sits in one database', () => {
  it('every relation touching an Assistant* model stays inside the cluster (4 FKs and their back-relations), and the live placement has no cross-database relation on it', async () => {
    const lib = await load('data-split-lib.mjs');
    const schema = lib.loadSchema();
    for (const n of ASSISTANT_CLUSTER) expect({ n, inSchema: schema.byName.has(n) }).toEqual({ n, inSchema: true });
    const rels: Array<{ from: string; field: string; to: string; fk: boolean }> = [];
    for (const b of schema.models) for (const f of lib.parseFields(b)) {
      if (!schema.byName.has(f.type) || !(IN_CLUSTER.has(b.name) || IN_CLUSTER.has(f.type))) continue;
      rels.push({ from: b.name, field: f.name, to: f.type, fk: !!f.relation?.fields.length });
    }
    expect(rels.filter((r) => !(IN_CLUSTER.has(r.from) && IN_CLUSTER.has(r.to)))).toEqual([]);
    expect(rels.filter((r) => r.fk).map((r) => `${r.from}.${r.field}->${r.to}`).sort()).toEqual([
      'AssistantConfirmation.session->AssistantSession', 'AssistantEscalation.session->AssistantSession', 'AssistantToolCall.turn->AssistantTurn', 'AssistantTurn.session->AssistantSession',
    ]);
    const p = lib.buildPlacement();
    expect(lib.crossDbRelations(schema, p.models, p.kernel).filter((r: Any) => IN_CLUSTER.has(r.model) || IN_CLUSTER.has(r.target))).toEqual([]);
  });

  it('negative fixture: moving only AssistantEscalation (the rest on PLATFORM) is a cross-database foreign key, so the whole-cluster rule is enforced', async () => {
    const lib = await load('data-split-lib.mjs');
    const schema = lib.loadSchema();
    const p = lib.buildPlacement();
    const models = { ...p.models };
    for (const n of ASSISTANT_CLUSTER) models[n] = { ...models[n], db: n === 'AssistantEscalation' ? 'MARKETPLACE' : 'PLATFORM' };
    const hits = lib.crossDbRelations(schema, models, p.kernel).filter((r: Any) => IN_CLUSTER.has(r.model) || IN_CLUSTER.has(r.target));
    expect(hits).toContainEqual(expect.objectContaining({ model: 'AssistantEscalation', target: 'AssistantSession', from: 'MARKETPLACE', to: 'PLATFORM', fk: true }));
    expect(hits.every((r: Any) => r.model === 'AssistantEscalation' || r.target === 'AssistantEscalation')).toBe(true);
  });
});
