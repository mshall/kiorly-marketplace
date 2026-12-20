import { RequestMethod } from '@nestjs/common';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { IS_PUBLIC } from '@kiorly/platform/common/auth';
import { classifyAdminRoute, isAdministrativeSurface } from '@kiorly/platform/auth/admin-route-classification';
import { createCtx, TestCtx } from './harness';

/**
 * Fitness: every Nest controller handler under admin/* or identity/* must classify
 * via admin-route-classification (fail closed). Built from live Nest metadata — not a
 * hand-maintained allow-list tested against itself.
 */
interface Row {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  pub: boolean;
  controller: string;
  handler: string;
}
const M: Record<number, Row['method']> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.PUT]: 'PUT',
  [RequestMethod.PATCH]: 'PATCH',
  [RequestMethod.DELETE]: 'DELETE',
};

function routeTable(c: TestCtx): Row[] {
  const refl = new Reflector();
  const rows: Row[] = [];
  const wrappers = [...c.app.get(ModulesContainer, { strict: false }).values()].flatMap((m) => [...m.controllers.values()]);
  for (const w of wrappers) {
    const inst = w.instance as Record<string, unknown> | undefined;
    const cls = w.metatype as Function | null;
    if (!inst || !cls) continue;
    const cps = ([] as string[]).concat((Reflect.getMetadata('path', cls) as string | string[] | undefined) ?? '');
    for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(inst))) {
      const h = (inst as any)[name];
      if (name === 'constructor' || typeof h !== 'function') continue;
      const m = M[Reflect.getMetadata('method', h) as number];
      if (!m) continue;
      const hps = ([] as string[]).concat((Reflect.getMetadata('path', h) as string | string[] | undefined) ?? '');
      const pub = !!refl.getAllAndOverride<boolean>(IS_PUBLIC, [h, cls]);
      for (const cp of cps) {
        for (const hp of hps) {
          rows.push({
            method: m,
            path: `${cp}/${hp}`.split('/').filter(Boolean).join('/'),
            pub,
            controller: cls.name || 'Anonymous',
            handler: name,
          });
        }
      }
    }
  }
  return rows;
}

describe('Control Center admin route classification (live Nest metadata)', () => {
  let c: TestCtx;
  let table: Row[];

  beforeAll(async () => {
    c = await createCtx();
    table = routeTable(c);
  });
  afterAll(async () => {
    await c.close();
  });

  it('builds a real route table from Nest controllers', () => {
    expect(table.length).toBeGreaterThan(300);
    expect(table.some((r) => r.path.startsWith('admin/'))).toBe(true);
  });

  it('GENERATED: every administrative Nest route classifies (no fail-open gaps)', () => {
    const adminish = table.filter((r) => isAdministrativeSurface(r.path));
    expect(adminish.length).toBeGreaterThan(100);
    const missing = adminish
      .filter((r) => classifyAdminRoute(r.path) === null)
      .map((r) => `${r.method} ${r.path} (${r.controller}.${r.handler})`);
    expect(missing).toEqual([]);
  });

  it('GENERATED: SHARED/PUBLIC admin classifications carry an explicit policy string', () => {
    const bad: string[] = [];
    for (const r of table.filter((r) => isAdministrativeSurface(r.path))) {
      const cls = classifyAdminRoute(r.path);
      if (!cls) continue;
      if ((cls.class === 'SHARED' || cls.class === 'PUBLIC') && !cls.policy) {
        bad.push(`${r.path} ${cls.class} missing policy`);
      }
      if (['GLOBAL', 'MARKETPLACE', 'BUSINESS'].includes(cls.class) && !cls.workspace) {
        bad.push(`${r.path} ${cls.class} missing workspace`);
      }
    }
    expect(bad).toEqual([]);
  });
});
