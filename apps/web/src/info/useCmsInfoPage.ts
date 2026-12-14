import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

/** Info slugs published as shared/LEGAL CMS documents (CLOSE-023). */
export const CMS_LEGAL_INFO_SLUGS = new Set([
  "privacy",
  "terms",
  "data-access",
  "refunds",
  "complaints",
  "support",
]);

export type CmsInfoOverlay = {
  title?: string;
  bodyHtml?: string;
  effectiveDate?: string;
  seoTitle?: string;
  seoDescription?: string;
};

type CmsPublicJson = {
  payload?: { title?: string; bodyHtml?: string; effectiveDate?: string; seoTitle?: string; seoDescription?: string };
};

/** Loads published CMS legal copy when present; falls back to static info JSON when not. */
export function useCmsInfoPage(slug: string, market = "EG"): CmsInfoOverlay | null {
  const { i18n } = useTranslation();
  const eligible = CMS_LEGAL_INFO_SLUGS.has(slug);
  const [overlay, setOverlay] = useState<CmsInfoOverlay | null>(null);

  useEffect(() => {
    if (!eligible) return;
    const locale = i18n.language.startsWith("ar") ? "ar" : "en";
    const ctrl = new AbortController();
    void fetch(`/api/v1/public/cms/shared/legal/${market}/${slug}?locale=${locale}`, { signal: ctrl.signal })
      .then(async (r) => (r.ok ? ((await r.json()) as CmsPublicJson) : null))
      .then((doc) => {
        const p = doc?.payload;
        if (!p?.bodyHtml && !p?.title) {
          setOverlay(null);
          return;
        }
        setOverlay({
          title: p.title,
          bodyHtml: p.bodyHtml,
          effectiveDate: p.effectiveDate,
          seoTitle: p.seoTitle,
          seoDescription: p.seoDescription,
        });
      })
      .catch(() => setOverlay(null));
    return () => ctrl.abort();
  }, [eligible, slug, market, i18n.language]);

  if (!eligible) return null;
  return overlay;
}