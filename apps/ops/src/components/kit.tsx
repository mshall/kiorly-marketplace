/* Shared layout primitives (Q11): PageHeader, StatCard, StatusChip, FormField, Stepper, StateArt. Keep screens thin: compose these. */
import { Children, cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { CountUp } from "@/brand/cards/Cards";
import { KiorlyLogo } from "@/brand/kiorly-logo";

export function PageHeader({ title, hint, icon, actions, badge, className, id }: { title: ReactNode; hint?: ReactNode; icon?: ReactNode; actions?: ReactNode; badge?: ReactNode; className?: string; id?: string }) {
  return (
    <header className={cn("mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3", className)}>
      <div className="flex min-w-0 items-start gap-3">
        {icon && <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent text-primary [&_svg]:h-5 [&_svg]:w-5" aria-hidden="true">{icon}</span>}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><h1 id={id} className="text-2xl md:text-3xl">{title}</h1>{badge}</div>
          {hint && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{hint}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export type Tone = "neutral" | "success" | "warning" | "danger" | "info" | "brand";
const TONE: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-destructive/10 text-destructive",
  info: "bg-info-soft text-info",
  brand: "bg-accent text-accent-foreground",
};
const DOT: Record<Tone, string> = { neutral: "bg-muted-foreground", success: "bg-success", warning: "bg-warning", danger: "bg-destructive", info: "bg-info", brand: "bg-primary" };

/** Characters of plain text inside a node (icons and elements count as zero). */
const textLength = (node: ReactNode): number => Children.toArray(node).reduce<number>((n, c) => n + (typeof c === "string" || typeof c === "number" ? String(c).length : 0), 0);

/** Consistent semantic status pill. Coral is never used for errors; danger is red. Always pairs colour with a dot + text. */
export function StatusChip({ tone = "neutral", children, className, dot = true, ...rest }: { tone?: Tone; children: ReactNode; className?: string; dot?: boolean } & React.HTMLAttributes<HTMLSpanElement>) {
  return (
    // short labels stay on one line; a long sentence (e.g. a launch-lock reason) wraps inside its container instead of pushing the page wider than the screen
    <span {...rest} className={cn("inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold", textLength(children) > 36 ? "whitespace-normal" : "whitespace-nowrap", TONE[tone], className)}>
      {dot && <span className={cn("h-1.5 w-1.5 rounded-full", DOT[tone])} aria-hidden="true" />}
      {children}
    </span>
  );
}

export function StatCard({ label, value, hint, tone, icon, className }: { label: ReactNode; value: ReactNode; hint?: ReactNode; tone?: "ok" | "warn" | "danger"; icon?: ReactNode; className?: string }) {
  const still = tone === "danger"; // safety content: no motion
  return (
    <div className={cn("kc-card kc-card--dense", still ? "kc-static" : "kc-enter", className)}>
      <p className="kc-label">{label}{icon && <span className="kc-tag [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true">{icon}</span>}</p>
      <p className={cn("kc-stat kc-stat--dense kx-label-num", tone === "warn" && "text-warning", tone === "ok" && "text-success", tone === "danger" && "text-destructive")}>{typeof value === "number" ? <span><CountUp value={value} critical={still} /></span> : value}</p>
      {hint && <p className="kc-sub">{hint}</p>}
    </div>
  );
}

/** Label + control + hint + error wired with ids (aria-describedby / aria-invalid). Pass a single form control as the child. */
export function FormField({ label, hint, error, required, children, className }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; required?: boolean; children: ReactElement; className?: string }) {
  const id = useId();
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-err` : null].filter(Boolean).join(" ") || undefined;
  const control = isValidElement(children) ? cloneElement(children as ReactElement<Record<string, unknown>>, { id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined, "aria-required": required || undefined }) : children;
  return (
    <div className={cn("space-y-1.5", className)}>
      <label htmlFor={id} className="block text-sm font-medium">{label}{required && <span className="ms-1 text-destructive" aria-hidden="true">*</span>}</label>
      {control}
      {hint && !error && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
      {error && <p id={`${id}-err`} role="alert" className="text-xs font-medium text-destructive">{error}</p>}
    </div>
  );
}

/** Horizontal progress for multi-step flows (booking). `current` is 0-based. */
export function Stepper({ steps, current, label, className }: { steps: string[]; current: number; label?: string; className?: string }) {
  return (
    <nav aria-label={label} className={className}>
      <ol className="flex items-center gap-2">
        {steps.map((s, i) => {
          const done = i < current, active = i === current;
          return (
            <li key={s} className={cn("flex min-w-0 items-center gap-2", i < steps.length - 1 && "flex-1")} aria-current={active ? "step" : undefined}>
              <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors", done && "border-primary bg-primary text-primary-foreground", active && "border-primary text-primary ring-4 ring-primary/15", !done && !active && "text-muted-foreground")}>
                {done ? <Check className="h-4 w-4" aria-hidden="true" /> : i + 1}
              </span>
              <span className={cn("truncate text-sm", active ? "font-semibold" : "text-muted-foreground")}>{s}</span>
              {i < steps.length - 1 && <span className={cn("h-px flex-1 min-w-4 transition-colors", done ? "bg-primary" : "bg-border")} aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Brand illustration for empty / error / offline / search states: the Kiorly icon (founder geometry via the brand kit) in a soft disc (no stock art). Status is shown by the ring, never by the accent. */
export function StateArt({ kind = "empty", className }: { kind?: "empty" | "error" | "offline" | "search" | "success"; className?: string }) {
  const ring = kind === "error" ? "stroke-destructive" : kind === "success" ? "stroke-success" : kind === "search" ? "stroke-primary" : "stroke-transparent";
  return (
    <span className={cn("relative inline-flex h-24 w-24 items-center justify-center rounded-full bg-accent", kind === "offline" && "opacity-60", className)} aria-hidden="true">
      <KiorlyLogo variant="icon" size={52} decorative />
      <svg viewBox="0 0 96 96" className={cn("absolute inset-0 h-full w-full fill-none", ring)} strokeWidth="3" focusable="false"><circle cx="48" cy="48" r="45" /></svg>
    </span>
  );
}
