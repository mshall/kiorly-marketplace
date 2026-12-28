import 'reflect-metadata';
import { AppModule } from './app.module';
import { serviceExtras } from './service-bootstrap';
import { OpsModule } from '@kiorly/platform/ops/ops.module';
import { CommsModule } from '@kiorly/platform/comms/comms-public';
import { AuditChainAdminModule, AuditDrainPortModule } from '@kiorly/platform/audit-outbox/audit-outbox-public';

/**
 * P12-30-C Marketplace consumer wiring (design AH_C2_P12_30_AUDIT_CHAIN_CHECKPOINT_DESIGN_2026-12-27.md sections 4.5-4.7).
 *  - The producer root mounts the producer-side audit-drain port module (P12-30-B) on the marketplace SERVICE entry only (serviceExtras, which mounts
 *    ServicePortsModule and the signed port server; the monolith AppModule has no ports by construction). Serving stays default OFF
 *    (SEPARATION_PORT_AUDIT_DRAIN_SERVE=true is required; the PortServerController answers 404 PORT_NOT_SERVED otherwise - P12-30-B unit tests).
 *  - The owner-only AuditChainAdminModule is NEVER imported here: the five chain/legal-seal routes leave the Marketplace with the P12-30-B pin bump
 *    (OpsModule no longer declares AuditIntegrityController; CommsModule/InternalDashboardsController lost the lifted methods) and live only in the owner slice.
 */
const importsOf = (m: unknown): unknown[] => (Reflect.getMetadata('imports', m as object) as unknown[]) ?? [];
const controllersOf = (m: unknown): unknown[] => (Reflect.getMetadata('controllers', m as object) as unknown[]) ?? [];
const names = (xs: unknown[]): string[] => xs.map((x) => (x as Function)?.name ?? String(x));
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only

describe('P12-30-C Marketplace audit-chain consumer wiring', () => {
  it('the marketplace service mounts AuditDrainPortModule (producer drain handler) exactly once and never the owner-only AuditChainAdminModule; the monolith root stays port-free', () => {
    const extras = serviceExtras('marketplace', env);
    expect(extras.filter((m) => m === AuditDrainPortModule)).toHaveLength(1);
    expect(extras).not.toContain(AuditChainAdminModule);
    expect(importsOf(AppModule)).not.toContain(AuditChainAdminModule);
    expect(importsOf(AppModule)).not.toContain(AuditDrainPortModule); // signed ports exist on the service entry points only
  });

  it('the five chain/legal-seal routes were lifted out of the modules the Marketplace mounts into the owner-only AuditChainAdminModule', () => {
    const owner = names(controllersOf(AuditChainAdminModule)).sort();
    expect(owner).toEqual(['AuditIntegrityController', 'CommsAuditAdminController', 'LegalSealVerifyAdminController']);
    for (const mod of [OpsModule, CommsModule]) {
      expect(names(controllersOf(mod)).filter((n) => owner.includes(n))).toEqual([]);
    }
    // The rest of each module stays on the Marketplace: CommsAdminController keeps the other admin/comms routes, InternalDashboardsController keeps the
    // other admin/internal routes (dashboards, support lookup, staff, ...).
    expect(names(controllersOf(CommsModule))).toContain('CommsAdminController');
    expect(names(controllersOf(OpsModule))).toContain('InternalDashboardsController');
  });
});
