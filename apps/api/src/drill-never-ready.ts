/**
 * DRILL ONLY (W287, G13 case H): this file exists on branches named `drill/...` and never on main.
 * The readiness endpoint never answers 200: the release job's smoke check on /api/v1/health/ready must FAIL, so the
 * "failed deployment is detected and not promoted healthy" path of the release workflow can be rehearsed on TEST.
 * Liveness stays untouched on purpose (the container starts and stays up; only readiness is wrong), no data is read or written,
 * there is no migration in this branch. Recovery is a re-release of the previous pinned tag.
 */
export const DRILL_READY_PATHS: readonly string[] = ['/api/v1/health/ready', '/api/v1/health/ready/'];

export function drillNeverReady(req: { method?: string; path?: string; url?: string }, res: { status: (c: number) => { json: (b: unknown) => void } }, next: () => void): void {
  const p = (req.path ?? req.url ?? '').split('?')[0];
  if (DRILL_READY_PATHS.includes(p)) { res.status(503).json({ status: 'DRILL_NEVER_READY', message: 'rehearsal drill branch: readiness is deliberately never 200' }); return; }
  next();
}
