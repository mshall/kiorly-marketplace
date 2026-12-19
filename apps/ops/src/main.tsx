import "@/lib/western-digits"; // Western digits 0-9 by default in Arabic (founder decision 28 Nov 2026)
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/i18n";
import "@/styles/index.css";
import App from "./App";
import { getManager, isPopupCallback } from "@/auth/oidc";

const root = document.getElementById("root")!;
// The popup half of an in-page MFA step-up only hands the sign-in response to the opener window and closes: it never boots the console (no second session, no silent renew).
void isPopupCallback().then(async (popup) => {
  if (popup) {
    root.textContent = "\u2026";
    try { await getManager().signinPopupCallback(); } catch { root.textContent = ""; window.close(); }
    return;
  }
  createRoot(root).render(<StrictMode><App /></StrictMode>);
});
