#!/usr/bin/env node
// Boot check: fail fast when the service role is unset or invalid. This repository builds ONE deployable, the marketplace service (the provider service is built in
// kiorly-provider-services), so the only valid KIORLY_SERVICE_ROLE is `marketplace`. docker-entrypoint.mjs falls back to main.js for an unset or unknown role, which hides a
// mis-set image; this check refuses it. No dependencies (runs in the cheap `boot-check` job of ci-required and in the unit-less self-test .github/ci/test-boot-check.sh).
//   node .github/ci/boot-check.mjs            check process.env.KIORLY_SERVICE_ROLE
//   node .github/ci/boot-check.mjs --static   also check the image and deploy contract (Dockerfile.service, deploy workflow, entrypoint)
//   node .github/ci/boot-check.mjs --compose <dir> [--env test]   check the rendered compose environment of platform-api, platform-jobs and platform-provider against the
//                                             start-up checks of each role (the TEST crash loop of 23 Dec: a marketplace container without SEPARATION_PEER_PROVIDER_URL)
// Exit 0 = ok, 1 = unset or invalid role / broken contract. Messages never print any other env value.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VALID_ROLES = ['marketplace'];

/** @returns {{ ok: boolean, role: string, reason?: string }} */
export function checkServiceRole(env = process.env) {
  const raw = env.KIORLY_SERVICE_ROLE;
  if (raw === undefined || raw.trim() === '') return { ok: false, role: '', reason: 'KIORLY_SERVICE_ROLE is unset or empty (the entrypoint would silently fall back to main.js)' };
  const role = raw.trim().toLowerCase();
  if (!VALID_ROLES.includes(role)) return { ok: false, role, reason: `KIORLY_SERVICE_ROLE="${role}" is invalid: this repository serves only ${VALID_ROLES.join('|')}` };
  return { ok: true, role };
}

/** Static contract of the image and its deploy: the role cannot reach production unset or as another value. @returns {string[]} problems */
export function checkStaticContract(root) {
  const read = (p) => readFileSync(join(root, p), 'utf8');
  const bad = [];
  const docker = read('apps/api/Dockerfile.service');
  if (!/^ENV\s+KIORLY_SERVICE_ROLE=\$\{SERVICE_ROLE\}/m.test(docker)) bad.push('Dockerfile.service no longer sets ENV KIORLY_SERVICE_ROLE=${SERVICE_ROLE}');
  if (!/case "\$\{SERVICE_ROLE\}" in marketplace\) ;; \*\) .*exit 1/.test(docker)) bad.push('Dockerfile.service no longer rejects every SERVICE_ROLE except marketplace at build time');
  const deploy = read('.github/workflows/deploy-kx-test-services.yml');
  const roles = [...deploy.matchAll(/^\s*SERVICE_ROLE=(\S+)\s*$/gm)].map((m) => m[1]);
  if (!roles.length) bad.push('deploy-kx-test-services.yml passes no SERVICE_ROLE build-arg');
  // the provider image is built in kiorly-provider-services: a SERVICE_ROLE=provider build-arg here would fail Dockerfile.service, so report it before the deploy does
  const unknown = roles.filter((r) => !VALID_ROLES.includes(r) && r !== 'provider');
  if (unknown.length) bad.push(`deploy-kx-test-services.yml passes an unknown SERVICE_ROLE: ${unknown.join(',')}`);
  if (!/marketplace:\s*"main-marketplace\.js"/.test(read('apps/api/docker-entrypoint.mjs'))) bad.push('docker-entrypoint.mjs no longer maps marketplace to main-marketplace.js');
  return bad;
}

/** Compose services checked and the role each one boots as. */
export const COMPOSE_SERVICES = { 'platform-api': 'marketplace', 'platform-jobs': 'marketplace', 'platform-provider': 'provider' };
/** SEPARATION_PORT_SECRET comes from the product secret bag (platform.env, rendered on the host), never from git: the check assumes a 32+ character value and cannot prove the bag holds it. */
const DUMMY_SECRET = 'x'.repeat(40);

/** Environment of one compose service from the base file and the optional per-environment override (no YAML dependency: flow map `environment: { K: "v" }` or block map). */
export function composeEnvironment(texts, service, interpolation = {}) {
  const env = {};
  let found = false;
  for (const text of texts) {
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((l) => new RegExp(`^  ${service}:(\\s|$)`).test(l));
    if (start < 0) continue;
    found = true;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) if (/^  \S/.test(lines[i]) || /^\S/.test(lines[i])) { end = i; break; }
    const block = lines.slice(start, end);
    const first = lines[start].replace(`${service}:`, '');
    const flowOf = (src) => { const m = src.match(/environment:\s*\{(.*)\}/); return m ? m[1] : undefined; };
    let pairs = [];
    const inline = flowOf(first) ?? block.map((l) => flowOf(l)).find((x) => x !== undefined);
    if (inline !== undefined) pairs = [...inline.matchAll(/([A-Z][A-Z0-9_]*)\s*:\s*("([^"]*)"|[^,}\s]+)/g)].map((m) => [m[1], m[3] ?? m[2]]);
    else {
      const at = block.findIndex((l) => /^\s+environment:\s*$/.test(l));
      if (at >= 0) {
        const indent = block[at].match(/^\s*/)[0].length;
        for (const l of block.slice(at + 1)) {
          const ind = l.match(/^\s*/)[0].length;
          if (l.trim() && ind <= indent) break;
          const m = l.match(/^\s+([A-Z][A-Z0-9_]*)\s*:\s*(.*?)\s*(#.*)?$/);
          if (m) pairs.push([m[1], m[2].replace(/^"(.*)"$/, '$1')]);
        }
      }
    }
    for (const [k, v] of pairs) env[k] = v.replace(/\$\{([A-Z0-9_]+)(?::-([^}]*))?\}/g, (_x, n, d) => interpolation[n] ?? d ?? '');
  }
  return found ? env : undefined;
}

/** Start-up requirements of a role, from service-bootstrap.ts (marketplace) and provider-bootstrap.ts + assertPortTransportConfig (provider). @returns {string[]} problems */
export function checkComposeBoot(service, role, env) {
  const bad = [];
  if (!env) return [`${service}: service not found in the compose files`];
  const need = (k, why) => { if (!(env[k] ?? '').trim()) bad.push(`${service}: ${k} is not set (${why})`); };
  if ((env.KIORLY_SERVICE_ROLE ?? '').trim().toLowerCase() !== role) bad.push(`${service}: KIORLY_SERVICE_ROLE must be ${role}, found "${env.KIORLY_SERVICE_ROLE ?? ''}"`);
  const url = (k) => { if ((env[k] ?? '').trim() && !/^https?:\/\/[^\s/]+/.test(env[k].trim())) bad.push(`${service}: ${k} is not an http(s) URL`); };
  if (role === 'marketplace') { need('SEPARATION_PEER_PROVIDER_URL', 'every provider port is remote in the marketplace service; the start fails closed without it'); url('SEPARATION_PEER_PROVIDER_URL'); }
  if (role === 'provider') {
    const remote = Object.keys(env).filter((k) => /^SEPARATION_PORT_.+_REMOTE$/.test(k) && env[k].trim().toLowerCase() === 'true');
    if (remote.length) { need('SEPARATION_PEER_MARKETPLACE_URL', `remote ports are on: ${remote.join(', ')}`); url('SEPARATION_PEER_MARKETPLACE_URL'); }
  }
  return bad;
}

/** Reads <dir>/docker-compose.yml plus <dir>/<env>/docker-compose.override.yml and checks every service of COMPOSE_SERVICES. @returns {string[]} problems */
export function checkComposeDir(dir, envName = 'test') {
  const texts = [join(dir, 'docker-compose.yml'), join(dir, envName, 'docker-compose.override.yml')].filter((f) => existsSync(f)).map((f) => readFileSync(f, 'utf8'));
  if (!texts.length) return [`no docker-compose.yml under ${dir}`];
  return Object.entries(COMPOSE_SERVICES).flatMap(([svc, role]) => checkComposeBoot(svc, role, composeEnvironment(texts, svc)));
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) {
  const argv = process.argv;
  const composeAt = argv.indexOf('--compose');
  if (composeAt > 0) {
    const envAt = argv.indexOf('--env');
    const bad = checkComposeDir(argv[composeAt + 1], envAt > 0 ? argv[envAt + 1] : 'test');
    if (bad.length) { for (const p of bad) console.error(`::error::boot check (compose): ${p}`); process.exit(1); }
    console.log(`boot check ok: compose environment of ${Object.keys(COMPOSE_SERVICES).join(', ')} satisfies the start-up checks (SEPARATION_PORT_SECRET comes from the secret bag: UNVERIFIED here)`);
    process.exit(0);
  }
  const r = checkServiceRole();
  const problems = r.ok ? [] : [r.reason];
  if (process.argv.includes('--static')) problems.push(...checkStaticContract(join(dirname(self), '..', '..')));
  if (problems.length) { for (const p of problems) console.error(`::error::boot check: ${p}`); process.exit(1); }
  console.log(`boot check ok: service role ${r.role}`);
}
