/**
 * V5 closure: exhaustive workspace-isolation matrix over the committed admin route inventory
 * (every operation x the three Control Center super roles). Pure functions, no DB, synthetic role arrays only.
 * Complements the live HTTP tests; guards against a route being added to the wrong workspace class.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { classifyAdminRoute, adminClassToWorkspace, SHARED_PREFIXES } from '@kiorly/platform/auth/admin-route-classification';
import { canAccessWorkspace } from '@kiorly/platform/auth/internal-roles';
import { OPS_PATH_WORKSPACE } from '@kiorly/platform/auth/control-center-workspaces';

type Op = { route: string; method: string; class: string };
const ops = (JSON.parse(readFileSync(resolve(__dirname, '../../../../Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json'), 'utf8')) as { operations: Op[] }).operations;
const env = {} as NodeJS.ProcessEnv;

function reach(role: string, route: string): boolean | 'unclassified' {
  const c = classifyAdminRoute(route);
  if (!c) return 'unclassified';
  const ws = adminClassToWorkspace(c.class);
  if (!ws) return true; // SHARED / PUBLIC: governed by flagOwner / @Roles / ABAC, not workspace
  return canAccessWorkspace([role], ws, env);
}

describe('workspace isolation matrix over the full admin inventory', () => {
  it('inventory class equals live classification and nothing is unclassified', () => {
    const bad = ops.filter((o) => classifyAdminRoute(o.route)?.class !== o.class).map((o) => `${o.method} ${o.route}`);
    expect(bad).toEqual([]);
  });
  it('business_super_admin reaches no MARKETPLACE or GLOBAL route', () => {
    const leaks = ops.filter((o) => (o.class === 'MARKETPLACE' || o.class === 'GLOBAL') && reach('business_super_admin', o.route) === true);
    expect(leaks.map((o) => o.route)).toEqual([]);
  });
  it('marketplace_super_admin reaches no BUSINESS or GLOBAL route', () => {
    const leaks = ops.filter((o) => (o.class === 'BUSINESS' || o.class === 'GLOBAL') && reach('marketplace_super_admin', o.route) === true);
    expect(leaks.map((o) => o.route)).toEqual([]);
  });
  it('each product super reaches every route of its own workspace', () => {
    const miss = [
      ...ops.filter((o) => o.class === 'BUSINESS' && reach('business_super_admin', o.route) !== true),
      ...ops.filter((o) => o.class === 'MARKETPLACE' && reach('marketplace_super_admin', o.route) !== true),
    ];
    expect(miss.map((o) => o.route)).toEqual([]);
  });
  it('platform_owner reaches every workspace route', () => {
    expect(ops.filter((o) => reach('platform_owner', o.route) !== true).map((o) => o.route)).toEqual([]);
  });
  it('ops console path map: product supers never share a path with the other workspace', () => {
    for (const [p, ws] of OPS_PATH_WORKSPACE) {
      if (ws === 'business') expect(canAccessWorkspace(['marketplace_super_admin'], ws, env)).toBe(false);
      if (ws === 'marketplace') expect(canAccessWorkspace(['business_super_admin'], ws, env)).toBe(false);
      if (ws === 'global') {
        expect(canAccessWorkspace(['marketplace_super_admin'], ws, env)).toBe(false);
        expect(canAccessWorkspace(['business_super_admin'], ws, env)).toBe(false);
      }
      expect(p.startsWith('/')).toBe(true);
    }
  });
});

describe('lint script SHARED_PREFIXES parity (the lint copy generates the committed inventory)', () => {
  it('every SHARED prefix of the guard is present in lint-admin-route-classification.mjs', () => {
    const lint = readFileSync(resolve(__dirname, '../../scripts/lint-admin-route-classification.mjs'), 'utf8');
    const missing = SHARED_PREFIXES.map(([p]) => p).filter((p) => !lint.includes(`'${p}'`));
    expect(missing).toEqual([]);
  });
});
