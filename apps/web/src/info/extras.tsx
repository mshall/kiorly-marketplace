// The interactive parts of some information pages. Every example is made up and labelled; nothing here calls the API or collects input.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { QrImage } from "@/components/QrImage";
import { Assistant } from "@/components/landing/Chapters";
import { cn } from "@/lib/utils";
import { Anatomy } from "./Anatomy";
import { EarlyAccess, ForBusiness, WebFallback } from "./EarlyAccess";
import { GuestSupport, StatusBoard, SupportFacts, TrustCenter } from "./TrustExtras";
import en from "./content.en.json";
import ar from "./content.ar.json";

function useExtras() {
  const { i18n } = useTranslation();
  return (i18n.language.startsWith("ar") ? ar : en).extras;
}

function Journey({ k }: { k: "surgery" | "travel" | "care" }) {
  const x = useExtras();
  const { title, steps } = x[k];
  const [at, setAt] = useState(0);
  const step = steps[at]!;
  const who = x.labels as Record<string, string>;
  return (
    <section aria-labelledby={`journey-${k}`} className="space-y-5" data-testid={`journey-${k}`}>
      <h2 id={`journey-${k}`} className="kx-lp-section-title">{title}</h2>
      <ol className="flex flex-wrap gap-2">
        {steps.map((s, i) => (
          <li key={s.t}>
            <button type="button" aria-pressed={i === at} onClick={() => setAt(i)} className={cn("inline-flex min-h-11 items-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors", i === at ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-accent")}>
              <span className="kx-label-num">{i + 1}</span>{s.t}
            </button>
          </li>
        ))}
      </ol>
      <div className="kx-lp-glass space-y-2 p-6" aria-live="polite">
        <h3 className="text-lg font-semibold">{step.t}</h3>
        <p className="leading-relaxed text-muted-foreground">{step.b}</p>
        <p className="text-sm font-semibold">{who.who}: {who[step.who]}</p>
      </div>
    </section>
  );
}

function Compare() {
  const x = useExtras();
  const c = x.compare;
  return (
    <section aria-labelledby="compare-title" className="space-y-4" data-testid="compare-demo">
      <h2 id="compare-title" className="kx-lp-section-title">{c.title}</h2>
      <p className="text-muted-foreground">{c.lead}</p>
      <p className="kxm-demo-tag">{x.labels.demo}</p>
      <div className="overflow-x-auto rounded-2xl border bg-card" role="region" aria-labelledby="compare-title" tabIndex={0}>
        <table className="w-full min-w-80 text-sm">
          <thead>
            <tr className="border-b">{[c.item, c.a, c.b].map((h) => <th key={h} scope="col" className="p-3 text-start font-semibold">{h}</th>)}</tr>
          </thead>
          <tbody>
            {c.rows.map(([item, a, b]) => (
              <tr key={item} className="border-b last:border-0">
                <th scope="row" className="p-3 text-start font-semibold">{item}</th>
                <td className="p-3">{a}</td>
                <td className="p-3">{b}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Passport() {
  const x = useExtras();
  const p = x.passport;
  return (
    <section aria-labelledby="timeline-title" className="grid gap-8 md:grid-cols-[1.4fr_1fr]" data-testid="passport-demo">
      <div className="space-y-4">
        <h2 id="timeline-title" className="kx-lp-section-title">{p.title}</h2>
        <p className="kxm-demo-tag">{x.labels.demo}</p>
        <ol className="space-y-3 border-s-2 ps-5">
          {p.items.map((i) => (
            <li key={i.t} className="rounded-2xl border bg-card p-4">
              <p className="font-semibold">{i.t}</p>
              <p className="text-sm text-muted-foreground">{i.by}</p>
            </li>
          ))}
        </ol>
      </div>
      <figure className="kx-lp-glass flex flex-col items-center gap-3 self-start p-6 text-center">
        <h3 className="text-lg font-semibold">{p.qrTitle}</h3>
        <QrImage value="KIORLY-EXAMPLE-NOT-AN-ID" alt={p.qrAlt} testId="example-qr" />
        <figcaption className="text-sm text-muted-foreground">{p.qrNote}</figcaption>
      </figure>
    </section>
  );
}

function Family() {
  const { family } = useExtras();
  return (
    <section aria-labelledby="family-bounds" className="space-y-4">
      <h2 id="family-bounds" className="kx-lp-section-title">{family.title}</h2>
      <dl className="grid gap-4 md:grid-cols-3">
        {family.rows.map((r) => (
          <div key={r.t} className="space-y-2 rounded-2xl border bg-card p-5">
            <dt className="font-semibold">{r.t}</dt>
            <dd className="text-sm leading-relaxed text-muted-foreground">{r.b}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function CareJourney() {
  const x = useExtras();
  return (
    <div className="space-y-3">
      <p className="kxm-demo-tag">{x.labels.demo}</p>
      <Journey k="care" />
      <p className="text-sm text-muted-foreground">{x.care.note}</p>
    </div>
  );
}

export const EXTRAS: Record<string, () => React.JSX.Element> = {
  discover: CareJourney,
  anatomy: Anatomy,
  surgery: () => <Journey k="surgery" />,
  "medical-tourism": () => <><Journey k="travel" /><Compare /></>,
  "health-passport": Passport,
  family: Family,
  assistant: Assistant,
  trust: TrustCenter,
  "early-access": EarlyAccess,
  "for-business": ForBusiness,
  download: WebFallback,
  status: StatusBoard,
  support: GuestSupport,
  complaints: () => <SupportFacts only="complaint" />,
  refunds: () => <SupportFacts only="refund" />,
};
