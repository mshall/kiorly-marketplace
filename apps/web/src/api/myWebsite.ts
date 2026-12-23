import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
type Verb = <D>(p: string, o?: { body?: unknown }) => R<D>;
const raw = api as unknown as { GET: Verb; POST: Verb };
const BASE = "/api/v1/provider/my-website";

export type SiteRole = "OWNER" | "AUTHOR" | "REVIEWER" | "PUBLISHER" | "BRANCH_MANAGER" | "BILLING";
export type ProductKey = "CLINIC" | "PHARMACY" | "LAB" | "DENTAL" | "RADIOLOGY" | "NURSING";
export interface Blocker { code: string; path?: string; fixLink?: string }
export interface Issue { path: string; code: string; detail?: string }
export interface Change { path: string; change: "ADDED" | "REMOVED" | "CHANGED" }
export interface MySite { siteId: string; slug: string; branchId: string | null; publication: string; roles: SiteRole[] }
export interface Overview {
  site: { siteId: string; slug: string; publication: string; publicationVersion: number; entitlement: string; branchId: string | null };
  url: string | null; domains: Array<{ host: string; origin: string; state: string; isPrimary: boolean }>;
  publicationState: "LIVE" | "NOT_PUBLISHED" | "SUSPENDED" | "UNPUBLISHED" | "WITHDRAWN";
  live: { revisionNumber: number; publishedAt: string; registryApplied: boolean } | null;
  lastRelease: { number: number; publishedAt: string | null; publisherSub: string | null; kind: string } | null;
  draft: { revisionId: string; number: number; state: string; version: number; changeCount: number; changes: Change[]; staleBase: boolean } | null;
  readiness: { ready: boolean; blockers: Blocker[]; issues: Issue[] } | null;
  health: { registryPending: boolean; degradedDomains: string[]; suspended: boolean };
  metrics: { available: boolean; reason?: string };
  shareAssets: { url: string; qrPayload: string; whatsappLink: string | null } | null;
  capabilities: { scheduledPublish: { supported: boolean; reason: string } };
  you: { roles: SiteRole[] }; policy: { separationOfDuties: boolean; smallPracticeDefault: boolean };
}
export interface Appearance { templates: Array<{ id: string; label: string }>; palettes: Array<{ id: string; label: string; primary: string; accent: string; surface: string; text: string }>; fontPairs: Array<{ id: string; label: string; arabic: boolean }>; radii: string[]; allowedTemplates: string[]; theme: { templateId: string; fontPairId: string; radius: string; palette: Record<string, string> } | null; issues: Issue[] }
export interface Section { sectionId: string; type: string; titleI18n?: Record<string, string>; bodyI18n?: Record<string, string>; refs?: string[] }
export interface PageM { pageId: string; slug: string; titleI18n: Record<string, string>; visible: boolean; sections: Section[] }
export interface ProductControls { acceptMode: "INSTANT" | "REQUEST"; leadTimeMinutes: number; maxAdvanceDays: number; pickup: boolean; delivery: boolean; deliveryAreaRefs: string[]; paymentMethodRefs: string[]; cancellationRuleRef: string | null; promotionRefs: string[]; showPublishedReviews: boolean }
export interface ModelM { locales?: string[]; products: Array<{ product: ProductKey; enabled: boolean }>; pages: PageM[]; controls?: Partial<Record<ProductKey, ProductControls>> }
export interface Draft { revisionId: string; number: number; state: string; version: number; model: ModelM }
export interface HistoryRow { revisionId: string; number: number; state: string; kind: string; rollbackOfNumber: number | null; publishedAt: string | null; authorSub: string; publisherSub: string | null }
export interface History { live: { revisionNumber: number } | null; revisions: HistoryRow[]; events: Array<{ event: string; actor: string; createdAt: string }> }
export interface Grant { sub: string; roles: SiteRole[]; branchIds: string[]; updatedAt: string }
export interface Access { grants: Grant[]; policy: { separationOfDuties: boolean }; presets: Record<string, SiteRole[]>; grantableRoles: SiteRole[] }
export interface LaunchReport { runId: string; state: string; stepsCompleted: number; elapsedMs: number; activeMs: number; failures: number; assists: number; targetMs: number; withinTarget: boolean | null; humanEvidence: boolean; cohort: string }
export interface LaunchView { run: { runId: string; product: string; state: string }; currentStep: string | null; steps: string[]; report: LaunchReport; preview?: { path: string; expiresAt: string }; detail?: Record<string, unknown> }

const key = (...k: unknown[]) => ["my-website", ...k];
const enc = encodeURIComponent;
const get = <D,>(p: string) => unwrap(raw.GET<D>(`${BASE}${p}`));
const post = <D,>(p: string, body?: unknown) => unwrap(raw.POST<D>(`${BASE}${p}`, { body: body ?? {} }));
export const useMySites = (organizationId: string) => useQuery({ queryKey: key("sites", organizationId), enabled: !!organizationId, retry: false, queryFn: () => get<{ sites: MySite[] }>(`/sites?organizationId=${enc(organizationId)}`) });
export const useOverview = (siteId: string) => useQuery({ queryKey: key("overview", siteId), enabled: !!siteId, retry: false, queryFn: () => get<Overview>(`/sites/${enc(siteId)}`) });
export const useAppearance = (siteId: string) => useQuery({ queryKey: key("appearance", siteId), enabled: !!siteId, retry: false, queryFn: () => get<Appearance>(`/sites/${enc(siteId)}/appearance`) });
export const useDraft = (siteId: string) => useQuery({ queryKey: key("draft", siteId), enabled: !!siteId, retry: false, queryFn: () => get<{ draft: Draft | null }>(`/sites/${enc(siteId)}/draft`) });
export const useOfferings = (siteId: string, product: string) => useQuery({ queryKey: key("offerings", siteId, product), enabled: !!siteId && !!product, retry: false, queryFn: () => get<{ offerings: Array<{ ref: string; product: string; label: Record<string, string> }> }>(`/sites/${enc(siteId)}/offerings?product=${enc(product)}`) });
export const useHistory = (siteId: string) => useQuery({ queryKey: key("history", siteId), enabled: !!siteId, retry: false, queryFn: () => get<History>(`/sites/${enc(siteId)}/history`) });
export const useAccess = (siteId: string) => useQuery({ queryKey: key("access", siteId), enabled: !!siteId, retry: false, queryFn: () => get<Access>(`/sites/${enc(siteId)}/access`) });
export const useLaunchRuns = (siteId: string) => useQuery({ queryKey: key("launch", siteId), enabled: !!siteId, retry: false, queryFn: () => get<{ runs: LaunchReport[]; summary: { published: number; withinTarget: number; medianElapsedMs: number | null; humanRuns: number; note: string } }>(`/sites/${enc(siteId)}/launch`) });

function useWrite<V, D>(run: (v: V) => Promise<D>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: run, onSettled: () => { void qc.invalidateQueries({ queryKey: ["my-website"] }); } });
}
type Ids = { siteId: string };
export const useOpenDraft = () => useWrite((v: Ids & { product?: ProductKey }) => post<Draft>(`/sites/${enc(v.siteId)}/draft`, { product: v.product }));
export const useEdit = () => useWrite((v: Ids & { revisionId: string; expectedVersion: number; ops: unknown[] }) => post<{ revision: Draft; changes: Change[] }>(`/sites/${enc(v.siteId)}/draft/edit`, { revisionId: v.revisionId, expectedVersion: v.expectedVersion, ops: v.ops }));
export const useDiscard = () => useWrite((v: Ids & { revisionId: string; expectedVersion: number }) => post(`/sites/${enc(v.siteId)}/draft/discard`, { revisionId: v.revisionId, expectedVersion: v.expectedVersion }));
export const useSubmit = () => useWrite((v: Ids & { revisionId: string; expectedVersion: number }) => post(`/sites/${enc(v.siteId)}/draft/submit`, { revisionId: v.revisionId, expectedVersion: v.expectedVersion }));
export const useReview = () => useWrite((v: Ids & { revisionId: string; expectedVersion: number; decision: "APPROVE" | "REJECT" }) => post(`/sites/${enc(v.siteId)}/draft/review`, { revisionId: v.revisionId, expectedVersion: v.expectedVersion, decision: v.decision }));
export const usePreviewLink = () => useWrite((v: Ids & { revisionId: string }) => post<{ path: string; expiresAt: string }>(`/sites/${enc(v.siteId)}/preview-links`, { revisionId: v.revisionId }));
export const usePublish = () => useWrite((v: Ids & { revisionId: string }) => post<{ revision: { number: number }; registryApplied: boolean }>(`/sites/${enc(v.siteId)}/publish`, { revisionId: v.revisionId, publishKey: crypto.randomUUID() }));
export const useRollback = () => useWrite((v: Ids & { toNumber: number }) => post(`/sites/${enc(v.siteId)}/rollback`, { toNumber: v.toNumber, publishKey: crypto.randomUUID() }));
export const useUnpublish = () => useWrite((v: Ids) => post(`/sites/${enc(v.siteId)}/unpublish`));
export const useGrant = () => useWrite((v: Ids & { sub: string; preset?: string; roles?: SiteRole[] }) => post(`/sites/${enc(v.siteId)}/access/grant`, { sub: v.sub, preset: v.preset, roles: v.roles }));
export const useRevoke = () => useWrite((v: Ids & { sub: string }) => post(`/sites/${enc(v.siteId)}/access/revoke`, { sub: v.sub }));
export const usePolicy = () => useWrite((v: Ids & { separationOfDuties: boolean }) => post(`/sites/${enc(v.siteId)}/policy`, { separationOfDuties: v.separationOfDuties }));
export const useLaunchStart = () => useWrite((v: Ids & { product: ProductKey; cohort?: string }) => post<LaunchView>(`/sites/${enc(v.siteId)}/launch`, { product: v.product, cohort: v.cohort }));
export const useLaunchStep = () => useWrite((v: Ids & { runId: string; step: string; input?: Record<string, unknown> }) => post<LaunchView>(`/sites/${enc(v.siteId)}/launch/${enc(v.runId)}/step`, { step: v.step, input: v.input ?? {} }));
export const useLaunchAssist = () => useWrite((v: Ids & { runId: string }) => post<LaunchView>(`/sites/${enc(v.siteId)}/launch/${enc(v.runId)}/assist`, {}));
export const useLaunchAbandon = () => useWrite((v: Ids & { runId: string }) => post<LaunchView>(`/sites/${enc(v.siteId)}/launch/${enc(v.runId)}/abandon`));
