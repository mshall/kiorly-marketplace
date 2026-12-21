// Pure rules for the care follow-up screens (unit-tested without a device).
import type { CalItem, Reminder } from "./api";
import { formatDay, formatTime } from "@/lib/format";

/** Where an open step is handled in THIS app (the server's own links are web paths). */
export const LOOP_ROUTE: Record<string, string> = {
  LAB_ORDER_UNSCHEDULED: "/lab/orders", IMAGING_REPORT_DELAYED: "/imaging", APPOINTMENT_CANCELLED: "/appointments", IMAGING_REFERRAL_UNSCHEDULED: "/imaging", RESULT_DELAYED: "/lab/bookings", RESULT_HELD: "/lab/bookings", HANDOFF_FAILED: "/pharmacy/orders",
  PRESCRIPTION_NOT_ORDERED: "/records", FOLLOWUP_MISSED: "/appointments", APPROVAL_PENDING: "/settings/passport", CARE_PLAN_UNCONFIRMED: "/care-plans",
};

/** Web path from the server → app route; null = the app has no such screen, so no button is offered. */
export function appRoute(web: string | null | undefined): string | null {
  if (!web) return null;
  const exact: Record<string, string> = { "/search": "/", "/help/cases": "/help/cases", "/account/payments": "/account", "/records": "/records", "/wallet": "/wallet", "/appointments": "/appointments", "/care/family": "/care/family", "/care": "/care", "/my-care": "/care-follow-up" };
  if (exact[web]) return exact[web];
  if (web.startsWith("/appointments/")) return `/appointment/${web.slice("/appointments/".length)}`;
  if (web.startsWith("/lab/bookings/")) return `/lab/booking/${web.slice("/lab/bookings/".length)}`;
  if (web.startsWith("/records/")) return web;
  return null;
}

/** A daily medicine would bury the appointments: each medicine time is listed once, at its next occurrence. */
export function nextOnly(items: CalItem[]) {
  const seen = new Set<string>();
  return items.filter((x) => { if (x.kind !== "MEDICINE") return true; const k = `${x.title}|${x.at.slice(11)}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Medicine times are the patient's own wall-clock times (no zone): shown exactly as typed, never converted. Everything else is shown in Cairo time. */
export const calWhen = (x: Pick<CalItem, "kind" | "at">, lang: string) =>
  x.kind === "MEDICINE" ? `${formatDay(`${x.at.slice(0, 10)}T12:00:00Z`, lang)} · ${x.at.slice(11, 16)}` : `${formatDay(x.at, lang)} · ${formatTime(x.at, lang)}`;

/** "09:00, 21:00" (Latin or Arabic comma) → times, or null when any is not HH:MM or there are none / more than six. */
export function parseTimes(input: string): string[] | null {
  const times = input.split(/[,،]/).map((x) => x.trim()).filter(Boolean);
  return times.length && times.length <= 6 && times.every((x) => /^([01]\d|2[0-3]):[0-5]\d$/.test(x)) ? times : null;
}
export const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

const esc = (s: string) => s.replace(/[\;,]/g, (m) => `\\${m}`).replace(/\r?\n/g, "\\n");
const compact = (s: string) => s.replace(/[-:]/g, "");
/** A repeating calendar entry for a reminder the patient wrote. Floating local times, so the phone alerts at the time typed. Same format as the web. */
export function reminderIcs(r: Reminder, now = new Date()) {
  const until = r.endsOn ? `;UNTIL=${compact(r.endsOn)}T235959` : "";
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const events = r.times.flatMap((t, i) => ["BEGIN:VEVENT", `UID:${r.id}-${i}@kiorly.com`, `DTSTAMP:${stamp}`, `DTSTART:${compact(r.startsOn)}T${compact(t)}00`, "DURATION:PT5M",
    `RRULE:FREQ=DAILY${until}`, `SUMMARY:${esc(r.name)}`, "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:PT0S", `DESCRIPTION:${esc(r.name)}`, "END:VALARM", "END:VEVENT"]);
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Kiorly//Care//EN", ...events, "END:VCALENDAR"].join("\r\n");
}
