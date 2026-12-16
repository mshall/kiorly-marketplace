import { Pressable, Text, View } from "react-native";
import { router } from "expo-router";
import i18next from "i18next";
import { toLang } from "@/i18n/languages";

const COPY = {
  en: { title: "Something went wrong", body: "This screen stopped working. Your information is safe.", retry: "Try again", home: "Go to home" },
  ar: { title: "حدث خطأ ما", body: "توقفت هذه الشاشة عن العمل. بياناتك محفوظة.", retry: "حاول مرة أخرى", home: "العودة للرئيسية" },
  fr: { title: "Un problème est survenu", body: "Cet écran ne fonctionne plus. Vos informations sont en sécurité.", retry: "Réessayer", home: "Retour à l’accueil" },
  es: { title: "Algo salió mal", body: "Esta pantalla dejó de funcionar. Su información está a salvo.", retry: "Intentar de nuevo", home: "Ir al inicio" },
};

/** Route error boundary (expo-router `ErrorBoundary`): a screen that throws shows a way back instead of a blank page. Plain primitives only, so it still renders when a provider is the thing that failed. No error text is shown. */
export function CrashScreen({ retry }: { error: Error; retry: () => Promise<void> | void }) {
  const c = COPY[toLang(i18next.language)]; // plain copy, no provider needed: fr and es are bundled here so a crash screen never shows the wrong language
  const button = (label: string, testID: string, onPress: () => void) => (
    <Pressable testID={testID} accessibilityRole="button" onPress={onPress} style={{ minHeight: 48, minWidth: 200, maxWidth: "100%", borderRadius: 12, backgroundColor: "#3730A3", alignItems: "center", justifyContent: "center", paddingHorizontal: 20 }}>
      <Text style={{ color: "#FFFFFF", fontWeight: "600", textAlign: "center", flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
  return (
    <View testID="crash-screen" accessibilityRole="alert" style={{ flex: 1, backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center", gap: 14, padding: 28 }}>
      <Text accessibilityRole="header" style={{ color: "#1C1B22", fontSize: 20, fontWeight: "700", textAlign: "center" }}>{c.title}</Text>
      <Text style={{ color: "#4A4955", textAlign: "center" }}>{c.body}</Text>
      {button(c.retry, "crash-retry", () => void retry())}
      {button(c.home, "crash-home", () => { router.replace("/"); void retry(); })}
    </View>
  );
}
