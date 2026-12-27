// Structural guard for every workflow file: no duplicate keys in one block mapping (PyYAML and js-yaml load duplicates silently, GitHub rejects the workflow),
// and no step that mixes `run:` with `uses:` or `with:`. Dependency-free line parser for the block style the repo's workflows use. Run: node --test .github/ci/test-workflow-structure.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'workflows');

export function findProblems(text) {
  const problems = [];
  const stack = []; // { indent, keys:Set }
  let skipAbove = -1; // inside a block scalar: ignore lines indented deeper than this
  const lines = text.split('\n');
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n];
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    if (skipAbove >= 0) { if (indent > skipAbove) continue; skipAbove = -1; }
    let body = raw.trimStart(); let ki = indent; let dash = false;
    while (body.startsWith('- ')) { dash = true; ki += 2; body = body.slice(2).trimStart(); }
    const m = /^([A-Za-z0-9_.$-][^:#{}]*?|"[^"]*"|'[^']*'):(\s|$)(.*)$/.exec(body);
    if (!m) continue;
    const key = m[1].replace(/^["']|["']$/g, '');
    while (stack.length && stack[stack.length - 1].indent > ki) stack.pop();
    if (dash) { while (stack.length && stack[stack.length - 1].indent >= ki) stack.pop(); }
    if (!stack.length || stack[stack.length - 1].indent < ki) stack.push({ indent: ki, keys: new Set() });
    const top = stack[stack.length - 1];
    if (top.keys.has(key)) problems.push(`line ${n + 1}: duplicate key "${key}"`);
    top.keys.add(key);
    if (key === 'run' && (top.keys.has('with') || top.keys.has('uses'))) problems.push(`line ${n + 1}: step mixes run with uses/with`);
    if ((key === 'with' || key === 'uses') && top.keys.has('run')) problems.push(`line ${n + 1}: step mixes run with uses/with`);
    if (/^[|>][+-]?\d*\s*(#.*)?$/.test(m[3].trim())) skipAbove = ki;
  }
  return problems;
}

test('detector catches the PR 675 corruption (duplicate if, with on a run step)', () => {
  const bad = ['jobs:', '  a:', '    steps:', '      - name: x', '        run: echo', '        if: always()', '        if: always()', '        with: { name: y }'].join('\n');
  const p = findProblems(bad);
  assert.ok(p.some((s) => s.includes('duplicate key "if"')) && p.some((s) => s.includes('mixes run')), p.join('; '));
});

test('block scalars and separate steps are not false positives', () => {
  const ok = ['jobs:', '  a:', '    steps:', '      - run: |', '          if: x', '          if: y', '      - uses: z', '        if: always()', '        with: { a: 1 }', '      - run: echo', '        if: always()'].join('\n');
  assert.deepEqual(findProblems(ok), []);
});

for (const f of readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
  test(`${f}: no duplicate keys, no run+uses/with step`, () => {
    assert.deepEqual(findProblems(readFileSync(join(dir, f), 'utf8')), []);
  });
}
