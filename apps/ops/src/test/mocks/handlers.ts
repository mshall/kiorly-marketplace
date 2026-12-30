// Mock-server (VITE_MOCK=1 / unit tests). Flag endpoints replicate the real control-plane response shapes
// (apps/api/src/control-plane/flags.service.ts). OP-01..06 endpoints are mocked until the API serves them.
import { http, HttpResponse } from "msw";
import type { FlagAudit, FlagRequest, FlagRow } from "@/api/hooks";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const err = (status: number, code: string, message: string) => HttpResponse.json({ code, message }, { status });

type Def = { key: string; product: string; class: string; scopes: string[]; dependsOn: string[]; moneyPath: boolean; launchLocked: boolean; whenOff: string };
const defs: Def[] = [
  { key: "kiorly.marketplace", product: "kiorly", class: "MODULE", scopes: ["GLOBAL", "MARKET"], dependsOn: [], moneyPath: false, launchLocked: false, whenOff: "Search shows clinic phone only; no new bookings; existing bookings honoured" },
  { key: "kiorly.pay_deposits", product: "kiorly", class: "COMMERCIAL", scopes: ["GLOBAL", "MARKET"], dependsOn: ["kiorly.marketplace"], moneyPath: true, launchLocked: false, whenOff: "Deposit-required visit types bookable without deposit or hidden" },
  { key: "kiorly.reviews", product: "kiorly", class: "MODULE", scopes: ["GLOBAL", "MARKET"], dependsOn: ["kiorly.marketplace"], moneyPath: false, launchLocked: false, whenOff: "No new reviews; aggregates still displayed" },
  { key: "kiorly.family_accounts", product: "kiorly", class: "MODULE", scopes: ["GLOBAL", "MARKET"], dependsOn: [], moneyPath: false, launchLocked: false, whenOff: "Existing dependants kept; cannot add new" },
  { key: "kiorly.telemedicine", product: "kiorly", class: "LAUNCH_LOCKED", scopes: ["GLOBAL", "MARKET"], dependsOn: [], moneyPath: false, launchLocked: true, whenOff: "Video option hidden" },
  { key: "kiorly.ai_navigation", product: "kiorly", class: "LAUNCH_LOCKED", scopes: ["GLOBAL", "MARKET"], dependsOn: [], moneyPath: false, launchLocked: true, whenOff: "Plain specialty search" },
  { key: "clinic.kiorly_listing", product: "kiorly-clinic", class: "MODULE", scopes: ["GLOBAL", "MARKET", "ORG"], dependsOn: ["kiorly.marketplace"], moneyPath: false, launchLocked: false, whenOff: "Listings PAUSED on Kiorly; confirmed bookings honoured" },
  { key: "clinic.commission_settlement", product: "kiorly-clinic", class: "COMMERCIAL", scopes: ["GLOBAL", "MARKET"], dependsOn: ["clinic.kiorly_listing"], moneyPath: true, launchLocked: false, whenOff: "New commission charges stop; confirmed charges still settle" },
  { key: "whatsapp_reminders", product: "kiorly-clinic", class: "INTEGRATION", scopes: ["GLOBAL", "MARKET", "ORG"], dependsOn: [], moneyPath: false, launchLocked: false, whenOff: "Reminders stop; manual call list shown" },
  { key: "clinic.home_visits", product: "kiorly-clinic", class: "LAUNCH_LOCKED", scopes: ["GLOBAL", "MARKET", "ORG", "COHORT"], dependsOn: [], moneyPath: false, launchLocked: true, whenOff: "Home visit types hidden for new bookings" },
  { key: "account.passkeys", product: "kiorly-account", class: "MODULE", scopes: ["GLOBAL", "MARKET"], dependsOn: [], moneyPath: false, launchLocked: false, whenOff: "OTP only" },
  { key: "pharmacy.module", product: "kiorly-pharmacy", class: "MODULE", scopes: ["GLOBAL", "MARKET", "ORG"], dependsOn: [], moneyPath: false, launchLocked: false, whenOff: "No new sign-ups; existing tenants read-only with export" },
  { key: "lab.module", product: "kiorly-lab", class: "MODULE", scopes: ["GLOBAL", "MARKET", "ORG"], dependsOn: [], moneyPath: false, launchLocked: false, whenOff: "No new sign-ups; existing tenants read-only with export" },
];

interface Ov { key: string; scope: string; scopeId: string; reason: string; ticket: string; setBy: string; expiresAt: string | null; startsAt: string | null; at: string }
const S = {
  version: 7,
  overrides: [] as Ov[],
  gates: new Map<string, { gateId: string; approver: string; approvedOn: string; documentUrl: string; approvalTicketId?: string }>(),
  audit: [] as FlagAudit[],
  requests: [] as FlagRequest[],
  tickets: [] as MockTicket[],
};
export interface MockTicket { id: string; ticketNo: string; kind: string; subjectKey: string; scope: string; scopeId: string; market: string | null; requestedBy: string; approverSub: string; approverName: string; approvedOn: string; justificationCategory: string; justificationNote: string; status: string; expiresAt: string | null; externalRef: string | null; revokedAt: string | null; revokedBy: string | null; revokeReason: string | null; createdBy: string; createdAt: string }
const GATE_IDS: Record<string, string[]> = { "kiorly.telemedicine": ["GTEL1", "GTEL2"], "clinic.home_visits": ["GHV1", "GHV2"] };
export const MOCK_ORGS = [
  { id: "org_nile", name: "Nile Clinic", nameAr: "عيادة النيل", market: "EG", status: "VERIFIED", isSynthetic: false, products: [{ product: "kiorly-clinic", localId: "ten_nile" }] },
  { id: "org_test", name: "Test Pharmacy", nameAr: "صيدلية تجريبية", market: "EG", status: "DRAFT", isSynthetic: true, products: [] },
];
export const ACTOR = "ops-1";

export function resetOpsMock() {
  S.version = 7; S.overrides = []; S.gates.clear(); S.audit = []; S.tickets = [];
  S.requests = [{ id: "req_seed", flagKey: "kiorly.pay_deposits", scope: "GLOBAL", scopeId: "", value: "OFF", reason: "PSP degraded — pausing new deposits", ticket: "OPS-412", expiresAt: null, requestedBy: "ops-2", status: "PENDING", approvedBy: null, emergency: false, reviewDueAt: null, reviewedBy: null, reviewedAt: null, createdAt: ago(25), decidedAt: null }];
}
resetOpsMock();

function evalFlag(d: Def, market: string): { effective: boolean; reason: string } {
  const off = (k: string, m?: string) => S.overrides.some((o) => o.key === k && ((o.scope === "GLOBAL") || (m && o.scope === "MARKET" && o.scopeId === m)));
  if (off(d.key, market)) return { effective: false, reason: "FLAG_OFF" };
  for (const p of d.dependsOn) { const pd = defs.find((x) => x.key === p); if (pd && !evalFlag(pd, market).effective) return { effective: false, reason: "DEPENDENCY_OFF" }; }
  if (d.launchLocked && !S.gates.has(d.key)) return { effective: false, reason: "AWAITING_GATE" };
  return { effective: true, reason: "DEFAULT" };
}

function row(d: Def, market: string): FlagRow {
  const m = evalFlag(d, market);
  const g = evalFlag(d, "");
  const ovs = S.overrides.filter((o) => o.key === d.key);
  const src = ovs.find((o) => o.scope === "GLOBAL") ?? ovs.find((o) => o.scope === "MARKET" && o.scopeId === market);
  const last = S.audit.find((a) => a.flagKey === d.key);
  const gate = S.gates.get(d.key);
  return {
    key: d.key, product: d.product, class: d.class, scopes: d.scopes, dependsOn: d.dependsOn, moneyPath: d.moneyPath, launchLocked: d.launchLocked, whenOff: d.whenOff, gateHint: d.launchLocked ? "Gate evidence required" : null,
    effective: { global: g.effective, market: { [market]: m.effective } },
    state: m.effective ? "ON" : m.reason === "AWAITING_GATE" ? "ON_AWAITING_GATE" : "OFF", reason: m.reason,
    source: src ? { scope: src.scope, scopeId: src.scopeId, reason: src.reason, ticket: src.ticket, setBy: src.setBy, expiresAt: src.expiresAt, at: src.at } : m.reason === "AWAITING_GATE" ? { scope: "GATE" } : m.reason === "DEPENDENCY_OFF" ? { scope: "DEPENDENCY" } : { scope: "DEFAULT" },
    overrides: ovs.map((o) => ({ scope: o.scope, scopeId: o.scopeId, reason: o.reason, ticket: o.ticket, expiresAt: o.expiresAt, startsAt: o.startsAt })),
    gate: gate ?? null, gateIds: GATE_IDS[d.key] ?? [], edition: null, gates: gate ? [gate] : [], missingGates: d.launchLocked && !gate ? (GATE_IDS[d.key] ?? ["ANY"]) : [],
    lastChange: last ? { at: last.createdAt, actor: last.actor, event: last.event ?? "TOGGLE", newValue: last.newValue, reason: last.reason } : null,
  };
}

const audit = (a: Partial<FlagAudit> & { flagKey: string }) => S.audit.unshift({ id: `aud_${Math.random().toString(36).slice(2)}`, emergency: false, createdAt: new Date().toISOString(), scope: "GLOBAL", scopeId: "", oldValue: null, newValue: "", actor: ACTOR, reason: null, ticket: null, event: "TOGGLE", expiresAt: null, ...a });

function apply(key: string, b: { scope: string; scopeId?: string; value: string; reason: string; ticket: string; expiresAt?: string; startsAt?: string }, emergency: boolean) {
  const scopeId = b.scope === "GLOBAL" ? "" : (b.scope === "MARKET" ? (b.scopeId ?? "").toUpperCase() : b.scopeId ?? "");
  S.overrides = S.overrides.filter((o) => !(o.key === key && o.scope === b.scope && o.scopeId === scopeId));
  if (b.value === "OFF") S.overrides.push({ key, scope: b.scope, scopeId, reason: b.reason, ticket: b.ticket, setBy: ACTOR, expiresAt: b.expiresAt ?? null, startsAt: b.startsAt ?? null, at: new Date().toISOString() });
  audit({ flagKey: key, scope: b.scope, scopeId, oldValue: b.value === "OFF" ? "ON" : "OFF", newValue: b.value, reason: b.reason, ticket: b.ticket, emergency });
  return ++S.version;
}

export const opsHandlers = [
  http.get("/api/v1/admin/flags", ({ request }) => {
    const u = new URL(request.url); const market = (u.searchParams.get("market") ?? "EG").toUpperCase(); const product = u.searchParams.get("product");
    return HttpResponse.json(defs.filter((d) => !product || d.product === product).map((d) => row(d, market)));
  }),
  http.put("/api/v1/admin/flags/:key/values", async ({ params, request }) => {
    const key = params.key as string; const d = defs.find((x) => x.key === key);
    const b = (await request.json()) as { scope: string; scopeId?: string; value: string; reason: string; ticket: string; expiresAt?: string; startsAt?: string; emergency?: boolean };
    if (!d) return err(404, "FLAG_NOT_FOUND", "Unknown flag");
    if (!d.scopes.includes(b.scope)) return err(400, "SCOPE_NOT_ALLOWED", `${key} cannot be set at ${b.scope} scope`);
    if (b.scope !== "GLOBAL" && !b.scopeId?.trim()) return err(400, "SCOPE_ID_REQUIRED", "scopeId required for market/org scope");
    if (!b.reason?.trim() || !b.ticket?.trim()) return err(400, "REASON_AND_TICKET_REQUIRED", "reason and ticket are required (KXM-OP-08)");
    const twoPerson = b.value === "OFF" && d.moneyPath && b.scope !== "ORG";
    if (twoPerson && !b.emergency) {
      const id = `req_${Math.random().toString(36).slice(2, 8)}`;
      S.requests.unshift({ id, flagKey: key, scope: b.scope, scopeId: b.scopeId ?? "", value: "OFF", reason: b.reason, ticket: b.ticket, expiresAt: b.expiresAt ?? null, requestedBy: ACTOR, status: "PENDING", approvedBy: null, emergency: false, reviewDueAt: null, reviewedBy: null, reviewedAt: null, createdAt: new Date().toISOString(), decidedAt: null });
      audit({ flagKey: key, scope: b.scope, newValue: "OFF", reason: b.reason, ticket: b.ticket, event: "REQUEST" });
      return HttpResponse.json({ status: "PENDING_APPROVAL", requestId: id });
    }
    const version = apply(key, b, !!b.emergency);
    if (twoPerson && b.emergency) S.requests.unshift({ id: `req_${Math.random().toString(36).slice(2, 8)}`, flagKey: key, scope: b.scope, scopeId: b.scopeId ?? "", value: "OFF", reason: b.reason, ticket: b.ticket, expiresAt: null, requestedBy: ACTOR, status: "APPROVED", approvedBy: ACTOR, emergency: true, reviewDueAt: new Date(Date.now() + 24 * 3_600_000).toISOString(), reviewedBy: null, reviewedAt: null, createdAt: new Date().toISOString(), decidedAt: new Date().toISOString() });
    return HttpResponse.json({ status: "APPLIED", version });
  }),
  http.put("/api/v1/admin/flags/:key/gate", async ({ params, request }) => {
    const key = params.key as string; const d = defs.find((x) => x.key === key);
    const b = (await request.json()) as { gateId: string; approver: string; approvedOn: string; documentUrl?: string; approvalTicketId?: string };
    if (!d?.launchLocked) return err(400, "NOT_LAUNCH_LOCKED", `${key} is not launch-locked`);
    let ticketNo = "";
    if (b.approvalTicketId) {
      const tk = S.tickets.find((x) => x.id === b.approvalTicketId);
      if (!tk) return err(404, "APPROVAL_TICKET_NOT_FOUND", "No such approval ticket");
      if (tk.status === "REVOKED") return err(400, "APPROVAL_TICKET_REVOKED", "revoked");
      if (tk.subjectKey !== key || !d.scopes.includes(tk.scope)) return err(400, "APPROVAL_TICKET_MISMATCH", "mismatch");
      ticketNo = tk.ticketNo; b.approver = tk.approverName; b.approvedOn = tk.approvedOn;
    } else {
      if (!b.gateId?.trim() || !b.approver?.trim() || !b.documentUrl?.trim() || !b.approvedOn) return err(400, "GATE_EVIDENCE_INCOMPLETE", "gateId, approver, approvedOn and documentUrl are required (KXM-OP-09)");
      if (!/^https?:\/\//i.test(b.documentUrl)) return err(400, "GATE_DOCUMENT_URL_INVALID", "documentUrl must be an http(s) link");
    }
    S.gates.set(key, { gateId: b.gateId, approver: b.approver, approvedOn: b.approvedOn, documentUrl: b.documentUrl ?? "", ...(b.approvalTicketId ? { approvalTicketId: b.approvalTicketId } : {}) });
    audit({ flagKey: key, newValue: "GATE_SATISFIED", oldValue: "AWAITING_GATE", reason: `${b.gateId} approved by ${b.approver}${ticketNo ? ` (ticket ${ticketNo})` : ""}`, event: "GATE" });
    return HttpResponse.json({ version: ++S.version });
  }),
  http.get("/api/v1/admin/actors/resolve", ({ request }) => {
    const ids = (new URL(request.url).searchParams.get("ids") ?? "").split(",").filter(Boolean);
    const people: Record<string, string> = { "ops-1": "Ops Admin", "ops-2": "Second Admin" };
    return HttpResponse.json(ids.map((id) => (people[id] ? { id, displayName: people[id], kind: "PERSON" } : /^system/.test(id) ? { id, displayName: id, kind: "SYSTEM" } : { id, displayName: id, kind: "UNKNOWN" })));
  }),
  http.get("/api/v1/markets", () => HttpResponse.json([{ code: "EG", live: true }])),
  http.get("/api/v1/admin/gates", () => HttpResponse.json({ gates: ["GKN1", "GTEL1", "GTEL2", "GHV1", "GHV2"].map((gateId) => ({ gateId, nameEn: `${gateId} name`, nameAr: `${gateId} الاسم`, descriptionEn: `${gateId} description`, descriptionAr: `${gateId} الوصف`, whyEn: `${gateId} why`, whyAr: `${gateId} السبب`, approver: "FOUNDER_AFTER_COUNSEL", requirementEn: `${gateId} requirement`, requirementAr: `${gateId} المتطلب`, flags: gateId.startsWith("GHV") ? [{ key: "clinic.home_visits", requiredGates: ["GHV1", "GHV2"], evidence: null }] : [] })) })),
  http.get("/api/v1/admin/organisations/options", ({ request }) => {
    const q = (new URL(request.url).searchParams.get("q") ?? "").toLowerCase();
    return HttpResponse.json({ items: MOCK_ORGS.filter((o) => !q || o.name.toLowerCase().includes(q)), nextCursor: null });
  }),
  http.get("/api/v1/admin/organisations/release-cohorts", () => HttpResponse.json([{ orgRef: "ten_nile", releaseCohort: "pilot", updatedAt: ago(5) }, { orgRef: "ten_x", releaseCohort: "pilot", updatedAt: ago(5) }])),
  http.get("/api/v1/admin/approvals", ({ request }) => {
    const u = new URL(request.url); const flag = u.searchParams.get("flag"); const status = u.searchParams.get("status");
    return HttpResponse.json(S.tickets.filter((t) => (!flag || t.subjectKey === flag) && (!status || t.status === status)));
  }),
  http.post("/api/v1/admin/approvals", async ({ request }) => {
    const b = (await request.json()) as Partial<MockTicket> & { scopeId?: string };
    if (!b.subjectKey || !b.justificationCategory) return err(400, "APPROVAL_JUSTIFICATION_INVALID", "bad");
    const t: MockTicket = { id: `apr_${S.tickets.length + 1}`, ticketNo: `APR-2026-${String(S.tickets.length + 1).padStart(4, "0")}`, kind: b.kind ?? "LAUNCH_GATE", subjectKey: b.subjectKey, scope: b.scope ?? "GLOBAL", scopeId: b.scopeId ?? "", market: b.market ?? null, requestedBy: ACTOR, approverSub: ACTOR, approverName: "Ops Admin", approvedOn: b.approvedOn ?? new Date().toISOString(), justificationCategory: b.justificationCategory, justificationNote: b.justificationNote ?? "", status: "APPROVED", expiresAt: b.expiresAt ?? null, externalRef: b.externalRef ?? null, revokedAt: null, revokedBy: null, revokeReason: null, createdBy: ACTOR, createdAt: new Date().toISOString() };
    S.tickets.unshift(t); return HttpResponse.json(t, { status: 201 });
  }),
  http.post("/api/v1/admin/approvals/:id/revoke", async ({ params, request }) => {
    const t = S.tickets.find((x) => x.id === params.id); if (!t) return err(404, "APPROVAL_TICKET_NOT_FOUND", "none");
    const b = (await request.json()) as { reason: string }; Object.assign(t, { status: "REVOKED", revokeReason: b.reason, revokedBy: ACTOR, revokedAt: new Date().toISOString() }); return HttpResponse.json(t);
  }),
  http.get("/api/v1/admin/approvals/:id/audit", ({ params }) => HttpResponse.json([{ id: "a1", event: "CREATED", actor: ACTOR, detail: String(params.id), createdAt: ago(3) }])),
  http.post("/api/v1/admin/flags/:key/gate/revoke", async ({ params, request }) => {
    const b = (await request.json()) as { reason: string };
    S.gates.delete(params.key as string); audit({ flagKey: params.key as string, newValue: "AWAITING_GATE", reason: b.reason, event: "GATE" });
    return HttpResponse.json({ version: ++S.version });
  }),
  http.get("/api/v1/admin/flags/requests", () => HttpResponse.json(S.requests)),
  http.post("/api/v1/admin/flags/requests/:id/approve", ({ params }) => {
    const r = S.requests.find((x) => x.id === params.id);
    if (!r) return err(404, "REQUEST_NOT_FOUND", "Unknown request");
    if (r.requestedBy === ACTOR) return err(403, "SECOND_APPROVER_REQUIRED", "A different super admin must approve (two-person rule, KXM-OP-10)");
    r.status = "APPROVED"; r.approvedBy = ACTOR; r.decidedAt = new Date().toISOString();
    apply(r.flagKey, { scope: r.scope, scopeId: r.scopeId, value: r.value, reason: r.reason, ticket: r.ticket }, false);
    return HttpResponse.json({ version: S.version });
  }),
  http.post("/api/v1/admin/flags/requests/:id/reject", ({ params }) => {
    const r = S.requests.find((x) => x.id === params.id); if (!r) return err(404, "REQUEST_NOT_FOUND", "Unknown request");
    r.status = "REJECTED"; r.decidedAt = new Date().toISOString(); return HttpResponse.json({ ok: true });
  }),
  http.post("/api/v1/admin/flags/requests/:id/review", ({ params }) => {
    const r = S.requests.find((x) => x.id === params.id); if (!r) return err(404, "REQUEST_NOT_FOUND", "Unknown request");
    r.reviewedBy = ACTOR; r.reviewedAt = new Date().toISOString(); return HttpResponse.json({ ok: true });
  }),
  http.get("/api/v1/admin/flags/audit", ({ request }) => {
    const u = new URL(request.url); const k = u.searchParams.get("flagKey");
    const rows = S.audit.filter((a) => !k || a.flagKey === k);
    if (u.searchParams.get("format") === "csv") return new HttpResponse(["createdAt,flagKey,scope,newValue,actor,reason,ticket", ...rows.map((r) => [r.createdAt, r.flagKey, r.scope, r.newValue, r.actor, r.reason, r.ticket].join(","))].join("\n"), { headers: { "content-type": "text/csv" } });
    return HttpResponse.json(rows);
  }),
  http.get("/api/v1/admin/flags/propagation", () => HttpResponse.json({
    currentVersion: S.version,
    products: [
      { product: "kiorly", snapshotVersion: S.version, lastFetchedAt: ago(0.2), ageSeconds: 12, versionsBehind: 0, status: "IN_SYNC", lastPush: { version: S.version, at: ago(0.3), error: null }, webhookConfigured: true },
      { product: "kiorly-clinic", snapshotVersion: S.version - 1, lastFetchedAt: ago(1.5), ageSeconds: 90, versionsBehind: 1, status: "STALE", lastPush: { version: S.version - 1, at: ago(2), error: "timeout" }, webhookConfigured: true },
      { product: "kiorly-account", snapshotVersion: S.version, lastFetchedAt: ago(0.4), ageSeconds: 25, versionsBehind: 0, status: "IN_SYNC", lastPush: { version: 0, at: null, error: null }, webhookConfigured: false },
      { product: "kiorly-pharmacy", snapshotVersion: 0, lastFetchedAt: null, ageSeconds: null, versionsBehind: S.version, status: "NEVER_FETCHED", lastPush: { version: 0, at: null, error: null }, webhookConfigured: false },
    ],
  })),

  // ---- OP-01..06: real /admin/* wire shapes (apps/api/src/ops) ----
  http.get("/api/v1/admin/providers", ({ request }) => {
    const u = new URL(request.url); const q = (u.searchParams.get("q") ?? "").toLowerCase(); const st = u.searchParams.get("status");
    const all = [
      { id: "p1", clinicId: "cl1", clinicianId: "dr1", status: "LIVE", nameEn: "Dr. Laila Hassan", nameAr: "د. ليلى حسن", specialty: "paediatrics", governorate: "Cairo", ratingAvg: 4.8, ratingCount: 126, sourceVersion: "1", syncedAt: ago(30) },
      { id: "p2", clinicId: "cl2", clinicianId: "dr2", status: "LIVE", nameEn: "Dr. Karim Mansour", nameAr: "د. كريم منصور", specialty: "cardiology", governorate: "Giza", ratingAvg: 4.6, ratingCount: 88, sourceVersion: "1", syncedAt: ago(90) },
      { id: "p3", clinicId: "cl3", clinicianId: "dr3", status: "PAUSED", nameEn: "Dr. Hala Fouad", nameAr: "د. هالة فؤاد", specialty: "dermatology", governorate: "Cairo", ratingAvg: null, ratingCount: 0, sourceVersion: "1", syncedAt: ago(600) },
    ].filter((p) => (!q || p.nameEn.toLowerCase().includes(q)) && (!st || p.status === st));
    return HttpResponse.json({ total: all.length, items: all });
  }),
  http.get("/api/v1/admin/bookings/:id/timeline", ({ params }) => params.id === "bk_demo"
    ? HttpResponse.json({ booking: { id: "bk_demo", status: "CONFIRMED" }, events: [
      { kind: "INTENT", fromStatus: null, toStatus: null, detail: { providerId: "p1" }, createdAt: ago(50) }, { kind: "STATE", fromStatus: "INTENT", toStatus: "HELD", detail: null, createdAt: ago(49) },
      { kind: "KIORLY_CALL", fromStatus: null, toStatus: null, detail: { call: "POST /holds" }, createdAt: ago(49) }, { kind: "STATE", fromStatus: "HELD", toStatus: "CONFIRMED", detail: null, createdAt: ago(46) }],
      payments: [{ id: "pi1", status: "CAPTURED", amountMinor: 15000, currency: "EGP", createdAt: ago(47) }], messages: [], webhooks: [{ eventId: "e1", type: "APPOINTMENT_CONFIRMED", status: "APPLIED", at: ago(45) }], outbox: [] })
    : HttpResponse.json({ code: "BOOKING_NOT_FOUND", message: "Booking not found" }, { status: 404 })),
  http.get("/api/v1/admin/outbox", () => HttpResponse.json({ stats: { pending: 3, failed: 0, dead: 1, lagMs: 4000, lagAlert: false }, items: [
    { id: "ob1", type: "APPOINTMENT_CONFIRMED", aggregateType: "Booking", aggregateId: "bk_demo", target: "KIORLY", status: "DEAD", attempts: 8, lastError: "502 from upstream", createdAt: ago(240) },
    { id: "ob2", type: "REVIEW_INVITATION_ELIGIBLE", aggregateType: "Booking", aggregateId: "bk_77", target: "INTERNAL", status: "PENDING", attempts: 0, lastError: null, createdAt: ago(1) }] })),
  http.post("/api/v1/admin/outbox/:id/replay", () => HttpResponse.json({ ok: true })),
  // Q-715 audit durability visibility (BC 0.107.0+ operator reads): outstanding local DEAD/QUARANTINED audit rows, the
  // whole-chain age alert and the audit-day seal state / refusal (POST seal is a super_admin answer, refusal is a 200 body).
  http.get("/api/v1/admin/outbox/audit-recovery", () => HttpResponse.json({
    scope: "local-outbox", generatedAt: ago(0),
    ageAlert: { scope: "local-outbox", level: "WARN", oldestAgeMs: 900_000, reasons: ["QUARANTINED_OUTSTANDING", "DEAD_OUTSTANDING", "OLDEST_AGE_WARN"], thresholds: { warnMs: 300_000, criticalMs: 3_600_000 }, state: { pending: 2, dead: 3, oldest: ago(15) }, checkedAt: ago(0) },
    items: [
      { id: "obq1", status: "QUARANTINED", attempts: 8, quarantined: true, createdAt: ago(15), nextAttemptAt: null, plan: { allowed: ["REPLAY", "QUARANTINE_REVIEW"], requiresOperator: true, reasons: ["OUTSTANDING_EVENT", "QUARANTINED_ROW"] } },
      { id: "obq2", status: "DEAD", attempts: 8, quarantined: false, createdAt: ago(30), nextAttemptAt: null, plan: { allowed: ["REPLAY", "QUARANTINE_REVIEW"], requiresOperator: true, reasons: ["OUTSTANDING_EVENT", "DEAD_ROW"] } },
      { id: "obq3", status: "QUARANTINED", attempts: 3, quarantined: true, createdAt: ago(5), nextAttemptAt: null, plan: { allowed: ["QUARANTINE_REVIEW"], requiresOperator: true, reasons: ["INCONSISTENT_ROW"] } },
    ],
    summary: { total: 3, operatorRequired: 3, replayable: 2, reviewOnly: 1 },
  })),
  http.get("/api/v1/admin/audit-integrity/age-alert", () => HttpResponse.json({ scope: "owner-chain", chain: "kiorly", level: "WARN", oldestAgeMs: 900_000, reasons: ["QUARANTINED_OUTSTANDING", "DEAD_OUTSTANDING"], thresholds: { warnMs: 300_000, criticalMs: 3_600_000 }, drain: { pending: 2, dead: 3, oldest: ago(15) }, unavailableProducers: [], checkedAt: ago(0) })),
  http.get("/api/v1/admin/audit-integrity/verify", () => HttpResponse.json({ ok: true, checkpoints: 3, sealedRows: 120, unsealedRows: 2, failures: [], lastSealedAt: ago(200), verifiedAt: ago(0), chain: "kiorly", pendingDrain: { pending: 2, dead: 3, oldest: ago(15) }, pendingDrainState: "PENDING_DRAIN" })),
  http.post("/api/v1/admin/audit-integrity/seal", () => HttpResponse.json({ sealed: false, seq: 3, reason: "PENDING_DRAIN", pendingDrain: { pending: 2, dead: 3, oldest: ago(15) } })),
  http.get("/api/v1/admin/payments/dashboard", () => HttpResponse.json({
    intents: [{ status: "CAPTURED", _count: 210, _sum: { amountMinor: 3150000 } }], refunds: [{ status: "PENDING", _count: 2, _sum: { amountMinor: 30000 } }, { status: "SUCCEEDED", _count: 9, _sum: { amountMinor: 135000 } }],
    payouts: [{ id: "po1", payoutRef: "r1", clinicId: "cl1", amountMinor: 520000, currency: "EGP", status: "SENT", paidAt: ago(1440), createdAt: ago(1440) }],
    reconciliationRuns: [{ id: "rr1", kind: "PSP_DAILY", status: "DISCREPANCIES", discrepancies: [{}], createdAt: ago(300) }, { id: "rr2", kind: "BOOKING_NIGHTLY", status: "OK", discrepancies: [], createdAt: ago(900) }], balances: [] })),
  http.get("/api/v1/admin/moderation", () => HttpResponse.json([
    { id: "m1", reviewId: "r1", reason: "PHI,ABUSE", status: "OPEN", createdAt: ago(60) }, { id: "m2", reviewId: "r2", reason: "PHI", status: "OPEN", createdAt: ago(1400) }])),
  http.post("/api/v1/admin/moderation/:id/resolve", () => HttpResponse.json({ ok: true })),
  http.get("/api/v1/admin/liquidity", () => HttpResponse.json({ windowDays: 30, listedDoctors: 102, liveDoctors: 96, bookingsByStatus: [{ status: "CONFIRMED", count: 210 }, { status: "COMPLETED", count: 140 }], searchToBook: 0.084, searches: 5200, confirmedBookings: 437, attended: 132, noShow: 17, noShowRate: 0.114, slotsPerDay: "TODO: needs Kiorly slot count API (not in marketplace contract)" })),
];
export const handlers = opsHandlers;
