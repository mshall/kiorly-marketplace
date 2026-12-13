import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { useAuth } from "@/auth/AuthProvider";
import { canOpen } from "@/lib/roleAccess";

/** P1 CMS unification surface: one hub over existing SEO + plans + growth content admins (no second CMS). */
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
    </div>
  );
}
