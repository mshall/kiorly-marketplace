import type { Provider } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MARKETPLACE_OWNED_DELEGATES, MARKETPLACE_OWNED_READS, readViews } from '../common/ports/owner-reads.port';

/** R2 read port for the tables the MARKETPLACE zone owns (partner registration, vertical bookings, vault shares, surgical and travel workspace, slugs, analytics). PROVIDER code injects the token; the global growth module binds it. */
export const MARKETPLACE_READ_PROVIDERS: Provider[] = [
  { provide: MARKETPLACE_OWNED_READS, inject: [PrismaService], useFactory: (p: PrismaService) => readViews(p, MARKETPLACE_OWNED_DELEGATES) },
];
