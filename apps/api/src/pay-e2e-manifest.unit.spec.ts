import * as fs from 'node:fs';
import * as path from 'node:path';
import { PAY_E2E_PENDING, PAY_E2E_PENDING_CEILING } from '../test/pay-e2e-pending';
import { GapError, isBehaviourFailure } from '../test/pay-e2e-helpers-pure';

/**
 * W108 guard for the Pay end-to-end suites (runs in the unit job, prints the PAY_E2E_PENDING list in the CI log):
 *  - the pending list never grows past its ceiling (it only shrinks), every pending id is a real case, and every case has exactly one matrix row whose status agrees with the manifest;
 *  - every directive bullet E01 to E15 has at least one case;
 *  - a pending case cannot hide a broken test: only behaviour failures count as red-as-expected.
 */
const API = path.resolve(__dirname, '..');
const SPECS = ['pay-lifecycle', 'pay-claim', 'pay-failure-injection'].map((n) => path.join(API, 'test-two-service', `${n}.int.spec.ts`));
const MATRIX = path.resolve(API, '../../Docs/PAY_E2E_MATRIX.md');
const cases = new Map<string, string>(); // id -> spec file
for (const f of SPECS) for (const m of fs.readFileSync(f, 'utf8').matchAll(/payCase\('(E\d+[a-z]?)'/g)) { if (cases.has(m[1]!)) throw new Error(`duplicate case id ${m[1]}`); cases.set(m[1]!, path.basename(f)); }
const rows = new Map<string, { spec: string; status: string }>();
for (const line of fs.readFileSync(MATRIX, 'utf8').split('\n')) { const c = line.split('|').map((x) => x.trim()); if (/^E\d+[a-z]?$/.test(c[1] ?? '')) rows.set(c[1]!, { spec: c[3] ?? '', status: (c[4] ?? '').split(/\s/)[0]!.replace(/\*/g, '') }); }

describe('Pay E2E manifest (PAY_E2E_PENDING)', () => {
  it('prints the pending list (it must shrink)', () => {
    const ids = Object.keys(PAY_E2E_PENDING);
    console.log(`PAY_E2E_PENDING ${ids.length}/${PAY_E2E_PENDING_CEILING} (ceiling) of ${cases.size} cases:\n${ids.map((i) => `  ${i} [${PAY_E2E_PENDING[i]!.owner}] unblocked by: ${PAY_E2E_PENDING[i]!.unblockedBy}`).join('\n')}`);
    expect(ids.length).toBeLessThanOrEqual(PAY_E2E_PENDING_CEILING);
  });
  it('every pending id is a real case and every case has a matrix row with the matching status and spec', () => {
    for (const id of Object.keys(PAY_E2E_PENDING)) expect(cases.has(id)).toBe(true);
    for (const [id, spec] of cases) {
      const row = rows.get(id);
      expect(row).toBeDefined();
      expect(row!.spec).toContain(spec);
      expect(row!.status).toBe(id in PAY_E2E_PENDING ? 'RED-EXPECTED' : 'GREEN');
    }
    for (const id of rows.keys()) expect(cases.has(id)).toBe(true);
  });
  it('every directive bullet E01 to E15 is covered by at least one case', () => {
    const covered = new Set([...cases.keys()].map((i) => Number(/^E(\d+)/.exec(i)![1])));
    expect([...Array(15).keys()].map((i) => i + 1).filter((n) => !covered.has(n))).toEqual([]);
  });
  it('only behaviour failures count as red-as-expected; a broken test or environment never does', () => {
    expect(isBehaviourFailure(new GapError('x'))).toBe(true);
    expect(isBehaviourFailure(Object.assign(new Error('x'), { matcherResult: {} }))).toBe(true);
    expect(isBehaviourFailure(new Error('expected 200 "OK", got 500 "Internal Server Error"'))).toBe(true);
    for (const e of [new TypeError('x is not a function'), new Error('connect ECONNREFUSED 127.0.0.1:4021'), new Error('Unknown argument `foo`')]) expect(isBehaviourFailure(e)).toBe(false);
  });
});
