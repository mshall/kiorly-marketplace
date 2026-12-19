import { Injectable, OnModuleInit } from '@nestjs/common';
import { PatientService } from '../patient/patient-public';
import { PayService } from '../pay/pay-public';
import { PortRegistry } from './port-registry';

/**
 * Handlers of the SHARED ports, wired to the existing services. READ operations only in this slice: no money movement and no identity write crosses the
 * port yet (capture, release, refund, createDeposit, notify.send, consent and guardian checks keep their contract and answer 501 PORT_OP_NOT_WIRED until
 * the owning team wires them and the founder's money-movement gate allows it).
 */
@Injectable()
export class SharedPortHandlers implements OnModuleInit {
  constructor(private readonly registry: PortRegistry, private readonly patients: PatientService, private readonly pay: PayService) {}
  onModuleInit() {
    this.registry.register('patient-identity', 'resolveSubject', async (i: { sub: string }) => {
      const p = i?.sub ? await this.patients.profileBySub(String(i.sub)) : null;
      return p ? { exists: true, sub: p.sub, locale: (p as { locale?: string }).locale ?? null, profileComplete: !!(p.phone && p.nameEn) } : { exists: false };
    });
    this.registry.register('pay', 'intentForBooking', async (i: { bookingId: string }) => {
      const p = i?.bookingId ? await this.pay.intentForBooking(String(i.bookingId)) : null;
      return p ? { paymentId: p.id, status: p.status, amountMinor: p.amountMinor, currency: p.currency } : null;
    });
  }
}
