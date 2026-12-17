import { useTranslation } from "react-i18next";
import { actorLabel, showsId, type ActorNames } from "@/lib/actorNames";

/** Person's display name (or 'System'), with the stable id as the secondary value and tooltip for auditors. The id keeps left-to-right order inside Arabic text. */
export function ActorLabel({ id, names, stacked = true }: { id: string | null | undefined; names: ActorNames | undefined; stacked?: boolean }) {
  const { t } = useTranslation();
  const sys = t("flags.actorSystem"); const label = actorLabel(names, id, sys); const secondary = showsId(names, id, sys);
  return (
    <span title={id ? `${t("flags.actorId")}: ${id}` : undefined} data-testid="actor">
      <span data-testid="actor-name">{label}</span>
      {secondary ? <>{stacked ? <br /> : " "}<bdi dir="ltr" className="text-xs text-muted-foreground" data-testid="actor-id">{id}</bdi></> : null}
    </span>
  );
}
