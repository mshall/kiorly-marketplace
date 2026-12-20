import type { Provider } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MARKETPLACE_OWNED_DELEGATES, MARKETPLACE_OWNED_READS, readViews } from '../common/ports/owner-reads.port';

/** R2 read port for the tables the MARKETPLACE zone owns (partner registration, vertical bookings, vault shares, surgical and travel workspace, slugs, analytics). PROVIDER code injects the token; the global growth module binds it. */
export const MARKETPLACE_READ_PROVIDERS: Provider[] = [
  { provide: MARKETPLACE_OWNED_READS, inject: [PrismaService], useFactory: (p: PrismaService) => readViews(p, MARKETPLACE_OWNED_DELEGATES) },
];

import { MARKETPLACE_OWNED_ACCESS, MARKETPLACE_OWNED_ACCESS_OPS, buildAccess } from '../common/ports/owner-reads.port';
/** Batch 3: typed read/write/transaction access to the MARKETPLACE-owned tables provider code must change (analytics events, intake nonces, vertical bookings, surgical cases). */
export const MARKETPLACE_ACCESS_PROVIDERS: Provider[] = [{ provide: MARKETPLACE_OWNED_ACCESS, inject: [PrismaService], useFactory: (p: PrismaService) => buildAccess(p, MARKETPLACE_OWNED_ACCESS_OPS) }];
