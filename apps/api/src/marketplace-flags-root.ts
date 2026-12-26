import 'reflect-metadata';
import { Module, type DynamicModule, type Type } from '@nestjs/common';
import { ControlPlaneModule, FlagsService, SnapshotFlagsModule, SnapshotFlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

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
 * Env (W768): `KIORLY_FLAGS_PRODUCT_KEY` and `KIORLY_FLAGS_SECRET` are needed to fetch a snapshot when a control-plane URL is set. A missing secret does NOT fail boot: snapshot
 * refreshes fail with a logged warning and the process stays on the last-known snapshot, or the catalogue code defaults while cold. Not enforced here (TEST deploy env check, UNVERIFIED).
 */
export function marketplaceServiceRoots(roots: readonly unknown[]): unknown[] {
  return roots.map((r) => (r === ControlPlaneModule ? MarketplaceFlagsModule.forRoot() : r));
}

/**
 * W768 (blocker 2): `ProductKeyGuard` (product-key HMAC routes: lab-order and facility-record in diagnostics, pay, reference feed, identity resolver, relationships) calls
 * `FlagsService.productSecret`, which is OWNER ONLY on the snapshot service (405 FLAGS_OWNER_ONLY). To keep those routes behaving exactly as today (no behaviour change, no
 * platform credential), the `FlagsService` token is a thin hybrid: every flag read answers from the signed snapshot, and ONLY `productSecret` still reads
 * `ProductRegistration` through the process's existing Prisma handle (the same query `FlagsService.productSecret` runs; the real class is constructed, never registered, so
 * none of its lifecycle hooks run). ProductRegistration is therefore NOT covered by W0; moving it behind an owner route or port is a follow-up (see the PR).
 */
export function hybridFlagsService(snapshot: SnapshotFlagsService, prisma: PrismaService): FlagsService {
  const legacy = new FlagsService(prisma, undefined as never);
  return new Proxy(snapshot as unknown as FlagsService, {
    get: (t, k, r) => (k === 'productSecret' ? legacy.productSecret.bind(legacy) : Reflect.get(t, k, r)),
  });
}

@Module({})
export class MarketplaceFlagsModule {
  static forRoot(): DynamicModule {
    return {
      module: MarketplaceFlagsModule,
      global: true,
      imports: [SnapshotFlagsModule.forRoot({ product: MARKETPLACE_FLAGS_PRODUCT, provideFlagsService: false })],
      providers: [{ provide: FlagsService, useFactory: hybridFlagsService, inject: [SnapshotFlagsService, PrismaService] }],
      exports: [FlagsService],
    };
  }
}

export function createMarketplaceAppModule(app: Type<unknown>): Type<unknown> {
  @Module({ imports: marketplaceServiceRoots((Reflect.getMetadata('imports', app) as unknown[]) ?? []) as never[] })
  class MarketplaceAppModule {}
  return MarketplaceAppModule;
}
