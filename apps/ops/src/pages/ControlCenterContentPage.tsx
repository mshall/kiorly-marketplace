import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { PageHeader } from "@/components/PageHeader";
import { useAuth } from "@/auth/AuthProvider";
import { canOpen } from "@/lib/roleAccess";

type Catalogue = {
  enabled?: boolean;
  pipeline?: string[];
  contentTypes?: Array<{ type: string; templateFields: string[] }>;
  code?: string;
  key?: string;
  message?: string;
};

/** P1 CMS unification surface + ENT-02 publishing workflow over the same hub (no second CMS). */
export default function ControlCenterContentPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const roles = user?.roles ?? [];
  const links = [
    { to: "/seo", id: "seo", label: t("controlCenter.content.seo"), hint: t("controlCenter.content.seoHint") },
    { to: "/kiorly-plans", id: "kiorly-plans", label: t("controlCenter.content.plans"), hint: t("controlCenter.content.plansHint") },
    { to: "/growth/landing-pages", id: "landing-pages", label: t("controlCenter.content.landing"), hint: t("controlCenter.content.landingHint") },
    { to: "/growth/seo", id: "growth-seo", label: t("controlCenter.content.growthSeo"), hint: t("controlCenter.content.growthSeoHint") },
  ].filter((l) => canOpen(roles, l.to));

  const cms = useQuery({
    queryKey: ["cc-cms-catalogue"],
    queryFn: async () => {
      try {
        return await rawApi<Catalogue>("GET", "/admin/internal/control-center/cms/catalogue");
      } catch (e) {
        const err = e as { code?: string; message?: string; details?: { key?: string }; featureKey?: string; isFeatureDisabled?: boolean };
        return {
          code: err.code,
          key: err.featureKey ?? err.details?.key,
          message: err.message,
        } as Catalogue;
      }
    },
    retry: false,
  });

  const disabled = cms.data?.code === "FEATURE_DISABLED";
  const pipeline = cms.data?.pipeline ?? [];

  return (
    <div className="space-y-4" data-testid="cc-content-page">
      <PageHeader title={t("controlCenter.content.title")} hint={t("controlCenter.content.hint")} />
      <ul className="grid gap-3 md:grid-cols-2">
        {links.map((l) => (
          <li key={l.to}>
            <Link to={l.to} className="block rounded-xl border p-4 hover:bg-accent" data-testid={`cc-content-link-${l.id}`}>
              <p className="font-semibold">{l.label}</p>
              <p className="text-sm text-muted-foreground">{l.hint}</p>
            </Link>
          </li>
        ))}
      </ul>

      <section className="rounded-xl border p-4 space-y-3" data-testid="cc-cms-publish-panel">
        <div>
          <h2 className="font-semibold">{t("controlCenter.content.publishTitle")}</h2>
          <p className="text-sm text-muted-foreground">{t("controlCenter.content.publishHint")}</p>
        </div>
        {disabled ? (
          <p className="text-sm text-muted-foreground" data-testid="cc-cms-publish-flag-off">
            {t("controlCenter.content.publishOff", { key: cms.data?.key ?? "CONTROL_CENTER_CMS_PUBLISH_ENABLED" })}
          </p>
        ) : null}
        {!disabled && pipeline.length > 0 ? (
          <ol className="flex flex-wrap gap-2 text-xs" data-testid="cc-cms-publish-pipeline">
            {pipeline.map((s) => (
              <li key={s} className="rounded-md border px-2 py-1 font-mono" data-testid={`cc-cms-state-${s}`}>
                {s}
              </li>
            ))}
          </ol>
        ) : null}
        {!disabled && cms.data?.contentTypes?.length ? (
          <p className="text-sm" data-testid="cc-cms-publish-types">
            {t("controlCenter.content.publishTypes", { count: cms.data.contentTypes.length })}
          </p>
        ) : null}
      </section>
    </div>
  );
}
