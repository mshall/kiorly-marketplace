import type { PrismaService } from '../../prisma/prisma.service';

/**
 * Read ports for tables another zone owns (boundary rule R2, Docs/SERVICE_SEPARATION_DESIGN.md). Marketplace code that needs a PROVIDER-owned row injects one of these tokens
 * instead of touching the Prisma delegate; the owning zone binds the token (booking module) to a read-only view. When the zones become separate services the binding is swapped for an
 * API client with the same method names. Type-only leaf: no runtime import of the generated client.
 */
export const READ_OPS = ['findMany', 'findFirst', 'findUnique', 'count', 'groupBy', 'aggregate'] as const;
export type ReadOp = (typeof READ_OPS)[number];
type Pk<D> = Pick<D, Extract<ReadOp, keyof D>>;

/** Builds a view that exposes only the read operations of a Prisma delegate (runtime-enforced: writes are not present on the object). */
export function readOnlyView<D extends object, O extends keyof D>(delegate: D, ops: readonly O[]): Pick<D, O> {
  const out: Partial<Record<O, unknown>> = {};
  for (const op of ops) out[op] = (delegate[op] as unknown as (...a: unknown[]) => unknown).bind(delegate);
  return out as Pick<D, O>;
}

/** BookingIntent rows (booking core, owner PROVIDER): growth, continuity, passport and diagnostics read bookings through this. */
export const BOOKING_INTENT_READS = Symbol('BOOKING_INTENT_READS');
export type BookingIntentReads = Pk<PrismaService['bookingIntent']>;
/** BookingEvent rows (booking core, owner PROVIDER). */
export const BOOKING_EVENT_READS = Symbol('BOOKING_EVENT_READS');
export type BookingEventReads = Pk<PrismaService['bookingEvent']>;
/** Provider directory rows (owner PROVIDER). */
export const PROVIDER_DIRECTORY_READS = Symbol('PROVIDER_DIRECTORY_READS');
export type ProviderDirectoryReads = Pk<PrismaService['provider']>;
