import { StyleSheet } from "react-native";
import { Tabs } from "expo-router";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/Icon";
import { fontFamily, useTheme } from "@/theme";
import { haptic } from "@/lib/haptics";
import { useStageNav } from "@/api/stageNav";

export default function TabsLayout() {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const showDiscover = useStageNav().tabs.includes("discover");
  return (
    <Tabs backBehavior="history" screenListeners={{ tabPress: () => haptic.select() }} screenOptions={{
      headerShown: false, tabBarActiveTintColor: colors.ink, tabBarInactiveTintColor: colors.muted,
      tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth, minHeight: 62, paddingTop: 4, elevation: 0 },
      tabBarLabelStyle: { fontFamily: fontFamily(i18n.language, "medium"), fontSize: 12 }, tabBarItemStyle: { minHeight: 48 },
    }}>
      <Tabs.Screen name="index" options={{ title: t("tabs.home"), tabBarButtonTestID: "tab-home", tabBarIcon: ({ color }) => <Icon name="home" color={color as string} /> }} />
      {/* the fifth tab: kept mounted so route ids, scroll and state stay stable; only its button comes and goes with the stage */}
      <Tabs.Screen name="explore" options={{ title: t("tabs.discover"), tabBarButtonTestID: "tab-explore", ...(showDiscover ? {} : { tabBarButton: () => null, tabBarItemStyle: { display: "none" } }), tabBarIcon: ({ color }) => <Icon name="search" color={color as string} /> }} />
      <Tabs.Screen name="appointments" options={{ title: t("tabs.care"), tabBarButtonTestID: "tab-appointments", tabBarIcon: ({ color }) => <Icon name="calendar" color={color as string} /> }} />
      <Tabs.Screen name="records" options={{ title: t("tabs.passport"), tabBarButtonTestID: "tab-records", tabBarIcon: ({ color }) => <Icon name="file" color={color as string} /> }} />
      <Tabs.Screen name="account" options={{ title: t("tabs.profile"), tabBarButtonTestID: "tab-account", tabBarIcon: ({ color }) => <Icon name="user" color={color as string} /> }} />
      {/* `href: null` hidden tabs are not navigable in expo-router 58 (they redirect), so keep the tab mounted and just hide its button */}
      <Tabs.Screen name="(more)" options={{ title: "", tabBarButton: () => null, tabBarItemStyle: { display: "none" } }} />
    </Tabs>
  );
}
