// Decision 12 Phase C recorder: pure functions (no I/O). Spec: Docs/CI_PHASE_C_RECORDER.md. Tested by test-phase-c.mjs.
// Never decides what CI runs (that stays changed-zones.mjs); it only labels, samples, compares and counts.
import { createHash } from 'node:crypto';

export const SCHEMA = 'phase-c/v1';
export const WINDOW_DAYS = 7;
export const MIN_SAMPLED_PRS = 30;
export const MIN_PER_CLASS = 2;
// the ten classes the founder named (CI-12C); `ci-infra` is an extra always-sampled label for .github/** changes; `test-only` (spec files under apps/api/test*, not high-risk, sampled at rate 1) is an extra label so test-only PRs are not `ambiguous`
export const CLASSES = ['docs', 'ui', 'backend', 'shared-library', 'api', 'database', 'financial', 'security', 'cross-repo', 'ambiguous'];
export const HIGH_RISK = new Set(['financial', 'security', 'database', 'cross-repo', 'shared-library', 'ambiguous', 'ci-infra']);
const PRIORITY = ['financial', 'security', 'database', 'cross-repo', 'shared-library', 'ambiguous', 'ci-infra', 'api', 'backend', 'test-only', 'ui', 'docs'];
export const DEFAULT_RATES = { docs: 0.15, ui: 0.5, backend: 0.5, api: 0.75 };

// selection output name (changed-zones.mjs github-output keys) -> CI job groups it controls
export const SELECTION_GROUPS = { integration: 'api-integration', mobile: 'mobile', web: 'web-apps', playwright: 'playwright-hermetic', site_audit: 'site-audit', two_service: 'two-service' };
// the paths a group exercises directly; a selected group whose domain no changed file touches is a false-positive CANDIDATE (heuristic, see the doc)
const DOMAIN = { 'api-integration': 'api', 'two-service': 'api', mobile: 'mobile', 'web-apps': 'web', 'playwright-hermetic': 'web', 'site-audit': 'web' };
export const touchedDomains = (files) => ({ api: files.some((f) => /^apps\/api\//.test(f)), mobile: files.some((f) => /^apps\/mobile\//.test(f)), web: files.some((f) => /^apps\/(web|ops)\//.test(f)) });

export function jobGroup(name) {
  const n = String(name);
  if (/^api-integration/.test(n)) return 'api-integration';
  if (/^two-service/.test(n)) return 'two-service';
  if (/^patient mobile app/.test(n)) return 'mobile';
  if (/^web, ops/.test(n)) return 'web-apps';
  if (/^deep links/.test(n)) return 'playwright-hermetic';
  if (/^SEO audit/.test(n)) return 'site-audit';
  return n;
}

const FIN = /(^|[/_.-])(pay|payment|payments|payout|payouts|billing|ledger|invoice|invoices|commission|wallet|settlement|refund|refunds|finance|fee|fees|accounting|tax|kiorly-pay)([/_.-]|$)/i;
const SEC = /(^|[/_.-])(auth|security|mfa|crypto|secret|secrets|rbac|permission|permissions|identity|session|csrf|cors|jwt|oauth|passkey|audit|consent|edge)([/_.-]|$)/i;
export function classifyFile(f) {
  const c = new Set();
  if (/^\.github\//.test(f)) c.add('ci-infra');
  if (/^(Docs|docs|_docs)\//.test(f) || /\.mdx?$/.test(f)) c.add('docs');
  if (/^apps\/(web|ops|mobile|widget)\//.test(f)) c.add('ui');
  if (/prisma\/|migrations?\//.test(f)) c.add('database');
  if (FIN.test(f) && !c.has('docs')) c.add('financial');
  if (SEC.test(f) && !c.has('docs')) c.add('security');
  if (/^(libs|packages|vendor)\//.test(f) || /(^|\/)package(-lock)?\.json$/.test(f) || /^apps\/api\/src\/(common|shared|platform)\//.test(f)) c.add('shared-library');
  if (/provider\.ref$|test-two-service\/|service-route-map|\/boundaries\/|openapi|contracts?\//i.test(f)) c.add('cross-repo');
  if (/^apps\/api\/src\/.*(controller|dto)\.ts$|openapi/i.test(f)) c.add('api');
  if (/^apps\/api\/src\/.*\.ts$/.test(f) && !c.has('api') && !c.has('shared-library')) c.add('backend');
  if (/^apps\/api\/(test|test-two-service)\/.*\.spec\.ts$/.test(f)) c.add('test-only');
  if (!c.size) c.add('ambiguous');
  return c;
}
export function classifyFiles(files, scope) {
  const classes = new Set();
  for (const f of files) for (const c of classifyFile(f)) classes.add(c);
  if (!files.length || files.length >= 3000) classes.add('ambiguous');
  if (scope === 'full' && !files.length) classes.add('ambiguous');
  const list = PRIORITY.filter((c) => classes.has(c));
  return { classes: list, primary: list[0] ?? 'ambiguous' };
}

export const isNarrowed = (selected) => Object.values(selected).some((v) => v === false);

// deterministic: the same PR number always gets the same decision (reproducible, not tunable per PR)
export function sampleDecision({ pr, classes, selected, rates = DEFAULT_RATES, forced = false }) {
  const narrowed = isNarrowed(selected);
  if (!narrowed) return { sampled: false, narrowed, reason: forced ? 'force-full: full suite already ran on the PR' : 'selection was full: the PR run is the full run, no shadow needed' };
  const hi = classes.filter((c) => HIGH_RISK.has(c) || c === 'test-only'); // test-only specs were `ambiguous` (always sampled) before the label existed: keep that for mixed PRs too
  if (hi.length) return { sampled: true, narrowed, reason: `always-sampled high-risk class: ${hi.join(',')}` };
  const primary = classes[0] ?? 'ambiguous';
  const rate = rates[primary] ?? 1;
  const h = createHash('sha256').update(`phase-c:${pr}`).digest().readUInt32BE(0) / 2 ** 32;
  return h < rate ? { sampled: true, narrowed, reason: `hash ${h.toFixed(3)} < rate ${rate} for ${primary}` } : { sampled: false, narrowed, reason: `hash ${h.toFixed(3)} >= rate ${rate} for ${primary}` };
}

export function groupResults(jobs) {
  const g = {};
  const rank = { failure: 4, cancelled: 3, timed_out: 4, success: 1, skipped: 0, neutral: 1 };
  for (const j of jobs) {
    const k = jobGroup(j.name);
    const c = j.conclusion ?? 'unknown';
    if (!(k in g) || (rank[c] ?? 2) > (rank[g[k]] ?? 2)) g[k] = c;
  }
  return g;
}
export const runnerMinutes = (jobs) => Math.round(jobs.reduce((s, j) => s + (j.started_at && j.completed_at ? Math.max(0, (Date.parse(j.completed_at) - Date.parse(j.started_at)) / 60000) : 0), 0) * 100) / 100;

// selection event (written by PR CI) + the PR run's and the full run's per-group conclusions -> comparison
export function compare({ selection, prGroups, fullGroups }) {
  const touched = selection.touched ?? { api: true, mobile: true, web: true }; // unknown = assume touched (never invents a false positive)
  const missed = []; const partial = []; const otherFull = []; const falsePos = [];
  const globalFallback = (selection.classes ?? []).some((c) => ['ci-infra', 'shared-library', 'ambiguous'].includes(c)) || selection.scope === 'full';
  for (const [out, grp] of Object.entries(SELECTION_GROUPS)) {
    const sel = selection.selected?.[out];
    const fr = fullGroups[grp];
    if (sel === false && fr === 'failure') missed.push({ job: grp, kind: 'skipped-by-selection', full: fr });
    else if (sel === true && fr === 'failure' && (prGroups[grp] ?? 'success') === 'success') {
      (out === 'integration' && selection.skip_suites_count > 0 ? partial : otherFull).push({ job: grp, kind: out === 'integration' && selection.skip_suites_count > 0 ? 'partial-suite-selection' : 'selected-passed-pr-failed-full', full: fr });
    }
    if (sel === true && !globalFallback && fr === 'success' && prGroups[grp] === 'success' && DOMAIN[grp] && !touched[DOMAIN[grp]]) falsePos.push({ job: grp });
  }
  for (const [grp, c] of Object.entries(fullGroups)) if (c === 'failure' && !Object.values(SELECTION_GROUPS).includes(grp)) otherFull.push({ job: grp, kind: 'always-on-failed-full', full: c });
  const candidates = [...missed, ...partial];
  return { missed_candidates: candidates, other_full_failures: otherFull, false_positive_candidates: falsePos, accurate: candidates.length === 0, status: candidates.length ? 'MISSED_CANDIDATE' : 'OK' };
}

export const foldLedger = (events) => {
  const prs = new Map();
  for (const e of events) {
    const p = prs.get(e.pr) ?? { pr: e.pr, triage: [] };
    if (e.type === 'selection') p.selection = e;
    else if (e.type === 'comparison') p.comparison = e;
    else if (e.type === 'triage') p.triage.push(e);
    prs.set(e.pr, p);
  }
  return [...prs.values()];
};

const pct = (a, q) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] * 100) / 100; };
const mean = (a) => (a.length ? Math.round((a.reduce((s, x) => s + x, 0) / a.length) * 100) / 100 : null);

export function computeStats({ events, clock, now = new Date().toISOString(), cfg = {} }) {
  const windowDays = cfg.windowDays ?? WINDOW_DAYS; const minPrs = cfg.minPrs ?? MIN_SAMPLED_PRS; const minClass = cfg.minPerClass ?? MIN_PER_CLASS;
  const prs = foldLedger(events);
  const started = clock?.start ?? null;
  const days = started ? Math.max(0, (Date.parse(now) - Date.parse(started)) / 86400000) : 0;
  const compared = prs.filter((p) => p.comparison && p.selection?.narrowed);
  const verdict = (p) => p.triage.at(-1)?.verdict;
  const confirmed = compared.filter((p) => verdict(p) === 'confirmed_miss');
  const openCand = compared.filter((p) => p.comparison.missed_candidates.length && !verdict(p));
  const explained = compared.filter((p) => p.comparison.missed_candidates.length && ['flake', 'unrelated_drift'].includes(verdict(p)));
  const cover = Object.fromEntries(CLASSES.map((c) => [c, 0]));
  for (const p of compared) for (const c of p.selection.classes) if (c in cover) cover[c]++;
  const missingClasses = CLASSES.filter((c) => cover[c] < minClass);
  const prDur = prs.map((p) => p.comparison?.pr_run).filter(Boolean);
  const fullRuns = compared.map((p) => p.comparison.full_run).filter(Boolean);
  const shadow = fullRuns.filter((f) => f.source === 'shadow');
  const sampledPrs = compared.length;
  const windowMet = days >= windowDays; const sampleMet = sampledPrs >= minPrs; const classesMet = missingClasses.length === 0;
  const zeroMiss = confirmed.length === 0 && openCand.length === 0;
  return {
    schema: SCHEMA, clock_start: started, now, days_elapsed: Math.round(days * 100) / 100, days_required: windowDays,
    prs_recorded: prs.filter((p) => p.selection).length, prs_narrowed: prs.filter((p) => p.selection?.narrowed).length,
    prs_sampled_compared: sampledPrs, prs_required: minPrs, awaiting_full_result: prs.filter((p) => p.selection?.sampled && !p.comparison).length,
    class_coverage: cover, classes_missing: missingClasses,
    missed: { confirmed: confirmed.length, open_candidates: openCand.length, explained: explained.length },
    false_positive_candidates: compared.reduce((s, p) => s + p.comparison.false_positive_candidates.length, 0),
    classification_accuracy: sampledPrs ? Math.round(((sampledPrs - confirmed.length - openCand.length) / sampledPrs) * 1000) / 1000 : null,
    pr_run: { runner_min_mean: mean(prDur.map((r) => r.runner_min)), duration_s_p50: pct(prDur.map((r) => r.duration_s), 0.5), duration_s_p95: pct(prDur.map((r) => r.duration_s), 0.95), queue_s_p50: pct(prDur.map((r) => r.queue_s), 0.5), queue_s_p95: pct(prDur.map((r) => r.queue_s), 0.95) },
    full_run: { n: fullRuns.length, runner_min_mean: mean(fullRuns.map((r) => r.runner_min)), shadow_runs: shadow.length, shadow_runner_min_total: Math.round(shadow.reduce((s, r) => s + r.runner_min, 0) * 100) / 100, main_runs_reused_at_zero_added_cost: fullRuns.length - shadow.length },
    criteria: { window_met: windowMet, sample_met: sampleMet, classes_met: classesMet, zero_unexplained_misses: zeroMiss },
    ready_for_coordinator_review: Boolean(started) && windowMet && sampleMet && classesMet && zeroMiss,
    note: 'ready_for_coordinator_review only means the recorder criteria are met; Phase C also needs the historical replay and seeded-failure tests, and the coordinator decides. Never read this as proof complete by itself.',
  };
}

export function renderTable(s) {
  const r = (a, b) => `| ${a} | ${b} |`;
  return ['| Counter | Value |', '|---|---|',
    r('Clock start (UTC)', s.clock_start ?? 'NOT STARTED'), r('Days elapsed', `${s.days_elapsed} of ${s.days_required}`),
    r('PRs recorded (selection captured)', s.prs_recorded), r('PRs with narrowed selection', s.prs_narrowed),
    r('PRs sampled and compared with a full run', `${s.prs_sampled_compared} of ${s.prs_required}`), r('Sampled, waiting for a full result', s.awaiting_full_result),
    r('Missed failures (confirmed / open candidates / explained)', `${s.missed.confirmed} / ${s.missed.open_candidates} / ${s.missed.explained}`),
    r('False-positive selection candidates', s.false_positive_candidates), r('Classification accuracy', s.classification_accuracy ?? 'n/a'),
    r('Classes below the minimum sample', s.classes_missing.join(', ') || 'none'),
    r('PR run: runner min mean / duration p50,p95 s / queue p50,p95 s', `${s.pr_run.runner_min_mean} / ${s.pr_run.duration_s_p50},${s.pr_run.duration_s_p95} / ${s.pr_run.queue_s_p50},${s.pr_run.queue_s_p95}`),
    r('Full runs compared (shadow / main reused)', `${s.full_run.n} (${s.full_run.shadow_runs} / ${s.full_run.main_runs_reused_at_zero_added_cost})`),
    r('Added runner minutes from shadow runs (total)', s.full_run.shadow_runner_min_total),
    r('Criteria window / sample / classes / zero unexplained misses', `${s.criteria.window_met} / ${s.criteria.sample_met} / ${s.criteria.classes_met} / ${s.criteria.zero_unexplained_misses}`),
    r('Ready for coordinator review', s.ready_for_coordinator_review)].join('\n');
}

export const parseJsonl = (text) => text.split('\n').filter((l) => l.trim()).map((l, i) => { try { return JSON.parse(l); } catch { throw new Error(`ledger line ${i + 1} is not JSON (append-only file corrupted)`); } });
