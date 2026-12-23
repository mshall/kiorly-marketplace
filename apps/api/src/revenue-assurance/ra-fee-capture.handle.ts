import { Injectable } from '@nestjs/common';
import { RaFinanceService } from './ra-finance.service';

/** The marketplace's side of SVC.raFeeCapture (DEFECT-24): the Pay owner reports a captured SURGICAL_FEE payment here; the answer says whether the money was applied to the fee (then the owner posts the fee legs). Idempotent per payment. */
@Injectable()
export class RaFeeCaptureHandle {
  constructor(private readonly finance: RaFinanceService) {}
  onCaptured(p: { paymentId: string; orderRef: string; amountMinor: number }): Promise<{ applied: boolean }> { return this.finance.onPaymentCaptured(p); }
}
