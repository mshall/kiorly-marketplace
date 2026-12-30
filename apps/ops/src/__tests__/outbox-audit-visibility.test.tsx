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
});
