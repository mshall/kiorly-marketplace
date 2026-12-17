import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CircleHelp } from "lucide-react";
import { useHelpContext, useHelpLang } from "./useHelp";

/**
 * Contextual help for a complex page. It lists nothing the person may not read: the server returns only authorised articles for the route, and the link
 * renders nothing when there is none. It keeps the console language (and the workspace, which lives in the address the person is on).
 */
export function HelpLink({ route, className }: { route: string; className?: string }) {
  const { t } = useTranslation(); const lang = useHelpLang();
  const q = useHelpContext(route, lang);
  const a = q.data?.articles?.find((x) => x.kind === "feature");
  if (!a) return null;
  return (
    <Link to={`/help/articles/${a.articleId}?lang=${lang}`} className={className ?? "inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium hover:bg-accent"} data-testid="help-link" aria-label={`${t("help.contextLink")}: ${a.title}`}>
      <CircleHelp className="h-4 w-4" aria-hidden="true" />{t("help.contextLink")}
    </Link>
  );
}
