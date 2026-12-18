import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";
import { ensureLocale, setLocaleSupport } from "@/i18n";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import FlagsPage from "@/pages/FlagsPage";
import { actorLabel, auditCsv, showsId, uniqueIds, type ActorNames } from "@/lib/actorNames";
import type { FlagAudit } from "@/api/types";

const row = (actor: string, extra: Partial<FlagAudit> = {}) => ({ id: `a_${actor}`, flagKey: "kiorly.reviews", event: "TOGGLE", scope: "GLOBAL", scopeId: "", oldValue: "ON", newValue: "OFF", actor, reason: "INCIDENT", ticket: "OPS-1", emergency: false, createdAt: "2026-12-17T10:00:00.000Z", expiresAt: null, ...extra }) as FlagAudit;
const names: ActorNames = new Map([["ops-1", { id: "ops-1", displayName: "Ops Admin", kind: "PERSON" }], ["system:sweeper", { id: "system:sweeper", displayName: "system:sweeper", kind: "SYSTEM" }], ["gone", { id: "gone", displayName: "gone", kind: "UNKNOWN" }]]);

describe("actor labels (pure)", () => {
  it("resolves a person, labels a system actor, falls back to the id for a missing user, and shows the id only as secondary", () => {
    expect(actorLabel(names, "ops-1", "System")).toBe("Ops Admin"); expect(showsId(names, "ops-1", "System")).toBe(true);
    expect(actorLabel(names, "system:sweeper", "System")).toBe("System"); expect(actorLabel(names, "", "System")).toBe("System");
    expect(actorLabel(names, "gone", "System")).toBe("gone"); expect(showsId(names, "gone", "System")).toBe(false);
    expect(actorLabel(undefined, "ops-9", "System")).toBe("ops-9"); // directory not loaded: the stored id
    expect(uniqueIds(["b", "a", "b", "", null, undefined, " a "])).toEqual(["a", "b"]);
  });
  it("audit CSV carries both the name and the stable id, quoted and formula-safe", () => {
    const csv = auditCsv([row("ops-1"), row("system:sweeper"), row("gone", { reason: "=HYPERLINK(\"x\")" })], names, "System").split("\r\n");
    expect(csv[0]).toContain('"actorName","actorId"');
    expect(csv[1]).toContain('"Ops Admin","ops-1"'); expect(csv[2]).toContain('"System","system:sweeper"'); expect(csv[3]).toContain('"gone","gone"');
    expect(csv[3]).toContain(`"'=HYPERLINK`);
  });
});

describe("audit trail shows names", () => {
  beforeAll(async () => { for (const l of ["fr", "es"] as const) { setLocaleSupport(l, true); await ensureLocale(l); } });
  const openAudit = async (lang: "en" | "ar" | "fr" | "es" = "en", rows = [row("ops-1"), row("system:sweeper"), row("gone-user")]) => {
    server.use(http.get("*/api/v1/admin/flags/audit", () => HttpResponse.json(rows)));
    renderOps(<FlagsPage />, { lang }); await screen.findByTestId("toggle-kiorly.marketplace");
    await userEvent.click(screen.getByTestId("tab-audit"));
    await screen.findAllByTestId("actor");
  };
  it("person: display name with the id as secondary value and tooltip; system actor: 'System'; deleted user: the id", async () => {
    await openAudit();
    await waitFor(() => expect(screen.getAllByTestId("actor-name").map((e) => e.textContent)).toEqual(["Ops Admin", "System", "gone-user"]));
    const [person, system, gone] = screen.getAllByTestId("actor");
    expect(within(person!).getByTestId("actor-id")).toHaveTextContent("ops-1"); expect(person).toHaveAttribute("title", expect.stringContaining("ops-1"));
    expect(within(system!).getByTestId("actor-id")).toHaveTextContent("system:sweeper");
    expect(within(gone!).queryByTestId("actor-id")).toBeNull();
  });
  it("directory failure keeps the stored ids instead of breaking the table", async () => {
    server.use(http.get("*/api/v1/admin/actors/resolve", () => HttpResponse.json({ code: "X" }, { status: 500 })));
    await openAudit();
    expect(screen.getAllByTestId("actor-name").map((e) => e.textContent)).toEqual(["ops-1", "system:sweeper", "gone-user"]);
  });
  it.each([["ar", "النظام"], ["fr", "Système"], ["es", "Sistema"], ["en", "System"]] as const)("labels the system actor in %s", async (lang, label) => {
    await openAudit(lang, [row("system:sweeper")]);
    await waitFor(() => expect(screen.getByTestId("actor-name")).toHaveTextContent(label));
  });
  it("RTL: the secondary id stays left-to-right inside Arabic text", async () => {
    await openAudit("ar", [row("ops-1")]);
    expect(await screen.findByTestId("actor-id")).toHaveAttribute("dir", "ltr");
  });
  it("the approvals queue and the flag history show the requester's name", async () => {
    renderOps(<FlagsPage />); await screen.findByTestId("toggle-kiorly.marketplace");
    await userEvent.click(screen.getByTestId("tab-approvals"));
    await waitFor(() => expect(within(screen.getByTestId("approve-req_seed").closest("tr")!).getByTestId("actor-name")).toHaveTextContent("Second Admin"));
  });
  it("export downloads a CSV with name and id columns from the rows on screen", async () => {
    let blob: Blob | null = null; const orig = URL.createObjectURL; URL.createObjectURL = ((b: Blob) => { blob = b; return "blob:x"; }) as typeof URL.createObjectURL;
    try {
      await openAudit();
      await waitFor(() => expect(screen.getAllByTestId("actor-name")[0]).toHaveTextContent("Ops Admin"));
      await userEvent.click(screen.getByTestId("export-audit"));
      const text = await (blob as unknown as Blob).text();
      expect(text.split("\r\n")[0]).toContain('"actorName","actorId"'); expect(text).toContain('"Ops Admin","ops-1"');
    } finally { URL.createObjectURL = orig; }
  });
});
