// "My care" across the Kiorly vertical products in the patient app (same journey and helpers as the web, apps/web/src/api/care.ts) (wave 2, wc-patient, 4 Dec 2026): book Dental, Radiology, Nurse and Physio online with a held
// time (S01), fill forms and outcome questionnaires (S03, T02), accept plans (S16), tick home exercises (T03) and follow a family member's home care (N04).
// Routes: kiorly-platform apps/api/src/verticals (/me/care/*). The providers decide (FEATURE_DISABLED with their flag key renders "not offered here").
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, send as unwrap } from "@/api/client";
import type { Slot } from "@/api/types";

export const newRequestKey = () => `kx-${(globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40)}`;

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
type Opts = { body?: unknown; headers?: Record<string, string> };
const raw = api as unknown as { GET<D>(p: string): R<D>; POST<D>(p: string, o?: Opts): R<D>; DELETE<D>(p: string): R<D> };
const BASE = "/api/v1/me/care";
const enc = encodeURIComponent;
const q = (o: Record<string, string | undefined>) => { const s = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1])).toString(); return s ? `?${s}` : ""; };

export type CareProduct = "DENTAL" | "RADIOLOGY" | "NURSE" | "PHYSIO";
export const CARE_PRODUCTS: CareProduct[] = ["DENTAL", "RADIOLOGY", "NURSE", "PHYSIO"];
export interface CareProvider { providerId: string; product: CareProduct; name: string; nameAr?: string; area?: string; areaAr?: string; homeVisits: boolean; timezone: string }
export interface CareService { serviceRef: string; name: string; nameAr?: string; durationMinutes: number; atHome: boolean; priceMinor: number | null; currency: string; depositMinor: number | null }
export interface CareSlot { startsAt: string; endsAt: string; clinicianRef?: string }
export interface CareSlots { timezone: string; service: CareService; days: { date: string; slots: CareSlot[] }[] }
export interface CareBooking { id: string; providerId: string; product: CareProduct; providerName: string; serviceRef: string; serviceName: string; startsAt: string; endsAt: string; status: "HELD" | "CONFIRMED" | "EXPIRED" | "RELEASED"; holdExpiresAt: string | null; bookingRef: string | null; deposit: { amountMinor: number; currency: string; charged: false } | null }
export interface ScorePoint { at: string; score: number; max: number }
export interface FormDue { templateRef: string; version: number; kind: "INTAKE" | "CONSENT" | "QUESTIONNAIRE" | "OUTCOME"; title: string; titleAr?: string; reason: "BEFORE_VISIT" | "OUTCOME_CHECK" | "CONSENT"; lastSubmittedAt?: string; scores?: ScorePoint[]; trend?: { points: ScorePoint[]; change: number | null; improved: boolean | null } }
export interface FormField { key: string; kind: "TEXT" | "NUMBER" | "BOOLEAN" | "SINGLE" | "MULTI" | "DATE" | "SCALE" | "SIGNATURE"; label: string; labelAr?: string; required?: boolean; options?: { value: string; label: string; labelAr?: string }[]; min?: number; max?: number; maxLength?: number }
export interface FormTemplate { templateRef: string; version: number; kind: FormDue["kind"]; title: string; titleAr?: string; fields: FormField[]; requiresSignature: boolean; instrument?: { code: string } }
export interface PlanItem { ref: string; label: string; labelAr?: string; sessionsPlanned: number; sessionsDone: number; status: string }
export interface CarePlan { planRef: string; version: number; kind: "TREATMENT" | "CARE" | "PROGRAMME"; title: string; titleAr?: string; state: string; phases: { phase: number; title: string; titleAr?: string; items: PlanItem[] }[];
  estimate: { currency: string; lines: { code: string; label: string; labelAr?: string; quantity: number; unitMinor: number | null }[]; totalMinor: number | null; patientShareMinor: number | null; validUntil?: string };
  estimateSha256: string; acceptanceWording?: { status: string; text: string; textAr?: string }; sessions: { done: number; planned: number; left: number }; acceptable: "OK" | "NOT_PRESENTED" | "ESTIMATE_MISMATCH" | "ESTIMATE_EXPIRED" | "WORDING_NOT_APPROVED" }
export interface Exercise { ref: string; name: string; nameAr?: string; sets: number; reps?: number; holdSeconds?: number; perDay: number; mediaUrl?: string; mediaKind?: "IMAGE" | "VIDEO"; notes?: string; notesAr?: string }
export interface CareProgramme { programmeRef: string; title: string; titleAr?: string; date: string; today: { exercise: Exercise; due: number; done: number }[]; adherence: { rate: number | null; due: number; done: number; byDay: { date: string; due: number; done: number }[] } }
/** One provider's answer in a list across providers: its data, or `unavailable` with the reason (the others still show). */
export type PerProvider<T> = { providerId: string; product: CareProduct; providerName: string; unavailable?: string } & Partial<T>;
export interface FamilyGrants { given: { id: string; memberPhoneMasked: string; scope: string; status: "PENDING" | "ACTIVE"; expiresAt: string }[]; received: { id: string; ownerName: string | null; ownerNameAr: string | null; scope: string; status: "PENDING" | "ACTIVE"; expiresAt: string }[] }
export interface FamilyView { owner: { name: string | null; nameAr: string | null }; expiresAt: string; items: PerProvider<{ schedule: { ref: string; startsAt: string; endsAt: string; state: string }[]; carePlan: { title: string; titleAr?: string; goals: string[]; goalsAr?: string[] } | null; visitSummaries: { ref: string; at: string; summary: string; summaryAr?: string }[]; invoices: { invoiceRef: string; totalMinor: number; balanceMinor: number; currency: string }[] }>[] }

// ── pure helpers (unit tested) ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The provider's days in the shape the shared SlotPicker takes. */
export const toPickerDays = (s: CareSlots | undefined): [string, Slot[]][] =>
  (s?.days ?? []).filter((d) => d.slots.length).map((d) => [d.date, d.slots.map((x) => ({ slotId: x.startsAt, startsAt: x.startsAt, endsAt: x.endsAt, visitTypeId: s!.service.serviceRef }))]);
/** Arabic or English text with the English as the fallback. */
export const loc = (lang: string, en: string, ar?: string | null) => (lang.startsWith("ar") && ar ? ar : en);
/** What the app says for a provider refusal: not offered here (a flag off at the provider or a Kiorly launch gate), unreachable, taken, expired, changed, or generic. */
export function careErrorKey(code: string | undefined): "OFF" | "DOWN" | "TAKEN" | "EXPIRED" | "CHANGED" | "GUARDIAN" | "GENERIC" {
  switch (code) {
    case "FEATURE_DISABLED": return "OFF";
    case "VERTICAL_UNAVAILABLE": return "DOWN";
    case "SLOT_UNAVAILABLE": case "SLOT_IN_PAST": return "TAKEN";
    case "HOLD_EXPIRED": return "EXPIRED";
    case "PLAN_CHANGED": case "FORM_CHANGED": return "CHANGED";
    case "NOT_GUARDIAN": return "GUARDIAN";
    default: return "GENERIC";
  }
}
/** Client-side mirror of the server's answer check, shown next to the field (the server decides). */
export function fieldError(f: FormField, v: unknown): "REQUIRED" | "RANGE" | null {
  const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
  if (empty) return f.required ? "REQUIRED" : null;
  if ((f.kind === "NUMBER" || f.kind === "SCALE") && (typeof v !== "number" || (f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max))) return "RANGE";
  return null;
}
export const formComplete = (t: Pick<FormTemplate, "fields" | "requiresSignature">, a: Record<string, unknown>, signedName: string) =>
  t.fields.every((f) => !fieldError(f, a[f.key])) && (!t.requiresSignature || signedName.trim().length >= 2);
/** "6 of 10 left" style progress, null when the plan counts no sessions. */
export const sessionsText = (s: CarePlan["sessions"]) => (s.planned > 0 ? { left: s.left, planned: s.planned, pct: Math.round((s.done / s.planned) * 100) } : null);
export const adherenceTone = (rate: number | null): "success" | "warning" | "danger" | "neutral" => (rate === null ? "neutral" : rate >= 80 ? "success" : rate >= 50 ? "warning" : "danger");
export const E164 = /^\+[1-9]\d{7,14}$/;
export const cleanPhone = (s: string) => s.replace(/[\s-]/g, "");

// ── hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const careKeys = { all: ["care"] as const, providers: (p: CareProduct) => ["care", "providers", p] as const, services: (id: string) => ["care", "services", id] as const, slots: (id: string, s: string) => ["care", "slots", id, s] as const,
  bookings: ["care", "bookings"] as const, forms: (d?: string) => ["care", "forms", d ?? "self"] as const, form: (id: string, r: string) => ["care", "form", id, r] as const, plans: (d?: string) => ["care", "plans", d ?? "self"] as const,
  programmes: (d?: string) => ["care", "programmes", d ?? "self"] as const, family: ["care", "family"] as const, familyView: (id: string) => ["care", "family", id] as const };
export const useCareProviders = (p: CareProduct | null) => useQuery({ queryKey: careKeys.providers(p ?? "DENTAL"), enabled: !!p, retry: 0, queryFn: () => unwrap(raw.GET<{ items: CareProvider[] }>(`${BASE}/providers${q({ product: p ?? undefined })}`)).then((r) => r.items) });
export const useCareServices = (id: string | null) => useQuery({ queryKey: careKeys.services(id ?? ""), enabled: !!id, retry: 0, queryFn: () => unwrap(raw.GET<{ items: CareService[] }>(`${BASE}/providers/${enc(id!)}/services`)).then((r) => r.items) });
export const useCareSlots = (id: string | null, serviceRef: string | null) => useQuery({ queryKey: careKeys.slots(id ?? "", serviceRef ?? ""), enabled: !!id && !!serviceRef, retry: 0, queryFn: () => unwrap(raw.GET<CareSlots>(`${BASE}/providers/${enc(id!)}/slots${q({ serviceRef: serviceRef! })}`)) });
export const useCareBookings = (enabled = true) => useQuery({ queryKey: careKeys.bookings, enabled, retry: 0, queryFn: () => unwrap(raw.GET<{ items: CareBooking[] }>(`${BASE}/bookings`)).then((r) => r.items) });
export function useHoldCare() {
  return useMutation({ mutationFn: (b: { providerId: string; serviceRef: string; startsAt: string; endsAt: string; clinicianRef?: string; dependantId?: string; key: string }) => { const { key, ...body } = b; return unwrap(raw.POST<CareBooking>(`${BASE}/holds`, { body, headers: { "idempotency-key": key } })); } });
}
export function useConfirmCare() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => unwrap(raw.POST<CareBooking>(`${BASE}/bookings/${enc(id)}/confirm`)), onSuccess: () => { void qc.invalidateQueries({ queryKey: careKeys.all }); } });
}
export function useReleaseCare() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => unwrap(raw.DELETE<CareBooking>(`${BASE}/bookings/${enc(id)}`)), onSuccess: () => { void qc.invalidateQueries({ queryKey: careKeys.all }); } });
}
export const useCareForms = (dependantId?: string, enabled = true) => useQuery({ queryKey: careKeys.forms(dependantId), enabled, retry: 0, queryFn: () => unwrap(raw.GET<{ items: PerProvider<{ forms: FormDue[] }>[] }>(`${BASE}/forms${q({ dependantId })}`)).then((r) => r.items) });
export const useCareForm = (id: string, ref: string) => useQuery({ queryKey: careKeys.form(id, ref), retry: 0, queryFn: () => unwrap(raw.GET<FormTemplate>(`${BASE}/providers/${enc(id)}/forms/${enc(ref)}`)) });
export function useSubmitCareForm(id: string, ref: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { version: number; answers: Record<string, unknown>; signedName?: string; dependantId?: string }) => unwrap(raw.POST<{ submissionId: string; score?: ScorePoint }>(`${BASE}/providers/${enc(id)}/forms/${enc(ref)}/submissions`, { body: b })), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["care", "forms"] }); } });
}
export const useCarePlans = (dependantId?: string, enabled = true) => useQuery({ queryKey: careKeys.plans(dependantId), enabled, retry: 0, queryFn: () => unwrap(raw.GET<{ items: PerProvider<{ plans: CarePlan[] }>[] }>(`${BASE}/plans${q({ dependantId })}`)).then((r) => r.items) });
export function useAcceptPlan() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { providerId: string; planRef: string; planVersion: number; estimateSha256: string; dependantId?: string }) => unwrap(raw.POST<{ acceptedAt: string }>(`${BASE}/providers/${enc(b.providerId)}/plans/${enc(b.planRef)}/acceptance`, { body: { planVersion: b.planVersion, estimateSha256: b.estimateSha256, ...(b.dependantId ? { dependantId: b.dependantId } : {}) } })), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["care", "plans"] }); } });
}
export const useCareProgrammes = (dependantId?: string, enabled = true) => useQuery({ queryKey: careKeys.programmes(dependantId), enabled, retry: 0, queryFn: () => unwrap(raw.GET<{ items: PerProvider<{ programmes: CareProgramme[] }>[] }>(`${BASE}/programmes${q({ dependantId })}`)).then((r) => r.items) });
export function useTickExercise() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { providerId: string; programmeRef: string; date: string; exerciseRef: string; done: number; dependantId?: string }) => { const { providerId, programmeRef, ...body } = b; return unwrap(raw.POST<{ today: CareProgramme["today"]; adherence: CareProgramme["adherence"] }>(`${BASE}/providers/${enc(providerId)}/programmes/${enc(programmeRef)}/ticks`, { body, headers: { "idempotency-key": newRequestKey() } })); }, onSuccess: () => { void qc.invalidateQueries({ queryKey: ["care", "programmes"] }); } });
}
export const useFamilyGrants = () => useQuery({ queryKey: careKeys.family, retry: 0, queryFn: () => unwrap(raw.GET<FamilyGrants>(`${BASE}/family`)) });
export const useFamilyView = (id: string | null) => useQuery({ queryKey: careKeys.familyView(id ?? ""), enabled: !!id, retry: 0, queryFn: () => unwrap(raw.GET<FamilyView>(`${BASE}/family/${enc(id!)}/view`)) });
function useFamilyMutation<T, D = unknown>(fn: (v: T) => Promise<D>) { const qc = useQueryClient(); return useMutation({ mutationFn: fn, onSuccess: () => { void qc.invalidateQueries({ queryKey: careKeys.family }); } }); }
export const useInviteFamily = () => useFamilyMutation((b: { phone: string; days: number }) => unwrap(raw.POST<{ status: string; memberPhoneMasked: string }>(`${BASE}/family`, { body: { phone: cleanPhone(b.phone), days: b.days } })));
export const useAcceptFamily = () => useFamilyMutation((id: string) => unwrap(raw.POST(`${BASE}/family/${enc(id)}/accept`)));
export const useEndFamily = () => useFamilyMutation((id: string) => unwrap(raw.DELETE(`${BASE}/family/${enc(id)}`)));
