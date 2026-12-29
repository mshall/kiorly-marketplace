import fs from 'node:fs';
import path from 'node:path';
import { assertDomainCoverage, type AdminOperationRecord } from '@kiorly/platform/ops/admin-operation-inventory';
import { CONTROL_CENTER_EMERGENCY_GATES, type EmergencyGate } from '@kiorly/platform/ops/control-center-emergency-gates';

/**
 * Stage 4: the admin-operation inventory describes the MARKETPLACE service. The provider zone's admin routes are served by kiorly-provider-services (its own inventory and
 * gate parity run there), so they are absent from this OpenAPI by construction. They are excluded only when the committed gateway map (boundaries/service-route-map.json,
 * generated from the zone classification) proves the route is provider-served; any other missing gate still fails, and the bidirectional check stays as strict as before.
 */
const routeMap = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../boundaries/service-route-map.json'), 'utf8')) as { providerRules: Array<{ pattern: string; regex: string }>; kernelOwnerRules?: Array<{ pattern: string; regex: string }> };
const providerRules = routeMap.providerRules.map((r) => new RegExp(r.regex));
export const providerServed = (route: string) => providerRules.some((re) => re.test(`/api/v1/${route.replace(/^\//, '').replace(/^[A-Z]+ /, '').replace(/:[A-Za-z]+/g, 'x')}`));
/** P12-30-C: true when the committed gateway map routes the path to the kernel owner (platform-api) by a P12-08 kernelOwnerRule - e.g. the P12-30-B owner-only audit-chain admin slice (admin/audit-integrity, admin/comms/audit, admin/internal/legal/seal-verify). Such a route is served by the owner process, never by the Marketplace business role, so an allow-list entry naming it is not dead. */
const kernelOwnerRules = (routeMap.kernelOwnerRules ?? []).map((r) => new RegExp(r.regex));
export const kernelServed = (route: string) => kernelOwnerRules.some((re) => re.test(`/api/v1/${route.replace(/^\//, '').replace(/^[A-Z]+ /, '').replace(/:[A-Za-z]+/g, 'x')}`));
/**
 * P12-28-E E-1 (ruling 20261228T0300Z Option A): the only emergency gates the marketplace inventory leaves to the kernel owner, by exact route key, and each only while the
 * committed gateway map proves it kernelServed. Any other kernel-served gate stays in the marketplace parity check. Owner side: service-profile/empi-owner-gate-parity.unit.spec.ts
 * fails unless the owner composition mounts each route with ControlCenterEmergencyGuard refusing it.
 */
export const KERNEL_SERVED_GATE_DROPS: readonly string[] = Object.freeze(['POST admin/empi/migration/apply', 'POST admin/empi/migration/:runId/rollback']);
export const kernelServedGateDropped = (route: string, served: (route: string) => boolean = kernelServed) => KERNEL_SERVED_GATE_DROPS.includes(route) && served(route);
export const marketplaceEmergencyGates = (gates: readonly EmergencyGate[] = CONTROL_CENTER_EMERGENCY_GATES): EmergencyGate[] => gates.filter((gt) => !providerServed(gt.route) && !kernelServedGateDropped(gt.route));

/** A domain with no marketplace route is accepted only when the gateway map proves the provider serves it; it is recorded in the inventory as a residual gap with a deny policy. */
export const PROVIDER_SERVED_DOMAINS: Record<string, { reason: string; denyPolicy: string; prefixes: string[] }> = {
  orders: {
    reason: 'Pharmacy, lab and vertical order administration is served by kiorly-provider-services; its operation inventory and emergency-gate parity are enforced in that repository.',
    denyPolicy: 'Any orders-admin prefix the marketplace does not classify fails closed through admin-route-classification (null -> FORBIDDEN_WORKSPACE); the gateway routes admin/pharmacy and admin/lab/bookings to the provider.',
    prefixes: ['admin/pharmacy', 'admin/lab/bookings'],
  },
};
export const providerResidualGaps = (ops: readonly AdminOperationRecord[]) =>
  Object.entries(PROVIDER_SERVED_DOMAINS).filter(([d]) => !ops.some((o) => o.domain === d)).map(([domain, g]) => ({ domain, reason: g.reason, denyPolicy: g.denyPolicy }));

export function marketplaceDomainCoverage(ops: readonly AdminOperationRecord[]): string[] {
  return assertDomainCoverage(ops).filter((m) => {
    const d = /^domain (\w+): no routes/.exec(m)?.[1];
    const ok = d && PROVIDER_SERVED_DOMAINS[d] && PROVIDER_SERVED_DOMAINS[d].prefixes.every((pre) => routeMap.providerRules.some((r) => r.pattern === pre || r.pattern.startsWith(`${pre}/`) || pre.startsWith(`${r.pattern}/`)));
    return !ok;
  });
}
