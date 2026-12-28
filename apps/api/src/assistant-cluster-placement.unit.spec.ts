import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * AH-C2 Assistant cluster note (Clinic `_docs/separation/AH_C2_ASSISTANT_CLUSTER_MARKETPLACE_DESIGN_2026-12-28.md`) section 8, T1 and T2, as green regression guards
 * (coordinator ruling Q-068 option A, folded into Q-090). The note names `boundaries/assistant-cluster-placement.unit.spec.ts`; it lives under `src/` because the unit
 * project only runs `src/**\/*.unit.spec.ts`. Static reads of committed files only (no database, no module loading).
 *  T1: the 7 Assistant* models are MARKETPLACE (zone MARKETPLACE, basis declared) in `table-database-map.json` and `generated/model-databases.json`.
 *  T2: the cluster is FK-closed: every relation that touches an Assistant* model stays inside the cluster and inside one database; a placement that moves only
 *      `AssistantEscalation` is a cross-database relation. The repository-wide rule is `data-split.mjs check` (D2) in `npm run lint`.
 */
const API = path.resolve(__dirname, '..');
const boundary = (f: string) => JSON.parse(readFileSync(path.join(API, 'boundaries', f), 'utf8'));

export const ASSISTANT_CLUSTER = ['AssistantConfirmation', 'AssistantCostDimDaily', 'AssistantEscalation', 'AssistantLink', 'AssistantSession', 'AssistantToolCall', 'AssistantTurn'] as const;
const IN_CLUSTER = new Set<string>(ASSISTANT_CLUSTER);
const each = <T>(v: (n: string) => T) => Object.fromEntries(ASSISTANT_CLUSTER.map((n) => [n, v(n)]));

type Relation = { model: string; field: string; target: string; fk: boolean };

/** Relation fields of schema.prisma (a field whose type is another model); fk when it carries `@relation(fields: [...])`. */
function schemaRelations(text: string): { models: Set<string>; relations: Relation[] } {
  const blocks = [...text.matchAll(/^model\s+(\w+)\s*\{\n([\s\S]*?)^\}/gm)].map((m) => ({ name: m[1], body: m[2] }));
  const models = new Set(blocks.map((b) => b.name));
  const relations: Relation[] = [];
  for (const b of blocks) for (const line of b.body.split('\n')) {
    const m = line.trim().match(/^(\w+)\s+(\w+)(\[\])?\??(\s.*)?$/);
    if (m && models.has(m[2])) relations.push({ model: b.name, field: m[1], target: m[2], fk: /@relation\([^)]*fields:\s*\[/.test(m[4] ?? '') });
  }
  return { models, relations };
}

/** Relations whose two ends sit in different databases (replicated-kernel `ALL` tables exist in every database). */
const crossDb = (relations: Relation[], dbOf: Record<string, string>) => relations.filter((r) => dbOf[r.model] !== 'ALL' && dbOf[r.target] !== 'ALL' && dbOf[r.model] !== dbOf[r.target]);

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
  const schema = schemaRelations(readFileSync(path.join(API, 'prisma', 'schema.prisma'), 'utf8'));
  const touching = schema.relations.filter((r) => IN_CLUSTER.has(r.model) || IN_CLUSTER.has(r.target));
  const placed = boundary('generated/model-databases.json') as Record<string, string>;

  it('every relation touching an Assistant* model stays inside the cluster: exactly the 4 FKs and their back-relations', () => {
    expect(ASSISTANT_CLUSTER.filter((n) => !schema.models.has(n))).toEqual([]);
    expect(touching.filter((r) => !(IN_CLUSTER.has(r.model) && IN_CLUSTER.has(r.target)))).toEqual([]);
    expect(touching.filter((r) => r.fk).map((r) => `${r.model}.${r.field}->${r.target}`).sort()).toEqual([
      'AssistantConfirmation.session->AssistantSession', 'AssistantEscalation.session->AssistantSession', 'AssistantToolCall.turn->AssistantTurn', 'AssistantTurn.session->AssistantSession',
    ]);
    expect(touching.filter((r) => !r.fk).map((r) => r.target).sort()).toEqual(['AssistantConfirmation', 'AssistantEscalation', 'AssistantToolCall', 'AssistantTurn']);
  });

  it('the committed placement puts no relation of the cluster across databases', () => {
    expect(crossDb(touching, placed)).toEqual([]);
  });

  it('negative fixture: moving only AssistantEscalation (the rest on PLATFORM) is a cross-database foreign key, so the whole-cluster rule is enforced', () => {
    const fixture = { ...placed, ...each((n) => (n === 'AssistantEscalation' ? 'MARKETPLACE' : 'PLATFORM')) };
    const hits = crossDb(touching, fixture);
    expect(hits).toContainEqual({ model: 'AssistantEscalation', field: 'session', target: 'AssistantSession', fk: true });
    expect(hits.every((r) => r.model === 'AssistantEscalation' || r.target === 'AssistantEscalation')).toBe(true);
  });
});
