import type { Provider } from '@nestjs/common';
import { PayReadsHandle } from '@kiorly/platform/pay/pay-public';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * AH-C1 P1: Pay is provider-owned, so marketplace readers ask the Pay owner for payment facts through SVC.payReads. A reader that must not import Pay code itself (the rewards and referral
 * modules: safety rule S1/S2/S7) injects PAY_READS from here. Bound handle = the signed port to the Pay owner; unbound (single database, Pay in this process) = the same PayReadsHandle over this database.
 * One implementation of the queries either way: no reader holds its own PaymentIntent query.
 */
export type PayReads = Pick<PayReadsHandle, 'listBySubject' | 'getByIds' | 'countRefundedByBooking' | 'claimSub'>;
export const PAY_READS = Symbol('PAY_READS');
export const payReadsProvider: Provider = {
  provide: PAY_READS,
  inject: [PrismaService, { token: SVC.payReads, optional: true }],
  useFactory: (prisma: PrismaService, remote?: PayReads): PayReads => remote ?? new PayReadsHandle(prisma),
};

/** True when the Pay owner is a separate service (SVC.payReads bound to the signed port); false when Pay runs in this process over this database. Readers that must fail closed in a split ask this. */
export const PAY_OWNER_IS_REMOTE = Symbol('PAY_OWNER_IS_REMOTE');
export const payOwnerIsRemoteProvider: Provider = {
  provide: PAY_OWNER_IS_REMOTE,
  inject: [{ token: SVC.payReads, optional: true }],
  useFactory: (remote?: unknown): boolean => !!remote,
};
