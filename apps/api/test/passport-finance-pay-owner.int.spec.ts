import { passportFinancePayOwnerCases } from './passport-finance-pay-owner.cases';

passportFinancePayOwnerCases('passport finance reads payments through SVC.payReads', (c) => c.prisma);
