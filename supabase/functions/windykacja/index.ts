// Windykacja — overdue invoices of the office's clients, the final payment demand and the suspension of service until
// the debt is paid (page windykacja.html). The rules are in logic.ts; this file reads the data, checks who asks,
// sends and writes. Other functions ask windykacja/blokada.ts whether a client is blocked.
//
// Staff (POST JSON, portal JWT with the Księgowość section; keys of Uprawnienia szczegółowe):
//   { action: "przeglad" }                                   ksiegowosc.windykacja
//       -> clients with overdue invoices (count, totals, oldest due date, days late, freshness of the data), every
//          case in progress, invoices without a NIP (count), what the person may do
//   { action: "klient", klient }                             ksiegowosc.windykacja
//       -> the client's open invoices, the case, its history, exceptions, where a demand would go
//   { action: "wezwanie", klient, podglad?: true | potwierdzam: true, stare_dane?, ponow?, pouczenie? }
//                                                            ksiegowosc.windykacja.wezwanie
//       -> the demand (branded mail to the firm's e-mail from the clients base + Telegram to the client's chat), 7 days
//          to pay; podglad returns the text and sends nothing. Refused on stale data unless stare_dane: true.
//   { action: "blokuj", klient, potwierdzam: true, stare_dane?, bez_wezwania?, powod? }      ksiegowosc.windykacja.blokada
//       -> only after the demand's deadline (an administrator: also without a demand, with a reason); notifies the
//          staff chat, gives every Kadry and Księgowość person a task, tells the client in the bot
//   { action: "odblokuj", klient, powod }                    ksiegowosc.windykacja.blokada
//   { action: "wyjatek", klient, akcja, powod, dni }          administrators only (1–30 days)
//   { action: "wyjatek_cofnij", id }                         administrators only
// Scheduler (header x-cron-key):
//   { action: "sprawdz" }  every 3 hours after the wFirma sync: unblock on fresh data when every invoice of the block
//                          is paid and nothing is newly overdue; a demand settled by payment closes; a deadline that
//                          passed unpaid becomes the task "zablokować?" for the client's caretaker. Never blocks.
//                          Also: the newest complete collection of the panel copy older than 2 working days -> a task
//                          for the accounting person (once per collection).
//   { action: "import_panel", dane, dry? }  the loader tools/wfirma-faktury/wczytaj.py (via pg_net, key from Vault):
//                          the office's sales invoices read from the wFirma web panel -> windykacja_faktury (panel.ts
//                          plans it). Dry unless dry: false. Missing rows of a COMPLETE collection become "nieznany";
//                          after a complete load the check "sprawdz" runs at once (automatic unblock).
//
// The data: windykacja_faktury (the panel copy) when it is fresh or the newest, else `invoices` (only read; the
// office's invoice bot reads it too, so the portal never writes there).
//
// Only this function writes the windykacja_* tables (service role). Every mail goes through zRejestrem (the registry of
// sent mail) in the branded layout; Telegram messages are plain text (no parse_mode).

import nodemailer from "npm:nodemailer@6.9.14";
import { firstMail } from "../_shared/klienci.ts";
import { zRejestrem } from "../_shared/maile.ts";
import { LOGO_ZALACZNIK, RODO_TEKST } from "../_shared/mail_html.ts";
import { mailWezwania } from "./mail.ts";
import { mozna, odmowa, wylaczone, type Wyl } from "../_shared/uprawnienia.ts";
import { botUrl, celeKlienta, doreczono, zablokowana } from "../komunikacja/cele.ts";
import {
  AKCJE_BLOKADY, type AkcjaBlokady, BIURO_KSIEGOWOSC, czasNaDecyzje, czysc, daneWf, dataCzas, dataPl, doZaplaty, type Faktura, grosze, kwotaTekst, mozeWezwac, mozeZablokowac,
  NAZWY_AKCJI, nipFaktury, odblokowanie, type Odmowa, poTerminie, type Pozycja, pozycja, RODO_LINIA, type Sprawa, straznikSwiezosci, sumy, swieza, terminWezwania,
  tgBlokada, tgOdblokowanie, tgWezwanie, trescWezwania, wezwanieSplacone, zadanieBlokady, zadanieDecyzji, zespolBlokada, zespolOdblokowanie, zestawienie, zl,
} from "./logic.ts";
import {
  BIURO_WFIRMA, kontrola, naFakture, normalizuj, okno, planImportu, RETENCJA_MIES, minusMiesiace, type WierszPanelu, wybierzZrodlo,
} from "./panel.ts";
import "../asystent/ksieg-terminy.js";

// deno-lint-ignore no-explicit-any
type Any = any;
const env = (k: string) => Deno.env.get(k) ?? "";
const SUPABASE_URL = env("SUPABASE_URL"), ANON = env("SUPABASE_ANON_KEY"), SERVICE = env("SUPABASE_SERVICE_ROLE_KEY"), CRON_KEY = env("CRON_KEY");
const TG_ZESPOL = () => env("TELEGRAM_BOT_TOKEN");
const PORTAL = "https://docgenerator.td-group.pl";
const KsiegTerminy = (globalThis as Any).KsiegTerminy;
const SMTP_USER = () => env("SMTP_USER") || "kadry@td-group.pl";
const MAIL_FROM = () => `TD Consulting Group — Księgowość <${SMTP_USER()}>`;
if (RODO_LINIA !== RODO_TEKST) console.error("windykacja: RODO_LINIA różni się od RODO_TEKST");
/** The ways out (replaced in the tests: nothing is ever sent from there). */
export const poczta = {
  wyslij: (m: Any) => nodemailer.createTransport({ host: env("SMTP_HOST") || "smtp.jdm.pl", port: Number(env("SMTP_PORT") || "465"), secure: true, auth: { user: SMTP_USER(), pass: env("SMTP_PASS") } }).sendMail(m),
};
export const zegar = { teraz: () => Date.now() };

const BAZA = "ksiegowosc.windykacja";
const AKCJE: Record<string, string> = { przeglad: BAZA, klient: BAZA, wezwanie: "ksiegowosc.windykacja.wezwanie", blokuj: "ksiegowosc.windykacja.blokada", odblokuj: "ksiegowosc.windykacja.blokada" };
const TYLKO_ADMIN = new Set(["wyjatek", "wyjatek_cofnij"]);

function cors(origin: string | null) {
  return { "Access-Control-Allow-Origin": origin ?? "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Vary": "Origin" };
}
function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(origin) } });
}
class Blad extends Error { constructor(message: string, public status = 400, public extra: Record<string, unknown> = {}) { super(message); } }
const zOdmowy = (o: Odmowa) => { const { status, error, ...extra } = o; return new Blad(error, status, extra); };
function db(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json", "x-portal-funkcja": "windykacja", ...(init.headers ?? {}) } });
}
async function dbJson<T = Any>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await db(path, init);
  if (!r.ok) {
    const t = await r.text();
    let e: Any = null; try { e = JSON.parse(t); } catch { /* not JSON */ }
    throw new Error(path.split("?")[0] + ": " + r.status + " " + (e ? `${e.code ?? ""} ${String(e.message ?? "").slice(0, 160)}` : t.slice(0, 80)));
  }
  return r.status === 204 ? (null as T) : await r.json().catch(() => null as T);
}
async function pageAll<T>(path: string): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await db(path, { headers: { Range: `${from}-${from + 999}`, "Range-Unit": "items" } });
    if (!r.ok) { await r.body?.cancel(); throw new Error(path.split("?")[0] + ": " + r.status); }
    const part: T[] = await r.json();
    all.push(...part);
    if (part.length < 1000) break;
  }
  return all;
}
function isCron(req: Request) {
  const k = req.headers.get("x-cron-key") ?? "";
  if (!CRON_KEY || k.length !== CRON_KEY.length) return false;
  let diff = 0;
  for (let i = 0; i < k.length; i++) diff |= k.charCodeAt(i) ^ CRON_KEY.charCodeAt(i);
  return diff === 0;
}
type Ja = { email: string; admin: boolean; wyl: Wyl };
async function portalKsiegowosc(req: Request): Promise<Ja | null> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${token}` } });
  if (!r.ok) { await r.body?.cancel(); return null; }
  const u = await r.json(), m = u?.app_metadata ?? {};
  const sekcja = m.portal_admin === true || !Array.isArray(m.portal_sections) || m.portal_sections.includes("onboarding");
  return m.portal === true && sekcja && u.email ? { email: String(u.email).toLowerCase(), admin: m.portal_admin === true, wyl: wylaczone(m) } : null;
}
const q = encodeURIComponent;
const dzisWarszawa = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(new Date(zegar.teraz()));
const nipOk = (v: unknown): string => { const s = String(v ?? "").replace(/\D/g, ""); return s.length === 10 ? s : ""; };
const tekstPowod = (v: unknown, min = 5) => { const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 1000) : ""; return s.length >= min ? s : null; };

// ---------------------------------------------------------------- reading the data
const KOL_F = "wfirma_id,invoice_number,issue_date,due_date,amount,currency,status,paid_date,wfirma_data,synced_at,contractor_nip";
const KOL_P = "numer,wfirma_id,ksef,typ,data_wystawienia,termin,razem,zaplacono,pozostalo,waluta,nabywca,nabywca_nip,nip_zrodlo,stan,stan_wfirma,synced_at,pierwszy_raz,zmieniono_at,brak_od";
/** Where the invoices come from now (panel.ts wybierzZrodlo) and how fresh each source is. A table that cannot be read
 *  (the panel copy before its migration) counts as empty. */
type Zrodlo = { nazwa: "panel" | "invoices"; ostatnia: string | null; panel: string | null; invoices: string | null };
async function najnowszy(path: string): Promise<string | null> {
  try { return (await dbJson<Any[]>(path))?.[0]?.synced_at ?? null; } catch (e) { console.error("windykacja: nieczytelne", String((e as Error)?.message ?? e).slice(0, 120)); return null; }
}
async function zrodlo(): Promise<Zrodlo> {
  const [p, i] = await Promise.all([najnowszy("windykacja_faktury?select=synced_at&order=synced_at.desc&limit=1"), najnowszy("invoices?select=synced_at&order=synced_at.desc.nullslast&limit=1")]);
  const nazwa = wybierzZrodlo(p, i, zegar.teraz());
  return { nazwa, ostatnia: nazwa === "panel" ? p : i, panel: p, invoices: i };
}
/** Every invoice that may still be owed (the stored status "paid" comes from wFirma itself). */
const otwarte = async (z: Zrodlo): Promise<Faktura[]> => z.nazwa === "panel"
  ? (await pageAll<WierszPanelu>(`windykacja_faktury?select=${KOL_P}&stan=eq.unpaid&order=termin.asc`)).map(naFakture)
  : await pageAll<Faktura>(`invoices?select=${KOL_F}&status=not.in.(paid,proforma,offer)&order=due_date.asc`);
/** A PostgREST in-list of texts ("FV 1/11/2026" has a space and slashes). */
const wLiscie = (l: string[]) => q("(" + l.map((x) => '"' + x.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"').join(",") + ")");
/** The listed invoices whatever their status now (to see them paid); in the panel copy by wFirma id and by number,
 *  without the rows a complete collection no longer saw (they stay "brak danych", never paid). */
async function poId(z: Zrodlo, lista: Pozycja[]): Promise<Faktura[]> {
  const ids = [...new Set(lista.map((p) => Number(p.wfirma_id)).filter((x) => Number.isInteger(x) && x > 0))];
  const out: Faktura[] = [];
  if (z.nazwa === "invoices") {
    for (let i = 0; i < ids.length; i += 100) out.push(...await pageAll<Faktura>(`invoices?select=${KOL_F}&wfirma_id=in.(${ids.slice(i, i + 100).join(",")})`));
    return out;
  }
  const m = new Map<string, WierszPanelu>(), nr = [...new Set(lista.map((p) => String(p.numer ?? "")).filter(Boolean))];
  for (let i = 0; i < ids.length; i += 100) for (const w of await pageAll<WierszPanelu>(`windykacja_faktury?select=${KOL_P}&stan=neq.nieznany&wfirma_id=in.(${ids.slice(i, i + 100).join(",")})`)) m.set(w.numer, w);
  for (let i = 0; i < nr.length; i += 50) for (const w of await pageAll<WierszPanelu>(`windykacja_faktury?select=${KOL_P}&stan=neq.nieznany&numer=in.${wLiscie(nr.slice(i, i + 50))}`)) m.set(w.numer, w);
  return [...m.values()].map(naFakture);
}
/** The client's rows: the open ones of this NIP plus the listed ones (deduplicated by wFirma id, else number). */
async function fakturyKlienta(z: Zrodlo, nip: string, wszystkie: Faktura[], lista: Pozycja[] = []): Promise<Faktura[]> {
  const m = new Map<string, Faktura>();
  const klucz = (f: Faktura) => z.nazwa === "panel" ? String(f.invoice_number) : String(f.wfirma_id ?? f.invoice_number);
  for (const f of wszystkie.filter((x) => nipFaktury(x) === nip)) m.set(klucz(f), f);
  for (const f of await poId(z, lista)) m.set(klucz(f), f);
  return [...m.values()];
}
/** The loads of the panel copy, newest first (empty when the table cannot be read). */
async function importy(): Promise<Any[]> {
  try {
    const l = await dbJson<Any[]>("windykacja_faktury_import?select=at,pobrano_at,pelny,wierszy,liczby,roznice,uwagi&order=pobrano_at.desc&limit=30");
    return (l ?? []).sort((a, b) => String(b.pobrano_at).localeCompare(String(a.pobrano_at)));
  } catch (e) { console.error("windykacja: importy nieczytelne", String((e as Error)?.message ?? e).slice(0, 120)); return []; }
}
const sprawy = () => pageAll<Sprawa & Any>("windykacja_sprawy?select=*");
async function sprawa(nip: string): Promise<(Sprawa & Any) | null> { return (await dbJson<Any[]>(`windykacja_sprawy?select=*&klient=eq.${nip}`))[0] ?? null; }
type Kontakt = { nazwa: string; email: string; telegram: string; opiekun: string; w_bazie: boolean };
/** Name, e-mail, the group chat id and the caretaker from the clients base (service role); the name else from wFirma. */
async function kontakty(nipy: string[], faktury: Faktura[] = []): Promise<Map<string, Kontakt>> {
  const out = new Map<string, Kontakt>();
  for (let i = 0; i < nipy.length; i += 80) {
    const l = nipy.slice(i, i + 80).join(",");
    const [b, p] = await Promise.all([pageAll<Any>(`klienci_baza?select=id,nazwa,opiekun&id=in.(${l})`), pageAll<Any>(`portal_klienci?select=id,dane&id=in.(${l})`)]);
    const bp = new Map(b.map((x) => [x.id, x])), pp = new Map(p.map((x) => [x.id, x.dane ?? {}]));
    for (const n of nipy.slice(i, i + 80)) {
      const kb = bp.get(n), d = pp.get(n) ?? {};
      const zWf = faktury.find((f) => nipFaktury(f) === n);
      out.set(n, { nazwa: czysc(kb?.nazwa || d.nazwa || daneWf(zWf ?? {}).contractor_name || "", 200) || `NIP ${n}`, email: firstMail(String(d.email ?? "")),
        telegram: String(d.telegram ?? "").trim(), opiekun: String(kb?.opiekun ?? d.opiekun ?? "").trim(), w_bazie: !!kb || pp.has(n) });
    }
  }
  return out;
}
async function historia(klient: string, zdarzenie: string, kto: string, o: { kwota?: number | null; faktury?: Pozycja[]; powod?: string | null; dane?: Any } = {}) {
  await dbJson("windykacja_historia", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
    klient, zdarzenie, kto, kwota: o.kwota == null ? null : zl2(o.kwota), faktury: o.faktury ?? null, powod: o.powod ?? null, dane: o.dane ?? null }) });
}
const zl2 = (gr: number) => (gr / 100).toFixed(2);

// ---------------------------------------------------------------- Telegram
/** A plain-text message to every Telegram target of the client (komunikacja/cele.ts). The token is in the URL: an
 *  error's text never reaches the logs as it is. Returns how many got it. */
async function doKlienta(klient: string, grupa: string, text: string): Promise<number> {
  let ok = 0;
  for (const c of await celeKlienta(klient, grupa)) {
    try {
      const r = await fetch(botUrl(c.bot, "sendMessage"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: c.chat, text: text.slice(0, 4000), disable_web_page_preview: true }) });
      const o = await r.json().catch(() => ({}));
      if (r.ok && o?.ok) { ok++; await doreczono(c); } else { if (r.status === 403) await zablokowana(c); console.error("windykacja telegram klient", r.status); }
    } catch (e) { console.error("windykacja telegram klient: błąd sieci", e instanceof Error ? e.name : "error"); }
  }
  return ok;
}
/** The staff chat(s) of the portal (the same as new submissions and deadlines: portal_ustawienia telegram_kadry). */
async function doZespolu(text: string): Promise<number> {
  const tok = TG_ZESPOL();
  if (!tok) return 0;
  const r = await db("portal_ustawienia?key=eq.telegram_kadry&select=value");
  const chats = r.ok ? (await r.json())[0]?.value : (await r.body?.cancel(), null);
  let ok = 0;
  for (const c of Array.isArray(chats) ? chats : []) {
    if (!/^-?\d{4,20}$/.test(String(c?.id ?? ""))) continue;
    try {
      const t = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: String(c.id), text: text.slice(0, 4000), disable_web_page_preview: true }) });
      const o = await t.json().catch(() => ({}));
      if (t.ok && o?.ok) ok++; else console.error("windykacja telegram zespół", t.status);
    } catch (e) { console.error("windykacja telegram zespół: błąd sieci", e instanceof Error ? e.name : "error"); }
  }
  return ok;
}

// ---------------------------------------------------------------- tasks
async function rpcEmail(fn: string, args: unknown): Promise<string> {
  const r = await db(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });
  const v = r.ok ? await r.json().catch(() => null) : (await r.body?.cancel(), null);
  return typeof v === "string" && v.includes("@") ? v.toLowerCase() : "";
}
/** Who decides about a client: its caretaker (short name in the clients base), else the default accounting person,
 *  else the accounting person named in the settings of tasks. */
async function opiekunKlienta(alias: string): Promise<string> {
  let kto = alias ? await rpcEmail("portal_pracownik_po_aliasie", { p_alias: alias }) : "";
  if (!kto) kto = await rpcEmail("portal_pracownik_domyslny", { p_dzial: "ksiegowosc" });
  if (!kto) {
    const u = await db("portal_ustawienia?key=eq.zadania&select=value");
    const v = String((u.ok ? (await u.json().catch(() => []))[0]?.value?.ksiegowosc : (await u.body?.cancel(), "")) ?? "").toLowerCase();
    if (v.includes("@")) kto = v;
  }
  return kto;
}
/** One system task (unique key: a second run never adds it again). True when it was created now. */
async function zadanie(klucz: string, assignee: string, t: { tytul: string; opis: string }, termin: string, pilne: boolean): Promise<boolean> {
  const r = await dbJson<Any[]>("portal_zadania?on_conflict=klucz", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify({ created_by: "system", assignee, tytul: t.tytul, opis: t.opis, termin, pilne, zrodlo: "system", klucz, link: "windykacja.html" }) });
  return Array.isArray(r) && r.length > 0;
}
/** Close the open system tasks of a key prefix (the case moved on), with a comment. */
async function zamknijZadania(prefiks: string, komentarz: string) {
  const l = await dbJson<Any[]>(`portal_zadania?select=id,komentarze&klucz=like.${q(prefiks + "*")}&status=in.(nowe,w_toku)`);
  for (const z of l) {
    await dbJson(`portal_zadania?id=eq.${z.id}&status=in.(nowe,w_toku)`, { method: "PATCH", body: JSON.stringify({ status: "zrobione", done_at: new Date(zegar.teraz()).toISOString(), done_by: "system",
      komentarze: [...(Array.isArray(z.komentarze) ? z.komentarze : []), { at: new Date(zegar.teraz()).toISOString(), by: "system", text: komentarz }].slice(-50) }) });
  }
}
/** Every active Kadry and Księgowość person (portal_pracownicy). */
async function zespol(): Promise<string[]> {
  const l = await pageAll<Any>("portal_pracownicy?select=email,dzialy&aktywny=is.true");
  return l.filter((p) => Array.isArray(p.dzialy) && p.dzialy.some((d: string) => d === "kadry" || d === "ksiegowosc")).map((p) => String(p.email).toLowerCase()).filter((e) => e.includes("@"));
}

// ---------------------------------------------------------------- the overview and one client
async function przeglad(ja: Ja) {
  const teraz = zegar.teraz(), dzis = dzisWarszawa();
  const zr = await zrodlo();
  const [f, s, imp] = await Promise.all([otwarte(zr), sprawy(), importy()]);
  const z = zestawienie(f, dzis, teraz);
  const wSprawie = s.filter((x) => x.status !== "brak");
  const nipy = [...new Set([...z.klienci.map((k) => k.klient), ...wSprawie.map((x) => x.klient)])];
  const k = await kontakty(nipy, f);
  const ost = zr.ostatnia;
  const spr = new Map(s.map((x) => [x.klient, x]));
  const wiersz = (nip: string) => {
    const w = z.klienci.find((x) => x.klient === nip), c = spr.get(nip), kk = k.get(nip)!;
    return {
      klient: nip, nazwa: kk.nazwa, w_bazie: kk.w_bazie, opiekun: kk.opiekun || null,
      ile: w?.ile ?? 0, sumy: w?.sumy ?? {}, kwota: kwotaTekst(w?.sumy ?? {}), pln: w?.pln ?? 0, najstarszy: w?.najstarszy ?? null, dni: w?.dni ?? 0, swieze: w ? w.swieze : true, synced: w?.synced ?? null,
      sprawa: c && c.status !== "brak" ? { status: c.status, wezwanie_at: c.wezwanie_at, termin: c.termin, zablokowano_at: c.zablokowano_at, blokada_kwota: grosze(c.blokada_kwota), po_terminie: c.status === "wezwanie_wyslane" && c.termin < dzis } : null,
    };
  };
  return {
    dzis, ostatnia_sync: ost, swieze: swieza(ost, teraz), wfirma_skonfigurowane: !!(env("WFIRMA_ACCESS_KEY") && env("WFIRMA_SECRET_KEY") && env("WFIRMA_APP_KEY")),
    zrodlo: zr.nazwa, kontrola: { ...kontrola(imp, dzis, KsiegTerminy?.czyWolny), panel_ostatnia: zr.panel, invoices_ostatnia: zr.invoices },
    klienci: nipy.map(wiersz).sort((a, b) => (b.sprawa?.status === "zablokowany" ? 1 : 0) - (a.sprawa?.status === "zablokowany" ? 1 : 0) || b.dni - a.dni || b.pln - a.pln),
    bez_nip: z.bez_nip, poczta_gotowa: !!env("SMTP_PASS"), admin: ja.admin,
    uprawnienia: { wezwanie: mozna(ja, "ksiegowosc.windykacja.wezwanie"), blokada: mozna(ja, "ksiegowosc.windykacja.blokada"), wyjatek: ja.admin },
  };
}
async function klientWidok(nip: string, ja: Ja) {
  const teraz = zegar.teraz(), dzis = dzisWarszawa();
  const s = await sprawa(nip), zr = await zrodlo();
  const f = await fakturyKlienta(zr, nip, await otwarte(zr), [...(s?.wezwanie_faktury ?? []), ...(s?.blokada_faktury ?? [])]);
  const k = (await kontakty([nip], f)).get(nip)!;
  const [hist, wyj, cele] = await Promise.all([
    dbJson<Any[]>(`windykacja_historia?select=at,zdarzenie,kto,kwota,faktury,powod,dane&klient=eq.${nip}&order=at.desc&limit=100`),
    dbJson<Any[]>(`windykacja_wyjatki?select=id,akcja,powod,kto,od,do_kiedy,cofnieto_at,cofnal&klient=eq.${nip}&order=od.desc&limit=50`),
    celeKlienta(nip, k.telegram),
  ]);
  const kontakty_widoczne = mozna(ja, "klienci.baza.kontakty");
  const faktury = f.filter((x) => doZaplaty(x) !== 0 || (s?.status !== "brak" && [...(s?.wezwanie_faktury ?? []), ...(s?.blokada_faktury ?? [])].some((p: Pozycja) => p.wfirma_id === x.wfirma_id)))
    .map((x) => ({ ...pozycja(x), po_terminie: poTerminie(x, dzis), dni: x.due_date && poTerminie(x, dzis) ? Math.round((Date.parse(dzis) - Date.parse(x.due_date)) / 86400000) : 0, swieza: swieza(x.synced_at, teraz), synced: x.synced_at, zaplacona: doZaplaty(x) <= 0 && x.status !== "undefined", bez_stanu: x.status === "undefined" }))
    .sort((a, b) => String(a.termin).localeCompare(String(b.termin)));
  return {
    klient: nip, nazwa: k.nazwa, w_bazie: k.w_bazie, opiekun: k.opiekun || null, dzis, faktury, zrodlo: zr.nazwa,
    sprawa: s, historia: hist, wyjatki: wyj.map((w) => ({ ...w, aktywny: !w.cofnieto_at && Date.parse(w.od) <= teraz && Date.parse(w.do_kiedy) > teraz })),
    kontakt: { email: k.email ? (kontakty_widoczne ? k.email : k.email.replace(/^(.)[^@]*/, "$1***")) : null, telegram: cele.length },
    akcje_blokady: AKCJE_BLOKADY.map((a) => ({ kod: a, nazwa: NAZWY_AKCJI[a] })),
    termin_nowego_wezwania: terminWezwania(dzis, KsiegTerminy?.czyWolny),
  };
}

// ---------------------------------------------------------------- the demand (its HTML: mail.ts)
async function wezwanie(b: Any, ja: Ja) {
  const nip = nipOk(b.klient);
  if (!nip) throw new Blad("Nieprawidłowy klient (NIP).");
  const teraz = zegar.teraz(), dzis = dzisWarszawa();
  const s = await sprawa(nip), zr = await zrodlo();
  const f = await fakturyKlienta(zr, nip, await otwarte(zr));
  const poTerm = f.filter((x) => poTerminie(x, dzis));
  const o = mozeWezwac(s, poTerm, dzis, b.ponow === true) ?? straznikSwiezosci(poTerm, teraz, b.stare_dane === true);
  if (o) throw zOdmowy(o);
  const k = (await kontakty([nip], f)).get(nip)!;
  const cele = await celeKlienta(nip, k.telegram);
  if (!k.email && !cele.length) throw new Blad("Klient nie ma w bazie ani e-maila, ani czatu Telegram — uzupełnij dane w Bazie klientów albo wyślij wezwanie poza portalem.", 409, { kod: "brak_kontaktu" });
  const pozycje = poTerm.map(pozycja).sort((a, c) => String(a.termin).localeCompare(String(c.termin)));
  const termin = terminWezwania(dzis, KsiegTerminy?.czyWolny);
  const pouczenie = b.pouczenie !== false;
  const t = trescWezwania({ firma: k.nazwa, nip, pozycje, termin, dzis, pouczenie });
  const html = mailWezwania(t, { termin, pozycje });
  const mailMozliwy = !!(k.email && env("SMTP_PASS"));
  if (b.podglad === true) {
    return { podglad: true, temat: t.subject, tekst: t.text, html, termin, razem: t.razem, do: mailMozliwy ? k.email : null, telegram: cele.length, telegram_tekst: tgWezwanie(k.nazwa, pozycje, termin, mailMozliwy ? k.email : null) };
  }
  if (b.potwierdzam !== true) throw new Blad("Potwierdź wysłanie wezwania.");
  // claim the case: a second click (or a second person) within two minutes waits for this one
  const iso = new Date(teraz).toISOString(), dwieMin = new Date(teraz - 120000).toISOString();
  await dbJson("windykacja_sprawy?on_conflict=klient", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ klient: nip }) });
  const claim = await dbJson<Any[]>(`windykacja_sprawy?klient=eq.${nip}&status=in.(brak,wezwanie_wyslane)&or=(wezwanie_at.is.null,wezwanie_at.lt.${q(`"${dwieMin}"`)})`, { method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ status: "wezwanie_wyslane", wezwanie_at: iso, wezwanie_kto: ja.email, termin, wezwanie_kwota: zl2(sumy(pozycje).PLN ?? 0), wezwanie_faktury: pozycje, zmieniono_at: iso }) });
  if (!claim.length) throw new Blad("Wezwanie dla tego klienta jest właśnie wysyłane albo obsługa jest już wstrzymana.", 409);
  let mail = mailMozliwy ? "" : k.email ? "poczta nie jest skonfigurowana" : "brak e-maila w bazie klientów";
  if (mailMozliwy) {
    try {
      await zRejestrem({ funkcja: "windykacja", rodzaj: "wezwanie", dzial: "ksiegowosc.windykacja", od: MAIL_FROM(), do: k.email, udw: BIURO_KSIEGOWOSC, temat: t.subject, tekst: t.text,
        nip, klientNazwa: k.nazwa, kto: ja.email,
      }, () => poczta.wyslij({ from: MAIL_FROM(), to: k.email, bcc: BIURO_KSIEGOWOSC, replyTo: BIURO_KSIEGOWOSC, subject: t.subject, text: t.text, html, attachments: [LOGO_ZALACZNIK()] }));
      mail = "ok";
    } catch (e) { mail = "błąd wysyłki"; console.error("windykacja smtp", String((e as Error)?.message ?? e).slice(0, 160)); }
  }
  const telegram = await doKlienta(nip, k.telegram, tgWezwanie(k.nazwa, pozycje, termin, mail === "ok" ? k.email : null));
  const kanaly = { mail, do: mail === "ok" ? k.email : null, telegram };
  if (mail !== "ok" && !telegram) {
    // nothing went out: the case goes back to what it was
    await dbJson(`windykacja_sprawy?klient=eq.${nip}&wezwanie_at=eq.${q(iso)}`, { method: "PATCH", body: JSON.stringify(s && s.status !== "brak"
      ? { status: s.status, wezwanie_at: s.wezwanie_at, wezwanie_kto: s.wezwanie_kto, termin: s.termin, wezwanie_kwota: s.wezwanie_kwota, wezwanie_faktury: s.wezwanie_faktury, wezwanie_kanaly: s.wezwanie_kanaly }
      : { status: "brak", wezwanie_at: null, wezwanie_kto: null, termin: null, wezwanie_kwota: null, wezwanie_faktury: [], wezwanie_kanaly: null }) });
    throw new Blad(`Wezwanie nie zostało wysłane (e-mail: ${mail || "—"}, Telegram: brak dostarczenia).`, 502);
  }
  await dbJson(`windykacja_sprawy?klient=eq.${nip}&wezwanie_at=eq.${q(iso)}`, { method: "PATCH", body: JSON.stringify({ wezwanie_kanaly: kanaly }) });
  await historia(nip, "wezwanie", ja.email, { kwota: sumy(pozycje).PLN ?? 0, faktury: pozycje, dane: { termin, ...kanaly, pouczenie, stare_dane: b.stare_dane === true } });
  // a new demand: the old "block?" task no longer applies
  await zamknijZadania(`windykacja-termin:${nip}:`, "Wysłano nowe wezwanie z nowym terminem.");
  return { ok: true, termin, ...kanaly };
}

// ---------------------------------------------------------------- block and unblock
async function blokuj(b: Any, ja: Ja) {
  const nip = nipOk(b.klient);
  if (!nip) throw new Blad("Nieprawidłowy klient (NIP).");
  if (b.potwierdzam !== true) throw new Blad("Potwierdź wstrzymanie obsługi.");
  const teraz = zegar.teraz(), dzis = dzisWarszawa(), iso = new Date(teraz).toISOString();
  const s = await sprawa(nip), zr = await zrodlo();
  const f = await fakturyKlienta(zr, nip, await otwarte(zr));
  const poTerm = f.filter((x) => poTerminie(x, dzis));
  const powod = tekstPowod(b.powod);
  const o = mozeZablokowac(s, poTerm, dzis, { admin: ja.admin, bezWezwania: b.bez_wezwania === true, powod }) ?? straznikSwiezosci(poTerm, teraz, b.stare_dane === true);
  if (o) throw zOdmowy(o);
  const pozycje = poTerm.map(pozycja).sort((a, c) => String(a.termin).localeCompare(String(c.termin)));
  const kwota = sumy(pozycje).PLN ?? 0;
  await dbJson("windykacja_sprawy?on_conflict=klient", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ klient: nip }) });
  const r = await dbJson<Any[]>(`windykacja_sprawy?klient=eq.${nip}&status=neq.zablokowany`, { method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ status: "zablokowany", zablokowano_at: iso, zablokowal: ja.email, blokada_kwota: zl2(kwota), blokada_faktury: pozycje, odblokowano_at: null, odblokowal: null, odblokowanie_powod: null, zmieniono_at: iso }) });
  if (!r.length) throw new Blad("Obsługa tego klienta jest już wstrzymana.", 409);
  await historia(nip, "blokada", ja.email, { kwota, faktury: pozycje, powod, dane: { bez_wezwania: b.bez_wezwania === true, stare_dane: b.stare_dane === true } });
  const k = (await kontakty([nip], f)).get(nip)!;
  // notifications never undo the block: each is tried and counted
  const wynik = { zespol_telegram: 0, zadania: 0, klient_telegram: 0 };
  try { wynik.zespol_telegram = await doZespolu(zespolBlokada({ firma: k.nazwa, nip, p: pozycje, kwotaGr: kwota, kto: ja.email, portal: PORTAL })); } catch (e) { console.error("windykacja zespół", String(e).slice(0, 120)); }
  try {
    const t = zadanieBlokady({ firma: k.nazwa, nip, p: pozycje, kwotaGr: kwota, od: dzis });
    for (const e of await zespol()) if (await zadanie(`windykacja-blokada:${nip}:${iso.slice(0, 19)}:${e}`, e, t, dzis, true)) wynik.zadania++;
  } catch (e) { console.error("windykacja zadania", String(e).slice(0, 120)); }
  try { wynik.klient_telegram = await doKlienta(nip, k.telegram, tgBlokada(k.nazwa, pozycje, kwota)); } catch (e) { console.error("windykacja klient", String(e).slice(0, 120)); }
  await zamknijZadania(`windykacja-termin:${nip}:`, `Obsługa wstrzymana (${ja.email}).`).catch(() => undefined);
  return { ok: true, kwota: zl(kwota), od: iso, ...wynik };
}
async function odblokujKlienta(nip: string, kto: string, powod: string | null, auto: boolean, sprawaTeraz: Sprawa & Any) {
  const iso = new Date(zegar.teraz()).toISOString();
  // only the block that was read is lifted (a new block set meanwhile stays)
  const r = await dbJson<Any[]>(`windykacja_sprawy?klient=eq.${nip}&status=eq.zablokowany&zablokowano_at=eq.${q(sprawaTeraz.zablokowano_at)}`, { method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ status: "brak", odblokowano_at: iso, odblokowal: kto, odblokowanie_powod: powod, termin: null, zmieniono_at: iso }) });
  if (!r.length) return null;
  const p: Pozycja[] = sprawaTeraz.blokada_faktury ?? [];
  await historia(nip, auto ? "odblokowanie_auto" : "odblokowanie", kto, { kwota: grosze(sprawaTeraz.blokada_kwota), faktury: p, powod });
  const k = (await kontakty([nip])).get(nip)!;
  const wynik = { zespol_telegram: 0, klient_telegram: 0 };
  try { wynik.zespol_telegram = await doZespolu(zespolOdblokowanie({ firma: k.nazwa, nip, auto, p, kto, powod })); } catch (e) { console.error("windykacja zespół", String(e).slice(0, 120)); }
  try { wynik.klient_telegram = await doKlienta(nip, k.telegram, tgOdblokowanie(k.nazwa)); } catch (e) { console.error("windykacja klient", String(e).slice(0, 120)); }
  await zamknijZadania(`windykacja-blokada:${nip}:`, auto ? "Obsługa przywrócona automatycznie: wFirma pokazuje opłacone faktury." : `Obsługa przywrócona (${kto}). Powód: ${powod}`).catch(() => undefined);
  return wynik;
}
async function odblokuj(b: Any, ja: Ja) {
  const nip = nipOk(b.klient);
  if (!nip) throw new Blad("Nieprawidłowy klient (NIP).");
  const powod = tekstPowod(b.powod);
  if (!powod) throw new Blad("Podaj powód przywrócenia obsługi (np. porozumienie o spłacie w ratach).");
  const s = await sprawa(nip);
  if (s?.status !== "zablokowany") throw new Blad("Obsługa tego klienta nie jest wstrzymana.", 409);
  const w = await odblokujKlienta(nip, ja.email, powod, false, s);
  if (!w) throw new Blad("Stan klienta zmienił się w międzyczasie — odśwież stronę.", 409);
  return { ok: true, ...w };
}

// ---------------------------------------------------------------- exceptions (administrators)
async function wyjatek(b: Any, ja: Ja) {
  const nip = nipOk(b.klient), akcja = String(b.akcja ?? "") as AkcjaBlokady, powod = tekstPowod(b.powod);
  if (!nip) throw new Blad("Nieprawidłowy klient (NIP).");
  if (!(AKCJE_BLOKADY as readonly string[]).includes(akcja)) throw new Blad("Nieznany rodzaj wyjątku.");
  if (!powod) throw new Blad("Podaj powód wyjątku.");
  const dni = Number(b.dni ?? 1);
  if (!Number.isInteger(dni) || dni < 1 || dni > 30) throw new Blad("Wyjątek może trwać od 1 do 30 dni.");
  const s = await sprawa(nip);
  if (s?.status !== "zablokowany") throw new Blad("Wyjątek dotyczy tylko klienta z wstrzymaną obsługą.", 409);
  const od = new Date(zegar.teraz()), doKiedy = new Date(od.getTime() + dni * 86400000);
  const [w] = await dbJson<Any[]>("windykacja_wyjatki", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ klient: nip, akcja, powod, kto: ja.email, od: od.toISOString(), do_kiedy: doKiedy.toISOString() }) });
  await historia(nip, "wyjatek", ja.email, { powod, dane: { akcja, do_kiedy: doKiedy.toISOString(), id: w?.id } });
  return { ok: true, id: w?.id, do_kiedy: doKiedy.toISOString() };
}
async function wyjatekCofnij(b: Any, ja: Ja) {
  const id = String(b.id ?? "");
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Blad("Nieprawidłowy wyjątek.");
  const r = await dbJson<Any[]>(`windykacja_wyjatki?id=eq.${id}&cofnieto_at=is.null`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ cofnieto_at: new Date(zegar.teraz()).toISOString(), cofnal: ja.email }) });
  if (!r.length) throw new Blad("Ten wyjątek jest już cofnięty albo nie istnieje.", 409);
  await historia(r[0].klient, "wyjatek_cofniety", ja.email, { dane: { akcja: r[0].akcja, id } });
  return { ok: true };
}

// ---------------------------------------------------------------- the scheduled check
export async function sprawdz() {
  const teraz = zegar.teraz(), dzis = dzisWarszawa();
  const wynik = { odblokowane: 0, splacone: 0, zadania: 0, czeka: [] as { klient: string; powod: string }[], dane: null as Any };
  try { wynik.dane = await zadanieStareDane(dzis); } catch (e) { console.error("windykacja dane", String((e as Error)?.message ?? e).slice(0, 160)); }
  const aktywne = (await sprawy()).filter((s) => s.status !== "brak");
  if (!aktywne.length) return wynik;
  const zr = await zrodlo();
  const wszystkie = await otwarte(zr);
  for (const s of aktywne) {
    try {
      const lista: Pozycja[] = s.status === "zablokowany" ? s.blokada_faktury ?? [] : s.wezwanie_faktury ?? [];
      const f = await fakturyKlienta(zr, s.klient, wszystkie, lista);
      if (s.status === "zablokowany") {
        const o = odblokowanie(s, f, dzis, teraz);
        if (o.tak) { if (await odblokujKlienta(s.klient, "system", "wFirma: opłacone wszystkie faktury blokady", true, s)) wynik.odblokowane++; }
        else wynik.czeka.push({ klient: s.klient, powod: o.powod });
        continue;
      }
      if (wezwanieSplacone(s, f, dzis, teraz)) {
        const r = await dbJson<Any[]>(`windykacja_sprawy?klient=eq.${s.klient}&status=eq.wezwanie_wyslane&wezwanie_at=eq.${q(s.wezwanie_at)}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ status: "brak", termin: null, zmieniono_at: new Date(teraz).toISOString() }) });
        if (r.length) { wynik.splacone++; await historia(s.klient, "splacone", "system", { faktury: s.wezwanie_faktury }); await zamknijZadania(`windykacja-termin:${s.klient}:`, "Faktury z wezwania opłacone (wFirma)."); }
        continue;
      }
      const poTerm = f.filter((x) => poTerminie(x, dzis));
      if (czasNaDecyzje(s, poTerm, dzis)) {
        const k = (await kontakty([s.klient], f)).get(s.klient)!;
        const kto = await opiekunKlienta(k.opiekun);
        if (!kto) { console.error("windykacja: brak osoby do decyzji", s.klient); continue; }
        const synced = poTerm.map((x) => x.synced_at ?? "").sort()[0] || null;
        const t = zadanieDecyzji({ firma: k.nazwa, nip: s.klient, s, poTerm: poTerm.map(pozycja), synced, swieze: poTerm.every((x) => swieza(x.synced_at, teraz)) });
        if (await zadanie(`windykacja-termin:${s.klient}:${String(s.wezwanie_at).slice(0, 19)}`, kto, t, dzis, true)) {
          wynik.zadania++;
          await historia(s.klient, "zadanie", "system", { kwota: sumy(poTerm.map(pozycja)).PLN ?? 0, dane: { dla: kto } });
        }
      }
    } catch (e) { console.error("windykacja sprawdz", s.klient, String((e as Error)?.message ?? e).slice(0, 160)); }
  }
  return wynik;
}

// ---------------------------------------------------------------- the panel copy: the loader and the staleness task
const KTO_IMPORT = "system: zbieranie faktur z panelu wFirma";
/** The newest complete collection is older than 2 working days: one task for the accounting person per collection
 *  (closed by the next complete load). Nothing before the first load. */
async function zadanieStareDane(dzis: string) {
  const k = kontrola(await importy(), dzis, KsiegTerminy?.czyWolny);
  if (!k.ostatni || !k.stare) return { stare: false, zadanie: false, dni_robocze: k.dni_robocze };
  const kto = await opiekunKlienta("");
  if (!kto) { console.error("windykacja: brak osoby do zadania o danych"); return { stare: true, zadanie: false, dni_robocze: k.dni_robocze }; }
  const t = {
    tytul: "Faktury z wFirma nieaktualne — uruchom zbieranie faktur (Windykacja)",
    opis: [
      k.ostatni_pelny ? `Ostatnie pełne zbieranie faktur sprzedaży biura z wFirma: ${dataCzas(k.ostatni_pelny)} (${k.dni_robocze} dni robocze temu).` : "Żadne zbieranie faktur z wFirma nie było jeszcze pełne.",
      "Do czasu nowych danych Windykacja pokazuje kwoty z tamtego dnia: wezwanie i blokada wymagają potwierdzenia, że zaległości sprawdzono w wFirma, a automatyczne odblokowanie czeka.",
      "Co zrobić: uruchomić zbieranie (tools/wfirma-faktury/README.md — zbierz.js w przeglądarce zalogowanej do wFirma, potem wczytaj.py --real) albo sprawdzić, czemu codzienne zadanie się nie wykonało. Zadanie zamknie się samo po pełnym wczytaniu.",
    ].join("\n\n"),
  };
  const nowe = await zadanie(`windykacja-faktury-stare:${String(k.ostatni_pelny ?? "brak").slice(0, 19)}`, kto, t, dzis, false);
  return { stare: true, zadanie: nowe, dni_robocze: k.dni_robocze };
}
/** The loader: validate, plan (panel.ts), and — unless dry — write, log, close the staleness task and, after a
 *  complete collection, run the check at once. */
export async function importPanelu(b: Any) {
  const d = b?.dane ?? {}, teraz = zegar.teraz(), terazIso = new Date(teraz).toISOString(), dzis = dzisWarszawa(), dry = b?.dry !== false;
  if (String(d.firma ?? "") !== BIURO_WFIRMA) throw new Blad(`Dane nie pochodzą z firmy biura w wFirma (${BIURO_WFIRMA}).`);
  const pobMs = Date.parse(String(d.pobrano_at ?? ""));
  if (!/^\d{4}-\d{2}-\d{2}T/.test(String(d.pobrano_at ?? "")) || isNaN(pobMs) || pobMs > teraz + 600000 || pobMs < teraz - 4 * 86400000) throw new Blad("Nieprawidłowy czas zbierania (pobrano_at): najwyżej 4 dni wstecz.");
  if (!Array.isArray(d.faktury) || d.faktury.length > 20000) throw new Blad("Brak listy faktur (albo ponad 20 000 wierszy).");
  const pobIso = new Date(pobMs).toISOString();
  const uwagi: string[] = (Array.isArray(d.uwagi) ? d.uwagi : []).slice(0, 30).map((x: unknown) => czysc(x, 200));
  const odrzucone: string[] = [], m = new Map<string, WierszPanelu>();
  let duplikaty = 0;
  for (const x of d.faktury) {
    const r = normalizuj(x, pobIso);
    if ("blad" in r) { odrzucone.push(czysc(r.blad, 100)); continue; }
    if (m.has(r.w.numer)) duplikaty++;
    m.set(r.w.numer, r.w);
  }
  const ok = okno(d.od, d.do);
  let pelny = d.pelny === true && d.firma_ok === true && !!ok && !odrzucone.length;
  if (d.pelny === true && !pelny) uwagi.push("zbieranie niepełne dla portalu: " + [!ok && "brak okna od–do", d.firma_ok !== true && "firma niepotwierdzona", odrzucone.length && `odrzucone wiersze: ${odrzucone.length}`].filter(Boolean).join(", "));
  const poprz = (await dbJson<Any[]>("windykacja_faktury_import?select=pobrano_at&order=pobrano_at.desc&limit=1")) ?? [];
  const ostatni = poprz.map((x) => String(x.pobrano_at)).sort().pop();
  if (ostatni && Date.parse(ostatni) >= pobMs) throw new Blad(`Te dane są starsze niż ostatnio wczytane (${dataCzas(ostatni)}) — nic nie zapisano.`, 409, { kod: "starsze" });
  const stare = await pageAll<WierszPanelu>(`windykacja_faktury?select=${KOL_P}`);
  if (pelny && ok) {
    // a "complete" collection that is much smaller than what the table holds for the same months marks nothing missing
    const wOknie = stare.filter((w) => w.stan !== "nieznany" && w.data_wystawienia && w.data_wystawienia >= ok.od && w.data_wystawienia <= ok.doDnia).length;
    if (wOknie >= 20 && m.size < wOknie / 2) { pelny = false; uwagi.push(`podejrzanie mało faktur (${m.size} wobec ${wOknie} w tabeli) — braków nie oznaczono`); }
  }
  const plan = planImportu(stare, [...m.values()], { pelny, od: ok?.od ?? null, doDnia: ok?.doDnia ?? null, terazIso, dzis });
  const usuniete = plan.usun.length + plan.usun_nieznane.length + plan.usun_przedawnione.length;
  // the answer goes to the loader's terminal: counts only (no NIPs, no rejected lines); `sprawdz` is reduced below
  const wynik = {
    dry, pelny, pobrano_at: pobIso, od: ok?.od ?? null, do: ok?.doDnia ?? null, wierszy: m.size, odrzucone: odrzucone.length, duplikaty,
    nowe: plan.roznice.nowe, zmienione: plan.roznice.zmienione, nieznane: plan.nieznane.length, usuniete: usuniete, pominiete_retencja: plan.pominiete_retencja,
    liczby: plan.liczby, roznice: plan.roznice, uwagi, sprawdz: null as Any,
  };
  if (dry) return wynik;
  for (let i = 0; i < plan.upsert.length; i += 500) {
    await dbJson("windykacja_faktury?on_conflict=numer", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(plan.upsert.slice(i, i + 500)) });
  }
  for (let i = 0; i < plan.nieznane.length; i += 50) {
    await dbJson(`windykacja_faktury?numer=in.${wLiscie(plan.nieznane.slice(i, i + 50))}&stan=neq.nieznany`, { method: "PATCH", body: JSON.stringify({ stan: "nieznany", brak_od: terazIso }) });
  }
  // retention (panel.ts): each list deleted with the state it was planned for, so nothing else can go
  for (const [lista, stan] of [[plan.usun, "eq.paid"], [plan.usun_nieznane, "eq.nieznany"], [plan.usun_przedawnione, "in.(unpaid,undefined)"]] as const) {
    for (let i = 0; i < lista.length; i += 50) await dbJson(`windykacja_faktury?numer=in.${wLiscie(lista.slice(i, i + 50))}&stan=${stan}`, { method: "DELETE" });
  }
  await dbJson("windykacja_faktury_import", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
    pobrano_at: pobIso, pelny, od: ok?.od ?? null, do_dnia: ok?.doDnia ?? null, wierszy: m.size, nowe: plan.roznice.nowe, zmienione: plan.roznice.zmienione,
    nieznane: plan.nieznane.length, odrzucone: odrzucone.length, usuniete, liczby: plan.liczby, roznice: plan.roznice, uwagi: uwagi.length ? uwagi : null, kto: KTO_IMPORT,
  }) });
  // the load log keeps 24 months as well
  await dbJson(`windykacja_faktury_import?at=lt.${q(minusMiesiace(dzis, RETENCJA_MIES) + "T00:00:00Z")}`, { method: "DELETE" }).catch((e) => console.error("windykacja: retencja logu", String(e).slice(0, 120)));
  if (pelny) {
    await zamknijZadania("windykacja-faktury-stare:", "Wczytano pełne dane faktur z wFirma.").catch(() => undefined);
    const sp = await sprawdz();
    wynik.sprawdz = { odblokowane: sp.odblokowane, splacone: sp.splacone, zadania: sp.zadania, czeka: sp.czeka.length, dane: sp.dane };
  }
  return wynik;
}

// ---------------------------------------------------------------- the handler
export async function obsluz(req: Request): Promise<Response> {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);
  let b: Any;
  try { b = await req.json(); } catch { return json({ error: "Nieprawidłowy JSON." }, 400, origin); }
  try {
    if (b?.action === "sprawdz") {
      if (!isCron(req)) return json({ error: "Brak dostępu." }, 403, origin);
      return json({ ok: true, ...(await sprawdz()) }, 200, origin);
    }
    if (b?.action === "import_panel") {
      if (!isCron(req)) return json({ error: "Brak dostępu." }, 403, origin);
      return json({ ok: true, ...(await importPanelu(b)) }, 200, origin);
    }
    const ja = await portalKsiegowosc(req);
    if (!ja) return json({ error: "Brak dostępu do sekcji Księgowość." }, 403, origin);
    const akcja = typeof b?.action === "string" ? b.action : "";
    if (TYLKO_ADMIN.has(akcja)) { if (!ja.admin) return json({ error: "Tylko administrator." }, 403, origin); }
    else {
      if (!Object.hasOwn(AKCJE, akcja)) return json({ error: "Nieznana akcja." }, 400, origin);
      if (!mozna(ja, BAZA)) return json(odmowa(BAZA), 403, origin);
      if (!mozna(ja, AKCJE[akcja])) return json(odmowa(AKCJE[akcja]), 403, origin);
    }
    switch (akcja) {
      case "przeglad": return json(await przeglad(ja), 200, origin);
      case "klient": {
        const nip = nipOk(b.klient);
        if (!nip) throw new Blad("Nieprawidłowy klient (NIP).");
        return json(await klientWidok(nip, ja), 200, origin);
      }
      case "wezwanie": return json(await wezwanie(b, ja), 200, origin);
      case "blokuj": return json(await blokuj(b, ja), 200, origin);
      case "odblokuj": return json(await odblokuj(b, ja), 200, origin);
      case "wyjatek": return json(await wyjatek(b, ja), 200, origin);
      case "wyjatek_cofnij": return json(await wyjatekCofnij(b, ja), 200, origin);
    }
    return json({ error: "Nieznana akcja." }, 400, origin);
  } catch (e) {
    if (e instanceof Blad) return json({ error: e.message, ...e.extra }, e.status, origin);
    console.error("windykacja", String((e as Error)?.message ?? e).slice(0, 300));
    return json({ error: "Wewnętrzny błąd serwera." }, 500, origin);
  }
}

Deno.serve(obsluz);
