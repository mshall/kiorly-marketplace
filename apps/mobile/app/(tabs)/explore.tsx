import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStageNav } from "@/api/stageNav";
import { DiscoverUnavailable } from "@/components/DiscoverUnavailable";
import { useTheme } from "@/theme";
import ServicesScreen from "./(more)/services";

/** Discover tab (shown only when the server says so). If it stops being available while open, the person sees why and a safe way back; nothing else is reset. */
export default function Explore() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const nav = useStageNav();
  return <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: colors.ground }}>{nav.discoverMode === "OPEN" ? <ServicesScreen /> : <DiscoverUnavailable reason={nav.discoverReason} />}</View>;
}
