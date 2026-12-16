import { useEffect, useState } from "react";
import { AccessibilityInfo, Alert, Platform, Pressable, View } from "react-native";
import { useTranslation } from "react-i18next";
import { layout, radii, useTheme } from "@/theme";
import { Sheet, T } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { haptic } from "@/lib/haptics";
import { setLanguage } from "@/i18n";
import { AUTONYM, SHORT, isRtlLang, onLanguageSupportChange, selectableLangs, toLang, type Lang } from "@/i18n/languages";

/** Each language is named in its OWN script (never translated, never a flag), in the fixed order العربية, English, Français, Español, so a person who cannot read the current UI language can still find theirs.
 *  French and Spanish appear only while their rollout flag is on (platform.i18n_fr / platform.i18n_es, OFF by default). */
export const LANGUAGES: ReadonlyArray<{ code: Lang; name: string; short: string }> = (["ar", "en", "fr", "es"] as const).map((code) => ({ code, name: AUTONYM[code], short: SHORT[code] }));

/** ONE compact language control: a globe button with the current code that opens a bottom sheet (native feel, thumb reachable) listing the available autonyms with a check on the current one.
 *  Selecting applies the language immediately. Between left-to-right languages (English, French, Spanish) nothing restarts; only a change to or from Arabic flips the layout direction, and then the shared
 *  switcher restarts the app once, keeping the person on the same screen. A switch that would need a restart while a payment, booking, code or upload is open is refused before it acts.
 *  `variant="row"` renders the same control as a settings row trigger (label left, current language and chevron right). */
export function LanguageMenu({ variant = "button", onChanged, testID = "language-menu" }: { variant?: "button" | "row"; onChanged?: (restartNeeded: boolean) => void; testID?: string }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<Lang[]>(() => selectableLangs());
  useEffect(() => { setOptions(selectableLangs()); return onLanguageSupportChange(() => setOptions(selectableLangs())); }, []);
  const cur: Lang = toLang(i18n.language);
  const info = LANGUAGES.find((l) => l.code === cur)!;
  const shown = LANGUAGES.filter((l) => options.includes(l.code) || l.code === cur);
  const label = t("lang.trigger", { name: info.name });
  const crosses = (l: Lang) => Platform.OS !== "web" && isRtlLang(l) !== isRtlLang(cur);
  const pick = async (l: Lang) => {
    setOpen(false);
    if (l === cur) return;
    haptic.select();
    const res = await setLanguage(l);
    if (!res.ok) { Alert.alert(t("settings.language"), res.reason === "busy" ? t("lang.busy") : t("lang.unavailable")); return; }
    // announce in the NEW language through the screen reader; focus stays on the trigger
    try { AccessibilityInfo.announceForAccessibility(i18n.getFixedT(l)("lang.selected", { name: AUTONYM[l] })); } catch { /* announcing is best effort */ }
    if (res.needsManualRestart) Alert.alert(t("settings.language"), i18n.getFixedT(l)("settings.restart"));
    onChanged?.(res.restarting || res.needsManualRestart);
  };
  return (
    <>
      {variant === "row" ? (
        <Pressable testID={testID} onPress={() => { haptic.tap(); setOpen(true); }} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={t("settings.language")} accessibilityState={{ expanded: open }}
          style={({ pressed }) => ({ minHeight: layout.touch, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 4, borderRadius: radii.md, backgroundColor: pressed ? colors.soft : "transparent" })}>
          <Icon name="globe" size={22} color={colors.ink} />
          <T weight="semibold" style={{ flex: 1 }}>{t("settings.language")}</T>
          <T variant="small" muted>{info.name}</T>
          <Icon name="chevronDown" size={18} color={colors.subtleText} />
        </Pressable>
      ) : (
        <Pressable testID={testID} onPress={() => { haptic.tap(); setOpen(true); }} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} hitSlop={4}
          style={({ pressed }) => ({ height: layout.touch, minWidth: layout.touch, paddingHorizontal: 12, borderRadius: radii.full, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderWidth: 1, borderColor: pressed ? colors.ink : colors.border, backgroundColor: pressed ? colors.soft : colors.surface })}>
          <Icon name="globe" size={18} color={colors.ink} />
          <T variant="caption" weight="semibold" forceLatin color={colors.text} style={{ letterSpacing: 0.6 }}>{info.short}</T>
          <Icon name="chevronDown" size={14} color={colors.subtleText} />
        </Pressable>
      )}
      <Sheet visible={open} onClose={() => setOpen(false)} title={t("settings.language")} testID={`${testID}-sheet`}>
        <View accessibilityRole={Platform.OS === "web" ? undefined : "radiogroup"} style={{ gap: 8 }}>
          {shown.map((l) => {
            const sel = l.code === cur;
            return (
              <Pressable key={l.code} testID={`${testID}-${l.code}`} onPress={() => void pick(l.code)} accessibilityRole="radio" accessibilityState={{ selected: sel, checked: sel }} accessibilityLabel={l.name} {...({ accessibilityLanguage: l.code } as object)}
                style={({ pressed }) => ({ minHeight: 56, borderRadius: radii.md, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderWidth: sel ? 2 : 1, borderColor: sel ? colors.ink : colors.border, backgroundColor: sel ? colors.soft : pressed ? colors.raised : colors.surface })}>
                <View style={{ flex: 1, flexShrink: 1 }}>
                  <T weight={sel ? "semibold" : "medium"} style={{ fontSize: 17, writingDirection: isRtlLang(l.code) ? "rtl" : "ltr" }} {...({ lang: l.code } as object)}>{l.name}</T>
                  {!sel && crosses(l.code) ? <T variant="caption" muted testID={`${testID}-${l.code}-note`}>{i18n.getFixedT(l.code)("lang.restartNote")}</T> : null}
                </View>
                {sel ? <Icon name="check" size={20} color={colors.ink} /> : null}
              </Pressable>
            );
          })}
          {cur === "fr" || cur === "es" ? <T variant="caption" muted testID={`${testID}-review-note`}>{t("lang.reviewNote")}</T> : null}
        </View>
      </Sheet>
    </>
  );
}
