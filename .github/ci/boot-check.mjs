#!/usr/bin/env node
// Boot check: fail fast when the service role is unset or invalid. This repository builds ONE deployable, the marketplace service (the provider service is built in
// kiorly-provider-services), so the only valid KIORLY_SERVICE_ROLE is `marketplace`. docker-entrypoint.mjs falls back to main.js for an unset or unknown role, which hides a
// mis-set image; this check refuses it. No dependencies (runs in the cheap `boot-check` job of ci-required and in the unit-less self-test .github/ci/test-boot-check.sh).
//   node .github/ci/boot-check.mjs            check process.env.KIORLY_SERVICE_ROLE
//   node .github/ci/boot-check.mjs --static   also check the image and deploy contract (Dockerfile.service, deploy workflow, entrypoint)
// Exit 0 = ok, 1 = unset or invalid role / broken contract. Messages never print any other env value.
import { readFileSync, realpathSync } from 'node:fs';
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

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) {
  const r = checkServiceRole();
  const problems = r.ok ? [] : [r.reason];
  if (process.argv.includes('--static')) problems.push(...checkStaticContract(join(dirname(self), '..', '..')));
  if (problems.length) { for (const p of problems) console.error(`::error::boot check: ${p}`); process.exit(1); }
  console.log(`boot check ok: service role ${r.role}`);
}
