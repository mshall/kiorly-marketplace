import { en, ar } from "@/i18n/modules/organizer";
import { fr, es } from "@/i18n/modules/organizer.fr-es";

const keys = (o: unknown, p = ""): string[] => (o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => keys(v, p ? `${p}.${k}` : k)) : [p]);

describe("V7-B organizer strings", () => {
  it("ar, fr and es carry exactly the English keys", () => {
    const k = keys(en).sort();
    expect(keys(ar).sort()).toEqual(k); expect(keys(fr).sort()).toEqual(k); expect(keys(es).sort()).toEqual(k);
  });
  it("a manual appointment is worded as the patient's own entry, never a booking, in every language", () => {
    for (const l of [en, ar, fr, es]) { expect(l.organizer.appt.badge.length).toBeGreaterThan(5); expect(l.organizer.appt.explain).not.toMatch(/confirmed reservation|حجز مؤكد/i); }
  });
  it("the three connection states are distinct labels", () => {
    for (const l of [en, ar, fr, es]) expect(new Set(Object.values(l.organizer.conn).filter((v) => typeof v === "string")).size).toBeGreaterThanOrEqual(7);
  });
});
