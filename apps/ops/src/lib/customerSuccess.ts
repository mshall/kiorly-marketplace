/**
 * Customer Success Center (OPS-01) — client helpers for the Control Center Business workspace.
 * Mirrors API contracts in control-center-customer-success.ts; no AI scoring.
 */

export const CS_API = "/admin/internal/control-center/customer-success";

export type CsHealth = "GREEN" | "AMBER" | "RED" | "UNKNOWN";
export type IndicatorStatus = CsHealth | "NOT_APPLICABLE";

export type CsCapabilities = {
  read: boolean;
  writeTasks: boolean;
  manageAccounts: boolean;
  reports: boolean;
  exportCsv: boolean;
};

export type CsOrgRow = {
  orgRef: string;
  name: string | null;
  nameAr: string | null;
  product: string | null;
  market: string;
  ownerSub: string | null;
  health: CsHealth;
  /** D-71 canonical weighted score before any severe override. */
  healthScore?: number | null;
  healthAggregateStatus?: CsHealth;
  healthOverridden?: boolean;
  healthOverride?: { ref: string; kind: "SAFETY" | "RELIABILITY"; severity: "HIGH" | "CRITICAL" } | null;
  healthDefinitionVersion?: string;
  healthDimensions?: Array<{ key: string; weight: number; status: CsHealth }>;
  indicators: Record<string, IndicatorStatus>;
  onboardingPct: number | null;
  milestonesReached: number;
  milestonesTotal: number;
  bookingsInWindow: number;
  renewalDueAt: string | null;
  daysToRenewal: number | null;
  trialEndsAt: string | null;
  daysToTrialEnd: number | null;
  openTasks: number;
  openEscalations: number;
  overdue: number;
};

export type CsOverview = {
  enabled: boolean;
  generatedAt: string;
  capabilities: CsCapabilities;
  catalogue: Array<{ key: string; source: string; formula: string; thresholds: string }>;
  milestones: string[];
  thresholds: Record<string, number>;
  healthRule: string;
  healthDefinition?: {
    version: string;
    dimensions: Array<{ key: string; label: string; weight: number; indicators: string[]; rule: string }>;
    thresholds: { greenAtLeast: number; amberAtLeast: number };
    severeOverride: { kinds: string[]; severities: string[]; rule: string };
  };
  summary: {
    total: number;
    byHealth: Record<CsHealth, number>;
    unassigned: number;
    mine: number;
    renewalsDue: number;
    trialsEnding: number;
    openEscalations: number;
    overdueTasks: number;
  };
  organisations: CsOrgRow[];
  truncated: boolean;
};

export type CsIndicator = {
  key: string;
  status: IndicatorStatus;
  value: number | string | null;
  source: string;
  formula: string;
};

export type CsMilestone = {
  key: string;
  reached: boolean;
  at: string | null;
  applicable: boolean;
  source: string;
};

export type CsTask = {
  id: string;
  orgRef: string;
  market: string;
  kind: string;
  category: string;
  title: string;
  status: string;
  priority: string;
  escalationLevel: number;
  escalationReason: string | null;
  supportTicketId: string | null;
  assigneeSub: string | null;
  dueAt: string | null;
  revision: number;
  overdue: boolean;
  createdAt?: string;
  updatedAt?: string;
};

export type CsOrgDetail = {
  generatedAt: string;
  capabilities: CsCapabilities;
  organisation: {
    orgRef: string;
    name: string | null;
    nameAr: string | null;
    product: string | null;
    market: string;
    canonicalOrgId: string | null;
    applicationId: string | null;
    partnerConnectionId: string | null;
  };
  health: CsHealth;
  healthBreakdown?: {
    version: string;
    status: CsHealth;
    aggregateStatus: CsHealth;
    aggregateScore: number | null;
    overridden: boolean;
    override: { ref: string; kind: "SAFETY" | "RELIABILITY"; severity: "HIGH" | "CRITICAL" } | null;
    dimensions: Array<{ key: string; label: string; weight: number; status: CsHealth; indicators: Array<{ key: string; status: IndicatorStatus }> }>;
  };
  indicators: CsIndicator[];
  onboarding: {
    stage: string;
    mandatoryVerified: number;
    mandatoryTotal: number;
    pct: number | null;
    daysSinceActivity: number | null;
  };
  milestones: CsMilestone[];
  adoption: {
    listingsLive: number;
    listingsPaused: number;
    bookingsInWindow: number;
    windowDays: number;
    setupStepsDone: number;
    setupStepsTotal: number;
    setupPct: number | null;
    openSignals: string[];
    activationScore: number | null;
  };
  renewals: {
    renewalDueAt: string | null;
    daysToRenewal: number | null;
    trialEndsAt: string | null;
    daysToTrialEnd: number | null;
    datesSource: string;
    subscriptionReady: boolean | null;
    billing: { state: string; owner: string };
  };
  support: { open: number; high: number };
  account: { ownerSub: string | null; revision: number | null };
  tasks: CsTask[];
};

export type CsReportKind = "portfolio" | "renewals" | "escalations" | "onboarding";

export const CS_REPORT_KINDS: readonly CsReportKind[] = ["portfolio", "renewals", "escalations", "onboarding"];

export const CS_TASK_KINDS = ["TASK", "ESCALATION"] as const;
export const CS_TASK_CATEGORIES = ["ONBOARDING", "ACTIVATION", "ADOPTION", "RENEWAL", "TRIAL", "SUPPORT", "OTHER"] as const;
export const CS_PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export const CS_ESCALATION_REASONS = [
  "CUSTOMER_AT_RISK",
  "ONBOARDING_BLOCKED",
  "PRODUCT_ISSUE",
  "BILLING_QUESTION",
  "RENEWAL_RISK",
  "OTHER",
] as const;
export const CS_TASK_STATUSES = ["OPEN", "IN_PROGRESS", "BLOCKED", "DONE", "CANCELLED"] as const;

/** Mirror API free-text heuristic for UX gate — server still hard-blocks. */
export function csTitleLooksSensitive(title: string): boolean {
  return (
    /\b\d{10,}\b/.test(title) ||
    /\+20\d{8,}/.test(title) ||
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(title) ||
    /\b(MRN|diagnosis|prescription|lab result|radiology|تشخيص|روشته)\b/i.test(title)
  );
}

export function healthTone(h: IndicatorStatus | CsHealth | string | null | undefined): "ok" | "warn" | "danger" | undefined {
  const s = String(h ?? "").toUpperCase();
  if (s === "GREEN") return "ok";
  if (s === "AMBER") return "warn";
  if (s === "RED") return "danger";
  return undefined;
}

export function displayOrgName(row: { name: string | null; nameAr: string | null; orgRef: string }, langAr: boolean): string {
  if (langAr && row.nameAr) return row.nameAr;
  return row.name || row.nameAr || row.orgRef;
}

export function overviewQueryPath(filters: {
  health?: string;
  owner?: string;
  product?: string;
  q?: string;
  limit?: number;
}): string {
  const sp = new URLSearchParams();
  if (filters.health) sp.set("health", filters.health);
  if (filters.owner) sp.set("owner", filters.owner);
  if (filters.product) sp.set("product", filters.product);
  if (filters.q?.trim()) sp.set("q", filters.q.trim());
  if (filters.limit) sp.set("limit", String(filters.limit));
  const qs = sp.toString();
  return `${CS_API}/overview${qs ? `?${qs}` : ""}`;
}

export function tasksQueryPath(filters: { status?: string; kind?: string; assignee?: string; orgRef?: string }): string {
  const sp = new URLSearchParams();
  if (filters.status) sp.set("status", filters.status);
  if (filters.kind) sp.set("kind", filters.kind);
  if (filters.assignee) sp.set("assignee", filters.assignee);
  if (filters.orgRef) sp.set("orgRef", filters.orgRef);
  const qs = sp.toString();
  return `${CS_API}/tasks${qs ? `?${qs}` : ""}`;
}

/** Orgs at renewal/trial risk within the API's red/amber windows (client filter of overview rows). */
export function atRiskOrgs(rows: readonly CsOrgRow[]): CsOrgRow[] {
  return rows.filter(
    (r) =>
      r.health === "RED" ||
      (r.daysToRenewal !== null && r.daysToRenewal <= 30) ||
      (r.daysToTrialEnd !== null && r.daysToTrialEnd <= 14) ||
      r.openEscalations > 0 ||
      r.overdue > 0,
  );
}
