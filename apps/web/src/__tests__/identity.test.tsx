import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import IdentityPage from "@/features/identity/IdentityPage";
import IdentityOpsPage from "@/features/identity/IdentityOpsPage";

const flags = http.get("*/api/v1/flags/effective", () => HttpResponse.json({ flags: { "kiorly.identity_relationships": { enabled: true } } }));
const me = http.get("*/api/v1/identity/me", () => HttpResponse.json({ accountSub: "sub_me", notices: [], claims: [], toConfirm: [] }));
const rel = { id: "r1", type: "MEMBER_OF", sourceKind: "ACCOUNT", sourceId: "sub_me", targetKind: "ORGANIZATION", targetId: "o1", source: null, target: { nameEn: "Synthetic Clinic", nameAr: "عيادة" }, permissions: ["SCHEDULE"], status: "PENDING_COUNTERPARTY", effectiveStatus: "PENDING_COUNTERPARTY", version: 1, validTo: null, mayDecide: true };

describe("identity screens", () => {
  it("accepts a pending invitation with the version that was read", async () => {
    const sent: unknown[] = [];
    server.use(flags, me, http.get("*/api/v1/identity/relationships", () => HttpResponse.json([rel])),
      http.post("*/api/v1/identity/relationships/r1/decision", async ({ request }) => { sent.push(await request.json()); return HttpResponse.json({}, { status: 201 }); }));
    renderApp(<IdentityPage />, { lang: "en" });
    expect(await screen.findByText(/Member of:.*Synthetic Clinic/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(sent).toEqual([{ decision: "APPROVE", version: 1 }]));
  });

  it("shows the operations queue in Arabic and explains a refusal", async () => {
    server.use(flags, http.get("*/api/v1/identity/ops/queue", () => HttpResponse.json({ relationships: [{ ...rel, status: "UNDER_VERIFICATION" }], credentials: [], claims: [], disputes: [], reviewItems: [] })),
      http.get("*/api/v1/identity/ops/unmapped-memberships", () => HttpResponse.json({ memberships: [] })),
      http.post("*/api/v1/identity/relationships/r1/decision", () => HttpResponse.json({ code: "MAKER_CHECKER_SAME_PRINCIPAL", message: "x" }, { status: 403 })));
    renderApp(<IdentityOpsPage />, { lang: "ar" });
    await userEvent.click(await screen.findByRole("button", { name: "موافقة" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("يجب أن يقوم بذلك شخص آخر.");
  });
});
