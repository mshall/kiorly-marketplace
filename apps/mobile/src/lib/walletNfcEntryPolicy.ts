export type EntryCellStatus = "PLANNED" | "UNVERIFIED" | "UNSUPPORTED";

const WALLET_TEMPLATES = new Set([
  "patient_identity_ref", "passport_ref", "appointment", "membership", "loyalty", "provider_identification", "facility_access", "event_service", "queue_ticket",
]);

export function getWalletCellStatus(platform: string, templateId: string): EntryCellStatus {
  const p = typeof platform === "string" ? platform.trim().toLowerCase() : "";
  if (!WALLET_TEMPLATES.has(templateId)) return "UNSUPPORTED";
  if (p === "ios" || p === "android") return "PLANNED";
  if (p === "huawei" || p === "harmonyos") return "UNVERIFIED";
  return "UNSUPPORTED";
}

export function getNfcEntryStatus(platform: string): EntryCellStatus {
  const p = typeof platform === "string" ? platform.trim().toLowerCase() : "";
  return p === "ios" || p === "android" ? "UNVERIFIED" : "UNSUPPORTED";
}

export function isWalletEntryAllowed(input: { flagOn: boolean; platform: string; templateId: string }): boolean {
  return input.flagOn && getWalletCellStatus(input.platform, input.templateId) !== "UNSUPPORTED";
}

export function isNfcEntryAllowed(input: { flagOn: boolean; platform: string }): boolean {
  return input.flagOn && getNfcEntryStatus(input.platform) !== "UNSUPPORTED";
}
