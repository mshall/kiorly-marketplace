import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { I18nextProvider } from "react-i18next";
import axe from "axe-core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n, { ensureLocale, setLocaleSupport } from "@/i18n";
import { canOpen } from "@/lib/roleAccess";
import { financeAllowsPath } from "@/lib/financeScopes";
import { workspaceForOpsPath } from "@/lib/workspaces";
import PayRecoveryAdminPage, { type ActionPortRequest } from "@/pages/pay-recovery/PayRecoveryAdminPage";
import {
  agingSummaryRows, ageBucketCode, blockReasonLabelKey, buildProposalPreview, canApproveItem, canAttemptAction,
  isOperationalPolicyStatus, parameterIsOperational, summarizeExposure,
} from "@/pages/pay-recovery/payRecoveryModel";
import { SYNTHETIC_NOW_ISO } from "@/pages/pay-recovery/payRecoveryFixtures";

const gateOff = { state: "INACTIVE_UNVALIDATED" as const, missingKeys: ["EG.k"] };
const gateOn = { state: "ACTIVE" as const, missingKeys: [] as readonly string[] };

const mountPage = (props: Parameters<typeof PayRecoveryAdminPage>[0] = {}) =>
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={["/pay-control/recovery"]}>
        <Routes>
          <Route path="pay-control/recovery" element={<PayRecoveryAdminPage {...props} />} />
        </Routes>
      </MemoryRouter>
    </I18nextProvider>,
  );

const axeIds = async () =>
  (await axe.run(document.body, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] }, rules: { "color-contrast": { enabled: false } } })).violations.map((v) => v.id);

beforeAll(async () => {
  setLocaleSupport("fr", true);
  setLocaleSupport("es", true);
  await ensureLocale("fr");
  await ensureLocale("es");
  await act(async () => { await i18n.changeLanguage("en"); });
});

afterEach(async () => {
  await act(async () => { await i18n.changeLanguage("en"); });
  document.documentElement.dir = "ltr";
  document.documentElement.lang = "en";
});

afterAll(async () => {
  setLocaleSupport("fr", false);
  setLocaleSupport("es", false);
  await act(async () => { await i18n.changeLanguage("en"); });
});

describe("PAY-UI-U11 pure model safety rules", () => {
  it("money-moving actions fail closed when gate is INACTIVE_UNVALIDATED even with flag on and port connected", () => {
    expect(canAttemptAction({ moneyMoving: true, gate: gateOff, flagOn: true, portAvailable: true })).toEqual({ allowed: false, reasonCode: "GATE_INACTIVE_UNVALIDATED" });
    expect(canAttemptAction({ moneyMoving: true, gate: gateOn, flagOn: true, portAvailable: true }).allowed).toBe(true);
    expect(canAttemptAction({ moneyMoving: true, gate: gateOn, flagOn: false, portAvailable: true }).reasonCode).toBe("FLAG_OFF");
    expect(canAttemptAction({ moneyMoving: false, gate: gateOff, flagOn: true, portAvailable: true }).allowed).toBe(true);
    expect(canAttemptAction({ moneyMoving: false, gate: gateOff, flagOn: true, portAvailable: false }).reasonCode).toBe("PORT_UNAVAILABLE");
  });

  it("maker-checker blocks self-approval and already-decided items, and applies money gate", () => {
    const item = { id: "a1", kind: "WRITE_OFF" as const, subjectRef: "s1", makerId: "u1", state: "PENDING" as const, moneyMoving: true };
    expect(canApproveItem(item, "u1", gateOn, true, true).reasonCode).toBe("SELF_APPROVAL_BLOCKED");
    expect(canApproveItem(item, "u2", gateOff, true, true).reasonCode).toBe("GATE_INACTIVE_UNVALIDATED");
    expect(canApproveItem(item, "u2", gateOn, true, true).allowed).toBe(true);
    expect(canApproveItem({ ...item, state: "APPROVED" as const }, "u2", gateOn, true, true).reasonCode).toBe("ALREADY_DECIDED");
  });

  it("status helpers never treat non-ACTIVE policy or non-VALIDATED parameter as operational", () => {
    expect(isOperationalPolicyStatus("ACTIVE")).toBe(true);
    for (const s of ["DRAFT", "PENDING_VALIDATION", "VALIDATED", "APPROVED", "SCHEDULED", "SUSPENDED", "EXPIRED", "SUPERSEDED"] as const) {
      expect(isOperationalPolicyStatus(s)).toBe(false);
    }
    expect(parameterIsOperational({ key: "k", country: "EG", valueSummary: "1", validation: "PENDING_LEGAL", counselRef: null })).toBe(false);
    expect(parameterIsOperational({ key: "k", country: "EG", valueSummary: "1", validation: "VALIDATED", counselRef: "r" })).toBe(true);
  });

  it("exposure and aging never mix currencies", () => {
    const claims = [
      { id: "c1", country: "EG", currency: "EGP", amountMinor: 1000, state: "OPEN" as const, ageDays: 5, policyVersionId: "p", ledgerTxCount: 1 },
      { id: "c2", country: "SA", currency: "SAR", amountMinor: 2000, state: "OPEN" as const, ageDays: 10, policyVersionId: "p", ledgerTxCount: 1 },
    ];
    const exp = summarizeExposure(claims, []);
    expect(exp).toEqual([
      { currency: "EGP", claimMinor: 1000, holdMinor: 0, claimCount: 1, holdCount: 0 },
      { currency: "SAR", claimMinor: 2000, holdMinor: 0, claimCount: 1, holdCount: 0 },
    ]);
    const aging = agingSummaryRows(claims);
    expect(aging).toHaveLength(2);
    expect(aging[0]).toMatchObject({ currency: "EGP", amountMinor: 1000 });
    expect(aging[1]).toMatchObject({ currency: "SAR", amountMinor: 2000 });
    expect(() => ageBucketCode(-1)).toThrow("INVALID_AGE_DAYS");
    expect(ageBucketCode(30)).toBe("d0_30");
    expect(ageBucketCode(31)).toBe("d31_60");
    expect(ageBucketCode(60)).toBe("d31_60");
    expect(ageBucketCode(61)).toBe("d61_90");
    expect(ageBucketCode(90)).toBe("d61_90");
    expect(ageBucketCode(91)).toBe("d90p");
  });

  it("proposal preview is deterministic and refuses incomplete context", () => {
    const req: ActionPortRequest = { actionCode: "CLAIM_REVIEW", subjectRef: "c1", actorId: "u2", policyVersionId: "p1", requestedAtIso: SYNTHETIC_NOW_ISO };
    const p = buildProposalPreview(req);
    expect(p.makerChecker).toBe("REQUIRED");
    expect(p.state).toBe("PROPOSAL_PREVIEW");
    expect(p.idempotencyKeyPreview).toBe(buildProposalPreview(req).idempotencyKeyPreview);
    expect(() => buildProposalPreview({ ...req, actorId: "" })).toThrow("INCOMPLETE_PROPOSAL_CONTEXT");
    expect(blockReasonLabelKey("SELF_APPROVAL_BLOCKED")).toBe("reasonSelfApproval");
  });
});

describe("PAY-UI-U11 route inherits /pay-control security scopes without table drift", () => {
  it("role, finance scope and workspace match /pay-control governance rules", () => {
    expect(canOpen(["finance"], "/pay-control/recovery")).toBe(true);
    expect(canOpen(["ops_admin"], "/pay-control/recovery")).toBe(true);
    expect(canOpen(["support"], "/pay-control/recovery")).toBe(false);
    expect(financeAllowsPath(["finance"], "/pay-control/recovery")).toBe(true);
    expect(financeAllowsPath(["marketplace_super_admin"], "/pay-control/recovery")).toBe(false);
    expect(workspaceForOpsPath("/pay-control/recovery")).toBe("global");
  });
});

describe("PAY-UI-U11 screen behaviour", () => {
  it("mounts at /pay-control/recovery with preview banner and blocks money actions when parameters UNVALIDATED", async () => {
    const port = vi.fn(async (_req: ActionPortRequest) => ({ ok: true, code: "PROP-1" }));
    mountPage({ actionPort: port });
    expect(screen.getByTestId("preview-banner")).toBeTruthy();
    expect(screen.getByTestId("pay-recovery-admin").getAttribute("data-gate-state")).toBe("INACTIVE_UNVALIDATED");

      await userEvent.setup().click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabClaims") }));
      expect(screen.getByTestId("writeoff-clm-syn-0001")).toHaveProperty("disabled", true);
      expect(screen.getByTestId("writeoff-reason-clm-syn-0001").textContent).toBe(i18n.t("recoveryDesk.reasonGateInactive"));
      fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabHolds") }));
      expect(screen.getByTestId("release-hld-syn-0001")).toHaveProperty("disabled", true);

      fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabReconciliation") }));
      expect(screen.getByText(i18n.t("recoveryDesk.reconPendingBadge"))).toBeTruthy();

      fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabApprovals") }));
      // self-approval item blocked by self-approval rule; money write-off blocked by gate even with port wired
      expect(screen.getByTestId("approve-apr-syn-0003")).toHaveProperty("disabled", true);
      expect(screen.getByTestId("approve-reason-apr-syn-0003").textContent).toBe(i18n.t("recoveryDesk.reasonSelfApproval"));
      expect(screen.getByTestId("approve-apr-syn-0002")).toHaveProperty("disabled", true);
      expect(port).not.toHaveBeenCalled();
  });

  it("non-money review proposal uses confirm dialog, approval trail and injected port; never fakes success", async () => {
    const port = vi.fn(async (_req: ActionPortRequest) => ({ ok: true, code: "PROP-42" }));
    mountPage({ actionPort: port, actorId: "other-checker" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabClaims") }));
    const reviewBtn = screen.getByTestId("review-clm-syn-0001");
    expect(reviewBtn).toHaveProperty("disabled", false);
    await user.click(reviewBtn);
    expect(screen.getByTestId("proposal-preview")).toBeTruthy();
    expect(port).not.toHaveBeenCalled(); // nothing before confirm
    await user.click(screen.getByTestId("confirm-action"));
    await waitFor(() => expect(port).toHaveBeenCalledTimes(1));
    expect(port.mock.calls[0]![0]).toMatchObject({ actionCode: "CLAIM_REVIEW", subjectRef: "clm-syn-0001", actorId: "other-checker" });
    await waitFor(() => expect(screen.getByTestId("action-outcome").textContent).toContain("PROP-42"));
  });

  it("port rejection or failure never shows success and never leaks thrown error text", async () => {
    const badPort = vi.fn(async (_req: ActionPortRequest) => { throw new Error("SENSITIVE-INTERNAL-DETAIL"); });
    const first = mountPage({ actionPort: badPort });
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabClaims") }));
    await user.click(screen.getByTestId("review-clm-syn-0001"));
    await user.click(screen.getByTestId("confirm-action"));
    await waitFor(() => expect(screen.getByTestId("action-outcome").textContent).toContain("PORT_REJECTED"));
    expect(screen.getByTestId("action-outcome").textContent).not.toContain("SENSITIVE-INTERNAL-DETAIL");

    first.unmount();
    const failPort = vi.fn(async (_req: ActionPortRequest) => ({ ok: false, code: "REFUSED_GATE" }));
    mountPage({ actionPort: failPort });
    await user.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabClaims") }));
    await user.click(screen.getByTestId("review-clm-syn-0001"));
    await user.click(screen.getByTestId("confirm-action"));
    await waitFor(() => expect(screen.getByTestId("action-outcome").textContent).toContain("REFUSED_GATE"));
    expect(screen.getByTestId("action-outcome").textContent).not.toContain(i18n.t("recoveryDesk.actionSuccess"));
  });

  it("flag OFF hides new recovery actions and holds automation while audit remains readable", async () => {
    const port = vi.fn(async (_req: ActionPortRequest) => ({ ok: true, code: "X" }));
    mountPage({ flags: { recoveryEnabled: false, holdsEnabled: false }, actionPort: port });
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabClaims") }));
    expect(screen.getByText(i18n.t("recoveryDesk.flagOffRecovery"))).toBeTruthy();
    expect(screen.queryByTestId("writeoff-clm-syn-0001")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabHolds") }));
    expect(screen.getByTestId("release-hld-syn-0001")).toHaveProperty("disabled", true);

    fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabAudit") }));
    expect(screen.getByText("POLICY_DRAFT_CREATED")).toBeTruthy();
    expect(port).not.toHaveBeenCalled();
  });

  it("unvalidated parameters show no entered value instead of an invented default", async () => {
    mountPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabParameters") }));
    expect(screen.getAllByText(i18n.t("recoveryDesk.noValueSet")).length).toBeGreaterThanOrEqual(3);
  });
});

describe("PAY-UI-U11 four languages, RTL with LTR money and axe WCAG 2.2 AA", () => {
  const titles: Record<string, string> = {
    en: "Pay recovery and holds governance",
    ar: "حوكمة الاسترداد المالي والحجوزات",
    fr: "Gouvernance des recouvrements et des blocages",
    es: "Gobernanza de recuperación y retenciones",
  };

  for (const lang of ["en", "ar", "fr", "es"] as const) {
    it(`renders ${lang} strings from external files, correct dir, LTR money and zero axe violations`, async () => {
      await act(async () => { await i18n.changeLanguage(lang); });
      const { container } = mountPage();
      const root = container.querySelector('[data-testid="pay-recovery-admin"]')!;
      expect(root.getAttribute("dir")).toBe(lang === "ar" ? "rtl" : "ltr");
      expect(container.querySelector("h1")!.textContent).toBe(titles[lang]);
      expect(container.textContent).not.toContain("recoveryDesk.");
      for (const el of container.querySelectorAll('[data-testid="ltr-money"]')) expect(el.getAttribute("dir")).toBe("ltr");
      expect(await axeIds()).toEqual([]);
    });
  }

  it("axe clean in Arabic RTL with confirmation dialog open", async () => {
    await act(async () => { await i18n.changeLanguage("ar"); });
    mountPage({ actionPort: async () => ({ ok: true, code: "OK" }) });
    fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabClaims") }));
    fireEvent.click(screen.getByTestId("review-clm-syn-0001"));
    expect(screen.getByTestId("proposal-preview")).toBeTruthy();
    expect(await axeIds()).toEqual([]);
  });
});
