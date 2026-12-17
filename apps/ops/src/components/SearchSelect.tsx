import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export interface SelectItem { value: string; label: string; hint?: string; badge?: string }
interface Props {
  id: string; label: string; items: SelectItem[]; selected: SelectItem | null; onSelect: (item: SelectItem | null) => void;
  onSearch: (q: string) => void; loading?: boolean; error?: boolean; onRetry?: () => void; hasMore?: boolean; onMore?: () => void; disabled?: boolean; searchPlaceholder?: string;
}

/** Searchable select (WAI-ARIA combobox + listbox): the operator searches and picks, the stored value always comes from the list. Loading, empty and error states are announced. */
export function SearchSelect({ id, label, items, selected, onSelect, onSearch, loading, error, onRetry, hasMore, onMore, disabled, searchPlaceholder }: Props) {
  const { t } = useTranslation();
  const listId = useId(); const [q, setQ] = useState(""); const [open, setOpen] = useState(false); const [active, setActive] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const search = (v: string) => { setQ(v); setOpen(true); setActive(0); clearTimeout(timer.current); timer.current = setTimeout(() => onSearch(v.trim()), 250); };
  const pick = (it: SelectItem) => { onSelect(it); setOpen(false); setQ(""); };
  if (selected) {
    return (
      <div className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-input bg-card px-3 py-2 text-sm" data-testid={`${id}-selected`}>
        <span id={id} role="group" aria-label={label}><b>{selected.label}</b>{selected.hint ? <span className="ms-2 text-xs text-muted-foreground" dir="ltr">{selected.hint}</span> : null}</span>
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onSelect(null)} aria-label={t("flags.form.changeX", { label })}>{t("flags.form.change")}</Button>
      </div>
    );
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, items.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter" && open && items[active]) { e.preventDefault(); pick(items[active]!); }
    else if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); }
  };
  return (
    <div className="relative">
      <Input id={id} role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={open && items[active] ? `${listId}-${active}` : undefined} aria-label={label}
        value={q} onChange={(e) => search(e.target.value)} onFocus={() => setOpen(true)} onKeyDown={onKey} disabled={disabled} placeholder={searchPlaceholder ?? t("flags.form.searchToPick")} autoComplete="off" />
      {open && (
        <ul id={listId} role="listbox" aria-label={label} className="absolute inset-x-0 z-50 mt-1 max-h-60 overflow-y-auto rounded-xl border border-input bg-popover p-1 text-sm shadow-lg" data-testid={`${id}-list`}>
          {items.map((it, i) => (
            <li key={it.value} id={`${listId}-${i}`} role="option" aria-selected={i === active} className={`flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 ${i === active ? "bg-accent" : ""}`}
              onMouseDown={(e) => { e.preventDefault(); pick(it); }} onMouseEnter={() => setActive(i)} data-testid={`${id}-opt-${it.value}`}>
              <span>{it.label}{it.hint ? <span className="ms-2 text-xs text-muted-foreground" dir="ltr">{it.hint}</span> : null}</span>{it.badge ? <span className="rounded-full bg-warning-soft px-2 text-xs">{it.badge}</span> : null}
            </li>
          ))}
          {loading && <li role="status" className="px-3 py-2 text-muted-foreground">{t("states.loading")}</li>}
          {error && <li role="alert" className="flex items-center justify-between gap-2 px-3 py-2 text-destructive">{t("flags.form.loadFailed")}{onRetry && <Button type="button" size="sm" variant="outline" onMouseDown={(e) => e.preventDefault()} onClick={onRetry}>{t("states.retry")}</Button>}</li>}
          {!loading && !error && items.length === 0 && <li role="status" className="px-3 py-2 text-muted-foreground">{t("flags.form.noMatches")}</li>}
          {hasMore && !loading && <li><Button type="button" size="sm" variant="ghost" className="w-full" onMouseDown={(e) => e.preventDefault()} onClick={onMore}>{t("flags.form.loadMore")}</Button></li>}
        </ul>
      )}
    </div>
  );
}
