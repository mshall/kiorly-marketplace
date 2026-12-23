import { passportFinancePayOwnerCases } from '../test/passport-finance-pay-owner.cases';
import { providerPrisma } from '../test/two-service';

// payments, refunds and the chargeback exist only in the provider database: a local read would find none and every total would be zero
passportFinancePayOwnerCases('passport finance reads the Pay owner (two-service)', () => providerPrisma());
