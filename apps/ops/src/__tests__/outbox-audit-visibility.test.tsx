import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import { OutboxPage } from "@/pages/SimplePages";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

describe("Q-715 audit durability visibility in the ops outbox console", () => {
  it("shows outstanding quarantined audit events, their recovery plan and why the audit day seal is refused", async () => {
    renderOps(<OutboxPage />);
    const section = await screen.findByTestId("audit-visibility");
    expect(await screen.findByTestId("recovery-plan-obq1")).toHaveTextContent("REPLAY / QUARANTINE_REVIEW");
    expect(screen.getByTestId("recovery-plan-obq3")).toHaveTextContent("QUARANTINE_REVIEW");
    // the quarantined audit rows are visible; only a row whose plan allows REPLAY offers the action
    expect(within(section).getAllByText("QUARANTINED").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId("recovery-replay-obq1")).toBeInTheDocument();
    expect(screen.queryByTestId("recovery-replay-obq3")).toBeNull();
    // local age alert + whole-chain age alert
    expect(screen.getByTestId("audit-age-level")).toHaveTextContent("WARN");
    expect(screen.getByTestId("audit-age-level")).toHaveClass("text-warning");
    expect(screen.getByTestId("audit-age-reasons")).toHaveTextContent("QUARANTINED_OUTSTANDING");
    expect(await screen.findByTestId("audit-owner-age")).toHaveTextContent("kiorly");
    // seal refusal visibility: PENDING_DRAIN with pending/dead/oldest
    expect(await screen.findByTestId("audit-seal-state")).toHaveTextContent("PENDING_DRAIN");
    expect(screen.getByTestId("audit-seal-drain")).toHaveTextContent("pending 2");
    expect(screen.getByTestId("audit-seal-drain")).toHaveTextContent("dead/quarantined 3");
    await userEvent.click(screen.getByTestId("audit-seal"));
    await waitFor(() => expect(screen.getByTestId("audit-seal-outcome")).toHaveTextContent("PENDING_DRAIN"));
    expect(screen.getByTestId("audit-seal-outcome")).toHaveTextContent("pending 2");
  });

  it("filters the outbox list by QUARANTINED and replays a quarantined row", async () => {
    const replayed: string[] = [];
    server.use(
      http.get("/api/v1/admin/outbox", ({ request }) => {
        const status = new URL(request.url).searchParams.get("status");
        const items = status === "QUARANTINED"
          ? [{ id: "obq9", type: "xdb.audit.recorded.v1", aggregateType: "OutboxEvent", aggregateId: "agg-quarter", target: "ALL", status: "QUARANTINED", attempts: 8, lastError: null, createdAt: ago(20) }]
          : [{ id: "ob1", type: "APPOINTMENT_CONFIRMED", aggregateType: "Booking", aggregateId: "bk_demo", target: "KIORLY", status: "DEAD", attempts: 8, lastError: "502 from upstream", createdAt: ago(240) }];
        return HttpResponse.json({ stats: { pending: 0, failed: 0, dead: 3, lagMs: 4000, lagAlert: false }, items });
      }),
      http.post("/api/v1/admin/outbox/:id/replay", ({ params }) => { replayed.push(String(params.id)); return HttpResponse.json({ ok: true }); }),
    );
    renderOps(<OutboxPage />);
    expect(await screen.findByText("bk_demo")).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Status"), "QUARANTINED");
    expect(await screen.findByText("agg-quarter")).toBeInTheDocument();
    expect(screen.queryByText("bk_demo")).toBeNull();
    await userEvent.click(screen.getByTestId("replay"));
    await waitFor(() => expect(replayed).toEqual(["obq9"]));
  });

  it("shows a DRAIN_UNAVAILABLE seal refusal with the unavailable producers", async () => {
    server.use(http.post("/api/v1/admin/audit-integrity/seal", () => HttpResponse.json({ sealed: false, seq: 4, reason: "DRAIN_UNAVAILABLE", unavailableProducers: ["comms", "clinic"] })));
    renderOps(<OutboxPage />);
    await userEvent.click(await screen.findByTestId("audit-seal"));
    await waitFor(() => expect(screen.getByTestId("audit-seal-outcome")).toHaveTextContent("DRAIN_UNAVAILABLE"));
    expect(screen.getByTestId("audit-seal-outcome")).toHaveTextContent("comms, clinic");
  });

  it("shows a successful seal with its sequence number", async () => {
    server.use(http.post("/api/v1/admin/audit-integrity/seal", () => HttpResponse.json({ sealed: true, seq: 7, rows: 12, chain: "kiorly" })));
    renderOps(<OutboxPage />);
    await userEvent.click(await screen.findByTestId("audit-seal"));
    await waitFor(() => expect(screen.getByTestId("audit-seal-outcome")).toHaveTextContent("Audit day sealed (seq 7)"));
  });

  it("hides the audit day seal control and disables replay for a non-super_admin role", async () => {
    renderOps(<OutboxPage />, { roles: ["ops_admin"] });
    // the seal panel is visible (so the absence below is a role decision, not missing data)...
    expect(await screen.findByTestId("audit-seal-panel")).toBeInTheDocument();
    expect(await screen.findByTestId("audit-seal-state")).toHaveTextContent("PENDING_DRAIN");
    // ...but the super_admin-only seal control is not rendered at all.
    expect(screen.queryByTestId("audit-seal")).toBeNull();
    // Replay affordances stay visible but disabled for the same non-super_admin user.
    expect(await screen.findByTestId("recovery-replay-obq1")).toBeDisabled();
    expect(screen.getByTestId("replay")).toBeDisabled();
  });

  it("tones a CRITICAL audit age alert as destructive on both the local and owner-chain alerts", async () => {
    server.use(
      http.get("/api/v1/admin/outbox/audit-recovery", () => HttpResponse.json({
        scope: "local-outbox", generatedAt: ago(0),
        ageAlert: { scope: "local-outbox", level: "CRITICAL", oldestAgeMs: 3_700_000, reasons: ["OLDEST_AGE_CRITICAL"], thresholds: { warnMs: 300_000, criticalMs: 3_600_000 }, state: { pending: 2, dead: 3, oldest: ago(60) }, checkedAt: ago(0) },
        items: [], summary: { total: 0, operatorRequired: 0, replayable: 0, reviewOnly: 0 },
      })),
      http.get("/api/v1/admin/audit-integrity/age-alert", () => HttpResponse.json({
        scope: "owner-chain", chain: "kiorly", level: "CRITICAL", oldestAgeMs: 3_700_000, reasons: ["OLDEST_AGE_CRITICAL"], thresholds: { warnMs: 300_000, criticalMs: 3_600_000 }, drain: { pending: 2, dead: 3, oldest: ago(60) }, unavailableProducers: [], checkedAt: ago(0),
      })),
    );
    renderOps(<OutboxPage />);
    const local = await screen.findByTestId("audit-age-level");
    expect(local).toHaveTextContent("CRITICAL");
    expect(local).toHaveClass("text-destructive");
    expect(local).not.toHaveClass("text-warning");
    const owner = await screen.findByTestId("audit-owner-age");
    const ownerBadge = within(owner).getByText("CRITICAL");
    expect(ownerBadge).toHaveClass("text-destructive");
    expect(ownerBadge).not.toHaveClass("text-warning");
  });

  it("offers main outbox replay only for rows whose recovery plan allows REPLAY", async () => {
    const replayed: string[] = [];
    server.use(
      http.get("/api/v1/admin/outbox", () => HttpResponse.json({
        stats: { pending: 0, failed: 0, dead: 1, lagMs: 4000, lagAlert: false },
        items: [
          { id: "obq1", type: "xdb.audit.recorded.v1", aggregateType: "OutboxEvent", aggregateId: "agg-replayable", target: "ALL", status: "QUARANTINED", attempts: 8, lastError: null, createdAt: ago(15) },
          { id: "obq3", type: "xdb.audit.recorded.v1", aggregateType: "OutboxEvent", aggregateId: "agg-review-only", target: "ALL", status: "QUARANTINED", attempts: 3, lastError: null, createdAt: ago(5) },
          { id: "ob1", type: "APPOINTMENT_CONFIRMED", aggregateType: "Booking", aggregateId: "bk_demo", target: "KIORLY", status: "DEAD", attempts: 8, lastError: "502 from upstream", createdAt: ago(240) },
        ],
      })),
      http.post("/api/v1/admin/outbox/:id/replay", ({ params }) => { replayed.push(String(params.id)); return HttpResponse.json({ ok: true }); }),
    );
    renderOps(<OutboxPage />);
    await screen.findByText("agg-review-only");
    await screen.findByTestId("recovery-plan-obq3"); // recovery plans loaded: the row plan is known
    const rowFor = (aggregateId: string) => screen.getByText(aggregateId).closest("tr") as HTMLElement;
    // obq3 is QUARANTINED but its plan is QUARANTINE_REVIEW only: the main table must not offer replay.
    await waitFor(() => expect(within(rowFor("agg-review-only")).queryByTestId("replay")).toBeNull());
    // obq1 has a REPLAY-capable plan, and a non-audit DEAD row has no plan at all: both keep the action.
    expect(within(rowFor("agg-replayable")).getByTestId("replay")).toBeEnabled();
    expect(within(rowFor("bk_demo")).getByTestId("replay")).toBeEnabled();
    await userEvent.click(within(rowFor("agg-replayable")).getByTestId("replay"));
    await waitFor(() => expect(replayed).toEqual(["obq1"]));
    await userEvent.click(within(rowFor("bk_demo")).getByTestId("replay"));
    await waitFor(() => expect(replayed).toEqual(["obq1", "ob1"]));
  });
});
