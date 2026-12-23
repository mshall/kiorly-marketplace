import { continuityReceiptsCases } from './continuity-receipts.cases';

continuityReceiptsCases('continuity receipts (payments read through SVC.payReads)', (c) => c.prisma);
