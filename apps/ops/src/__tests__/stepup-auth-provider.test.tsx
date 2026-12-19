import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { AuthProvider, useAuth } from "@/auth/AuthProvider";

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "");
const jwt = (o: object) => `h.${b64(o)}.s`;
const m = vi.hoisted(() => ({ signinPopup: vi.fn(), removeUser: vi.fn(async () => {}), getUser: vi.fn(), events: { addUserLoaded: vi.fn(), addUserUnloaded: vi.fn() }, signinRedirect: vi.fn() }));
vi.mock("@/auth/oidc", async (orig) => ({ ...(await orig<typeof import("@/auth/oidc")>()), getManager: () => m }));

const user = (sub: string, tok: string) => ({ profile: { sub }, access_token: tok, expired: false });
let out: string[] = [];
function Probe() { const { stepUpPopup, status } = useAuth(); return <button disabled={status !== "signedIn"} onClick={() => { stepUpPopup!().then(() => out.push("ok"), (e: Error) => out.push(e.message)); }}>run</button>; }
const mount = async () => { render(<AuthProvider><Probe /></AuthProvider>); await waitFor(() => expect(screen.getByText("run")).toBeEnabled()); };

beforeEach(() => { out = []; vi.clearAllMocks(); m.getUser.mockResolvedValue(user("u1", jwt({ kx_roles: ["super_admin"] }))); });

describe("AuthProvider.stepUpPopup", () => {
  it("uses a popup window with prompt=login and the MFA acr (never an iframe) and keeps the same account", async () => {
    m.signinPopup.mockResolvedValue(user("u1", jwt({ kx_roles: ["super_admin"] })));
    await mount(); screen.getByText("run").click();
    await waitFor(() => expect(out).toEqual(["ok"]));
    expect(m.signinPopup).toHaveBeenCalledWith(expect.objectContaining({ prompt: "login", acr_values: "urn:kiorex:acr:mfa", popupAbortOnClose: true }));
    expect(m.removeUser).not.toHaveBeenCalled();
  });
  it("a different account completing the check is refused and the session is dropped", async () => {
    m.signinPopup.mockResolvedValue(user("someone-else", jwt({})));
    await mount(); screen.getByText("run").click();
    await waitFor(() => expect(out).toEqual(["account-mismatch"]));
    expect(m.removeUser).toHaveBeenCalled();
  });
  it("maps a blocked window to popup-blocked so the UI can offer the redirect fallback", async () => {
    m.signinPopup.mockRejectedValue(new Error("Attempted to navigate on a disposed window"));
    await mount(); screen.getByText("run").click();
    await waitFor(() => expect(out).toEqual(["popup-blocked"]));
  });
});
