#!/usr/bin/env node
// Phase C collector: turns merged PRs into append-only ledger events and (bounded, capped) requests a shadow full-suite run on the merge commit.
//   node collect.mjs --repo <owner/name> --ledger-dir <dir with ledger.jsonl + clock.json> [--init] [--max-shadow-per-day 4] [--shadow-after-min 90] [--dry-run]
// Needs only `gh` and GITHUB_TOKEN (read actions/pulls; write refs + dispatch only for shadow runs). It never merges, cancels, reruns or touches a PR.
// Full-result source, cheapest first: (1) the main push run on the merge commit (exact head_sha match, zero added minutes), (2) a shadow run (workflow_dispatch of ci.yml on branch phase-c-shadow/pr-<N> at the merge commit).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseJsonl, groupResults, runnerMinutes, compare, computeStats, renderTable, SCHEMA } from './lib.mjs';

const secs = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));
export const SHADOW_BRANCH = (pr) => `phase-c-shadow/pr-${pr}`;
export const MAX_SHADOW_ATTEMPTS = 3;
export const SHADOW_STALE_H = 6;
// A shadow_requested event only counts as a real request when its dispatch did not fail (legacy events with dispatch_error, e.g. PR 588, are failures).
export const isLiveShadowRequest = (e) => e.type === 'shadow_requested' && !e.dispatch_error;
const isFailedShadow = (e) => e.type === 'shadow_dispatch_failed' || (e.type === 'shadow_requested' && Boolean(e.dispatch_error));

// Creates the shadow branch and dispatches ci.yml. Returns the event to append: the request itself on success, `shadow_dispatch_failed` (full error, never truncated) on failure.
export function dispatchShadow(gh, e) {
  try {
    try { gh.post('git/refs', { ref: `refs/heads/${e.branch}`, sha: e.merge_sha }); } catch (err) { if (!/already exists/i.test(String(err.message))) throw err; }
    gh.post('actions/workflows/ci.yml/dispatches', { ref: e.branch });
    return e;
  } catch (err) {
    const { type: _t, ...rest } = e;
    return { ...rest, type: 'shadow_dispatch_failed', error: String(err.message) };
  }
}

export function makeGh(repo) {
  const run = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return {
    api: (path) => JSON.parse(run(['api', `repos/${repo}/${path}`])),
    jobs: (runId) => run(['api', '--paginate', `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`, '--jq', '.jobs[]|{name,conclusion,started_at,completed_at}']).split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    post: (path, fields) => run(['api', '-X', 'POST', `repos/${repo}/${path}`, ...Object.entries(fields).flatMap(([k, v]) => ['-f', `${k}=${v}`])]),
    del: (path) => { try { run(['api', '-X', 'DELETE', `repos/${repo}/${path}`]); } catch { /* already gone */ } },
    download: (runId, name) => { const d = mkdtempSync(join(tmpdir(), 'phase-c-')); try { run(['run', 'download', String(runId), '-R', repo, '-n', name, '-D', d]); } catch { return null; } const f = readdirSync(d).find((x) => x.endsWith('.json')); return f ? readFileSync(join(d, f), 'utf8') : null; },
  };
}

async function runInfo(gh, r) {
  const jobs = gh.jobs(r.id);
  const started = jobs.map((j) => j.started_at).filter(Boolean).sort()[0] ?? r.run_started_at;
  const ended = jobs.map((j) => j.completed_at).filter(Boolean).sort().at(-1) ?? r.updated_at;
  return { run_id: r.id, conclusion: r.conclusion, runner_min: runnerMinutes(jobs), duration_s: secs(r.created_at, ended), exec_s: secs(started, ended), queue_s: secs(r.created_at, started), groups: groupResults(jobs) };
}

export function collect({ gh, events, clock, now = new Date().toISOString(), cfg = {} }) {
  const out = []; const log = [];
  const maxShadow = cfg.maxShadowPerDay ?? 4; const afterMin = cfg.shadowAfterMin ?? 90;
  const have = (type, pr) => events.some((e) => e.type === type && e.pr === pr) || out.some((e) => e.type === type && e.pr === pr);
  const prs = gh.api('pulls?state=closed&sort=updated&direction=desc&per_page=100').filter((p) => p.merged_at && Date.parse(p.merged_at) >= Date.parse(clock.start));
  let shadowToday = events.filter((e) => isLiveShadowRequest(e) && e.ts.slice(0, 10) === now.slice(0, 10)).length;
  for (const pr of prs.sort((a, b) => Date.parse(a.merged_at) - Date.parse(b.merged_at))) {
    const n = pr.number;
    if (have('comparison', n) || have('skip', n)) continue;
    let sel = [...events, ...out].find((e) => e.type === 'selection' && e.pr === n);
    if (!sel) {
      const runs = gh.api(`actions/runs?head_sha=${pr.head.sha}&event=pull_request&per_page=20`).workflow_runs.filter((r) => r.name === 'ci' && r.status === 'completed' && r.conclusion === 'success').sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      if (!runs.length) { out.push({ v: 1, type: 'skip', ts: now, pr: n, reason: 'no successful PR ci run on the head sha' }); continue; }
      const txt = gh.download(runs[0].id, 'phase-c-selection');
      if (!txt) { out.push({ v: 1, type: 'skip', ts: now, pr: n, reason: 'no phase-c-selection artifact (PR CI predates the recorder or artifact expired)' }); continue; }
      sel = { ...JSON.parse(txt), merge_sha: pr.merge_commit_sha, merged_at: pr.merged_at };
      out.push(sel);
    }
    if (!sel.narrowed) continue; // the PR run was the full run: nothing to compare, recorded for the counters only
    if (!sel.sampled) continue;
    const merge = pr.merge_commit_sha ?? sel.merge_sha;
    const fr = gh.api(`actions/workflows/ci.yml/runs?head_sha=${merge}&per_page=20`).workflow_runs.filter((r) => ['push', 'workflow_dispatch'].includes(r.event));
    const done = fr.filter((r) => r.status === 'completed' && ['success', 'failure'].includes(r.conclusion)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const pending = fr.some((r) => r.status !== 'completed');
    if (!done.length) {
      if (pending) { log.push(`PR ${n}: full run in flight, waiting`); continue; }
      const age = (Date.parse(now) - Date.parse(pr.merged_at)) / 60000;
      if (age < afterMin) { log.push(`PR ${n}: waiting ${Math.round(afterMin - age)} more min for the main push run before a shadow run`); continue; }
      const prior = [...events, ...out].filter((e) => e.pr === n && (isLiveShadowRequest(e) || isFailedShadow(e)));
      const live = prior.filter(isLiveShadowRequest);
      const lastLive = live.map((e) => Date.parse(e.ts)).sort((a, b) => b - a)[0];
      if (live.length && (Date.parse(now) - lastLive) / 3600000 < SHADOW_STALE_H) { log.push(`PR ${n}: shadow requested earlier, waiting`); continue; }
      if (prior.length >= MAX_SHADOW_ATTEMPTS) { log.push(`PR ${n}: shadow attempts exhausted (${prior.length}/${MAX_SHADOW_ATTEMPTS}), needs manual triage`); continue; }
      if (shadowToday >= maxShadow) { log.push(`PR ${n}: shadow cap ${maxShadow}/day reached, deferred`); continue; }
      out.push({ v: 1, type: 'shadow_requested', ts: now, pr: n, merge_sha: merge, branch: SHADOW_BRANCH(n), reason: 'no completed main push run on the merge commit' });
      shadowToday++; log.push(`PR ${n}: shadow requested on ${merge.slice(0, 8)}`);
      continue;
    }
    const full = done[0];
    out.push({ __needsRunInfo: { pr: n, full, sel, merge } });
  }
  return { out, log };
}

export async function finalize({ gh, collected, events, now }) {
  const final = []; const shadowDone = [];
  for (const e of collected.out) {
    if (!e.__needsRunInfo) { final.push(e); continue; }
    const { pr, full, sel, merge } = e.__needsRunInfo;
    const prRunEntry = sel.pr_run ?? (await runInfo(gh, gh.api(`actions/runs/${sel.run_id}`)));
    const fullInfo = await runInfo(gh, full);
    const cmp = compare({ selection: sel, prGroups: prRunEntry.groups, fullGroups: fullInfo.groups });
    final.push({ v: 1, schema: SCHEMA, type: 'comparison', ts: now, pr, merge_sha: merge, pr_run: prRunEntry, full_run: { source: full.event === 'push' ? 'main' : 'shadow', ...fullInfo }, ...cmp });
    if (full.event === 'workflow_dispatch') shadowDone.push(pr);
  }
  return { final, shadowDone };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  const repo = arg('--repo'); const dir = arg('--ledger-dir'); const dry = process.argv.includes('--dry-run');
  const cfg = { maxShadowPerDay: Number(arg('--max-shadow-per-day', 4)), shadowAfterMin: Number(arg('--shadow-after-min', 90)) };
  const clockPath = join(dir, 'clock.json'); const ledgerPath = join(dir, 'ledger.jsonl'); const now = new Date().toISOString();
  if (!existsSync(clockPath)) {
    if (!process.argv.includes('--init')) { console.error('no clock.json: run once with --init (starts the Phase C clock)'); process.exit(2); }
    if (!dry) writeFileSync(clockPath, JSON.stringify({ schema: SCHEMA, start: arg('--clock-start', now), started_by: 'collect.mjs --init' }) + '\n');
    console.error(`clock started ${arg('--clock-start', now)}`);
  }
  const clock = existsSync(clockPath) ? JSON.parse(readFileSync(clockPath, 'utf8')) : { start: arg('--clock-start', now) };
  const events = existsSync(ledgerPath) ? parseJsonl(readFileSync(ledgerPath, 'utf8')) : [];
  const gh = makeGh(repo);
  const collected = collect({ gh, events, clock, now, cfg });
  const { final, shadowDone } = await finalize({ gh, collected, events, now });
  for (const l of collected.log) console.error(l);
  for (const e of final) {
    let ev = e;
    if (e.type === 'shadow_requested' && !dry) ev = dispatchShadow(gh, e);
    if (ev.type === 'shadow_dispatch_failed') {
      console.error(`PR ${ev.pr}: shadow dispatch FAILED (will retry, max ${MAX_SHADOW_ATTEMPTS}): ${ev.error}`);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Shadow dispatch failed, PR ${ev.pr}\n\n\`\`\`\n${ev.error}\n\`\`\`\n`);
    }
    if (!dry) appendFileSync(ledgerPath, JSON.stringify(ev) + '\n');
    console.error(`${dry ? '[dry-run] ' : ''}${ev.type} pr=${e.pr}${e.status ? ` status=${e.status}` : ''}`);
  }
  if (!dry) for (const n of shadowDone) gh.del(`git/refs/heads/${SHADOW_BRANCH(n)}`);
  const stats = computeStats({ events: [...events, ...final], clock, now });
  const table = renderTable(stats);
  console.log(table);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Phase C counters\n\n${table}\n`);
}
