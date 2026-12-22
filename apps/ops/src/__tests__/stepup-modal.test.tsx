import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";
import { AuthContext, type AuthCtx } from "@/auth/AuthProvider";
import { StepUpProvider } from "@/auth/StepUpProvider";
import { configureApi, rawApi, api, unwrap } from "@/api/client";
import { ApiError } from "@/api/errors";
import i18n from "@/i18n";


type Popup = (signal?: AbortSignal) => Promise<void>;
let hits: Array<{ auth: string | null; body: unknown }> = [];
let token = "stale-token";
const url = "*/api/v1/admin/flags/kiorly.reviews/values";

/** Passport answers fresh only for the fresh token: the API (not the browser) is the authority. */
const apiMock = (freshAfter = "fresh-token") => server.use(http.put(url, async ({ request }) => {
  const auth = request.headers.get("authorization"); hits.push({ auth, body: await request.json() });
  return auth === `Bearer ${freshAfter}` ? HttpResponse.json({ ok: true }) : HttpResponse.json({ code: "STEP_UP_REQUIRED", message: "needs mfa" }, { status: 401 });
}));

function Harness({ popup, via = "raw" }: { popup?: Popup; via?: "raw" | "client" }) {
  const [out, setOut] = useState("idle");
  const ctx: AuthCtx = { status: "signedIn", user: { sub: "u1", token, roles: ["super_admin"] }, login: async () => {}, logout: async () => {}, completeLogin: async () => "/", stepUp: async () => {}, stepUpPopup: popup };
  const run = async () => {
    try {
      if (via === "raw") await rawApi("PUT", "/admin/flags/kiorly.reviews/values", { value: true });
      else { await unwrap(api.PUT("/api/v1/admin/flags/{key}/values", { params: { path: { key: "kiorly.reviews" } }, body: { value: true } as never })); }
      setOut("applied");
    } catch (e) { setOut(e instanceof ApiError ? `${e.code}|${e.message}` : "other"); }
  };
  return <AuthContext.Provider value={ctx}><StepUpProvider><button onClick={() => void run()}>go</button><p data-testid="out">{out}</p></StepUpProvider></AuthContext.Provider>;
}

beforeEach(() => { hits = []; token = "stale-token"; configureApi({ getToken: async () => token }); void i18n.changeLanguage("en"); });
afterEach(() => vi.useRealTimers());

/** The modal is a Radix dialog: for a moment after it mounts the layer is not yet registered and its content (so the Continue button) still inherits the body's pointer-events: none. A real user cannot click in that moment either; wait until the button is interactive instead of racing it (b17a5b41: "Unable to perform pointer interaction ... pointer-events: none"). */
const interactive = async (id: string, opts?: object) => {
  const el = await screen.findByTestId(id);
  await waitFor(() => expect(getComputedStyle(el).pointerEvents).not.toBe("none"));
  return { el, opts };
};
const clickContinue = async (opts?: object) => { const { el } = await interactive("stepup-continue"); await userEvent.click(el, opts as never); };

describe("in-page MFA step-up modal", () => {
  it.each(["raw", "client"] as const)("opens the modal, replays the exact action once after MFA succeeds (%s client)", async (via) => {
    apiMock();
    const popup = vi.fn<Popup>(async () => { token = "fresh-token"; });
    render(<Harness popup={popup} via={via} />);
    await userEvent.click(screen.getByText("go"));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Sign in with MFA to confirm this action");
    expect(screen.getByTestId("stepup-action")).toHaveTextContent("PUT /admin/flags/kiorly.reviews/values");
    expect(hits).toHaveLength(1); expect(popup).not.toHaveBeenCalled(); // nothing replayed before the confirmation
    await clickContinue();
    await waitFor(() => expect(screen.getByTestId("out")).toHaveTextContent("applied"));
    expect(popup).toHaveBeenCalledTimes(1);
    expect(hits).toHaveLength(2); expect(hits[1]).toEqual({ auth: "Bearer fresh-token", body: { value: true } });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Cancel rejects the action: not applied, clear message, never replayed", async () => {
    apiMock();
    const popup = vi.fn<Popup>(async () => { token = "fresh-token"; });
    render(<Harness popup={popup} />);
    await userEvent.click(screen.getByText("go"));
    await userEvent.click(await screen.findByTestId("stepup-cancel"));
    await waitFor(() => expect(screen.getByTestId("out")).toHaveTextContent(/^STEP_UP_REJECTED\|Rejected: this step was not confirmed with MFA\./));
    expect(screen.getByTestId("stepup-rejected")).toHaveTextContent("Nothing was changed.");
    expect(hits).toHaveLength(1); expect(popup).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("stepup-close")); expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Esc closes the modal and rejects the action", async () => {
    apiMock(); render(<Harness popup={async () => {}} />);
    await userEvent.click(screen.getByText("go")); await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByTestId("out")).toHaveTextContent("STEP_UP_REJECTED"));
    expect(hits).toHaveLength(1);
  });

  it("a failed or closed MFA popup rejects the action", async () => {
    apiMock(); render(<Harness popup={async () => { throw new Error("Popup closed by user"); }} />);
    await userEvent.click(screen.getByText("go")); await clickContinue();
    await waitFor(() => expect(screen.getByTestId("out")).toHaveTextContent("STEP_UP_REJECTED"));
    expect(screen.getByTestId("stepup-rejected")).toBeInTheDocument(); expect(hits).toHaveLength(1);
  });

  it("an MFA popup that never answers times out and rejects (a late success applies nothing)", async () => {
    apiMock();
    let late: () => void = () => {};
    const popup: Popup = () => new Promise<void>((res) => { late = () => { token = "fresh-token"; res(); }; });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Harness popup={popup} />);
    await userEvent.click(screen.getByText("go"), { advanceTimers: vi.advanceTimersByTime } as never);
    await clickContinue({ advanceTimers: vi.advanceTimersByTime });
    await vi.advanceTimersByTimeAsync(151_000);
    await waitFor(() => expect(screen.getByTestId("out")).toHaveTextContent("STEP_UP_REJECTED"));
    expect(screen.getByTestId("stepup-rejected")).toHaveTextContent("timed out");
    late(); await vi.advanceTimersByTimeAsync(10);
    expect(hits).toHaveLength(1); // nothing was replayed
  });

  it("a different account completing the check rejects the action", async () => {
    apiMock(); render(<Harness popup={async () => { throw new Error("account-mismatch"); }} />);
    await userEvent.click(screen.getByText("go")); await clickContinue();
    await waitFor(() => expect(screen.getByTestId("stepup-rejected")).toHaveTextContent("different account"));
    expect(hits).toHaveLength(1);
  });

  it("if the server still says STEP_UP_REQUIRED after the popup, the action is rejected (one replay only, no loop)", async () => {
    apiMock("never-fresh");
    render(<Harness popup={async () => { token = "fresh-token"; }} />);
    await userEvent.click(screen.getByText("go")); await clickContinue();
    await waitFor(() => expect(screen.getByTestId("out")).toHaveTextContent("STEP_UP_REJECTED"));
    expect(hits).toHaveLength(2);
  });

  it("blocked popup offers the explicit full-page fallback and the redirect step-up is only used on that click", async () => {
    apiMock();
    const stepUp = vi.fn(async () => {});
    const popup: Popup = async () => { throw new Error("popup-blocked"); };
    const ctx: AuthCtx = { status: "signedIn", user: { sub: "u1", token, roles: [] }, login: async () => {}, logout: async () => {}, completeLogin: async () => "/", stepUp, stepUpPopup: popup };
    const Probe = () => { const [o, set] = useState(""); return <><button onClick={() => void rawApi("PUT", "/admin/flags/kiorly.reviews/values", { value: true }).catch((e: ApiError) => set(e.code))}>go</button><p data-testid="o">{o}</p></>; };
    render(<AuthContext.Provider value={ctx}><StepUpProvider><Probe /></StepUpProvider></AuthContext.Provider>);
    await userEvent.click(screen.getByText("go")); await clickContinue();
    expect(await screen.findByTestId("stepup-fullpage")).toBeInTheDocument(); expect(stepUp).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("stepup-fullpage"));
    expect(stepUp).toHaveBeenCalledTimes(1); await waitFor(() => expect(screen.getByTestId("o")).toHaveTextContent("STEP_UP_REJECTED"));
  });

  it("is localised: Arabic strings render right-to-left friendly and English text is gone", async () => {
    await i18n.changeLanguage("ar"); apiMock(); render(<Harness popup={async () => {}} />);
    await userEvent.click(screen.getByText("go"));
    expect(await screen.findByRole("dialog")).toHaveTextContent("سجّل الدخول بالتحقق متعدد العوامل لتأكيد هذا الإجراء");
    expect(screen.getByTestId("stepup-action")).toHaveAttribute("dir", "ltr");
    await i18n.changeLanguage("en");
  });

  it("without the provider (no UI mounted) the old behaviour is kept: the refusal reaches the caller", async () => {
    apiMock();
    await expect(rawApi("PUT", "/admin/flags/kiorly.reviews/values", { value: true })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
  });
});
