// node --test scripts/launch-block/admin-image-platform.test.mjs   (no network, no AWS, no dependencies)
// Admin runtime and edge design rev 19, section 5.2 row 17, drift check (i): every consumer of the Admin image platform
// reads the same repository variable `vars.KX_ADMIN_IMAGE_PLATFORM`, `env` is never used (it is not legal in a reusable-call `with:`),
// and no literal platform string is used by the Admin consumers. Consumers today: the `admin_image_platform` line of both release-job
// calls of deploy-kx-test-services.yml. The Admin build step does not exist yet; when it lands (an image tag `-admin-w`), its `platforms:` is checked too.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WF = join(resolve(HERE, '..', '..'), '.github', 'workflows');
const NAME = 'KX_ADMIN_IMAGE_PLATFORM';
const VAR = '${{ vars.' + NAME + ' }}';
const text = readFileSync(join(WF, 'deploy-kx-test-services.yml'), 'utf8');

const callBlocks = () => {
  const lines = text.split('\n');
  const out = [];
  lines.forEach((l, i) => {
    if (/^\s+uses:\s*mshall\/kiorly-workspace\/\.github\/workflows\/kx-test-release\.yml@/.test(l)) {
      const block = [l];
      for (const n of lines.slice(i + 1)) { if (/^  [A-Za-z0-9_-]+:\s*$/.test(n)) break; block.push(n); }
      out.push(block.join('\n'));
    }
  });
  return out;
};

test('both release-job calls pass admin_image_platform from vars.KX_ADMIN_IMAGE_PLATFORM', () => {
  const calls = callBlocks();
  assert.equal(calls.length, 2, 'expected exactly the two release-job calls (release, release-provider-svc)');
  for (const c of calls) {
    const m = /^\s+admin_image_platform:\s*(.+?)\s*$/m.exec(c);
    assert.ok(m, 'call has no admin_image_platform line');
    assert.equal(m[1], VAR, 'admin_image_platform must be exactly ' + VAR);
  }
});

test('both release-job calls pin the same full workspace SHA', () => {
  const shas = callBlocks().map((c) => /kx-test-release\.yml@([0-9a-f]+)/.exec(c)?.[1]);
  assert.equal(shas.length, 2);
  for (const s of shas) assert.match(s, /^[0-9a-f]{40}$/, 'pin must be a full 40-hex commit SHA');
  assert.equal(shas[0], shas[1], 'the two calls must use the same workspace pin');
});

test('every workflow reference to the name is vars.KX_ADMIN_IMAGE_PLATFORM, never env, never a second name', () => {
  for (const f of readdirSync(WF).filter((n) => /\.ya?ml$/.test(n))) {
    const t = readFileSync(join(WF, f), 'utf8');
    for (const l of t.split('\n')) {
      if (!l.includes(NAME) || /^\s*#/.test(l)) continue;
      assert.ok(l.includes('vars.' + NAME), f + ': ' + NAME + ' must be read through vars: ' + l.trim());
      assert.ok(!new RegExp('env\\.' + NAME).test(l), f + ': env context is not legal in a reusable-call with:');
    }
  }
});

test('when the Admin build step exists, its platforms: reads the same variable and is not a literal', () => {
  const lines = text.split('\n');
  const tagLines = lines.map((l, i) => (/-admin-w/.test(l) && !/^\s*#/.test(l) ? i : -1)).filter((i) => i >= 0);
  for (const i of tagLines) {
    let j = i; while (j > 0 && !/^\s+- (name|uses):/.test(lines[j])) j -= 1;
    let k = i + 1; while (k < lines.length && !/^\s+- (name|uses):/.test(lines[k]) && !/^  [A-Za-z0-9_-]+:\s*$/.test(lines[k])) k += 1;
    const step = lines.slice(j, k).join('\n');
    const p = /^\s+platforms:\s*(.+?)\s*$/m.exec(step);
    assert.ok(p, 'Admin build step has no platforms:');
    assert.equal(p[1], VAR, 'Admin build platforms: must be ' + VAR + ' (no literal)');
  }
});
