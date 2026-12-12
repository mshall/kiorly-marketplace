// The bounded story chapters of the patient landing page. Every word is DOM text from lp.*.json; scenes are decoration around it.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import type { SceneController } from "@/marketing";
import { cn } from "@/lib/utils";
import { kiorlyJoinUrl } from "@/lib/hosts";
import { Scene } from "./Scene";
import { Premium } from "./Premium";
import { glanceOptions } from "./glanceData";
import { ECOSYSTEM, SURGICAL_STEPS } from "./careConfig";
import { useLiveFlags } from "./CareDirectory";

export function ChapterHead({ id, k, children }: { id: string; k: string; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="max-w-2xl space-y-3">
      <p className="kx-lp-kicker">{t(`${k}.eyebrow`)}</p>
      <h2 id={id} className="kx-lp-section-title">{t(`${k}.title`)}</h2>
      <p className="text-base leading-relaxed text-muted-foreground sm:text-lg">{t(`${k}.lead`)}</p>
      {children}
    </div>
  );
}

/** Hero visual: the connected-care molecule with its visible controls. */
export function HeroFigure() {
  const { t } = useTranslation();
  const scene = useRef<SceneController | null>(null);
  const [paused, setPaused] = useState(false);
  return (
    <figure className="relative min-w-0">
      <Scene name="molecule" controller={scene} form="figure" />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <figcaption className="text-xs text-muted-foreground">{t("lp.hero.figureNote")}</figcaption>
        <button type="button" className="kxm-ctl" aria-pressed={paused} onClick={() => { scene.current?.setPaused(!paused); setPaused(!paused); }}>{t(paused ? "lp.scene.play" : "lp.scene.pause")}</button>
      </div>
    </figure>
  );
}

export function Surgical() {
  const { t } = useTranslation();
  const on = useLiveFlags();
  const live = on("kiorex.surgical_care");
  const travel = false; // medical travel has no verified, enabled public service yet
  return (
    <section id="surgical" aria-labelledby="surgical-title" className="scroll-mt-28 space-y-8" data-testid="landing-surgical" data-live={live}>
      <ChapterHead id="surgical-title" k="lp.surgical">
        {!live && <p className="kxm-demo-tag" data-testid="surgical-preview">{t("lp.surgical.preview")}</p>}
      </ChapterHead>
      <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {SURGICAL_STEPS.filter((s) => travel || !s.travelOnly).map((s, i) => (
          <li key={s.id} className="kx-lp-glass space-y-2 p-5">
            <p className="flex items-center justify-between gap-2 text-xs font-semibold text-muted-foreground">
              <span className="kx-label-num">{i + 1}</span>
              <span>{t(`lp.surgical.owner.${s.owner}`)}</span>
            </p>
            <h3 className="text-base font-semibold">{t(`lp.surgical.steps.${s.id}.title`)}</h3>
            <p className="text-sm leading-relaxed text-muted-foreground">{t(`lp.surgical.steps.${s.id}.body`)}</p>
          </li>
        ))}
      </ol>
      <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{t("lp.surgical.note")}</p>
      {live ? (
        <Link to="/surgical-care" className={cn(buttonVariants({ size: "lg" }), "kxm-glow")} data-testid="surgical-cta">
          {t("lp.surgical.cta")}
          <ArrowRight className="rtl-flip" aria-hidden="true" />
        </Link>
      ) : (
        <p className="text-sm font-medium" data-testid="surgical-unavailable">{t("lp.surgical.unavailable")}</p>
      )}
    </section>
  );
}

export function HealthStory() {
  const { t } = useTranslation();
  const grain = useRef<SceneController | null>(null);
  const iris = useRef<SceneController | null>(null);
  return (
    <section id="twin" aria-labelledby="twin-title" className="scroll-mt-28 space-y-12">
      <div className="grid items-center gap-8 lg:grid-cols-2" data-kxm-track>
        <ChapterHead id="twin-title" k="lp.twin">
          <p className="kxm-demo-tag">{t("lp.twin.preview")}</p>
          <p className="text-sm text-muted-foreground">{t("lp.twin.disclaimer")}</p>
          <button type="button" className="kxm-ctl" onClick={() => grain.current?.set("replay", true)}>{t("lp.scene.replay")}</button>
        </ChapterHead>
        <Scene name="grain" controller={grain} />
      </div>
      <div className="grid items-center gap-8 lg:grid-cols-2">
        <Scene name="iris" controller={iris} className="lg:order-first" />
        <div className="space-y-3">
          <h3 className="text-xl font-semibold">{t("lp.iris.title")}</h3>
          <p className="leading-relaxed text-muted-foreground">{t("lp.iris.body")}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="kxm-ctl" onClick={() => iris.current?.set("zoom", 1)}>{t("lp.iris.closer")}</button>
            <button type="button" className="kxm-ctl" onClick={() => iris.current?.set("replay", true)}>{t("lp.scene.replay")}</button>
          </div>
        </div>
      </div>
    </section>
  );
}

/** "Your health at a glance": the licensed Twinlit dashboard with example figures. Without the private package, the example figures stay as text. */
export function Glance() {
  const { t, i18n } = useTranslation();
  const [dark, setDark] = useState(() => typeof document !== "undefined" && document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const root = document.documentElement;
    const watch = new MutationObserver(() => setDark(root.classList.contains("dark")));
    watch.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => watch.disconnect();
  }, []);
  const options = useMemo(() => glanceOptions(i18n.language, dark), [i18n.language, dark]);
  return (
    <section id="glance" aria-labelledby="glance-title" className="scroll-mt-28 space-y-8" data-testid="landing-glance">
      <ChapterHead id="glance-title" k="lp.glance">
        <p className="kxm-demo-tag">{t("lp.glance.demo")}</p>
      </ChapterHead>
      <Premium family="twinlit" options={options} className="min-h-[34rem] w-full min-w-0">
        <ul className="grid gap-3 sm:grid-cols-3" data-testid="glance-fallback">
          {(["steps", "heart", "sleep"] as const).map((k) => (
            <li key={k} className="kx-lp-glass space-y-1 p-5">
              <p className="text-xs font-semibold text-muted-foreground">{t(`lp.glance.fallback.${k}.label`)}</p>
              <p className="text-2xl font-semibold">{t(`lp.glance.fallback.${k}.value`)}</p>
            </li>
          ))}
        </ul>
      </Premium>
      <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{t("lp.glance.disclaimer")}</p>
    </section>
  );
}

export function Assistant() {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const orb = useRef<SceneController | null>(null);
  const options = useMemo(() => ({ note: t("lp.assistant.disclaimer"), label: t("lp.assistant.title"), story: "open", prompts: [{ label: t("lp.assistant.you"), reply: t("lp.assistant.reply") }] }), [t]);
  useEffect(() => {
    let stop: (() => void) | undefined, gone = false;
    void import("@/marketing").then(({ assistantDemo }) => { if (!gone && root.current) stop = assistantDemo(root.current, (s) => orb.current?.set("state", s)); });
    return () => { gone = true; stop?.(); };
  }, []);
  return (
    <section id="assistant" aria-labelledby="assistant-title" className="scroll-mt-28 space-y-8">
      <ChapterHead id="assistant-title" k="lp.assistant">
        <p className="kxm-demo-tag">{t("lp.assistant.demo")}</p>
      </ChapterHead>
      <Premium family="nacre" options={options}>
        <div ref={root} className="grid items-center gap-8 lg:grid-cols-2" data-testid="assistant-demo">
          <Scene name="orb" controller={orb} />
          <div className="space-y-4">
            <ul className="kxm-chat">
              <li data-kxm-line="listen">{t("lp.assistant.you")}</li>
              <li data-kxm-line="think">{t("lp.assistant.working")}</li>
              <li data-kxm-line="respond">{t("lp.assistant.reply")}</li>
            </ul>
            <p className="text-sm text-muted-foreground">{t("lp.assistant.disclaimer")}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="kxm-ctl" data-kxm-replay>{t("lp.scene.replay")}</button>
              <button type="button" className="kxm-ctl" data-kxm-skip>{t("lp.scene.skip")}</button>
            </div>
          </div>
        </div>
      </Premium>
    </section>
  );
}

export function Ecosystem() {
  const { t, i18n } = useTranslation();
  const scene = useRef<SceneController | null>(null);
  const [selected, setSelected] = useState<string>("clinics");
  useEffect(() => { scene.current?.set("select", selected); }, [selected]);
  return (
    <section id="connected" aria-labelledby="eco-title" className="scroll-mt-28 space-y-8">
      <ChapterHead id="eco-title" k="lp.eco" />
      <Scene name="orbit" controller={scene} className="kxm-eco">
        <ul className="kxm-eco-nodes" aria-label={t("lp.eco.list")}>
          {ECOSYSTEM.map(({ id, icon: Icon }) => (
            <li key={id}>
              <button type="button" className="kxm-node" data-kxm-node={id} aria-pressed={selected === id} onClick={() => setSelected(id)}>
                <Icon aria-hidden="true" />
                {t(`lp.eco.nodes.${id}.name`)}
              </button>
            </li>
          ))}
        </ul>
      </Scene>
      <div className="kx-lp-glass mx-auto max-w-2xl space-y-2 p-6" aria-live="polite" data-testid="eco-detail">
        <h3 className="text-lg font-semibold">{t(`lp.eco.nodes.${selected}.name`)}</h3>
        <p className="leading-relaxed text-muted-foreground">{t(`lp.eco.nodes.${selected}.body`)}</p>
        <Link to={selected === "clinics" ? "/search" : "/discover"} className="inline-flex min-h-11 items-center gap-1 font-semibold text-primary underline underline-offset-4">
          {t("lp.eco.open")}
        </Link>
        <p className="text-sm text-muted-foreground">
          {t("lp.eco.providers")}{" "}
          <a className="font-semibold text-primary underline underline-offset-4" href={kiorlyJoinUrl(i18n.language)} target="_blank" rel="noopener noreferrer">Kiorly for Business</a>
        </p>
      </div>
    </section>
  );
}

/** Synthetic patient overview on the shared paper cards: fixed fictional content, never an API call. */
export function Overview() {
  const { t } = useTranslation();
  return (
    <section id="overview" aria-labelledby="overview-title" className="scroll-mt-28 space-y-8">
      <ChapterHead id="overview-title" k="lp.overview">
        <p className="kxm-demo-tag">{t("lp.overview.demo")}</p>
      </ChapterHead>
      <ul className="kc-board" data-testid="overview-demo">
        {(["visit", "report", "medicine", "surgical"] as const).map((k) => (
          <li key={k} className="kc-card kc-static">
            <p className="kc-label">{t(`lp.overview.cards.${k}.label`)}</p>
            <p className="text-lg font-semibold">{t(`lp.overview.cards.${k}.value`)}</p>
            <p className="kc-sub">{t(`lp.overview.cards.${k}.sub`)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
