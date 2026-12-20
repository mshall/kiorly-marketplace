// V4.1 E3 — server-side authoritative unit economics. Never trusts a client snapshot:
// the accepted+frozen quotation comes from the database, the contracted fee only from a signed contract/commission
// config (none exists for surgical cases yet → UNKNOWN), and collected amounts only from posted ledger facts
// (surgical payments do not yet post case-scoped ledger entries → UNKNOWN, never 0).
import { surgicalFinance as finance, surgicalPackage as pkg } from '@kiorly/engines';
import { conflict } from '@kiorly/platform/common/errors';

export interface QuotationRow {
  quotationId: string;
  caseId: string;
  status: string;
  frozen: boolean;
  currency: string;
  patientPayableMinor: number;
  linesJson: unknown;
}

/** Accepted, frozen quotations only. Provider liabilities come from the quotation lines (med: for MEDICAL lines; other lines stay unprefixed → "unrecognized", never assumed travel). */
export function quotationToAuthorized(q: QuotationRow, contract: { contractRef: string; platformFeeMinor: number } | null): finance.AuthorizedQuotation {
  if (q.status !== 'ACCEPTED' || !q.frozen) throw conflict('QUOTATION_NOT_AUTHORITATIVE', 'Only an accepted, frozen quotation can drive financial read models');
  const lines = (Array.isArray(q.linesJson) ? q.linesJson : []) as pkg.QuotationLine[];
  const kindByRecipient = new Map<string, pkg.ComponentKind>();
  for (const l of lines) kindByRecipient.set(l.settlementRecipientRef, l.kind);
  const alloc = pkg.allocateByProvider({ quotationId: q.quotationId, caseRef: q.caseId, lines } as unknown as pkg.PersonalizedQuotation);
  const providerLiabilities: Record<string, number> = {};
  for (const [ref, amt] of Object.entries(alloc)) providerLiabilities[kindByRecipient.get(ref) === 'MEDICAL' ? `med:${ref}` : `other:${ref}`] = amt;
  return {
    quotationId: q.quotationId,
    caseRef: q.caseId,
    status: 'ACCEPTED',
    currency: q.currency,
    gmvMinor: q.patientPayableMinor,
    platformFeeMinor: contract ? contract.platformFeeMinor : null,
    contractRef: contract ? contract.contractRef : null,
    providerLiabilities,
  };
}

export function authoritativeEconomics(q: QuotationRow, opts: { contract?: { contractRef: string; platformFeeMinor: number } | null; ledger?: finance.LedgerFact[]; costs?: Parameters<typeof finance.buildAuthoritativeUnitEconomics>[2] } = {}) {
  return finance.buildAuthoritativeUnitEconomics(quotationToAuthorized(q, opts.contract ?? null), opts.ledger, opts.costs);
}
