#!/usr/bin/env node
// Q-771: read-only pre-deploy check of the separation settings of the Marketplace service (PR 723 boot rules). Answers one question: with this environment, would
// `bootstrapService('marketplace')` pass assertMarketplacePayAdminOwnerConfig + assertProviderPeerConfigured, or refuse to start?
//   node scripts/separation-env-check.mjs --names-file <names-only env file> [--json]
//   node scripts/separation-env-check.mjs --process-env [--json]
// Exit 0 = every check passes, 1 = at least one FAIL (the deployment would not boot), 2 = usage error (unknown or missing flag, unreadable file). No network, no database, no write.
// The flag is `--names-file`, not `--env-file`: Node itself consumes `--env-file` (it loads the file into process.env and exits 9 when it is missing) before this script runs.
// Fail closed: an odd invocation (unknown flag, symlinked path, odd environment) never exits 0 without having run the checks.
// Values are never printed and never stored in the report: the peer URLs, the pair secret and the allow-list are tested for presence only; only the
// non-secret flag values (true/false, inprocess/http) are read, and a bad one is reported as "invalid" without being echoed.
// A names-only env file lists names: `NAME` (present) or `NAME=value` (a flag needs its value; any other name only needs to be non-empty, e.g. `NAME=secretref:/...`).
// The pair secret length (32+ characters, enforced at boot) cannot be judged from names and is NOT checked here: the boot refusal still applies.
// Rules mirror apps/api/src/service-bootstrap.ts (PR 723, 9ac328f8) and the platform port-config / pay-admin-owner-port. PROVIDER_PORTS and SHARED_PORTS are a pinned copy
// of PORT_DEFS (callee PROVIDER / SHARED): re-pin them when a port is added there.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Pinned copy of PORT_DEFS (name -> callee zone) of backend-components pin fe63271f (common/ports/port-definitions.ts), including the generated owner-read-*, owner-write-*,
 * service-handle-* and token ports. Every zone rule below is derived from this one table, so a port can no longer be missing from one list and present in another.
 * Re-pin it when a port is added or its callee changes there.
 */
export const PORT_CALLEES = Object.freeze({
  booking: 'PROVIDER', 'provider-directory': 'PROVIDER', 'owner-read-provider': 'PROVIDER', 'owner-write-provider': 'PROVIDER', 'service-handle-provider': 'PROVIDER',
  'owner-booking-event-reads': 'PROVIDER', 'owner-booking-intent-reads': 'PROVIDER', 'owner-booking-intent-tx': 'PROVIDER', 'owner-provider-directory-reads': 'PROVIDER', 'owner-provider-index-writes': 'PROVIDER',
  'patient-identity': 'SHARED', pay: 'SHARED', 'pay-owner': 'SHARED', 'pay-admin-owner': 'SHARED', 'comms-owner': 'SHARED', 'jit-grant-owner': 'SHARED', 'product-key-owner': 'SHARED',
  'audit-chain-reader': 'SHARED', notify: 'SHARED', 'owner-read-platform': 'SHARED',
  'audit-drain': 'MARKETPLACE', 'owner-read-marketplace': 'MARKETPLACE', 'owner-write-marketplace': 'MARKETPLACE', 'service-handle-marketplace': 'MARKETPLACE',
});
const portsOf = (zone) => Object.keys(PORT_CALLEES).filter((p) => PORT_CALLEES[p] === zone);
/** Ports whose callee is the provider zone: forced remote in this service (providerRemoteEnv), `_REMOTE=false` is refused. */
export const PROVIDER_PORTS = portsOf('PROVIDER');
/** Ports whose callee is the SHARED zone: remote under the global http mode unless flagged false or served. */
export const SHARED_PORTS = portsOf('SHARED');
/** Ports whose callee is this service's own zone (MARKETPLACE): in process unless flagged remote. */
export const MARKETPLACE_PORTS = portsOf('MARKETPLACE');
const ALL_PORTS = Object.keys(PORT_CALLEES);
const PAY_ADMIN = 'pay-admin-owner';
const OP_REMOTE_FLAGS = ['SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE', 'SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE', 'SEPARATION_PORT_NOTIFY_RECEIVEINBOUND_REMOTE'];
const WA = 'WA_CONVERSATION_REMOTE';
const portKey = (p, suffix) => `SEPARATION_PORT_${p.toUpperCase().replace(/-/g, '_')}_${suffix}`;
/** Names whose value is read (non-secret flags). Every other name is tested for presence only. */
export const FLAG_NAMES = new Set(['KIORLY_PORT_TRANSPORT', WA, ...OP_REMOTE_FLAGS, ...ALL_PORTS.flatMap((p) => [portKey(p, 'REMOTE'), portKey(p, 'SERVE')])]);
const PRESENT = '<present>';
const CALLERS = 'SEPARATION_PORT_ALLOWED_CALLERS';
/** The allow-list is reduced to its SHAPE the moment it is read: every non-empty entry becomes `x`, commas stay, so an empty entry stays visible and no caller name is kept. */
const callersShape = (v) => (String(v ?? '').trim() === '' ? '' : String(v).split(',').map((e) => (e.trim() === '' ? '' : 'x')).join(','));

const norm = (v) => String(v ?? '').trim().toLowerCase();
const has = (env, name) => String(env[name] ?? '').trim() !== '';
/** 'true' | 'false' | '' (unset) | null (any other value, never echoed). */
const tri = (env, name) => { const v = norm(env[name]); return v === 'true' || v === 'false' || v === '' ? v : null; };

export function parseEnvFile(text) {
  const out = new Map();
  for (const raw of String(text).split(/\r?\n/)) {
    let l = raw.trim(); if (!l) continue; // a `#` comment line fails the name pattern below and is skipped there
    if (l.startsWith('export ')) l = l.slice(7).trim();
    const eq = l.indexOf('=');
    const name = (eq < 0 ? l : l.slice(0, eq)).trim(); if (!/^[A-Z][A-Z0-9_]*$/.test(name)) continue;
    if (eq < 0) { out.set(name, PRESENT); continue; }
    let v = l.slice(eq + 1).trim(); if (/^(".*"|'.*')$/.test(v)) v = v.slice(1, -1).trim();
    out.set(name, FLAG_NAMES.has(name) ? v : name === CALLERS ? callersShape(v) : (v === '' ? '' : PRESENT)); // a non-flag value is reduced to presence (the allow-list to its shape) the moment it is read
  }
  return out;
}

/** @returns {{ ok: boolean, checks: {id: string, status: 'PASS'|'FAIL', detail: string}[] }} detail names settings only, never a value. */
export function checkEnv(env) {
  const checks = [];
  const add = (id, ok, passMsg, failMsg) => checks.push({ id, status: ok ? 'PASS' : 'FAIL', detail: ok ? passMsg : failMsg });
  const tv = norm(env.KIORLY_PORT_TRANSPORT);
  const transportOk = tv === '' || tv === 'inprocess' || tv === 'http';
  add('TRANSPORT_VALUE', transportOk, 'KIORLY_PORT_TRANSPORT is unset, inprocess or http', 'KIORLY_PORT_TRANSPORT must be inprocess or http (invalid value)');
  const http = tv === 'http';
  const served = (p) => norm(env[portKey(p, 'SERVE')]) === 'true';

  // Provider zone: not in this deployable, so every provider port is remote by construction; an explicit false is refused.
  const badProv = PROVIDER_PORTS.filter((p) => tri(env, portKey(p, 'REMOTE')) === 'false').map((p) => portKey(p, 'REMOTE'));
  // Fail closed on odd values: any port REMOTE/SERVE flag that is not true/false/unset is reported (the boot reads it leniently; this gate does not guess, and never echoes the value).
  const oddPortFlags = ALL_PORTS.flatMap((p) => [portKey(p, 'REMOTE'), portKey(p, 'SERVE')]).filter((n) => tri(env, n) === null);
  add('PROVIDER_PORT_NOT_FALSE', badProv.length === 0, 'no provider port is flagged in process', `${badProv.join(', ')}=false: the provider zone is not in this service, the port cannot be in process`);

  add('PORT_FLAG_VALUES', oddPortFlags.length === 0, 'every per-port REMOTE and SERVE flag is unset, true or false', `${oddPortFlags.join(', ')} must be true or false (invalid value)`);

  // Pay-admin-owner flags (assertPayAdminOwnerBootEnv): strict values, REMOTE and SERVE exclusive, SERVE needs an allow-list.
  const remoteFlag = tri(env, portKey(PAY_ADMIN, 'REMOTE')); const serveFlag = tri(env, portKey(PAY_ADMIN, 'SERVE'));
  add('PAY_ADMIN_OWNER_REMOTE_VALUE', remoteFlag !== null, `${portKey(PAY_ADMIN, 'REMOTE')} is unset, true or false`, `${portKey(PAY_ADMIN, 'REMOTE')} must be true or false (invalid value)`);
  add('PAY_ADMIN_OWNER_SERVE_VALUE', serveFlag !== null, `${portKey(PAY_ADMIN, 'SERVE')} is unset, true or false`, `${portKey(PAY_ADMIN, 'SERVE')} must be true or false (invalid value)`);
  const payRemote = remoteFlag === 'true' ? true : remoteFlag === 'false' ? false : (http && !served(PAY_ADMIN)); // explicit wins; unset follows the global http mode (callee SHARED is not this zone)
  const payServe = serveFlag === 'true';
  add('PAY_ADMIN_OWNER_REMOTE_SERVE', !(payRemote && payServe), 'REMOTE and SERVE are not both on', `${portKey(PAY_ADMIN, 'REMOTE')} and ${portKey(PAY_ADMIN, 'SERVE')} cannot both be true`);
  const callers = callersShape(env[CALLERS]); // already a shape when it came through the CLI; idempotent for a direct call
  const callersOk = !payServe || callers.split(',').every((e) => e !== '') // '' splits to [''], so an unset or blank list fails here too;
  add('PAY_ADMIN_OWNER_SERVE_CALLERS', callersOk, payServe ? 'SEPARATION_PORT_ALLOWED_CALLERS is a non-empty list with no empty entry' : 'not serving, no allow-list needed', `${portKey(PAY_ADMIN, 'SERVE')}=true needs a non-empty SEPARATION_PORT_ALLOWED_CALLERS list (no empty entries)`);

  // Notify per-op flags and the WhatsApp one-cycle flag (assertWaConversationRemote).
  const opVals = Object.fromEntries([...OP_REMOTE_FLAGS, WA].map((n) => [n, tri(env, n)]));
  const badOps = Object.keys(opVals).filter((n) => opVals[n] === null);
  const on = (n) => opVals[n] === 'true';
  const waProblems = []; // an invalid value counts as off here and is reported by OP_FLAG_VALUES
  if (on(WA) && !on(OP_REMOTE_FLAGS[2])) waProblems.push(`${WA}=true needs ${OP_REMOTE_FLAGS[2]}=true`);
  if (on(WA) && !on(OP_REMOTE_FLAGS[0])) waProblems.push(`${WA}=true needs ${OP_REMOTE_FLAGS[0]}=true`);
  if (on(OP_REMOTE_FLAGS[2]) && !on(WA)) waProblems.push(`${OP_REMOTE_FLAGS[2]}=true needs ${WA}=true`);
  add('OP_FLAG_VALUES', badOps.length === 0, 'notify op flags and the WhatsApp cycle flag are unset, true or false', `${badOps.join(', ')} must be true or false (invalid value)`);
  add('WA_CONVERSATION_CYCLE', waProblems.length === 0, 'the WhatsApp conversation cycle flags are consistent', waProblems.join('; '));

  // Which ports end up remote, per callee zone (per-port flag wins; unset follows the global http mode for ports this service does not own; a served port is not remote;
  // a notify op flag makes the notify port remote). Provider ports are always remote and are handled by the PEER_PROVIDER_URL check; pay-admin-owner follows this same rule (payRemote above).
  const isRemote = (p) => {
    const f = tri(env, portKey(p, 'REMOTE'));
    if (f === 'true') return true;
    if (f === 'false') return false;
    return http && PORT_CALLEES[p] !== 'MARKETPLACE' && !served(p);
  };
  const remoteBy = (zone) => portsOf(zone).filter(isRemote);
  const sharedRemote = remoteBy('SHARED');
  if (OP_REMOTE_FLAGS.some(on) && !sharedRemote.includes('notify')) sharedRemote.push('notify');
  const marketRemote = remoteBy('MARKETPLACE');

  // Peers and pair secret: names only.
  add('PEER_PROVIDER_URL', has(env, 'SEPARATION_PEER_PROVIDER_URL'), 'SEPARATION_PEER_PROVIDER_URL is present', 'SEPARATION_PEER_PROVIDER_URL is missing (every provider port is remote in this service)');
  add('PEER_SHARED_URL', sharedRemote.length === 0 || has(env, 'SEPARATION_PEER_SHARED_URL'), sharedRemote.length ? `SEPARATION_PEER_SHARED_URL is present (remote shared ports: ${sharedRemote.join(', ')})` : 'no shared port is remote, no SHARED peer needed', `SEPARATION_PEER_SHARED_URL is missing (remote shared ports: ${sharedRemote.join(', ')})`);
  add('PEER_MARKETPLACE_URL', marketRemote.length === 0 || has(env, 'SEPARATION_PEER_MARKETPLACE_URL'), marketRemote.length ? `SEPARATION_PEER_MARKETPLACE_URL is present (remote marketplace-callee ports: ${marketRemote.join(', ')})` : 'no marketplace-callee port is remote, no MARKETPLACE peer needed', `SEPARATION_PEER_MARKETPLACE_URL is missing (remote marketplace-callee ports: ${marketRemote.join(', ')})`);
  const secretOk = has(env, 'SEPARATION_PORT_SECRET') || has(env, 'SEPARATION_PORT_SECRET_PREVIOUS');
  add('PAIR_SECRET', secretOk, 'SEPARATION_PORT_SECRET (or _PREVIOUS) is present (32+ characters is not checked here)', 'SEPARATION_PORT_SECRET is missing (secret reference, 32+ characters)');
  const payMissing = payRemote ? [!has(env, 'SEPARATION_PEER_SHARED_URL') && 'SEPARATION_PEER_SHARED_URL', !secretOk && 'SEPARATION_PORT_SECRET'].filter(Boolean) : [];
  add('PAY_ADMIN_OWNER_PEER', payMissing.length === 0, payRemote ? 'pay-admin-owner client is remote and its peer URL and secret are present' : 'pay-admin-owner is not remote (local mode): no client needed', `${portKey(PAY_ADMIN, 'REMOTE')} is on (explicit or via global http) but not configured: ${payMissing.join(', ')}`);

  return { ok: checks.every((c) => c.status === 'PASS'), checks };
}

export function renderTable(report) {
  const w = Math.max(...report.checks.map((c) => c.id.length), 5);
  const rows = report.checks.map((c) => `${c.status.padEnd(4)}  ${c.id.padEnd(w)}  ${c.detail}`);
  return [`${'STAT'}  ${'CHECK'.padEnd(w)}  DETAIL`, ...rows, '', report.ok ? 'RESULT: PASS (the Marketplace service would pass these boot checks; values and the 32-character secret length were not examined)' : `RESULT: FAIL (${report.checks.filter((c) => c.status === 'FAIL').length} check(s) would stop the boot)`].join('\n');
}

const FLAGS = new Set(['--names-file', '--process-env', '--json']);
const USAGE = 'usage: separation-env-check.mjs (--names-file <names-only file> | --process-env) [--json]';

export function runCli(argv, processEnv = process.env, write = (s) => process.stdout.write(`${s}\n`)) {
  const json = argv.includes('--json'); const useProc = argv.includes('--process-env'); const fi = argv.indexOf('--names-file');
  const file = fi >= 0 ? argv[fi + 1] : undefined;
  // Positional values: only the one that follows --names-file. Every other token must be a known flag, else usage error (an ignored flag could hide a typo of --process-env).
  const stray = argv.filter((a, i) => !(FLAGS.has(a) || (fi >= 0 && i === fi + 1)));
  if (stray.length || (!useProc && fi < 0) || (useProc && fi >= 0) || (fi >= 0 && (!file || file.startsWith('--')))) { write(USAGE); return 2; }
  let env;
  if (useProc) { env = {}; for (const [k, v] of Object.entries(processEnv)) if (/^(SEPARATION_|KIORLY_PORT_TRANSPORT$|WA_CONVERSATION_REMOTE$)/.test(k)) env[k] = FLAG_NAMES.has(k) ? v : k === CALLERS ? callersShape(v) : (String(v ?? '').trim() === '' ? '' : PRESENT); }
  else { try { env = Object.fromEntries(parseEnvFile(fs.readFileSync(file, 'utf8'))); } catch { write('cannot read the names file'); return 2; } }
  const report = checkEnv(env);
  write(json ? JSON.stringify(report, null, 2) : renderTable(report));
  return report.ok ? 0 : 1;
}

/** True when this module is the process entry point, also through a symlinked path (compare real paths; an unresolvable argv[1] is not the entry point). */
export function isEntryPoint(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (!argv1) return false;
  try { return fs.realpathSync(path.resolve(argv1)) === fs.realpathSync(fileURLToPath(moduleUrl)); } catch { return false; }
}
if (isEntryPoint()) process.exit(runCli(process.argv.slice(2)));
