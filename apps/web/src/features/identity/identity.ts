import { useTranslation } from "react-i18next";
import { nameOf, useArabic } from "@/pages/medical-travel/shared";

export const ID = "/api/v1/identity";
export const IDENTITY_FLAG = "kiorly.identity_relationships";
export const KINDS = ["ACCOUNT", "PRACTITIONER", "ORGANIZATION", "FACILITY", "BRANCH", "PRODUCT"] as const;
export const CREDENTIAL_TYPES = ["PROFESSIONAL_LICENCE", "SPECIALTY_CERTIFICATE", "FACILITY_LICENCE", "ORGANIZATION_REGISTRATION", "INSURANCE"] as const;

const ALL = ["VIEW_ORG", "MANAGE_RELATIONSHIPS", "MANAGE_STAFF", "SCHEDULE", "PRACTISE", "VIEW_FINANCE", "COORDINATE_CASES"];
/** What the form offers. The API enforces the same rules (relationships/relationship-rules.ts). */
export const TYPES = {
  MEMBER_OF: { source: ["ACCOUNT"], target: ["ORGANIZATION"], permissions: ALL.filter((p) => p !== "PRACTISE"), evidence: false, agreement: false, expiry: false },
  EMPLOYED_BY: { source: ["ACCOUNT", "PRACTITIONER"], target: ["ORGANIZATION"], permissions: ALL, evidence: false, agreement: false, expiry: false },
  WORKS_AT: { source: ["ACCOUNT", "PRACTITIONER"], target: ["FACILITY", "BRANCH"], permissions: ["SCHEDULE", "PRACTISE", "VIEW_ORG"], evidence: false, agreement: false, expiry: false },
  CONTRACTS_WITH: { source: ["PRACTITIONER", "ORGANIZATION"], target: ["ORGANIZATION"], permissions: ["SCHEDULE", "PRACTISE", "COORDINATE_CASES"], evidence: false, agreement: true, expiry: false },
  COORDINATES_WITH: { source: ["ORGANIZATION"], target: ["ORGANIZATION"], permissions: ["COORDINATE_CASES"], evidence: false, agreement: false, expiry: false },
  DELEGATED_ACCESS: { source: ["ACCOUNT"], target: ["ACCOUNT"], permissions: ["VIEW_ORG", "SCHEDULE"], evidence: false, agreement: false, expiry: true },
  OWNS: { source: ["ACCOUNT", "PRACTITIONER", "ORGANIZATION"], target: ["ORGANIZATION", "FACILITY"], permissions: ALL.filter((p) => p !== "PRACTISE"), evidence: true, agreement: false, expiry: false },
  OPERATES: { source: ["ORGANIZATION"], target: ["FACILITY", "BRANCH"], permissions: [] as string[], evidence: true, agreement: false, expiry: false },
  REPRESENTS: { source: ["ACCOUNT"], target: ["ORGANIZATION"], permissions: ["VIEW_ORG", "MANAGE_RELATIONSHIPS", "MANAGE_STAFF"], evidence: true, agreement: false, expiry: false },
  SUBSCRIBES_TO: { source: ["ORGANIZATION"], target: ["PRODUCT"], permissions: [] as string[], evidence: false, agreement: false, expiry: false },
} as const satisfies Record<string, { source: readonly string[]; target: readonly string[]; permissions: readonly string[]; evidence: boolean; agreement: boolean; expiry: boolean }>;

type Name = { nameEn: string; nameAr: string } | null;
export interface Relationship { id: string; type: string; sourceKind: string; sourceId: string; targetKind: string; targetId: string; source: Name; target: Name; permissions: string[]; status: string; effectiveStatus: string; version: number; validTo: string | null; mayDecide?: boolean; evidenceRef?: string | null }
export interface Credential { id: string; subjectKind: string; subjectId: string; subject?: Name; type: string; issuer: string; number: string; expiresAt: string | null; status: string; effectiveStatus: string; version: number }
export interface Notice { id: string; kind: string; dueAt: string | null; readAt: string | null; createdAt: string }
export interface Claim { id: string; status: string }
export interface Mine { accountSub: string; notices: Notice[]; claims: Claim[]; toConfirm: Array<{ id: string; practitionerId: string; practitioner: Name }> }
export interface Contexts { organizations: Array<{ id: string; name: Name; permissions: string[]; sites: Array<{ kind: string; id: string; name: Name; permissions: string[] }> }> }
export interface Queue {
  relationships: Relationship[];
  credentials: Credential[];
  claims: Array<{ id: string; practitionerId: string; practitioner: Name; evidenceRef: string; facilityId: string | null; confirmedAt: string | null }>;
  disputes: Array<{ id: string; practitionerId: string; practitioner: Name; evidenceRef: string; version: number }>;
  reviewItems: Array<{ id: string; kind: string; refId: string }>;
}

export function useLabel() {
  const { t } = useTranslation();
  return (group: string, code: string) => t(`idn.${group}.${code}`, { defaultValue: code });
}

/** The registry name when there is one, else the kind and the reference. */
export function useWho() {
  const ar = useArabic();
  const label = useLabel();
  return (kind: string, id: string, name: Name | undefined) => nameOf(name, ar) || `${label("kind", kind)} ${id}`;
}

export const tone = (status: string) => (["ACTIVE", "VERIFIED", "APPROVED"].includes(status) ? "success" : ["REVOKED", "REJECTED", "TERMINATED", "EXPIRED"].includes(status) ? "neutral" : "warning");
