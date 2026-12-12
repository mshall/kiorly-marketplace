import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import AvailabilityPage from "@/pages/AvailabilityPage";

const B = "/api/v1/admin/availability/EG";
const v = (o: object) => ({ id: "v", version: 1, mode: "PUBLIC_PRELAUNCH", paused: false, status: "DRAFT", effectiveFrom: null, note: "keep closed", rollbackOf: null, emergency: false, createdBy: "a", approvedBy: null, createdAt: "2027-01-01T00:00:00Z", ...o });
const readiness = (o: object = {}) => ({ market: "EG", decision: { state: "PRELAUNCH", bookingOpen: false, showProviderCount: false, publicNotice: "prelaunch", cta: "NOTIFY", label: null, indexable: true, reasons: ["MODE_PUBLIC_PRELAUNCH"] }, inForce: null, upcoming: null, history: [v({})], asOf: "x", ...o });

describe("availability console (Depth 04)", () => {
  it("shows the one decision with reasons, the version history, and sends a reason with every change", async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    server.use(http.get(B, () => HttpResponse.json(readiness())), http.get(`${B}/interest`, () => HttpResponse.json([{ service: "doctors", district: null, kind: "LAUNCH", waiting: 3 }])),
      http.post(`${B}/*`, async ({ request }) => { calls.push({ path: new URL(request.url).pathname, body: await request.json() }); return HttpResponse.json({}, { status: 201 }); }));
    renderOps(<AvailabilityPage />);
    expect(await screen.findByTestId("av-decision")).toHaveTextContent(/PRELAUNCH/);
    expect(screen.getByTestId("av-decision")).toHaveTextContent(/MODE_PUBLIC_PRELAUNCH/);
    expect(screen.getByTestId("av-waiting")).toHaveTextContent(/doctors.*3/);
    const pause = screen.getByTestId("av-pause"); expect(pause).toBeDisabled(); // no change without a reason
    await userEvent.type(screen.getByLabelText(/Reason/i), "incident in the payment provider");
    await userEvent.click(pause);
    await waitFor(() => expect(calls[0]).toMatchObject({ path: `${B}/pause`, body: { note: "incident in the payment provider" } }));
    await userEvent.click(screen.getByTestId("av-approve-1"));
    await waitFor(() => expect(calls[1]).toMatchObject({ path: `${B}/versions/1/decision`, body: { approve: true } }));
  });

  it("the launch notice is dry-run first, marked PROPOSED, and cannot be sent while booking is closed", async () => {
    server.use(http.get(B, () => HttpResponse.json(readiness())), http.get(`${B}/interest`, () => HttpResponse.json([])),
      http.post(`${B}/launch-notices`, () => HttpResponse.json({ dryRun: true, wouldSend: 2, messageClass: "TRANSACTIONAL", wording: "PROPOSED" })));
    renderOps(<AvailabilityPage />);
    await screen.findByTestId("av-decision");
    expect(screen.getByTestId("av-notice-send")).toBeDisabled();
    await userEvent.click(screen.getByTestId("av-notice-dry"));
    expect(await screen.findByTestId("av-notice-result")).toHaveTextContent(/2.*PROPOSED/i);
  });
});
