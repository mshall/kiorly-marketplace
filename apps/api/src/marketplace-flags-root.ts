import 'reflect-metadata';
import { Module, type Type } from '@nestjs/common';
import { ControlPlaneModule, SnapshotFlagsModule } from '@kiorly/platform/control-plane/control-plane-public';

/** `KIORLY_FLAGS_PRODUCT` default of the Marketplace snapshot (the per-product signed snapshot this process consumes). */
export const MARKETPLACE_FLAGS_PRODUCT = 'kiorly';

/**
 * AH-C2 Phase B, wave W0 (W688): the AppModule roots of the MARKETPLACE service, with `ControlPlaneModule` (the flag control plane: five flag tables, flag writes, gate
 * evidence, definition sync) replaced IN PLACE by `SnapshotFlagsModule.forRoot` (the signed snapshot read path: no database handle). Same position, so the order of the
 * global guards is unchanged; `SnapshotFlagsModule` registers the same global `FlagGuard`. The monolith (`main.ts`, role `all`), the integration harness and the owner
 * process keep `AppModule` untouched and so keep `ControlPlaneModule`: this is a composition-root choice by entry point, not an environment switch (no new default to argue).
 * Never both modules in one process (two `FlagsService` providers).
 * Fail-closed scope (W767): "an unknown key is closed" holds ONLY while the snapshot is cold (no verified snapshot yet): then the catalogue code defaults answer and a key
 * outside the catalogue denies. Once a snapshot is loaded, a key it does not carry follows the snapshot semantics, not this guarantee.
 * Env: `KIORLY_FLAGS_PRODUCT_KEY` and `KIORLY_FLAGS_SECRET` are required whenever a control-plane URL is set (TEST deploy env check, UNVERIFIED).
 */
export function marketplaceServiceRoots(roots: readonly unknown[]): unknown[] {
  return roots.map((r) => (r === ControlPlaneModule ? SnapshotFlagsModule.forRoot({ product: MARKETPLACE_FLAGS_PRODUCT }) : r));
}

export function createMarketplaceAppModule(app: Type<unknown>): Type<unknown> {
  @Module({ imports: marketplaceServiceRoots((Reflect.getMetadata('imports', app) as unknown[]) ?? []) as never[] })
  class MarketplaceAppModule {}
  return MarketplaceAppModule;
}
