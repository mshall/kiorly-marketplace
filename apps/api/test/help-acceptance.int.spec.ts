import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createCtx, TestCtx } from './harness';

/**
 * Documentation-driven acceptance (Workstream F). Each Docs/help/scenarios/HELP-*.json is the documented path of one article:
 * authenticate a synthetic user -> follow the documented steps -> verify the outcome. `executable` scenarios run here against the real API and a real database;
 * `skeleton` scenarios list the documented steps and name what blocks a local run (they are counted and reported, never silently passed).
 * An article's testScenarioId must have a scenario file (checked here and by tools/help/check-coverage.mjs).
 */
const DIR = resolve(__dirname, '../../../Docs/help/scenarios');
const ARTICLES = resolve(__dirname, '../../../Docs/help/articles');
interface Step { doc: string; as?: { sub: string; roles: string[] }; request?: { method: 'GET' | 'POST'; path: string; query?: Record<string, string>; body?: unknown }; expect?: { status: number; json?: Array<{ path: string; equals?: unknown; exists?: boolean; nonEmpty?: boolean; empty?: boolean }> } }
interface Scenario { id: string; article: string; status: 'executable' | 'skeleton'; title: string; user: { sub: string; roles: string[] }; blocked?: string; steps: Step[] }
const scenarios: Scenario[] = readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(resolve(DIR, f), 'utf8')) as Scenario);
const pick = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((x, k) => (x == null ? undefined : (x as Record<string, unknown>)[k]), o);

describe('Help acceptance scenarios (documented steps executed against the real API)', () => {
  let c: TestCtx;
  beforeAll(async () => { process.env.CONTROL_CENTER_PROVIDER_360_ENABLED = 'true'; c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  it('every article test scenario id has a scenario file, and every scenario points at an existing article', () => {
    const ids = new Set(scenarios.map((s) => s.id));
    const metas = readdirSync(ARTICLES).map((d) => JSON.parse(readFileSync(resolve(ARTICLES, d, 'meta.json'), 'utf8')) as { articleId: string; testScenarioId: string | null });
    expect(metas.filter((m) => m.testScenarioId && !ids.has(m.testScenarioId)).map((m) => m.articleId)).toEqual([]);
    expect(scenarios.filter((s) => !metas.some((m) => m.articleId === s.article && m.testScenarioId === s.id)).map((s) => s.id)).toEqual([]);
  });

  for (const s of scenarios.filter((x) => x.status === 'executable')) {
    it(`${s.id} ${s.title} (article ${s.article})`, async () => {
      const header = async (u: { sub: string; roles: string[] }) => ({ Authorization: `Bearer ${await c.token({ sub: u.sub, roles: u.roles, claims: { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
      for (const [i, st] of s.steps.entries()) {
        const h = await header(st.as ?? s.user);
        const url = `/api/v1${st.request!.path}`;
        const r = st.request!.method === 'GET' ? await c.http().get(url).query(st.request!.query ?? {}).set(h) : await c.http().post(url).set(h).send(st.request!.body ?? {});
        const label = `${s.id} step ${i + 1}: ${st.doc}`;
        expect([label, r.status]).toEqual([label, st.expect!.status]);
        for (const a of st.expect!.json ?? []) {
          const v = pick(r.body, a.path);
          if ('equals' in a) expect([label, a.path, v]).toEqual([label, a.path, a.equals]);
          if (a.exists) expect([label, a.path, v !== undefined]).toEqual([label, a.path, true]);
          if (a.nonEmpty) expect([label, a.path, Array.isArray(v) && v.length > 0]).toEqual([label, a.path, true]);
          if (a.empty) expect([label, a.path, Array.isArray(v) && v.length === 0]).toEqual([label, a.path, true]);
        }
      }
    });
  }

  it('skeleton scenarios are listed with what blocks them (reported, not hidden)', () => {
    const sk = scenarios.filter((x) => x.status === 'skeleton');
    for (const s of sk) { expect(s.blocked).toBeTruthy(); expect(s.steps.length).toBeGreaterThan(0); }
    // eslint-disable-next-line no-console
    console.log(`help acceptance: ${scenarios.length - sk.length} executed, ${sk.length} skeleton: ${sk.map((s) => s.id).join(', ')}`);
  });
});
