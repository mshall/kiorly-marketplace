import i18n from "@/i18n";
import { AR, EN, ES, FR } from "./organizer-strings";

/** Dotted flat keys -> nested tree under `organizer` (i18next keySeparator is "."). */
const nest = (flat: Record<string, string>): Record<string, unknown> => {
  const root: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flat)) {
    const parts = k.split(".");
    let o = root;
    parts.slice(0, -1).forEach((p) => { o = (o[p] ??= {}) as Record<string, unknown>; });
    o[parts[parts.length - 1]!] = v;
  }
  return root;
};

let done = false;
/** Registers the organizer namespace for all four languages without touching the shared catalogue files (other lanes edit those). Idempotent. */
export function registerOrganizerStrings(): void {
  if (done) return;
  done = true;
  for (const [lng, flat] of [["ar", AR], ["en", EN], ["fr", FR], ["es", ES]] as const) i18n.addResourceBundle(lng, "translation", { organizer: nest(flat) }, true, true);
}
registerOrganizerStrings();
