// V7-H s12: early access on top of the EXISTING market waitlist (/api/v1/public/passport/waitlist). Nothing here creates a second list.
// The manage token lives only in this browser; it never goes into a URL, an analytics event or a log.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/AuthProvider";
import { authedJson } from "@/api/client";
import { pushMarketingEvent } from "@/lib/marketing-events";
import { kiorlyJoinUrl } from "@/lib/hosts";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { eaCopy, pfLang, type EaCopy } from "./patient-first";

const BASE = "/api/v1/public";
const STORE = "kx.earlyAccess.v1";
const MARKET = "EG";
interface Options { noticeVersion: string; purpose: string; interests: string[]; channels: string[]; languages: string[]; cities: { key: string; nameEn: string; nameAr: string; areas: { key: string; nameEn: string; nameAr: string }[] }[] }
interface Mine { id: string; enrolment: { status: string; consentAt: string }; city: string; area: string | null; interests: string[]; language: string; contact: string | null; preferences: { betaInterest: boolean; areaNotify: boolean; marketingOptIn: boolean }; areaStatus: null | { state: string; interestedCount: number | null; interestedSuppressed: boolean; verifiedProviders: number; providersWithRealSlots: number } }
type Stored = { id: string; token: string };
const read = (): Stored | null => { try { const s = JSON.parse(localStorage.getItem(STORE) ?? "null") as Stored | null; return s?.id && s.token ? s : null; } catch { return null; } };
const write = (s: Stored | null) => { try { if (s) localStorage.setItem(STORE, JSON.stringify(s)); else localStorage.removeItem(STORE); } catch { /* private mode: the entry can still be managed until the page closes */ } };

async function call<T>(path: string, init: { method?: string; body?: unknown; token?: string } = {}): Promise<{ status: number; data: T }> {
  const r = await fetch(`${BASE}${path}`, { method: init.method ?? "GET", headers: { "Content-Type": "application/json", ...(init.token ? { "x-waitlist-token": init.token } : {}) }, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return { status: r.status, data: (await r.json().catch(() => null)) as T };
}

const field = "min-h-11 w-full rounded-xl border bg-background px-3 text-base";
const label = "block space-y-1.5 text-sm font-semibold";

function AreaCard({ c, m }: { c: EaCopy; m: Mine }) {
  const a = m.areaStatus; if (!a) return null;
  return (
    <section className="kx-lp-glass space-y-2 p-5" aria-labelledby="ea-area" data-testid="ea-area-status" data-state={a.state}>
      <h3 id="ea-area" className="font-semibold">{c.areaStatus}</h3>
      <p className="text-lg font-semibold">{c.state[a.state]}</p>
      <ul className="space-y-1 text-sm text-muted-foreground">
        <li>{c.providers}: <b className="kx-label-num text-foreground">{a.verifiedProviders}</b></li>
        <li>{c.slots}: <b className="kx-label-num text-foreground">{a.providersWithRealSlots}</b></li>
        <li data-testid="ea-demand">{a.interestedSuppressed || a.interestedCount === null ? c.fewer : <>{c.interested}: <b className="kx-label-num text-foreground">{a.interestedCount}</b></>}</li>
      </ul>
      <p className="text-sm">{c.noDate}</p>
    </section>
  );
}

function Manage({ c, opts, s, onGone }: { c: EaCopy; opts: Options; s: Stored; onGone: (msg: string) => void }) {
  const [m, setM] = useState<Mine | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [city, setCity] = useState(""); const [area, setArea] = useState(""); const [ints, setInts] = useState<string[]>([]); const [lng, setLng] = useState("ar");
  const load = useCallback(async () => {
    const r = await call<Mine>(`/early-access/entries/${s.id}`, { token: s.token });
    if (r.status === 200) { setM(r.data); setCity(r.data.city); setArea(r.data.area ?? ""); setInts(r.data.interests); setLng(r.data.language); } else { write(null); onGone(c.error); }
  }, [s.id, s.token, c.error, onGone]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the entry from the server once; the state is the server's answer
  useEffect(() => { void load(); }, [load]);
  if (!m) return <p role="status">{c.loading}</p>;
  const active = m.enrolment.status === "ACTIVE";
  const pref = async (k: "betaInterest" | "areaNotify" | "marketingOptIn", v: boolean) => {
    const r = await call(`/early-access/entries/${s.id}/preferences`, { method: "PATCH", token: s.token, body: { [k]: v } });
    setMsg(r.status === 200 ? c.saved : c.error); if (r.status === 200) setM({ ...m, preferences: { ...m.preferences, [k]: v } });
  };
  const saveEdit = async () => {
    const r = await call(`/passport/waitlist/${s.id}`, { method: "PATCH", token: s.token, body: { city, area: area || null, interests: ints, language: lng } });
    setMsg(r.status === 200 ? c.saved : c.error); if (r.status === 200) { setEditing(false); void load(); }
  };
  const out = async (kind: "unsubscribe" | "erase") => {
    const r = kind === "unsubscribe" ? await call(`/passport/waitlist/${s.id}/unsubscribe`, { method: "POST", token: s.token }) : await call(`/passport/waitlist/${s.id}`, { method: "DELETE", token: s.token });
    if (r.status === 200) { write(null); onGone(kind === "unsubscribe" ? c.withdrawn : c.erased); } else setMsg(c.error);
  };
  const city_ = opts.cities.find((x) => x.key === city);
  return (
    <div className="space-y-6" data-testid="ea-manage">
      <h2 className="kx-lp-section-title">{c.manage}</h2>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div><dt className="font-semibold">{c.enrolled}</dt><dd data-testid="ea-status">{m.enrolment.status}</dd></div>
        <div><dt className="font-semibold">{c.since}</dt><dd className="kx-label-num">{new Date(m.enrolment.consentAt).toISOString().slice(0, 10)}</dd></div>
        <div><dt className="font-semibold">{c.city}</dt><dd>{m.city}{m.area ? ` / ${m.area}` : ""}</dd></div>
        <div><dt className="font-semibold">{c.contact}</dt><dd dir="ltr" className="text-start">{m.contact}</dd></div>
      </dl>
      <AreaCard c={c} m={m} />
      {active && (
        <fieldset className="space-y-3 rounded-2xl border p-5">
          <legend className="px-2 font-semibold">{c.prefsTitle}</legend>
          {([["betaInterest", c.beta], ["areaNotify", c.notify], ["marketingOptIn", c.marketing]] as const).map(([k, text]) => (
            <label key={k} className="flex min-h-11 items-start gap-3"><input type="checkbox" className="mt-1 h-5 w-5" checked={m.preferences[k]} onChange={(e) => void pref(k, e.target.checked)} data-testid={`ea-pref-${k}`} /><span>{text}</span></label>
          ))}
        </fieldset>
      )}
      <div role="status" aria-live="polite" className="min-h-6 text-sm font-semibold" data-testid="ea-msg">{msg}</div>
      {active && editing && (
        <div className="space-y-4 rounded-2xl border p-5">
          <label className={label}>{c.city}<select className={field} value={city} onChange={(e) => { setCity(e.target.value); setArea(""); }}>{opts.cities.map((x) => <option key={x.key} value={x.key}>{x.nameEn} / {x.nameAr}</option>)}</select></label>
          <label className={label}>{c.area}<select className={field} value={area} onChange={(e) => setArea(e.target.value)}><option value="">{c.anyArea}</option>{(city_?.areas ?? []).map((x) => <option key={x.key} value={x.key}>{x.nameEn} / {x.nameAr}</option>)}</select></label>
          <fieldset className="space-y-2"><legend className="text-sm font-semibold">{c.interests}</legend>{opts.interests.map((i) => <label key={i} className="flex min-h-11 items-center gap-3"><input type="checkbox" className="h-5 w-5" checked={ints.includes(i)} onChange={(e) => setInts(e.target.checked ? [...ints, i] : ints.filter((x) => x !== i))} />{c.interestNames[i] ?? i}</label>)}</fieldset>
          <label className={label}>{c.language}<select className={field} value={lng} onChange={(e) => setLng(e.target.value)}>{opts.languages.map((l) => <option key={l} value={l}>{l}</option>)}</select></label>
          <button type="button" className={buttonVariants({ size: "lg" })} onClick={() => void saveEdit()} disabled={!ints.length}>{c.save}</button>
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        {active && !editing && <button type="button" className={buttonVariants({ variant: "outline", size: "lg" })} onClick={() => setEditing(true)} data-testid="ea-edit">{c.edit}</button>}
        {active && <button type="button" className={buttonVariants({ variant: "outline", size: "lg" })} onClick={() => void out("unsubscribe")} data-testid="ea-withdraw">{c.withdraw}</button>}
        <button type="button" className={buttonVariants({ variant: "outline", size: "lg" })} onClick={() => void out("erase")} data-testid="ea-erase">{c.erase}</button>
      </div>
    </div>
  );
}

function JoinForm({ c, opts, onJoined }: { c: EaCopy; opts: Options; onJoined: (s: Stored | null) => void }) {
  const { i18n } = useTranslation();
  const [city, setCity] = useState(opts.cities[0]?.key ?? ""); const [area, setArea] = useState(""); const [ints, setInts] = useState<string[]>([]);
  const [channel, setChannel] = useState("EMAIL"); const [contact, setContact] = useState(""); const [lng, setLng] = useState(pfLang(i18n.language)); const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const areas = opts.cities.find((x) => x.key === city)?.areas ?? [];
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    const r = await call<{ entryId?: string; manageToken?: string; message?: string }>("/passport/waitlist", { method: "POST", body: { market: MARKET, city, area: area || null, interests: ints, channel, language: lng, contact, purpose: opts.purpose, noticeVersion: opts.noticeVersion, consent } }).catch(() => null);
    setBusy(false);
    if (!r || r.status >= 400) { setErr(c.error); return; }
    pushMarketingEvent("waitlist_optin", { surface: "join" }); // an allowlisted, anonymous funnel event: no contact, place or id
    const s = r.data.entryId && r.data.manageToken ? { id: r.data.entryId, token: r.data.manageToken } : null;
    write(s); onJoined(s);
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-5 rounded-2xl border p-5" data-testid="ea-form" aria-labelledby="ea-join">
      <h2 id="ea-join" className="kx-lp-section-title">{c.joinTitle}</h2>
      <label className={label}>{c.city}<select className={field} value={city} onChange={(e) => { setCity(e.target.value); setArea(""); }} required>{opts.cities.map((x) => <option key={x.key} value={x.key}>{x.nameEn} / {x.nameAr}</option>)}</select></label>
      <label className={label}>{c.area}<select className={field} value={area} onChange={(e) => setArea(e.target.value)}><option value="">{c.anyArea}</option>{areas.map((x) => <option key={x.key} value={x.key}>{x.nameEn} / {x.nameAr}</option>)}</select></label>
      <fieldset className="space-y-2"><legend className="text-sm font-semibold">{c.interests}</legend>{opts.interests.map((i) => <label key={i} className="flex min-h-11 items-center gap-3"><input type="checkbox" className="h-5 w-5" checked={ints.includes(i)} onChange={(e) => setInts(e.target.checked ? [...ints, i] : ints.filter((x) => x !== i))} data-testid={`ea-int-${i}`} />{c.interestNames[i] ?? i}</label>)}</fieldset>
      <label className={label}>{c.channel}<select className={field} value={channel} onChange={(e) => setChannel(e.target.value)}>{opts.channels.map((x) => <option key={x} value={x}>{c.channelNames[x] ?? x}</option>)}</select></label>
      <label className={label}>{c.contact}<input className={field} dir="ltr" inputMode={channel === "EMAIL" ? "email" : "tel"} autoComplete={channel === "EMAIL" ? "email" : "tel"} value={contact} onChange={(e) => setContact(e.target.value)} required data-testid="ea-contact" /></label>
      <label className={label}>{c.language}<select className={field} value={lng} onChange={(e) => setLng(e.target.value as typeof lng)}>{opts.languages.map((l) => <option key={l} value={l}>{l}</option>)}</select></label>
      <label className="flex items-start gap-3"><input type="checkbox" className="mt-1 h-5 w-5" checked={consent} onChange={(e) => setConsent(e.target.checked)} data-testid="ea-consent" /><span className="text-sm">{c.consent}</span></label>
      {err && <p role="alert" className="text-sm font-semibold text-destructive" data-testid="ea-error">{err}</p>}
      <button type="submit" className={buttonVariants({ size: "lg" })} disabled={busy || !consent || !ints.length || !contact} data-testid="ea-submit">{busy ? c.joining : c.join}</button>
    </form>
  );
}

interface Inv { id: string; kind: string; to: string | null; status: string; expiresAt: string }
function Invites({ c, opts }: { c: EaCopy; opts: Options }) {
  const { status } = useAuth();
  const [kind, setKind] = useState("FAMILY"); const [channel, setChannel] = useState("EMAIL"); const [contact, setContact] = useState(""); const [city, setCity] = useState(opts.cities[0]?.key ?? ""); const [svc, setSvc] = useState("DENTAL");
  const [list, setList] = useState<Inv[]>([]); const [msg, setMsg] = useState<string | null>(null);
  const reload = useCallback(async () => { try { setList(await authedJson<Inv[]>("/api/v1/me/early-access/invites")); } catch { setList([]); } }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the signed-in person's own invitations from the server
  useEffect(() => { if (status === "signedIn") void reload(); }, [status, reload]);
  if (status !== "signedIn") return <section className="space-y-2 rounded-2xl border p-5" data-testid="ea-invites"><h2 className="kx-lp-section-title">{c.inviteTitle}</h2><p>{c.signIn}</p><Link to="/signin?returnTo=%2Fearly-access" className={buttonVariants({ variant: "outline", size: "lg" })}>{c.signIn}</Link></section>;
  const provider = kind === "PROVIDER_REQUEST";
  const send = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg(null);
    try {
      const r = await authedJson<{ duplicate: boolean }>("/api/v1/me/early-access/invites", { method: "POST", body: provider ? { kind, city, serviceInterest: svc } : { kind, channel, contact } });
      setMsg(r.duplicate ? c.inviteDuplicate : c.saved); setContact(""); void reload();
    } catch { setMsg(c.error); }
  };
  const revoke = async (id: string) => { try { await authedJson(`/api/v1/me/early-access/invites/${id}/revoke`, { method: "POST" }); void reload(); } catch { setMsg(c.error); } };
  return (
    <section className="space-y-4 rounded-2xl border p-5" aria-labelledby="ea-inv" data-testid="ea-invites">
      <h2 id="ea-inv" className="kx-lp-section-title">{c.inviteTitle}</h2>
      <p className="text-muted-foreground">{c.inviteLead}</p>
      <p className="kxm-demo-tag">{c.inviteSink}</p>
      <form onSubmit={(e) => void send(e)} className="space-y-4">
        <label className={label}>{c.inviteTitle}<select className={field} value={kind} onChange={(e) => setKind(e.target.value)} data-testid="ea-inv-kind">{Object.entries(c.inviteKinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {provider ? (
          <>
            <label className={label}>{c.city}<select className={field} value={city} onChange={(e) => setCity(e.target.value)}>{opts.cities.map((x) => <option key={x.key} value={x.key}>{x.nameEn} / {x.nameAr}</option>)}</select></label>
            <label className={label}>{c.interests}<select className={field} value={svc} onChange={(e) => setSvc(e.target.value)}>{opts.interests.map((i) => <option key={i} value={i}>{c.interestNames[i] ?? i}</option>)}</select></label>
          </>
        ) : (
          <>
            <label className={label}>{c.channel}<select className={field} value={channel} onChange={(e) => setChannel(e.target.value)}>{opts.channels.map((x) => <option key={x} value={x}>{c.channelNames[x] ?? x}</option>)}</select></label>
            <label className={label}>{c.contact}<input className={field} dir="ltr" value={contact} onChange={(e) => setContact(e.target.value)} required data-testid="ea-inv-contact" /></label>
          </>
        )}
        <button type="submit" className={buttonVariants({ size: "lg" })} data-testid="ea-inv-send">{c.inviteSend}</button>
      </form>
      <p role="status" aria-live="polite" className="min-h-6 text-sm font-semibold">{msg}</p>
      {list.length > 0 && (
        <div className="space-y-2"><h3 className="font-semibold">{c.inviteList}</h3>
          <ul className="space-y-2">{list.map((i) => <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-sm"><span>{c.inviteKinds[i.kind]} {i.to ? <bdi dir="ltr">· {i.to}</bdi> : null}</span><span className="flex items-center gap-2"><b>{c.inviteStatus[i.status]}</b><span className="text-muted-foreground">{c.inviteNoAccess}</span>{i.status === "PENDING" && <button type="button" className={cn(buttonVariants({ variant: "outline", size: "sm" }))} onClick={() => void revoke(i.id)}>{c.inviteRevoke}</button>}</span></li>)}</ul>
        </div>
      )}
    </section>
  );
}

export function EarlyAccess() {
  const { i18n } = useTranslation();
  const c = eaCopy(pfLang(i18n.language));
  const [opts, setOpts] = useState<Options | null>(null); const [off, setOff] = useState(false); const [stored, setStored] = useState<Stored | null>(read()); const [note, setNote] = useState<string | null>(null);
  useEffect(() => { void call<Options>(`/passport/waitlist/options?market=${MARKET}`).then((r) => { if (r.status === 200) setOpts(r.data); else setOff(true); }).catch(() => setOff(true)); }, []);
  const gone = useCallback((m: string) => { setStored(null); setNote(m); }, []);
  if (off) return <p className="rounded-2xl border p-5" role="status" data-testid="ea-off">{c.unavailable}</p>;
  if (!opts) return <p role="status">{c.loading}</p>;
  return (
    <div className="space-y-8" data-testid="early-access">
      {note && <p role="status" className="rounded-2xl border border-success/35 bg-success-soft p-4 font-semibold" data-testid="ea-note">{note}</p>}
      {stored ? <Manage c={c} opts={opts} s={stored} onGone={gone} /> : <JoinForm c={c} opts={opts} onJoined={(s) => { setStored(s); setNote(s ? c.sent : c.known); }} />}
      <Invites c={c} opts={opts} />
    </div>
  );
}

/** The business page's one action: the separate Kiorly for Business site. */
export function ForBusiness() {
  const { i18n } = useTranslation();
  return <a href={kiorlyJoinUrl(i18n.language)} target="_blank" rel="noopener noreferrer" className={buttonVariants({ size: "lg" })} data-testid="fb-link">{pfLang(i18n.language) === "ar" ? "اذهب إلى كيورلي للأعمال" : pfLang(i18n.language) === "fr" ? "Aller sur Kiorly pour les professionnels" : pfLang(i18n.language) === "es" ? "Ir a Kiorly para negocios" : "Go to Kiorly for Business"}</a>;
}

/** Download page fallback: the app is not in the stores, so the web is the way in. */
export function WebFallback() {
  const { i18n } = useTranslation();
  const c = eaCopy(pfLang(i18n.language));
  return <section className="space-y-3 rounded-2xl border p-5" data-testid="download-web-fallback"><p>{c.webFallback}</p><Link to="/join" className={buttonVariants({ size: "lg" })}>{c.webFallbackBtn}</Link></section>;
}
