import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router-dom";
import { CheckCircle2, ChevronLeft, ClipboardList } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CardSkeleton } from "@/components/states";
import { FormField as Field, PageHeader, StatusBanner } from "@/components/kit";
import { CareError } from "@/components/care/CareBits";
import { ApiError } from "@/api/errors";
import { fieldError, formComplete, loc, useCareForm, useSubmitCareForm, type FormField } from "@/api/care";
import { usePatient } from "@/hooks/usePatient";
import { cn } from "@/lib/utils";

type V = string | number | boolean | string[] | undefined;

/** One answer control per field kind; every control has a visible label, the error sits next to it. */
function Control({ f, v, onChange, showError }: { f: FormField; v: V; onChange: (v: V) => void; showError: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const label = loc(lang, f.label, f.labelAr);
  const err = showError ? fieldError(f, v) : null;
  const errText = err === "REQUIRED" ? t("care.forms.required") : err === "RANGE" ? t("care.forms.range", { min: f.min ?? 0, max: f.max ?? 0 }) : undefined;
  const id = `care-f-${f.key}`;
  if (f.kind === "SCALE") {
    const values = Array.from({ length: (f.max ?? 10) - (f.min ?? 0) + 1 }, (_, i) => (f.min ?? 0) + i);
    return (
      <fieldset className="space-y-2" data-testid={`care-field-${f.key}`} aria-invalid={!!err}>
        <legend className="text-sm font-medium">{label}{f.required && <span className="text-destructive"> *</span>}</legend>
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={label} dir="ltr">
          {values.map((n) => <button key={n} type="button" role="radio" aria-checked={v === n} onClick={() => onChange(n)} className={cn("kx-label-num h-11 w-11 rounded-lg border text-sm font-semibold transition-colors", v === n ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary")}>{n}</button>)}
        </div>
        {errText && <p className="text-sm text-destructive" role="alert">{errText}</p>}
      </fieldset>
    );
  }
  if (f.kind === "BOOLEAN") return (
    <fieldset className="space-y-2" data-testid={`care-field-${f.key}`}>
      <legend className="text-sm font-medium">{label}{f.required && <span className="text-destructive"> *</span>}</legend>
      <div className="flex gap-2" role="radiogroup" aria-label={label}>{[true, false].map((b) => <button key={String(b)} type="button" role="radio" aria-checked={v === b} onClick={() => onChange(b)} className={cn("kx-chip min-h-11 px-5")} data-active={v === b}>{t(b ? "care.forms.yes" : "care.forms.no")}</button>)}</div>
      {errText && <p className="text-sm text-destructive" role="alert">{errText}</p>}
    </fieldset>
  );
  if (f.kind === "SINGLE" || f.kind === "MULTI") {
    const multi = f.kind === "MULTI";
    const arr = Array.isArray(v) ? v : [];
    return (
      <fieldset className="space-y-2" data-testid={`care-field-${f.key}`}>
        <legend className="text-sm font-medium">{label}{f.required && <span className="text-destructive"> *</span>}{multi && <span className="ms-2 text-xs font-normal text-muted-foreground">{t("care.forms.chooseAll")}</span>}</legend>
        <div className="flex flex-wrap gap-2" role={multi ? "group" : "radiogroup"} aria-label={label}>
          {(f.options ?? []).map((o) => { const on = multi ? arr.includes(o.value) : v === o.value; return (
            <button key={o.value} type="button" role={multi ? "checkbox" : "radio"} aria-checked={on} data-active={on} className="kx-chip min-h-11 px-4"
              onClick={() => onChange(multi ? (on ? arr.filter((x) => x !== o.value) : [...arr, o.value]) : o.value)}>{loc(lang, o.label, o.labelAr)}</button>); })}
        </div>
        {errText && <p className="text-sm text-destructive" role="alert">{errText}</p>}
      </fieldset>
    );
  }
  return (
    <Field label={label} required={f.required} error={errText}>
      <Input id={id} data-testid={`care-field-${f.key}`} type={f.kind === "NUMBER" ? "number" : f.kind === "DATE" ? "date" : "text"} value={v === undefined ? "" : String(v)} maxLength={f.maxLength}
        onChange={(e) => onChange(f.kind === "NUMBER" ? (e.target.value === "" ? undefined : Number(e.target.value)) : e.target.value)} {...(f.kind === "NUMBER" ? { inputMode: "decimal" as const, min: f.min, max: f.max } : {})} />
    </Field>
  );
}

/** `/care/forms/:providerId/:templateRef`: the provider's published form, filled at home; answers go to the provider (Kiorly keeps their digest). */
export default function CareFormPage() {
  const { providerId = "", templateRef = "" } = useParams();
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { dependantId } = usePatient();
  const form = useCareForm(providerId, templateRef);
  const submit = useSubmitCareForm(providerId, templateRef);
  const [answers, setAnswers] = useState<Record<string, V>>({});
  const [signedName, setSignedName] = useState("");
  const [tried, setTried] = useState(false);
  const tp = form.data;
  const ok = tp ? formComplete(tp, answers, signedName) : false;
  const serverField = submit.error instanceof ApiError && submit.error.code === "ANSWER_INVALID" ? String(submit.error.details?.field ?? "") : "";
  const back = <Button asChild variant="ghost" size="sm"><Link to="/care"><ChevronLeft className="rtl-flip" aria-hidden="true" />{t("care.forms.back")}</Link></Button>;
  return (
    <div className="mx-auto max-w-2xl space-y-6" data-testid="care-form">
      {back}
      {tp && <PageHeader title={loc(lang, tp.title, tp.titleAr)} icon={<ClipboardList />} />}
      {form.isLoading ? <CardSkeleton rows={3} /> : form.error || !tp ? <CareError error={form.error} /> : submit.isSuccess ? (
        <section className="kx-card space-y-3 p-6 text-center" data-testid="care-form-sent" aria-live="polite">
          <CheckCircle2 className="mx-auto h-10 w-10 text-success" aria-hidden="true" />
          <p className="font-medium">{t("care.forms.sent")}</p>
          {submit.data.score && <p className="kx-label-num text-lg font-semibold" data-testid="care-form-score">{t("care.forms.score", { score: submit.data.score.score, max: submit.data.score.max })}</p>}
          <Button asChild><Link to="/care">{t("care.book.toCare")}</Link></Button>
        </section>
      ) : (
        <>
          <form className="kx-card space-y-6 p-5" noValidate onSubmit={(e) => { e.preventDefault(); setTried(true); if (ok && !submit.isPending) submit.mutate({ version: tp.version, answers: Object.fromEntries(Object.entries(answers).filter(([, v]) => v !== undefined && v !== "")) as Record<string, unknown>, ...(tp.requiresSignature ? { signedName } : {}), ...(dependantId ? { dependantId } : {}) }); }}>
            {tp.fields.filter((f) => f.kind !== "SIGNATURE").map((f) => <Control key={f.key} f={f} v={answers[f.key]} showError={tried || serverField === f.key} onChange={(v) => setAnswers((a) => ({ ...a, [f.key]: v }))} />)}
            {tp.fields.filter((f) => f.kind === "SIGNATURE").map((f) => <Control key={f.key} f={f} v={answers[f.key]} showError={tried} onChange={(v) => { setAnswers((a) => ({ ...a, [f.key]: v })); setSignedName(String(v ?? "")); }} />)}
            {tp.requiresSignature && !tp.fields.some((f) => f.kind === "SIGNATURE") && (
              <Field label={t("care.forms.signLabel")} hint={t("care.forms.signHint")} required error={tried && signedName.trim().length < 2 ? t("care.forms.required") : undefined}>
                <Input value={signedName} onChange={(e) => setSignedName(e.target.value)} autoComplete="name" data-testid="care-sign" />
              </Field>
            )}
            {tp.requiresSignature && <StatusBanner tone="neutral"><p className="text-sm">{t("care.forms.signHint")}</p></StatusBanner>}
            <CareError error={submit.error && !serverField ? submit.error : null} />
            {serverField && <p role="alert" className="text-sm text-destructive" data-testid="care-form-field-error">{t("care.forms.answerError", { field: loc(lang, tp.fields.find((x) => x.key === serverField)?.label ?? serverField, tp.fields.find((x) => x.key === serverField)?.labelAr) })}</p>}
            <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={submit.isPending} data-testid="care-form-submit">{t("care.forms.submit")}</Button>
          </form>
        </>
      )}
    </div>
  );
}
