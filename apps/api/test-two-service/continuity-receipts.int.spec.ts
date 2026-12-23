import { continuityReceiptsCases } from '../test/continuity-receipts.cases';
import { providerPrisma } from '../test/two-service';

// the payments exist only in the provider database: a read through the marketplace database would show no receipts
continuityReceiptsCases('continuity receipts read the Pay owner (two-service)', () => providerPrisma());
