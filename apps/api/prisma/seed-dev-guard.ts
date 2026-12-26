/**
 * W598 A-02: allow-list for the DEV-ONLY branches of prisma/seed.ts (placeholder gate evidence, published dev partner secrets, dev product keys).
 * They used to run whenever NODE_ENV was not exactly "production", so an unset or misspelt variable fell through to them.
 * Now they run only when the deployment is DECLARED non-production (KIORLY_ENV or ENV_TAG), or, when nothing is declared, NODE_ENV is development or test
 * or the database is on this machine. A declared production or unknown name never runs them.
 */
const PROD = new Set(['prod', 'production', 'prd', 'live']);
const NON_PROD = new Set(['dev', 'development', 'local', 'test', 'testing', 'staging', 'stage', 'demo', 'qa', 'sandbox', 'preview']);

function loopback(url?: string): boolean {
  if (!url) return false;
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch {
    return false;
  }
}

export function devSeedAllowed(env: Record<string, string | undefined> = process.env): boolean {
  const declared = ['KIORLY_ENV', 'ENV_TAG'].map((k) => env[k]?.trim().toLowerCase()).filter((v): v is string => Boolean(v));
  if (declared.some((v) => PROD.has(v))) return false;
  if (declared.length) return declared.every((v) => NON_PROD.has(v));
  const nodeEnv = (env.NODE_ENV ?? '').trim().toLowerCase();
  return nodeEnv === 'development' || nodeEnv === 'test' || loopback(env.DATABASE_URL);
}
