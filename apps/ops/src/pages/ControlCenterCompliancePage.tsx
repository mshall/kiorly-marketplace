import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { useAuth } from "@/auth/AuthProvider";
import { canOpen } from "@/lib/roleAccess";

/**
 * R-19 Compliance hub — links only to existing seal, access-review, growth audit,
 * and partner verification surfaces. No new SoR and no fabricated metrics.
 */
export default function ControlCenterCompliancePage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const roles = user?.roles ?? [];

  const links = [
    { to: "/comms", id: "seal", label: t("controlCenter.compliance.seal"), hint: t("controlCenter.compliance.sealHint") },
    { to: "/access-review", id: "access-review", label: t("controlCenter.compliance.accessReview"), hint: t("controlCenter.compliance.accessReviewHint") },
    { to: "/growth/audit", id: "growth-audit", label: t("controlCenter.compliance.growthAudit"), hint: t("controlCenter.compliance.growthAuditHint") },
    { to: "/partner-onboarding", id: "partner-verification", label: t("controlCenter.compliance.partnerVerification"), hint: t("controlCenter.compliance.partnerVerificationHint") },
    { to: "/control-center/audit", id: "cc-audit", label: t("controlCenter.compliance.ccAudit"), hint: t("controlCenter.compliance.ccAuditHint") },
  ].filter((l) => canOpen(roles, l.to));

  return (
    <div className="space-y-4" data-testid="cc-compliance-page">
      <PageHeader title={t("controlCenter.compliance.title")} hint={t("controlCenter.compliance.hint")} />
      <ul className="grid gap-3 md:grid-cols-2">
        {links.map((l) => (
          <li key={l.to}>
            <Link
              to={l.to}
              className="block rounded-xl border p-4 hover:bg-accent"
              data-testid={`cc-compliance-link-${l.id}`}
            >
              <p className="font-semibold">{l.label}</p>
              <p className="text-sm text-muted-foreground">{l.hint}</p>
            </Link>
          </li>
        ))}
      </ul>
      {links.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("controlCenter.compliance.none")}</p>
      ) : null}
    </div>
  );
}
