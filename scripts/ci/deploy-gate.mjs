#!/usr/bin/env node
// Q-456 (design _docs/platform/DEPLOY_DEDUPE_DESIGN_2026-12-28.md section 2.2, CR-hardened): Deploy to kx-test stale/duplicate gate.
// Deployed state comes ONLY from jobs: completed `build-push` jobs that actually ran (conclusion != 'skipped'), ordered by the job's
// completion/start time (not run creation order). Latest attempt not fully succeeded or without a 40-hex title sha -> proceed (no fallback).
// Manual dispatch always proceeds. Every doubt (API error, missing fields, unknown git object) proceeds. Never fails a deploy on gate doubt.
import { execFileSync } from 'node:child_process';
import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SHA40_RE = /^[0-9a-f]{40}$/i;
const SAFE_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_WORKFLOW_RE = /^[A-Za-z0-9_.-]+\.ya?ml$/;
const MAX_RUN_CANDIDATES = 30;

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

/** Evaluate candidate runs (each { runId, runConclusion, title, buildPush: { status, conclusion, startedAt, completedAt } | null }). */
export function evaluateDeployState(candidates) {
  const list = Array.isArray(candidates) ? candidates : [];
  const deployAttempts = [];
  for (const c of list) {
    const b = c?.buildPush;
    if (!b) continue;
    if (b.status !== 'completed') return { proceed: true, deployed: null, reason: 'build-push job on a completed run is not completed — doubt fails safe proceed' };
    if (b.conclusion === 'skipped') continue; // gate-skipped deploy never touched TEST — ignore entirely
    const tsRaw = b.completedAt || b.startedAt || '';
    const t = Date.parse(tsRaw);
    deployAttempts.push({ runId: String(c.runId ?? ''), runConclusion: c.runConclusion, title: c.title, buildPushConclusion: b.conclusion, t, timeOk: Number.isFinite(t) });
  }
  if (deployAttempts.length === 0) {
    return { proceed: true, deployed: null, reason: 'no non-skipped deploy attempt in candidate window (never deployed or window exhausted) — proceed' };
  }
  deployAttempts.sort((a, b) => (b.t - a.t) || ((Number(b.runId) || 0) - (Number(a.runId) || 0)));
  const top = deployAttempts[0];
  if (!top.timeOk) return { proceed: true, deployed: null, reason: 'latest deploy job timestamp unparsable — fail safe proceed' };
  if (top.runConclusion !== 'success' || top.buildPushConclusion !== 'success') {
    return { proceed: true, deployed: null, reason: 'latest deploy attempt did not fully succeed — fail safe proceed (never fall back to older title)' };
  }
  const sha = parseDeployedSha(top.title);
  if (!sha) return { proceed: true, deployed: null, reason: 'latest deploy title has no 40-hex sha (branch/tag/short ref) — fail safe proceed (never fall back to older title)' };
  return { proceed: null, deployed: sha, reason: 'deployed sha from latest completed build-push job' };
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
      const ghDefault = (endpoint) => execFileSync('gh', ['api', endpoint], { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
      const gh = async (endpoint) => (execGh ? await execGh(endpoint) : ghDefault(endpoint));

      const runsRaw = await gh(`repos/${repo}/actions/workflows/${workflowFile}/runs?status=completed&per_page=${MAX_RUN_CANDIDATES}`);
      const parsedRuns = JSON.parse(String(runsRaw));
      const runsAll = Array.isArray(parsedRuns?.workflow_runs) ? parsedRuns.workflow_runs : [];
      const selfId = Number(env.GITHUB_RUN_ID);
      const runs = runsAll.filter((r) => !(Number.isFinite(selfId) && selfId > 0 && Number(r?.id) === selfId)).slice(0, MAX_RUN_CANDIDATES);

      const candidates = [];
      for (const run of runs) {
        const rid = String(run?.id ?? '');
        if (!/^\d+$/.test(rid)) throw new Error('run id malformed');
        const jobsRaw = await gh(`repos/${repo}/actions/runs/${rid}/jobs?per_page=100`);
        const parsedJobs = JSON.parse(String(jobsRaw));
        const jobs = Array.isArray(parsedJobs?.jobs) ? parsedJobs.jobs : [];
        const job = jobs.find((j) => j && j.name === 'build-push') || null;
        candidates.push({
          runId: rid,
          runConclusion: run.conclusion ?? '',
          title: run.display_title ?? '',
          buildPush: job ? { status: job.status, conclusion: job.conclusion, startedAt: job.started_at, completedAt: job.completed_at } : null,
        });
      }

      const ev = evaluateDeployState(candidates);
      if (ev.proceed === true || !ev.deployed) {
        result = { proceed: true, reason: ev.reason };
      } else {
        const refIsAncestorOfDeployed = env.REF_SHA ? isProperAncestor(env.REF_SHA, ev.deployed, { cwd }) : false;
        result = decide({ event, ref: env.REF_SHA, deployed: ev.deployed, refIsAncestorOfDeployed });
      }
    }
  } catch (e) {
    result = { proceed: true, reason: cleanReason(`gate error — fail safe proceed (${String(e?.message ?? 'unknown').slice(0, 80)})`) };
  }
  const reason = cleanReason(result.reason);
  if (env.GITHUB_OUTPUT) {
    try { appendFileSync(env.GITHUB_OUTPUT, `proceed=${result.proceed ? 'true' : 'false'}\n`, { mode: 0o600 }); } catch {}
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
