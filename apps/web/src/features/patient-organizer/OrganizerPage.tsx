import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Archive, CalendarClock, Download, Eye, FilePlus2, FolderHeart, Link2Off, Pencil, Plus, ShieldAlert, Stethoscope, Trash2, UserX } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CardSkeleton, EmptyState, ErrorState, UnavailableState } from "@/components/states";
import { PageHeader } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { formatBytes, formatDate, formatDateTime } from "@/lib/format";
import "./organizer-i18n";
import {
  newRequestId, op, uploadResumable, useAppts, useContacts, useItems, useOrganizerMutation, useOverview, type Appt, type Contact, type OItem, type Subject, type UploadPlan,
} from "./organizer-api";

const CATS = ["EXTERNAL_REPORT", "LAB_RESULT", "PRESCRIPTION_IMAGE", "IMAGING_REPORT", "INSURANCE_CARD", "PERSONAL_NOTE", "MEDICATION_LIST", "FAMILY_DOCUMENT", "OTHER"] as const;
const TEXT_CATS = ["PERSONAL_NOTE", "MEDICATION_LIST"];
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ["application/pdf", "image/jpeg", "image/png"];
const sel = "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm";

const errText = (t: (k: string) => string, e: unknown) => (e instanceof ApiError && e.status === 403 ? t("organizer.errors.forbidden") : typeof navigator !== "undefined" && !navigator.onLine ? t("organizer.errors.offline") : t("organizer.errors.generic"));
const personLabel = (s: Subject, t: (k: string) => string) => (s.ref === "SELF" ? t("organizer.self") : s.label);

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return <div className="space-y-1"><Label htmlFor={id}>{label}</Label>{children}</div>;
}

/** Trust labels are always shown together: origin, verification and (if not you) who uploaded. Never colour alone. */
function Labels({ item }: { item: OItem }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap gap-1" data-testid="item-labels">
      <Badge variant="secondary">{t(`organizer.origin.${item.label.origin}`)}</Badge>
      <Badge variant={item.label.verification === "UNVERIFIED" ? "outline" : "default"}>{t(`organizer.verify.${item.label.verification}`)}</Badge>
      {item.label.uploadedBy === "OTHER" && <Badge variant="outline">{t("organizer.uploadedBy.OTHER")}</Badge>}
      {item.status !== "ACTIVE" && <Badge variant="destructive">{t(`organizer.status.${item.status}`)}</Badge>}
    </div>
  );
}

type AddProps = { open: boolean; onClose: () => void; subjects: Subject[]; contacts: Contact[]; initial?: OItem };
/** The form mounts fresh each time it opens, so no reset effect is needed. */
function AddDialog(p: AddProps) { return p.open ? <AddForm {...p} /> : null; }
function AddForm({ open, onClose, subjects, contacts, initial }: AddProps) {
  const { t } = useTranslation();
  const create = useOrganizerMutation(op.createItem);
  const update = useOrganizerMutation(op.updateItem);
  const [category, setCategory] = useState<string>(initial?.category ?? "EXTERNAL_REPORT");
  const [title, setTitle] = useState(initial?.title ?? ""); const [date, setDate] = useState(initial?.docDate?.slice(0, 10) ?? ""); const [subject, setSubject] = useState(initial?.subjectRef ?? "SELF"); const [contactId, setContactId] = useState(initial?.contactId ?? "");
  const [tags, setTags] = useState(initial?.tags.join(", ") ?? ""); const [note, setNote] = useState(""); const [text, setText] = useState(""); const [source, setSource] = useState("PATIENT_ENTERED");
  const [file, setFile] = useState<File | null>(null); const [err, setErr] = useState<string | null>(null);
  const [progress, setProgress] = useState<[number, number] | null>(null); const [failedPlan, setFailedPlan] = useState<UploadPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const isText = TEXT_CATS.includes(category);
  const pick = (f: File | null) => {
    setErr(null); setFile(null);
    if (!f) return;
    if (!TYPES.includes(f.type)) return setErr(t("organizer.add.badType"));
    if (f.size > MAX_BYTES) return setErr(t("organizer.add.tooBig"));
    setFile(f);
  };
  const finish = () => { toast.success(t("organizer.add.saved")); onClose(); };
  const meta = () => ({ category, title: title.trim(), subjectRef: subject, docDate: date || undefined, contactId: contactId || undefined, tags: tags.split(",").map((x) => x.trim()).filter(Boolean), note: note.trim() || undefined, source });
  const run = async (plan?: UploadPlan) => {
    if (submitting.current) return; // repeated submit is ignored
    submitting.current = true; setBusy(true); setErr(null);
    try {
      if (initial) { await update.mutateAsync({ id: initial.id, body: { title: title.trim(), category, docDate: date || null, contactId: contactId || null, tags: meta().tags, ...(note.trim() ? { note: note.trim() } : {}) } }); onClose(); return; }
      if (isText) { await create.mutateAsync({ ...meta(), text, clientRequestId: newRequestId() }); return finish(); }
      const p = plan ?? { file: file!, clientRequestId: newRequestId(), meta: meta() };
      setFailedPlan(null);
      try { await uploadResumable(p, (d, tot) => setProgress([d, tot])); finish(); }
      catch (e) { if (!(e instanceof ApiError) || e.status >= 500) setFailedPlan(p); throw e; }
    } catch (e) { setErr(errText(t, e)); }
    finally { submitting.current = false; setBusy(false); }
  };
  const check = () => {
    if (!title.trim()) return setErr(t("organizer.add.needTitle"));
    if (!initial && !isText && !file) return setErr(t("organizer.add.needFile"));
    if (!initial && isText && !text.trim()) return setErr(t("organizer.add.needTitle"));
    void run();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{initial ? t("organizer.item.edit") : t("organizer.add.title")}</DialogTitle><DialogDescription>{t("organizer.hint")}</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <Field id="o-cat" label={t("organizer.add.category")}>
            <select id="o-cat" className={sel} value={category} onChange={(e) => setCategory(e.target.value)} disabled={!!initial}>{CATS.map((c) => <option key={c} value={c}>{t(`organizer.cat.${c}`)}</option>)}</select>
          </Field>
          <Field id="o-title" label={t("organizer.add.titleField")}><Input id="o-title" value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} /></Field>
          {!initial && (isText
            ? <Field id="o-text" label={t("organizer.add.text")}><textarea id="o-text" className={`${sel} h-28 py-2`} value={text} maxLength={20000} onChange={(e) => setText(e.target.value)} /></Field>
            : <Field id="o-file" label={t("organizer.add.file")}><Input id="o-file" type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={(e) => pick(e.target.files?.[0] ?? null)} /></Field>)}
          <Field id="o-date" label={t("organizer.add.date")}><Input id="o-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          {subjects.length > 1 && !initial && (
            <Field id="o-person" label={t("organizer.add.person")}><select id="o-person" className={sel} value={subject} onChange={(e) => setSubject(e.target.value)}>{subjects.map((s) => <option key={s.ref} value={s.ref}>{personLabel(s, t)}</option>)}</select></Field>
          )}
          <Field id="o-doc" label={t("organizer.add.doctor")}>
            <select id="o-doc" className={sel} value={contactId} onChange={(e) => setContactId(e.target.value)}><option value="">{t("organizer.none")}</option>{contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          </Field>
          {!initial && !isText && (
            <Field id="o-src" label={t("organizer.add.source")}><select id="o-src" className={sel} value={source} onChange={(e) => setSource(e.target.value)}><option value="PATIENT_ENTERED">{t("organizer.add.src.PATIENT_ENTERED")}</option><option value="IMPORTED">{t("organizer.add.src.IMPORTED")}</option></select></Field>
          )}
          <Field id="o-tags" label={t("organizer.add.tags")}><Input id="o-tags" value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
          <Field id="o-note" label={t("organizer.add.note")}><textarea id="o-note" className={`${sel} h-20 py-2`} value={note} maxLength={20000} onChange={(e) => setNote(e.target.value)} /></Field>
          <div aria-live="polite" className="min-h-5 text-sm">
            {progress && busy && <span>{t("organizer.add.progress", { done: progress[0], total: progress[1] })}</span>}
            {err && <span role="alert" className="text-destructive">{err}</span>}
            {failedPlan && !busy && <Button variant="outline" size="sm" className="ms-2" onClick={() => void run(failedPlan)} data-testid="resume-upload">{t("organizer.add.resume")}</Button>}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("organizer.add.cancel")}</Button>
          <Button disabled={busy} onClick={check} data-testid="save-item">{busy ? t("organizer.add.saving") : t("organizer.add.save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Preview({ item, onClose }: { item: OItem | null; onClose: () => void }) { return item ? <PreviewBody key={item.id} item={item} onClose={onClose} /> : null; }
function PreviewBody({ item, onClose }: { item: OItem; onClose: () => void }) {
  const { t } = useTranslation();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false; let made: string | null = null;
    if (item.hasFile && item.status === "ACTIVE") op.contentBlob(item.id).then((b) => { if (cancelled) return; made = URL.createObjectURL(b); setUrl(made); }).catch(() => toast.error(t("organizer.errors.generic")));
    return () => { cancelled = true; if (made) URL.revokeObjectURL(made); };
  }, [item, t]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{item.title}</DialogTitle><DialogDescription>{t("organizer.item.protected")}</DialogDescription></DialogHeader>
        <Labels item={item} />
        {url && item.mimeType === "application/pdf" && <iframe title={item.title} src={url} sandbox="" className="h-[60vh] w-full rounded border" />}
        {url && item.mimeType?.startsWith("image/") && <img alt={item.title} src={url} className="max-h-[60vh] w-full object-contain" />}
        <DialogFooter><Button variant="outline" onClick={onClose}>{t("organizer.item.close")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DocsTab({ subjects, contacts, onAdd }: { subjects: Subject[]; contacts: Contact[]; onAdd: () => void }) {
  const { t, i18n } = useTranslation();
  const [q, setQ] = useState(""); const [subject, setSubject] = useState(""); const [category, setCategory] = useState(""); const [contactId, setContactId] = useState(""); const [archived, setArchived] = useState(false);
  const [dq, setDq] = useState(""); useEffect(() => { const h = setTimeout(() => setDq(q), 250); return () => clearTimeout(h); }, [q]);
  const list = useItems({ q: dq || undefined, subject: subject || undefined, category: category || undefined, contactId: contactId || undefined, archived });
  const [preview, setPreview] = useState<OItem | null>(null); const [edit, setEdit] = useState<OItem | null>(null); const [del, setDel] = useState<OItem | null>(null); const [wrong, setWrong] = useState<OItem | null>(null);
  const archive = useOrganizerMutation(op.archive); const remove = useOrganizerMutation(op.remove); const flag = useOrganizerMutation(op.wrong); const resolve = useOrganizerMutation(op.resolve);
  const exp = useOrganizerMutation(op.exportAll);
  const fail = (e: unknown) => toast.error(errText(t, e));
  const doExport = () => exp.mutate(undefined, { onSuccess: (d) => { const a = document.createElement("a"); const u = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: "application/json" })); a.href = u; a.download = "kiorly-organizer-export.json"; a.click(); URL.revokeObjectURL(u); toast.success(t("organizer.exported")); }, onError: fail });
  const items = list.data?.items ?? [];
  const filtered = !!(q || subject || category || contactId);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" role="search">
        <div className="sm:col-span-2"><Label htmlFor="f-q" className="sr-only">{t("organizer.search")}</Label><Input id="f-q" type="search" placeholder={t("organizer.search")} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" /></div>
        {(list.data?.subjects.length ?? 1) > 1 && <div><Label htmlFor="f-p" className="sr-only">{t("organizer.filter.person")}</Label><select id="f-p" className={sel} value={subject} onChange={(e) => setSubject(e.target.value)}><option value="">{t("organizer.filter.person")}: {t("organizer.filter.all")}</option>{list.data!.subjects.map((s) => <option key={s.ref} value={s.ref}>{personLabel(s, t)}</option>)}</select></div>}
        <div><Label htmlFor="f-c" className="sr-only">{t("organizer.filter.category")}</Label><select id="f-c" className={sel} value={category} onChange={(e) => setCategory(e.target.value)}><option value="">{t("organizer.filter.category")}: {t("organizer.filter.all")}</option>{CATS.map((c) => <option key={c} value={c}>{t(`organizer.cat.${c}`)}</option>)}</select></div>
        {contacts.length > 0 && <div><Label htmlFor="f-d" className="sr-only">{t("organizer.filter.doctor")}</Label><select id="f-d" className={sel} value={contactId} onChange={(e) => setContactId(e.target.value)}><option value="">{t("organizer.filter.doctor")}: {t("organizer.filter.all")}</option>{contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />{t("organizer.filter.archived")}</label>
        <Button variant="outline" size="sm" onClick={doExport} disabled={exp.isPending}><Download className="me-1 h-4 w-4" aria-hidden />{t("organizer.export")}</Button>
        <Button size="sm" onClick={onAdd} className="ms-auto" data-testid="add-doc"><FilePlus2 className="me-1 h-4 w-4" aria-hidden />{t("organizer.empty.addDoc")}</Button>
      </div>
      {list.isLoading ? <CardSkeleton rows={3} /> : list.isError ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : items.length === 0 ? (
        <EmptyState icon={<FolderHeart aria-hidden />} title={filtered || archived ? t("organizer.filter.all") + ": 0" : t("organizer.empty.title")} hint={filtered ? undefined : t("organizer.empty.hint")} action={<Button onClick={onAdd}>{t("organizer.empty.addDoc")}</Button>} art={filtered ? "search" : "empty"} />
      ) : (
        <ul className="space-y-3">
          {items.map((it) => (
            <li key={it.id} className="rounded-lg border p-4" data-testid="org-item">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="font-medium break-words">{it.title}</h3>
                  <p className="text-sm text-muted-foreground">{t(`organizer.cat.${it.category}`)}{it.docDate ? ` · ${formatDate(it.docDate, i18n.language)}` : ""}{it.contactName ? ` · ${it.contactName}` : ""}{it.sizeBytes ? ` · ${formatBytes(it.sizeBytes, i18n.language)}` : ""}{it.version > 1 ? ` · ${t("organizer.item.version", { n: it.version })}` : ""}</p>
                </div>
              </div>
              <div className="mt-2"><Labels item={it} /></div>
              {it.quarantineReason && <p role="note" className="mt-2 text-sm text-destructive">{t(`organizer.quarantine.${it.quarantineReason}`, { defaultValue: t("organizer.status.QUARANTINED") })}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {it.status === "UNDER_REVIEW" ? (
                  <Button size="sm" variant="outline" onClick={() => setWrong(it)}><ShieldAlert className="me-1 h-4 w-4" aria-hidden />{t("organizer.item.wrongTitle")}</Button>
                ) : (
                  <>
                    {it.hasFile && it.status === "ACTIVE" && <Button size="sm" variant="outline" onClick={() => setPreview(it)}><Eye className="me-1 h-4 w-4" aria-hidden />{t("organizer.item.preview")}</Button>}
                    {it.status !== "QUARANTINED" && <Button size="sm" variant="outline" onClick={() => setEdit(it)}><Pencil className="me-1 h-4 w-4" aria-hidden />{t("organizer.item.edit")}</Button>}
                    {it.status !== "QUARANTINED" && <Button size="sm" variant="outline" onClick={() => archive.mutate({ id: it.id, archived: it.status !== "ARCHIVED" }, { onError: fail })}><Archive className="me-1 h-4 w-4" aria-hidden />{it.status === "ARCHIVED" ? t("organizer.item.restore") : t("organizer.item.archive")}</Button>}
                    {it.status === "ACTIVE" && <Button size="sm" variant="outline" onClick={() => flag.mutate(it.id, { onError: fail })}><UserX className="me-1 h-4 w-4" aria-hidden />{t("organizer.item.wrong")}</Button>}
                    {it.deletable && <Button size="sm" variant="outline" onClick={() => setDel(it)}><Trash2 className="me-1 h-4 w-4" aria-hidden />{t("organizer.item.delete")}</Button>}
                  </>
                )}
              </div>
              {!it.deletable && it.status !== "QUARANTINED" && it.label.origin !== "PATIENT_ENTERED" && <p className="mt-2 text-xs text-muted-foreground">{t("organizer.item.cantDelete")}</p>}
            </li>
          ))}
        </ul>
      )}
      <Preview item={preview} onClose={() => setPreview(null)} />
      <AddDialog open={!!edit} onClose={() => setEdit(null)} subjects={subjects} contacts={contacts} initial={edit ?? undefined} />
      <Dialog open={!!del} onOpenChange={(o) => !o && setDel(null)}>
        <DialogContent><DialogHeader><DialogTitle>{t("organizer.item.deleteTitle")}</DialogTitle><DialogDescription>{t("organizer.item.deleteBody")}</DialogDescription></DialogHeader>
          <DialogFooter><Button variant="outline" onClick={() => setDel(null)}>{t("organizer.add.cancel")}</Button><Button variant="destructive" data-testid="confirm-delete" onClick={() => del && remove.mutate(del.id, { onSuccess: () => setDel(null), onError: fail })}>{t("organizer.item.delete")}</Button></DialogFooter></DialogContent>
      </Dialog>
      <Dialog open={!!wrong} onOpenChange={(o) => !o && setWrong(null)}>
        <DialogContent><DialogHeader><DialogTitle>{t("organizer.item.wrongTitle")}</DialogTitle><DialogDescription>{t("organizer.item.wrongBody")}</DialogDescription></DialogHeader>
          <div className="flex flex-col gap-2">
            {(list.data?.subjects ?? []).filter((s) => s.ref !== wrong?.subjectRef).map((s) => <Button key={s.ref} variant="outline" onClick={() => wrong && resolve.mutate({ id: wrong.id, body: { action: "REASSIGN", subjectRef: s.ref } }, { onSuccess: () => setWrong(null), onError: fail })}>{t("organizer.item.reassign")}: {personLabel(s, t)}</Button>)}
            <Button onClick={() => wrong && resolve.mutate({ id: wrong.id, body: { action: "KEEP" } }, { onSuccess: () => setWrong(null), onError: fail })}>{t("organizer.item.keep")}</Button>
          </div></DialogContent>
      </Dialog>
    </div>
  );
}

function DoctorForm(p: { open: boolean; onClose: () => void }) { return p.open ? <DoctorFormBody {...p} /> : null; }
function DoctorFormBody({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const create = useOrganizerMutation(op.createContact);
  const [v, setV] = useState({ name: "", kind: "PRACTITIONER", specialty: "", phone: "", address: "", note: "" });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{t("organizer.doc.add")}</DialogTitle><DialogDescription>{t("organizer.doc.emptyHint")}</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <Field id="d-name" label={t("organizer.doc.name")}><Input id="d-name" value={v.name} maxLength={120} onChange={set("name")} /></Field>
          <Field id="d-kind" label={t("organizer.doc.kindLabel")}><select id="d-kind" className={sel} value={v.kind} onChange={set("kind")}><option value="PRACTITIONER">{t("organizer.doc.kind.PRACTITIONER")}</option><option value="FACILITY">{t("organizer.doc.kind.FACILITY")}</option></select></Field>
          <Field id="d-spec" label={t("organizer.doc.specialty")}><Input id="d-spec" value={v.specialty} onChange={set("specialty")} /></Field>
          <Field id="d-phone" label={t("organizer.doc.phone")}><Input id="d-phone" type="tel" value={v.phone} onChange={set("phone")} autoComplete="off" /></Field>
          <Field id="d-addr" label={t("organizer.doc.address")}><Input id="d-addr" value={v.address} onChange={set("address")} /></Field>
          <Field id="d-note" label={t("organizer.doc.note")}><textarea id="d-note" className={`${sel} h-20 py-2`} value={v.note} onChange={set("note")} /></Field>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>{t("organizer.add.cancel")}</Button>
          <Button disabled={!v.name.trim() || create.isPending} data-testid="save-doctor" onClick={() => create.mutate(v, { onSuccess: () => { toast.success(t("organizer.add.saved")); onClose(); }, onError: (e) => toast.error(errText(t, e)) })}>{t("organizer.add.save")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DoctorsTab() {
  const { t } = useTranslation();
  const list = useContacts();
  const [adding, setAdding] = useState(false); const [reqFor, setReqFor] = useState<Contact | null>(null); const [code, setCode] = useState("");
  const request = useOrganizerMutation(op.requestConnection); const reverse = useOrganizerMutation(op.reverse); const merge = useOrganizerMutation(op.merge); const del = useOrganizerMutation(op.deleteContact);
  const fail = (e: unknown) => toast.error(errText(t, e));
  const byId = useMemo(() => new Map((list.data?.contacts ?? []).map((c) => [c.id, c])), [list.data]);
  const contacts = list.data?.contacts ?? [];
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button size="sm" onClick={() => setAdding(true)} data-testid="add-doctor"><Plus className="me-1 h-4 w-4" aria-hidden />{t("organizer.doc.add")}</Button></div>
      {(list.data?.duplicates ?? []).map((g) => (
        <div key={g.join("|")} role="status" className="rounded-lg border border-amber-500 p-3 text-sm">
          <p>{t("organizer.doc.duplicates")} {g.map((id) => byId.get(id)?.name).filter(Boolean).join(" / ")}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => g[1] && g[0] && merge.mutate({ id: g[1], intoId: g[0] }, { onError: fail })}>{t("organizer.doc.merge")}</Button>
        </div>
      ))}
      {list.isLoading ? <CardSkeleton rows={2} /> : list.isError ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : contacts.length === 0 ? (
        <EmptyState icon={<Stethoscope aria-hidden />} title={t("organizer.doc.emptyTitle")} hint={t("organizer.doc.emptyHint")} action={<Button onClick={() => setAdding(true)}>{t("organizer.empty.addDoctor")}</Button>} />
      ) : (
        <ul className="space-y-3">
          {contacts.map((c) => (
            <li key={c.id} className="rounded-lg border p-4" data-testid="doctor">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div><h3 className="font-medium">{c.name}</h3><p className="text-sm text-muted-foreground">{[c.specialty, c.phone, c.address].filter(Boolean).join(" · ")}</p></div>
                <Badge variant={c.connection === "VERIFIED_CONNECTION" ? "default" : "secondary"}>{t(`organizer.conn.${c.connection}`)}</Badge>
              </div>
              <p className="mt-2 text-sm">{t(`organizer.conn.explain.${c.connection}`)}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {c.connection === "SAVED_PRIVATELY" && <Button size="sm" variant="outline" onClick={() => { setReqFor(c); setCode(""); }}>{t("organizer.conn.request")}</Button>}
                {c.connection !== "SAVED_PRIVATELY" && <Button size="sm" variant="outline" onClick={() => reverse.mutate(c.id, { onSuccess: () => toast.success(t("organizer.conn.reversed")), onError: fail })}><Link2Off className="me-1 h-4 w-4" aria-hidden />{t("organizer.conn.reverse")}</Button>}
                {c.connection === "SAVED_PRIVATELY" && <Button size="sm" variant="outline" onClick={() => del.mutate(c.id, { onError: fail })}><Trash2 className="me-1 h-4 w-4" aria-hidden />{t("organizer.doc.delete")}</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <DoctorForm open={adding} onClose={() => setAdding(false)} />
      <Dialog open={!!reqFor} onOpenChange={(o) => !o && setReqFor(null)}>
        <DialogContent><DialogHeader><DialogTitle>{t("organizer.conn.request")}</DialogTitle><DialogDescription>{t("organizer.conn.explain.CONNECTION_REQUESTED")}</DialogDescription></DialogHeader>
          <Field id="c-code" label={t("organizer.conn.providerCode")}><Input id="c-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" /></Field>
          <DialogFooter><Button variant="outline" onClick={() => setReqFor(null)}>{t("organizer.add.cancel")}</Button>
            <Button disabled={!code.trim()} onClick={() => reqFor && request.mutate({ id: reqFor.id, providerRef: code.trim() }, { onSuccess: () => { toast.success(t("organizer.conn.requested")); setReqFor(null); }, onError: fail })}>{t("organizer.conn.send")}</Button></DialogFooter></DialogContent>
      </Dialog>
    </div>
  );
}

function ApptsTab({ subjects, contacts }: { subjects: Subject[]; contacts: Contact[] }) {
  const { t, i18n } = useTranslation();
  const list = useAppts();
  const create = useOrganizerMutation(op.createAppt); const update = useOrganizerMutation(op.updateAppt);
  const [open, setOpen] = useState(false); const [f, setF] = useState({ title: "", startsAt: "", place: "", note: "", contactId: "", subjectRef: "SELF" });
  const fail = (e: unknown) => toast.error(errText(t, e));
  const rows: Appt[] = list.data?.appointments ?? [];
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("organizer.appt.explain")}</p>
      <div className="flex justify-end"><Button size="sm" onClick={() => setOpen(true)} data-testid="add-appt"><CalendarClock className="me-1 h-4 w-4" aria-hidden />{t("organizer.appt.add")}</Button></div>
      {list.isLoading ? <CardSkeleton rows={2} /> : list.isError ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : rows.length === 0 ? (
        <EmptyState icon={<CalendarClock aria-hidden />} title={t("organizer.appt.emptyTitle")} hint={t("organizer.appt.emptyHint")} action={<Button onClick={() => setOpen(true)}>{t("organizer.empty.addAppt")}</Button>} />
      ) : (
        <ul className="space-y-3">{rows.map((a) => (
          <li key={a.id} className="rounded-lg border p-4" data-testid="appt">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">{a.title}</h3><div className="flex gap-1"><Badge variant="outline">{t("organizer.appt.badge")}</Badge><Badge variant="secondary">{t(`organizer.appt.status.${a.status}`)}</Badge></div></div>
            <p className="text-sm text-muted-foreground">{formatDateTime(a.startsAt, i18n.language)}{a.place ? ` · ${a.place}` : ""}</p>
            {a.status === "PLANNED" && <div className="mt-2 flex gap-2"><Button size="sm" variant="outline" onClick={() => update.mutate({ id: a.id, body: { status: "DONE" } }, { onError: fail })}>{t("organizer.appt.done")}</Button><Button size="sm" variant="outline" onClick={() => update.mutate({ id: a.id, body: { status: "CANCELLED" } }, { onError: fail })}>{t("organizer.appt.cancel")}</Button></div>}
          </li>))}
        </ul>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent><DialogHeader><DialogTitle>{t("organizer.appt.add")}</DialogTitle><DialogDescription>{t("organizer.appt.explain")}</DialogDescription></DialogHeader>
          <div className="space-y-3">
            <Field id="a-t" label={t("organizer.appt.title")}><Input id="a-t" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
            <Field id="a-s" label={t("organizer.appt.starts")}><Input id="a-s" type="datetime-local" value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></Field>
            <Field id="a-p" label={t("organizer.appt.place")}><Input id="a-p" value={f.place} onChange={(e) => setF({ ...f, place: e.target.value })} /></Field>
            {subjects.length > 1 && <Field id="a-who" label={t("organizer.add.person")}><select id="a-who" className={sel} value={f.subjectRef} onChange={(e) => setF({ ...f, subjectRef: e.target.value })}>{subjects.map((s) => <option key={s.ref} value={s.ref}>{personLabel(s, t)}</option>)}</select></Field>}
            <Field id="a-d" label={t("organizer.add.doctor")}><select id="a-d" className={sel} value={f.contactId} onChange={(e) => setF({ ...f, contactId: e.target.value })}><option value="">{t("organizer.none")}</option>{contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            <Field id="a-n" label={t("organizer.appt.note")}><textarea id="a-n" className={`${sel} h-20 py-2`} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>{t("organizer.add.cancel")}</Button>
            <Button disabled={!f.title.trim() || !f.startsAt || create.isPending} data-testid="save-appt" onClick={() => create.mutate({ ...f, startsAt: new Date(f.startsAt).toISOString(), contactId: f.contactId || undefined }, { onSuccess: () => { setOpen(false); setF({ title: "", startsAt: "", place: "", note: "", contactId: "", subjectRef: "SELF" }); }, onError: fail })}>{t("organizer.add.save")}</Button></DialogFooter></DialogContent>
      </Dialog>
    </div>
  );
}

export default function OrganizerPage() {
  const { t } = useTranslation();
  const ov = useOverview();
  const contacts = useContacts();
  const items = useItems({}, !ov.isError);
  const [adding, setAdding] = useState(false); const [tab, setTab] = useState("docs");
  if (ov.isError && ov.error instanceof ApiError && ov.error.status === 403) return <div className="mx-auto max-w-3xl p-4"><PageHeader title={t("organizer.title")} /><UnavailableState /></div>;
  const subjects = items.data?.subjects ?? [{ ref: "SELF", label: "SELF" }];
  const first = ov.data?.isEmpty === true;
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <PageHeader title={t("organizer.title")} hint={t("organizer.hint")} icon={<FolderHeart aria-hidden />} />
      {first && (
        <section aria-label={t("organizer.empty.title")} className="rounded-lg border bg-muted/40 p-4" data-testid="first-run">
          <h2 className="font-medium">{t("organizer.empty.title")}</h2><p className="text-sm text-muted-foreground">{t("organizer.empty.hint")}</p>
          <div className="mt-3 flex flex-wrap gap-2"><Button onClick={() => setAdding(true)}>{t("organizer.empty.addDoc")}</Button><Button variant="outline" onClick={() => setTab("doctors")}>{t("organizer.empty.addDoctor")}</Button><Button variant="outline" onClick={() => setTab("appts")}>{t("organizer.empty.addAppt")}</Button></div>
        </section>
      )}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full"><TabsTrigger value="docs">{t("organizer.tab.docs")}</TabsTrigger><TabsTrigger value="doctors">{t("organizer.tab.doctors")}</TabsTrigger><TabsTrigger value="appts">{t("organizer.tab.appts")}</TabsTrigger></TabsList>
        <TabsContent value="docs"><DocsTab subjects={subjects} contacts={contacts.data?.contacts ?? []} onAdd={() => setAdding(true)} /></TabsContent>
        <TabsContent value="doctors"><DoctorsTab /></TabsContent>
        <TabsContent value="appts"><ApptsTab subjects={subjects} contacts={contacts.data?.contacts ?? []} /></TabsContent>
      </Tabs>
      <AddDialog open={adding} onClose={() => setAdding(false)} subjects={subjects} contacts={contacts.data?.contacts ?? []} />
    </div>
  );
}
