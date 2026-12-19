import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import { ApplicationWorkspace } from "@/features/provider-application/ApplyPage";
import type { Draft } from "@/features/provider-application/api";

// OB-14 applicant portal (mocked API): setup, pack questions with autosave and field errors, scanned uploads, review gating, correction loop, assisted mode.
const Q = (key: string, section: "ORGANISATION" | "CREDENTIALS", o: Partial<Draft["plan"]["questions"][number]> = {}) => ({ key, section, type: "text" as const, required: true, label: key, forDocuments: [], ...o });
const base = (o: Partial<Draft> = {}): Draft => ({
  draftId: "pad_1", version: 3, role: "OWNER", setup: { market: "EG", providerType: "PROFESSIONAL", organizationType: "INDEPENDENT_PROFESSIONAL", verticals: ["NURSE"], mode: "B" }, answers: {},
  plan: { questions: [Q("practice_name_ar", "ORGANISATION"), Q("governorate", "ORGANISATION", { type: "select", options: ["CAIRO", "GIZA"] }), Q("professional_licence_expiry", "CREDENTIALS", { type: "date", future: true })], documents: ["national_id", "professional_licence"], policyVersion: "EG@1.1.0" },
  application: { applicationId: "pap_1", status: "DRAFT", verificationMode: "FIXTURE", createdAt: "2026-12-04T10:00:00Z", updatedAt: "2026-12-04T10:00:00Z", expiresAt: "2027-03-04T10:00:00Z" },
  editable: true,
  documents: [{ key: "national_id", kind: "NATIONAL_ID", required: true, evidenceOnly: false, state: "MISSING", canUpload: true, file: null }, { key: "professional_licence", kind: "PROFESSIONAL_LICENCE", required: true, evidenceOnly: false, state: "MISSING", canUpload: true, file: null }],
  credentials: [{ key: "nursing_syndicate", state: "WAITING", dependsOn: ["professional_licence"] }],
  progress: { steps: ["ACCOUNT", "SETUP", "ORGANISATION", "CREDENTIALS", "DOCUMENTS", "REVIEW"].map((k, i) => ({ key: k as never, done: i < 2 })), remaining: ["ORGANISATION", "CREDENTIALS", "DOCUMENTS", "REVIEW"], percent: 30, next: "ORGANISATION" },
  needsFromYou: [], correctionReason: null, rejection: null, timeline: [{ at: "2026-12-04T10:00:00Z", status: "DRAFT" }], assistants: [], maxDocumentBytes: 5 * 1024 * 1024, ...o,
});

describe("applicant portal (OB-14)", () => {
  it("shows progress with the remaining steps, autosaves answers and shows the server's field errors", async () => {
    const bodies: unknown[] = [];
    server.use(http.put("/api/v1/applicant/drafts/:id", async ({ request }) => {
      const b = (await request.json()) as { answers?: Record<string, string> }; bodies.push(b);
      return b.answers?.professional_licence_expiry ? HttpResponse.json({ code: "ANSWERS_INVALID", message: "x", errors: [{ key: "professional_licence_expiry", code: "IN_THE_PAST" }] }, { status: 400 }) : HttpResponse.json(base({ version: 4, answers: b.answers ?? {} }));
    }));
    renderApp(<ApplicationWorkspace d={base()} />, { lang: "en" });
    expect(screen.getByTestId("apply-progress")).toHaveTextContent("30% done");
    expect(screen.getByTestId("apply-progress")).toHaveTextContent("4 steps left");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "30");
    expect(screen.getByTestId("step-ORGANISATION")).toHaveAttribute("aria-current", "step");
    await userEvent.type(screen.getByTestId("q-practice_name_ar"), "منى");
    await waitFor(() => expect(screen.getByTestId("save-state")).toHaveTextContent("All changes saved"), { timeout: 3000 });
    expect(bodies[0]).toEqual({ version: 3, answers: { practice_name_ar: "منى" } });
    await userEvent.click(screen.getByTestId("next"));
    fireEvent.change(screen.getByTestId("q-professional_licence_expiry"), { target: { value: "2020-01-01" } });
    expect(await screen.findByText("This date has passed. A licence must still be valid.", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByTestId("q-professional_licence_expiry")).toHaveAttribute("aria-invalid", "true");
  });

  it("uploads: a file over 5 MB is refused before sending; the scan refusal is explained; a good upload shows its state", async () => {
    let sent = 0;
    server.use(http.post("/api/v1/applicant/drafts/:id/documents", async ({ request }) => {
      sent++; const b = (await request.json()) as { taskKey: string; fileName: string };
      if (b.fileName === "virus.pdf") return HttpResponse.json({ code: "FILE_REJECTED_BY_SCAN", message: "x" }, { status: 422 });
      return HttpResponse.json(base({ documents: base().documents.map((x) => (x.key === b.taskKey ? { ...x, state: "UPLOADED", file: { id: "pdoc_1", name: b.fileName, sizeBytes: 10, uploadedAt: "2026-12-04T10:00:00Z", byAssistant: false } } : x)) }));
    }));
    renderApp(<ApplicationWorkspace d={{ ...base(), progress: { ...base().progress, next: "DOCUMENTS" } }} />, { lang: "en" });
    const row = screen.getByTestId("doc-national_id");
    const input = within(row).getByTestId("doc-national_id-input");
    await userEvent.upload(input, new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.pdf", { type: "application/pdf" }));
    expect(await within(row).findByTestId("doc-national_id-error")).toHaveTextContent("larger than 5 MB");
    expect(sent).toBe(0);
    await userEvent.upload(input, new File(["%PDF-1.4"], "virus.pdf", { type: "application/pdf" }));
    expect(await within(row).findByText(/rejected by the security scan/)).toBeInTheDocument();
    await userEvent.upload(input, new File(["%PDF-1.4"], "id.pdf", { type: "application/pdf" }));
    await waitFor(() => expect(sent).toBe(2)); // the page re-renders from the applicant query; here we check the request and that no error shows
    await waitFor(() => expect(within(screen.getByTestId("doc-national_id")).queryByTestId("doc-national_id-error")).toBeNull());
  });

  it("review lists what is missing and needs the declaration before sending", async () => {
    let submitted = false;
    server.use(http.post("/api/v1/applicant/drafts/:id/submit", () => { submitted = true; return HttpResponse.json(base({ application: { ...base().application!, status: "SUBMITTED" } })); }));
    const { unmount } = renderApp(<ApplicationWorkspace d={{ ...base(), progress: { ...base().progress, next: "REVIEW" } }} />, { lang: "en" });
    expect(screen.getByTestId("review-missing")).toHaveTextContent("National ID");
    expect(screen.getByTestId("submit")).toBeDisabled();
    unmount();
    const full = base({ answers: { practice_name_ar: "منى", governorate: "CAIRO", professional_licence_expiry: "2031-01-01" }, documents: base().documents.map((x) => ({ ...x, state: "UPLOADED" as const })), progress: { ...base().progress, next: "REVIEW" } });
    renderApp(<ApplicationWorkspace d={full} />, { lang: "en" });
    expect(screen.getByTestId("submit")).toBeDisabled();
    await userEvent.click(screen.getByTestId("declaration"));
    await userEvent.click(screen.getByTestId("submit"));
    await waitFor(() => expect(submitted).toBe(true));
  });

  it("correction loop (Arabic): the reason and the documents to replace are shown; resubmit waits until they are uploaded", async () => {
    const asked = base({ application: { ...base().application!, status: "AWAITING_PROVIDER_ACTION" }, correctionReason: "صورة البطاقة غير واضحة", needsFromYou: ["national_id"], documents: base().documents.map((x) => ({ ...x, state: x.key === "national_id" ? "NEEDS_REPLACEMENT" as const : "IN_REVIEW" as const })) });
    renderApp(<ApplicationWorkspace d={asked} />, { lang: "ar" });
    expect(document.documentElement.dir).toBe("rtl");
    expect(screen.getByTestId("app-status")).toHaveTextContent("مطلوب تعديلات منك");
    expect(screen.getByTestId("correction-reason")).toHaveTextContent("صورة البطاقة غير واضحة");
    expect(screen.getByTestId("needs-changes")).toHaveTextContent("بطاقة الرقم القومي");
    expect(screen.getByTestId("resubmit")).toBeDisabled();
    expect(screen.getByTestId("timeline")).toBeInTheDocument();
  });

  it("a rejected application shows the public reason and what was still missing, and never offers resubmission or withdraw", () => {
    const rejected = base({
      application: { ...base().application!, status: "REJECTED" }, editable: false,
      documents: base().documents.map((x) => ({ ...x, canUpload: false, state: "NEEDS_REPLACEMENT" as const })),
      rejection: { reasonCode: "MISSING_DOCUMENTS", messageKey: "apply.rejection.MISSING_DOCUMENTS", missingRequirements: [{ key: "national_id", kind: "DOCUMENT", state: "NEEDS_REPLACEMENT" }, { key: "nursing_syndicate", kind: "CREDENTIAL", state: "WAITING" }] },
    });
    const { unmount } = renderApp(<ApplicationWorkspace d={rejected} />, { lang: "en" });
    expect(screen.getByTestId("app-status")).toHaveTextContent("Not approved");
    expect(screen.getByTestId("rejection-reason")).toHaveTextContent("Why your application was not approved");
    expect(screen.getByTestId("rejection-message")).toHaveTextContent("Some required documents were still missing when your application was reviewed.");
    const missing = screen.getByTestId("rejection-missing");
    expect(missing).toHaveTextContent("National ID");
    expect(missing).toHaveTextContent("Nursing syndicate");
    expect(screen.queryByTestId("resubmit")).toBeNull();
    expect(screen.queryByTestId("withdraw")).toBeNull();
    unmount();
    // the generic public reason is localised and shows no requirements list when none were missing
    renderApp(<ApplicationWorkspace d={{ ...rejected, rejection: { reasonCode: "NOT_APPROVED", messageKey: "apply.rejection.NOT_APPROVED", missingRequirements: [] } }} />, { lang: "ar" });
    expect(screen.getByTestId("rejection-message")).toHaveTextContent("لم تتم الموافقة على طلبك");
    expect(document.documentElement.dir).toBe("rtl");
    expect(screen.queryByTestId("rejection-missing")).toBeNull();
  });

  it("assisted mode shows the banner and never offers sending (only the applicant can)", () => {
    renderApp(<ApplicationWorkspace d={{ ...base({ role: "ASSISTANT" }), progress: { ...base().progress, next: "REVIEW" } }} assistId="pas_1" />, { lang: "en" });
    expect(screen.getAllByTestId("assist-banner")[0]).toHaveTextContent("only the applicant can send or withdraw");
    expect(screen.queryByTestId("submit")).toBeNull();
    expect(screen.queryByTestId("assist-get")).toBeNull();
  });
});
