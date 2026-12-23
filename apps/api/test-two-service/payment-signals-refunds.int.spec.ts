import { paymentSignalsRefundCases } from '../test/payment-signals-refunds.cases';
import { providerPrisma } from '../test/two-service';

// the payment and its refund exist only in the provider database: a local Refund read finds none and the credit would never be held
paymentSignalsRefundCases('payment signals read the Pay owner (two-service)', () => providerPrisma());
