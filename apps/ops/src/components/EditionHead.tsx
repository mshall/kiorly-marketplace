import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { isKiorly } from "@/lib/edition";

/**
 * Control Center tab title + description for both host editions (R-18).
 * Business (Kiorly) host also swaps icon / noindex. Marketplace host replaces the legacy static "Kiorly Ops" / "Kiorly Ops" tags.
 * The console is behind sign-in and never indexable in either edition.
 */
export function EditionHead() {
  const { t } = useTranslation();
  useEffect(() => {
    document.title = isKiorly ? t("edition.kiorlyTitle") : t("edition.marketplaceTitle");
    document.head.querySelector('meta[name="description"]')?.setAttribute(
      "content",
      isKiorly ? t("edition.kiorlyDescription") : t("edition.marketplaceDescription"),
    );
    if (!isKiorly) return;
    const set = (sel: string, make: () => HTMLElement, attr: string, value: string) => {
      let el = document.head.querySelector<HTMLElement>(sel);
      if (!el) {
        el = make();
        document.head.appendChild(el);
      }
      el.setAttribute(attr, value);
    };
    document.head.querySelectorAll('link[rel="icon"], link[rel="alternate icon"], link[rel="apple-touch-icon"], link[rel="manifest"]').forEach((l) => l.remove());
    set('link[rel="icon"]', () => Object.assign(document.createElement("link"), { rel: "icon", type: "image/svg+xml" }), "href", "/favicon.svg");
    set('meta[name="robots"]', () => Object.assign(document.createElement("meta"), { name: "robots" }), "content", "noindex,nofollow");
    document.head.querySelector('meta[property="og:site_name"]')?.setAttribute("content", "Kiorly");
  }, [t]);
  return null;
}
