#!/usr/bin/env node
// Unauthenticated deployment verification. Records WHAT is deployed before any acceptance run, and refuses to let a newer release claim a pass against an older deployment.
// Usage: node verify-deployment.mjs [--admin https://admin.test.kiorly.com] [--api https://api.test.kiorly.com] [--legacy-api https://api.test.kiore\u0078.com]
//        [--release-sha <sha>] [--repo <path>] [--out Docs/recovery/evidence/deployment-latest.json]
import tls from 'node:tls';
import dns from 'node:dns/promises';
import { arg, git, http, writeJson } from './lib/util.mjs';

const admin = arg('admin', 'https://admin.test.kiorly.com'), api = arg('api', 'https://api.test.kiorly.com');
const legacy = arg('legacy-api', 'https://api.test.kiore\u0078.com'), passport = arg('passport', 'https://passport.test.kiorly.com');
const repo = arg('repo', process.cwd()); const out = arg('out', 'Docs/recovery/evidence/deployment-latest.json');
const G = (...a) => git('-C', repo, ...a);
const release = arg('release-sha', G('rev-parse', 'origin/main'));
const host = (u) => new URL(u).hostname;

async function cert(h) {
  return new Promise((res) => { const s = tls.connect({ host: h, port: 443, servername: h, timeout: 10000 }, () => { const c = s.getPeerCertificate();
    res({ authorized: s.authorized, authError: s.authorizationError ?? null, subject: c.subject?.CN, san: c.subjectaltname, issuer: c.issuer?.O, validFrom: c.valid_from, validTo: c.valid_to,
      daysLeft: Math.floor((new Date(c.valid_to) - Date.now()) / 864e5) }); s.end(); });
    s.on('error', (e) => res({ error: e.code ?? e.message })); s.on('timeout', () => { res({ error: 'TIMEOUT' }); s.destroy(); }); });
}
const resolves = async (h) => { try { return { resolves: true, addresses: await dns.resolve4(h) }; } catch (e) { return { resolves: false, error: e.code }; } };
const j = (r) => { try { return JSON.parse(r.text); } catch { return null; } };

const rec = { schema: 1, id: null, at: new Date().toISOString(), targets: { admin, api, legacyApi: legacy, passport } };
// 1. what build is the admin console?
const bid = await http(`${admin}/build-id.json`);
rec.admin = { buildIdMarker: bid.status === 200 ? j(bid) : null, markerStatus: bid.status, buildId: j(bid)?.buildId ?? null, builtAt: j(bid)?.builtAt ?? null, tls: await cert(host(admin)) };
rec.buildId = rec.admin.buildId;
// 2. API: canonical host and legacy host, plus the admin same-origin proxy
async function apiProbe(base) {
  const h = host(base), d = await resolves(h);
  if (!d.resolves) return { host: h, ...d };
  const [live, ready, flags] = await Promise.all([http(`${base}/api/v1/health/live`), http(`${base}/api/v1/health/ready`), http(`${base}/api/v1/flags/effective?market=EG`)]);
  const fl = j(flags)?.flags; const on = fl ? Object.entries(fl).filter(([, v]) => v.enabled).map(([k]) => k) : null;
  return { host: h, ...d, tls: await cert(h), live: live.status, ready: ready.status, headers: { via: live.headers?.via ?? null },
    flags: fl ? { market: j(flags).market, version: j(flags).version, total: Object.keys(fl).length, enabled: on.length, enabledKeys: on, awaitingGate: Object.entries(fl).filter(([, v]) => v.reason === 'AWAITING_GATE').map(([k]) => k) } : { status: flags.status } };
}
rec.api = { canonical: await apiProbe(api), legacy: await apiProbe(legacy), adminProxy: await apiProbe(admin) };
rec.apiVersion = { exposed: false, note: 'No public build/version endpoint on the API; image digest, API commit and migration state are UNVERIFIED without credentials or an authenticated /ops endpoint.' };
// 3. auth configuration (OIDC discovery is public)
const oidc = await http(`${passport}/.well-known/openid-configuration`); const o = j(oidc);
rec.auth = { discoveryStatus: oidc.status, issuer: o?.issuer ?? null, endpoints: o ? Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === 'string' && v.startsWith('http'))) : null,
  jwksStatus: o?.jwks_uri ? (await http(o.jwks_uri)).status : null, pkce: o?.code_challenge_methods_supported ?? null, claims: o?.claims_supported ?? null };
rec.migrationState = { exposed: false, note: 'UNVERIFIED: no unauthenticated migration-state surface.' };
// 4. release comparison. A newer release must never be credited with a pass against an older deployment.
let verdict = 'UNKNOWN', behind = null;
if (rec.buildId && release) {
  if (rec.buildId === release) verdict = 'MATCH';
  else if (G('cat-file', '-t', rec.buildId) && G('merge-base', '--is-ancestor', rec.buildId, release) !== null) {
    const n = G('rev-list', '--count', `${rec.buildId}..${release}`); behind = n === null ? null : Number(n);
    verdict = behind === 0 ? 'MATCH' : 'DEPLOYMENT_OLDER_THAN_RELEASE';
  } else verdict = 'UNRELATED_OR_UNKNOWN_BUILD';
}
rec.releaseCheck = { releaseSha: release, deployedBuild: rec.buildId, verdict, commitsBehind: behind,
  rule: 'Only verdict MATCH permits recording hosted evidence for the release; otherwise cases may only be recorded against the deployed build.' };
rec.id = `dep-${(rec.buildId ?? 'unknown').slice(0, 12)}-${rec.at.replace(/[-:]/g, '').slice(0, 13)}`;
writeJson(out, rec);
const c = rec.api.canonical;
console.log(`deployment ${rec.id}\n  admin build ${rec.buildId?.slice(0, 8)} built ${rec.admin.builtAt}\n  release ${release?.slice(0, 8)} verdict ${verdict}${behind ? ` (${behind} behind)` : ''}\n  canonical API ${c.host}: ${c.resolves === false ? 'DOES NOT RESOLVE' : `live ${c.live} ready ${c.ready}`}\n  legacy API ${rec.api.legacy.host}: ${rec.api.legacy.resolves === false ? 'DOES NOT RESOLVE' : `live ${rec.api.legacy.live} ready ${rec.api.legacy.ready}`}\n  written ${out}`);
process.exit(verdict === 'MATCH' ? 0 : 2);
