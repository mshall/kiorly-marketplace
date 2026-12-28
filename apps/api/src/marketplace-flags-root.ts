import 'reflect-metadata';
import { Module, type DynamicModule, type Type } from '@nestjs/common';
import { ControlPlaneModule, FlagsService, SnapshotFlagsModule, SnapshotFlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { productKeyOwnerPort } from '@kiorly/platform/product-key-owner-port';
import { ApiError } from '@kiorly/platform/common/errors';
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
 * W768 (blocker 2), LOCAL/default path: `ProductKeyGuard` and `CommsGuard` (product-key HMAC routes: diagnostics lab-order/facility-record, pay product API, reference feed, identity
 * resolver, relationships, comms ingress) call `FlagsService.productSecret`, which is OWNER ONLY on the snapshot service (405 FLAGS_OWNER_ONLY). Until the owner-backed path is
 * switched on (`SEPARATION_PORT_PRODUCT_KEY_OWNER_REMOTE=true`, AH-C2 V22.5 CP-16b), this legacy default keeps today's behaviour byte for byte: every flag read answers from the
 * signed snapshot and ONLY `productSecret` reads `ProductRegistration` through the process's existing Prisma handle (the same query `FlagsService.productSecret` runs; the real
 * class is constructed, never registered, so none of its lifecycle hooks run). `ProductRegistration` is therefore NOT covered by W0 while the remote flag is OFF: B3 cut-over
 * must run with the owner-backed path ON (it reads `ProductRegistration` from the control-plane owner, never from the business database).
 */
export function hybridFlagsService(snapshot: SnapshotFlagsService, prisma: PrismaService): FlagsService {
  const legacy = new FlagsService(prisma, undefined as never);
  return snapshotWithProductSecret(snapshot, legacy.productSecret.bind(legacy));
}

/** The ONE narrow proxy both paths share: every member is the snapshot service's own member except `productSecret`, which is the given lookup. */
function snapshotWithProductSecret(snapshot: SnapshotFlagsService, productSecret: (keyId: string) => Promise<productKeyOwnerPort.ProductSecretAnswer>): FlagsService {
  return new Proxy(snapshot as unknown as FlagsService, {
    get: (t, k, r) => (k === 'productSecret' ? productSecret : Reflect.get(t, k, r)),
  });
}

/** The one dependency of the owner-backed hybrid: the control-plane owner's read-only product-key secret lookup (`product-key-owner.productSecret`). */
export type ProductKeySecretLookup = Pick<productKeyOwnerPort.ProductKeyOwnerPort, 'productSecret'>;

/** Environment read by `MarketplaceFlagsModule.forRoot` (tests inject an explicit map; production reads `process.env`). */
export type MarketplaceFlagsEnv = Record<string, string | undefined>;
export interface MarketplaceFlagsRootOptions { env?: MarketplaceFlagsEnv; ownerLookup?: ProductKeySecretLookup }

/**
 * AH-C2 V22.5 CP-16b / W768 owner-backed path: ONLY `productSecret` changes its answer source to the control-plane owner's signed `product-key-owner.productSecret` port; every
 * flag read and every other `FlagsService` member stays on the snapshot service exactly as before (no platform credential, no local `ProductRegistration` read, no Prisma handle).
 * Fail closed: an unavailable owner or a malformed owner answer is the typed 503 the port raises, never null ("unknown key" -> 401) and never an open/empty secret. A malformed key id
 * (typed 400 before any wire call) cannot name a registered key, so it answers null exactly like today's findUnique miss -> the guard answers 401 UNKNOWN_PRODUCT_KEY.
 */
export function ownerBackedFlagsService(snapshot: SnapshotFlagsService, lookup: ProductKeySecretLookup): FlagsService {
  const productSecret = async (keyId: string): Promise<productKeyOwnerPort.ProductSecretAnswer> => {
    try {
      return await lookup.productSecret(keyId);
    } catch (e) {
      if (e instanceof productKeyOwnerPort.ProductKeyOwnerPortError) {
        if (e.status === 400) return null;
        throw new ApiError(e.status, e.code, e.message, e.extra);
      }
      throw e;
    }
  };
  return snapshotWithProductSecret(snapshot, productSecret);
}

@Module({})
export class MarketplaceFlagsModule {
  /**
   * `SEPARATION_PORT_PRODUCT_KEY_OWNER_REMOTE=true` (with `SEPARATION_PEER_SHARED_URL` and a 32+ character `SEPARATION_PORT_SECRET`) selects the owner-backed lookup; unset or
   * `false` keeps the legacy local path; any other value, or REMOTE without the shared peer settings, fails at start-up (never a silent LOCAL fallback). The flag is read when
   * the module is built (service bootstrap), so tests and the monolith with no env stay on today's behaviour.
   */
  static forRoot(options: MarketplaceFlagsRootOptions = {}): DynamicModule {
    const env = options.env ?? process.env;
    if (productKeyOwnerPort.productKeyOwnerPortMode(env) === 'REMOTE') {
      productKeyOwnerPort.assertProductKeyOwnerPortConfig(env);
      const lookup = options.ownerLookup ?? new productKeyOwnerPort.RemoteProductKeyOwnerPort({ env });
      return {
        module: MarketplaceFlagsModule,
        global: true,
        imports: [SnapshotFlagsModule.forRoot({ product: MARKETPLACE_FLAGS_PRODUCT, provideFlagsService: false })],
        // No PrismaService on this path: productSecret can only come from the owner lookup (the proxy is the only holder of `lookup`).
        providers: [{ provide: FlagsService, useFactory: (snapshot: SnapshotFlagsService) => ownerBackedFlagsService(snapshot, lookup), inject: [SnapshotFlagsService] }],
        exports: [FlagsService],
      };
    }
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
