import type { Provider } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BOOKING_EVENT_READS, BOOKING_INTENT_READS, PROVIDER_DIRECTORY_READS, READ_OPS, readOnlyView } from '../common/ports/owner-reads.port';

/** Bindings of the R2 read ports for the tables the booking core owns (BookingIntent, BookingEvent, Provider). Marketplace zone code injects the tokens; it never touches these delegates. */
export const OWNER_READ_PROVIDERS: Provider[] = [
  { provide: BOOKING_INTENT_READS, inject: [PrismaService], useFactory: (p: PrismaService) => readOnlyView(p.bookingIntent, READ_OPS) },
  { provide: BOOKING_EVENT_READS, inject: [PrismaService], useFactory: (p: PrismaService) => readOnlyView(p.bookingEvent, READ_OPS) },
  { provide: PROVIDER_DIRECTORY_READS, inject: [PrismaService], useFactory: (p: PrismaService) => readOnlyView(p.provider, READ_OPS) },
];
export const OWNER_READ_TOKENS = [BOOKING_INTENT_READS, BOOKING_EVENT_READS, PROVIDER_DIRECTORY_READS];
