/** Workstream C — Commercial Management Center panel ids (mirrors API COM_PANELS). */
export const COM_PANEL_IDS = [
  "overview",
  "products",
  "entitlements",
  "pricing",
  "billingCycles",
  "discounts",
  "trials",
  "subscriptions",
  "enterpriseContracts",
  "simulator",
  "scheduledChanges",
  "approvals",
  "analytics",
  "changeHistory",
  "dentalPlanPrice",
] as const;

export type ComPanelId = (typeof COM_PANEL_IDS)[number];

export const COM_API = "/admin/internal/control-center/commercial-management";

export type ComCatalogue = {
  schema: string;
  competingCatalogue: false;
  panels: Array<{
    id: ComPanelId;
    comId: string;
    titleEn: string;
    titleAr: string;
    binds: string[];
    opsPath?: string;
  }>;
  capabilities: {
    canRead: boolean;
    canPropose: boolean;
    canApprove: boolean;
    marketplaceMutationDenied: boolean;
  };
  residual: { dentalPlanPrice: string };
};

export type ComOverview = {
  schema: string;
  competingCatalogue: false;
  capabilities: ComCatalogue["capabilities"];
  packages: {
    dental: {
      product: "DENTAL";
      marketCode: string;
      priceStatus: "NO_ACTIVE_PRICE" | "SET";
      reasonCode: string;
      activePriceCount: number;
      configured: boolean;
      messageEn: string;
      messageAr: string;
    };
  };
  proposals: { total: number; pending: number; scheduled: number };
  offers: { count: number; pending: number; code?: string };
  deepLinks: Record<string, string>;
  publicSync: { note: string; publicPlansPath: string };
};

export type DentalStatus = ComOverview["packages"]["dental"];
