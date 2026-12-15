import { createHash } from 'node:crypto';

/** Pure rules of agency packages, quotations, itinerary and dispatch. No I/O, so they are unit tested directly. */

export const COMPONENT_KINDS = ['PROCEDURE', 'DIAGNOSTICS', 'HOSPITAL_STAY', 'AIRPORT_RECEPTION', 'ACCOMMODATION', 'TRANSPORT', 'INTERPRETER', 'COMPANION', 'COORDINATOR', 'RECOVERY', 'RETURN_JOURNEY', 'POST_RETURN', 'OTHER'] as const;
export const MEDICAL_KINDS = new Set(['PROCEDURE', 'DIAGNOSTICS', 'HOSPITAL_STAY', 'RECOVERY']);
/** Travel services are always arranged by the agency or its supplier: never by Kiorly and never by a clinical provider on the agency's behalf. */
export const TRAVEL_KINDS = new Set(['AIRPORT_RECEPTION', 'ACCOMMODATION', 'TRANSPORT', 'RETURN_JOURNEY']);
export const RESPONSIBLE_KINDS = ['AGENCY', 'SUPPLIER', 'FACILITY', 'PRACTITIONER'] as const;

export interface PackageComponent {
  componentId: string;
  kind: string;
  description: string;
  responsibleKind: string;
  /** Registry id for FACILITY / PRACTITIONER, agency id for AGENCY. */
  responsibleRef?: string;
  /** Agency-private supplier record; never published. */
  supplierRef?: string;
  /** Who contracts the service with the patient. The agency unless the provider contracts directly. */
  contractingParty?: string;
  inclusion: 'INCLUDED' | 'OPTIONAL' | 'EXCLUDED';
  quantity?: number;
  unitPriceMinor?: number;
  taxMinor?: number;
  /** Agency-private cost. */
  internalCostMinor?: number;
  cancellationTerms?: string;
  refundTerms?: string;
}

export const lineTotal = (c: PackageComponent) => (c.inclusion === 'INCLUDED' ? (c.unitPriceMinor ?? 0) * (c.quantity ?? 1) + (c.taxMinor ?? 0) : 0);
export const packagePrice = (components: PackageComponent[], discountMinor: number) => Math.max(0, components.reduce((s, c) => s + lineTotal(c), 0) - discountMinor);
export const internalCost = (components: PackageComponent[]) => components.reduce((s, c) => s + (c.inclusion === 'INCLUDED' ? (c.internalCostMinor ?? 0) * (c.quantity ?? 1) : 0), 0);

/** Problems that block publication or quotation. A draft may keep them. */
export function componentProblems(components: PackageComponent[], agencyId: string): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  if (!components.some((c) => c.kind === 'PROCEDURE' && c.inclusion === 'INCLUDED')) out.push('PROCEDURE_COMPONENT_REQUIRED');
  for (const c of components) {
    const at = (code: string) => out.push(`${code}:${c.componentId}`);
    if (ids.has(c.componentId)) at('COMPONENT_ID_DUPLICATE');
    ids.add(c.componentId);
    if (!(COMPONENT_KINDS as readonly string[]).includes(c.kind)) at('COMPONENT_KIND_UNKNOWN');
    if (!(RESPONSIBLE_KINDS as readonly string[]).includes(c.responsibleKind)) at('RESPONSIBLE_PARTY_REQUIRED');
    else if (c.responsibleKind === 'AGENCY' && c.responsibleRef && c.responsibleRef !== agencyId) at('RESPONSIBLE_PARTY_INVALID');
    else if (c.responsibleKind === 'SUPPLIER' && !c.supplierRef) at('SUPPLIER_REQUIRED');
    else if ((c.responsibleKind === 'FACILITY' || c.responsibleKind === 'PRACTITIONER') && !c.responsibleRef) at('RESPONSIBLE_PARTY_REQUIRED');
    if (TRAVEL_KINDS.has(c.kind) && c.responsibleKind !== 'AGENCY' && c.responsibleKind !== 'SUPPLIER') at('TRAVEL_NEEDS_AGENCY');
    if (c.inclusion === 'INCLUDED' && !(Number.isInteger(c.unitPriceMinor) && c.unitPriceMinor! >= 0)) at('PRICE_REQUIRED');
    if (c.inclusion === 'OPTIONAL' && c.unitPriceMinor === undefined) at('PRICE_REQUIRED');
  }
  return out;
}

/** What a patient or a competing agency may see: no supplier identity, no cost, no margin. */
export const publicComponent = (c: PackageComponent) => ({
  componentId: c.componentId, kind: c.kind, description: c.description, inclusion: c.inclusion, quantity: c.quantity ?? 1,
  unitPriceMinor: c.unitPriceMinor ?? null, taxMinor: c.taxMinor ?? 0,
  responsibleKind: c.responsibleKind === 'SUPPLIER' ? 'AGENCY' : c.responsibleKind,
  contractingParty: c.contractingParty ?? 'AGENCY', cancellationTerms: c.cancellationTerms ?? null, refundTerms: c.refundTerms ?? null,
});

const stable = (v: unknown): string => JSON.stringify(v, (_k, val) => (val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val as object).sort(([a], [b]) => (a < b ? -1 : 1))) : val));
export const sha256 = (v: unknown) => createHash('sha256').update(stable(v)).digest('hex');

export const normalizeContact = (phone?: string | null, email?: string | null): string | null => {
  const p = (phone ?? '').replace(/[^\d]/g, '');
  const key = p.length >= 7 ? `p:${p.slice(-10)}` : email?.trim() ? `e:${email.trim().toLowerCase()}` : null;
  return key ? sha256(key) : null;
};

export const overlaps = (aStart: Date, aEnd: Date, bStart: Date, bEnd: Date) => aStart < bEnd && bStart < aEnd;

/** Items that directly or indirectly depend on `changedId`. */
export function dependentsOf(items: Array<{ id: string; dependsOn: string[] }>, changedId: string): string[] {
  const hit = new Set<string>();
  const queue = [changedId];
  while (queue.length) {
    const next = queue.pop()!;
    for (const i of items) if (!hit.has(i.id) && i.id !== changedId && i.dependsOn.includes(next)) { hit.add(i.id); queue.push(i.id); }
  }
  return [...hit];
}

export const ITINERARY_KINDS = ['ARRIVAL', 'AIRPORT_RECEPTION', 'ACCOMMODATION', 'CONSULTATION', 'DIAGNOSTICS', 'ADMISSION', 'PROCEDURE', 'RECOVERY', 'FOLLOW_UP', 'RETURN_TRANSFER', 'DEPARTURE', 'TRANSFER', 'OTHER'] as const;
export const ITINERARY_STATUSES = ['PLANNED', 'REQUESTED', 'CONFIRMED', 'IN_PROGRESS', 'DONE', 'DELAYED', 'MISSED', 'CANCELLED', 'SUBSTITUTED'] as const;
/** A change of these kinds puts everything that depends on the item at risk. */
export const DISRUPTIVE = new Set(['DELAYED', 'MISSED', 'CANCELLED', 'SUBSTITUTED']);
