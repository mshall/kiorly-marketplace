// VENDORED from @kiorly/pay-contract 1.2.0 (main 43980e0): src/methods.ts (CheckoutAction, validateCheckoutAction) and src/client/actions.ts
// (planUiStep, fulfilmentDecision, nextPollDelayMs). Kept byte-for-byte in behaviour; refresh from the package, never edit the logic here.
// The app renders the action; it never branches on a provider, and a return from a provider is never proof of payment.
export interface Instructions { en: string; ar: string }
export type CheckoutAction =
  | { type: "redirect"; url: string; method?: "GET" | "POST"; fields?: Record<string, string>; expiresAt?: string }
  | { type: "mobile_sdk_init"; sdk: string; payload: Record<string, string>; expiresAt?: string }
  | { type: "embedded"; clientSecret: string; publicKey?: string; scriptUrl?: string; expiresAt?: string }
  | { type: "qr"; kind: "PROVIDER" | "LINK"; content: string; expiresAt?: string }
  | { type: "cash_reference"; reference: string; expiresAt?: string; amountMinor: number; currency: string; instructions: Instructions }
  | { type: "bank_transfer"; reference: string; beneficiaryLabel?: string; accountMasked?: string; bankName?: string; amountMinor: number; currency: string; expiresAt?: string; instructions: Instructions }
  | { type: "auth_challenge"; url?: string; sdkPayload?: Record<string, string>; expiresAt?: string }
  | { type: "terminal"; terminalId: string; displayMessage?: Instructions }
  | { type: "pending"; pollAfterMs: number; instructions?: Instructions }
  | { type: "none" };
export type CheckoutActionType = CheckoutAction["type"];
export const CHECKOUT_ACTION_TYPES: readonly CheckoutActionType[] = ["redirect", "mobile_sdk_init", "embedded", "qr", "cash_reference", "bank_transfer", "auth_challenge", "terminal", "pending", "none"];

export function validateCheckoutAction(a: unknown): string[] {
  const e: string[] = []; const x = a as Record<string, unknown> | null;
  if (!x || typeof x !== "object" || !(CHECKOUT_ACTION_TYPES as readonly unknown[]).includes(x.type)) return ["unknown action type"];
  const str = (k: string) => { if (typeof x[k] !== "string" || !(x[k] as string)) e.push(`${String(x.type)}.${k} required`); };
  const https = (k: string) => { if (typeof x[k] === "string" && !/^https:\/\//.test(x[k] as string) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(x[k] as string)) e.push(`${String(x.type)}.${k} must be https`); };
  switch (x.type) {
    case "redirect": str("url"); https("url"); break;
    case "mobile_sdk_init": str("sdk"); if (!x.payload || typeof x.payload !== "object") e.push("mobile_sdk_init.payload required"); break;
    case "embedded": str("clientSecret"); break;
    case "qr": str("content"); if (x.kind !== "PROVIDER" && x.kind !== "LINK") e.push("qr.kind must be PROVIDER or LINK"); break;
    case "cash_reference": case "bank_transfer": str("reference"); if (!Number.isSafeInteger(x.amountMinor)) e.push(`${x.type}.amountMinor must be an integer`); str("currency"); if (!x.instructions) e.push(`${x.type}.instructions required`); break;
    case "auth_challenge": if (!x.url && !x.sdkPayload) e.push("auth_challenge needs url or sdkPayload"); if (x.url) https("url"); break;
    case "terminal": str("terminalId"); break;
    case "pending": if (!Number.isSafeInteger(x.pollAfterMs) || (x.pollAfterMs as number) < 0) e.push("pending.pollAfterMs must be a non-negative integer"); break;
  }
  if (JSON.stringify(x).match(/\b(sk_live_|sk_test_|egy_sk_|secret_key)/i)) e.push("action must not carry a server secret");
  return e;
}

export type UiStep =
  | { kind: "navigate"; url: string }
  | { kind: "post_form"; url: string; fields: Record<string, string> }
  | { kind: "start_sdk"; sdk: string; payload: Record<string, string> }
  | { kind: "mount_embedded"; clientSecret: string; publicKey?: string; scriptUrl?: string }
  | { kind: "show_qr"; content: string; isBankAppQr: boolean }
  | { kind: "show_reference"; reference: string; amountMinor: number; currency: string; expiresAt?: string; instructions: Instructions; bank?: { beneficiaryLabel?: string; accountMasked?: string; bankName?: string } }
  | { kind: "wait_terminal"; terminalId: string }
  | { kind: "poll"; afterMs: number }
  | { kind: "done" }
  | { kind: "invalid"; errors: string[] };
export function planUiStep(action: CheckoutAction | undefined): UiStep {
  if (!action) return { kind: "done" };
  const errors = validateCheckoutAction(action); if (errors.length) return { kind: "invalid", errors };
  switch (action.type) {
    case "redirect": return action.method === "POST" ? { kind: "post_form", url: action.url, fields: action.fields ?? {} } : { kind: "navigate", url: action.url };
    case "auth_challenge": return action.url ? { kind: "navigate", url: action.url } : { kind: "start_sdk", sdk: "auth_challenge", payload: action.sdkPayload ?? {} };
    case "mobile_sdk_init": return { kind: "start_sdk", sdk: action.sdk, payload: action.payload };
    case "embedded": return { kind: "mount_embedded", clientSecret: action.clientSecret, ...(action.publicKey ? { publicKey: action.publicKey } : {}), ...(action.scriptUrl ? { scriptUrl: action.scriptUrl } : {}) };
    case "qr": return { kind: "show_qr", content: action.content, isBankAppQr: action.kind === "PROVIDER" };
    case "cash_reference": return { kind: "show_reference", reference: action.reference, amountMinor: action.amountMinor, currency: action.currency, ...(action.expiresAt ? { expiresAt: action.expiresAt } : {}), instructions: action.instructions };
    case "bank_transfer": return { kind: "show_reference", reference: action.reference, amountMinor: action.amountMinor, currency: action.currency, ...(action.expiresAt ? { expiresAt: action.expiresAt } : {}), instructions: action.instructions, bank: { beneficiaryLabel: action.beneficiaryLabel, accountMasked: action.accountMasked, bankName: action.bankName } };
    case "terminal": return { kind: "wait_terminal", terminalId: action.terminalId };
    case "pending": return { kind: "poll", afterMs: action.pollAfterMs };
    case "none": return { kind: "done" };
  }
}
export type PaymentIntentStatus = "REQUIRES_METHOD" | "REQUIRES_ACTION" | "PROCESSING" | "AUTHORIZED" | "SUCCEEDED" | "PARTIALLY_REFUNDED" | "REFUNDED" | "CANCELED" | "FAILED" | "UNKNOWN";
export function fulfilmentDecision(i: { status: string; captureMode?: string | null }): "FULFIL" | "WAIT" | "DO_NOT_FULFIL" {
  if (i.status === "SUCCEEDED" || i.status === "PARTIALLY_REFUNDED") return "FULFIL";
  if (i.status === "AUTHORIZED" && i.captureMode === "MANUAL") return "FULFIL";
  if (i.status === "FAILED" || i.status === "CANCELED" || i.status === "REFUNDED") return "DO_NOT_FULFIL";
  return "WAIT";
}
export const nextPollDelayMs = (attempt: number, base = 2000, max = 30000) => Math.min(max, base * 2 ** Math.max(0, Math.min(attempt, 10)));
