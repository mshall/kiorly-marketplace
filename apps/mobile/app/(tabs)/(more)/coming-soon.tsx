import { useState } from "react";
import { Share, View } from "react-native";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/api/errors";
import { useComingSoon, useJoin, useLeave, useLeaveAll, usePlace, usePlaceOptions, useVerify, type AreaCard, type Kind, type Sub } from "@/api/stageNav";
import { RequireAuth } from "@/components/feature";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge, Banner, Button, Card, Checkbox, Chip, Row, Screen, T } from "@/components/ui";

const INTERESTS = ["DOCTOR_VISIT", "DENTAL", "LAB_TESTS", "IMAGING", "PHARMACY", "HOME_NURSING", "PHYSIOTHERAPY"] as const;
const TONE = { JOINED: "ink", PENDING_VERIFICATION: "warning", INVITED: "success", ELIGIBLE: "success", UNAVAILABLE: "muted", WITHDRAWN: "muted" } as const;

/** Coming Soon and early access. Every control has a handler and reads back from the server; the screen shows only what the server says is true for this place and person. */
export default function ComingSoon() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { place, choose } = usePlace();
  const cities = usePlaceOptions(place.market);
  const ov = useComingSoon(place);
  const join = useJoin(ov.data?.noticeVersion ?? "");
  const leave = useLeave();
  const leaveAll = useLeaveAll();
  const verify = useVerify();
  const [msg, setMsg] = useState<string | null>(null);
  const [interests, setInterests] = useState<string[]>([]);
  const [marketing, setMarketing] = useState(false);
  const [learn, setLearn] = useState(false);
  const ar = i18n.language === "ar";
  const fail = (e: unknown) => setMsg(e instanceof ApiError && e.status === 409 ? t("comingSoon.refused") : t("comingSoon.errorGeneric"));
  const ok = (m: string) => () => setMsg(m);
  const mine = new Map((ov.data?.subscriptions ?? []).map((s) => [s.area, s]));
  const offer = (a: AreaCard, kind: Kind) => place.city ? join.mutate({ market: place.market, city: place.city, area: a.area, kind, interests, marketingConsent: marketing }, { onSuccess: ok(t("comingSoon.joined")), onError: fail }) : setMsg(t("comingSoon.placeNone"));

  return (
    <RequireAuth>
      <Screen testID="coming-soon" title={t("comingSoon.title")}>
        <T variant="h2" accessibilityRole="header">{t("comingSoon.heading")}</T>
        <T muted>{t("comingSoon.intro")}</T>
        {msg ? <Banner tone="ink" testID="cs-msg" body={msg} /> : null}

        <Card style={{ gap: 8 }}>
          <T weight="medium">{t("comingSoon.placeTitle")}</T>
          <T variant="small" muted>{t("comingSoon.placeHint")}</T>
          <Row style={{ flexWrap: "wrap" }} gap={8}>
            {(cities.data?.cities ?? []).map((c) => <Chip key={c.key} testID={`cs-city-${c.key}`} label={ar ? c.nameAr : c.nameEn} selected={place.city === c.key} onPress={() => void choose({ ...place, city: c.key })} />)}
          </Row>
        </Card>

        {ov.isLoading ? <LoadingState /> : ov.isError ? <ErrorState error={ov.error} onRetry={() => void ov.refetch()} /> : (
          <>
            {(ov.data?.areas ?? []).length === 0 ? <EmptyState icon="search" title={t("comingSoon.empty")} hint={t("comingSoon.emptyHint")} action={<Button variant="secondary" title={t("stage.backHome")} onPress={() => router.replace("/")} />} /> : null}
            {(ov.data?.areas ?? []).map((a) => {
              const s: Sub | undefined = mine.get(a.area);
              const active = s && s.status !== "WITHDRAWN";
              return (
                <Card key={a.area} testID={`cs-area-${a.area}`} style={{ gap: 8 }}>
                  <Row style={{ justifyContent: "space-between" }}>
                    <T variant="h2" style={{ flex: 1 }}>{t(`comingSoon.area.${a.area}`)}</T>
                    <Badge tone={a.canBook ? "success" : "ink"} label={t(`comingSoon.availability.${a.availability}`)} />
                  </Row>
                  {s ? <Badge testID={`cs-status-${a.area}`} tone={TONE[s.status]} label={t(`comingSoon.status.${s.status}`)} /> : null}
                  {a.canBook ? <Button testID={`cs-open-${a.area}`} title={t("comingSoon.openDiscover")} onPress={() => router.push("/explore")} /> : null}
                  {s?.status === "PENDING_VERIFICATION" ? (
                    <Banner tone="warning" title={t("comingSoon.verifyTitle")}>
                      <Button testID={`cs-verify-${a.area}`} small title={t("comingSoon.verify")} loading={verify.isPending} onPress={() => verify.mutate(s.id, { onSuccess: ok(t("comingSoon.joined")), onError: () => setMsg(t("comingSoon.verifyStill")) })} />
                    </Banner>
                  ) : null}
                  {!active && a.canJoin ? (
                    <View style={{ gap: 6 }}>
                      {a.kindsOffered.includes("NOTIFY_ME") ? <><Button testID={`cs-notify-${a.area}`} title={t("comingSoon.notify")} loading={join.isPending} onPress={() => offer(a, "NOTIFY_ME")} /><T variant="small" muted>{t("comingSoon.notifyHint")}</T></> : null}
                      {a.kindsOffered.includes("EARLY_ACCESS") ? <><Button testID={`cs-early-${a.area}`} variant="secondary" title={t("comingSoon.early")} loading={join.isPending} onPress={() => offer(a, "EARLY_ACCESS")} /><T variant="small" muted>{t("comingSoon.earlyHint")}</T></> : null}
                    </View>
                  ) : null}
                  {s && s.status === "WITHDRAWN" && a.canJoin ? <Button testID={`cs-rejoin-${a.area}`} variant="secondary" title={t("comingSoon.rejoin")} onPress={() => offer(a, s.kind)} /> : null}
                  {active ? <Button testID={`cs-leave-${a.area}`} variant="secondary" small title={t("comingSoon.leave")} loading={leave.isPending} onPress={() => leave.mutate(s.id, { onSuccess: ok(t("comingSoon.left")), onError: fail })} /> : null}
                </Card>
              );
            })}
            {(ov.data?.areas ?? []).some((a) => a.canJoin) ? (
              <Card style={{ gap: 8 }}>
                <T weight="medium">{t("comingSoon.interestsTitle")}</T>
                <Row style={{ flexWrap: "wrap" }} gap={8}>{INTERESTS.map((i) => <Chip key={i} testID={`cs-interest-${i}`} label={t(`comingSoon.area.${i}`)} selected={interests.includes(i)} onPress={() => setInterests((x) => x.includes(i) ? x.filter((y) => y !== i) : [...x, i])} />)}</Row>
                <Checkbox testID="cs-marketing" checked={marketing} onChange={setMarketing} label={t("comingSoon.marketingChoice")} />
                <T variant="small" muted>{t("comingSoon.marketingHint")}</T>
              </Card>
            ) : null}
          </>
        )}

        <Button testID="cs-learn" variant="secondary" title={t("comingSoon.learnMore")} onPress={() => setLearn((v) => !v)} />
        {learn ? <T testID="cs-learn-body" muted>{t("comingSoon.learnBody")}</T> : null}
        <Button testID="cs-invite" variant="secondary" title={t("comingSoon.invite")} onPress={() => void Share.share({ message: t("comingSoon.inviteText") })} />
        {(ov.data?.subscriptions ?? []).some((s) => s.status !== "WITHDRAWN") ? <Button testID="cs-leave-all" variant="secondary" title={t("comingSoon.leaveAll")} loading={leaveAll.isPending} onPress={() => leaveAll.mutate(undefined, { onSuccess: ok(t("comingSoon.left")), onError: fail })} /> : null}
      </Screen>
    </RequireAuth>
  );
}
