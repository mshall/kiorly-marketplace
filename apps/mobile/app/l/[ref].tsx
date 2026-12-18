import { useCallback, useEffect, useRef, useState } from "react";
import { Linking } from "react-native";
import Constants from "expo-constants";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { send, api } from "@/api/client";
import { useAuth } from "@/auth/AuthProvider";
import { Button, Card, Screen, Stack as VStack, T } from "@/components/ui";
import { LoadingState } from "@/components/states";
import { configuredHosts } from "@/lib/deepLink";
import { holdIntent, isIntentRef, viewFor, type IntentView, type RedeemOutcome } from "@/lib/passport-v3/linkIntent";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { POST<D>(p: string, o: { body: unknown }): R<D> };
/** Native build number; an unreadable one is reported as 0 so the server answers with the secure web route (never mistaken for a browser). */
const buildNumber = (): number => { const n = Number.parseInt(String(Constants.nativeBuildVersion ?? ""), 10); return Number.isFinite(n) && n >= 0 ? n : 0; };

/**
 * Opaque link landing (`/l/<reference>`, from a Universal Link, App Link, QR code or a push). PASSPORT V3 section 09.
 * The reference carries nothing readable. Signed out: it is held in memory and the person signs in first (the link never signs anyone in). Signed in: the server revalidates the
 * person, the acting context, any delegation, expiry, revocation and the build, and only then names a destination. A payment, consent or check-in destination is a confirmation screen of its own:
 * opening a link never pays, grants or checks in. The reference is never logged or sent to analytics.
 */
export default function LinkLanding() {
  const { ref: param } = useLocalSearchParams<{ ref: string }>(); const ref = isIntentRef(param) ? param : null;
  const { t } = useTranslation(); const router = useRouter(); const { status } = useAuth();
  const [view, setView] = useState<IntentView | null>(null); const [busy, setBusy] = useState(false); const [failed, setFailed] = useState(false); const asked = useRef(false);

  const redeem = useCallback(async (confirmed: boolean) => {
    if (!ref) return;
    setBusy(true); setFailed(false);
    try {
      const out = await send(raw.POST<RedeemOutcome>("/api/v1/me/passport-v3/links/redeem", { body: { ref, build: buildNumber(), confirmed } }));
      const v = viewFor(out);
      if (v.screen === "OPEN" && !v.confirm) router.replace(v.route as never); // a plain read destination opens at once; a confirmation destination shows its own screen
      setView(v);
    } catch { setFailed(true); } finally { setBusy(false); }
  }, [ref, router]);

  useEffect(() => { if (ref && status === "signedIn" && !asked.current) { asked.current = true; void redeem(false); } }, [ref, status, redeem]);

  const home = () => router.replace("/(tabs)" as never);
  const card = (key: string, extra?: React.ReactNode) => (
    <Screen testID={`link-${key}`}><VStack>
      <Card style={{ gap: 8 }}><T variant="h2" accessibilityRole="header">{t(`passport.link.${key}.title`)}</T><T muted>{t(`passport.link.${key}.body`)}</T></Card>
      {extra}
      <Button testID="link-home" variant="secondary" title={t("passport.link.home")} onPress={home} />
    </VStack></Screen>
  );

  if (!ref) return card("unavailable");
  if (status === "loading" || (status === "signedIn" && !view && !failed)) return <Screen testID="link-checking"><LoadingState /></Screen>;
  if (status !== "signedIn") {
    return card("signIn", <Button testID="link-sign-in" title={t("passport.link.signInButton")} onPress={() => { holdIntent(ref); router.push({ pathname: "/sign-in", params: { next: `/l/${ref}` } } as never); }} />);
  }
  if (failed) return card("retry", <Button testID="link-retry" title={t("passport.link.retryButton")} loading={busy} onPress={() => redeem(false)} />);
  switch (view?.screen) {
    case "OPEN": return card("confirm", <Button testID="link-continue" title={t("passport.link.continueButton")} loading={busy} onPress={() => router.replace((view as Extract<IntentView, { screen: "OPEN" }>).route as never)} />);
    case "DELEGATE_CONFIRM": return card("delegate", <Button testID="link-delegate-confirm" title={t("passport.link.delegateButton")} loading={busy} onPress={() => redeem(true)} />);
    case "SWITCH": return card("switch", <Button testID="link-switch" title={t("passport.link.switchButton")} onPress={() => router.push("/(tabs)/account" as never)} />);
    case "WEB": {
      const web = (view as Extract<IntentView, { screen: "WEB" }>).webRoute;
      return card("web", <Button testID="link-web" title={t("passport.link.webButton")} onPress={() => { const host = configuredHosts()[0]; if (host) void Linking.openURL(`https://${host}${web}`); }} />);
    }
    default: return card(`gone.${(view as Extract<IntentView, { screen: "UNAVAILABLE" }> | null)?.reason ?? "UNKNOWN"}`);
  }
}
