#!/usr/bin/env node
// Unauthenticated probes mapped to acceptance cases. Appends one ledger entry per probe, bound to the deployment record.
// No credentials are read or stored. Authenticated runs (later) take synthetic accounts from QUALIFY_* environment variables, never from the repo.
// Usage: node run-probes.mjs [--deployment Docs/recovery/evidence/deployment-latest.json] [--manifest Docs/recovery/acceptance-manifest.json]
//        [--ledger Docs/recovery/evidence/ledger.json] [--allow-negative-post]
import { createHash } from 'node:crypto';
import { arg, http, readJson, writeJson } from './lib/util.mjs';

const dep = readJson(arg('deployment', 'Docs/recovery/evidence/deployment-latest.json'));
const manifest = readJson(arg('manifest', 'Docs/recovery/acceptance-manifest.json'));
const ledgerPath = arg('ledger', 'Docs/recovery/evidence/ledger.json');
if (!dep?.buildId) { console.error('no verified deployment record; run verify-deployment.mjs first'); process.exit(3); }
const HOST_LEGACY = /[a-z0-9-]*\.?kiore\u0078\.(?:com|net|io|org)\b/gi;
const HOST_NONTEST = /https?:\/\/(?:(?:admin|api|passport|business|clinic|clinics)\.)?kiorly\.com(?![a-z0-9.-])/gi;

async function shellText() {
  const html = await http(`${dep.targets.admin}/`); if (!html.ok) return { error: html.error, text: '' };
  const urls = [...html.text.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  const js = await Promise.all([...new Set(urls)].map((u) => http(dep.targets.admin + u)));
  return { text: html.text + js.map((r) => r.text ?? '').join('\n'), files: urls.length + 1 };
}
const probes = {
  'canonical-api-host-live': async () => { const c = dep.api.canonical;
    if (!c.resolves && c.resolves !== undefined) return ['FAIL', { reason: `${c.host} does not resolve (${c.error})` }];
    return c.live === 200 && c.ready === 200 && c.tls?.authorized ? ['PASS', { live: c.live, ready: c.ready }] : ['FAIL', { live: c.live, ready: c.ready, tls: c.tls?.authError }]; },
  'no-legacy-host-in-shell': async () => { const s = await shellText(); if (s.error) return ['ERROR', { error: s.error }];
    const hits = [...new Set(s.text.match(HOST_LEGACY) ?? [])]; return [hits.length ? 'FAIL' : 'PASS', { filesScanned: s.files, legacyHostnames: hits }]; },
  'no-prod-url-in-test-shell': async () => { const s = await shellText(); if (s.error) return ['ERROR', { error: s.error }];
    const hits = [...new Set(s.text.match(HOST_NONTEST) ?? [])]; return [hits.length ? 'FAIL' : 'PASS', { filesScanned: s.files, nonTestKiorlyUrls: hits, scope: 'admin shell bundle only; rendered integration screens need an authenticated run' }]; },
  'oidc-canonical': async () => { const eps = Object.values(dep.auth?.endpoints ?? {}); if (!eps.length) return ['FAIL', { reason: 'no discovery document' }];
    const bad = eps.filter((u) => /kiore\u0078/i.test(u) || !/\.kiorly\.com(\/|$)/.test(new URL(u).hostname + '/')); return [bad.length ? 'FAIL' : 'PASS', { checked: eps.length, offending: bad }]; },
  'legacy-webhook-unsigned-rejected': async () => {
    if (!process.argv.includes('--allow-negative-post')) return ['SKIPPED', { reason: 'sends an unsigned POST; opt in with --allow-negative-post' }];
    const path = '/api/v1/pay/webhooks/paymob'; const hosts = [dep.targets.legacyApi, dep.targets.api]; const res = {};
    for (const h of hosts) { const r = await http(h + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); res[h] = r.ok ? r.status : `unreachable:${r.error}`; }
    const legacy = res[dep.targets.legacyApi]; if (typeof legacy !== 'number') return ['SKIPPED', { reason: 'legacy host unreachable', res }];
    return [legacy >= 400 && legacy < 500 ? 'PASS' : 'FAIL', { res, expect: '4xx rejection of an unsigned webhook, same as canonical' }]; },
  'legacy-host-compat-state': async () => ['SKIPPED', { observed: { legacyResolves: dep.api.legacy.resolves !== false, live: dep.api.legacy.live ?? null }, reason: 'sunset schedule and advertised hosts need document review; observation recorded only' }],
};
const ledger = readJson(ledgerPath, { schema: 1, entries: [] });
const wanted = manifest.cases.filter((c) => c.probe);
for (const c of wanted) {
  const fn = probes[c.probe]; if (!fn) continue;
  const [result, detail] = await fn();
  const body = JSON.stringify({ caseId: c.id, result, detail });
  const e = { caseId: c.id, probe: c.probe, kind: 'hosted', authenticated: false, result, status: result === 'PASS' ? 'DEPLOYED_TEST' : c.evidenceStatus,
    testedBuild: dep.buildId, deploymentId: dep.id, releaseVerdict: dep.releaseCheck.verdict, runId: `probe-${Date.now()}`, ts: new Date().toISOString(),
    evidenceDigest: createHash('sha256').update(body).digest('hex'), detail };
  ledger.entries.push(e); console.log(`${c.id.padEnd(11)} ${result.padEnd(8)} ${c.probe}`);
}
writeJson(ledgerPath, ledger);
