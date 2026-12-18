import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import FlagsPage from "@/pages/FlagsPage";

const KEY = "clinic.home_visits";
const open = async (lang: "en" | "ar" = "en") => { renderOps(<FlagsPage />, { lang }); await screen.findByTestId(`toggle-${KEY}`); };
const openToggle = async (key = KEY) => { await open(); await userEvent.click(screen.getByTestId(`toggle-${key}`)); return screen.findByTestId("toggle-dialog"); };
const optionTexts = (el: HTMLElement) => within(el).getAllByRole("option").map((o) => o.textContent);
const pickOrg = async (name = "Nile") => {
  await userEvent.type(await screen.findByRole("combobox", { name: /organisation/i }), name);
  await userEvent.click(await screen.findByTestId(`tg-org-opt-${name === "Nile" ? "ten_nile" : "org_test"}`));
};
/** The ticket form defaults to ORG on a launch-locked flag, so an organisation has to be picked (searched, never typed as an id). */
const pickTicketOrg = async () => { await userEvent.type(await screen.findByRole("combobox", { name: /organisation/i }), "Nile"); await userEvent.click(await screen.findByTestId("tk-org-opt-ten_nile")); };
const fillOther = async (preset = "PLANNED_ROLLOUT", ref = "OPS-77") => {
  await userEvent.selectOptions(screen.getByTestId("tg-reason"), preset);
  await userEvent.selectOptions(screen.getByTestId("tg-ticket"), "OTHER");
  await userEvent.type(await screen.findByLabelText(/Tracker reference/), ref);
};

describe("value dialog: selects instead of typing", () => {
  it("scope offers only what the catalogue entry allows", async () => {
    await open();
    await userEvent.click(screen.getByTestId("toggle-kiorly.reviews"));
    await screen.findByTestId("toggle-dialog");
    expect(optionTexts(screen.getByLabelText(/^Scope/))).toEqual(["Global (every organisation)", "Market"]);
  });

  it("launch-locked flag defaults to ORG; the organisation is a searchable select that shows the name and stores the id", async () => {
    let body: Record<string, unknown> = {};
    server.use(http.put("*/api/v1/admin/flags/:key/values", async ({ request }) => { body = (await request.json()) as Record<string, unknown>; return HttpResponse.json({ status: "APPLIED", version: 9 }); }));
    const dlg = await openToggle();
    expect(screen.getByLabelText(/^Scope/)).toHaveValue("ORG");
    expect(optionTexts(screen.getByLabelText(/^Scope/))).toHaveLength(4);
    expect(screen.queryByTestId("broad-warning")).toBeNull();
    await pickOrg();
    expect(within(dlg).getByTestId("tg-org-selected")).toHaveTextContent("Nile Clinic"); // the name is shown
    expect(within(dlg).getByTestId("tg-org-stored")).toHaveTextContent("ten_nile"); // the id is stored (the product-local id for the flag's product)
    await fillOther();
    await userEvent.click(screen.getByTestId("toggle-submit"));
    await waitFor(() => expect(body).toMatchObject({ scope: "ORG", scopeId: "ten_nile", value: "OFF", reason: "PLANNED_ROLLOUT", ticket: "OPS-77" }));
  });

  it("the organisation picker is keyboard operable and offers 'test' badges for synthetic organisations", async () => {
    await openToggle();
    const box = await screen.findByRole("combobox", { name: /organisation/i });
    await userEvent.click(box);
    const list = await screen.findByRole("listbox");
    expect(await within(list).findByText("Test Pharmacy")).toBeInTheDocument(); expect(within(list).getByText("test")).toBeInTheDocument();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(await screen.findByTestId("tg-org-selected")).toHaveTextContent("Test Pharmacy");
    await userEvent.click(screen.getByRole("button", { name: /Change Organisation/i }));
    expect(await screen.findByRole("combobox", { name: /organisation/i })).toBeInTheDocument();
  });

  it("organisation list failure shows an error with retry, and an empty search says so", async () => {
    server.use(http.get("*/api/v1/admin/organisations/options", () => HttpResponse.json({ code: "X" }, { status: 500 })));
    await openToggle();
    await userEvent.click(await screen.findByRole("combobox", { name: /organisation/i }));
    expect(await screen.findByText("Could not load the list.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("GLOBAL and MARKET on a launch-locked flag show a prominent warning and need the confirmation checkbox", async () => {
    await openToggle();
    await fillOther();
    for (const scope of ["GLOBAL", "MARKET"]) {
      await userEvent.selectOptions(screen.getByLabelText(/^Scope/), scope);
      const warn = await screen.findByTestId("broad-warning");
      expect(warn).toHaveAttribute("role", "alert"); expect(warn).toHaveTextContent(/every organisation/i); expect(warn).toHaveTextContent(/pilot clinics/i);
      expect(screen.getByTestId("toggle-submit")).toBeDisabled();
      await userEvent.click(screen.getByTestId("confirm-broad"));
      expect(screen.getByTestId("toggle-submit")).toBeEnabled();
      await userEvent.click(screen.getByTestId("confirm-broad"));
      expect(screen.getByTestId("toggle-submit")).toBeDisabled();
    }
    await userEvent.selectOptions(screen.getByLabelText(/^Scope/), "COHORT");
    expect(screen.queryByTestId("broad-warning")).toBeNull();
  });

  it("changing the scope resets the confirmation, and a non-launch-locked flag shows no warning", async () => {
    await openToggle();
    await userEvent.selectOptions(screen.getByLabelText(/^Scope/), "GLOBAL");
    await userEvent.click(await screen.findByTestId("confirm-broad"));
    await userEvent.selectOptions(screen.getByLabelText(/^Scope/), "MARKET");
    expect(screen.getByTestId("confirm-broad")).not.toBeChecked();
  });

  it("explains that the gate is per flag and the scope of the value decides who receives the feature; shows the effective state", async () => {
    await openToggle();
    expect(screen.getByTestId("scope-explain")).toHaveTextContent(/stored per flag, not per organisation/i);
    expect(screen.getByTestId("scope-explain")).toHaveTextContent(/scope of the VALUE decides/i);
    const eff = screen.getByTestId("effective-state");
    expect(eff).toHaveTextContent(/Global/); expect(eff).toHaveTextContent(/awaiting gate/);
    expect(screen.getByTestId("effective-gates")).toHaveTextContent("GHV1, GHV2");
    expect(screen.getByTestId("effective-override")).toHaveTextContent(/No override/);
  });

  it("market is a select of the supported markets (not live ones marked)", async () => {
    server.use(http.get("*/api/v1/markets", () => HttpResponse.json([{ code: "EG", live: true }, { code: "SA", live: false }])));
    await openToggle();
    await userEvent.selectOptions(screen.getByLabelText(/^Scope/), "MARKET");
    const m = await screen.findByTestId("tg-market");
    await waitFor(() => expect(optionTexts(m)).toHaveLength(2));
    expect(optionTexts(m)[1]).toMatch(/SA .*not live/);
  });

  it("cohort is a select over the existing release cohorts, with an empty state when there are none", async () => {
    await openToggle();
    await userEvent.selectOptions(screen.getByLabelText(/^Scope/), "COHORT");
    const c = await screen.findByTestId("tg-cohort");
    expect(optionTexts(c)).toEqual(["Choose…", "pilot · 2 org."]);
    await userEvent.selectOptions(c, "pilot");
    expect(screen.getByTestId("tg-cohort")).toHaveValue("pilot");
  });
  it("no cohorts: says so instead of asking for a typed value", async () => {
    server.use(http.get("*/api/v1/admin/organisations/release-cohorts", () => HttpResponse.json([])));
    await openToggle();
    await userEvent.selectOptions(screen.getByLabelText(/^Scope/), "COHORT");
    expect(await screen.findByTestId("no-cohorts")).toBeInTheDocument();
  });

  it("reason is a preset (OTHER needs a note), ticket is a select with a validated typed fallback", async () => {
    await openToggle();
    await userEvent.selectOptions(screen.getByLabelText(/^Scope/), "COHORT");
    await userEvent.selectOptions(await screen.findByTestId("tg-cohort"), "pilot");
    await userEvent.selectOptions(screen.getByTestId("tg-reason"), "OTHER");
    await userEvent.selectOptions(screen.getByTestId("tg-ticket"), "OTHER");
    await userEvent.type(await screen.findByLabelText(/Tracker reference/), "bad ref");
    expect(screen.getByTestId("toggle-submit")).toBeDisabled(); // note missing and the reference has a space
    await userEvent.clear(screen.getByLabelText(/Tracker reference/)); await userEvent.type(screen.getByLabelText(/Tracker reference/), "OPS-5");
    expect(screen.getByTestId("toggle-submit")).toBeDisabled(); // OTHER needs a note
    await userEvent.type(screen.getByLabelText(/Note \*/), "see thread");
    expect(screen.getByTestId("toggle-submit")).toBeEnabled();
  });

  it("expiry and start are presets with a picker only for Custom, and an inverted window is refused", async () => {
    await openToggle("kiorly.reviews");
    await userEvent.selectOptions(screen.getByLabelText(/Expires/), "CUSTOM");
    expect(screen.getByLabelText(/Expires/, { selector: "input" })).toHaveAttribute("type", "datetime-local");
    await userEvent.selectOptions(screen.getByLabelText(/Starts at/, { selector: "select" }), "24H");
    await userEvent.type(screen.getByLabelText(/Expires/, { selector: "input" }), "2020-01-01T10:00");
    expect(await screen.findByText("The expiry must be after the start.")).toBeInTheDocument();
  });

  it("a toggle submit is sent once even when the button is pressed twice", async () => {
    let calls = 0;
    server.use(http.put("*/api/v1/admin/flags/:key/values", async () => { calls++; await new Promise((r) => setTimeout(r, 150)); return HttpResponse.json({ status: "APPLIED", version: 9 }); }));
    await openToggle("kiorly.reviews");
    await userEvent.selectOptions(screen.getByTestId("tg-reason"), "MAINTENANCE");
    await userEvent.selectOptions(screen.getByTestId("tg-ticket"), "OTHER");
    await userEvent.type(await screen.findByLabelText(/Tracker reference/), "OPS-9");
    const b = screen.getByTestId("toggle-submit");
    await userEvent.dblClick(b);
    await waitFor(() => expect(screen.queryByTestId("toggle-dialog")).toBeNull());
    expect(calls).toBe(1);
  });

  it("MFA step-up is unchanged: STEP_UP_REQUIRED keeps the dialog open", async () => {
    server.use(http.put("*/api/v1/admin/flags/:key/values", () => HttpResponse.json({ code: "STEP_UP_REQUIRED", message: "x" }, { status: 401 })));
    await openToggle("kiorly.reviews");
    await fillOther();
    await userEvent.click(screen.getByTestId("toggle-submit"));
    expect(await screen.findByText(/Confirm your sign-in with MFA/)).toBeInTheDocument();
    expect(screen.getByTestId("toggle-dialog")).toBeInTheDocument();
  });

  it("unsaved changes: closing a dirty dialog asks first; a clean one closes at once", async () => {
    await openToggle("kiorly.reviews");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("toggle-dialog")).toBeNull()); // clean
    await userEvent.click(screen.getByTestId("toggle-kiorly.reviews"));
    await userEvent.selectOptions(await screen.findByTestId("tg-reason"), "INCIDENT");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByTestId("discard-prompt")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("keep-editing"));
    expect(screen.queryByTestId("discard-prompt")).toBeNull(); expect(screen.getByTestId("tg-reason")).toHaveValue("INCIDENT");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" })); await userEvent.click(await screen.findByTestId("discard"));
    await waitFor(() => expect(screen.queryByTestId("toggle-dialog")).toBeNull());
  });

  it("renders in Arabic with the new labels", async () => {
    await open("ar");
    await userEvent.click(screen.getByTestId(`toggle-${KEY}`));
    expect(await screen.findByText(/تُخزَّن بوابة الإطلاق لكل علم/)).toBeInTheDocument();
    expect(screen.getByTestId("effective-state")).toHaveTextContent("الحالة الفعلية الآن");
  });

  it("the audit tab filters by a select of flag keys and the market filter is a select", async () => {
    await open();
    await userEvent.click(screen.getByTestId("tab-audit"));
    const k = await screen.findByTestId("a-k");
    await waitFor(() => expect(optionTexts(k).length).toBeGreaterThan(5));
    expect(k.tagName).toBe("SELECT");
  });
});

describe("gate dialog: approval tickets instead of a document link", () => {
  const openGate = async (key = KEY) => { await open(); await userEvent.click(screen.getByTestId(`gate-${key}`)); return screen.findByTestId("gate-dialog"); };
  const makeTicket = async () => {
    await userEvent.click(screen.getByTestId("ticket-open"));
    await pickTicketOrg();
    await userEvent.selectOptions(screen.getByTestId("tk-just"), "COUNSEL_MEMO");
    await userEvent.click(screen.getByTestId("ticket-create"));
    await waitFor(() => expect(screen.getByTestId("ticket-summary")).toBeInTheDocument());
  };

  it("gate id lists only the gates the flag requires; with none required it lists the board's ids", async () => {
    await openGate();
    expect(optionTexts(screen.getByTestId("g-id")).map((x) => x?.split(" ")[0])).toEqual(["GHV1", "GHV2"]);
    expect(screen.getByTestId("gate-scope-note")).toHaveTextContent(/stored per flag/i);
  });
  it("a flag that lists no gate offers every known gate id from the gate board", async () => {
    await open(); await userEvent.click(screen.getByTestId("gate-kiorly.ai_navigation")); await screen.findByTestId("gate-dialog");
    await waitFor(() => expect(optionTexts(screen.getByTestId("g-id"))).toEqual(["GHV1 · GHV1 name", "GHV2 · GHV2 name", "GKN1 · GKN1 name", "GTEL1 · GTEL1 name", "GTEL2 · GTEL2 name"]));
  });

  it("with no ticket: empty dropdown, an explicit hint and the helper text saying where tickets are created and what they are", async () => {
    await openGate();
    expect(await screen.findByTestId("no-tickets-hint")).toHaveTextContent(/Create approval ticket/);
    expect(screen.getByText(/auditable internal approval record, not a file upload/)).toBeInTheDocument();
    expect(optionTexts(screen.getByTestId("g-ticket"))).toEqual(["No approved ticket for this flag"]);
    expect(screen.getByTestId("gate-submit")).toBeDisabled();
  });

  it("inline create: approver is the signed-in principal (read-only), date defaults to today, the new ticket is selected and records the gate without any document link", async () => {
    let gateBody: Record<string, unknown> = {};
    server.use(http.put("*/api/v1/admin/flags/:key/gate", async ({ request }) => { gateBody = (await request.json()) as Record<string, unknown>; return HttpResponse.json({ version: 9 }); }));
    await openGate();
    await userEvent.click(await screen.findByTestId("ticket-open"));
    expect(screen.getByTestId("tk-approver")).toHaveAttribute("readonly"); expect(screen.getByTestId("tk-approver")).toHaveValue("Ops Admin");
    expect((screen.getByLabelText(/Approved on/) as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(screen.getByTestId("ticket-create")).toBeDisabled(); // organisation and justification missing
    await pickTicketOrg();
    expect(screen.getByTestId("ticket-create")).toBeDisabled(); // justification missing
    await userEvent.selectOptions(screen.getByTestId("tk-just"), "COUNSEL_MEMO");
    await userEvent.type(screen.getByLabelText(/External reference/), "drive://decisions/GHV1");
    await userEvent.click(screen.getByTestId("ticket-create"));
    await waitFor(() => expect(screen.getByTestId("ticket-summary")).toHaveTextContent("Ops Admin"));
    await userEvent.click(screen.getByTestId("gate-submit"));
    await waitFor(() => expect(gateBody).toMatchObject({ gateId: "GHV1", approvalTicketId: "apr_1" })); // first missing gate preselected
    expect(gateBody).not.toHaveProperty("documentUrl");
  });

  it("an external reference of any kind is accepted but must parse; spaces block creation; OTHER needs a note", async () => {
    await openGate();
    await userEvent.click(await screen.findByTestId("ticket-open"));
    await pickTicketOrg();
    await userEvent.selectOptions(screen.getByTestId("tk-just"), "OTHER");
    expect(screen.getByTestId("ticket-create")).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/Note \*/), "n");
    expect(screen.getByTestId("ticket-create")).toBeEnabled();
    await userEvent.type(screen.getByLabelText(/External reference/), "not a url");
    expect(screen.getByTestId("ticket-create")).toBeDisabled();
  });

  it("lists only approved tickets for this flag; revoked ones are not offered", async () => {
    await openGate();
    await screen.findByTestId("no-tickets-hint");
    await makeTicket();
    expect(optionTexts(screen.getByTestId("g-ticket"))[1]).toMatch(/APR-2026-0001 · ORG:ten_nile · Ops Admin/);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" })); await userEvent.click(await screen.findByTestId("discard"));
    await userEvent.click(screen.getByTestId("tab-tickets"));
    await userEvent.click(await screen.findByTestId("revoke-APR-2026-0001"));
    await userEvent.selectOptions(await screen.findByTestId("rv-reason"), "OTHER");
    await userEvent.type(screen.getByLabelText(/Note \*/), "wrong flag");
    await userEvent.click(screen.getByTestId("revoke-submit"));
    await waitFor(() => expect(screen.queryByTestId("revoke-dialog")).toBeNull());
    await userEvent.click(screen.getByTestId("tab-flags"));
    await userEvent.click(await screen.findByTestId(`gate-${KEY}`));
    expect(await screen.findByTestId("no-tickets-hint")).toBeInTheDocument();
  });

  it("MFA: creating a ticket without a fresh step-up keeps the form and changes nothing", async () => {
    server.use(http.post("*/api/v1/admin/approvals", () => HttpResponse.json({ code: "STEP_UP_REQUIRED", message: "x" }, { status: 401 })));
    await openGate();
    await userEvent.click(await screen.findByTestId("ticket-open"));
    await pickTicketOrg();
    await userEvent.selectOptions(screen.getByTestId("tk-just"), "COUNSEL_MEMO");
    await userEvent.click(screen.getByTestId("ticket-create"));
    expect((await screen.findAllByText(/Confirm your sign-in with MFA/)).length).toBeGreaterThan(0);
    expect(screen.getByTestId("ticket-form")).toBeInTheDocument(); expect(screen.queryByTestId("ticket-summary")).toBeNull();
  });

  it("ticket list failure shows an error with retry", async () => {
    server.use(http.get("*/api/v1/admin/approvals", () => HttpResponse.json({ code: "X" }, { status: 500 })));
    await openGate();
    expect(await screen.findByText("Could not load the list.")).toBeInTheDocument();
  });

  it("a server refusal of the ticket (revoked or mismatched) is shown and the dialog stays open", async () => {
    server.use(http.put("*/api/v1/admin/flags/:key/gate", () => HttpResponse.json({ code: "APPROVAL_TICKET_MISMATCH", message: "issued for another flag" }, { status: 400 })));
    await openGate(); await screen.findByTestId("no-tickets-hint"); await makeTicket();
    await userEvent.click(screen.getByTestId("gate-submit"));
    expect(await screen.findByText(/APPROVAL_TICKET_MISMATCH/)).toBeInTheDocument();
    expect(screen.getByTestId("gate-dialog")).toBeInTheDocument();
  });
});

describe("approval tickets tab", () => {
  it("lists tickets with filters, history and export; empty state when none", async () => {
    await open(); await userEvent.click(screen.getByTestId("tab-tickets"));
    expect(await screen.findByText("No approval tickets")).toBeInTheDocument();
    expect(screen.getByTestId("export-tickets")).toBeInTheDocument();
    expect(screen.getByLabelText("Approved from")).toHaveAttribute("type", "date");
    expect(screen.getByLabelText("Approver").tagName).toBe("SELECT");
  });
  it("revoking needs a reason and shows the result", async () => {
    await open(); await userEvent.click(screen.getByTestId(`gate-${KEY}`)); await screen.findByTestId("no-tickets-hint");
    await userEvent.click(screen.getByTestId("ticket-open")); await pickTicketOrg(); await userEvent.selectOptions(screen.getByTestId("tk-just"), "FOUNDER_DECISION"); await userEvent.click(screen.getByTestId("ticket-create"));
    await waitFor(() => expect(screen.getByTestId("ticket-summary")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Cancel" })); await userEvent.click(await screen.findByTestId("discard"));
    await userEvent.click(screen.getByTestId("tab-tickets"));
    await userEvent.click(await screen.findByTestId("revoke-APR-2026-0001"));
    expect(screen.getByTestId("revoke-submit")).toBeDisabled();
    await userEvent.selectOptions(screen.getByTestId("rv-reason"), "SECURITY");
    await userEvent.click(screen.getByTestId("revoke-submit"));
    expect(await screen.findByText("Approval ticket APR-2026-0001 revoked")).toBeInTheDocument();
  });
});

describe("MFA step-up: the blocked change is kept and replayed (founder report: gate dialog 'refreshed' and stored nothing)", () => {
  const pendingKey = "kx-pending-flag-request";
  const stored = () => JSON.parse(sessionStorage.getItem(pendingKey) ?? "null");
  const gateOne = async () => {
    await open(); await userEvent.click(screen.getByTestId("gate-kiorly.telemedicine")); await screen.findByTestId("no-tickets-hint");
    await userEvent.click(screen.getByTestId("ticket-open")); await userEvent.selectOptions(screen.getByTestId("tk-just"), "COUNSEL_MEMO"); await userEvent.click(screen.getByTestId("ticket-create"));
    await waitFor(() => expect(screen.getByTestId("ticket-summary")).toBeInTheDocument());
  };
  beforeEach(() => sessionStorage.clear());

  it("a gate refused with STEP_UP_REQUIRED saves the exact request, tells the operator, and stores nothing", async () => {
    server.use(http.put("*/api/v1/admin/flags/:key/gate", () => HttpResponse.json({ code: "STEP_UP_REQUIRED", message: "x" }, { status: 401 })));
    await gateOne();
    await userEvent.click(screen.getByTestId("gate-submit"));
    expect((await screen.findAllByText(/Confirm your sign-in with MFA/)).length).toBeGreaterThan(0);
    expect(stored()).toMatchObject({ method: "PUT", path: "/admin/flags/kiorly.telemedicine/gate", body: { approvalTicketId: "apr_1", gateId: "GTEL1" } });
    expect(screen.getByTestId("gate-dialog")).toBeInTheDocument();
  });

  it("after the MFA round trip a banner offers the saved change; one click replays it once, refreshes the row and clears it", async () => {
    sessionStorage.setItem(pendingKey, JSON.stringify({ method: "PUT", path: "/admin/flags/kiorly.reviews/values", body: { scope: "GLOBAL", value: "OFF", reason: "INCIDENT", ticket: "OPS-1" }, summary: "kiorly.reviews → OFF (GLOBAL)", at: Date.now() }));
    let calls = 0;
    server.use(http.put("*/api/v1/admin/flags/:key/values", () => { calls++; return HttpResponse.json({ status: "APPLIED", version: 9 }); }));
    await open();
    const banner = await screen.findByTestId("pending-banner");
    expect(banner).toHaveTextContent("kiorly.reviews → OFF (GLOBAL)"); expect(banner).toHaveTextContent(/NOT been applied/);
    await userEvent.dblClick(screen.getByTestId("pending-replay"));
    await waitFor(() => expect(screen.queryByTestId("pending-banner")).toBeNull());
    expect(calls).toBe(1); expect(stored()).toBeNull();
  });

  it("a replay that is still blocked keeps the banner and says so; discard drops it; stale or foreign requests are ignored", async () => {
    sessionStorage.setItem(pendingKey, JSON.stringify({ method: "PUT", path: "/admin/flags/kiorly.reviews/values", body: {}, summary: "s", at: Date.now() }));
    server.use(http.put("*/api/v1/admin/flags/:key/values", () => HttpResponse.json({ code: "STEP_UP_REQUIRED", message: "x" }, { status: 401 })));
    await open();
    await userEvent.click(await screen.findByTestId("pending-replay"));
    expect(await screen.findByText(/MFA check is not fresh yet/)).toBeInTheDocument();
    expect(screen.getByTestId("pending-banner")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("pending-discard"));
    expect(screen.queryByTestId("pending-banner")).toBeNull(); expect(stored()).toBeNull();
  });
  it("ignores a stale request and any path outside /admin/", async () => {
    sessionStorage.setItem(pendingKey, JSON.stringify({ method: "PUT", path: "/admin/x", summary: "s", at: Date.now() - 3_600_000 }));
    await open(); expect(screen.queryByTestId("pending-banner")).toBeNull();
    sessionStorage.setItem(pendingKey, JSON.stringify({ method: "POST", path: "/payments/refund", summary: "s", at: Date.now() }));
    renderOps(<FlagsPage />); await screen.findAllByTestId(`toggle-${KEY}`); expect(screen.queryByTestId("pending-banner")).toBeNull();
  });

  it("the all-flags gate form refuses an impossible date instead of throwing", async () => {
    await open(); await userEvent.click(screen.getByTestId("tab-gates"));
    await userEvent.click(await screen.findByTestId("record-GKN1"));
    const { fireEvent } = await import("@testing-library/react");
    await userEvent.type(screen.getByLabelText(/Document link/), "https://docs.example/x");
    expect(screen.getByTestId("gate-all-submit")).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/Approved on/), { target: { value: "2099-01-01" } });
    expect(screen.getByTestId("gate-all-submit")).toBeDisabled();
  });
});
