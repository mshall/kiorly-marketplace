// Single evidence model for the recovery. No other status words are allowed on a case.
export const STATUSES = ['NOT_STARTED','IN_PROGRESS','BUILT','FIXTURE_TESTED','INTEGRATION_TESTED','LOCAL_E2E_TESTED','CI_VERIFIED',
  'DEPLOYED_TEST','ENABLED_TEST','SIGNED_IN_VERIFIED','BUSINESS_JOURNEY_VERIFIED','PILOT_VERIFIED','PRODUCTION_QUALIFIED','BLOCKED_FOUNDER','BLOCKED_EXTERNAL'];
const CHAIN = STATUSES.slice(0, 13);
export const rank = (s) => CHAIN.indexOf(s); // -1 for BLOCKED_*
export const HOSTED_MIN = rank('DEPLOYED_TEST');
export const JOURNEY_SUITES = new Set(['AZ', 'BIZ-AT', 'VALUE-AT']);
export const passThreshold = (suite) => rank(JOURNEY_SUITES.has(suite) ? 'BUSINESS_JOURNEY_VERIFIED' : 'SIGNED_IN_VERIFIED');

/**
 * Effective status of one case.
 * ledger entry: { caseId, result: PASS|FAIL|SKIPPED|ERROR, status, testedBuild, deploymentId, runId, ts, evidenceDigest, kind: 'hosted'|'local'|'ci' }
 * deployment: record from verify-deployment ({ id, buildId, releaseCheck })
 * Rules: only PASS entries raise status; a hosted entry counts only if it names the CURRENT deployment's build; missing/FAIL/SKIPPED/ERROR never count.
 */
export function effectiveStatus(c, entries, deployment) {
  const reasons = [];
  let status = c.evidenceStatus;
  if (!STATUSES.includes(status)) throw new Error(`${c.id}: status ${status} is outside the evidence model`);
  if (status.startsWith('BLOCKED_')) return { status, pass: false, reasons: ['blocked'] };
  for (const e of entries.filter((x) => x.caseId === c.id)) {
    if (e.result !== 'PASS') { reasons.push(`${e.result} run ${e.runId ?? '?'} ignored for status`); continue; }
    if (!STATUSES.includes(e.status)) { reasons.push(`entry status ${e.status} outside model`); continue; }
    const hosted = rank(e.status) >= HOSTED_MIN;
    if (hosted) {
      if (!deployment) { reasons.push('hosted entry without a deployment record'); continue; }
      if (e.testedBuild !== deployment.buildId) { reasons.push(`stale: tested ${String(e.testedBuild).slice(0, 8)} but deployed ${String(deployment.buildId).slice(0, 8)}`); continue; }
    }
    if (rank(e.status) > rank(status)) status = e.status;
  }
  const meets = rank(status) >= passThreshold(c.suite);
  if (!meets) reasons.push(`below PASS threshold ${CHAIN[passThreshold(c.suite)]}`);
  // Evidence is for the deployed build. It counts toward a RELEASE only when that build IS the release.
  const releaseOk = !deployment || deployment.releaseCheck?.verdict === 'MATCH';
  if (meets && !releaseOk) reasons.push(`evidence is for deployed build ${String(deployment.buildId).slice(0, 8)}, not release ${String(deployment.releaseCheck?.releaseSha).slice(0, 8)} (${deployment.releaseCheck?.verdict})`);
  const best = entries.filter((x) => x.caseId === c.id && x.result === 'PASS' && x.testedBuild === deployment?.buildId).at(-1);
  return { status, pass: meets && releaseOk, testedVersion: best?.testedBuild ?? null, reasons };
}

export function summarize(cases, entries, deployment) {
  const byStatus = {}, bySuite = {}; let pass = 0;
  const rows = cases.map((c) => { const r = effectiveStatus(c, entries, deployment); byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    const s = (bySuite[c.suite] ??= { total: 0, pass: 0 }); s.total++; if (r.pass) { s.pass++; pass++; } return { id: c.id, suite: c.suite, ...r }; });
  return { total: cases.length, pass, byStatus, bySuite, rows };
}
