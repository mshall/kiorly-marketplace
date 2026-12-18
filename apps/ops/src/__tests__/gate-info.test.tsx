import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderOps } from "@/test/utils";
import FlagsPage from "@/pages/FlagsPage";
import { GateInfoButton, type GateRecord } from "@/pages/flags/GateInfo";

const gate: GateRecord = { gateId: "GHV1", nameEn: "Home visits: counsel memo", nameAr: "الزيارات المنزلية: مذكرة", descriptionEn: "Counsel memo on home visits.", descriptionAr: "مذكرة عن الزيارات المنزلية.", whyEn: "Protects against legal risk.", whyAr: "تحمي من المخاطر القانونية.", approver: "FOUNDER_AFTER_COUNSEL", requirementEn: "Written counsel memo, then founder super-admin with MFA step-up.", requirementAr: "مذكرة مكتوبة، ثم المؤسس بخطوة MFA.", flags: [{ key: "clinic.home_visits" }] };

describe("gate info popup", () => {
  it("is an accessible button; the popup shows id, name, what, why, unlocked flags, approver and step-up (English)", async () => {
    renderOps(<GateInfoButton gate={gate} />, { lang: "en" });
    const btn = screen.getByRole("button", { name: /About gate GHV1: Home visits: counsel memo/ });
    btn.focus();
    await userEvent.keyboard("{Enter}");
    const dlg = await screen.findByTestId("gate-info-dialog");
    expect(within(dlg).getByTestId("gate-info-id")).toHaveTextContent("GHV1");
    expect(within(dlg).getByText("Home visits: counsel memo")).toBeInTheDocument();
    expect(within(dlg).getByTestId("gate-info-what")).toHaveTextContent("Counsel memo on home visits.");
    expect(within(dlg).getByTestId("gate-info-why")).toHaveTextContent("Protects against legal risk.");
    expect(within(dlg).getByTestId("gate-info-unlocks")).toHaveTextContent("clinic.home_visits");
    expect(within(dlg).getByTestId("gate-info-approver")).toHaveTextContent(/after counsel review.*MFA step-up/s);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByTestId("gate-info-dialog")).toBeNull();
  });
  it("shows the Arabic record when the console language is Arabic", async () => {
    renderOps(<GateInfoButton gate={gate} />, { lang: "ar" });
    await userEvent.click(screen.getByTestId("gate-info-GHV1"));
    const dlg = await screen.findByTestId("gate-info-dialog");
    expect(within(dlg).getByTestId("gate-info-what")).toHaveTextContent("مذكرة عن الزيارات المنزلية.");
    expect(within(dlg).getByTestId("gate-info-why")).toHaveTextContent("تحمي من المخاطر القانونية.");
  });
});

describe("gate dialog and Launch gates tab use the registry", () => {
  it("Gate dialog lists the flag's own gates first with their names and an info button for the selected gate", async () => {
    renderOps(<FlagsPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("gate-clinic.home_visits"));
    const sel = await screen.findByTestId("g-id");
    const opts = within(sel).getAllByRole("option").map((o) => o.textContent);
    expect(opts.every((o) => /^GHV[12]/.test(o ?? ""))).toBe(true);
    expect(opts[0]).toContain("GHV1 name");
    await userEvent.click(await screen.findByTestId("gate-info-GHV1"));
    expect(await screen.findByTestId("gate-info-dialog")).toBeInTheDocument();
  });
  it("Launch gates tab shows id, name, description, unlocked flags and an info button", async () => {
    renderOps(<FlagsPage />, { lang: "en" });
    await userEvent.click(await screen.findByTestId("tab-gates"));
    const board = await screen.findByTestId("gate-board");
    expect(await within(board).findByTestId("board-name-GHV1")).toHaveTextContent("GHV1 name");
    expect(within(board).getAllByText("GHV1 description").length).toBeGreaterThan(0);
    expect(within(board).getAllByText("clinic.home_visits").length).toBeGreaterThan(0);
    expect(within(board).getByTestId("gate-info-GHV2")).toBeInTheDocument();
  });
});
