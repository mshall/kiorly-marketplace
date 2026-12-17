import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/states";

type CmsBlock = { id?: string; type: string; props: Record<string, unknown> };

type DocList = {
  items?: Array<{
    id: string;
    type: string;
    slug: string;
    surface: string;
    market: string;
    status: string;
    currentVersion: number;
  }>;
};

type DocDetail = {
  document?: {
    id: string;
    type: string;
    slug: string;
    surface: string;
    market: string;
    status: string;
    currentVersion: number;
    publishedVersion?: number | null;
  };
  versions?: Array<{
    version: number;
    status: string;
    checksum?: string;
    payload?: { locales?: Record<string, Record<string, unknown>>; blocks?: CmsBlock[] };
    previewToken?: string | null;
  }>;
};

type CmsPayload = { locales?: Record<string, Record<string, unknown>>; blocks?: CmsBlock[] };

const PAGE_TYPES = ["MARKETPLACE_PAGE", "BUSINESS_PAGE", "VERTICAL_PAGE", "COUNTRY_PAGE"] as const;
const BLOCK_TYPES = ["hero", "heading", "richText", "cta", "button", "link", "image", "faqList", "testimonials", "pricing", "seo"] as const;
const WORKFLOW_WRITE = ["validate", "preview", "submit", "schedule", "withdraw"] as const;
const WORKFLOW_APPROVE = ["approve", "reject", "publish", "verify"] as const;

function surfaceForMode(mode: "governance" | "marketplace" | "business"): string {
  if (mode === "marketplace") return "marketplace";
  if (mode === "business") return "business";
  return "shared";
}

function defaultType(mode: "governance" | "marketplace" | "business"): string {
  if (mode === "business") return "BUSINESS_PAGE";
  if (mode === "marketplace") return "MARKETPLACE_PAGE";
  return "MARKETPLACE_PAGE";
}

function localeString(v: unknown, locale: "en" | "ar"): string {
  if (typeof v === "string") return locale === "en" ? v : "";
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    return typeof o[locale] === "string" ? (o[locale] as string) : "";
  }
  return "";
}

function setLocaleString(prev: unknown, locale: "en" | "ar", next: string): { en?: string; ar?: string } | string {
  const en = locale === "en" ? next : localeString(prev, "en");
  const ar = locale === "ar" ? next : localeString(prev, "ar");
  if (!ar) return en;
  if (!en) return { ar };
  return { en, ar };
}

function newBlockId(seq: { current: number }): string {
  seq.current += 1;
  return `b${seq.current}`;
}

/** R10-08 operational page builder — constrained blocks + workflow against real CmsContentDocument revisions. */
export function CmsPageBuilderPanel({ mode }: { mode: "governance" | "marketplace" | "business" }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const surface = surfaceForMode(mode);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ["cc-cms-docs", surface],
    queryFn: () => rawApi<DocList>("GET", `/admin/internal/control-center/cms/documents?surface=${encodeURIComponent(surface)}&limit=50`),
    retry: false,
  });

  const detail = useQuery({
    queryKey: ["cc-cms-doc", selectedId],
    enabled: Boolean(selectedId),
    queryFn: () => rawApi<DocDetail>("GET", `/admin/internal/control-center/cms/documents/${selectedId}`),
    retry: false,
  });

  const current = useMemo(() => {
    const versions = detail.data?.versions ?? [];
    const curVer = detail.data?.document?.currentVersion;
    return versions.find((v) => v.version === curVer) ?? versions[0];
  }, [detail.data]);

  // Remount editor when the loaded revision identity changes — initializes from payload without sync effects.
  const editorKey = selectedId
    ? `${selectedId}:${detail.data?.document?.currentVersion ?? 0}:${current?.checksum ?? "pending"}`
    : `draft:${surface}`;

  const docs = list.data?.items ?? [];
  const pageDocs = docs.filter((d) => (PAGE_TYPES as readonly string[]).includes(d.type));

  return (
    <section className="rounded-xl border p-4 space-y-4" data-testid="cc-cms-builder">
      <div>
        <h2 className="font-semibold">{t("controlCenter.content.builderTitle")}</h2>
        <p className="text-sm text-muted-foreground">{t("controlCenter.content.builderHint")}</p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[14rem_1fr]">
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">{t("controlCenter.content.builderDocuments")}</p>
          {list.isLoading ? <LoadingState label={t("controlCenter.content.loadingCatalogue")} /> : null}
          <ul className="space-y-1 max-h-64 overflow-auto text-sm" data-testid="cc-cms-builder-doc-list">
            {pageDocs.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  className={`w-full rounded-md border px-2 py-1 text-start ${selectedId === d.id ? "bg-accent" : ""}`}
                  onClick={() => setSelectedId(d.id)}
                  data-testid={`cc-cms-doc-${d.id}`}
                >
                  <span className="font-mono text-xs">{d.slug}</span>
                  <span className="ms-2 text-muted-foreground">{d.status}</span>
                </button>
              </li>
            ))}
            {!list.isLoading && pageDocs.length === 0 ? (
              <li className="text-muted-foreground text-xs">{t("controlCenter.content.builderEmpty")}</li>
            ) : null}
          </ul>
        </div>

        <CmsDocumentEditor
          key={editorKey}
          mode={mode}
          surface={surface}
          selectedId={selectedId}
          setSelectedId={setSelectedId}
          document={detail.data?.document}
          payload={current?.payload}
          previewToken={current?.previewToken}
          versions={detail.data?.versions}
          onInvalidate={() => {
            void qc.invalidateQueries({ queryKey: ["cc-cms-docs", surface] });
            void qc.invalidateQueries({ queryKey: ["cc-cms-doc", selectedId] });
          }}
        />
      </div>
    </section>
  );
}

function CmsDocumentEditor({
  mode,
  surface,
  selectedId,
  setSelectedId,
  document,
  payload,
  previewToken,
  versions,
  onInvalidate,
}: {
  mode: "governance" | "marketplace" | "business";
  surface: string;
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  document?: DocDetail["document"];
  payload?: CmsPayload;
  previewToken?: string | null;
  versions?: DocDetail["versions"];
  onInvalidate: () => void;
}) {
  const { t } = useTranslation();
  const blockIdSeq = useRef(0);
  const [locale, setLocale] = useState<"en" | "ar">("en");
  const [slug, setSlug] = useState(() => document?.slug ?? "new-page");
  const [titleEn, setTitleEn] = useState(() => String(payload?.locales?.en?.title ?? ""));
  const [titleAr, setTitleAr] = useState(() => String(payload?.locales?.ar?.title ?? ""));
  const [reason, setReason] = useState("editor save");
  const [blocks, setBlocks] = useState<CmsBlock[]>(() => (Array.isArray(payload?.blocks) ? payload!.blocks! : []));
  const [scheduleAt, setScheduleAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);

  const fail = (e: unknown) => {
    const err = e as { code?: string; message?: string };
    setError(err.code ? `${err.code}: ${err.message ?? ""}` : String(err.message ?? e));
  };

  const createMut = useMutation({
    mutationFn: async () => {
      setError(null);
      return rawApi<DocDetail>("POST", "/admin/internal/control-center/cms/documents", {
        type: defaultType(mode),
        slug,
        surface,
        market: "EG",
        reason,
        payload: {
          locales: {
            ...(titleEn ? { en: { title: titleEn, summary: titleEn } } : {}),
            ...(titleAr ? { ar: { title: titleAr, summary: titleAr } } : {}),
            ...(!titleEn && !titleAr ? { en: { title: slug, summary: slug } } : {}),
          },
          blocks,
        },
      });
    },
    onSuccess: (r) => {
      const id = (r as { document?: { id?: string } }).document?.id;
      if (id) setSelectedId(id);
      onInvalidate();
    },
    onError: fail,
  });

  const saveDraftMut = useMutation({
    mutationFn: async () => {
      if (!selectedId) throw new Error("no document");
      setError(null);
      return rawApi("PATCH", `/admin/internal/control-center/cms/documents/${selectedId}`, {
        reason,
        payload: {
          locales: {
            en: { title: titleEn || slug, summary: titleEn || slug },
            ...(titleAr ? { ar: { title: titleAr, summary: titleAr } } : {}),
          },
          blocks,
        },
      });
    },
    onSuccess: () => onInvalidate(),
    onError: fail,
  });

  const blocksMut = useMutation({
    mutationFn: async (ops: unknown[]) => {
      if (!selectedId) throw new Error("no document");
      setError(null);
      return rawApi<{ blocks?: CmsBlock[] }>("POST", `/admin/internal/control-center/cms/documents/${selectedId}/blocks`, {
        reason,
        ops,
      });
    },
    onSuccess: (r) => {
      if (Array.isArray(r.blocks)) setBlocks(r.blocks);
      onInvalidate();
    },
    onError: fail,
  });

  const workflowMut = useMutation({
    mutationFn: async ({ action, publishAt }: { action: string; publishAt?: string }) => {
      if (!selectedId) throw new Error("no document");
      setError(null);
      const body =
        action === "schedule"
          ? { publishAt: publishAt ?? scheduleAt }
          : action === "reject" || action === "withdraw"
            ? { note: reason, reason }
            : action === "restore"
              ? { version: document?.publishedVersion ?? 1, reason }
              : {};
      return rawApi("POST", `/admin/internal/control-center/cms/documents/${selectedId}/${action}`, body);
    },
    onSuccess: (_r, vars) => {
      onInvalidate();
      if (vars.action === "preview") {
        void previewToken;
        setPreviewHtml(buildLocalPreview(blocks, locale, titleEn || titleAr || slug));
      }
    },
    onError: fail,
  });

  const restoreMut = useMutation({
    mutationFn: async (version: number) => {
      if (!selectedId) throw new Error("no document");
      setError(null);
      return rawApi("POST", `/admin/internal/control-center/cms/documents/${selectedId}/restore`, { version, reason });
    },
    onSuccess: () => onInvalidate(),
    onError: fail,
  });

  const addBlock = (type: string) => {
    const block: CmsBlock = {
      id: newBlockId(blockIdSeq),
      type,
      props: defaultProps(type),
    };
    if (!selectedId) {
      setBlocks((b) => [...b, block]);
      return;
    }
    blocksMut.mutate([{ op: "add", block }]);
  };

  const updateBlockProp = (index: number, key: string, value: unknown) => {
    setBlocks((prev) => {
      const next = [...prev];
      const cur = next[index];
      if (!cur) return prev;
      next[index] = { ...cur, props: { ...cur.props, [key]: value } };
      return next;
    });
  };

  const runWorkflow = (action: string) => {
    if (action === "schedule" && !scheduleAt) {
      setError("PUBLISH_AT_REQUIRED: pick a schedule time before scheduling");
      return;
    }
    workflowMut.mutate({ action });
  };

  return (
    <div className="space-y-3">
      {error ? (
        <p className="text-sm text-destructive" role="alert" data-testid="cc-cms-builder-error">
          {error}
        </p>
      ) : null}

      <div className="space-y-2 border-b pb-3">
        <label className="text-xs block">
          {t("controlCenter.content.builderSlug")}
          <Input className="mt-1" dir="ltr" value={slug} onChange={(e) => setSlug(e.target.value)} data-testid="cc-cms-builder-slug" />
        </label>
        {!selectedId ? (
          <Button size="sm" disabled={createMut.isPending} onClick={() => createMut.mutate()} data-testid="cc-cms-builder-create">
            {t("controlCenter.content.builderCreate")}
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2 items-end">
        <label className="text-xs">
          EN title
          <Input className="mt-1 w-48" value={titleEn} onChange={(e) => setTitleEn(e.target.value)} data-testid="cc-cms-title-en" />
        </label>
        <label className="text-xs">
          AR title
          <Input className="mt-1 w-48" dir="rtl" value={titleAr} onChange={(e) => setTitleAr(e.target.value)} data-testid="cc-cms-title-ar" />
        </label>
        <label className="text-xs">
          {t("controlCenter.content.builderReason")}
          <Input className="mt-1 w-40" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="cc-cms-reason" />
        </label>
        <div className="flex gap-1">
          <Button type="button" size="sm" variant={locale === "en" ? "default" : "outline"} onClick={() => setLocale("en")}>
            EN
          </Button>
          <Button type="button" size="sm" variant={locale === "ar" ? "default" : "outline"} onClick={() => setLocale("ar")}>
            AR
          </Button>
        </div>
        <Button size="sm" disabled={!selectedId || saveDraftMut.isPending} onClick={() => saveDraftMut.mutate()} data-testid="cc-cms-save-draft">
          {t("controlCenter.content.builderSaveDraft")}
        </Button>
      </div>

      <div className="flex flex-wrap gap-1" data-testid="cc-cms-block-palette">
        {BLOCK_TYPES.map((type) => (
          <Button key={type} type="button" size="sm" variant="outline" onClick={() => addBlock(type)} data-testid={`cc-cms-add-${type}`}>
            + {type}
          </Button>
        ))}
      </div>

      <ol className="space-y-3" data-testid="cc-cms-block-list">
        {blocks.map((b, index) => (
          <li key={b.id ?? `${b.type}-${index}`} className="rounded-lg border p-3 space-y-2" data-testid={`cc-cms-block-${index}`}>
            <div className="flex flex-wrap items-center gap-2 justify-between">
              <span className="font-mono text-xs">{b.type}</span>
              <div className="flex gap-1">
                <Button type="button" size="sm" variant="ghost" disabled={index === 0 || !selectedId || blocksMut.isPending} aria-label={t("controlCenter.content.builderMoveUp")} onClick={() => blocksMut.mutate([{ op: "reorder", from: index, to: index - 1 }])}>
                  ↑
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={index >= blocks.length - 1 || !selectedId || blocksMut.isPending} aria-label={t("controlCenter.content.builderMoveDown")} onClick={() => blocksMut.mutate([{ op: "reorder", from: index, to: index + 1 }])}>
                  ↓
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={!selectedId || blocksMut.isPending} onClick={() => blocksMut.mutate([{ op: "duplicate", index }])}>
                  {t("controlCenter.content.builderDuplicate")}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={!selectedId || blocksMut.isPending} onClick={() => blocksMut.mutate([{ op: "remove", index }])}>
                  {t("controlCenter.content.builderRemove")}
                </Button>
              </div>
            </div>
            <BlockFields block={b} locale={locale} onChange={(key, value) => updateBlockProp(index, key, value)} />
          </li>
        ))}
        {blocks.length === 0 ? <li className="text-sm text-muted-foreground">{t("controlCenter.content.builderNoBlocks")}</li> : null}
      </ol>

      {selectedId ? (
        <div className="flex flex-wrap gap-2 border-t pt-3" data-testid="cc-cms-workflow">
          {WORKFLOW_WRITE.map((action) => (
            <Button key={action} size="sm" variant="outline" disabled={workflowMut.isPending} onClick={() => runWorkflow(action)} data-testid={`cc-cms-wf-${action}`}>
              {action}
            </Button>
          ))}
          {WORKFLOW_APPROVE.map((action) => (
            <Button key={action} size="sm" variant="outline" disabled={workflowMut.isPending} onClick={() => runWorkflow(action)} data-testid={`cc-cms-wf-${action}`}>
              {action}
            </Button>
          ))}
          <label className="text-xs flex items-center gap-1">
            schedule
            <Input
              className="w-52"
              dir="ltr"
              type="datetime-local"
              value={scheduleAt}
              onChange={(e) => {
                const raw = e.target.value;
                setScheduleAt(raw ? new Date(raw).toISOString() : "");
              }}
            />
          </label>
        </div>
      ) : null}

      {versions?.length ? (
        <div className="border-t pt-3 space-y-2" data-testid="cc-cms-versions">
          <p className="text-xs font-medium text-muted-foreground">{t("controlCenter.content.builderVersions")}</p>
          <ul className="flex flex-wrap gap-2 text-xs">
            {versions.map((v) => (
              <li key={v.version} className="rounded-md border px-2 py-1">
                v{v.version} · {v.status}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="ms-1 h-6"
                  disabled={restoreMut.isPending}
                  onClick={() => restoreMut.mutate(v.version)}
                  data-testid={`cc-cms-restore-${v.version}`}
                >
                  {t("controlCenter.content.builderRestore")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {previewHtml ? (
        <div className="border-t pt-3 space-y-2" data-testid="cc-cms-preview">
          <p className="text-xs font-medium text-muted-foreground">{t("controlCenter.content.builderPreview")}</p>
          <iframe title={t("controlCenter.content.builderPreview")} className="w-full h-64 rounded-md border bg-background" srcDoc={previewHtml} sandbox="" />
          <p className="text-xs text-muted-foreground">{t("controlCenter.content.builderPreviewNote")}</p>
        </div>
      ) : null}
    </div>
  );
}

function defaultProps(type: string): Record<string, unknown> {
  switch (type) {
    case "hero":
      return { heading: { en: "Welcome", ar: "مرحباً" }, subheading: { en: "", ar: "" }, ctaLabel: { en: "Learn more", ar: "اعرف أكثر" }, ctaHref: "/en/eg" };
    case "heading":
      return { text: { en: "Section", ar: "قسم" }, level: 2 };
    case "richText":
      return { bodyHtml: { en: "<p></p>", ar: "<p></p>" } };
    case "cta":
    case "button":
    case "link":
      return { label: { en: "Continue", ar: "متابعة" }, href: "/en/eg" };
    case "image":
      return { alt: { en: "Image", ar: "صورة" } };
    case "faqList":
      return { items: [{ question: { en: "Question?", ar: "سؤال؟" }, answerHtml: { en: "<p>Answer</p>", ar: "<p>إجابة</p>" } }] };
    case "testimonials":
      return { items: [{ quote: { en: "Great care", ar: "رعاية ممتازة" }, author: { en: "Patient", ar: "مريض" } }] };
    case "pricing":
      return { items: [{ name: { en: "Plan", ar: "خطة" }, priceLabel: { en: "Contact us", ar: "تواصل معنا" }, ctaHref: "/en/eg", ctaLabel: { en: "Choose", ar: "اختر" } }] };
    case "seo":
      return { seoTitle: { en: "", ar: "" }, seoDescription: { en: "", ar: "" } };
    default:
      return {};
  }
}

function BlockFields({
  block,
  locale,
  onChange,
}: {
  block: CmsBlock;
  locale: "en" | "ar";
  onChange: (key: string, value: unknown) => void;
}) {
  const p = block.props;
  if (block.type === "hero") {
    return (
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="heading" value={localeString(p.heading, locale)} onChange={(v) => onChange("heading", setLocaleString(p.heading, locale, v))} />
        <Field label="subheading" value={localeString(p.subheading, locale)} onChange={(v) => onChange("subheading", setLocaleString(p.subheading, locale, v))} />
        <Field label="ctaLabel" value={localeString(p.ctaLabel, locale)} onChange={(v) => onChange("ctaLabel", setLocaleString(p.ctaLabel, locale, v))} />
        <Field label="ctaHref" value={String(p.ctaHref ?? "")} onChange={(v) => onChange("ctaHref", v)} dir="ltr" />
        <Field label="imageAssetId" value={String(p.imageAssetId ?? "")} onChange={(v) => onChange("imageAssetId", v)} dir="ltr" />
      </div>
    );
  }
  if (block.type === "heading") {
    return (
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="text" value={localeString(p.text, locale)} onChange={(v) => onChange("text", setLocaleString(p.text, locale, v))} />
        <Field label="level" value={String(p.level ?? 2)} onChange={(v) => onChange("level", Number(v) === 3 ? 3 : 2)} dir="ltr" />
      </div>
    );
  }
  if (block.type === "richText") {
    return <Field label="bodyHtml" value={localeString(p.bodyHtml ?? p.html, locale)} onChange={(v) => onChange("bodyHtml", setLocaleString(p.bodyHtml ?? p.html, locale, v))} />;
  }
  if (block.type === "cta" || block.type === "button" || block.type === "link") {
    return (
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="label" value={localeString(p.label, locale)} onChange={(v) => onChange("label", setLocaleString(p.label, locale, v))} />
        <Field label="href" value={String(p.href ?? "")} onChange={(v) => onChange("href", v)} dir="ltr" />
      </div>
    );
  }
  if (block.type === "image") {
    return (
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="assetId" value={String(p.assetId ?? "")} onChange={(v) => onChange("assetId", v)} dir="ltr" />
        <Field label="alt" value={localeString(p.alt, locale)} onChange={(v) => onChange("alt", setLocaleString(p.alt, locale, v))} />
      </div>
    );
  }
  if (block.type === "faqList" || block.type === "testimonials" || block.type === "pricing") {
    return (
      <p className="text-xs text-muted-foreground" data-testid="cc-cms-structured-block">
        {block.type}: {Array.isArray(p.items) ? p.items.length : 0} items (edit via save draft JSON props; constrained schema)
      </p>
    );
  }
  if (block.type === "seo") {
    return (
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="seoTitle" value={localeString(p.seoTitle, locale)} onChange={(v) => onChange("seoTitle", setLocaleString(p.seoTitle, locale, v))} />
        <Field label="seoDescription" value={localeString(p.seoDescription, locale)} onChange={(v) => onChange("seoDescription", setLocaleString(p.seoDescription, locale, v))} />
      </div>
    );
  }
  return null;
}

function Field({
  label,
  value,
  onChange,
  dir,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  dir?: "ltr" | "rtl";
}) {
  return (
    <label className="text-xs block">
      {label}
      <Input className="mt-1" dir={dir} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function buildLocalPreview(blocks: CmsBlock[], locale: "en" | "ar", title: string): string {
  const dir = locale === "ar" ? "rtl" : "ltr";
  const body = blocks
    .map((b) => {
      if (b.type === "heading") return `<h2>${escapeHtml(localeString(b.props.text, locale))}</h2>`;
      if (b.type === "richText") return localeString(b.props.bodyHtml ?? b.props.html, locale);
      if (b.type === "hero") return `<h2>${escapeHtml(localeString(b.props.heading, locale))}</h2><p>${escapeHtml(localeString(b.props.subheading, locale))}</p>`;
      if (b.type === "cta" || b.type === "button" || b.type === "link") {
        return `<p><a href="${escapeHtml(String(b.props.href ?? "#"))}">${escapeHtml(localeString(b.props.label, locale))}</a></p>`;
      }
      return `<p class="muted">${escapeHtml(b.type)}</p>`;
    })
    .join("");
  return `<!DOCTYPE html><html lang="${locale}" dir="${dir}"><head><meta charset="utf-8"/><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui;padding:1rem;background:#f7f7f5;color:#111}a{color:#0b57d0}.muted{color:#666;font-size:12px}</style>
</head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
