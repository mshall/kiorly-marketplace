import type { Provider } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { MARKETPLACE_OWNED_DELEGATES, MARKETPLACE_OWNED_READS, readViews } from '@kiorly/platform/common/ports/owner-reads.port';

/** R2 read port for the tables the MARKETPLACE zone owns (partner registration, vertical bookings, vault shares, surgical and travel workspace, slugs, analytics). PROVIDER code injects the token; the global growth module binds it. */
export const MARKETPLACE_READ_PROVIDERS: Provider[] = [
  { provide: MARKETPLACE_OWNED_READS, inject: [PrismaService], useFactory: (p: PrismaService) => readViews(p, MARKETPLACE_OWNED_DELEGATES) },
];

import { MARKETPLACE_OWNED_ACCESS, MARKETPLACE_OWNED_ACCESS_OPS, buildAccess } from '@kiorly/platform/common/ports/owner-reads.port';
/** Batch 3: typed read/write/transaction access to the MARKETPLACE-owned tables provider code must change (analytics events, intake nonces, vertical bookings, surgical cases). */
export const MARKETPLACE_ACCESS_PROVIDERS: Provider[] = [{ provide: MARKETPLACE_OWNED_ACCESS, inject: [PrismaService], useFactory: (p: PrismaService) => buildAccess(p, MARKETPLACE_OWNED_ACCESS_OPS) }];

import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { ConfigReaders } from './config/config-readers';
import { policyNow } from './policy/policy-registry';
declare module '@kiorly/platform/common/ports/service-handles' { interface ServiceHandles { configReaders: ConfigReaders; policyNow: typeof policyNow } }
/** Handles other zones inject instead of importing growth: the configuration propagation monitor and the live policy reader. */
export const GROWTH_HANDLE_PROVIDERS: Provider[] = [
  { provide: SVC.configReaders, inject: [PrismaService], useFactory: (p: PrismaService) => new ConfigReaders(p) },
  { provide: SVC.policyNow, useValue: policyNow },
];
