import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderApp } from "@/test/utils";
import { DoctorCard } from "@/components/DoctorCard";
import { mapSearchItem } from "@/api/adapters";

const item = (extra: object) => mapSearchItem({ id: "d1", nameEn: "Dr A", nameAr: "د. أ", specialty: "dermatology", rating: { average: 4.6, count: 31 }, minFeeMinor: 30000, verified: true, ...extra } as never);
const sig = (o: object) => ({ key: "confirmation_speed", value: 600, unit: "seconds", denominator: 40, suppressed: false, reason: null, ...o });

describe("card comparison data", () => {
  it("shows review provenance and only the signals that passed the publication rules, with period and freshness", () => {
    const d = item({ reviews: { verifiedCount: 31 }, signals: { periodDays: 90, computedAt: "2027-01-01T00:00:00Z", signals: [sig({}), sig({ key: "facility_cancellations", value: 5, unit: "percent" }), sig({ key: "slot_accuracy", value: null, suppressed: true, reason: "SPARSE" })] } });
    renderApp(<DoctorCard doctor={d} onPickSlot={() => {}} />);
    const box = screen.getByTestId("card-signals");
    expect(box).toHaveTextContent(/31/); expect(box).toHaveTextContent(/10/); expect(box).toHaveTextContent(/5/);
    expect(box.textContent).not.toMatch(/slot|الموعد متاحًا|available/i); // the sparse one is absent, not shown as 0
    expect(box.getAttribute("title")).toMatch(/90/);
  });
  it("a sparse provider shows no operational figures at all, and never a score", () => {
    const d = item({ reviews: { verifiedCount: 2 }, signals: { periodDays: 90, computedAt: "2027-01-01T00:00:00Z", signals: [sig({ value: null, suppressed: true, reason: "SPARSE" })] } });
    renderApp(<DoctorCard doctor={d} onPickSlot={() => {}} />);
    expect(screen.getByTestId("card-signals").textContent).not.toMatch(/min|دقيقة|%|٪/);
  });
});
