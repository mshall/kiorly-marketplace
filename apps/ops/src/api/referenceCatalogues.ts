import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rawApi, rawText } from "./client";

/** Kiorly admin and Kiorex console, Reference catalogues (ADR-063). The platform holds the master lists; nothing is kept here beyond the query cache. */
export const CATALOGUE_KINDS = ["DRUG_EG", "LAB_LOINC", "RAD_LOINC_PLAYBOOK", "DENTAL_PROCEDURE_CURATED"] as const; // imaging and dental since contracts 1.70.0
export type CatalogueKind = (typeof CATALOGUE_KINDS)[number];
export type ImportStatus = "DRAFT" | "VALIDATED" | "PENDING_APPROVAL" | "APPLIED" | "REJECTED" | "CANCELLED" | "SUPERSEDED";
export interface CatalogueInfo { kind: CatalogueKind; name: string; nameAr: string | null; licenceCode: string | null; attributionText: string; exportAllowed: boolean; snapshotSeq: number; asOf: string | null; sourceName: string | null; sourceVersion: string | null; itemCount: number; pendingApprovals?: number }
export interface Overview { catalogues: CatalogueInfo[]; capabilities: { canImport: boolean; canApprove: boolean; you: string }; loincNotice: string }
export interface ItemSource { name: string; asOf: string; licenceCode: string; sourceVersion: string | null }
export interface RefItem { itemKey: string; version: number; status: "ACTIVE" | "WITHDRAWN"; code: string; nameEn: string; nameAr: string | null; subtitle: string | null; form: string | null; group: string | null; lifecycle: string | null; payload: Record<string, unknown>; snapshotSeq: number; effectiveFrom: string; source: ItemSource }
export interface ItemPage { catalogue: CatalogueInfo; items: RefItem[]; nextCursor: string | null }
export interface ItemDetail { catalogue: CatalogueInfo; current: RefItem; history: Array<RefItem & { importId: string; effectiveTo: string | null; evidenceRef: string | null }> }
export interface DiffSample { code: string; name: string; fields?: Array<{ field: string; from: unknown; to: unknown }> }
export interface Diff { baseSnapshotSeq: number; added: number; changed: number; unchanged: number; reinstated: number; withdrawn: number; currentActive: number; largeRemoval: boolean; samples: { added: DiffSample[]; changed: DiffSample[]; withdrawn: DiffSample[] }; applied?: { added: number; changed: number; withdrawn: number } }
export interface ImportView {
  id: string; kind: CatalogueKind; status: ImportStatus; mode: "FULL" | "DELTA"; restoreOfSeq: number | null; fileName: string | null; fileSha256: string | null; fileBytes: number | null; rowCount: number;
  sourceName: string; licenceCode: string; licenceEvidenceRef: string; sourceAsOf: string; sourceVersion: string | null; note: string | null; errorCount: number; warningCount: number; warningsAcknowledged: boolean;
  mapping: { _detected?: Record<string, string> } | null; distinctValues: Record<string, Array<{ value: string; count: number }>> | null; diff: Diff | null;
  createdBy: string; createdByEmail: string | null; createdAt: string; submittedAt: string | null; decidedBy: string | null; decidedAt: string | null; decisionNote: string | null; appliedSnapshotSeq: number | null;
}
export interface Issue { id: number; rowNo: number | null; severity: "ERROR" | "WARNING"; code: string; message: string }
export interface Filters { q: string; form: string; group: string; lifecycle: string; status: string; hasArabic: boolean; hasGtin: boolean }

const B = "/admin/reference-catalogues";
export const KEY = ["reference-catalogues"] as const;
export const useOverview = () => useQuery({ queryKey: KEY, queryFn: () => rawApi<Overview>("GET", B), refetchInterval: 60_000 });
export const useFacets = (kind: CatalogueKind) => useQuery({ queryKey: [...KEY, kind, "facets"], queryFn: () => rawApi<{ form: string[]; group: string[]; lifecycle: string[] }>("GET", `${B}/${kind}/facets`) });

export const filterQuery = (f: Partial<Filters>, extra: Record<string, string> = {}) => {
  const p = new URLSearchParams();
  if (f.q?.trim()) p.set("q", f.q.trim());
  for (const k of ["form", "group", "lifecycle", "status"] as const) if (f[k]) p.set(k, f[k]!);
  if (f.hasArabic) p.set("hasArabic", "true");
  if (f.hasGtin) p.set("hasGtin", "true");
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};
export const useItems = (kind: CatalogueKind, f: Filters) => useInfiniteQuery({
  queryKey: [...KEY, kind, "items", f], initialPageParam: "" as string,
  queryFn: ({ pageParam }) => rawApi<ItemPage>("GET", `${B}/${kind}/items${filterQuery(f, { limit: "50", ...(pageParam ? { cursor: pageParam } : {}) })}`),
  getNextPageParam: (last) => last.nextCursor ?? undefined,
});
export const useItem = (kind: CatalogueKind, key: string | null) => useQuery({ queryKey: [...KEY, kind, "item", key], enabled: !!key, queryFn: () => rawApi<ItemDetail>("GET", `${B}/${kind}/items/${encodeURIComponent(key!)}`) });
export const useImports = (kind: CatalogueKind) => useQuery({ queryKey: [...KEY, kind, "imports"], queryFn: () => rawApi<{ items: ImportView[] }>("GET", `${B}/${kind}/imports`), refetchInterval: 30_000 });
export const useImport = (id: string | null) => useQuery({ queryKey: [...KEY, "import", id], enabled: !!id, queryFn: () => rawApi<ImportView>("GET", `${B}/imports/${id}`) });
export const useIssues = (id: string | null, severity: string) => useQuery({ queryKey: [...KEY, "issues", id, severity], enabled: !!id, queryFn: () => rawApi<{ items: Issue[]; nextCursor: string | null }>("GET", `${B}/imports/${id}/issues${severity ? `?severity=${severity}` : ""}`) });
export const exportCsv = (kind: CatalogueKind, f: Filters) => rawText(`${B}/${kind}/export.csv${filterQuery(f)}`);
export const diffCsv = (id: string) => rawText(`${B}/imports/${id}/diff.csv`);

function useChange<V, R = unknown>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }) });
}
export const useCreateImport = () => useChange((v: { kind: CatalogueKind; body: Record<string, unknown> }) => rawApi<ImportView>("POST", `${B}/${v.kind}/imports`, v.body));
export const useUploadFile = () => useChange((v: { id: string; file: File }) => v.file.arrayBuffer().then((b) => rawApi<ImportView>("PUT", `${B}/imports/${v.id}/file?name=${encodeURIComponent(v.file.name)}`, b, { binary: true })));
export const useImportAction = () => useChange((v: { id: string; action: "submit" | "cancel" | "approve" | "reject" | "rediff"; body?: Record<string, unknown> }) => rawApi<ImportView>("POST", `${B}/imports/${v.id}/${v.action}`, v.body ?? {}));
export const useRestore = () => useChange((v: { kind: CatalogueKind; toSnapshotSeq: number; note?: string }) => rawApi<ImportView>("POST", `${B}/${v.kind}/restore`, { toSnapshotSeq: v.toSnapshotSeq, note: v.note }));
