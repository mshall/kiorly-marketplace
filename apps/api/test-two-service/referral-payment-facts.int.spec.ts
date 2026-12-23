import { referralPaymentFactsCases } from '../test/referral-payment-facts.cases';
import { providerPrisma } from '../test/two-service';

// the payments exist only in the provider database: a local table read would never see the chargeback
referralPaymentFactsCases('referral qualification reads the Pay owner (two-service)', () => providerPrisma());
