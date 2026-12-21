import { Injectable } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * Public, read-only facts for other bounded contexts (revenue assurance, analytics). Callers do their own authorization: every method is
 * keyed by agency or by case, never "everything". No supplier rates, internal costs or CRM records are exposed here.
 */
@Injectable()
export class MedicalTravelReadService {
  constructor(private readonly prisma: PrismaService) {}

  /** Marketplace inquiries of one agency: the acquisition facts (origin, time, patient request group). */
  inquiries(agencyId: string, since?: Date) {
    return this.prisma.travelInquiry.findMany({
      where: { agencyId, ...(since ? { createdAt: { gte: since } } : {}) },
      select: { id: true, agencyId: true, origin: true, patientSub: true, procedureId: true, market: true, groupRef: true, status: true, surgicalCaseId: true, practitionerId: true, facilityId: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Every agreement version of the agency, so a caller can snapshot the one in force at a moment. */
  agreements(agencyId: string) {
    return this.prisma.travelAgreement.findMany({ where: { agencyId }, orderBy: [{ agreementRef: 'asc' }, { version: 'asc' }] });
  }

  /** What was sold on one surgical case through an agency: inquiry, accepted quotation and trip status. Null for a case with no agency. */
  async caseFacts(surgicalCaseId: string) {
    const inquiry = await this.prisma.travelInquiry.findFirst({ where: { surgicalCaseId } });
    if (!inquiry) return null;
    const [quotation, trip] = await Promise.all([
      this.prisma.travelQuotation.findFirst({ where: { inquiryId: inquiry.id, status: 'ACCEPTED' } }),
      this.prisma.travelTrip.findFirst({ where: { agencyId: inquiry.agencyId, inquiryId: inquiry.id }, select: { id: true, status: true } }),
    ]);
    return { inquiryId: inquiry.id, agencyId: inquiry.agencyId, origin: inquiry.origin, inquiredAt: inquiry.createdAt, quotation, trip };
  }

  /**
   * Supplier facts for leakage detection: rate lines that went up between the last two contract versions, and recorded invoices past their due date
   * with no recorded payment. Amounts are what the agency typed in; nothing here is a ledger.
   */
  async supplierSignals(agencyId: string, now = new Date()) {
    const contracts = await this.prisma.travelSupplierContract.findMany({ where: { agencyId }, orderBy: [{ supplierId: 'asc' }, { version: 'desc' }] });
    const priceIncreases: Array<{ supplierId: string; key: string; fromMinor: number; toMinor: number; version: number }> = [];
    const bySupplier = new Map<string, typeof contracts>();
    for (const c of contracts) bySupplier.set(c.supplierId, [...(bySupplier.get(c.supplierId) ?? []), c]);
    for (const [supplierId, [latest, previous]] of bySupplier) {
      if (!previous) continue;
      type Rate = { key: string; unitPriceMinor: number; currency: string };
      for (const r of latest.ratesJson as unknown as Rate[]) {
        const old = (previous.ratesJson as unknown as Rate[]).find((x) => x.key === r.key && x.currency === r.currency);
        if (old && r.unitPriceMinor > old.unitPriceMinor) priceIncreases.push({ supplierId, key: r.key, fromMinor: old.unitPriceMinor, toMinor: r.unitPriceMinor, version: latest.version });
      }
    }
    const overdue = await this.prisma.travelAccommodation.findMany({ where: { agencyId, invoiceDueAt: { lt: now }, invoicePaidAt: null, invoiceMinor: { gt: 0 }, status: { not: 'CANCELLED' } }, select: { id: true, supplierId: true, tripId: true, invoiceRef: true, invoiceMinor: true, currency: true, invoiceDueAt: true } });
    return { priceIncreases, overdueInvoices: overdue };
  }
}
