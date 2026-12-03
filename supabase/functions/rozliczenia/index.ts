// Rozliczenia kadr — the monthly HR billing of each client firm (page rozliczenia-kadr.html). The rules are in
// logic.ts; this file reads the data, checks who asks, writes the lines and talks to wFirma.
//
// Staff (POST JSON, portal JWT with the Kadry section; Uprawnienia szczegółowe keys below):
//   { action: "miesiac", miesiac: "RRRR-MM" }                       kadry.rozliczenia
//       -> clients with totals, status and settings, the lines, the checks (flags); the partner's share only for an
//          administrator. Reading never writes.
//   { action: "przelicz", miesiac, klient? }                         kadry.rozliczenia.edycja (fallback; normally automatic)
//   { action: "dodaj", miesiac, klient, usluga, ilosc, cena?, opis, zgloszenie_id? }   kadry.rozliczenia.edycja
//   { action: "zmien", id, ilosc?, cena?, powod }  /  { action: "wylacz", id, powod }  /  { action: "przywroc", id }
//                                                                    kadry.rozliczenia.edycja
//   { action: "zatwierdz" | "cofnij", miesiac, klient }              kadry.rozliczenia.zatwierdzanie
//   { action: "ustawienia", klient, bez_faktury, nabywca_nip, nabywca_nazwa, platnosc, zawieszony, notatka }
//                                                                    kadry.rozliczenia.ustawienia
//   { action: "partner", klient, udzial, partner? }                  administrators only
//   { action: "raport", miesiac, klient, potwierdzam: true }         kadry.rozliczenia.raport
//       -> the branded mail with the client's report (HTML attachment, raport.ts says why) to the firm's e-mail in the
//          clients base (never an address from the browser); only an approved or invoiced month. Goes through
//          zRejestrem (the registry of sent mail); every send is logged on the month (who, when, to whom). The wFirma
//          invoice is not attached: the mail says it comes from wFirma separately. The report is also kept as a file
//          (bucket rozliczenia-raporty) for the client profile — written on approval and on each send.
//   { action: "faktura", miesiac, klient, potwierdzam: true }        kadry.rozliczenia.wfirma
//       -> a DRAFT invoice in wFirma ("Faktura robocza VAT", type normal_draft, auto_send 0): not numbered, not
//          booked, not mailed, not sent to KSeF until a person issues it in wFirma. Only for an approved month;
//          one per client and month (id_external "td-rk-<NIP>-<RRRR-MM>" is looked up first, so a lost answer is
//          never followed by a second draft).
// Scheduler (header x-cron-key):
//   { action: "kolejka" }  every 2 minutes while the queue holds something: the clients whose worker cards or ordered
//                          documents changed (database trigger) are recomputed — draft months only; an approved month
//                          gets a "korekta" mark instead.
//   { action: "noc" }      nightly safety net: the whole sync window for every client, corrections of approved
//                          months, the month's check task, and on the first working day the approval task.
//
// Only this function writes the rozliczenia_* tables (service role); the database itself refuses a change of a line in
// a month that is no longer a draft.

import {
  type Cena, czytajCene, czytajIlosc, FLAGI, type Flaga, fakturaWfirma, grosze, type Istniejaca, KLIENT, type Karta, klientKarty, korekta, kluczZatrudnienia, opisFlag,
  miesiac as czytajMiesiac, mOf, mPlus, NAZWY, oknoSynchronizacji, osobaKarty, pierwszyRoboczy, sumy, synchronizuj, tekstPowod, udzialPartnera,
  USLUGI, type Usluga, wylicz, type Wyliczona, type ZadanieZam, zl,
} from "./logic.ts";
import { mozna, odmowa, wylaczone, type Wyl } from "../_shared/uprawnienia.ts";
import nodemailer from "npm:nodemailer@6.9.14";
import { firstMail } from "../_shared/klienci.ts";
import { zRejestrem } from "../_shared/maile.ts";
import { LOGO_ZALACZNIK } from "../_shared/mail_html.ts";
import { mailRaportu, nazwaRaportu, raportKlienta } from "./raport.ts";
import "../asystent/ksieg-terminy.js";

// deno-lint-ignore no-explicit-any
type Any = any;
const env = (k: string) => Deno.env.get(k) ?? "";
const SUPABASE_URL = env("SUPABASE_URL"), ANON = env("SUPABASE_ANON_KEY"), SERVICE = env("SUPABASE_SERVICE_ROLE_KEY"), CRON_KEY = env("CRON_KEY");
const WF = "https://api2.wfirma.pl";
/** The first month the portal bills (go-live); earlier months stay in the sheet. */
export const START = env("ROZLICZENIA_START") || "2026-11";
const wfGotowe = () => !!(env("WFIRMA_ACCESS_KEY") && env("WFIRMA_SECRET_KEY") && env("WFIRMA_APP_KEY") && env("WFIRMA_COMPANY_ID"));
const KsiegTerminy = (globalThis as Any).KsiegTerminy;
const SMTP_USER = () => env("SMTP_USER") || "kadry@td-group.pl";
const MAIL_FROM = () => `TD Consulting Group — Kadry <${SMTP_USER()}>`;
/** The way out of the mail (replaced in the tests: nothing is ever sent from there). */
export const poczta = {
  wyslij: (m: Any) => nodemailer.createTransport({ host: env("SMTP_HOST") || "smtp.jdm.pl", port: Number(env("SMTP_PORT") || "465"), secure: true, auth: { user: SMTP_USER(), pass: env("SMTP_PASS") } }).sendMail(m),
};

const AKCJE: Record<string, string> = {
  miesiac: "kadry.rozliczenia", przelicz: "kadry.rozliczenia.edycja", dodaj: "kadry.rozliczenia.edycja", zmien: "kadry.rozliczenia.edycja",
  wylacz: "kadry.rozliczenia.edycja", przywroc: "kadry.rozliczenia.edycja", zatwierdz: "kadry.rozliczenia.zatwierdzanie", cofnij: "kadry.rozliczenia.zatwierdzanie",
  ustawienia: "kadry.rozliczenia.ustawienia", faktura: "kadry.rozliczenia.wfirma", raport: "kadry.rozliczenia.raport",
};

function cors(origin: string | null) {
  return { "Access-Control-Allow-Origin": origin ?? "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Vary": "Origin" };
}
function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(origin) } });
}
class Blad extends Error { constructor(message: string, public status = 400) { super(message); } }
function db(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json", "x-portal-funkcja": "rozliczenia", ...(init.headers ?? {}) } });
}
async function dbJson<T = Any>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await db(path, init);
  if (!r.ok) {
    const t = await r.text();
    // the lock of a closed month (55000) and a broken rule come back to the person in words
    if (/"code":"55000"/.test(t)) throw new Blad("Ten miesiąc jest już zatwierdzony — pozycji nie można zmieniać. Cofnij zatwierdzenie, jeśli to konieczne.", 409);
    // code and message only: the details of a refused row ("Failing row contains …") hold names of workers
    let e: Any = null; try { e = JSON.parse(t); } catch { /* not JSON */ }
    throw new Error(path.split("?")[0] + ": " + r.status + " " + (e ? `${e.code ?? ""} ${String(e.message ?? "").slice(0, 160)}` : t.slice(0, 80)));
  }
  return r.status === 204 ? (null as T) : await r.json().catch(() => null as T);
}
async function pageAll<T>(path: string): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await db(path, { headers: { Range: `${from}-${from + 999}`, "Range-Unit": "items" } });
    if (!r.ok) throw new Error(path.split("?")[0] + ": " + r.status);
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
async function portalKadry(req: Request): Promise<Ja | null> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const u = await r.json(), m = u?.app_metadata ?? {};
  const kadry = m.portal_admin === true || !Array.isArray(m.portal_sections) || m.portal_sections.includes("kadry");
  return m.portal === true && kadry && u.email ? { email: String(u.email).toLowerCase(), admin: m.portal_admin === true, wyl: wylaczone(m) } : null;
}
const q = encodeURIComponent;
const inLista = (l: string[]) => `(${l.map((x) => `"${x.replace(/["\\]/g, "")}"`).join(",")})`;
const dzisWarszawa = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(new Date());

// ---------------------------------------------------------------- reading the data
// only the payload fields the rules read; each comes under a short alias and is put back into `payload`
const POLA = ["z_nip", "z_nazwa", "u_od", "u_do", "u_bezterminowo", "u_typ", "k_pup", "k_zus", "praca_sami", "zamow_praca", "_archiwum", "p_obywatelstwo", "p_pesel", "p_imiona", "p_nazwisko"];
const KOLUMNY = "id,status,created_at,worker_name," + POLA.map((k, i) => `q${i}:payload->${k}`).join(",");
async function karty(): Promise<Karta[]> {
  const rows = await pageAll<Any>(`zatrudnienie_zgloszenia?select=${KOLUMNY}&order=created_at.asc`);
  return rows.map((r) => { const p: Any = {}; POLA.forEach((k, i) => { const v = r["q" + i]; if (v !== null && v !== undefined) p[k] = v; delete r["q" + i]; }); return { ...r, payload: p }; });
}
const cennik = () => pageAll<Cena>("rozliczenia_cennik?select=usluga,klient,netto,vat_stawka,od:wazna_od,do:wazna_do&order=wazna_od.asc");
type Miesiac = { klient: string; miesiac: string; status: string; korekta?: Any; wfirma_id?: number | null; [k: string]: Any };
const POZ = "id,klient,miesiac,usluga,zgloszenie_id,osoba,ilosc,cena_netto,vat_stawka,netto,vat,brutto,zrodlo,zrodlo_ref,data_zdarzenia,opis,klucz,zmieniona_powod,wylaczona,wylaczona_powod,created_at,created_by,changed_at,changed_by";

/** Lines of the month (optionally of some clients) plus every line that holds one of the computed keys. */
async function istniejace(m: string, wyl: Wyliczona[], klienci: string[] | null): Promise<Istniejaca[]> {
  const out = new Map<string, Istniejaca>();
  const f = klienci ? `&klient=in.${q(inLista(klienci))}` : "";
  for (const l of await pageAll<Istniejaca>(`rozliczenia_pozycje?select=${POZ}&miesiac=eq.${m}-01${f}`)) out.set(l.id, l);
  const klucze = wyl.map((w) => w.klucz);
  for (let i = 0; i < klucze.length; i += 80) {
    for (const l of await pageAll<Istniejaca>(`rozliczenia_pozycje?select=${POZ}&klucz=in.${q(inLista(klucze.slice(i, i + 80)))}`)) out.set(l.id, l);
  }
  return [...out.values()];
}
async function statusy(m: string): Promise<Record<string, Miesiac>> {
  const l = await pageAll<Miesiac>(`rozliczenia_miesiace?select=*&miesiac=eq.${m}-01`);
  return Object.fromEntries(l.map((x) => [x.klient, x]));
}

// ---------------------------------------------------------------- recomputation (staff fallback, queue, night)
type Dane = { karty: Karta[]; zadania: ZadanieZam[]; cennik: Cena[] };
const dane = async (): Promise<Dane> => { const [k, z, c] = await Promise.all([karty(), pageAll<ZadanieZam>(`portal_zadania?select=klucz,status,done_at&klucz=like.zamow_praca:*`), cennik()]); return { karty: k, zadania: z, cennik: c }; };
/** Recompute month m for some clients (null = every client): draft months get the lines, approved ones a correction
 *  mark. Idempotent: a second run with the same data changes nothing. */
async function przelicz(m: string, klienci: string[] | null, kto: string, d: Dane) {
  const w = wylicz({ miesiac: m, karty: d.karty, zadania: d.zadania, cennik: d.cennik });
  const wyl = klienci ? w.linie.filter((l) => klienci.includes(l.klient)) : w.linie;
  const ist = await istniejace(m, wyl, klienci);
  const st = await statusy(m);
  const s = synchronizuj({ miesiac: m, wyliczone: wyl, istniejace: ist, statusy: Object.fromEntries(Object.entries(st).map(([k, v]) => [k, v.status])) });
  const teraz = new Date().toISOString();
  if (s.dodaj.length) {
    for (let i = 0; i < s.dodaj.length; i += 200) {
      await dbJson("rozliczenia_pozycje?on_conflict=klucz", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
        body: JSON.stringify(s.dodaj.slice(i, i + 200).map((x) => ({ ...x, miesiac: m + "-01", zrodlo: "auto", created_by: kto }))) });
    }
  }
  for (const z of s.zmien) await dbJson(`rozliczenia_pozycje?id=eq.${z.id}&zrodlo=eq.auto&zmieniona_powod=is.null&wylaczona=is.false`, { method: "PATCH", body: JSON.stringify({ cena_netto: z.cena_netto, vat_stawka: z.vat_stawka, osoba: z.osoba, changed_at: teraz, changed_by: kto }) });
  for (let i = 0; i < s.usun.length; i += 100) await dbJson(`rozliczenia_pozycje?id=in.(${s.usun.slice(i, i + 100).join(",")})&zrodlo=eq.auto&zmieniona_powod=is.null&wylaczona=is.false`, { method: "DELETE" });
  // the month rows of the clients that have lines (draft); approved ones: is a correction pending?
  const dotkniete = new Set<string>([...wyl.map((x) => x.klient), ...ist.filter((l) => l.miesiac === m + "-01").map((l) => l.klient)]);
  const nowe = [...dotkniete].filter((k) => !st[k]).map((k) => ({ klient: k, miesiac: m + "-01", przeliczono_at: teraz, zmienil: kto }));
  if (nowe.length) await dbJson("rozliczenia_miesiace?on_conflict=klient,miesiac", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(nowe) });
  const szkice = [...dotkniete].filter((k) => st[k]?.status === "draft");
  for (let i = 0; i < szkice.length; i += 100) await dbJson(`rozliczenia_miesiace?miesiac=eq.${m}-01&status=eq.draft&klient=in.${q(inLista(szkice.slice(i, i + 100)))}`, { method: "PATCH", body: JSON.stringify({ przeliczono_at: teraz, korekta: null }) });
  let korekty = 0;
  for (const k of Object.keys(st).filter((k) => st[k].status !== "draft" && (!klienci || klienci.includes(k)))) {
    const kor = korekta({ miesiac: m, klient: k, wyliczone: wyl, istniejace: ist });
    if (JSON.stringify(kor) === JSON.stringify(st[k].korekta ? { dodac: st[k].korekta.dodac, usunac: st[k].korekta.usunac, zmienic: st[k].korekta.zmienic } : null)) continue;
    await dbJson(`rozliczenia_miesiace?klient=eq.${q(k)}&miesiac=eq.${m}-01`, { method: "PATCH", body: JSON.stringify({ korekta: kor ? { ...kor, at: teraz } : null }) });
    if (kor) korekty++;
  }
  return { dodano: s.dodaj.length, zmieniono: s.zmien.length, usunieto: s.usun.length, zamkniete: s.zamkniete, korekty, flagi: [...w.flagi, ...s.flagi].filter((f) => !klienci || klienci.includes(f.klient)) };
}
async function oknoTeraz(): Promise<string[]> {
  const sz = await pageAll<{ miesiac: string }>(`rozliczenia_miesiace?select=miesiac&status=eq.draft&miesiac=gte.${START}-01`);
  return oknoSynchronizacji(dzisWarszawa(), START, [...new Set(sz.map((x) => mOf(x.miesiac)))]);
}

// ---------------------------------------------------------------- the month view
async function widokMiesiaca(m: string, ja: Ja) {
  const d = await dane();
  const w = wylicz({ miesiac: m, karty: d.karty, zadania: d.zadania, cennik: d.cennik });
  const [poz, st, baza, ust, partner] = await Promise.all([
    pageAll<Any>(`rozliczenia_pozycje?select=${POZ}&miesiac=eq.${m}-01&order=usluga.asc,osoba.asc`),
    statusy(m),
    pageAll<Any>("klienci_obsluga?select=id,nip,nazwa,status,koniec_od,zakres_kadry"),
    pageAll<Any>("rozliczenia_klienci?select=*"),
    ja.admin ? pageAll<Any>("rozliczenia_partner?select=*") : Promise.resolve([]),
  ]);
  const kontakt = await kontaktyKlientow([...new Set([...poz.map((p) => p.klient), ...Object.keys(st)])]);
  // what a recomputation would still change (normally nothing: the queue keeps the window in sync)
  const s = synchronizuj({ miesiac: m, wyliczone: w.linie, istniejace: [...poz, ...(await istniejace(m, w.linie, null)).filter((l) => !poz.some((p) => p.id === l.id))], statusy: Object.fromEntries(Object.entries(st).map(([k, v]) => [k, v.status])) });
  const flagi: Flaga[] = [...w.flagi, ...s.flagi];
  for (const [k, v] of Object.entries(st)) if (v.korekta) flagi.push({ klient: k, rodzaj: "korekta", tekst: FLAGI.korekta + ` (do dodania ${v.korekta.dodac}, do usunięcia ${v.korekta.usunac}, do zmiany ${v.korekta.zmienic})` });
  const nazwy = new Map<string, string>();
  for (const k of d.karty) { const kl = klientKarty(k.payload); if (kl && !nazwy.has(kl) && k.payload.z_nazwa) nazwy.set(kl, String(k.payload.z_nazwa).slice(0, 200)); }
  const bazaPo = new Map<string, Any>();
  for (const b of baza) { if (b.nip) bazaPo.set(b.nip, b); bazaPo.set(b.id, b); }
  const klienci = new Set<string>([...poz.map((p) => p.klient), ...Object.keys(st), ...flagi.map((f) => f.klient)]);
  const ustPo = new Map(ust.map((u) => [u.klient, u])), partPo = new Map(partner.map((p) => [p.klient, p]));
  const lista = [...klienci].map((k) => {
    const b = bazaPo.get(k), sum = sumy(poz.filter((p) => p.klient === k)), stan = st[k];
    const udzial = ja.admin ? Number(partPo.get(k)?.udzial ?? 50) : null;
    return {
      klient: k, nip: /^\d{10}$/.test(k) ? k : null, nazwa: b?.nazwa ?? nazwy.get(k) ?? k.replace(/^nazwa:/, ""), w_bazie: !!b,
      obsluga: b ? { status: b.status, koniec_od: b.koniec_od, kadry: b.zakres_kadry } : null,
      status: stan?.status ?? "draft", przeliczono_at: stan?.przeliczono_at ?? null, zatwierdzil: stan?.zatwierdzil ?? null, zatwierdzono_at: stan?.zatwierdzono_at ?? null,
      wfirma_id: stan?.wfirma_id ?? null, wfirma_numer: stan?.wfirma_numer ?? null, faktura_at: stan?.faktura_at ?? null, faktura_w_toku: !!stan?.faktura_start,
      email: kontakt.get(k)?.email || null, raport: stan?.raport_wyslano_at ? { wyslano_at: stan.raport_wyslano_at, do: stan.raport_do, wyslal: stan.raport_wyslal } : null,
      netto: zl(sum.netto), vat: zl(sum.vat), brutto: zl(sum.brutto),
      partner: ja.admin ? { nazwa: partPo.get(k)?.partner ?? "Rel Project", udzial, kwota: zl(udzialPartnera(sum.netto, udzial!)) } : undefined,
      ustawienia: ustPo.get(k) ?? null,
      do_przeliczenia: s.dodaj.filter((x) => x.klient === k).length + s.zmien.filter((x) => poz.some((p) => p.id === x.id && p.klient === k)).length + s.usun.filter((id) => poz.some((p) => p.id === id && p.klient === k)).length,
    };
  }).sort((a, b) => a.nazwa.localeCompare(b.nazwa, "pl"));
  const moze = (k: string) => mozna(ja, k);
  return {
    miesiac: m, start: START, admin: ja.admin, wfirma_gotowe: wfGotowe(),
    uprawnienia: { edycja: moze("kadry.rozliczenia.edycja"), zatwierdzanie: moze("kadry.rozliczenia.zatwierdzanie"), ustawienia: moze("kadry.rozliczenia.ustawienia"), wfirma: moze("kadry.rozliczenia.wfirma"), raport: moze("kadry.rozliczenia.raport") },
    poczta_gotowa: !!env("SMTP_PASS"),
    uslugi: USLUGI.map((u) => ({ kod: u, nazwa: NAZWY[u] })),
    cennik: d.cennik.filter((c) => c.od <= `${m}-28` && (c.do === null || c.do >= `${m}-01`)),
    klienci: lista, pozycje: poz, flagi,
    // the workers of each client, for picking a person on a manual line
    pracownicy: d.karty.filter((k) => k.status !== "nowe").map((k) => ({ id: k.id, klient: klientKarty(k.payload), osoba: osobaKarty(k), archiwum: k.status === "archiwum" })),
  };
}

// ---------------------------------------------------------------- the client's report
/** Name and e-mail of clients from the clients base (portal_klienci, service role): the first valid address. */
async function kontaktyKlientow(klienci: string[]): Promise<Map<string, { nazwa: string; email: string }>> {
  const out = new Map<string, { nazwa: string; email: string }>();
  for (let i = 0; i < klienci.length; i += 80) {
    const l = await pageAll<Any>(`portal_klienci?select=id,nazwa:dane->>nazwa,email:dane->>email&id=in.${q(inLista(klienci.slice(i, i + 80)))}`);
    for (const r of l) out.set(r.id, { nazwa: String(r.nazwa ?? ""), email: firstMail(String(r.email ?? "")) });
  }
  return out;
}
/** The report of an approved month written to Storage (what the client profile hands out). Returns the path. */
async function zapiszRaport(mies: Miesiac, html: string): Promise<string> {
  const path = `${/^\d{10}$/.test(mies.klient) ? mies.klient : mies.id}/${mOf(mies.miesiac)}.html`;
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/rozliczenia-raporty/${path}`, { method: "POST", headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "text/html", "x-upsert": "true" }, body: new TextEncoder().encode(html) });
  if (!r.ok) { await r.body?.cancel(); throw new Error("raport: zapis pliku " + r.status); }
  await r.body?.cancel();
  await dbJson(`rozliczenia_miesiace?klient=eq.${q(mies.klient)}&miesiac=eq.${mies.miesiac}`, { method: "PATCH", body: JSON.stringify({ raport_path: path }) });
  return path;
}
async function raportMiesiaca(klient: string, m: string) {
  const [mies] = await dbJson<Miesiac[]>(`rozliczenia_miesiace?select=*&klient=eq.${q(klient)}&miesiac=eq.${m}-01`);
  const linie = (await dbJson<Any[]>(`rozliczenia_pozycje?select=${POZ}&klient=eq.${q(klient)}&miesiac=eq.${m}-01`)).filter((l) => !l.wylaczona);
  const k = (await kontaktyKlientow([klient])).get(klient);
  const firma = k?.nazwa || klient.replace(/^nazwa:/, "");
  const html = raportKlienta({ firma, nip: /^\d{10}$/.test(klient) ? klient : null, miesiac: m, pozycje: linie, dzis: dzisWarszawa() });
  return { mies, linie, firma, email: k?.email ?? "", html };
}
async function wyslijRaport(b: Any, ja: Ja) {
  const M = czytajMiesiac(b.miesiac), klient = String(b.klient ?? "");
  if (!M || !KLIENT.test(klient)) throw new Blad("Brak miesiąca albo klienta.");
  if (b.potwierdzam !== true) throw new Blad("Potwierdź wysłanie raportu.");
  if (!env("SMTP_PASS")) throw new Blad("Poczta nie jest skonfigurowana (SMTP_PASS).", 503);
  const r = await raportMiesiaca(klient, M.m);
  if (!r.mies || !["zatwierdzony", "zafakturowany"].includes(r.mies.status)) throw new Blad("Raport wysyła się dopiero po zatwierdzeniu miesiąca.", 409);
  if (!r.email) throw new Blad("Brak e-maila tej firmy w bazie klientów — uzupełnij go w Bazie klientów.", 409);
  if (!r.linie.length) throw new Blad("Brak pozycji w tym miesiącu.", 409);
  const t = sumy(r.linie), faktura = r.mies.wfirma_numer || null;
  const m = mailRaportu({ firma: r.firma, miesiac: M.m, netto: t.netto, vat: t.vat, brutto: t.brutto, faktura });
  const plik = nazwaRaportu(r.firma, M.m), bytes = new TextEncoder().encode(r.html);
  await zapiszRaport(r.mies, r.html).catch((e) => console.error("rozliczenia raport plik", String((e as Error)?.message ?? e).slice(0, 120)));
  await zRejestrem({
    funkcja: "rozliczenia", rodzaj: "raport", dzial: "kadry.rozliczenia", od: MAIL_FROM(), do: r.email, udw: SMTP_USER(), temat: m.subject, tekst: m.text,
    zalaczniki: [{ nazwa: plik, typ: "text/html", bytes }], nip: /^\d{10}$/.test(klient) ? klient : null, klientNazwa: r.firma, kto: ja.email,
  }, () => poczta.wyslij({ from: MAIL_FROM(), to: r.email, bcc: SMTP_USER(), subject: m.subject, text: m.text, html: m.html,
    attachments: [{ filename: plik, content: bytes, contentType: "text/html; charset=utf-8" }, LOGO_ZALACZNIK()] }));
  const teraz = new Date().toISOString(), wpis = { at: teraz, kto: ja.email, do: r.email, faktura };
  await dbJson(`rozliczenia_miesiace?klient=eq.${q(klient)}&miesiac=eq.${M.od}`, { method: "PATCH", body: JSON.stringify({
    raport_wyslano_at: teraz, raport_wyslal: ja.email, raport_do: r.email, raport_wysylki: [...(Array.isArray(r.mies.raport_wysylki) ? r.mies.raport_wysylki : []), wpis].slice(-50) }) });
  return { ok: true, do: r.email, faktura };
}

// ---------------------------------------------------------------- staff changes of single lines
async function otwartyMiesiac(klient: string, m: string) {
  const r = await dbJson<Miesiac[]>(`rozliczenia_miesiace?select=status&klient=eq.${q(klient)}&miesiac=eq.${m}-01`);
  if (r[0] && r[0].status !== "draft") throw new Blad("Ten miesiąc jest już zatwierdzony — cofnij zatwierdzenie, aby coś zmienić.", 409);
}
async function linia(id: unknown): Promise<Any> {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new Blad("Nieprawidłowa pozycja.");
  const r = await dbJson<Any[]>(`rozliczenia_pozycje?select=${POZ}&id=eq.${id}`);
  if (!r[0]) throw new Blad("Nie ma takiej pozycji.", 404);
  return r[0];
}

// ---------------------------------------------------------------- wFirma
async function wfirma(module: string, action: string, body: unknown): Promise<Any> {
  const url = `${WF}/${module}/${action}?inputFormat=json&outputFormat=json&company_id=${q(env("WFIRMA_COMPANY_ID"))}`;
  const r = await fetch(url, { method: "POST", signal: AbortSignal.timeout(25000), headers: { accessKey: env("WFIRMA_ACCESS_KEY"), secretKey: env("WFIRMA_SECRET_KEY"), appKey: env("WFIRMA_APP_KEY"), "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => null);
  const code = data?.status?.code;
  if (r.status !== 200 || code !== "OK") throw new Error(`wFirma ${module}/${action}: HTTP ${r.status}, ${code ?? "?"}`);
  return data;
}
const rekordy = (data: Any, mn: string, poj: string): Any[] => Object.entries(data?.[mn] ?? {}).filter(([k]) => /^\d+$/.test(k)).map(([, v]) => (v as Any)?.[poj]).filter(Boolean);

/** How old a claim of the wFirma call may be before another call takes it over (a call lasts at most ~80 s). */
const FAKTURA_ZAWIS = 15 * 60 * 1000;
/** id_external of the draft: the client's NIP (or, for a client without one, the id of the month row) and the month. */
export const idZewnetrzne = (klient: string, miesiacId: string, m: string) => `td-rk-${/^\d{10}$/.test(klient) ? klient : String(miesiacId)}-${m}`;
async function faktura(b: Any, ja: Ja) {
  const M = czytajMiesiac(b.miesiac), klient = String(b.klient ?? "");
  if (!M || !KLIENT.test(klient)) throw new Blad("Brak miesiąca albo klienta.");
  if (b.potwierdzam !== true) throw new Blad("Potwierdź przygotowanie szkicu faktury.");
  if (!wfGotowe()) throw new Blad("Integracja z wFirma nie jest jeszcze skonfigurowana (brak klucza aplikacji lub firmy). Wystaw fakturę ręcznie.", 503);
  const [mies] = await dbJson<Miesiac[]>(`rozliczenia_miesiace?select=*&klient=eq.${q(klient)}&miesiac=eq.${M.m}-01`);
  if (!mies || mies.status !== "zatwierdzony") throw new Blad(mies?.status === "zafakturowany" ? "Szkic faktury za ten miesiąc już jest w wFirma." : "Najpierw zatwierdź miesiąc.", 409);
  const [u] = await dbJson<Any[]>(`rozliczenia_klienci?select=*&klient=eq.${q(klient)}`);
  if (u?.bez_faktury) throw new Blad("Dla tego klienta nie wystawiamy faktur (ustawienia klienta).", 409);
  if (u?.zawieszony) throw new Blad("Rozliczenia tego klienta są zawieszone (ustawienia klienta).", 409);
  const nabywca = u?.nabywca_nip || (/^\d{10}$/.test(klient) ? klient : "");
  if (!nabywca) throw new Blad("Klient nie ma NIP — uzupełnij NIP firmy albo nabywcę w ustawieniach.", 409);
  // claim the month: a second click (or a second person) waits for this one; a claim older than FAKTURA_ZAWIS (the
  // call died between wFirma and the database) may be taken over — the id_external lookup below finds its draft
  const zawis = new Date(Date.now() - FAKTURA_ZAWIS).toISOString();
  const claim = await dbJson<Any[]>(`rozliczenia_miesiace?klient=eq.${q(klient)}&miesiac=eq.${M.m}-01&status=eq.zatwierdzony&wfirma_id=is.null&or=(faktura_start.is.null,faktura_start.lt.${q(`"${zawis}"`)})`,
    { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ faktura_start: new Date().toISOString() }) });
  if (!claim.length) throw new Blad("Szkic faktury dla tego klienta jest właśnie przygotowywany.", 409);
  const zwolnij = () => dbJson(`rozliczenia_miesiace?klient=eq.${q(klient)}&miesiac=eq.${M.m}-01&wfirma_id=is.null`, { method: "PATCH", body: JSON.stringify({ faktura_start: null }) }).catch(() => undefined);
  // the lines are read only now: while the claim holds, the month cannot be un-approved, so they are the approved ones
  const linie = (await dbJson<Any[]>(`rozliczenia_pozycje?select=usluga,ilosc,cena_netto,vat_stawka,opis,wylaczona&klient=eq.${q(klient)}&miesiac=eq.${M.m}-01`)).filter((l) => !l.wylaczona);
  if (!linie.length) { await zwolnij(); throw new Blad("Brak pozycji do zafakturowania.", 409); }
  // one draft per CLIENT and month — not per buyer: two clients invoiced to the same entity get two drafts, and a
  // change of the buyer in the settings does not open the way to a second draft of the same month
  const idZewn = idZewnetrzne(klient, claim[0].id, M.m);
  try {
    // 1) was it created already (an earlier answer lost on the way)?
    const byl = rekordy(await wfirma("invoices", "find", { invoices: { parameters: { conditions: { condition: { field: "id_external", operator: "eq", value: idZewn } }, limit: 5 } } }), "invoices", "invoice")[0];
    let inv = byl;
    if (!inv) {
      const kon = rekordy(await wfirma("contractors", "find", { contractors: { parameters: { conditions: { condition: { field: "nip", operator: "eq", value: nabywca } }, limit: 2 } } }), "contractors", "contractor")[0];
      if (!kon?.id) { await zwolnij(); throw new Blad(`W wFirma nie ma kontrahenta z NIP ${nabywca}. Dodaj go w wFirma i spróbuj ponownie.`, 409); }
      const body = fakturaWfirma({ miesiac: M.m, kontrahentId: String(kon.id), linie, dzis: dzisWarszawa(), idZewn, uwagi: u?.platnosc ?? null });
      inv = rekordy(await wfirma("invoices", "add", body), "invoices", "invoice")[0];
      if (!inv?.id) throw new Error("wFirma invoices/add: brak id w odpowiedzi");
    }
    await dbJson(`rozliczenia_miesiace?klient=eq.${q(klient)}&miesiac=eq.${M.m}-01`, { method: "PATCH", body: JSON.stringify({
      status: "zafakturowany", wfirma_id: Number(inv.id), wfirma_numer: String(inv.fullnumber ?? "").slice(0, 100) || null, wfirma_typ: String(inv.type ?? "normal_draft") === "normal" ? "normal" : "normal_draft",
      faktura_przez: ja.email, faktura_at: new Date().toISOString(), faktura_start: null, zmienil: ja.email }) });
    return { ok: true, wfirma_id: Number(inv.id), numer: inv.fullnumber ?? null, juz_byl: !!byl };
  } catch (e) {
    if (e instanceof Blad) throw e;
    await zwolnij();
    console.error("rozliczenia faktura", String((e as Error)?.message ?? e).slice(0, 200));
    throw new Blad("wFirma nie przyjęła szkicu faktury. Sprawdź w wFirma, czy szkic nie powstał, i spróbuj ponownie (ponowna próba nie utworzy drugiego).", 502);
  }
}

// ---------------------------------------------------------------- scheduled work
async function kolejka() {
  const q0 = await dbJson<{ id: number; klient: string }[]>("rozliczenia_kolejka?select=id,klient&order=id.asc&limit=500");
  if (!q0.length) return { klienci: 0 };
  const klienci = [...new Set(q0.map((x) => x.klient))], d = await dane();
  const wynik: Record<string, unknown> = {};
  for (const m of await oknoTeraz()) wynik[m] = await przelicz(m, klienci, "system", d).then((r) => ({ dodano: r.dodano, zmieniono: r.zmieniono, usunieto: r.usunieto, korekty: r.korekty }));
  // approved months older than the window: only a correction mark
  const stare = await pageAll<{ miesiac: string }>(`rozliczenia_miesiace?select=miesiac&status=neq.draft&miesiac=gte.${START}-01&klient=in.${q(inLista(klienci))}`);
  const okno = new Set(Object.keys(wynik));
  for (const m of [...new Set(stare.map((x) => mOf(x.miesiac)))].filter((m) => !okno.has(m))) await przelicz(m, klienci, "system", d);
  for (let i = 0; i < q0.length; i += 200) await dbJson(`rozliczenia_kolejka?id=in.(${q0.slice(i, i + 200).map((x) => Number(x.id)).join(",")})`, { method: "DELETE" });
  return { klienci: klienci.length, miesiace: wynik };
}
async function zadanie(klucz: string, tytul: string, opis: string, termin: string | null, m: string) {
  const r = await db("rpc/portal_pracownik_domyslny", { method: "POST", body: JSON.stringify({ p_dzial: "kadry" }) });
  const kto = r.ok ? String(await r.json().catch(() => "") ?? "") : "";
  if (!kto.includes("@")) { console.error("rozliczenia: brak osoby z kadr"); return; }
  const z = { created_by: "system", assignee: kto.toLowerCase(), tytul: tytul.slice(0, 200), opis: opis.slice(0, 8000), termin, pilne: false, zrodlo: "system", klucz, link: `rozliczenia-kadr.html#m=${m}` };
  await dbJson("portal_zadania?on_conflict=klucz", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(z) });
  // an open task gets the current list
  await dbJson(`portal_zadania?klucz=eq.${q(klucz)}&status=in.(nowe,w_toku)`, { method: "PATCH", body: JSON.stringify({ opis: z.opis }) });
}
async function noc() {
  const d = await dane(), dzis = dzisWarszawa(), wynik: Record<string, unknown> = {};
  const okno = await oknoTeraz();
  for (const m of okno) { const r = await przelicz(m, null, "system", d); wynik[m] = { dodano: r.dodano, zmieniono: r.zmieniono, usunieto: r.usunieto, korekty: r.korekty, flagi: r.flagi.length }; }
  const stare = await pageAll<{ miesiac: string }>(`rozliczenia_miesiace?select=miesiac&status=neq.draft&miesiac=gte.${mPlus(mOf(dzis), -6)}-01`);
  for (const m of [...new Set(stare.map((x) => mOf(x.miesiac)))].filter((m) => !okno.includes(m) && m >= START)) await przelicz(m, null, "system", d);
  const nazwy = new Map<string, string>();
  for (const b of await pageAll<Any>("klienci_obsluga?select=id,nip,nazwa")) { nazwy.set(b.id, b.nazwa); if (b.nip) nazwy.set(b.nip, b.nazwa); }
  const flagiMies = async (m: string) => {
    const w = wylicz({ miesiac: m, karty: d.karty, zadania: d.zadania, cennik: d.cennik });
    const st = await statusy(m);
    return [...w.flagi, ...Object.entries(st).filter(([, v]) => v.korekta).map(([k]) => ({ klient: k, rodzaj: "korekta", tekst: FLAGI.korekta }))];
  };
  const pl = (m: string) => `${m.slice(5, 7)}.${m.slice(0, 4)}`;
  // the checks of the current month: one task per month, its list refreshed every night while it is open
  const biez = mOf(dzis);
  if (biez >= START) {
    const f = await flagiMies(biez);
    if (f.length) await zadanie(`rozliczenia-kontrola:${biez}`, `Rozliczenia kadr ${pl(biez)}: dane do sprawdzenia`,
      `Rozliczenie bieżącego miesiąca liczy się samo z Rejestru. Te sprawy wymagają decyzji (nic nie zostało zgadnięte):\n\n${opisFlag(f, nazwy)}\n\nSzczegóły: strona „Rozliczenia kadr”.`, null, biez);
  }
  // month end: on the first working day, the approval task for the month that ended
  const poprz = mPlus(biez, -1);
  if (poprz >= START && KsiegTerminy && pierwszyRoboczy(biez, KsiegTerminy.czyWolny) === dzis) {
    const f = await flagiMies(poprz);
    await zadanie(`rozliczenia:${poprz}`, `Sprawdź i zatwierdź rozliczenie za ${pl(poprz)}`,
      `Rozliczenie kadr za ${pl(poprz)} jest policzone. Sprawdź klientów i zatwierdź miesiąc; potem „Przygotuj fakturę w wFirma” (szkic) i raport dla klienta.\n\n` +
      (f.length ? `Klienci z uwagami:\n${opisFlag(f, nazwy)}` : "Brak uwag."), dzis, poprz);
    wynik.zadanie_zatwierdzenia = poprz;
  }
  return wynik;
}

// ---------------------------------------------------------------- the handler
Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);
  let b: Any;
  try { b = await req.json(); } catch { return json({ error: "Nieprawidłowy JSON." }, 400, origin); }
  try {
    if (b?.action === "kolejka" || b?.action === "noc") {
      if (!isCron(req)) return json({ error: "Brak dostępu." }, 403, origin);
      return json({ ok: true, ...(b.action === "kolejka" ? await kolejka() : await noc()) }, 200, origin);
    }
    const ja = await portalKadry(req);
    if (!ja) return json({ error: "Brak dostępu do sekcji Kadry." }, 403, origin);
    const akcja = typeof b?.action === "string" ? b.action : "";
    if (akcja === "partner") { if (!ja.admin) return json({ error: "Tylko administrator." }, 403, origin); }
    else {
      if (!Object.hasOwn(AKCJE, akcja)) return json({ error: "Nieznana akcja." }, 400, origin);
      // the page key first (it is the ancestor of the others), then the action's own key
      if (!mozna(ja, "kadry.rozliczenia")) return json(odmowa("kadry.rozliczenia"), 403, origin);
      if (!mozna(ja, AKCJE[akcja])) return json(odmowa(AKCJE[akcja]), 403, origin);
    }
    const M = czytajMiesiac(b.miesiac);
    const teraz = new Date().toISOString();
    switch (akcja) {
      case "miesiac": {
        if (!M) throw new Blad("Nieprawidłowy miesiąc.");
        return json(await widokMiesiaca(M.m, ja), 200, origin);
      }
      case "przelicz": {
        if (!M) throw new Blad("Nieprawidłowy miesiąc.");
        if (M.m < START) throw new Blad(`Portal rozlicza od ${START.slice(5)}.${START.slice(0, 4)}; wcześniejsze miesiące są w arkuszu.`);
        const k = b.klient == null ? null : String(b.klient);
        if (k !== null && !KLIENT.test(k)) throw new Blad("Nieprawidłowy klient.");
        const r = await przelicz(M.m, k ? [k] : null, ja.email, await dane());
        return json({ ok: true, dodano: r.dodano, zmieniono: r.zmieniono, usunieto: r.usunieto, zamkniete: r.zamkniete, korekty: r.korekty }, 200, origin);
      }
      case "dodaj": {
        const klient = String(b.klient ?? ""), usluga = String(b.usluga ?? "") as Usluga;
        if (!M || !KLIENT.test(klient)) throw new Blad("Brak miesiąca albo klienta.");
        if (!(USLUGI as readonly string[]).includes(usluga)) throw new Blad("Nieznana usługa.");
        const opis = tekstPowod(b.opis);
        if (!opis) throw new Blad("Opis jest wymagany (co i dlaczego dodajesz).");
        const ilosc = czytajIlosc(b.ilosc ?? 1);
        if (!ilosc) throw new Blad("Nieprawidłowa ilość.");
        await otwartyMiesiac(klient, M.m);
        const c = await dbJson<Cena[]>(`rozliczenia_cennik?select=usluga,klient,netto,vat_stawka,od:wazna_od,do:wazna_do&usluga=eq.${usluga}`);
        const wazna = c.filter((x) => x.od <= M.od && (x.do === null || x.do >= M.od));
        const cenaL = wazna.find((x) => x.klient === klient) ?? wazna.find((x) => x.klient === null) ?? null;
        const cena = b.cena !== undefined && b.cena !== null && b.cena !== "" ? czytajCene(b.cena) : cenaL?.netto != null ? zl(grosze(cenaL.netto)) : null;
        if (!cena) throw new Blad("Podaj cenę netto (cennik nie ma ceny tej usługi na ten miesiąc).");
        let zgl: string | null = null, osoba: string | null = null, zglOd: string | null = null;
        if (b.zgloszenie_id) {
          const [k] = await dbJson<Any[]>(`zatrudnienie_zgloszenia?select=${KOLUMNY}&id=eq.${q(String(b.zgloszenie_id))}`);
          if (!k) throw new Blad("Nie ma takiego pracownika.");
          const p: Any = {}; POLA.forEach((f, i) => { if (k["q" + i] != null) p[f] = k["q" + i]; });
          if (klientKarty(p) !== klient) throw new Blad("Pracownik należy do innej firmy.");
          zgl = k.id; osoba = osobaKarty({ ...k, payload: p }); zglOd = typeof p.u_od === "string" && /^\d{4}-\d{2}-\d{2}$/.test(p.u_od) ? p.u_od : null;
        }
        // a per-person service of a known worker gets the same key as the automatic line would: never twice
        const klucz = !zgl || usluga === "dodatkowe" ? `reczna:${crypto.randomUUID()}`
          : usluga === "obsluga" || usluga === "uop" ? `${usluga}:${zgl}:${M.m}`
          : usluga === "zatrudnienie" ? (zglOd ? kluczZatrudnienia(zgl, zglOd) : `reczna:${crypto.randomUUID()}`) : `${usluga}:${zgl}`;
        const r = await db("rozliczenia_pozycje", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({
          klient, miesiac: M.od, usluga, zgloszenie_id: zgl, osoba, ilosc, cena_netto: cena, vat_stawka: cenaL?.vat_stawka ?? 23, zrodlo: "reczna", opis, klucz, created_by: ja.email }) });
        if (r.status === 409) { await r.body?.cancel(); throw new Blad("Ta usługa dla tego pracownika jest już rozliczona (w tym albo innym miesiącu).", 409); }
        if (!r.ok) { const t = await r.text(); if (/55000/.test(t)) throw new Blad("Ten miesiąc jest już zatwierdzony.", 409); throw new Error("dodaj: " + r.status); }
        await dbJson("rozliczenia_miesiace?on_conflict=klient,miesiac", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify([{ klient, miesiac: M.od, zmienil: ja.email }]) });
        return json({ ok: true, pozycja: (await r.json())[0] }, 200, origin);
      }
      case "zmien": {
        const l = await linia(b.id), powod = tekstPowod(b.powod);
        if (!powod) throw new Blad("Podaj powód zmiany.");
        const zm: Any = { zmieniona_powod: powod, changed_at: teraz, changed_by: ja.email };
        if (b.ilosc !== undefined) { const v = czytajIlosc(b.ilosc); if (!v) throw new Blad("Nieprawidłowa ilość."); zm.ilosc = v; }
        if (b.cena !== undefined) { const v = czytajCene(b.cena); if (!v) throw new Blad("Nieprawidłowa cena."); zm.cena_netto = v; }
        if (b.opis !== undefined) { const v = tekstPowod(b.opis); if (!v) throw new Blad("Opis jest za krótki."); zm.opis = v; }
        await otwartyMiesiac(l.klient, mOf(l.miesiac));
        await dbJson(`rozliczenia_pozycje?id=eq.${l.id}`, { method: "PATCH", body: JSON.stringify(zm) });
        return json({ ok: true }, 200, origin);
      }
      case "wylacz": case "przywroc": {
        const l = await linia(b.id), powod = akcja === "wylacz" ? tekstPowod(b.powod) : null;
        if (akcja === "wylacz" && !powod) throw new Blad("Podaj powód wyłączenia pozycji.");
        await otwartyMiesiac(l.klient, mOf(l.miesiac));
        await dbJson(`rozliczenia_pozycje?id=eq.${l.id}`, { method: "PATCH", body: JSON.stringify({ wylaczona: akcja === "wylacz", wylaczona_powod: powod, changed_at: teraz, changed_by: ja.email }) });
        return json({ ok: true }, 200, origin);
      }
      case "zatwierdz": case "cofnij": {
        const klient = String(b.klient ?? "");
        if (!M || !KLIENT.test(klient)) throw new Blad("Brak miesiąca albo klienta.");
        if (akcja === "cofnij") {
          const r = await dbJson<Any[]>(`rozliczenia_miesiace?klient=eq.${q(klient)}&miesiac=eq.${M.od}&status=eq.zatwierdzony&wfirma_id=is.null&faktura_start=is.null`,
            { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ status: "draft", zatwierdzil: null, zatwierdzono_at: null, netto: null, vat: null, brutto: null, raport_path: null, zmienil: ja.email }) });
          if (!r.length) throw new Blad("Nie można cofnąć: miesiąc nie jest zatwierdzony albo szkic faktury już powstał.", 409);
          return json({ ok: true }, 200, origin);
        }
        // approve only what the data says now: pending changes first
        const d = await dane();
        const w = wylicz({ miesiac: M.m, karty: d.karty, zadania: d.zadania, cennik: d.cennik, klient });
        const ist = await istniejace(M.m, w.linie, [klient]);
        const s = synchronizuj({ miesiac: M.m, klient, wyliczone: w.linie, istniejace: ist, statusy: {} });
        if ((s.dodaj.length || s.zmien.length || s.usun.length) && b.mimo_zmian !== true) throw new Blad("Dane w Rejestrze zmieniły się od ostatniego przeliczenia — odśwież stronę (przelicz) i sprawdź przed zatwierdzeniem.", 409);
        const linie = ist.filter((l) => l.klient === klient && l.miesiac === M.od) as Any[];
        if (!linie.some((l) => !l.wylaczona)) throw new Blad("Brak pozycji do zatwierdzenia.", 409);
        const t = sumy(linie);
        const zm = { status: "zatwierdzony", zatwierdzil: ja.email, zatwierdzono_at: teraz, netto: zl(t.netto), vat: zl(t.vat), brutto: zl(t.brutto), korekta: null, zmienil: ja.email };
        await dbJson("rozliczenia_miesiace?on_conflict=klient,miesiac", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify([{ klient, miesiac: M.od, zmienil: ja.email }]) });
        // the database freezes the totals from the lines under the row lock (trigger); what comes back is what counts
        const r = await dbJson<Any[]>(`rozliczenia_miesiace?klient=eq.${q(klient)}&miesiac=eq.${M.od}&status=eq.draft`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(zm) });
        if (!r.length) throw new Blad("Miesiąc jest już zatwierdzony.", 409);
        const zatw = { netto: zl(grosze(r[0].netto)), vat: zl(grosze(r[0].vat)), brutto: zl(grosze(r[0].brutto)) };
        try { const rr = await raportMiesiaca(klient, M.m); if (rr.mies) await zapiszRaport(rr.mies, rr.html); }
        catch (e) { console.error("rozliczenia raport plik", String((e as Error)?.message ?? e).slice(0, 120)); }
        return json({ ok: true, ...zatw }, 200, origin);
      }
      case "ustawienia": {
        const klient = String(b.klient ?? "");
        if (!KLIENT.test(klient)) throw new Blad("Nieprawidłowy klient.");
        const nip = String(b.nabywca_nip ?? "").replace(/\D/g, "");
        if (nip && nip.length !== 10) throw new Blad("NIP nabywcy musi mieć 10 cyfr.");
        const t = (v: unknown, max: number) => { const s = typeof v === "string" ? v.trim() : ""; return s ? s.slice(0, max) : null; };
        await dbJson("rozliczenia_klienci?on_conflict=klient", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({
          klient, bez_faktury: b.bez_faktury === true, nabywca_nip: nip || null, nabywca_nazwa: t(b.nabywca_nazwa, 300), platnosc: t(b.platnosc, 300),
          zawieszony: b.zawieszony === true, notatka: t(b.notatka, 1000), zmienil: ja.email, zmieniono_at: teraz }) });
        return json({ ok: true }, 200, origin);
      }
      case "partner": {
        const klient = String(b.klient ?? ""), u = Number(String(b.udzial ?? "").replace(",", "."));
        if (!KLIENT.test(klient) || !Number.isFinite(u) || u < 0 || u > 100) throw new Blad("Udział musi być liczbą od 0 do 100.");
        const partner = typeof b.partner === "string" && b.partner.trim() ? b.partner.trim().slice(0, 100) : "Rel Project";
        await dbJson("rozliczenia_partner?on_conflict=klient", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ klient, partner, udzial: Math.round(u * 100) / 100, zmienil: ja.email, zmieniono_at: teraz }) });
        return json({ ok: true }, 200, origin);
      }
      case "faktura":
        return json(await faktura(b, ja), 200, origin);
      case "raport":
        return json(await wyslijRaport(b, ja), 200, origin);
    }
    return json({ error: "Nieznana akcja." }, 400, origin);
  } catch (e) {
    if (e instanceof Blad) return json({ error: e.message }, e.status, origin);
    console.error("rozliczenia", String((e as Error)?.message ?? e).slice(0, 300));
    return json({ error: "Wewnętrzny błąd serwera." }, 500, origin);
  }
});
