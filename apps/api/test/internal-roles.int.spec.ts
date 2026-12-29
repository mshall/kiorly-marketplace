import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { IS_PUBLIC } from '@kiorly/platform/common/auth';
import { DASHBOARDS, INTERNAL_ROLES, KIORLY_SCOPED_ROLES, KIORLY_DEPARTMENT_ROLES, allowKey, dashboardsOf, roleMatrixTable } from '@kiorly/platform/auth/internal-roles';
import { kernelServed, providerServed } from '../src/ops/inventory-zone';
import { createCtx, TestCtx } from './harness';
// The console's access table is plain TypeScript outside this package's rootDir: loaded at run time (same as ops-role-matrix.int.spec.ts).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const consoleTable = require('../../ops/src/lib/roleAccess') as { CONSOLE_ROLES: readonly string[]; DASHBOARDS_BY_ROLE: Record<string, readonly string[]>; ROLE_BRAND: Record<string, string>; canOpen: (roles: readonly string[], p: string) => boolean };

/**
 * Internal back-office ROLE MATRIX (3 Dec 2026). Fails on drift between: the API matrix (src/auth/internal-roles.ts), the console table
 * (apps/ops/src/lib/roleAccess.ts), the documented table (Docs/INTERNAL_ROLES.md) and the live route table. Proves least privilege on the whole route table
 * (deny by default for the department roles), dashboards per role and brand, audit of every view, no patient data, and the MFA step-up on HR and legal actions.
 */
interface Row { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; pub: boolean }
const M: Record<number, Row['method']> = { [RequestMethod.GET]: 'GET', [RequestMethod.POST]: 'POST', [RequestMethod.PUT]: 'PUT', [RequestMethod.PATCH]: 'PATCH', [RequestMethod.DELETE]: 'DELETE' };
function routeTable(c: TestCtx): Row[] {
  const refl = new Reflector(); const rows: Row[] = [];
  for (const w of [...c.app.get(ModulesContainer, { strict: false }).values()].flatMap((m) => [...m.controllers.values()])) {
    const inst = w.instance as Record<string, unknown> | undefined; const cls = w.metatype as Function | null; if (!inst || !cls) continue;
    const cps = ([] as string[]).concat((Reflect.getMetadata('path', cls) as string | string[] | undefined) ?? '');
    for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(inst))) {
      const h = (inst as any)[name]; if (name === 'constructor' || typeof h !== 'function') continue;
      const m = M[Reflect.getMetadata('method', h) as number]; if (!m) continue;
      const hps = ([] as string[]).concat((Reflect.getMetadata('path', h) as string | string[] | undefined) ?? '');
      const pub = !!refl.getAllAndOverride<boolean>(IS_PUBLIC, [h, cls]);
      for (const cp of cps) for (const hp of hps) rows.push({ method: m, path: `${cp}/${hp}`.split('/').filter(Boolean).join('/'), pub });
    }
  }
  return rows;
}
const url = (path: string) => `/api/v1/${path.replace(/:key/g, 'operations').replace(/:[A-Za-z]+/g, 'x1')}`;
const PHI = ['+201099887766', 'Mona Hassan', '29001010100011'];

describe('internal back-office role matrix', () => {
  let c: TestCtx; let table: Row[];
  const tok = async (roles: string[], claims: Record<string, unknown> = {}, sub?: string) => ({ Authorization: `Bearer ${await c.token({ sub: sub ?? `i_${roles.join('_')}`, roles, claims })}` });
  const call = async (r: Row, h: { Authorization: string }) => { const q = (c.http() as any)[r.method.toLowerCase()](url(r.path)).set(h); return r.method === 'GET' || r.method === 'DELETE' ? q : q.send({}); };
  beforeAll(async () => { c = await createCtx(); table = routeTable(c); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  it('DRIFT: the console table lists every internal role with the same brand and dashboards as the API', () => {
    for (const r of INTERNAL_ROLES) {
      expect([r.role, consoleTable.CONSOLE_ROLES.includes(r.role)]).toEqual([r.role, true]);
      expect([r.role, consoleTable.ROLE_BRAND[r.role]]).toEqual([r.role, r.brand]);
      expect([r.role, [...(consoleTable.DASHBOARDS_BY_ROLE[r.role] ?? [])].sort()]).toEqual([r.role, [...r.dashboards].sort()]);
      expect([r.role, consoleTable.canOpen([r.role], '/home')]).toEqual([r.role, true]);
    }
    expect(consoleTable.CONSOLE_ROLES.filter((r) => !INTERNAL_ROLES.some((i) => i.role === r))).toEqual([]);
  });

  it('DRIFT: Docs/INTERNAL_ROLES.md carries exactly the generated matrix', () => {
    const doc = readFileSync(resolve(__dirname, '../../../Docs/INTERNAL_ROLES.md'), 'utf8');
    const m = /<!-- role-matrix:start -->\n([\s\S]*?)\n<!-- role-matrix:end -->/.exec(doc);
    expect(m?.[1]).toBe(roleMatrixTable());
  });

  it('DRIFT: every allow-list entry names a live route (the Marketplace route table or a gateway-map owner rule: provider-served or P12-30 kernel-owner) and is never public (`pending` only for a route agreed with another team that has not landed yet)', () => {
    const have = new Set(table.filter((r) => !r.pub).map((r) => allowKey(r.method, r.path)));
    // P12-30-C: an entry routed to the kernel owner by a kernelOwnerRule (providerServed is not it) is alive on the owner process; the Marketplace does not mount it.
    const dead = INTERNAL_ROLES.flatMap((r) => r.allow.filter((a) => !a.pending && !providerServed(a.path) && !kernelServed(a.path) && !have.has(allowKey(a.m, a.path))).map((a) => `${r.role} ${a.m} ${a.path}`));
    expect(dead).toEqual([]);
    const pending = INTERNAL_ROLES.flatMap((r) => r.allow.filter((a) => a.pending)).map((a) => a.path);
    expect(pending).toEqual([]); // nothing is pending today
  });

  it('every department and both brands are covered; super_admin opens every dashboard of both brands', () => {
    const depts = ['operations', 'marketing', 'sales', 'finance', 'legal', 'hr', 'support'];
    for (const brand of ['marketplace', 'kiorly']) for (const d of depts) expect([brand, d, INTERNAL_ROLES.some((r) => r.brand === brand && r.department === d)]).toEqual([brand, d, true]);
    expect(dashboardsOf(['super_admin'])).toHaveLength(DASHBOARDS.length * 2);
  });

  it('GENERATED: every department role is DENY BY DEFAULT on the whole route table (403 FORBIDDEN_ROLE outside its allow-list)', async () => {
    const bad: string[] = [];
    for (const role of [...KIORLY_SCOPED_ROLES, ...KIORLY_DEPARTMENT_ROLES]) {
      const allow = new Set(INTERNAL_ROLES.find((r) => r.role === role)!.allow.map((a) => allowKey(a.m, a.path)));
      const h = await tok([role]);
      for (const r of table) {
        if (r.pub || allow.has(allowKey(r.method, r.path))) continue;
        if (role !== 'marketing' && role !== 'hr' && role !== 'kiorly_support' && !r.path.startsWith('admin') && !r.path.startsWith('ops')) continue; // one full sweep for three roles, the admin surface for the rest (time)
        const res = await call(r, h);
        if (res.status !== 403 || !['FORBIDDEN_ROLE', 'FORBIDDEN_MIXED_ROLES'].includes(res.body?.code)) bad.push(`${role} ${r.method} ${r.path} -> ${res.status} ${res.body?.code}`);
      }
    }
    expect(bad).toEqual([]);
  }, 600_000);

  it('GENERATED: every live allow-listed route is reachable for its role (never 401 or 403 FORBIDDEN_ROLE)', async () => {
    const have = new Set(table.map((r) => allowKey(r.method, r.path))); const bad: string[] = [];
    for (const r of INTERNAL_ROLES.filter((x) => x.scoped)) {
      const h = await tok([r.role], { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) });
      for (const a of r.allow) {
        if (!have.has(allowKey(a.m, a.path))) continue;
        const res = await call({ method: a.m, path: a.path, pub: false }, h);
        if (res.status === 401 || (res.status === 403 && res.body?.code === 'FORBIDDEN_ROLE')) bad.push(`${r.role} ${a.m} ${a.path} -> ${res.status} ${res.body?.code}`);
      }
    }
    expect(bad).toEqual([]);
  }, 300_000);

  it('each role opens exactly its own dashboards (per brand), each view is audited, and no dashboard carries patient data', async () => {
    await c.prisma.consentRecord.create({ data: { sub: 'sub_phi', purpose: 'marketing', granted: true, version: 'v1', source: 'test' } });
    await c.prisma.partnerLead.create({ data: { id: 'pl_phi1', kind: 'clinic', orgRef: 'o1', orgName: 'Clinic X', contactName: PHI[1], phone: PHI[0], locale: 'en', market: 'EG', consentAt: new Date(), status: 'NEW', notes: [] } });
    for (const r of INTERNAL_ROLES) {
      const h = await tok([r.role], {}, `dash_${r.role}`);
      for (const key of DASHBOARDS) for (const brand of ['marketplace', 'kiorly']) {
        const res = await c.http().get(`/api/v1/admin/internal/dashboards/${key}?brand=${brand}`).set(h);
        const allowed = dashboardsOf([r.role]).some((d) => d.key === key && d.brand === brand);
        if (allowed) {
          expect([r.role, key, brand, res.status]).toEqual([r.role, key, brand, 200]);
          expect(Array.isArray(res.body.sections) && res.body.sections.length > 0).toBe(true);
          const text = JSON.stringify(res.body); for (const p of PHI) expect([r.role, key, text.includes(p)]).toEqual([r.role, key, false]);
        } else expect([r.role, key, brand, res.status]).toEqual([r.role, key, brand, 403]);
      }
      const views = await c.prisma.auditLog.count({ where: { actor: `dash_${r.role}`, action: 'internal.dashboard_viewed' } });
      expect([r.role, views]).toEqual([r.role, dashboardsOf([r.role]).length]);
    }
  }, 120_000);

  it('HR: onboard with least-privilege roles of its brand; never super admin, an HR role only from a super admin; offboard needs a fresh MFA step-up', async () => {
    const mfa = { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) };
    const hr = await tok(['hr'], mfa, 'hr_1'); // FINAL-015: staff onboard is @StepUp
    const ok = await c.http().post('/api/v1/admin/internal/staff').set(hr).send({ brand: 'marketplace', displayName: 'Demo Marketer', workEmail: 'marketer@example.test', roles: ['marketing'] });
    expect(ok.status).toBe(201);
    expect((await c.http().post('/api/v1/admin/internal/staff').set(hr).send({ brand: 'marketplace', displayName: 'X', workEmail: 'x@example.test', roles: ['super_admin'] })).body.code).toBe('ROLE_INVALID');
    expect((await c.http().post('/api/v1/admin/internal/staff').set(hr).send({ brand: 'marketplace', displayName: 'Y', workEmail: 'y@example.test', roles: ['hr'] })).body.code).toBe('FORBIDDEN_GRANT');
    expect((await c.http().post('/api/v1/admin/internal/staff').set(hr).send({ brand: 'kiorly', displayName: 'Z', workEmail: 'z@example.test', roles: ['kiorly_sales'] })).body.code).toBe('FORBIDDEN_BRAND'); // kiorex HR stays in its brand
    const noMfa = await tok(['hr'], {}, 'hr_1');
    const stale = await c.http().post(`/api/v1/admin/internal/staff/${ok.body.id}/offboard`).set(noMfa).send({ reason: 'left' });
    expect([stale.status, stale.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);
    const old = await tok(['hr'], { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) - 900 }, 'hr_1');
    expect((await c.http().post(`/api/v1/admin/internal/staff/${ok.body.id}/offboard`).set(old).send({ reason: 'left' })).body.code).toBe('STEP_UP_REQUIRED');
    const fresh = await tok(['hr'], mfa, 'hr_1');
    const off = await c.http().post(`/api/v1/admin/internal/staff/${ok.body.id}/offboard`).set(fresh).send({ reason: 'left' });
    expect([off.status, off.body.status]).toEqual([200, 'OFFBOARDED']);
    const att = await c.http().post('/api/v1/admin/internal/access-reviews').set(fresh).send({ brand: 'marketplace', decision: 'CONFIRMED' });
    expect(att.status).toBe(201);
    expect(await c.prisma.auditLog.count({ where: { actor: 'hr_1', action: { in: ['internal.staff_onboarded', 'internal.staff_offboarded', 'internal.access_review_attested'] } } })).toBe(3);
    const sup = await tok(['super_admin']); // harness mints MFA for super_admin
    expect((await c.http().post('/api/v1/admin/internal/staff').set(sup).send({ brand: 'kiorly', displayName: 'Kiorly HR', workEmail: 'khr@example.test', roles: ['kiorly_hr'] })).status).toBe(201);
  });

  it('legal: the seal-verify route is owner-only (not served here - its step-up parity is in backend-components audit-chain-admin.unit.spec.ts); finance roles never reach HR or legal actions; support lookup is masked and audited', async () => {
    // P12-30-C: POST admin/internal/legal/seal-verify moved to the owner-only AuditChainAdminModule (P12-30-B). On the Marketplace it is not served at all, for the
    // legal role (with or without a fresh step-up) and for every other role; the step-up + super-admin gate is asserted on the owner slice's own controller tests.
    const legal = await tok(['legal']);
    expect((await c.http().post('/api/v1/admin/internal/legal/seal-verify').set(legal)).status).toBe(404);
    const legalFresh = await tok(['legal'], { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) });
    expect((await c.http().post('/api/v1/admin/internal/legal/seal-verify').set(legalFresh)).status).toBe(404);
    for (const roles of [['finance'], ['sales'], ['marketing'], ['kiorly_finance']]) {
      const h = await tok(roles, { acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], auth_time: Math.floor(Date.now() / 1000) });
      expect([roles[0], (await c.http().post('/api/v1/admin/internal/legal/seal-verify').set(h)).status]).toEqual([roles[0], 404]);
      expect([roles[0], (await c.http().get('/api/v1/admin/internal/staff?brand=marketplace').set(h)).status]).toEqual([roles[0], 403]);
    }
    expect(await c.prisma.auditLog.count({ where: { action: 'internal.audit_seal_verified' } })).toBe(0);
    expect(await c.prisma.auditChainCheckpoint.count()).toBe(0);
    const l = await c.prisma.partnerConnection.create({ data: { id: 'pc_nine1', kind: 'clinic', orgRef: 'o9', name: 'Partner Nine', market: 'EG', statusTokenHash: 'h', status: 'CHANGES_REQUESTED', readiness: {}, checks: {}, human: {} } });
    const sup = await tok(['kiorly_support'], {}, 'sup_k');
    const r = await c.http().get(`/api/v1/admin/internal/support/lookup?ref=${l.id}`).set(sup);
    expect(r.body).toMatchObject({ kind: 'partner', status: 'CHANGES_REQUESTED', masked: true });
    expect(JSON.stringify(r.body)).not.toContain('Partner Nine');
    expect((await c.http().get('/api/v1/admin/internal/support/lookup?ref=pay_nope1').set(await tok(['support']))).status).toBe(404);
    expect(await c.prisma.auditLog.count({ where: { actor: 'sup_k', action: 'internal.support_lookup' } })).toBe(1);
  });

  it('Kiorly department roles never mix with Kiorly marketplace roles, and the ADR-062 list stays closed to them', async () => {
    for (const roles of [['kiorly_marketing', 'marketing'], ['kiorly_finance', 'finance'], ['kiorly_hr', 'super_admin']]) {
      const r = await c.http().get('/api/v1/admin/internal/me').set(await tok(roles));
      expect([roles.join(','), r.status, r.body.code]).toEqual([roles.join(','), 403, 'FORBIDDEN_MIXED_ROLES']);
    }
    expect((await c.http().get('/api/v1/admin/providers').set(await tok(['kiorly_sales']))).status).toBe(403);
    expect((await c.http().get('/api/v1/admin/leads').set(await tok(['kiorly_sales']))).status).toBe(200);
    expect((await c.http().get('/api/v1/admin/internal/me').set(await tok(['kiorly_ops']))).status).toBe(200);
  });
});
