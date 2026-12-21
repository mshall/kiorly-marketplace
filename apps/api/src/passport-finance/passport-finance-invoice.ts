// PS-06: the co-branded invoice a patient or family payer downloads for one plan. Seller identity first, "Powered by Kiorly" as a footer line: the seller is
// the party that issues the document; Kiorly is named only as the platform. Amounts are integer minor units rendered with the currency's exponent.
import { buildBilingualPdf, type PdfSection } from '@kiorly/platform/commissions/commissions-public';
import { formatMinor } from '@kiorly/platform/finance-documents/finance-documents-public';
import type { PlanTotals } from './passport-finance-core';

export type PassportInvoiceData = {
  invoiceNo: string;
  sellerName: string;
  forName: string | null;
  /** Shown only when the viewer is the patient. */
  serviceLabel: string | null;
  currency: string;
  issuedAt: Date;
  totals: PlanTotals;
  installments: { seq: number; dueAt: Date; amountMinor: number; paidMinor: number }[];
};

const T = {
  en: { title: 'Invoice', no: 'Invoice no.', seller: 'Seller', forPerson: 'For', service: 'Service', issued: 'Issued', total: 'Total', paid: 'Paid', refunded: 'Refunded', pending: 'Pending confirmation', outstanding: 'Outstanding', schedule: 'Payment schedule', due: 'Due', amount: 'Amount', paidCol: 'Paid', powered: 'Powered by Kiorly' },
  ar: { title: 'فاتورة', no: 'رقم الفاتورة', seller: 'البائع', forPerson: 'للمريض', service: 'الخدمة', issued: 'تاريخ الإصدار', total: 'الإجمالي', paid: 'المدفوع', refunded: 'المسترد', pending: 'قيد التأكيد', outstanding: 'المتبقي', schedule: 'جدول السداد', due: 'الاستحقاق', amount: 'المبلغ', paidCol: 'المدفوع', powered: 'مدعوم من كيورلي' },
} as const;

const day = (d: Date) => d.toISOString().slice(0, 10);

export function passportInvoiceSections(d: PassportInvoiceData, lang: 'en' | 'ar'): PdfSection {
  const t = T[lang];
  const m = (n: number) => `${formatMinor(n, d.currency)} ${d.currency}`;
  const rows: PdfSection['rows'] = [
    { kind: 'text', text: d.sellerName, size: 16, bold: true },
    { kind: 'text', text: t.title, size: 12 },
    { kind: 'rule' },
    { kind: 'pair', label: t.no, value: d.invoiceNo },
    { kind: 'pair', label: t.seller, value: d.sellerName },
    ...(d.forName ? [{ kind: 'pair' as const, label: t.forPerson, value: d.forName }] : []),
    ...(d.serviceLabel ? [{ kind: 'pair' as const, label: t.service, value: d.serviceLabel }] : []),
    { kind: 'pair', label: t.issued, value: day(d.issuedAt) },
    { kind: 'gap' },
    { kind: 'pair', label: t.total, value: m(d.totals.totalMinor), bold: true },
    { kind: 'pair', label: t.paid, value: m(d.totals.paidMinor) },
    { kind: 'pair', label: t.refunded, value: m(d.totals.refundedMinor) },
    ...(d.totals.pendingMinor > 0 ? [{ kind: 'pair' as const, label: t.pending, value: m(d.totals.pendingMinor) }] : []),
    { kind: 'pair', label: t.outstanding, value: m(d.totals.outstandingMinor), bold: true },
  ];
  if (d.installments.length > 1) {
    rows.push({ kind: 'gap' }, { kind: 'text', text: t.schedule, bold: true });
    rows.push({ kind: 'columns', cells: ['#', t.due, t.amount, t.paidCol], widths: [1, 3, 3, 3], bold: true });
    for (const i of d.installments) rows.push({ kind: 'columns', cells: [String(i.seq), day(i.dueAt), m(i.amountMinor), m(i.paidMinor)], widths: [1, 3, 3, 3] });
  }
  rows.push({ kind: 'gap' }, { kind: 'rule' }, { kind: 'text', text: t.powered, size: 8 });
  return { direction: lang === 'ar' ? 'rtl' : 'ltr', rows };
}

/** English first, then Arabic right-to-left (or one language), the same convention as the other Kiorly financial documents. */
export function passportInvoicePdf(d: PassportInvoiceData, lang?: 'en' | 'ar'): Buffer {
  return buildBilingualPdf(lang ? [passportInvoiceSections(d, lang)] : [passportInvoiceSections(d, 'en'), passportInvoiceSections(d, 'ar')]);
}
