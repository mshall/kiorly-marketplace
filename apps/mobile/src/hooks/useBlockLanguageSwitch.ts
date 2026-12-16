import { useEffect } from "react";
import { blockLanguageSwitch } from "@/i18n";

/** A screen that must not be interrupted (checkout, payment, one-time code, live video visit, upload) calls this. While it is mounted, a language switch that would need an app restart
 *  (Arabic <-> English, French, Spanish) is refused before it acts and the menu says why; switches between left-to-right languages still apply in place (they never restart). */
export function useBlockLanguageSwitch(active = true, id = "flow"): void {
  useEffect(() => (active ? blockLanguageSwitch(id) : undefined), [active, id]);
}
