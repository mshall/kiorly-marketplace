import { referralPaymentFactsCases } from './referral-payment-facts.cases';

referralPaymentFactsCases('referral qualification reads refunds and disputes through SVC.payReads', (c) => c.prisma);
