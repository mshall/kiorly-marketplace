import { paymentSignalsRefundCases } from './payment-signals-refunds.cases';

paymentSignalsRefundCases('payment signals read the refunds of a payment through SVC.payReads', (c) => c.prisma);
