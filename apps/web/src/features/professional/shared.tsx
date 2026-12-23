import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { FeatureGate } from "@/hooks/useFeature";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/states";
import { ApiError } from "@/api/errors";
import { useMyOrganizations } from "@/api/websiteDomains";
import type { Total } from "@/api/professional";
import { formatMinor } from "@/lib/format";

export const WORKSPACE_FLAG = "kiorly.professional_workspace";
export const PROFILES_FLAG = "kiorly.professional_profiles";

export const useNamed = () => {
  const { i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  return (en: string | null | undefined, arabic: string | null | undefined) => (ar ? arabic || en : en || arabic) ?? "—";
};

export function Gate({ flag = WORKSPACE_FLAG, children }: { flag?: string; children: ReactNode }) {
  return <FeatureGate flag={flag}>{children}</FeatureGate>;
}

/** Loading, "not a professional account" and errors in one place. */
export function Loaded<D>({ q, children }: { q: { data?: D; isLoading: boolean; error: unknown; refetch: () => unknown }; children: (data: D) => ReactNode }) {
  const { t } = useTranslation();
  if (q.isLoading) return <CardSkeleton rows={3} />;
  if (q.error instanceof ApiError && q.error.code === "NOT_A_PRACTITIONER") return <EmptyState title={t("pro.notPractitioner")} hint={t("pro.notPractitionerHint")} />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <>{children(q.data)}</>;
}

export function Section({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="kx-card space-y-3 p-4 sm:p-5" aria-label={title} data-testid={testId}>
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export const Nothing = () => <p className="text-sm text-muted-foreground">{useTranslation().t("pro.nothing")}</p>;

export function ProNav() {
  const { t } = useTranslation();
  // "My Website" and "Website requests" are only for members of an organisation; what each may do on the site is decided by the server per role
  const member = !!useMyOrganizations().data?.organizations.length;
  return (
    <nav aria-label={t("pro.title")} className="flex flex-wrap gap-2 text-sm">
      {([["/pro", "home"], ["/pro/calendar", "calendar"], ["/pro/surgeon", "surgeon"], ["/pro/finance", "finance"], ["/pro/profile", "profile"]] as const).map(([to, key]) => (
        <Link key={to} to={to} className="rounded-full border border-input bg-card px-3 py-1.5 font-medium hover:bg-accent">{t(`pro.nav.${key}`)}</Link>
      ))}
      {member && <Link to="/pro/my-website" className="rounded-full border border-input bg-card px-3 py-1.5 font-medium hover:bg-accent">{t("pro.nav.myWebsite")}</Link>}
      {member && <Link to="/pro/site-requests" className="rounded-full border border-input bg-card px-3 py-1.5 font-medium hover:bg-accent">{t("pro.nav.siteRequests")}</Link>}
    </nav>
  );
}

export function Totals({ totals }: { totals: Total[] }) {
  const { t, i18n } = useTranslation();
  if (!totals.length) return <p className="text-sm text-muted-foreground">{t("pro.finance.none")}</p>;
  return (
    <dl className="grid gap-3 sm:grid-cols-2">
      {totals.map((x) => (
        <div key={x.currency} className="space-y-1">
          <div className="flex justify-between gap-3"><dt className="text-sm text-muted-foreground">{t("pro.finance.outstanding")}</dt><dd className="font-semibold">{formatMinor(x.outstandingMinor, i18n.language, x.currency)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-sm text-muted-foreground">{t("pro.finance.settled")}</dt><dd className="font-semibold">{formatMinor(x.settledMinor, i18n.language, x.currency)}</dd></div>
        </div>
      ))}
    </dl>
  );
}
