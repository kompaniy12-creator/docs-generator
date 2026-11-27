// Skany akt osobowych: an upload link for a person without a portal account, automatic intake, HR inbox,
// completeness of the files and the daily control.
//
// Upload link (header x-skany-token; the page skany.html — the holder can only send, never read or list):
//   POST { action: "sesja" }                          is the link alive -> { ok, nazwa, wazny_do, max_plik }
//   POST { action: "start", nazwa, rozmiar, mime, sha256, partia, firma?, notatka? }
//        -> { id, url } a one-file signed upload address in the private bucket akta-skany, or { duplikat: true }
//   POST { action: "gotowe", id }                     the file is in place -> queued for reading
// Scheduled (header x-cron-key):
//   POST { action: "przetworz" }   every 5 minutes: reads what arrived (bounded per run and per day), files what is
//        beyond doubt into akta_dokumenty + akta-osobowe, leaves the rest to HR with a proposal and the reasons
//   POST { action: "dzien", dry? } daily: stalled uploads, retention of rejected files, digest tasks about new gaps
//   POST { action: "zdrowie" }     for the watchdog (terminy): scans waiting too long
// Portal (JWT, Kadry; key kadry.akta.skany, reading the completeness: kadry.akta):
//   podglad {id} · przyjmij {id, worker_id, czesc, rodzaj, data_dok} · odrzuc {id, powod} · przywroc {id} · ponow {id}
//   podziel {id, zakresy} · kompletnosc {nip?} · stan
// Administrator only: linki · link_nowy {nazwa, dni, zastap?} · link_uniewaznij {id} · ustawienia {zapisz?} · zadania_podglad
//
// Nothing is filed on a guess and nothing is deleted on its own, except the quarantine copy of a rejected, duplicate
// or split file after the retention period (the row and its trail stay).

import { kluczAkcji, mozna, odmowa, wylaczone, type Wyl } from "../_shared/uprawnienia.ts";
import { digits, isDate, MAX_BYTES, MAX_OBRAZ, odczytaj } from "../akta/odczyt.ts";
import * as L from "./logic.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const CRON_KEY = Deno.env.get("CRON_KEY") ?? "";
const KWARANTANNA = "akta-skany", AKTA = "akta-osobowe";
const BAZA = "kadry.akta.skany";
const AKCJE: Record<string, string> = { kompletnosc: "kadry.akta" };
const ADMIN = new Set(["linki", "link_nowy", "link_uniewaznij", "ustawienia", "zadania_podglad"]);
const KOLEJKA = ["do_przypisania", "do_podzialu", "nieczytelne", "do_konwersji", "blad"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enc = encodeURIComponent;
// deno-lint-ignore no-explicit-any
type Any = any;

function cors(origin: string | null) {
  return { "Access-Control-Allow-Origin": origin ?? "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-skany-token", "Access-Control-Max-Age": "7200", "Vary": "Origin" };
}
function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(origin) } });
}
function db(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
}
async function rows<T = Any>(path: string): Promise<T[]> {
  const r = await db(path);
  if (!r.ok) throw new Error(path.split("?")[0] + ": " + r.status);
  return await r.json();
}
async function wszystkie<T = Any>(path: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await db(path, { headers: { Range: `${from}-${from + 999}`, "Range-Unit": "items" } });
    if (!r.ok) throw new Error(path.split("?")[0] + ": " + r.status);
    const part = await r.json();
    out.push(...part);
    if (part.length < 1000) return out;
  }
}
const patch = (path: string, body: unknown, ret = false) => db(path, { method: "PATCH", headers: ret ? { Prefer: "return=representation" } : {}, body: JSON.stringify(body) });
function st(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/storage/v1/${path}`, { ...init, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, ...(init.headers ?? {}) } });
}
const sciezka = (p: string) => p.split("/").map(enc).join("/");
async function limit(klucz: string, max: number): Promise<boolean> {
  const r = await db("rpc/klienci_limit", { method: "POST", body: JSON.stringify({ p_klucz: klucz, p_max: max, p_ile: 1 }) });
  return r.ok && (await r.json()) === true;
}
async function wpis(akcja: string, kto: string, skan_id: string | null, info: unknown = null, link_id: string | null = null) {
  const r = await db("akta_skany_log", { method: "POST", body: JSON.stringify({ akcja, kto, skan_id, link_id, info }) });
  if (!r.ok) console.error("log", akcja, r.status);
  await r.body?.cancel();
}
async function ust(): Promise<L.Ustawienia> {
  const r = await rows("portal_ustawienia?key=eq.akta_skany&select=value").catch(() => []);
  return L.ustawienia(r[0]?.value);
}
function isCron(req: Request) {
  const k = req.headers.get("x-cron-key") ?? "";
  if (!CRON_KEY || k.length !== CRON_KEY.length) return false;
  let diff = 0;
  for (let i = 0; i < k.length; i++) diff |= k.charCodeAt(i) ^ CRON_KEY.charCodeAt(i);
  return diff === 0;
}
async function portalKadry(req: Request): Promise<{ email: string; admin: boolean; wyl: Wyl } | null> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const u = await r.json();
  const m = u?.app_metadata ?? {};
  const kadry = m.portal_admin === true || !Array.isArray(m.portal_sections) || m.portal_sections.includes("kadry");
  return m.portal === true && kadry ? { email: String(u.email ?? ""), admin: m.portal_admin === true, wyl: wylaczone(m) } : null;
}
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(new Date());
const plusDni = (d: string, n: number) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);

// ---------------------------------------------------------------- data the intake needs
const WORKERS = "zatrudnienie_zgloszenia?select=id,worker_name,status,payload->>z_nip,payload->>z_nazwa,payload->>p_pesel,payload->>p_dataur,payload->>p_imiona,payload->>p_nazwisko&order=id";
const klienci = () => wszystkie<L.Klient>("klienci_baza?select=nip,nazwa&nip=not.is.null&order=id");

async function rozmiarPliku(bucket: string, path: string): Promise<number | null> {
  const r = await st(`object/${bucket}/${sciezka(path)}`, { method: "HEAD" });
  return r.ok ? Number(r.headers.get("content-length") ?? 0) : null;
}
async function usunPlik(bucket: string, path: string) {
  const r = await st(`object/${bucket}/${sciezka(path)}`, { method: "DELETE" });
  await r.body?.cancel();
  return r.ok;
}

/** Files a quarantined scan: the file goes to akta-osobowe, a row to akta_dokumenty (same id), the scan is closed. */
async function zloz(s: Any, pola: Any, kto: string, decyzja: "auto" | "osoba"): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!L.CZYTELNE.has(s.mime)) return { ok: false, error: "Tego formatu (HEIC / TIFF) nie można złożyć w aktach — otwórz plik, zapisz jako PDF albo JPG i dodaj na stronie Akta osobowe, a ten skan odrzuć." };
  const kopia = await st("object/copy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bucketId: KWARANTANNA, sourceKey: s.path, destinationBucket: AKTA, destinationKey: s.path }) });
  if (!kopia.ok) { console.error("kopia", kopia.status, (await kopia.text()).slice(0, 200)); return { ok: false, error: "Nie udało się przenieść pliku do akt — spróbuj ponownie." }; }
  await kopia.body?.cancel();
  const teraz = new Date().toISOString();
  const ins = await db("akta_dokumenty", {
    method: "POST", body: JSON.stringify({
      id: s.id, path: s.path, nazwa: s.nazwa, rozmiar: s.rozmiar, mime: s.mime, uploaded_by: ("skan: " + (s.link_nazwa ?? "link")).slice(0, 120), status: "przypisany",
      nip: pola.nip ?? null, firma: pola.firma ?? null, worker_id: pola.worker_id, worker_name: pola.worker_name ?? null, czesc: pola.czesc, rodzaj: pola.rodzaj ?? null,
      data_dok: pola.data_dok ?? null, strony: pola.strony ?? null, spis: pola.spis ?? [], uwagi: pola.uwagi ?? null,
      ai: { ...(s.odczyt ?? {}), kandydaci: s.propozycja?.kandydaci ?? pola.kandydaci ?? [], skan: { link: s.link_nazwa ?? null, decyzja } },
      sprawdzil: decyzja === "osoba" ? kto : null, sprawdzono_at: decyzja === "osoba" ? teraz : null,
    }),
  });
  if (!ins.ok) { console.error("akta_dokumenty", ins.status, (await ins.text()).slice(0, 200)); await usunPlik(AKTA, s.path); return { ok: false, error: "Nie udało się zapisać dokumentu w aktach — spróbuj ponownie." }; }
  await ins.body?.cancel();
  await (await patch(`akta_skany?id=eq.${s.id}`, { status: "przyjety", akta_id: s.id, decyzja, decyzja_przez: kto, decyzja_at: teraz })).body?.cancel();
  // the document now lives in akta-osobowe; the quarantine copy is not kept twice
  await usunPlik(KWARANTANNA, s.path);
  await wpis("przyjeto", kto, s.id, { decyzja, worker_id: pola.worker_id, nip: pola.nip ?? null, czesc: pola.czesc, rodzaj: pola.rodzaj ?? null });
  return { ok: true };
}

// ---------------------------------------------------------------- the scheduler: read and file
async function przetworz() {
  const u = await ust();
  const info = { wzietych: 0, przyjete: 0, kolejka: 0, bledy: 0, limit: false, wylaczone: u.odbior !== "on" };
  if (u.odbior !== "on") return info;
  const start = Date.now();
  // a reading that died half-way is taken again (three tries, then it is HR's)
  const stare = new Date(Date.now() - 15 * 60000).toISOString();
  for (const z of await rows(`akta_skany?status=eq.analiza&analiza_at=lt.${enc(stare)}&select=id,proby`)) {
    await (await patch(`akta_skany?id=eq.${z.id}&status=eq.analiza`, z.proby >= 3 ? { status: "blad", propozycja: { powody: ["Odczyt nie powiódł się trzy razy — przypisz ręcznie albo odczytaj ponownie."] } } : { status: "nowy" })).body?.cancel();
  }
  const kolejka = await rows(`akta_skany?status=eq.nowy&order=created_at.asc&limit=${u.na_przebieg}&select=*`);
  if (!kolejka.length) return info;
  if (!ANTHROPIC_KEY) throw new Error("Brak konfiguracji odczytu dokumentów.");
  let workers: Any[] | null = null, kl: L.Klient[] | null = null;
  for (const s of kolejka) {
    if (Date.now() - start > 75000) break; // the rest waits for the next run
    const lock = await patch(`akta_skany?id=eq.${s.id}&status=eq.nowy`, { status: "analiza", analiza_at: new Date().toISOString(), proby: (s.proby ?? 0) + 1 }, true);
    if (!lock.ok || !(await lock.json()).length) continue;
    info.wzietych++;
    const odloz = async (status: string, powody: string[], extra: Any = {}) => {
      await (await patch(`akta_skany?id=eq.${s.id}`, { status, propozycja: { ...(extra.propozycja ?? {}), powody }, ...(extra.pola ?? {}) })).body?.cancel();
      await wpis("do_kolejki", "auto", s.id, { status, powody });
      info.kolejka++;
    };
    try {
      const f = await st(`object/${KWARANTANNA}/${sciezka(s.path)}`);
      if (!f.ok) { await f.body?.cancel(); await odloz("blad", ["Nie udało się odczytać pliku z magazynu."]); info.bledy++; continue; }
      const bytes = new Uint8Array(await f.arrayBuffer());
      const sha = await L.sha256Hex(bytes);
      const pola: Any = { sha256_plik: sha, rozmiar: bytes.length };
      // the same file sent twice (also under another name) is not read twice
      const blizniak = (await rows(`akta_skany?or=(sha256_plik.eq.${sha},sha256.eq.${sha})&id=neq.${s.id}&status=not.in.(wysylanie,odrzucony,duplikat)&select=id&limit=1`))[0];
      if (blizniak && blizniak.id !== s.rodzic) {
        await (await patch(`akta_skany?id=eq.${s.id}`, { ...pola, status: "duplikat", decyzja: "auto", decyzja_przez: "auto", decyzja_at: new Date().toISOString(), powod: "Ten sam plik został już przesłany." })).body?.cancel();
        await wpis("duplikat", "auto", s.id, { pierwszy: blizniak.id });
        continue;
      }
      const rodzaj = L.rodzajZBajtow(bytes);
      if (!L.zgodnyRodzaj(rodzaj, s.mime)) { await odloz("do_przypisania", ["Zawartość pliku nie odpowiada jego rodzajowi (" + s.mime + ") — otwórz go i sprawdź."], { pola }); continue; }
      if (!L.CZYTELNE.has(s.mime)) { await odloz("do_konwersji", ["Zdjęcia w formacie HEIC / TIFF nie da się odczytać automatycznie — zapisz je jako JPG albo PDF."], { pola }); continue; }
      if (bytes.length > MAX_BYTES || (s.mime !== "application/pdf" && bytes.length > MAX_OBRAZ)) { await odloz("do_przypisania", ["Plik jest za duży do automatycznego odczytu — przypisz ręcznie."], { pola }); continue; }
      if (!(await limit("skany-ai", u.ai_dzien))) {
        // the day's budget of paid readings is used up: the scan goes back and waits for tomorrow
        await (await patch(`akta_skany?id=eq.${s.id}`, { ...pola, status: "nowy", proby: s.proby ?? 0 })).body?.cancel();
        info.limit = true; info.wzietych--;
        break;
      }
      const o = await odczytaj(bytes, s.mime, ANTHROPIC_KEY);
      if (!o.ok) {
        // a refusal of the model is tried again on a later run; after three tries it is HR's
        await (await patch(`akta_skany?id=eq.${s.id}`, (s.proby ?? 0) + 1 >= 3 ? { ...pola, status: "blad", propozycja: { powody: ["Odczyt nie powiódł się (" + o.http + ") — przypisz ręcznie albo odczytaj ponownie."] } } : { ...pola, status: "nowy" })).body?.cancel();
        info.bledy++;
        continue;
      }
      workers ??= await wszystkie(WORKERS); kl ??= await klienci();
      const a = o.a;
      const d = L.zdecyduj(a, workers, kl, s.firma_hint, u.auto === "on");
      const odczyt = { pracownik: a.pracownik, pracodawca: a.pracodawca, pewnosc: a.pewnosc, czytelny: a.czytelny, wiele_osob: a.wiele_osob === true, analiza: String(a.analiza ?? "").slice(0, 600) };
      Object.assign(pola, { odczyt, zuzycie: o.zuzycie });
      if (d.status === "przyjety") {
        await (await patch(`akta_skany?id=eq.${s.id}`, { ...pola, propozycja: { ...d.propozycja, powody: [] } })).body?.cancel();
        const z = await zloz({ ...s, ...pola, propozycja: d.propozycja }, d.propozycja, "auto", "auto");
        if (z.ok) { info.przyjete++; continue; }
        await odloz("do_przypisania", [z.error], { propozycja: d.propozycja });
        continue;
      }
      await odloz(d.status, d.powody, { propozycja: d.propozycja, pola });
    } catch (e) {
      console.error("skan", s.id, e);
      await (await patch(`akta_skany?id=eq.${s.id}&status=eq.analiza`, { status: "nowy" })).body?.cancel();
      info.bledy++;
    }
  }
  return info;
}

// ---------------------------------------------------------------- completeness
async function daneKompletnosci() {
  const [wym, workers, docs, kl, wiedza] = await Promise.all([
    rows<L.Wymaganie>("akta_wymagania?select=*&order=kolejnosc"),
    wszystkie("zatrudnienie_zgloszenia?select=id,worker_name,status,payload&order=id"),
    wszystkie("akta_dokumenty?status=eq.przypisany&select=id,nip,worker_id,rodzaj,czesc,data_dok,spis,sprawdzil&order=id"),
    wszystkie<Any>("klienci_baza?select=nip,nazwa,kadrowy&nip=not.is.null&order=id"),
    rows("portal_wiedza?dzial=in.(%22Akta%20osobowe%22,Cudzoziemcy)&select=id,temat,podstawa,eli"),
  ]);
  const poOsobie = new Map<string, Any[]>();
  for (const d of docs) if (d.worker_id) (poOsobie.get(d.worker_id) ?? poOsobie.set(d.worker_id, []).get(d.worker_id)!).push(d);
  const firmy = new Map<string, { nip: string; nazwa: string; kadrowy: string; osoby: Any[]; dokumentow: number }>();
  for (const w of workers) {
    const nip = digits(w.payload?.z_nip);
    if (nip.length !== 10) continue;
    const k = kl.find((x) => digits(x.nip) === nip);
    const f = firmy.get(nip) ?? firmy.set(nip, { nip, nazwa: k?.nazwa ?? String(w.payload?.z_nazwa ?? ""), kadrowy: String(k?.kadrowy ?? "").trim(), osoby: [], dokumentow: 0 }).get(nip)!;
    const moje = poOsobie.get(w.id) ?? [];
    f.osoby.push({ w, docs: moje }); f.dokumentow += moje.length;
  }
  return { wym, firmy, wiedza };
}
function kartaFirmy(f: { osoby: Any[] }, wym: L.Wymaganie[], dzis: string) {
  return f.osoby.map(({ w, docs }) => {
    const k = L.kompletnosc(w, docs, wym, dzis);
    return { id: w.id, osoba: String(w.worker_name ?? ""), status: w.status, dokumentow: docs.length, ...k };
  }).sort((a, b) => a.osoba.localeCompare(b.osoba, "pl"));
}

// ---------------------------------------------------------------- the daily control
async function dzien(dry: boolean) {
  const u = await ust(), dzis = today();
  const info: Any = { dokonczone: 0, porzucone: 0, usunietych_plikow: 0, zadania: [] as Any[], zadania_tryb: u.zadania, bez_osoby: 0 };
  // 1. uploads that never said "done": the file is there -> queue it; nothing after a day -> the empty row goes
  const pol = new Date(Date.now() - 30 * 60000).toISOString(), doba = new Date(Date.now() - 86400000).toISOString();
  for (const s of await rows(`akta_skany?status=eq.wysylanie&created_at=lt.${enc(pol)}&select=id,path,rozmiar,created_at&limit=500`)) {
    const n = await rozmiarPliku(KWARANTANNA, s.path);
    if (n !== null && n === s.rozmiar) { if (!dry) { await (await patch(`akta_skany?id=eq.${s.id}&status=eq.wysylanie`, { status: "nowy" })).body?.cancel(); await wpis("wgrano", "auto", s.id, { dokonczono: true }); } info.dokonczone++; }
    else if (s.created_at < doba) { if (!dry) { if (n !== null) await usunPlik(KWARANTANNA, s.path); await (await db(`akta_skany?id=eq.${s.id}&status=eq.wysylanie`, { method: "DELETE" })).body?.cancel(); await wpis("porzucono", "auto", s.id, null); } info.porzucone++; }
  }
  // 2. retention: the quarantine copy of a rejected / duplicate / split file is removed, the row and the trail stay
  const granica = new Date(Date.now() - u.retencja_dni * 86400000).toISOString();
  for (const s of await rows(`akta_skany?status=in.(odrzucony,duplikat,podzielony)&plik_usuniety_at=is.null&decyzja_at=lt.${enc(granica)}&select=id,path,status&limit=500`)) {
    if (!dry) { await usunPlik(KWARANTANNA, s.path); await (await patch(`akta_skany?id=eq.${s.id}`, { plik_usuniety_at: new Date().toISOString() })).body?.cancel(); await wpis("plik_usuniety", "auto", s.id, { status: s.status, po_dniach: u.retencja_dni }); }
    info.usunietych_plikow++;
  }
  // 3. new gaps -> one task per firm for its HR officer (only firms whose files are being kept here)
  const { wym, firmy } = await daneKompletnosci();
  const stan = new Map((await rows("akta_braki_stan?select=nip,braki")).map((x) => [x.nip, new Set<string>(Array.isArray(x.braki) ? x.braki : [])]));
  for (const f of firmy.values()) {
    if (!f.dokumentow) continue;
    const teraz: string[] = [], nowe: { osoba: string; pozycje: L.Pozycja[] }[] = [], znane = stan.get(f.nip) ?? new Set<string>();
    for (const o of kartaFirmy(f, wym, dzis)) {
      // a person without a single scan: one line instead of the whole list; people already in the archive are left alone
      const pozycje: L.Pozycja[] = !o.dokumentow
        ? (o.status === "archiwum" ? [] : [{ kod: "teczka", nazwa: "brak jakichkolwiek skanów akt", czesc: null, poziom: "wymagany", stan: "brak", wazny_do: null, w_rejestrze: null, rozni_sie: false, dokumentow: 0, wiedza_id: null, uwaga: null }])
        : o.pozycje.filter((x) => x.poziom === "wymagany" && x.stan !== "jest");
      const klucze = L.kluczeBrakow(o.id, pozycje);
      teraz.push(...klucze);
      const swieze = pozycje.filter((_, i) => !znane.has(klucze[i]));
      if (swieze.length) nowe.push({ osoba: o.osoba, pozycje: swieze });
    }
    if (nowe.length && (u.zadania === "on" || dry)) {
      const z = L.zadanieBrakow(f.nazwa, f.nip, nowe, dzis);
      let assignee = "";
      const rpc = async (fn: string, b: unknown) => { const r = await db("rpc/" + fn, { method: "POST", body: JSON.stringify(b) }); return r.ok ? String((await r.json()) ?? "") : ""; };
      if (f.kadrowy) assignee = await rpc("portal_pracownik_po_aliasie", { p_alias: f.kadrowy });
      if (!assignee) assignee = await rpc("portal_pracownik_domyslny", { p_dzial: "kadry" });
      if (!assignee) { info.bez_osoby++; continue; }
      info.zadania.push({ ...z, assignee, termin: plusDni(dzis, 7) });
      if (dry) continue;
      // 'reczne' on purpose: the tasks function closes every open 'system' task it did not ask for itself
      const r = await db("portal_zadania?on_conflict=klucz", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ ...z, assignee, created_by: "system", zrodlo: "reczne", termin: plusDni(dzis, 7), pilne: false }) });
      if (!r.ok) { console.error("zadanie", r.status, (await r.text()).slice(0, 200)); continue; }
      await r.body?.cancel();
    }
    // what is known now replaces what was known: a gap that came back after being closed is reported again
    if (!dry && u.zadania === "on") await (await db("akta_braki_stan?on_conflict=nip", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ nip: f.nip, braki: teraz, updated_at: new Date().toISOString() }) })).body?.cancel();
  }
  return info;
}
async function zdrowie(): Promise<string[]> {
  const problems: string[] = [];
  const trzy = new Date(Date.now() - 3 * 86400000).toISOString(), szesc = new Date(Date.now() - 6 * 3600000).toISOString();
  const licz = async (q: string) => { const r = await db(`akta_skany?${q}&select=id`, { headers: { Prefer: "count=exact", Range: "0-0" } }); await r.body?.cancel(); return Number((r.headers.get("content-range") ?? "*/0").split("/")[1]) || 0; };
  const czeka = await licz(`status=in.(${KOLEJKA.join(",")})&created_at=lt.${enc(trzy)}`);
  if (czeka) problems.push(`Akta osobowe: ${czeka} skan(ów) czeka na przejrzenie dłużej niż 3 dni.`);
  if ((await ust()).odbior === "on") { const stoi = await licz(`status=in.(nowy,analiza)&created_at=lt.${enc(szesc)}`); if (stoi) problems.push(`Akta osobowe: ${stoi} skan(ów) nie zostało odczytanych od ponad 6 godzin (limit dzienny albo zatrzymany odczyt).`); }
  return problems;
}

// ---------------------------------------------------------------- the upload link
async function zLinku(req: Request, body: Any, origin: string | null): Promise<Response> {
  const tok = req.headers.get("x-skany-token") ?? "";
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 60) || "?";
  const link = L.tokenOk(tok) ? (await rows(`akta_skany_linki?token_hash=eq.${await L.sha256Hex(tok)}&select=id,nazwa,expires_at,revoked_at`))[0] : null;
  const stan = L.linkStan(link);
  if (stan !== "ok") {
    // only unknown tokens count as guesses
    if (stan === "brak" && !(await limit("skany-zle:" + ip, 20))) return json({ error: "Zbyt wiele prób. Spróbuj ponownie jutro.", kod: "proby" }, 429, origin);
    return json({ error: stan === "wygasl" ? "Ten link stracił ważność. Poproś biuro o nowy." : stan === "uniewazniony" ? "Ten link został wyłączony. Poproś biuro o nowy." : "Link nie działa. Sprawdź, czy został skopiowany w całości.", kod: stan }, 403, origin);
  }
  const u = await ust();
  if (body.action === "sesja") return json({ ok: true, nazwa: link.nazwa, wazny_do: link.expires_at, max_plik: L.MAX_PLIK, odbior: u.odbior === "on" }, 200, origin);
  if (u.odbior !== "on") return json({ error: "Przyjmowanie skanów jest chwilowo wstrzymane. Spróbuj później.", kod: "wstrzymane" }, 503, origin);

  if (body.action === "start") {
    const v = L.sprawdzPlik(body);
    if (!v.ok) return json({ error: v.error, kod: v.kod }, 400, origin);
    const p = v.plik;
    const juz = await rows(`akta_skany?or=(sha256.eq.${p.sha256},sha256_plik.eq.${p.sha256})&status=not.in.(wysylanie,odrzucony)&select=id&limit=1`);
    if (juz.length) { await wpis("duplikat_przy_wysylce", "link", null, { sha256: p.sha256 }, link.id); return json({ ok: true, duplikat: true }, 200, origin); }
    if (!(await limit("skany-pliki:" + link.id, u.link_dzien)) || !(await limit("skany-pliki", u.wszystkie_dzien))) return json({ error: "Dzienny limit plików dla tego linku jest wyczerpany. Dokończ jutro.", kod: "limit" }, 429, origin);
    const id = crypto.randomUUID(), path = id + "/" + L.bezpiecznaNazwa(p.nazwa);
    const ins = await db("akta_skany", { method: "POST", body: JSON.stringify({
      id, path, link_id: link.id, link_nazwa: link.nazwa, partia: UUID.test(body.partia ?? "") ? body.partia : null,
      firma_hint: String(body.firma ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || null, notatka: String(body.notatka ?? "").trim().slice(0, 500) || null,
      nazwa: p.nazwa, rozmiar: p.rozmiar, mime: p.mime, sha256: p.sha256,
    }) });
    if (!ins.ok) { console.error("akta_skany", ins.status, (await ins.text()).slice(0, 200)); return json({ error: "Nie udało się przyjąć pliku — spróbuj ponownie." }, 502, origin); }
    await ins.body?.cancel();
    const s = await st(`object/upload/sign/${KWARANTANNA}/${sciezka(path)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const sj = s.ok ? await s.json() : (await s.body?.cancel(), null);
    if (!sj?.url) { await (await db(`akta_skany?id=eq.${id}`, { method: "DELETE" })).body?.cancel(); return json({ error: "Nie udało się przygotować wysyłki — spróbuj ponownie." }, 502, origin); }
    return json({ ok: true, id, url: `${SUPABASE_URL}/storage/v1${sj.url}`, mime: p.mime }, 200, origin);
  }
  if (body.action === "gotowe") {
    if (!UUID.test(body.id ?? "")) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
    const s = (await rows(`akta_skany?id=eq.${body.id}&link_id=eq.${link.id}&select=id,path,rozmiar,status`))[0];
    if (!s) return json({ error: "Nie znaleziono pliku." }, 404, origin);
    if (s.status !== "wysylanie") return json({ ok: true }, 200, origin);
    const n = await rozmiarPliku(KWARANTANNA, s.path);
    if (n === null) return json({ error: "Plik nie dotarł — wyślij go ponownie.", kod: "brak_pliku" }, 409, origin);
    if (n !== s.rozmiar || n > L.MAX_PLIK) {
      // not the file that was announced: it never becomes a scan
      await usunPlik(KWARANTANNA, s.path); await (await db(`akta_skany?id=eq.${s.id}`, { method: "DELETE" })).body?.cancel();
      return json({ error: "Plik został uszkodzony podczas wysyłki — wyślij go ponownie.", kod: "rozmiar" }, 409, origin);
    }
    await (await patch(`akta_skany?id=eq.${s.id}&status=eq.wysylanie`, { status: "nowy" })).body?.cancel();
    await (await db("rpc/akta_skany_link_uzyty", { method: "POST", body: JSON.stringify({ p_id: link.id, p_bajty: n }) })).body?.cancel();
    await wpis("wgrano", "link", s.id, { ip }, link.id);
    return json({ ok: true }, 200, origin);
  }
  return json({ error: "Nieznana akcja." }, 400, origin);
}

// ---------------------------------------------------------------- HTTP
Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);
  let body: Any;
  try { body = await req.json(); } catch { return json({ error: "Nieprawidłowy JSON." }, 400, origin); }
  if (!body || typeof body !== "object" || typeof body.action !== "string") return json({ error: "Nieznana akcja." }, 400, origin);
  const akcja: string = body.action;
  try {
    if (akcja === "sesja" || akcja === "start" || akcja === "gotowe") return await zLinku(req, body, origin);
    if (akcja === "przetworz" || akcja === "dzien" || akcja === "zdrowie") {
      if (!isCron(req)) return json({ error: "Brak dostępu." }, 403, origin);
      if (akcja === "zdrowie") return json({ ok: true, problems: await zdrowie() }, 200, origin);
      if (akcja === "przetworz") return json({ ok: true, info: await przetworz() }, 200, origin);
      const dry = body.dry === true;
      const lg = dry ? null : await db("portal_zadania_log", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ zadanie: "skany_dzien" }) });
      const lid = lg?.ok ? (await lg.json())[0]?.id : null;
      try {
        const info = await dzien(dry);
        if (lid != null) await (await patch(`portal_zadania_log?id=eq.${lid}`, { ok: true, finished_at: new Date().toISOString(), info: { ...info, zadania: info.zadania.length } })).body?.cancel();
        // the scheduler's answer carries numbers only; the tasks themselves are shown to an administrator (zadania_podglad)
        return json({ ok: true, dry, info: { ...info, zadania: info.zadania.length } }, 200, origin);
      } catch (e) {
        if (lid != null) await (await patch(`portal_zadania_log?id=eq.${lid}`, { ok: false, finished_at: new Date().toISOString(), info: { blad: String((e as Error)?.message ?? e).slice(0, 200) } })).body?.cancel();
        throw e;
      }
    }

    const ja = await portalKadry(req);
    if (!ja) return json({ error: "Brak dostępu (portal, sekcja Kadry)." }, 403, origin);
    if (ADMIN.has(akcja)) { if (!ja.admin) return json({ error: "Tylko administrator." }, 403, origin); }
    else { const klucz = kluczAkcji(AKCJE, akcja, BAZA); if (!mozna(ja, klucz)) return json(odmowa(klucz), 403, origin); }
    const me = ja.email;

    // ---- administrator: links and settings
    if (akcja === "linki") {
      const l = await rows("akta_skany_linki?select=id,created_at,created_by,nazwa,expires_at,revoked_at,revoked_by,last_used_at,n_plikow,n_bajtow&order=created_at.desc&limit=100");
      return json({ linki: l.map((x) => ({ ...x, stan: L.linkStan(x) })) }, 200, origin);
    }
    if (akcja === "link_nowy") {
      const nazwa = String(body.nazwa ?? "").replace(/\s+/g, " ").trim();
      if (nazwa.length < 2 || nazwa.length > 120) return json({ error: "Wpisz imię i nazwisko osoby, która będzie skanować." }, 400, origin);
      const dniW = Math.max(1, Math.min(90, Math.round(Number(body.dni) || 30)));
      if (body.zastap != null) {
        if (!UUID.test(body.zastap)) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
        await (await patch(`akta_skany_linki?id=eq.${body.zastap}&revoked_at=is.null`, { revoked_at: new Date().toISOString(), revoked_by: me })).body?.cancel();
        await wpis("link_uniewazniony", me, null, { zastapiony: true }, body.zastap);
      }
      const token = L.nowyToken();
      const ins = await db("akta_skany_linki", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ nazwa, created_by: me, token_hash: await L.sha256Hex(token), expires_at: new Date(Date.now() + dniW * 86400000).toISOString() }) });
      if (!ins.ok) { console.error("link", ins.status); await ins.body?.cancel(); return json({ error: "Nie udało się utworzyć linku." }, 502, origin); }
      const l = (await ins.json())[0];
      await wpis("link_utworzony", me, null, { nazwa, dni: dniW }, l.id);
      // the token leaves the server this one time; only its hash is stored
      return json({ ok: true, id: l.id, token, wazny_do: l.expires_at }, 200, origin);
    }
    if (akcja === "link_uniewaznij") {
      if (!UUID.test(body.id ?? "")) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
      const r = await patch(`akta_skany_linki?id=eq.${body.id}&revoked_at=is.null`, { revoked_at: new Date().toISOString(), revoked_by: me }, true);
      const n = r.ok ? (await r.json()).length : 0;
      if (n) await wpis("link_uniewazniony", me, null, null, body.id);
      return json({ ok: true, zmieniono: n }, 200, origin);
    }
    if (akcja === "ustawienia") {
      if (body.zapisz && typeof body.zapisz === "object") {
        const nowe = L.ustawienia({ ...(await ust()), ...body.zapisz });
        const r = await db("portal_ustawienia", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ key: "akta_skany", value: { ...nowe, by: me }, updated_at: new Date().toISOString() }) });
        await r.body?.cancel();
        if (!r.ok) return json({ error: "Nie udało się zapisać ustawień." }, 502, origin);
        await wpis("ustawienia", me, null, nowe);
      }
      const dzisAi = (await rows(`klienci_limity?dzien=eq.${new Date().toISOString().slice(0, 10)}&klucz=eq.skany-ai&select=n`).catch(() => []))[0]?.n ?? 0;
      return json({ ustawienia: await ust(), odczytow_dzis: dzisAi }, 200, origin);
    }
    if (akcja === "zadania_podglad") return json({ ok: true, ...(await dzien(true)) }, 200, origin);

    // ---- HR: the inbox
    if (akcja === "stan") {
      const r = await rows("akta_skany?select=status,created_at&status=neq.wysylanie&order=created_at.desc&limit=5000");
      const licznik: Record<string, number> = {};
      for (const x of r) licznik[x.status] = (licznik[x.status] ?? 0) + 1;
      const tydz = new Date(Date.now() - 7 * 86400000).toISOString();
      return json({ licznik, w_tygodniu: r.filter((x) => x.created_at > tydz).length, admin: ja.admin }, 200, origin);
    }
    if (akcja === "kompletnosc") {
      const { wym, firmy, wiedza } = await daneKompletnosci(), dzis = today();
      const nip = digits(body.nip);
      if (nip.length === 10) {
        const f = firmy.get(nip);
        if (!f) return json({ error: "Ta firma nie ma pracowników w Rejestrze." }, 404, origin);
        return json({ nip, firma: f.nazwa, dzis, osoby: kartaFirmy(f, wym, dzis), wiedza }, 200, origin);
      }
      // the overview: every firm with at least one filed document (its files are kept here), numbers only
      const lista = [...firmy.values()].map((f) => {
        const k = f.dokumentow ? kartaFirmy(f, wym, dzis) : [];
        return { nip: f.nip, firma: f.nazwa, osob: f.osoby.length, dokumentow: f.dokumentow, osob_bez_skanow: k.filter((o) => !o.dokumentow && o.status !== "archiwum").length, brakow: k.filter((o) => o.dokumentow).reduce((s, o) => s + o.brakow, 0), niewaznych: k.reduce((s, o) => s + o.pozycje.filter((x) => x.stan === "niewazny" || x.stan === "konczy_sie").length, 0) };
      }).sort((a, b) => a.firma.localeCompare(b.firma, "pl"));
      return json({ dzis, firmy: lista }, 200, origin);
    }

    if (!UUID.test(body.id ?? "")) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
    const s = (await rows(`akta_skany?id=eq.${body.id}&select=*`))[0];
    if (!s) return json({ error: "Nie znaleziono skanu." }, 404, origin);
    const otwarty = KOLEJKA.includes(s.status);

    if (akcja === "podglad") {
      const wAktach = s.status === "przyjety";
      if (s.plik_usuniety_at) return json({ error: "Plik został już usunięty po okresie przechowywania." }, 410, origin);
      const r = await st(`object/sign/${wAktach ? AKTA : KWARANTANNA}/${sciezka(s.path)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn: 300 }) });
      const j = r.ok ? await r.json() : (await r.body?.cancel(), null);
      if (!j?.signedURL) return json({ error: "Nie udało się otworzyć pliku." }, 502, origin);
      return json({ url: `${SUPABASE_URL}/storage/v1${j.signedURL}`, nazwa: s.nazwa, mime: s.mime }, 200, origin);
    }
    if (akcja === "przyjmij") {
      if (!otwarty) return json({ error: "Ten skan został już rozpatrzony.", kod: "zamkniety" }, 409, origin);
      if (!UUID.test(body.worker_id ?? "")) return json({ error: "Wybierz pracownika z listy." }, 400, origin);
      if (!/^[A-EZ]$/.test(body.czesc ?? "")) return json({ error: "Wybierz część akt." }, 400, origin);
      const w = (await rows(`zatrudnienie_zgloszenia?id=eq.${body.worker_id}&select=id,worker_name,payload->>z_nip,payload->>z_nazwa`))[0];
      if (!w) return json({ error: "Nie ma takiej osoby w Rejestrze." }, 404, origin);
      // one conditional update takes the scan, so two people cannot file it twice
      const lock = await patch(`akta_skany?id=eq.${s.id}&status=eq.${s.status}`, { status: "analiza", analiza_at: new Date().toISOString() }, true);
      if (!lock.ok || !(await lock.json()).length) return json({ error: "Ten skan został właśnie rozpatrzony przez kogoś innego.", kod: "zamkniety" }, 409, origin);
      const p = s.propozycja ?? {}, rodzaj = String(body.rodzaj ?? "").trim().slice(0, 200) || p.rodzaj || null;
      const z = await zloz(s, { worker_id: w.id, worker_name: w.worker_name, nip: digits(w.z_nip) || null, firma: w.z_nazwa ?? null, czesc: body.czesc, rodzaj, data_dok: isDate(body.data_dok) ? body.data_dok : null, strony: p.strony ?? null, spis: Array.isArray(p.spis) ? p.spis : [], uwagi: p.uwagi ?? null }, me, "osoba");
      if (!z.ok) { await (await patch(`akta_skany?id=eq.${s.id}`, { status: s.status })).body?.cancel(); return json({ error: z.error }, 502, origin); }
      return json({ ok: true, akta_id: s.id }, 200, origin);
    }
    if (akcja === "odrzuc") {
      const powod = String(body.powod ?? "").trim().slice(0, 500);
      if (powod.length < 3) return json({ error: "Wpisz powód odrzucenia." }, 400, origin);
      if (!otwarty) return json({ error: "Ten skan został już rozpatrzony.", kod: "zamkniety" }, 409, origin);
      const r = await patch(`akta_skany?id=eq.${s.id}&status=eq.${s.status}`, { status: "odrzucony", powod, decyzja: "osoba", decyzja_przez: me, decyzja_at: new Date().toISOString() }, true);
      if (!r.ok || !(await r.json()).length) return json({ error: "Ten skan został właśnie rozpatrzony przez kogoś innego.", kod: "zamkniety" }, 409, origin);
      await wpis("odrzucono", me, s.id, { powod, poprzedni: s.status });
      return json({ ok: true }, 200, origin);
    }
    if (akcja === "przywroc") {
      if (!["odrzucony", "duplikat"].includes(s.status) || s.plik_usuniety_at) return json({ error: "Tego skanu nie można już przywrócić." }, 409, origin);
      await (await patch(`akta_skany?id=eq.${s.id}&status=eq.${s.status}`, { status: "do_przypisania", powod: null, decyzja: null, decyzja_przez: null, decyzja_at: null })).body?.cancel();
      await wpis("przywrocono", me, s.id, { poprzedni: s.status });
      return json({ ok: true }, 200, origin);
    }
    if (akcja === "ponow") {
      if (!otwarty) return json({ error: "Ten skan został już rozpatrzony.", kod: "zamkniety" }, 409, origin);
      if (!L.CZYTELNE.has(s.mime)) return json({ error: "Tego formatu nie da się odczytać automatycznie." }, 400, origin);
      await (await patch(`akta_skany?id=eq.${s.id}&status=eq.${s.status}`, { status: "nowy", proby: 0 })).body?.cancel();
      await wpis("ponowny_odczyt", me, s.id, { poprzedni: s.status });
      return json({ ok: true }, 200, origin);
    }
    if (akcja === "podziel") {
      if (!otwarty) return json({ error: "Ten skan został już rozpatrzony.", kod: "zamkniety" }, 409, origin);
      if (s.mime !== "application/pdf") return json({ error: "Podzielić można tylko plik PDF." }, 400, origin);
      const f = await st(`object/${KWARANTANNA}/${sciezka(s.path)}`);
      if (!f.ok) { await f.body?.cancel(); return json({ error: "Nie udało się odczytać pliku." }, 502, origin); }
      const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
      let src: Any;
      try { src = await PDFDocument.load(new Uint8Array(await f.arrayBuffer()), { ignoreEncryption: false }); } catch { return json({ error: "Tego pliku PDF nie da się podzielić (uszkodzony albo zabezpieczony hasłem)." }, 400, origin); }
      const z = L.zakresyStron(body.zakresy, src.getPageCount());
      if (!z.ok) return json({ error: z.error, stron: src.getPageCount() }, 400, origin);
      const lock = await patch(`akta_skany?id=eq.${s.id}&status=eq.${s.status}`, { status: "analiza", analiza_at: new Date().toISOString() }, true);
      if (!lock.ok || !(await lock.json()).length) return json({ error: "Ten skan został właśnie rozpatrzony przez kogoś innego.", kod: "zamkniety" }, 409, origin);
      const dzieci: string[] = [];
      try {
        const rdzen = L.bezpiecznaNazwa(s.nazwa).replace(/\.pdf$/i, "").slice(0, 60);
        for (const [od, d] of z.zakresy) {
          const out = await PDFDocument.create();
          for (const pg of await out.copyPages(src, Array.from({ length: d - od + 1 }, (_, i) => od - 1 + i))) out.addPage(pg);
          const bytes: Uint8Array = await out.save();
          const id = crypto.randomUUID(), nazwa = `${rdzen}_s${od}${d > od ? "-" + d : ""}.pdf`, path = `${id}/${nazwa}`;
          const up = await st(`object/${KWARANTANNA}/${sciezka(path)}`, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: bytes as BodyInit });
          if (!up.ok) throw new Error("zapis części: " + up.status);
          await up.body?.cancel();
          const ins = await db("akta_skany", { method: "POST", body: JSON.stringify({ id, path, link_id: s.link_id, link_nazwa: s.link_nazwa, partia: s.partia, firma_hint: s.firma_hint, notatka: s.notatka, nazwa, rozmiar: bytes.length, mime: "application/pdf", sha256: await L.sha256Hex(bytes), status: "nowy", rodzic: s.id }) });
          if (!ins.ok) throw new Error("wiersz części: " + ins.status);
          await ins.body?.cancel();
          dzieci.push(id);
        }
      } catch (e) {
        console.error("podzial", e);
        for (const id of dzieci) { const d = (await rows(`akta_skany?id=eq.${id}&select=path`))[0]; if (d) await usunPlik(KWARANTANNA, d.path); await (await db(`akta_skany?id=eq.${id}`, { method: "DELETE" })).body?.cancel(); }
        await (await patch(`akta_skany?id=eq.${s.id}`, { status: s.status })).body?.cancel();
        return json({ error: "Podział nie powiódł się — spróbuj ponownie." }, 502, origin);
      }
      await (await patch(`akta_skany?id=eq.${s.id}`, { status: "podzielony", decyzja: "osoba", decyzja_przez: me, decyzja_at: new Date().toISOString() })).body?.cancel();
      await wpis("podzielono", me, s.id, { zakresy: z.zakresy, czesci: dzieci });
      return json({ ok: true, czesci: dzieci.length }, 200, origin);
    }
    return json({ error: "Nieznana akcja." }, 400, origin);
  } catch (e) {
    console.error(e);
    return json({ error: "Wewnętrzny błąd serwera." }, 500, origin);
  }
});
