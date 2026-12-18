import { Fragment, useCallback, useState, type ReactNode } from "react";
import { ScrollView, View, Pressable } from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/AuthProvider";
import { useBookings, useSpecialties } from "@/api/hooks";
import { useCareTypes } from "@/api/homecare";
import { CareTypeTiles } from "@/components/homecare";
import { Avatar } from "@/components/bits";
import { EmergencyBanner } from "@/components/EmergencyBanner";
import { FamilySwitcher } from "@/components/FamilySwitcher";
import { Icon } from "@/components/Icon";
import { KeyboardForm } from "@/components/KeyboardForm";
import { BrandHeader } from "@/components/BrandHeader";
import { LanguageMenu } from "@/components/LanguageMenu";
import { Badge, Button, Card, Chip, Field, IconButton, Row, T } from "@/components/ui";
import { MarketGateBanner } from "@/components/feature";
import { useFeature } from "@/hooks/useFeature";
import type { IconName } from "@/components/Icon";
import { isEmergencyQuery } from "@/lib/emergency";
import { isUpcoming } from "@/lib/booking-state";
import { formatDayLong, formatTime, pick } from "@/lib/format";
import { getRecent, type RecentDoctor } from "@/lib/recent";
import { mapKeywordToSpecialty, track } from "@/lib/analytics";
import { space, useTheme } from "@/theme";
import { usePatient } from "@/hooks/usePatient";
import { SignOutSheet } from "@/components/SignOutSheet";
import { LayoutEditor } from "@/components/LayoutEditor";
import { DiscoverTeaser } from "@/components/DiscoverTeaser";
import { useHomeLayout, type HomeSection } from "@/lib/homeLayout";
import { useUnreadCount } from "@/modules/inbox/api";
import { Attention } from "@/modules/care-hub/Attention";
import { ContinuityCards } from "@/modules/continuity/ContinuityCards"; // GRW-P4-A

function Tile({ icon, label, flag, href, testID }: { icon: IconName; label: string; flag: string; href: string; testID: string }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const router = useRouter();
  const f = useFeature(flag);
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={f.enabled ? label : `${label}. ${t("unavailable.title")}`} onPress={() => router.push(href as never)}
      style={{ flexBasis: "47%", flexGrow: 1, minHeight: 88, padding: 12, gap: 8, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, opacity: f.enabled ? 1 : 0.7 }}>
      <Icon name={icon} color={f.enabled ? colors.ink : colors.muted} />
      <T weight="semibold">{label}</T>
      {f.enabled ? null : <Badge tone="warning" label={t("unavailable.short")} />}
    </Pressable>
  );
}

/** Patient services. A tile stays visible when its flag is OFF and opens a localized "temporarily unavailable" state (never a dead end). */
function Services() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const router = useRouter();
  return (
    <View style={{ gap: 10 }}>
      <Row style={{ justifyContent: "space-between" }}>
        <T variant="h2" accessibilityRole="header">{t("home.services")}</T>
        <Pressable testID="link-all-services" accessibilityRole="link" accessibilityLabel={t("services.all")} hitSlop={8} onPress={() => router.push("/services" as never)} style={{ minHeight: 44, justifyContent: "center" }}><T weight="semibold" color={colors.ink2}>{t("services.all")}</T></Pressable>
      </Row>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        <Tile testID="tile-pharmacy" icon="pill" label={t("services.pharmacy")} flag="kiorly.pharmacy_orders" href="/pharmacy" />
        <Tile testID="tile-lab" icon="flask" label={t("services.lab")} flag="kiorly.lab_bookings" href="/lab" />
        <Tile testID="tile-tele" icon="video" label={t("services.telemedicine")} flag="kiorly.telemedicine" href="/telemedicine" />
        <Tile testID="tile-waitlist" icon="clock" label={t("services.waitlist")} flag="kiorly.marketplace" href="/waitlist" />
        <Tile testID="tile-addresses" icon="pin" label={t("address.title")} flag="kiorly.home_visits" href="/settings/addresses" />
        <Tile testID="tile-care-plans" icon="calendarPlus" label={t("carePlan.title")} flag="nurse.care_plans" href="/care-plans" />
      </View>
    </View>
  );
}

// §44: the person may reorder or hide these. Search, emergency and market notices stay fixed; the next appointment can move but never be hidden.
const SECTIONS: readonly HomeSection[] = [{ id: "care-types" }, { id: "specialties" }, { id: "services" }, { id: "family" }, { id: "upcoming", capability: "signed-in", mandatory: true }, { id: "recent" }];
const SECTION_TITLE: Record<string, string> = { "care-types": "careType.title", specialties: "search.specialties", services: "home.services", family: "family.switcher", upcoming: "home.upcoming", recent: "home.recent" };

export default function Home() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const router = useRouter();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { status, user } = useAuth();
  const signedIn = status === "signedIn";
  const { selected } = usePatient();
  const home = useHomeLayout(user?.sub ?? "guest", SECTIONS, signedIn ? ["signed-in"] : [], signedIn);
  const specialties = useSpecialties();
  const careTypes = useCareTypes();
  const bookings = useBookings(signedIn);
  const unread = useUnreadCount(signedIn);
  const [menuOpen, setMenuOpen] = useState(false);
  const [q, setQ] = useState("");
  const [specFilter, setSpecFilter] = useState("");
  const [recent, setRecent] = useState<RecentDoctor[]>([]);
  useFocusEffect(useCallback(() => { void getRecent().then(setRecent); }, []));

  const emergency = isEmergencyQuery(q); // matched locally; the text is never sent while it is an emergency term
  const upcoming = (bookings.data ?? []).filter((b) => isUpcoming(b)).sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0];
  const submit = () => {
    if (emergency || !q.trim()) return;
    track("search_started", { specialtyCode: mapKeywordToSpecialty(q) }); // keyword → specialty code BEFORE logging
    router.push({ pathname: "/results", params: { q: q.trim() } });
  };
  const name = user?.name ?? selected?.name;
  const shownSpecialties = [...(specialties.data ?? [])]
    .filter((s) => { const f = specFilter.trim().toLowerCase(); return !f || `${s.nameEn} ${s.nameAr}`.toLowerCase().includes(f); })
    .sort((a, b) => pick(a, "name", lang).localeCompare(pick(b, "name", lang), lang));

  const sections: Record<string, ReactNode> = {
    "care-types": careTypes.data?.length ? (
        <View style={{ gap: 10 }} testID="care-types">
          <T variant="h2" accessibilityRole="header">{t("careType.title")}</T>
          <CareTypeTiles items={careTypes.data} onSelect={(c) => router.push({ pathname: "/results", params: { careType: c.code, ...(c.code === "HOME_NURSING" ? { loc: "HOME" } : {}) } })} />
        </View>
      ) : null,
    specialties: (
      <View style={{ gap: 10 }}>
        <T variant="h2">{t("search.specialties")}</T>
        <Field testID="specialty-filter" value={specFilter} onChangeText={setSpecFilter} placeholder={t("search.filterSpecialties")} accessibilityLabel={t("search.filterSpecialties")} returnKeyType="done" autoCorrect={false} />
        {shownSpecialties.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" testID="specialty-strip" contentContainerStyle={{ gap: 8, paddingVertical: 2 }}>
            {shownSpecialties.map((s) => (
              <Chip key={s.code} testID={`chip-${s.code}`} label={pick(s, "name", lang)} onPress={() => { track("search_started", { specialtyCode: s.code }); router.push({ pathname: "/results", params: { specialty: s.code } }); }} />
            ))}
          </ScrollView>
        ) : specialties.data ? <T variant="small" color={colors.muted}>{t("search.noSpecialty")}</T> : null}
      </View>
    ),
    services: <Services />,
    family: signedIn ? <FamilySwitcher /> : (
        <Card style={{ gap: 10 }}>
          <T weight="medium">{t("home.signInPrompt")}</T>
          <Button testID="home-sign-in" title={t("signIn.cta")} icon="logIn" onPress={() => router.push("/sign-in")} />
        </Card>
      ),
    upcoming: signedIn ? (
        <View style={{ gap: 10 }}>
          <T variant="h2">{t("home.upcoming")}</T>
          {upcoming ? (
            <Card testID="upcoming-card" onPress={() => router.push(`/appointment/${upcoming.id}`)} accessibilityLabel={t("home.upcoming")} style={{ gap: 8, borderColor: colors.ink, borderWidth: 1.5 }}>
              <Row style={{ justifyContent: "space-between" }}><T variant="h2" style={{ flex: 1 }}>{upcoming.doctor ? pick(upcoming.doctor, "name", lang) : ""}</T><Badge tone={upcoming.status === "CONFIRMED" ? "success" : "warning"} label={t(`status.${upcoming.status}`)} /></Row>
              <Row gap={6}><Icon name="calendar" size={16} color={colors.ink2} /><T variant="small">{formatDayLong(upcoming.startsAt, lang)} · {formatTime(upcoming.startsAt, lang)}</T></Row>
              {upcoming.clinic ? <Row gap={6}><Icon name="pin" size={16} color={colors.ink2} /><T variant="small" muted>{pick(upcoming.clinic, "name", lang)}</T></Row> : null}
            </Card>
          ) : (
            <Card style={{ gap: 4 }}><T weight="medium">{t("home.noUpcoming")}</T><T variant="small" muted>{t("home.noUpcomingHint")}</T></Card>
          )}
        </View>
      ) : null,
    recent: (
      <View style={{ gap: 10 }}>
        <T variant="h2">{t("home.recent")}</T>
        {recent.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
            {recent.map((d) => (
              <Pressable key={d.id} testID={`recent-${d.id}`} accessibilityRole="button" accessibilityLabel={pick(d, "name", lang)} onPress={() => router.push(`/doctor/${d.id}`)}
                style={{ minWidth: 140, alignItems: "center", gap: 6, padding: 12, backgroundColor: colors.surface, borderRadius: 14, borderWidth: 1, borderColor: colors.border }}>
                <Avatar name={pick(d, "name", lang)} size={48} /><T variant="small" weight="medium" style={{ textAlign: "center" }}>{pick(d, "name", lang)}</T>
              </Pressable>
            ))}
          </ScrollView>
        ) : <T variant="small" muted>{t("home.recentEmpty")}</T>}
      </View>
    ),
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.ground }}>
    <BrandHeader>
      <LanguageMenu testID="language-menu" />
      {signedIn ? <IconButton icon="bell" badge={unread > 0} label={t("inbox.title")} testID="open-notifications" onPress={() => router.push("/notifications" as never)} /> : null}
      {signedIn ? <IconButton icon="logout" mirror label={t("signOutDlg.menu")} testID="open-account-menu" onPress={() => setMenuOpen(true)} /> : null}
    </BrandHeader>
    <KeyboardForm style={{ backgroundColor: colors.ground }} contentContainerStyle={{ padding: 16, paddingTop: space[2], gap: 18, paddingBottom: 32 }} testID="home">
      <View style={{ paddingHorizontal: space[1] }}>
        <T variant="display" accessibilityRole="header">{signedIn && name ? t("home.greeting", { name }) : t("home.greetingAnon")}</T>
      </View>
      <SignOutSheet visible={menuOpen} onClose={() => setMenuOpen(false)} />

      <View style={{ gap: 10 }}>
        <Field testID="search-input" label={t("search.label")} value={q} onChangeText={setQ} placeholder={t("home.searchPlaceholder")} returnKeyType="search" onSubmitEditing={submit} />
        {emergency ? <EmergencyBanner /> : <Button testID="search-submit" title={t("search.submit")} icon="search" onPress={submit} disabled={!q.trim()} />}
      </View>

      <MarketGateBanner />
      {signedIn ? <ContinuityCards /> : null}
      <Attention signedIn={signedIn} />
      <DiscoverTeaser />
      {home.visible.map((id) => <Fragment key={id}>{sections[id]}</Fragment>)}
      <LayoutEditor layout={home} nameOf={(id) => t(SECTION_TITLE[id])} />
      <T variant="caption" muted style={{ textAlign: "center" }}>{t("footer.emergency")}</T>
    </KeyboardForm>
    </View>
  );
}
