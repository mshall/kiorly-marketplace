import { marketplaceEmergencyGates, providerServed } from '../src/ops/inventory-zone';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Reflector } from '@nestjs/core';
import { STEP_UP_KEY } from '@kiorly/platform/common/auth';
import { routeKeyOf } from '@kiorly/platform/auth/auth-public';
import type { AdminOperationRecord } from '@kiorly/platform/ops/admin-operation-inventory';
import {
  assertInventoryEmergencyGateParity,
  inventoryRouteKey,
} from '@kiorly/platform/ops/admin-operation-inventory-enforcement';
import { CONTROL_CENTER_EMERGENCY_GATES } from '@kiorly/platform/ops/control-center-emergency-gates';
import { createCtx, TestCtx } from './harness';
import { staff, V1 } from './control-center-ao-helpers';

/**
 * FINAL-015: inventory → live Nest enforcement (Reflector + HTTP).
 * Synthetic principals only. Does not flip LEGACY_BROAD.
 */
describe('FINAL-015 inventory → enforcement (live Nest + HTTP)', () => {
  let c: TestCtx;
  const inventoryPath = resolve(__dirname, '../../../Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json');
  const ops = (JSON.parse(readFileSync(inventoryPath, 'utf8')) as { operations: AdminOperationRecord[] }).operations;

  beforeAll(async () => {
    c = await createCtx();
  });
  afterAll(async () => {
    await c.close();
  });
  beforeEach(async () => {
    await c.reset();
    delete process.env.CONTROL_CENTER_ELEVATION_ENABLED;
    delete process.env.CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED;
    delete process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE;
  });

  it('live emergency-gate inventory stays in parity with committed operations[]', () => {
    expect(assertInventoryEmergencyGateParity(ops.filter((o) => !providerServed(o.route)), marketplaceEmergencyGates()) /* provider-served gates are checked in kiorly-provider-services */).toEqual([]);
  });

  it('live Nest handlers for elevation/financialMutations MFA-required ops carry STEP_UP_KEY', () => {
    const reflector = new Reflector();
    // Collect handlers from AppModule controllers already loaded by createCtx.
    const { ModulesContainer } = require('@nestjs/core') as typeof import('@nestjs/core');
    const wrappers = [...c.app.get(ModulesContainer, { strict: false }).values()].flatMap((m) => [...m.controllers.values()]);
    const byRouteKey = new Map<string, { cls: Function; handler: Function }>();
    for (const w of wrappers) {
      const inst = w.instance as Record<string, unknown> | undefined;
      const cls = w.metatype as Function | null;
      if (!inst || !cls) continue;
      const proto = Object.getPrototypeOf(inst) as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const key = routeKeyOf(cls, handler);
        if (key) byRouteKey.set(key, { cls, handler });
      }
    }

    const missing: string[] = [];
    for (const op of ops) {
      const cap = op.emergencyGate?.capability;
      if (cap !== 'elevation' && cap !== 'financialMutations') continue;
      if (op.method === 'GET' || op.mfaRequirement !== 'required') continue;
      const key = inventoryRouteKey(op.method, op.route);
      const live = byRouteKey.get(key);
      if (!live) {
        missing.push(`${key}: no live Nest handler`);
        continue;
      }
      // STEP_UP_KEY is a string metadata key (SetMetadata); targets must be Function|Type.
      const stepUp = reflector.getAllAndOverride<boolean>(STEP_UP_KEY, [live.handler, live.cls]);
      if (!stepUp) missing.push(`${key}: live handler missing @StepUp / STEP_UP_KEY`);
    }
    expect(missing).toEqual([]);
  });

  it('HTTP: inventory-gated elevation apply + financial refund refuse without step-up / when kill-switch off', async () => {
    const noMfa = await staff(c, 'inv_nomfa', ['platform_owner'], { mfa: false });
    const owner = await staff(c, 'inv_owner', ['platform_owner']);

    const seat = await c.http().post(`${V1}/admin/internal/control-center/seat-assignments/apply`).set(noMfa).send({});
    expect([seat.status, seat.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);

    const refundNoMfa = await c.http().post(`${V1}/admin/payments/refund`).set(noMfa).send({ paymentId: 'pay_missing', reason: 'inventory fitness' });
    expect([refundNoMfa.status, refundNoMfa.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);

    process.env.CONTROL_CENTER_ELEVATION_ENABLED = 'false';
    const seatFrozen = await c.http().post(`${V1}/admin/internal/control-center/seat-assignments/apply`).set(owner).send({});
    expect([seatFrozen.status, seatFrozen.body.code, seatFrozen.body.capability]).toEqual([403, 'FEATURE_DISABLED', 'elevation']);

    delete process.env.CONTROL_CENTER_ELEVATION_ENABLED;
    process.env.CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED = 'false';
    const refundFrozen = await c.http().post(`${V1}/admin/payments/refund`).set(owner).send({ paymentId: 'pay_missing', reason: 'inventory fitness' });
    expect([refundFrozen.status, refundFrozen.body.code, refundFrozen.body.capability]).toEqual([403, 'FEATURE_DISABLED', 'financialMutations']);

    expect(process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE).toBeUndefined();
  });
});
