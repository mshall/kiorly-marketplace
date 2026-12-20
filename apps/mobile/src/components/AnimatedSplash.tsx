import { useEffect, useRef, useState } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { useProgress } from "./Pulse";
import { animationsEnabled, nativeDriver, useReducedMotion } from "@/lib/motion";
import { useTheme } from "@/theme";
import { KiorlyLogo } from "@/brand/kiorly-logo/KiorlyLogo.native";

/** Brand splash: the Kiorly mark settles in on the brand ground (light ground, navy in dark), then the screen fades out.
 *  Mounted above the app once fonts/i18n are ready (the native splash image shows the static mark until then). */
export function AnimatedSplash({ onDone }: { onDone: () => void }) {
  const { scheme } = useTheme();
  const reduced = useReducedMotion();
  const p = useProgress(1100, false, !reduced);
  const fade = useRef(new Animated.Value(1)).current;
  const [gone, setGone] = useState(false);
  const done = useRef(onDone); done.current = onDone;
  useEffect(() => {
    if (!animationsEnabled) { setGone(true); done.current(); return; }
    const hold = setTimeout(() => {
      Animated.timing(fade, { toValue: 0, duration: 260, easing: Easing.bezier(0.3, 0, 1, 1), useNativeDriver: nativeDriver }).start(() => { setGone(true); done.current(); });
    }, reduced ? 250 : 1350);
    return () => clearTimeout(hold);
  }, [fade, reduced]);
  if (gone) return null;
  const chev = Math.min(1, p * 2.2);
  return (
    <Animated.View pointerEvents="auto" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, { opacity: fade, backgroundColor: scheme === "dark" ? "#101322" : "#F8FAFC", alignItems: "center", justifyContent: "center", zIndex: 1000 }]} testID="splash">
      {/* the full KIORLY lockup on the flat Indigo ground (Ground bars, Ocean-lift right bars, coral pulse, outlined-free live wordmark) settles in */}
      <View style={{ opacity: chev, transform: [{ scale: 0.94 + 0.06 * chev }] }} testID="splash-wordmark"><KiorlyLogo product="core" variant="icon" size={160} theme={scheme === "dark" ? "dark" : "light"} decorative /></View>
    </Animated.View>
  );
}
