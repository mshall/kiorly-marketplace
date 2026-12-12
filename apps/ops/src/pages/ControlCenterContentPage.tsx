import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";

/** P1 CMS unification surface: one hub over existing SEO + plans content admins (no second CMS). */
export default function ControlCenterContentPage() {
  const { t } = useTranslation();
  const links = [
    { to: "/seo", label: t("controlCenter.content.seo"), hint: t("controlCenter.content.seoHint") },
    { to: "/kiorly-plans", label: t("controlCenter.content.plans"), hint: t("controlCenter.content.plansHint") },
  ];
  return (
    <div className="space-y-4" data-testid="cc-content-page">
      <PageHeader title={t("controlCenter.content.title")} hint={t("controlCenter.content.hint")} />
      <ul className="grid gap-3 md:grid-cols-2">
        {links.map((l) => (
          <li key={l.to}>
            <Link to={l.to} className="block rounded-xl border p-4 hover:bg-accent" data-testid={`cc-content-link-${l.to.slice(1)}`}>
              <p className="font-semibold">{l.label}</p>
              <p className="text-sm text-muted-foreground">{l.hint}</p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
