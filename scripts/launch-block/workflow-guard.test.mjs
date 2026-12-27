// node --test scripts/launch-block/workflow-guard.test.mjs   (no network, no AWS, no dependencies)
// G19: every deploy-capable workflow job carries the launch guard BEFORE its first credentials step, and the guard
// behaves as intended for the targets those workflows use: TEST (kx-test resources) allowed, production-class refused.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decide } from './launch-guard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const WF = join(ROOT, '.github', 'workflows');
const policy = JSON.parse(readFileSync(join(HERE, 'guard-policy.json'), 'utf8'));

// workflow -> expected guard target(s). A job that has a credentials step must have a guard step before it.
const EXPECTED = {
  'deploy-kx-test.yml': ['kx-test:platform'],
  'deploy-kx-test-services.yml': ['kx-test:platform'],
  'cutover-brand-test.yml': ['kx-test:platform'],
  'deploy.yml': ['tofu-staging'],
  'release.yml': ['tofu-prod'],
};

const jobsOf = (text) => {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l === 'jobs:');
  assert.ok(start >= 0, 'jobs: block');
  const jobs = []; let cur = null;
  for (const l of lines.slice(start + 1)) {
    const m = /^  ([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (m) { cur = { name: m[1], lines: [] }; jobs.push(cur); } else if (cur) cur.lines.push(l);
  }
  return jobs;
};

for (const [file, targets] of Object.entries(EXPECTED)) {
  test(`${file}: guard step precedes the first credentials step of every credentialed job`, () => {
    const text = readFileSync(join(WF, file), 'utf8');
    let credentialed = 0;
    for (const job of jobsOf(text)) {
      const body = job.lines.join('\n');
      const cred = body.indexOf('aws-actions/configure-aws-credentials');
      if (cred < 0) continue; // reusable-workflow callers are guarded inside the called workflow (kx-test:release-host)
      credentialed += 1;
      const guard = body.indexOf('launch-guard.mjs');
      assert.ok(guard >= 0, `${file} job ${job.name}: no launch guard`);
      assert.ok(guard < cred, `${file} job ${job.name}: guard must run before credentials`);
      assert.ok(targets.some((t) => body.includes(`--target ${t}`)), `${file} job ${job.name}: unexpected guard target`);
      assert.ok(body.includes('--repo kiorly-marketplace'), `${file} job ${job.name}: repo name`);
    }
    assert.ok(credentialed >= 1, `${file}: no credentialed job found (test is stale)`);
  });
}

const refuseManifest = join(HERE, 'does-not-exist.json'); // unreadable manifest: gated targets must refuse (fail closed)

test('TEST target: kx-test resources of deploy-kx-test.yml are allowed', async () => {
  const text = readFileSync(join(WF, 'deploy-kx-test.yml'), 'utf8');
  const res = [...text.matchAll(/^  (KX_ECR_REGISTRY|WEB_BUCKET|APEX_BUCKET|KL_ADMIN_BUCKET):\s*(\S+)/gm)].map((m) => m[2]);
  assert.equal(res.length, 4);
  const r = await decide({ target: 'kx-test:platform', repo: 'kiorly-marketplace', sha: 'a'.repeat(40), resources: res, policy });
  assert.equal(r.allowed, true, JSON.stringify(r));
});

test('TEST target: a production-looking or non-kx-test resource, a wrong repo and a missing resource list are refused', async () => {
  const base = { target: 'kx-test:platform', repo: 'kiorly-marketplace', sha: 'a'.repeat(40), policy };
  assert.equal((await decide({ ...base, resources: ['kx-test-site-prod-1'] })).allowed, false);
  assert.equal((await decide({ ...base, resources: ['kiorly-clinics-management'] })).allowed, false);
  assert.equal((await decide({ ...base, resources: [] })).allowed, false);
  assert.equal((await decide({ ...base, repo: 'kiorly-pharmacy', resources: ['kx-test'] })).allowed, false);
});

test('production-class targets (tofu-staging, tofu-prod) and unknown targets are refused while the manifest is not eligible or unreadable', async () => {
  for (const target of ['tofu-staging', 'tofu-prod', 'clinic-live-pilot', 'made-up-target']) {
    const r = await decide({ target, repo: 'kiorly-marketplace', sha: 'b'.repeat(40), resources: ['kx-test'], policy, manifestSrc: refuseManifest });
    assert.equal(r.allowed, false, `${target} must be refused: ${JSON.stringify(r)}`);
  }
});

// Provider image dual push: the workspace compose pulls ${KX_REGISTRY}/provider:${PLATFORM_PROVIDER_TAG} (ECR kx-test/provider), so the
// `-provider` and `-provider-svc` builds must push the same digest to BOTH kx-test/platform (existing tag line) and kx-test/provider.
test('deploy-kx-test-services.yml: provider images are pushed to platform AND provider repositories', () => {
  const text = readFileSync(join(WF, 'deploy-kx-test-services.yml'), 'utf8');
  const reg = '${{ env.KX_ECR_REGISTRY }}';
  const cases = [
    ['short_sha', '-provider'],
    ['tag', ''],
  ];
  for (const [out, suffix] of cases) {
    const ref = '${{ steps.meta.outputs.' + out + ' }}' + suffix;
    const lines = text.split('\n').map((l) => l.trim());
    assert.ok(lines.includes(`${reg}/platform:${ref}`), `platform tag line for ${out}${suffix}`);
    assert.ok(lines.includes(`${reg}/provider:${ref}`), `provider tag line for ${out}${suffix}`);
  }
});
