import { api, send } from "@/api/client";
import { clearIntentOnContextChange } from "./linkIntent";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { POST<D>(p: string, o: { body: unknown }): R<D> };

/** Logout: drop the pending link reference at once and ask the server to clear this account's push bindings (best effort; a 403 while the V3 switch is off is ignored). Call BEFORE the session is cleared. */
export function clearLinkStateOnLogout(): void {
  clearIntentOnContextChange("ALL");
  void send(raw.POST("/api/v1/me/passport-v3/push/clear", { body: { scope: "LOGOUT" } })).catch(() => undefined);
}
/** Persona change: `leaving` is the partition the person is leaving (from the persona switch answer). */
export function clearLinkStateOnPersonaChange(leaving: string): void {
  clearIntentOnContextChange({ partition: leaving });
  void send(raw.POST("/api/v1/me/passport-v3/push/clear", { body: { scope: "PERSONA_CHANGE", partition: leaving } })).catch(() => undefined);
}
