import { payOwnerPort } from '@kiorly/platform/pay-owner-port';
import { BOOKING_INTENT_READS, type BookingIntentReads } from '@kiorly/platform/common/ports/owner-reads.port';

/** Calling-product envelope scope for Marketplace calls to the Pay owner (SAFE_ID). */
export const MARKETPLACE_PAY_OWNER_PRODUCT = 'marketplace';

/**
 * Tenant lookups for the REMOTE PayOwnerPort route on the Marketplace business process (AH-C2 R2 / CP-11).
 * Neither lookup reads local Prisma: the business database holds none of the Pay owner money tables after the switch,
 * and money tables are deliberately excluded from generic ZoneReads.
 *  - tenantOfBooking reads the booking's clinicId through the signed BOOKING_INTENT_READS owner-read port (bound remotely
 *    by OwnerClientsModule in serviceExtras because providerRemoteEnv forces owner-booking-intent-reads remote).
 *  - tenantOfPayment asks the Pay owner itself via the getPaymentTenant port op (F4 Option A), so the answer is the exact
 *    tenantRef stored on the owner's PaymentIntent row for both booking deposits and partner orders.
 * Both resolve to undefined when unknown (the route then answers 404 before any money op) and let owner/lookup errors
 * propagate (fail closed; never a guessed tenant). Used only when PAY_OWNER_PORT_REMOTE=true.
 */
export function marketplacePayOwnerRoute(port: payOwnerPort.PayOwnerPort, bookingReads: BookingIntentReads): payOwnerPort.PayOwnerRouteOptions {
  const product = MARKETPLACE_PAY_OWNER_PRODUCT;
  return {
    product,
    tenantOfBooking: async (bookingId: string) =>
      (await bookingReads.findUnique({ where: { id: bookingId }, select: { clinicId: true } }))?.clinicId ?? undefined,
    tenantOfPayment: async (paymentId: string) =>
      (await port.getPaymentTenant({ product, paymentId }))?.tenantRef ?? undefined,
  };
}

/**
 * Options for PayOwnerPortModule.register in serviceExtras. Passes `env` through to assertPayOwnerPortConfig so LOCAL stays
 * the default (route options are ignored by register in LOCAL mode) and REMOTE fails closed at boot on missing peer URL or
 * pair secret. The route factory injects only tokens visible inside PayOwnerPortModule's own injector: PAY_OWNER_PORT (a
 * provider of that module itself) and BOOKING_INTENT_READS (bound globally by OwnerClientsModule in serviceExtras).
 */
export function marketplacePayOwnerPortOptions(env: Record<string, string | undefined> = process.env) {
  return {
    env,
    route: {
      inject: [payOwnerPort.PAY_OWNER_PORT, BOOKING_INTENT_READS],
      useFactory: (port: payOwnerPort.PayOwnerPort, bookingReads: BookingIntentReads) => marketplacePayOwnerRoute(port, bookingReads),
    },
  };
}
