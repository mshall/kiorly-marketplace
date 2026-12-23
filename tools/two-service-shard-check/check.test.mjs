import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkWorkflow, checkPartition } from "./check.mjs";

const ci = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const ten = Array.from({ length: 10 }, (_, i) => i + 1).join(", ");

test("real ci.yml has exactly 10 two-service shards", () => assert.deepEqual(checkWorkflow(ci), []));
test("matrix of 9 or 11 fails", () => {
  assert.ok(checkWorkflow(ci.replace(`matrix:\n        shard: [${ten}]`, "matrix:\n        shard: [1, 2, 3, 4, 5, 6, 7, 8, 9]")).length > 0);
  assert.ok(checkWorkflow(ci.replace(`matrix:\n        shard: [${ten}]`, `matrix:\n        shard: [${ten}, 11]`)).length > 0);
});
test("planner N or job name drifting from 10 fails", () => {
  assert.ok(checkWorkflow(ci.replace('two-service-shards.mjs "${{ matrix.shard }}" 10', 'two-service-shards.mjs "${{ matrix.shard }}" 9')).some((p) => /N=9/.test(p)));
  assert.ok(checkWorkflow(ci.replace("two-service shard ${{ matrix.shard }}/10", "two-service shard ${{ matrix.shard }}/8")).some((p) => /\/8/.test(p)));
});
test("missing job fails", () => assert.ok(checkWorkflow("jobs:\n  other:\n    runs-on: x\n").length > 0));

const listed = Array.from({ length: 25 }, (_, i) => `s${i}.spec.ts`);
const split = () => Array.from({ length: 10 }, (_, k) => listed.filter((_, i) => i % 10 === k));
test("exact partition passes", () => assert.deepEqual(checkPartition(split(), listed), []));
test("dropped suite fails", () => { const s = split(); s[0].pop(); assert.ok(checkPartition(s, listed).some((p) => /no shard/.test(p))); });
test("duplicated suite fails", () => { const s = split(); s[1].push(s[0][0]); assert.ok(checkPartition(s, listed).some((p) => /2 shards/.test(p))); });
test("extra suite and wrong shard count fail", () => {
  const s = split(); s[2].push("ghost.spec.ts");
  assert.ok(checkPartition(s, listed).some((p) => /not in the project/.test(p)));
  assert.ok(checkPartition(split().slice(0, 9), listed).some((p) => /9 shards/.test(p)));
});
