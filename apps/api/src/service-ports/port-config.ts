import type { PortName } from './port-contract';

/**
 * Per-port flags, ALL default OFF (in-process adapter stays the default). Environment flags, not control-plane catalogue entries: stage 4 keeps the shared
 * flag catalogue untouched; they map 1:1 to ops flags `separation.port.<name>.remote` when the control plane registers them.
 *   SEPARATION_PORT_<NAME>_REMOTE=true   this service calls the port over signed HTTP instead of in process (caller side)
 *   SEPARATION_PORT_<NAME>_SERVE=true    this service answers the port over signed HTTP (callee side)
 * Peer address and secret (names only here; values come from the secret store, never from the repository):
 *   SEPARATION_PEER_<ZONE>_URL           base URL of the callee service (PROVIDER, MARKETPLACE, SHARED)
 *   SEPARATION_PORT_SECRET               pair secret shared by the two services (rotation: SEPARATION_PORT_SECRET_PREVIOUS is also accepted when verifying)
 *   SEPARATION_PORT_CALLER               this service's name in the signature key id (default: KIORLY_SERVICE_ROLE or "all")
 */
export type Env = Record<string, string | undefined>;
const envName = (port: PortName) => port.toUpperCase().replace(/-/g, '_');
const on = (v: string | undefined) => (v ?? '').trim().toLowerCase() === 'true';
export const isPortRemote = (port: PortName, env: Env = process.env) => on(env[`SEPARATION_PORT_${envName(port)}_REMOTE`]);
export const isPortServed = (port: PortName, env: Env = process.env) => on(env[`SEPARATION_PORT_${envName(port)}_SERVE`]);
export const peerUrl = (zone: string, env: Env = process.env) => (env[`SEPARATION_PEER_${zone}_URL`] ?? '').trim().replace(/\/$/, '') || undefined;
export const portSecrets = (env: Env = process.env) => [env.SEPARATION_PORT_SECRET, env.SEPARATION_PORT_SECRET_PREVIOUS].map((s) => (s ?? '').trim()).filter((s) => s.length >= 32);
export const callerName = (env: Env = process.env) => (env.SEPARATION_PORT_CALLER ?? env.KIORLY_SERVICE_ROLE ?? 'all').trim() || 'all';
