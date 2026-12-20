import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { ShieldAlert } from "lucide-react";
import { useAuth } from "@/auth/AuthProvider";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/api/errors";
import { lookupRef, useReviews, useStaff, useStaffActions, type Brand } from "@/api/internal";
import { CONSOLE_ROLES, ROLE_BRAND, brandProductLabel } from "@/lib/roleAccess";
import InternalDashboard from "@/pages/dashboards/InternalDashboard";

/** The brand an HR / support person works in: a kiorly_* role means Kiorly; super admin picks (defaults to the edition). */
function useBrand(): [Brand, (b: Brand) => void, boolean] {
  const { user } = useAuth(); const roles = user?.roles ?? [];
  const isSuper = roles.includes("super_admin");
  const own: Brand = roles.some((r) => r.startsWith("kiorly_")) ? "kiorly" : "marketplace";
  const [b, setB] = useState<Brand>(own);
  return [isSuper ? b : own, setB, isSuper];
}
function BrandSwitch({ brand, set }: { brand: Brand; set: (b: Brand) => void }) {
  const { t } = useTranslation();
  return (
    <div className="mb-4 inline-flex rounded-lg border p-1" role="group" aria-label={t("internal.brand")} data-testid="brand-switch">
      {(["marketplace", "kiorly"] as const).map((b) => <button key={b} type="button" aria-pressed={brand === b} onClick={() => set(b)} className={`min-h-9 rounded-md px-3 text-sm ${brand === b ? "bg-primary text-primary-foreground" : "hover:bg-accent"}`}>{brandProductLabel(b)}</button>)}
    </div>
  );
}
/** 401 STEP_UP_REQUIRED from the API: offer a fresh Passport sign-in with TOTP, then come back to this page. */
export function StepUpNotice({ error }: { error: unknown }) {
  const { t } = useTranslation(); const { stepUp } = useAuth();
  if (!(error instanceof ApiError)) return null;
  if (error.code !== "STEP_UP_REQUIRED") return <p role="alert" className="text-sm text-destructive">{t(`internal.errors.${error.code}`, { defaultValue: error.message })}</p>;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm" data-testid="step-up-needed">
      <ShieldAlert className="h-4 w-4 text-warning" aria-hidden="true" /><span className="flex-1">{t("internal.stepUp.body")}</span>
      <Button size="sm" onClick={() => void stepUp?.()} data-testid="step-up-go">{t("internal.stepUp.go")}</Button>
    </div>
  );
}

export function StaffPage() {
  const { t } = useTranslation(); const [brand, setBrand, isSuper] = useBrand();
  const staff = useStaff(brand); const act = useStaffActions(brand);
  const [form, setForm] = useState({ displayName: "", workEmail: "", role: "" }); const [off, setOff] = useState<{ id: string; reason: string } | null>(null);
  const roles = CONSOLE_ROLES.filter((r) => ROLE_BRAND[r] === brand && r !== "super_admin");
  const submit = (e: FormEvent) => { e.preventDefault(); act.onboard.mutate({ displayName: form.displayName, workEmail: form.workEmail, roles: [form.role] }, { onSuccess: () => setForm({ displayName: "", workEmail: "", role: "" }) }); };
  return (
    <div data-testid="page-staff">
      <PageHeader title={t("internal.staff.title")} hint={t("internal.staff.hint")} />
      {isSuper && <BrandSwitch brand={brand} set={setBrand} />}
      <form onSubmit={submit} className="kx-card mb-4 grid gap-3 p-4 sm:grid-cols-4" aria-label={t("internal.staff.onboard")} data-testid="staff-form">
        <div><Label htmlFor="sf-name">{t("internal.staff.name")}</Label><Input id="sf-name" required value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} /></div>
        <div><Label htmlFor="sf-email">{t("internal.staff.email")}</Label><Input id="sf-email" type="email" dir="ltr" required value={form.workEmail} onChange={(e) => setForm({ ...form, workEmail: e.target.value })} /></div>
        <div><Label htmlFor="sf-role">{t("internal.staff.role")}</Label>
          <select id="sf-role" required className="h-10 w-full rounded-md border bg-background px-2 text-sm" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            <option value="">{t("internal.staff.pickRole")}</option>{roles.map((r) => <option key={r} value={r}>{t(`roleHome.roles.${r}`, { defaultValue: r })}</option>)}
          </select></div>
        <div className="flex items-end"><Button type="submit" className="w-full" disabled={act.onboard.isPending} data-testid="staff-submit">{t("internal.staff.onboard")}</Button></div>
        <div className="sm:col-span-4"><StepUpNotice error={act.onboard.error} /><p className="text-xs text-muted-foreground">{t("internal.staff.passportNote")}</p></div>
      </form>
      <StepUpNotice error={act.offboard.error ?? staff.error} />
      <div className="kx-card overflow-x-auto">
        <table className="w-full text-sm" data-testid="staff-table">
          <thead><tr className="border-b text-start text-xs text-muted-foreground"><th className="p-3 text-start">{t("internal.staff.name")}</th><th className="p-3 text-start">{t("internal.staff.role")}</th><th className="p-3 text-start">{t("internal.staff.status")}</th><th className="p-3" /></tr></thead>
          <tbody>
            {(staff.data ?? []).map((m) => (
              <tr key={m.id} className="border-b last:border-0" data-testid="staff-row">
                <td className="p-3"><div className="font-medium">{m.displayName}</div><div className="text-xs text-muted-foreground" dir="ltr">{m.workEmail}</div></td>
                <td className="p-3">{m.roles.map((r) => t(`roleHome.roles.${r}`, { defaultValue: r })).join(", ")}</td>
                <td className="p-3">{t(`internal.values.${m.status}`, { defaultValue: m.status })}</td>
                <td className="p-3 text-end">{m.status === "ACTIVE" && (off?.id === m.id
                  ? <span className="inline-flex items-center gap-2"><Input aria-label={t("internal.staff.reason")} placeholder={t("internal.staff.reason")} value={off.reason} onChange={(e) => setOff({ id: m.id, reason: e.target.value })} className="h-9 w-48" data-testid="offboard-reason" /><Button size="sm" variant="destructive" disabled={!off.reason.trim() || act.offboard.isPending} onClick={() => act.offboard.mutate(off)} data-testid="offboard-confirm">{t("internal.staff.offboard")}</Button></span>
                  : <Button size="sm" variant="outline" onClick={() => setOff({ id: m.id, reason: "" })} data-testid="offboard-start">{t("internal.staff.offboard")}</Button>)}</td>
              </tr>
            ))}
            {staff.data?.length === 0 && <tr><td colSpan={4} className="p-6 text-center text-muted-foreground">{t("internal.nothingYet")}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function AccessReviewPage() {
  const { t, i18n } = useTranslation(); const [brand, setBrand, isSuper] = useBrand();
  const reviews = useReviews(brand); const act = useStaffActions(brand); const [note, setNote] = useState("");
  return (
    <div data-testid="page-access-review">
      <PageHeader title={t("internal.review.title")} hint={t("internal.review.hint")} />
      {isSuper && <BrandSwitch brand={brand} set={setBrand} />}
      <InternalDashboard key={brand} dashKey="access-review" brand={brand} />
      <section className="kx-card mt-4 grid gap-3 p-4" aria-labelledby="ar-attest">
        <h2 id="ar-attest" className="text-base font-semibold">{t("internal.review.attest")}</h2>
        <Textarea aria-label={t("internal.review.note")} placeholder={t("internal.review.note")} value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => act.attest.mutate({ decision: "CONFIRMED", note })} disabled={act.attest.isPending} data-testid="review-confirm">{t("internal.review.confirm")}</Button>
          <Button variant="outline" onClick={() => act.attest.mutate({ decision: "CHANGES_REQUIRED", note })} disabled={act.attest.isPending} data-testid="review-changes">{t("internal.review.changes")}</Button>
        </div>
        <StepUpNotice error={act.attest.error} />
        <ul className="divide-y text-sm" data-testid="review-list">{(reviews.data ?? []).map((r) => <li key={r.id} className="flex justify-between gap-2 py-2"><span>{t(`internal.values.${r.decision}`, { defaultValue: r.decision })}</span><span className="text-muted-foreground">{new Date(r.createdAt).toLocaleString(i18n.language === "ar" ? "ar-EG-u-nu-latn" : "en-GB")}</span></li>)}</ul>
      </section>
    </div>
  );
}

export function SupportLookupPage() {
  const { t } = useTranslation(); const [ref, setRef] = useState(""); const [card, setCard] = useState<Record<string, unknown> | null>(null); const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const go = async (e: FormEvent) => { e.preventDefault(); setBusy(true); setErr(null); setCard(null); try { setCard(await lookupRef(ref.trim())); } catch (x) { setErr(x); } finally { setBusy(false); } };
  return (
    <div data-testid="page-support-lookup">
      <PageHeader title={t("internal.lookup.title")} hint={t("internal.lookup.hint")} />
      <form onSubmit={go} className="kx-card mb-4 flex flex-wrap items-end gap-3 p-4" role="search">
        <div className="min-w-64 flex-1"><Label htmlFor="lk-ref">{t("internal.lookup.ref")}</Label><Input id="lk-ref" dir="ltr" required value={ref} onChange={(e) => setRef(e.target.value)} placeholder="kx_bk_… / kx_ph_… / pay_… / KLY-…" data-testid="lookup-ref" /></div>
        <Button type="submit" disabled={busy} data-testid="lookup-go">{t("internal.lookup.go")}</Button>
      </form>
      {err instanceof ApiError && err.code === "REF_NOT_FOUND" ? <p role="status" className="text-sm text-muted-foreground" data-testid="lookup-none">{t("internal.lookup.none")}</p> : <StepUpNotice error={err} />}
      {card && (
        <dl className="kx-card grid gap-3 p-4 sm:grid-cols-3" data-testid="lookup-card">
          {Object.entries(card).filter(([k]) => k !== "masked").map(([k, v]) => <div key={k}><dt className="text-xs text-muted-foreground">{t(`internal.lookup.fields.${k}`, { defaultValue: k })}</dt><dd className="font-medium" dir="auto">{String(v)}</dd></div>)}
          <p className="text-xs text-muted-foreground sm:col-span-3">{t("internal.lookup.masked")}</p>
        </dl>
      )}
    </div>
  );
}
