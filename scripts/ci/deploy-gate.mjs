#!/usr/bin/env node
// Q-456 (design _docs/platform/DEPLOY_DEDUPE_DESIGN_2026-12-28.md section 2.2): Deploy to kx-test stale/duplicate gate.
// Reads the last successful run of this workflow (run-name carries the built sha) and skips only when ref is already deployed or a
// proven ancestor of deployed. Manual dispatch always proceeds. Every doubt (API error, missing title, unparsable sha, git error) proceeds.
import { execFileSync } from 'node:child_process';
import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SHA40_RE = /^[0-9a-f]{40}$/i;
const SAFE_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_WORKFLOW_RE = /^[A-Za-z0-9_.-]+\.ya?ml$/;

export function decide({ event, ref, deployed, refIsAncestorOfDeployed } = {}) {
  if (event === 'workflow_dispatch') return { proceed: true, reason: 'manual dispatch always allowed (force rollback or redeploy)' };
  if (typeof deployed !== 'string' || !SHA40_RE.test(deployed)) return { proceed: true, reason: 'no deployed sha known (missing or unparsable run title) — fail safe proceed' };
  if (typeof ref !== 'string' || !SHA40_RE.test(ref)) return { proceed: true, reason: 'ref sha missing or unparsable — fail safe proceed' };
  if (ref.toLowerCase() === deployed.toLowerCase()) return { proceed: false, reason: 'already deployed (ref equals last successful deploy sha)' };
  if (refIsAncestorOfDeployed === true) return { proceed: false, reason: 'newer commit already deployed (ref is proper ancestor of deployed sha)' };
  return { proceed: true, reason: 'new or unrelated commit not known deployed' };
}

export function parseDeployedSha(title) {
  const m = /@\s*([0-9a-f]{40})\b/i.exec(String(title ?? ''));
  return m ? m[1].toLowerCase() : null;
}

export function isProperAncestor(ref, deployed, opts = {}) {
  if (typeof ref !== 'string' || !SHA40_RE.test(ref) || typeof deployed !== 'string' || !SHA40_RE.test(deployed)) return false;
  const r = ref.toLowerCase();
  const d = deployed.toLowerCase();
  if (r === d) return false;
  const cwd = opts.cwd ?? process.cwd();
  const execGit = opts.execGit || ((args) => execFileSync('git', args, { cwd, stdio: 'ignore' }));
  try {
    execGit(['merge-base', '--is-ancestor', r, d]);
    return true;
  } catch {
    return false;
  }
}

function cleanReason(s) {
  return String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/[^A-Za-z0-9 ._:;()\/-]/g, ' ').slice(0, 180);
}

export async function runGate({ env = process.env, cwd = process.cwd(), execGh } = {}) {
  const event = env.EVENT_NAME ?? '';
  let result;
  try {
    if (event === 'workflow_dispatch') {
      result = decide({ event, ref: env.REF_SHA, deployed: null, refIsAncestorOfDeployed: false });
    } else {
      const repo = String(env.REPO ?? '');
      const workflowFile = String(env.WORKFLOW_FILE ?? 'deploy-kx-test.yml');
      if (!SAFE_REPO_RE.test(repo) || !SAFE_WORKFLOW_RE.test(workflowFile)) throw new Error('invalid repo or workflow parameter');
      const gh = execGh || ((endpoint) => execFileSync('gh', ['api', endpoint], { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
      const raw = gh(`repos/${repo}/actions/workflows/${workflowFile}/runs?status=success&per_page=5`);
      const parsed = JSON.parse(String(raw));
      const runs = Array.isArray(parsed?.workflow_runs) ? parsed.workflow_runs : [];
      const selfId = Number(env.GITHUB_RUN_ID);
      const candidates = runs.filter((r) => !(Number.isFinite(selfId) && selfId > 0 && Number(r?.id) === selfId));
      let deployed = null;
      for (const run of candidates) {
        const sha = parseDeployedSha(run?.display_title);
        if (sha) { deployed = sha; break; }
      }
      const refIsAncestorOfDeployed = deployed && env.REF_SHA ? isProperAncestor(env.REF_SHA, deployed, { cwd }) : false;
      result = decide({ event, ref: env.REF_SHA, deployed, refIsAncestorOfDeployed });
    }
  } catch (e) {
    result = { proceed: true, reason: cleanReason(`gate error — fail safe proceed (${String(e?.message ?? 'unknown').slice(0, 80)})`) };
  }
  const reason = cleanReason(result.reason);
  if (env.GITHUB_OUTPUT) {
    try { appendFileSync(env.GITHUB_OUTPUT, `proceed=${result.proceed ? 'true' : 'false'}\n`, { mode: 0o600 }); } catch { /* runner output file always writable */ }
  }
  console.log(`::notice::deploy-gate proceed=${result.proceed ? 'true' : 'false'} reason=${reason}`);
  return { ...result, reason };
}

const isMain = (() => {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();

if (isMain) {
  runGate().catch((e) => {
    try { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'proceed=true\n'); } catch {}
    console.log(`::notice::deploy-gate fallback proceed=true (${cleanReason(e?.message ?? 'error')})`);
  });
}
