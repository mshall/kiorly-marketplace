/**
 * Deployment environment name. KIORLY_ENV is canonical; KIOREX_ENV is still read for task definitions not yet re-pointed (owner action in Docs/recovery/PROVIDER_RENAME_PLAN.md).
 * Fail-safe: if EITHER variable names a production-like environment the process is treated as production-like.
 * TODO-REMOVE 2027-03-31: drop the legacy variable once every task definition sets KIORLY_ENV.
 */
const PRODUCTION_LIKE = ['prod', 'pilot'];
const norm = (v: string | undefined) => String(v ?? '').toLowerCase();

export function isProductionLikeEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return PRODUCTION_LIKE.includes(norm(env.KIORLY_ENV)) || PRODUCTION_LIKE.includes(norm(env.KIOREX_ENV));
}
