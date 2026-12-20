import { CATALOGUE_KINDS, type CatalogueInfo, type CatalogueKind, type Filters, type ImportStatus, type ImportView } from "@/api/referenceCatalogues";

export const emptyFilters = (): Filters => ({ q: "", form: "", group: "", lifecycle: "", status: "", hasArabic: false, hasGtin: false });
export const LICENCES: Record<CatalogueKind, string[]> = { DRUG_EG: ["EDA_WRITTEN_PERMISSION"], LAB_LOINC: ["LOINC_LICENCE"], RAD_LOINC_PLAYBOOK: ["LOINC_RADLEX_LICENCE"], DENTAL_PROCEDURE_CURATED: ["KIORLY_CURATED"] };
export const isLoinc = (k: CatalogueKind) => k === "LAB_LOINC";
/** The import must name the source release (LOINC tables, and the Radiology Playbook shipped with a LOINC release). */
export const needsRelease = (k: CatalogueKind, licence: string) => (k === "LAB_LOINC" && licence === "LOINC_LICENCE") || (k === "RAD_LOINC_PLAYBOOK" && licence === "LOINC_RADLEX_LICENCE");
export const parseKind = (v: string | null): CatalogueKind => (CATALOGUE_KINDS as readonly string[]).includes(v ?? "") ? (v as CatalogueKind) : "DRUG_EG";

/** What the signed-in person may do with an import right now. The API enforces every rule again; this only decides which buttons exist. */
export function importActions(i: ImportView, caps: { canImport: boolean; canApprove: boolean; you: string }) {
  const mine = i.createdBy === caps.you;
  const open: ImportStatus[] = ["DRAFT", "VALIDATED", "PENDING_APPROVAL"];
  return {
    upload: caps.canImport && mine && (i.status === "DRAFT" || i.status === "VALIDATED") && !i.restoreOfSeq,
    submit: caps.canImport && mine && i.status === "VALIDATED",
    cancel: caps.canImport && mine && open.includes(i.status),
    approve: caps.canApprove && !mine && i.status === "PENDING_APPROVAL",
    awaitingYou: caps.canApprove && !mine && i.status === "PENDING_APPROVAL",
    awaitingOther: mine && i.status === "PENDING_APPROVAL",
    rediff: caps.canImport && mine && open.includes(i.status),
  };
}

export const statusTone = (s: ImportStatus) => (s === "APPLIED" ? "success" : s === "REJECTED" || s === "CANCELLED" ? "danger" : s === "PENDING_APPROVAL" ? "warning" : s === "SUPERSEDED" ? "neutral" : "info") as "success" | "danger" | "warning" | "neutral" | "info";
export const licenceTone = (c: string | null) => (c === null ? "warning" : c === "TEST_FIXTURE" ? "danger" : "success") as "warning" | "danger" | "success";
export const needsLoincNotice = (c: CatalogueInfo | undefined) => c?.kind === "LAB_LOINC";
export const fmtBytes = (n: number | null) => (n === null ? "" : n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const shortSha = (s: string | null) => (s ? s.slice(0, 12) : "");
export const asOfOk = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).getTime() <= Date.now() + 86_400_000;
