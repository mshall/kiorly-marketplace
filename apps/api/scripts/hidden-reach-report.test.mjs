// node --test scripts/hidden-reach-report.test.mjs   (W783, AH-C2 R2-a). Pure buildReport with synthetic inputs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport } from './hidden-reach-report.mjs';

const classification = { modules: { care: { zone: 'MARKETPLACE' }, prov: { zone: 'PROVIDER' }, common: { zone: 'SHARED' } } };
const ownership = { decisions: { Visit: { owner: 'PROVIDER' } } };
const modelDb = { Visit: 'PROVIDER', Fee: 'PLATFORM', Own: 'MARKETPLACE' };
const run = (files, extra = {}) => buildReport({ files, models: ['Visit', 'Fee', 'Own'], classification, ownership, modelDb, config: { rules: { R2: 'error' } }, ...extra });
// Visit is declared PROVIDER, so a MARKETPLACE reach is an R2 violation
const provider = { rel: 'prov/a.ts', text: 'this.prisma.visit.findMany({});' };

test('an alias read is reported as a hidden violation with its severity; a direct read is not hidden', () => {
  const r = run([provider, { rel: 'care/a.ts', text: 'const p = this.prisma;\np.visit.findMany({});' }]);
  assert.equal(r.counts.hiddenReaches, 1);
  assert.deepEqual(r.hiddenViolations.map((v) => [v.rule, v.severity]), [['R2', 'error']]);
  assert.deepEqual(r.hiddenReaches[0].forms, ['alias']);
  const direct = run([provider, { rel: 'care/a.ts', text: 'this.prisma.visit.findMany({});' }]);
  assert.equal(direct.counts.hiddenReaches, 0); assert.equal(direct.counts.hiddenViolations, 0);
});
test('a baselined violation is not reported again', () => {
  const files = [provider, { rel: 'care/a.ts', text: 'const p = this.prisma;\np.visit.findMany({});' }];
  const key = run(files).hiddenViolations[0].key;
  assert.equal(run(files, { baseline: [key] }).counts.hiddenViolations, 0);
});
test('a model reached only through a hidden form and absent from the wave manifest is listed; classified or owned ones are not', () => {
  const files = [{ rel: 'care/a.ts', text: 'const t = tx as Tx;\nt.fee.create({});\nt.own.create({});' }];
  assert.deepEqual(run(files).unclassifiedReachedModels, ['Fee']);
  assert.deepEqual(run(files, { manifestModels: ['Fee'] }).unclassifiedReachedModels, []);
});
test('a PROVIDER-zone file and a model also reached directly by Marketplace code are not listed', () => {
  assert.deepEqual(run([{ rel: 'prov/a.ts', text: 'const p = this.prisma;\np.fee.create({});' }]).unclassifiedReachedModels, []);
  assert.deepEqual(run([{ rel: 'care/a.ts', text: 'this.prisma.fee.create({});' }, { rel: 'care/b.ts', text: 'const p = this.prisma;\np.fee.create({});' }]).unclassifiedReachedModels, []);
});
test('root files are skipped and nothing is reported on clean code', () => {
  const r = run([{ rel: 'main.ts', text: 'const p = this.prisma;\np.visit.findMany({});' }, { rel: 'care/a.ts', text: 'export const x = 1;' }]);
  assert.deepEqual(r.counts, { directReaches: 0, hiddenReaches: 0, hiddenViolations: 0, hiddenViolationsError: 0, unclassifiedReachedModels: 0 });
});
