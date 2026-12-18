/**
 * Provider 360° Management Center — client helpers (Business workspace).
 * Mirrors control-center-provider-360.ts; no AI scoring; no clinical data.
 */

export const PROV_API = "/admin/internal/control-center/providers";

export type ProvDimStatus = string;
export type ProvHealth = "GREEN" | "AMBER" | "RED" | "UNKNOWN";

export type ProvCapabilities = {
  read: boolean;
  crm: boolean;
  commercial: boolean;
  compliance: boolean;
  bulk: boolean;
  reports: boolean;
  exportCsv: boolean;
  manageAccounts: boolean;
};

export type ProvStatuses = {
  acquisition: ProvDimStatus;
  onboarding: ProvDimStatus;
  commercialReadiness: ProvDimStatus;
  subscription: ProvDimStatus;
  /** @deprecated Alias of commercialReadiness */
  commercial?: ProvDimStatus;
  activity: ProvDimStatus;
  marketplace: ProvDimStatus;
  compliance: ProvDimStatus;
};

export type ProvRegistryRow = {
  orgRef: string;
  name: string | null;
  nameAr: string | null;
  product: string | null;
  market: string;
  ownerSub: string | null;
  statuses: ProvStatuses;
  subscriptionStatus: string;
  healthScore: number | null;
  health: ProvHealth;
  lastLoginAt: string | null;
  lastMeaningfulUsageAt: string | null;
  activityStatus: string;
  openSignals: number;
  openTasks: number;
  openEscalations: number;
};

export type ProvListResponse = {
  enabled: boolean;
  generatedAt: string;
  capabilities: ProvCapabilities;
  tabs: string[];
  statusDimensions: string[];
  subscriptionStatuses?: string[];
  queryPath?: string;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  organisations: ProvRegistryRow[];
  portfolioScope?: { matchedOrgs: number; capped: boolean; cap: number };
};

export type ProvProfile = {
  generatedAt: string;
  capabilities: ProvCapabilities;
  allowedTabs: string[];
  privacy: string;
  clinical: string;
  overview?: {
    organisation: {
      orgRef: string;
      name: string | null;
      nameAr: string | null;
      product: string | null;
      market: string;
      canonicalOrgId: string | null;
    };
    statuses: ProvStatuses;
    health: { score: number | null; overall: ProvHealth; source: string; formula: string };
    activitySummary: {
      activityStatus: string;
      lastLoginAt: string | null;
      lastMeaningfulUsageAt: string | null;
    };
    indicators?: Array<{ key: string; status: string; value: unknown; source: string }>;
  };
  activity?: {
    lastLogin: { at: string | null; status: string; sourceDetail: string; eventKinds: string[] };
    lastMeaningfulUsage: { at: string | null; status: string; sourceDetail: string; eventKinds: string[] };
    activityStatus: string;
  };
  /** Present only when CONTROL_CENTER_PROVIDER_REVENUE_ENABLED is on and the caller holds BUSINESS_FINANCE read; omitted otherwise. */
  revenue?: import("@/components/ProviderRevenueBlock").ProviderRevenue;
  onboarding?: Record<string, unknown>;
  acquisition?: Record<string, unknown>;
  commercial?: Record<string, unknown>;
  marketplace?: Record<string, unknown>;
  compliance?: Record<string, unknown>;
  adoption?: Record<string, unknown>;
  support?: Record<string, unknown>;
  migration?: Record<string, unknown>;
};

export function displayOrgName(row: { name: string | null; nameAr: string | null; orgRef: string }, ar: boolean): string {
  if (ar && row.nameAr) return row.nameAr;
  return row.name || row.orgRef;
}

export function healthTone(h: ProvHealth): string {
  if (h === "GREEN") return "text-emerald-700";
  if (h === "AMBER") return "text-amber-700";
  if (h === "RED") return "text-rose-700";
  return "text-slate-500";
}

export function listQueryPath(f: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) {
    if (v === undefined || v === "") continue;
    q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `${PROV_API}?${s}` : PROV_API;
}
