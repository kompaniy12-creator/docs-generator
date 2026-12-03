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
//        beyond doubt into akta_dokumenty + akta-osobowe, leaves the rest to HR with a proposal and the reasons;
//        a PDF of several people whose pages map cleanly to persons is split into parts read again (podzial_auto);
//        the validity dates of a filed scan go into the worker's Rejestr record (daty_auto, also when HR files it)
//   POST { action: "dzien", dry? } daily: stalled uploads, retention of rejected files, digest tasks about new gaps
//   POST { action: "zdrowie" }     for the watchdog (terminy): scans waiting too long
//   POST { action: "okresy", dry? } daily (portal-akta-okresy): files whose retention is over -> one HR task each
// Portal (JWT, Kadry; key kadry.akta.skany, reading the completeness: kadry.akta):
//   podglad {id} · przyjmij {id, worker_id, czesc, rodzaj, data_dok} · odrzuc {id, powod} · przywroc {id} · ponow {id}
//   podziel {id, zakresy} · kompletnosc {nip?, pelna?} · stan
//   rozdziel {id} (key kadry.akta.edycja)  a filed file of one person -> one document per document (setting podzial_dok)
//   przenies {ids, worker_id?, czesc?} (key kadry.akta.edycja)  filed documents to another part and / or person; the
//        original of a split file follows when all its documents went to one other person; every move is in the trail
//   pliki {ids, cel: podglad | pobranie | teczka} (key kadry.akta)  short-lived signed addresses of filed documents;
//        who opened or downloaded what is in the trail (otwarto / pobrano / pobrano_teczke)
//   podczesc_nowa {worker_id, czesc A–E, nazwa?, data?, kara_id?, postepowanie?, usun_od?} · podczesc_zmien {id, …}
//   podczesc_usun {id, potwierdz: true}  (key kadry.akta.edycja) sub-parts A1…, D1 a penalty, E1 a check (§ 4 ust. 2–4);
//        removal takes the files, the rows and their pages in the original scan and numbers the rest again (logged
//        without content); the daily run gives HR a task when a D / E sub-part is due (art. 113, art. 22¹c KP)
//   dziennik {od?, do?, worker_id?, kto?, akcja?, csv?} (key kadry.akta.dziennik) the access log of the files
//   przechowanie {worker_id?} (key kadry.akta) how long each file is kept and its state (przechowanie.ts: art. 94 pkt 9b,
//        94⁴–94⁷ KP) · protokoly {id? | worker_id?} the kept records of destroyed / handed-over files
//   przechowanie_zmien {worker_id, koniec?, okres?, ria_rok?, wstrzymanie?, wstrzymanie_powod?, postepowanie_koniec?,
//        zawiadomiono?, wniosek_wydania?} (key kadry.akta.edycja; what shortens the period or lifts a hold: also
//        kadry.akta.niszczenie)
//   teczka_zniszcz {worker_id, nazwisko, potwierdz: true, papier?, uwagi?} · teczka_wydaj {…, komu} (key
//        kadry.akta.niszczenie) only once the period and the time to collect have passed; every file and row of the person's
//        documents goes, the protokół stays (akta_protokoly), the access log keeps its own entries
//   zdarzenie {typ: "karta_pracownika" | "data_do_rejestru", id?}  the page notes what HR did in the Rejestr from a scan
//   klienci_nowi   clients added automatically from scans, and which of them still wait for their caretakers
// Administrator only: linki · link_nowy {nazwa, dni, zastap?} · link_uniewaznij {id} · ustawienia {zapisz?} · zadania_podglad
//   raport {od?, do?, link?, nip?}   Raport skanowania: who scanned what, what it cost, what HR did, per firm — numbers
//        only, no worker data (raport.ts)
//   klient_ustalony {nip}           an automatically added client is settled (caretakers set, or the office does not serve it)
//   klient_sprawdz {nip}            dry run of the automatic adding: what the register says, nothing is saved
//   rozdziel_zalegle {dry?}         a whole personnel file filed before podzial_dok -> one document per document (safe to repeat)
//   daty_zalegle {dry?}             once, for scans filed before daty_auto: later validity dates of filed documents
//        into the Rejestr by the same rule (dry: only how many)
//
// Every date written into the Rejestr by the function is in akta_skany_log ("data_do_rejestru_auto": worker, field,
// the value before and after, document) — the Rejestr keeps no history of its own, so that is the way back.
// Nothing is filed on a guess and nothing is deleted on its own, except the quarantine copy of a rejected, duplicate
// or split file after the retention period (the row and its trail stay).

import { kluczAkcji, mozna, odmowa, wylaczone, type Wyl } from "../_shared/uprawnienia.ts";
import { firmaConfigured, getFirma, searchFirmy } from "../_shared/firma.ts";
import { digits, isDate, MAX_BYTES, MAX_OBRAZ, odczytaj, wierszKosztu } from "../akta/odczyt.ts";
import * as K from "./klient_auto.ts";
import * as L from "./logic.ts";
import * as R from "./raport.ts";
import * as P from "./przechowanie.ts";
import { osobaZKadr } from "../zadania/osoba.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const CRON_KEY = Deno.env.get("CRON_KEY") ?? "";
const KWARANTANNA = "akta-skany", AKTA = "akta-osobowe";
const BAZA = "kadry.akta.skany";
const NISZCZENIE = "kadry.akta.niszczenie";
const AKCJE: Record<string, string> = {
  kompletnosc: "kadry.akta", rozdziel: "kadry.akta.edycja", przenies: "kadry.akta.edycja", pliki: "kadry.akta",
  podczesc_nowa: "kadry.akta.edycja", podczesc_zmien: "kadry.akta.edycja", podczesc_usun: "kadry.akta.edycja", dziennik: "kadry.akta.dziennik",
  przechowanie: "kadry.akta", protokoly: "kadry.akta", przechowanie_zmien: "kadry.akta.edycja", teczka_zniszcz: "kadry.akta.niszczenie", teczka_wydaj: "kadry.akta.niszczenie",
};
const ZDARZENIA = new Set(["karta_pracownika", "data_do_rejestru"]);
const ADMIN = new Set(["linki", "link_nowy", "link_uniewaznij", "ustawienia", "zadania_podglad", "raport", "klient_ustalony", "klient_sprawdz", "daty_zalegle", "rozdziel_zalegle"]);
const MAX_REJESTR_DZIEN = 300; // the same daily cap of paid register requests as Baza klientów (key "rejestr")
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
// x-portal-funkcja: the database's record of changes in submissions (zatrudnienie_zmiany) names the function
function db(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json", "x-portal-funkcja": "skany", ...(init.headers ?? {}) } });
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
async function zapiszKoszt(w: unknown) {
  const r = await db("akta_skany_koszty", { method: "POST", body: JSON.stringify(w) }).catch(() => null);
  if (r && !r.ok) console.error("koszt", r.status);
  await r?.body?.cancel();
}
/** What the readings cost since Warsaw midnight (USD). */
async function usdDzis(): Promise<number> {
  const od = new Date(R.polnocW(R.dzienW(Date.now()))).toISOString();
  return (await wszystkie(`akta_skany_koszty?at=gte.${enc(od)}&select=usd&order=id`).catch(() => [])).reduce((a: number, k: Any) => a + (Number(k.usd) || 0), 0);
}
// the register for one NIP: KRS first (rejestr.io, our cache before a paid request), then the sole traders' chain
const zRejestru = K.rejestr(limit, MAX_REJESTR_DZIEN);
const ZALEZNOSCI: K.Zaleznosci = { db, limit: (k, m) => limit(k, m), rejestr: zRejestru };
// firms we already know by name (Rejestr of workers, register caches) — for a scan that shows a name but no NIP
async function firmyZnane(): Promise<{ nip: string; nazwa: string }[]> {
  const [z, f, g] = await Promise.all([
    wszystkie("zatrudnienie_zgloszenia?select=payload->>z_nip,payload->>z_nazwa&order=id").catch(() => []),
    wszystkie("portal_firmy_cache?select=nip,data->>nazwa&order=nip").catch(() => []),
    wszystkie("portal_gus_cache?znaleziono=is.true&select=nip,dane->>nazwa&order=nip").catch(() => []),
  ]);
  return [...z.map((x: Any) => ({ nip: x.z_nip, nazwa: x.z_nazwa })), ...f, ...g].filter((x: Any) => x.nip && x.nazwa);
}
/** The NIP of an employer that is not a client: from the document, else one firm by its KRS number or its name. */
async function nipPracodawcy(a: Any, znane: () => Promise<{ nip: string; nazwa: string }[]>): Promise<{ nip: string; zrodlo: "dokument" | "nazwa" | "krs" } | null> {
  const zDok = K.nipZDokumentu(a);
  if (zDok) return { nip: zDok, zrodlo: "dokument" };
  if (digits(a?.pracodawca?.nip).length || a?.pewnosc === "niska" || a?.czytelny === "nie") return null; // a NIP was read but is wrong: no guessing
  const krs = digits(a?.pracodawca?.krs);
  if (krs.length >= 1 && krs.length <= 10 && firmaConfigured() && (await limit("rejestr", MAX_REJESTR_DZIEN))) {
    const f = await getFirma("", false, krs.padStart(10, "0")).catch(() => null);
    const n = digits(f?.nip);
    if (f?.found !== false && L.nipOk(n) && n !== K.BIURO_NIP) return { nip: n, zrodlo: "krs" };
  }
  const nazwa = a?.pracodawca?.nazwa;
  const zNazwy = K.nipZNazwy(nazwa, await znane());
  if (zNazwy) return { nip: zNazwy, zrodlo: "nazwa" };
  // the register searched by name: only one firm with exactly this name, not struck off
  if (L.rdzenNazwy(nazwa).length >= 4 && firmaConfigured() && (await limit("rejestr", MAX_REJESTR_DZIEN))) {
    const hity = (await searchFirmy(String(nazwa)).catch(() => [])).filter((h: Any) => !h.wykreslona);
    const n = K.nipZNazwy(nazwa, hity);
    if (n) return { nip: n, zrodlo: "nazwa" };
  }
  return null;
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
const WORKERS = "zatrudnienie_zgloszenia?select=id,worker_name,status,payload->>z_nip,payload->>z_nazwa,payload->>p_pesel,payload->>p_dataur,payload->>p_imiona,payload->>p_nazwisko,payload->>u_typ&order=id";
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
async function zloz(s: Any, pola: Any, kto: string, decyzja: "auto" | "osoba", dopisz: Any = {}): Promise<{ ok: true; dok: Any } | { ok: false; error: string }> {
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
  await wpis("przyjeto", kto, s.id, { decyzja, worker_id: pola.worker_id, nip: pola.nip ?? null, czesc: pola.czesc, rodzaj: pola.rodzaj ?? null, ...dopisz });
  // the filed document as the completeness reads it, with the confidence of its reading
  return { ok: true, dok: { id: s.id, rodzaj: pola.rodzaj ?? null, data_dok: pola.data_dok ?? null, spis: pola.spis ?? [], sprawdzil: decyzja === "osoba" ? kto : null, pewnosc: s.odczyt?.pewnosc ?? null } };
}

// ---------------------------------------------------------------- validity dates into the Rejestr
const wymagania = () => rows<L.Wymaganie>("akta_wymagania?select=*&order=kolejnosc");
/** One field of a worker's record, only while it still holds `bylo`: the same atomic per-field change the pages use
 *  (database function zatrudnienie_payload_zmien) — the rest of the record is never written back. */
async function zmienPole(id: string, pole: string, nowa: string, bylo: string | null): Promise<boolean> {
  const r = await db("rpc/zatrudnienie_payload_zmien", { method: "POST", body: JSON.stringify({ p_id: id, p_zmiany: { [pole]: nowa }, p_oczekiwane: { [pole]: bylo } }) });
  if (r.ok) return (await r.json())?.ok === true;
  const t = await r.text();
  if (r.status !== 404 || !t.includes("PGRST202")) { console.error("rejestr", r.status, t.slice(0, 200)); return false; }
  // the function is not in the database yet (migration waiting): the guarded write of the whole record, as before
  const cur = (await rows(`zatrudnienie_zgloszenia?id=eq.${id}&select=payload`))[0];
  if (!cur) return false;
  const p = await patch(`zatrudnienie_zgloszenia?id=eq.${id}&payload->>${pole}=${bylo == null ? "is.null" : "eq." + enc(bylo)}`, { payload: { ...(cur.payload ?? {}), [pole]: nowa } }, true);
  return p.ok ? (await p.json()).length > 0 : (await p.body?.cancel(), false);
}
/** Writes the dates (L.datyDoRejestru) into one worker's record, field by field, each only if the field still holds
 *  what the rule saw (HR may be editing the record at that moment), and logs the old and the new value. */
async function wpiszDaty(w: Any, zmiany: L.ZmianaDaty[], info: Any, zeSkanow: Set<string>): Promise<L.ZmianaDaty[]> {
  const ok: L.ZmianaDaty[] = [];
  for (const z of zmiany) {
    if (!L.POLE_TERMINU.test(z.pole) || !L.dataWazna(z.data)) continue;
    if (!(await zmienPole(w.id, z.pole, z.data, z.bylo))) continue;
    ok.push(z);
    await wpis("data_do_rejestru_auto", "system", zeSkanow.has(z.akta_id) ? z.akta_id : null, { worker_id: w.id, pole: z.pole, bylo: z.bylo, nowa: z.data, wymaganie: z.kod, dokument_id: z.akta_id, ...info });
  }
  return ok;
}
/** A scan was filed: its validity dates into the worker's Rejestr record. A failure here never undoes the filing. */
async function datyPoPrzyjeciu(dok: Any, workerId: string, propozycja: Any, info: Any): Promise<L.ZmianaDaty[]> {
  try {
    const w = (await rows(`zatrudnienie_zgloszenia?id=eq.${workerId}&select=id,status,payload`))[0];
    if (!w) return [];
    const ok = await wpiszDaty(w, L.datyDoRejestru(w, [dok], await wymagania(), today()), { przyczyna: "przyjecie", ...info }, new Set([dok.id]));
    // the inbox shows what went into the Rejestr beside the filed scan
    if (ok.length) await (await patch(`akta_skany?id=eq.${dok.id}`, { propozycja: { ...(propozycja ?? {}), rejestr: ok.map((z) => ({ pole: z.pole, data: z.data, bylo: z.bylo })) } })).body?.cancel();
    return ok;
  } catch (e) {
    console.error("daty", dok.id, e);
    return [];
  }
}
/** Once, for documents filed before the automatic dates: every worker whose filed documents hold a later date. */
async function datyZalegle(dry: boolean, kto: string) {
  const { wym, firmy } = await daneKompletnosci(), dzis = today();
  const out = { dry, osob: 0, zmian: 0, zapisano: 0, pola: {} as Record<string, number> };
  for (const f of firmy.values()) {
    for (const { w, docs } of f.osoby) {
      const zmiany = L.datyDoRejestru(w, docs, wym, dzis);
      if (!zmiany.length) continue;
      out.osob++; out.zmian += zmiany.length;
      for (const z of zmiany) out.pola[z.pole] = (out.pola[z.pole] ?? 0) + 1;
      if (dry) continue;
      const zeSkanow = new Set<string>(docs.filter((d: Any) => String(d.uploaded_by ?? "").startsWith("skan:")).map((d: Any) => d.id));
      out.zapisano += (await wpiszDaty(w, zmiany, { przyczyna: "zaleglosci", zlecil: kto }, zeSkanow)).length;
    }
  }
  return out;
}

// ---------------------------------------------------------------- a whole personnel file -> one file per document
/** The id of a part, the same on every run (original + its pages): a repeated or interrupted run never adds a copy. */
async function idCzesci(rodzic: string, zakres: string): Promise<string> {
  const h = await L.sha256Hex("akta-czesc:" + rodzic + ":" + zakres);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${(8 + (parseInt(h[16], 16) & 3)).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
const KOLUMNY_AKT = "id,path,nazwa,mime,status,nip,firma,worker_id,worker_name,czesc,rodzaj,data_dok,spis,ai,uploaded_by,rodzic,analiza_at,created_at";
type Rozdzial = { stan: "podzielono" | "pominieto" | "blad"; powod?: string; czesci?: number };
/** A filed file of one person with several documents in its reading -> one filed document per page range, each in its
 *  part of the files and with its own kind, date and validity date from the same reading (no new reading, no cost).
 *  The original stays as status 'zrodlo' (hidden, retrievable). Safe to run again: parts have fixed ids. */
async function rozdzielTeczke(d: Any, kto: string, dry = false): Promise<Rozdzial> {
  if (!d || d.status !== "przypisany" || d.rodzic || d.mime !== "application/pdf" || !d.worker_id) return { stan: "pominieto", powod: "to nie jest przypisany plik PDF" };
  if (!Array.isArray(d.spis) || d.spis.length < 2) return { stan: "pominieto", powod: "w pliku jest jeden dokument" };
  if (d.ai?.pewnosc === "niska") return { stan: "pominieto", powod: "odczyt jest niepewny" };
  const f = await st(`object/${AKTA}/${sciezka(d.path)}`);
  if (!f.ok) { await f.body?.cancel(); return { stan: "blad", powod: "nie udało się odczytać pliku" }; }
  const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
  let src: Any;
  try { src = await PDFDocument.load(new Uint8Array(await f.arrayBuffer()), { ignoreEncryption: false }); } catch { return { stan: "pominieto", powod: "plik PDF uszkodzony albo zabezpieczony hasłem" }; }
  const w = (await rows(`zatrudnienie_zgloszenia?id=eq.${d.worker_id}&select=payload->>u_typ`))[0];
  const plan = L.podzialNaDokumenty(d, src.getPageCount(), L.umowaTeczki(w?.u_typ, d.spis));
  if (!plan.ok) return { stan: "pominieto", powod: plan.powod };
  if (dry) return { stan: "podzielono", czesci: plan.czesci.length };
  // one run at a time for one file (the scheduler and a person may meet here)
  const lock = await patch(`akta_dokumenty?id=eq.${d.id}&status=eq.przypisany&or=(analiza_at.is.null,analiza_at.lt.${enc(new Date(Date.now() - 10 * 60000).toISOString())})`, { analiza_at: new Date().toISOString() }, true);
  if (!lock.ok || !(await lock.json()).length) return { stan: "pominieto", powod: "plik jest właśnie dzielony" };
  const ids: string[] = [];
  try {
    for (const c of plan.czesci) {
      const id = await idCzesci(d.id, c.zakres), path = `${id}/${c.nazwa}`;
      const out = await PDFDocument.create();
      for (const pg of await out.copyPages(src, Array.from({ length: c.do - c.od + 1 }, (_, i) => c.od - 1 + i))) out.addPage(pg);
      const bytes: Uint8Array = await out.save();
      const up = await st(`object/${AKTA}/${sciezka(path)}`, { method: "POST", headers: { "Content-Type": "application/pdf", "x-upsert": "true" }, body: bytes as BodyInit });
      if (!up.ok) throw new Error("zapis części: " + up.status);
      await up.body?.cancel();
      const stron = c.do - c.od + 1;
      const ins = await db("akta_dokumenty?on_conflict=id", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({
        id, path, nazwa: c.nazwa, rozmiar: bytes.length, mime: "application/pdf", uploaded_by: d.uploaded_by, status: "przypisany",
        nip: d.nip, firma: d.firma, worker_id: d.worker_id, worker_name: d.worker_name, czesc: c.czesc, rodzaj: String(c.dok?.rodzaj ?? "").slice(0, 200) || null,
        data_dok: c.data, strony: stron, spis: [{ ...c.dok, strony: stron > 1 ? `1-${stron}` : "1", czesc: c.czesc }],
        ai: { pewnosc: d.ai?.pewnosc ?? null, z_pliku: { dokument_id: d.id, strony: c.zakres } },
        uwagi: c.dolaczone.length ? `Dołączono ${c.dolaczone.length > 1 ? "strony" : "stronę"} ${c.dolaczone.join(", ")} bez opisu w odczycie (zwykle odwrotna strona kartki).` : null,
        rodzic: d.id, zakres: c.zakres,
      }) });
      if (!ins.ok) throw new Error("wiersz części: " + ins.status + " " + (await ins.text()).slice(0, 120));
      await ins.body?.cancel();
      ids.push(id);
    }
  } catch (e) {
    // nothing half-done stays visible: the parts made in this run go, the original stays as it was
    console.error("rozdzial", d.id, e);
    for (const id of ids) { const x = (await rows(`akta_dokumenty?id=eq.${id}&select=path`))[0]; if (x) await usunPlik(AKTA, x.path); await (await db(`akta_dokumenty?id=eq.${id}`, { method: "DELETE" })).body?.cancel(); }
    await (await patch(`akta_dokumenty?id=eq.${d.id}`, { analiza_at: null })).body?.cancel();
    return { stan: "blad", powod: "podział nie powiódł się" };
  }
  await (await patch(`akta_dokumenty?id=eq.${d.id}`, { status: "zrodlo", analiza_at: null, ai: { ...(d.ai ?? {}), podzial: { czesci: ids, at: new Date().toISOString(), przez: kto } } })).body?.cancel();
  const zeSkanu = String(d.uploaded_by ?? "").startsWith("skan:");
  await wpis("rozdzielono", kto.includes("@") ? kto : "system", zeSkanu ? d.id : null, { dokument_id: d.id, czesci: ids.length, auto: !kto.includes("@") });
  return { stan: "podzielono", czesci: ids.length };
}
/** After filing (scheduler, HR in the inbox, the Akta page): the file is split when the setting says so. */
async function rozdzielPoPrzyjeciu(id: string, kto: string): Promise<Rozdzial | null> {
  try {
    if ((await ust()).podzial_dok !== "on") return null;
    return await rozdzielTeczke((await rows(`akta_dokumenty?id=eq.${id}&select=${KOLUMNY_AKT}`))[0], kto);
  } catch (e) {
    console.error("rozdzial", id, e);
    return { stan: "blad", powod: "podział nie powiódł się" };
  }
}
/** Once (and again whenever wanted): every filed file of one person with several documents. Bounded in time; what is
 *  left is reported and taken by the next run. */
async function rozdzielZalegle(dry: boolean, kto: string) {
  const out = { dry, plikow: 0, podzielonych: 0, czesci: 0, pominiete: {} as Record<string, number>, bledow: 0, pozostalo: 0 };
  const start = Date.now();
  const kandydaci = await wszystkie(`akta_dokumenty?status=eq.przypisany&rodzic=is.null&mime=eq.application%2Fpdf&select=${KOLUMNY_AKT}&order=created_at`);
  for (const d of kandydaci) {
    if (!Array.isArray(d.spis) || d.spis.length < 2) continue;
    if (Date.now() - start > 100000) { out.pozostalo++; continue; }
    out.plikow++;
    const r = await rozdzielTeczke(d, kto, dry);
    if (r.stan === "podzielono") { out.podzielonych++; out.czesci += r.czesci ?? 0; }
    else if (r.stan === "blad") out.bledow++;
    else out.pominiete[r.powod ?? "inne"] = (out.pominiete[r.powod ?? "inne"] ?? 0) + 1;
  }
  return out;
}

// ---------------------------------------------------------------- splitting a PDF of several people
type Zakresy = { ok: true; zakresy: [number, number][] } | { ok: false; error: string };
/** Cuts a quarantined PDF into parts (new scans, status "nowy": read again like any upload, within the day's cap of
 *  readings) and closes the original as "podzielony". One path for HR (action podziel) and for the scheduler. */
async function podzielSkan(s: Any, wybierz: (stron: number) => Zakresy, kto: string, opcje: { bytes?: Uint8Array; info?: Any } = {}): Promise<{ ok: true; czesci: number } | { ok: false; http: number; error: string; kod?: string; stron?: number }> {
  if (s.mime !== "application/pdf") return { ok: false, http: 400, error: "Podzielić można tylko plik PDF." };
  let bytes = opcje.bytes;
  if (!bytes) {
    const f = await st(`object/${KWARANTANNA}/${sciezka(s.path)}`);
    if (!f.ok) { await f.body?.cancel(); return { ok: false, http: 502, error: "Nie udało się odczytać pliku." }; }
    bytes = new Uint8Array(await f.arrayBuffer());
  }
  const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
  let src: Any;
  try { src = await PDFDocument.load(bytes, { ignoreEncryption: false }); } catch { return { ok: false, http: 400, error: "Tego pliku PDF nie da się podzielić (uszkodzony albo zabezpieczony hasłem)." }; }
  const z = wybierz(src.getPageCount());
  if (!z.ok) return { ok: false, http: 400, error: z.error, stron: src.getPageCount() };
  const lock = await patch(`akta_skany?id=eq.${s.id}&status=eq.${s.status}`, { status: "analiza", analiza_at: new Date().toISOString() }, true);
  if (!lock.ok || !(await lock.json()).length) return { ok: false, http: 409, error: "Ten skan został właśnie rozpatrzony przez kogoś innego.", kod: "zamkniety" };
  const dzieci: string[] = [];
  try {
    const rdzen = L.bezpiecznaNazwa(s.nazwa).replace(/\.pdf$/i, "").slice(0, 60);
    for (const [od, d] of z.zakresy) {
      const out = await PDFDocument.create();
      for (const pg of await out.copyPages(src, Array.from({ length: d - od + 1 }, (_, i) => od - 1 + i))) out.addPage(pg);
      const czesc: Uint8Array = await out.save();
      const id = crypto.randomUUID(), nazwa = `${rdzen}_s${od}${d > od ? "-" + d : ""}.pdf`, path = `${id}/${nazwa}`;
      const up = await st(`object/${KWARANTANNA}/${sciezka(path)}`, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: czesc as BodyInit });
      if (!up.ok) throw new Error("zapis części: " + up.status);
      await up.body?.cancel();
      const ins = await db("akta_skany", { method: "POST", body: JSON.stringify({ id, path, link_id: s.link_id, link_nazwa: s.link_nazwa, partia: s.partia, firma_hint: s.firma_hint, notatka: s.notatka, nazwa, rozmiar: czesc.length, mime: "application/pdf", sha256: await L.sha256Hex(czesc), status: "nowy", rodzic: s.id }) });
      if (!ins.ok) throw new Error("wiersz części: " + ins.status);
      await ins.body?.cancel();
      dzieci.push(id);
    }
  } catch (e) {
    console.error("podzial", e);
    for (const id of dzieci) { const d = (await rows(`akta_skany?id=eq.${id}&select=path`))[0]; if (d) await usunPlik(KWARANTANNA, d.path); await (await db(`akta_skany?id=eq.${id}`, { method: "DELETE" })).body?.cancel(); }
    await (await patch(`akta_skany?id=eq.${s.id}`, { status: s.status })).body?.cancel();
    return { ok: false, http: 502, error: "Podział nie powiódł się — spróbuj ponownie." };
  }
  await (await patch(`akta_skany?id=eq.${s.id}`, { status: "podzielony", decyzja: kto === "system" ? "auto" : "osoba", decyzja_przez: kto, decyzja_at: new Date().toISOString() })).body?.cancel();
  await wpis("podzielono", kto, s.id, { zakresy: z.zakresy, czesci: dzieci, ...(opcje.info ?? {}) });
  return { ok: true, czesci: dzieci.length };
}

// ---------------------------------------------------------------- the scheduler: read and file
async function przetworz() {
  const u = await ust();
  const info = { wzietych: 0, przyjete: 0, kolejka: 0, bledy: 0, limit: false, wylaczone: u.odbior !== "on", klienci: 0, podzielone: 0, daty: 0, rozdzielone: 0 };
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
  let workers: Any[] | null = null, kl: L.Klient[] | null = null, wydane: number | null = null, znane: Promise<{ nip: string; nazwa: string }[]> | null = null;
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
      // pages, for the report: an image is one page; a PDF counted from its page objects (else later from the reading)
      const stron = s.mime === "application/pdf" ? L.stronyPdf(bytes) : 1;
      if (stron) Object.assign(pola, { stron, stron_zrodlo: "plik" });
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
      // the day's money cap (when set) is checked before the count cap, so a refused reading is not counted
      if (u.budzet_usd_dzien > 0) wydane ??= await usdDzis();
      if ((u.budzet_usd_dzien > 0 && wydane! >= u.budzet_usd_dzien) || !(await limit("skany-ai", u.ai_dzien))) {
        // the day's budget of paid readings is used up: the scan goes back and waits for tomorrow
        await (await patch(`akta_skany?id=eq.${s.id}`, { ...pola, status: "nowy", proby: s.proby ?? 0 })).body?.cancel();
        info.limit = true; info.wzietych--;
        break;
      }
      const o = await odczytaj(bytes, s.mime, ANTHROPIC_KEY);
      // every paid reading goes to the ledger; "Odczytaj ponownie" is put on the person who asked for it
      const koszt = wierszKosztu(o.zuzycie, { zrodlo: "skany", kto: s.ponow_przez ? String(s.ponow_przez) : "auto", powod: s.ponow_przez ? "ponowny" : s.rodzic ? "czesc" : "pierwszy", ok: o.ok, skan_id: s.id, link_id: s.link_id });
      await zapiszKoszt(koszt);
      if (wydane != null) wydane += Number(koszt.usd) || 0;
      if (!o.ok) {
        // a refusal of the model is tried again on a later run; after three tries it is HR's
        await (await patch(`akta_skany?id=eq.${s.id}`, (s.proby ?? 0) + 1 >= 3 ? { ...pola, status: "blad", propozycja: { powody: ["Odczyt nie powiódł się (" + o.http + ") — przypisz ręcznie albo odczytaj ponownie."] } } : { ...pola, status: "nowy" })).body?.cancel();
        info.bledy++;
        continue;
      }
      workers ??= await wszystkie(WORKERS); kl ??= await klienci();
      const a = o.a;
      pola.ponow_przez = null;
      if (!pola.stron && Number(a.strony) > 0) Object.assign(pola, { stron: Math.min(100000, Math.round(Number(a.strony))), stron_zrodlo: "odczyt" });
      // an employer that is not a client yet: added to the clients base from the register (klient_auto.ts)
      const dodatkowe: string[] = [];
      if (u.klienci_auto === "on") {
        const zf = L.znajdzFirme(a.pracodawca, null, kl);
        const kand = !zf.firma && zf.nieznana ? await nipPracodawcy(a, () => (znane ??= firmyZnane())) : null;
        if (kand) {
          const w = await K.zalozKlienta(kand.nip, { skan_id: s.id, link_id: s.link_id, zrodlo_nip: kand.zrodlo, maxDzien: u.klienci_dzien }, ZALEZNOSCI);
          if (w.stan === "utworzony" || w.stan === "istnieje") {
            if (!kl.some((k) => digits(k.nip) === w.nip)) kl.push({ nip: w.nip, nazwa: w.nazwa });
            if (w.stan === "utworzony") { info.klienci++; await wpis("klient_utworzony", "system", s.id, { nip: w.nip, rejestr: w.rejestr, zrodlo_nip: kand.zrodlo }, s.link_id); }
            // found by KRS number or by name: that firm is the employer the decision works with
            if (kand.zrodlo !== "dokument") a.pracodawca = { ...(a.pracodawca ?? {}), nip: w.nip };
          } else {
            dodatkowe.push(w.powod);
            if (w.stan !== "w_toku") await wpis("klient_nie_dodany", "system", s.id, { nip: w.nip, stan: w.stan }, s.link_id);
          }
        }
      }
      const d = L.zdecyduj(a, workers, kl, s.firma_hint, u.auto === "on");
      if (dodatkowe.length) d.powody = [...d.powody.filter((x) => !x.startsWith("Pracodawcy z dokumentu nie ma")), ...dodatkowe];
      const odczyt = { pracownik: a.pracownik, pracodawca: a.pracodawca, pewnosc: a.pewnosc, czytelny: a.czytelny, wiele_osob: a.wiele_osob === true, analiza: String(a.analiza ?? "").slice(0, 600) };
      Object.assign(pola, { odczyt, zuzycie: o.zuzycie });
      if (d.status === "przyjety") {
        await (await patch(`akta_skany?id=eq.${s.id}`, { ...pola, propozycja: { ...d.propozycja, powody: [] } })).body?.cancel();
        const z = await zloz({ ...s, ...pola, propozycja: d.propozycja }, d.propozycja, "auto", "auto");
        if (z.ok) {
          info.przyjete++;
          if (u.daty_auto === "on") info.daty += (await datyPoPrzyjeciu(z.dok, d.propozycja.worker_id, { ...d.propozycja, powody: [] }, {})).length;
          // a whole personnel file: one filed document per document of the reading
          if ((await rozdzielPoPrzyjeciu(s.id, "system"))?.stan === "podzielono") info.rozdzielone++;
          continue;
        }
        await odloz("do_przypisania", [z.error], { propozycja: d.propozycja });
        continue;
      }
      if (d.status === "do_podzialu") {
        // the pages of every person, from the reading: offered to HR in the Podziel dialog, or cut at once when clean
        const pz = L.podzialZOdczytu(a, pola.stron ?? null);
        d.propozycja.podzial = { zakresy: pz.sugestia, opis: pz.opis };
        // a part of a split file is never split again on its own
        const auto = u.podzial_auto === "on" && !s.rodzic && s.mime === "application/pdf";
        if (auto && pz.ok) {
          await (await patch(`akta_skany?id=eq.${s.id}`, { ...pola, propozycja: { ...d.propozycja, powody: d.powody } })).body?.cancel();
          const p = await podzielSkan({ ...s, ...pola, status: "analiza" }, (n) => { const x = L.podzialZOdczytu(a, n); return x.ok ? { ok: true, zakresy: x.zakresy } : { ok: false, error: x.powod }; }, "system", { bytes, info: { auto: true } });
          if (p.ok) { info.podzielone++; continue; }
          d.powody.push(`Automatyczny podział nie powiódł się (${p.error.replace(/\.$/, "")}) — podziel ręcznie.`);
        } else if (auto && !pz.ok) d.powody.push(`Nie podzielono automatycznie: ${pz.powod} — sprawdź zakresy i podziel ręcznie.`);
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
    wszystkie("akta_dokumenty?status=eq.przypisany&select=id,nip,worker_id,rodzaj,czesc,data_dok,spis,sprawdzil,uploaded_by,ai->>pewnosc&order=id"),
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
    // completeness of the day, for the trend in the report (numbers only)
    if (!dry) await (await db("akta_kompletnosc_hist?on_conflict=dzien,nip", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ dzien: dzis, nip: f.nip, ...R.kompletnoscFirmy(kartaFirmy(f, wym, dzis)) }) })).body?.cancel();
    // what is known now replaces what was known: a gap that came back after being closed is reported again
    if (!dry && u.zadania === "on") await (await db("akta_braki_stan?on_conflict=nip", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ nip: f.nip, braki: teraz, updated_at: new Date().toISOString() }) })).body?.cancel();
  }
  // 4. sub-parts D / E whose day has come: a task for HR (always — it is the employer's duty), never a removal by itself
  info.do_usuniecia = await zadaniaUsuniec(dry, dzis, info);
  // 5. the access log keeps opening / downloading entries DOSTEP_LAT years (the database lets only those go)
  const granicaLog = new Date(Date.now() - L.DOSTEP_LAT * 365.25 * 86400000).toISOString();
  if (!dry) { const r = await db(`akta_skany_log?akcja=in.(${L.DOSTEP.join(",")})&at=lt.${enc(granicaLog)}`, { method: "DELETE" }); if (!r.ok) console.error("retencja dziennika", r.status); await r.body?.cancel(); }
  return info;
}
/** Sub-parts due for removal -> one task each (the key carries the day: a date changed by HR gives a new task). */
async function zadaniaUsuniec(dry: boolean, dzis: string, info: Any): Promise<number> {
  const lista: L.Podczesc[] = await wszystkie<L.Podczesc>("akta_podczesci?czesc=in.(D,E)&select=id,worker_id,czesc,nr,data,kara_id,postepowanie,usun_od,zadanie_at&order=id");
  const nalezne = lista.map((pc) => ({ pc, t: L.terminUsuniecia(pc, lista) })).filter((x) => x.t.data && x.t.data <= dzis);
  if (!nalezne.length) return 0;
  const ids = [...new Set(nalezne.map((x) => x.pc.worker_id))];
  const osoby = new Map((await rows(`zatrudnienie_zgloszenia?id=in.(${ids.join(",")})&select=id,worker_name,payload->>z_nip,payload->>z_nazwa`)).map((w) => [w.id, w]));
  const nipy = [...new Set([...osoby.values()].map((w) => digits(w.z_nip)).filter((n) => n.length === 10))];
  const kadrowi = new Map((nipy.length ? await rows(`klienci_baza?nip=in.(${nipy.join(",")})&select=nip,kadrowy`) : []).map((k) => [k.nip, k.kadrowy]));
  const rpc = async (fn: string, b: unknown) => { const r = await db("rpc/" + fn, { method: "POST", body: JSON.stringify(b) }); return r.ok ? String((await r.json()) ?? "") : ""; };
  let n = 0;
  for (const { pc, t } of nalezne) {
    const w = osoby.get(pc.worker_id) ?? {}, nip = digits(w.z_nip), z = L.zadanieUsuniecia(pc, w.worker_name ?? "pracownik", w.z_nazwa ?? "", t.data!);
    n++;
    if (dry) { info.zadania.push({ ...z, assignee: "" }); continue; }
    const kad = kadrowi.get(nip);
    let assignee = kad ? await rpc("portal_pracownik_po_aliasie", { p_alias: kad }) : "";
    if (!assignee) assignee = await rpc("portal_pracownik_domyslny", { p_dzial: "kadry" });
    if (!assignee) { info.bez_osoby++; continue; }
    const r = await db("portal_zadania?on_conflict=klucz", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ ...z, klucz: z.klucz + ":" + t.data, assignee, created_by: "system", zrodlo: "reczne", termin: plusDni(dzis, 7), pilne: true }) });
    if (!r.ok) { console.error("zadanie usuniecia", r.status, (await r.text()).slice(0, 200)); continue; }
    await r.body?.cancel();
    if (!(pc as Any).zadanie_at) await (await patch(`akta_podczesci?id=eq.${pc.id}`, { zadanie_at: new Date().toISOString() })).body?.cancel();
  }
  return n;
}

// ---------------------------------------------------------------- sub-parts: removal
/** Removes a whole sub-part (§ 4 ust. 3–4): its files and rows, its pages in the original scan the documents were cut
 *  from (the original keeps the rest), then numbers the remaining sub-parts of that part again. The trail keeps only the
 *  part, the number and how many files went — nothing of the penalty or of the check. */
async function usunPodczesc(pc: Any, kto: string, dzis: string): Promise<{ dokumentow: number; zrodel: number; zrodel_niezmienionych: number; przenumerowano: number }> {
  const docs = await rows(`akta_dokumenty?podczesc=eq.${pc.id}&select=id,path,rodzic,zakres,mime`);
  const doZrodel = new Map<string, string[]>();
  for (const d of docs) {
    await usunPlik(AKTA, d.path);
    if (d.rodzic) doZrodel.set(d.rodzic, [...(doZrodel.get(d.rodzic) ?? []), d.zakres]);
  }
  if (docs.length) await (await db(`akta_dokumenty?id=in.(${docs.map((d) => d.id).join(",")})`, { method: "DELETE" })).body?.cancel();
  // the original scans still hold these pages: they are cut out (a scan left empty goes as a whole)
  let zrodel = 0, niezm = 0;
  for (const [id, zakresy] of doZrodel) {
    const s = (await rows(`akta_dokumenty?id=eq.${id}&select=id,path,mime,status,ai`))[0];
    if (!s) continue;
    try {
      if (s.mime !== "application/pdf") throw new Error("nie PDF");
      const f = await st(`object/${AKTA}/${sciezka(s.path)}`);
      if (!f.ok) { await f.body?.cancel(); throw new Error("brak pliku"); }
      const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
      const pdf = await PDFDocument.load(new Uint8Array(await f.arrayBuffer()), { ignoreEncryption: false });
      const usun = L.stronyDoUsuniecia(zakresy, pdf.getPageCount());
      if (!usun.length) throw new Error("brak zakresu stron");
      if (usun.length >= pdf.getPageCount()) { await usunPlik(AKTA, s.path); await (await db(`akta_dokumenty?id=eq.${s.id}`, { method: "DELETE" })).body?.cancel(); zrodel++; continue; }
      for (const i of [...usun].reverse()) pdf.removePage(i);
      const bytes: Uint8Array = await pdf.save();
      const up = await st(`object/${AKTA}/${sciezka(s.path)}`, { method: "POST", headers: { "Content-Type": "application/pdf", "x-upsert": "true" }, body: bytes as BodyInit });
      if (!up.ok) throw new Error("zapis " + up.status);
      await up.body?.cancel();
      await (await patch(`akta_dokumenty?id=eq.${s.id}`, { rozmiar: bytes.length, strony: pdf.getPageCount(), ai: { ...(s.ai ?? {}), usuniete_strony: ((s.ai ?? {}).usuniete_strony ?? 0) + usun.length } })).body?.cancel();
      zrodel++;
    } catch (e) {
      console.error("zrodlo podczesci", id, (e as Error)?.message);
      niezm++;
    }
  }
  // a check that was the ground for this penalty goes with it (art. 22¹c § 7 KP): due today
  if (pc.czesc === "D") await (await patch(`akta_podczesci?kara_id=eq.${pc.id}&usun_od=is.null`, { usun_od: dzis })).body?.cancel();
  await (await db(`akta_podczesci?id=eq.${pc.id}`, { method: "DELETE" })).body?.cancel();
  // the next ones take the following numbers (ascending: a number is free before it is taken)
  const dalej = await rows(`akta_podczesci?worker_id=eq.${pc.worker_id}&czesc=eq.${pc.czesc}&nr=gt.${pc.nr}&select=id,nr&order=nr`);
  for (const x of dalej.sort((a, b) => a.nr - b.nr)) await (await patch(`akta_podczesci?id=eq.${x.id}`, { nr: x.nr - 1 })).body?.cancel();
  // the task about it is done
  await (await patch(`portal_zadania?klucz=like.${enc("akta_usun:" + pc.id + ":*")}&status=in.(nowe,w_toku)`, { status: "zrobione", done_at: new Date().toISOString(), done_by: kto })).body?.cancel();
  return { dokumentow: docs.length, zrodel, zrodel_niezmienionych: niezm, przenumerowano: dalej.length };
}

// ---------------------------------------------------------------- the access log
async function dziennik(body: Any): Promise<{ wiersze: L.WierszDziennika[]; osoby_kto: string[]; wiecej: boolean }> {
  const od = isDate(body.od) ? body.od : null, doD = isDate(body.do) ? body.do : null;
  const akcje = typeof body.akcja === "string" && L.DZIENNIK[body.akcja] ? [body.akcja] : Object.keys(L.DZIENNIK);
  const MAX = 3000;
  const q = [`akcja=in.(${akcje.join(",")})`, od ? `at=gte.${enc(L.polnocPl(od))}` : "", doD ? `at=lt.${enc(L.polnocPl(L.dzienPo(doD)))}` : "",
    typeof body.kto === "string" && body.kto.trim() ? `kto=eq.${enc(body.kto.trim().slice(0, 200))}` : "", `select=at,akcja,kto,skan_id,info&order=at.desc&limit=${MAX}`].filter(Boolean).join("&");
  const log = await rows(`akta_skany_log?${q}`);
  const ids = new Set<string>(), osobyId = new Set<string>();
  for (const w of log) {
    const i = w.info ?? {};
    for (const x of [...(Array.isArray(i.ids) ? i.ids : []), i.dokument_id, w.akcja === "przyjeto" ? w.skan_id : null]) if (typeof x === "string" && UUID.test(x)) ids.add(x);
    for (const x of [...(Array.isArray(i.osoby) ? i.osoby : []), i.worker_id, i.z?.worker_id, i.na?.worker_id]) if (typeof x === "string" && UUID.test(x)) osobyId.add(x);
  }
  const docs = new Map<string, Any>(), lista = [...ids];
  for (let k = 0; k < lista.length; k += 150) for (const d of await rows(`akta_dokumenty?id=in.(${lista.slice(k, k + 150).join(",")})&select=id,nazwa,rodzaj,worker_id`)) { docs.set(d.id, d); if (d.worker_id) osobyId.add(d.worker_id); }
  const osoby = new Map<string, string>(), lo = [...osobyId];
  for (let k = 0; k < lo.length; k += 150) for (const w of await rows(`zatrudnienie_zgloszenia?id=in.(${lo.slice(k, k + 150).join(",")})&select=id,worker_name`)) osoby.set(w.id, w.worker_name ?? "");
  let wiersze = log.map((w) => L.wierszDziennika(w, docs, osoby)).filter((x): x is L.WierszDziennika => !!x);
  if (UUID.test(body.worker_id ?? "")) wiersze = wiersze.filter((r) => r.osoby.some((o) => o.id === body.worker_id));
  return { wiersze: wiersze.slice(0, 1000), osoby_kto: [...new Set(log.map((w) => String(w.kto)))].sort(), wiecej: log.length >= MAX || wiersze.length > 1000 };
}
// ---------------------------------------------------------------- retention of whole files (przechowanie.ts)
const OSOBY_OKRES = "zatrudnienie_zgloszenia?select=id,worker_name,status,payload->>z_nip,payload->>z_nazwa,payload->>p_pesel,payload->>p_nazwisko,payload->>u_typ,payload->>u_od,payload->>u_do,payload->>u_bezterminowo&order=id";
type Teczka = { o: Any; p: P.Przech | null; r: P.Wynik; dokumentow: number };
/** Every person with documents here or with a retention row, and the computed state of their file. The PESEL only
 *  pairs the records of one person with one employer (art. 94⁵ KP); it never leaves the function. */
async function okresy(dzis: string): Promise<Teczka[]> {
  const [osoby, pr, dk] = await Promise.all([
    wszystkie(OSOBY_OKRES), wszystkie<P.Przech>("akta_przechowanie?select=*&order=worker_id"), wszystkie("akta_dokumenty?worker_id=not.is.null&select=worker_id&order=id"),
  ]);
  const przech = new Map(pr.map((p) => [p.worker_id!, p])), ile = new Map<string, number>();
  for (const d of dk) ile.set(d.worker_id, (ile.get(d.worker_id) ?? 0) + 1);
  const wszyscy = osoby.map((o) => ({ ...o, koniec: przech.get(o.id)?.koniec ?? null }));
  const grupy = new Map<string, Any[]>();
  for (const o of wszyscy) { const k = digits(o.p_pesel) + "|" + digits(o.z_nip); grupy.set(k, [...(grupy.get(k) ?? []), o]); }
  return wszyscy.filter((o) => ile.has(o.id) || przech.has(o.id)).map((o) => ({
    o, p: przech.get(o.id) ?? null, dokumentow: ile.get(o.id) ?? 0,
    r: P.okresPrzechowania(o, przech.get(o.id), grupy.get(digits(o.p_pesel) + "|" + digits(o.z_nip)) ?? [], dzis),
  }));
}
/** A file for the page: the computed state and what HR set (no PESEL, no payload). */
const teczkaStrony = (t: Teczka) => {
  const p = t.p ?? {};
  return { worker_id: t.o.id, dokumentow: t.dokumentow, nazwisko: P.nazwiskoOsoby(t.o), ...t.r, ustawione: {
    koniec: p.koniec ?? null, okres: p.okres ?? null, ria_rok: p.ria_rok ?? null, okres_kto: (p as Any).okres_kto ?? null, okres_at: (p as Any).okres_at ?? null,
    wstrzymanie: p.wstrzymanie ?? null, wstrzymanie_powod: p.wstrzymanie_powod ?? null, wstrzymanie_od: p.wstrzymanie_od ?? null, wstrzymanie_kto: (p as Any).wstrzymanie_kto ?? null,
    postepowanie_koniec: p.postepowanie_koniec ?? null, zawiadomiono: p.zawiadomiono ?? null, wniosek_wydania: p.wniosek_wydania ?? null, protokol_id: p.protokol_id ?? null } };
};
/** The daily run: a file whose time has come (destruction, or the notice of art. 94⁴ pkt 2) -> one task for its HR
 *  person (the key carries the day: a changed date gives a new task). Nothing is destroyed here. */
async function zadaniaOkresow(dry: boolean, dzis: string) {
  const info: Any = { teczek: 0, do_zniszczenia: 0, zawiadomienie: 0, wstrzymane: 0, do_potwierdzenia: 0, zadania: 0, bez_osoby: 0 };
  for (const t of await okresy(dzis)) {
    if (!t.dokumentow) continue;
    info.teczek++;
    if (t.r.stan === "wstrzymane") info.wstrzymane++;
    if (t.r.potwierdz) info.do_potwierdzenia++;
    if (t.r.etap !== "do_zniszczenia" && t.r.etap !== "zawiadomienie") continue;
    info[t.r.etap]++;
    if (dry) continue;
    const z = P.zadanieOkresu(t.o.id, t.o.worker_name ?? "pracownik", t.o.z_nazwa ?? "", t.r, dzis);
    const assignee = await osobaZKadr(db, digits(t.o.z_nip));
    if (!assignee) { info.bez_osoby++; continue; }
    const r = await db("portal_zadania?on_conflict=klucz", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify({ ...z, assignee, created_by: "system", zrodlo: "reczne", pilne: true }) });
    if (!r.ok) { console.error("zadanie okresu", r.status); await r.body?.cancel(); continue; }
    if ((await r.json()).length) {
      info.zadania++;
      await (await db("akta_przechowanie?on_conflict=worker_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ worker_id: t.o.id, zadanie_at: new Date().toISOString() }) })).body?.cancel();
    }
  }
  return info;
}
/** Names of every object in a folder of a bucket ("<id>/"): a document's file and anything left beside it. */
async function folder(bucket: string, prefix: string): Promise<string[]> {
  const r = await st(`object/list/${bucket}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prefix, limit: 1000, offset: 0 }) });
  if (!r.ok) { await r.body?.cancel(); return []; }
  return ((await r.json()) as Any[]).filter((x) => x && x.id && typeof x.name === "string").map((x) => prefix + x.name);
}
/** Destroys (or, handed over, removes the copies of) one person's whole file: every file in akta-osobowe of each of its
 *  documents, the rows, the sub-parts and what the intake read from those scans; then the kept record (protokół). A file
 *  that cannot be removed stops the record: the rest is gone, the person repeats. */
async function zniszczTeczke(t: Teczka, kto: string, rodzaj: "zniszczenie" | "wydanie", body: Any): Promise<{ ok: true; protokol: Any } | { ok: false; error: string; nieusuniete: number }> {
  const id = t.o.id;
  const docs = await wszystkie(`akta_dokumenty?worker_id=eq.${id}&select=id,path,czesc,status,podczesc&order=id`);
  const podczesci = (await rows(`akta_podczesci?worker_id=eq.${id}&select=id`)).length;
  const gotowe: string[] = [];
  let nieusuniete = 0;
  for (const d of docs) {
    const sciezki = [...new Set([d.path, ...(await folder(AKTA, d.id + "/"))].filter((s) => typeof s === "string" && s))];
    let ok = true;
    for (const s of sciezki) if (!(await usunPlik(AKTA, s)) && (await rozmiarPliku(AKTA, s)) !== null) ok = false;
    if (ok) gotowe.push(d.id); else nieusuniete++;
  }
  const przerwij = async (ile: number, error = `Nie udało się usunąć ${ile} z ${docs.length} dokumentów — spróbuj ponownie. Protokół powstanie, gdy znikną wszystkie.`) => {
    await wpis("teczka_niepelna", kto, null, { worker_id: id, rodzaj, usunieto: docs.length - ile, nieusuniete: ile });
    return { ok: false as const, error, nieusuniete: ile };
  };
  // the rows go only once every file is gone: a repeated run still sees (and the protokół counts) the whole file
  if (nieusuniete) return await przerwij(nieusuniete);
  for (let k = 0; k < gotowe.length; k += 100) {
    const czesc = gotowe.slice(k, k + 100).join(",");
    const del = await db(`akta_dokumenty?id=in.(${czesc})`, { method: "DELETE" });
    await del.body?.cancel();
    if (!del.ok) { console.error("teczka: wiersze", del.status); nieusuniete += gotowe.slice(k, k + 100).length; continue; }
    // the intake's reading of those scans (names, numbers read by the model) goes with them; the row stays for the trail
    await (await patch(`akta_skany?akta_id=in.(${czesc})`, { odczyt: null, propozycja: null, notatka: null, nazwa: "(teczka zniszczona)" })).body?.cancel();
  }
  if (nieusuniete) return await przerwij(nieusuniete);
  const delPc = await db(`akta_podczesci?worker_id=eq.${id}`, { method: "DELETE" });
  await delPc.body?.cancel();
  if (!delPc.ok) { console.error("teczka: podczesci", delPc.status); return await przerwij(0, "Nie udało się usunąć podczęści teczki — spróbuj ponownie."); }
  const dane = P.protokol({ rodzaj, kto, w: t.o, r: t.r, docs, podczesci, komu: body.komu, papier: body.papier, uwagi: body.uwagi });
  // the number: the year and the next one of that year (a duplicate number from a parallel run is retried)
  const rok = today().slice(0, 4);
  let prot: Any = null;
  for (let proba = 0; proba < 5 && !prot; proba++) {
    const ost = (await rows(`akta_protokoly?nr=like.${enc(rok + "/*")}&select=nr`)).map((x) => Number(String(x.nr).split("/")[1]) || 0);
    const r = await db("akta_protokoly", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ ...dane, nr: `${rok}/${Math.max(0, ...ost) + 1 + proba}` }) });
    if (r.ok) prot = (await r.json())[0];
    else { const s = r.status; await r.body?.cancel(); if (s !== 409) break; }
  }
  if (!prot) { await wpis("teczka_bez_protokolu", kto, null, { worker_id: id, rodzaj, dokumentow: dane.dokumentow }); throw new Error("akta_protokoly: zapis"); }
  await (await db("akta_przechowanie?on_conflict=worker_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ worker_id: id, stan: rodzaj === "zniszczenie" ? "zniszczono" : "wydano", protokol_id: prot.id, niszczenie_at: null, updated_at: new Date().toISOString(), updated_by: kto }) })).body?.cancel();
  await (await patch(`portal_zadania?klucz=like.${enc("akta_okres:" + id + ":*")}&status=in.(nowe,w_toku)`, { status: "zrobione", done_at: new Date().toISOString(), done_by: kto })).body?.cancel();
  await wpis(rodzaj === "zniszczenie" ? "teczka_zniszczona" : "teczka_wydana", kto, null, { worker_id: id, worker_name: t.o.worker_name ?? null, protokol: prot.nr, dokumentow: dane.dokumentow, plikow: dane.plikow });
  return { ok: true, protokol: prot };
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

// ---------------------------------------------------------------- Raport skanowania (administrator)
// The rows are read here with the service key (only the columns the counting needs) and reduced in raport.ts;
// the answer carries numbers, names of the scanning people (links), e-mails of the staff and firms — no worker data.
const KOLUMNY_SKANU = "id,created_at,link_id,link_nazwa,firma_hint,rozmiar,mime,status,decyzja,decyzja_przez,decyzja_at,powod,rodzic,stron,akta_id,propozycja";
async function poId(tabela: string, ids: string[], select: string): Promise<Any[]> {
  const out: Any[] = [], u = [...new Set(ids.filter((x) => UUID.test(x)))];
  for (let i = 0; i < u.length; i += 100) out.push(...await rows(`${tabela}?id=in.(${u.slice(i, i + 100).join(",")})&select=${select}`));
  return out;
}
async function raport(body: Any) {
  const okres = R.okres(body.od, body.do), od = enc(new Date(okres.start).toISOString());
  const link = UUID.test(body.link ?? "") ? body.link : null, nip = digits(body.nip).length === 10 ? digits(body.nip) : null;
  const [linki, skanyOkresu, log, koszty, akta, kosztyAkt, kolejka, klienci, historia, u, dzisN, dzisUsd, kompl] = await Promise.all([
    rows("akta_skany_linki?select=id,nazwa,created_at,expires_at,revoked_at&order=created_at.desc&limit=500"),
    wszystkie(`akta_skany?created_at=gte.${od}&status=neq.wysylanie&select=${KOLUMNY_SKANU}&order=created_at`),
    wszystkie(`akta_skany_log?at=gte.${od}&select=at,skan_id,link_id,akcja,kto,info&order=id`),
    wszystkie(`akta_skany_koszty?at=gte.${od}&select=at,zrodlo,skan_id,dokument_id,link_id,kto,powod,model,wejscie,wyjscie,usd,ok,odtworzone&order=id`),
    wszystkie(`akta_dokumenty?or=(created_at.gte.${od},sprawdzono_at.gte.${od})&rodzic=is.null&select=id,created_at,uploaded_by,sprawdzil,sprawdzono_at,nip,ai->>pewnosc&order=id`),
    wszystkie("akta_skany_koszty?dokument_id=not.is.null&select=dokument_id&order=id"),
    rows(`akta_skany?status=in.(nowy,analiza,${KOLEJKA.join(",")})&select=id,created_at,status,link_id,propozycja&limit=5000`),
    wszystkie<Any>("klienci_baza?select=nip,nazwa,kadrowy&nip=not.is.null&order=id"),
    wszystkie(`akta_kompletnosc_hist?dzien=gte.${okres.od}&select=dzien,nip,wymaganych,jest&order=dzien`),
    ust(),
    rows(`klienci_limity?dzien=eq.${new Date().toISOString().slice(0, 10)}&klucz=eq.skany-ai&select=n`).catch(() => []),
    usdDzis(),
    daneKompletnosci(),
  ]);
  // scans the period's trail or costs speak of, sent before the period (for the waiting time and the firm)
  const znane = new Set(skanyOkresu.map((x) => x.id));
  const brak = [...log.map((w) => w.skan_id), ...koszty.map((k) => k.skan_id)].filter((x) => x && !znane.has(x));
  const skany = [...skanyOkresu, ...(brak.length ? await poId("akta_skany", brak, KOLUMNY_SKANU) : [])];
  // the firm of a filed scan is the one in the files; else the proposal's
  const dokNip: Record<string, string | null> = {};
  for (const d of await poId("akta_dokumenty", [...skany.map((x) => x.akta_id), ...koszty.map((k) => k.dokument_id)], "id,nip")) dokNip[d.id] = d.nip ?? null;
  const zKosztem = new Set(kosztyAkt.map((k) => k.dokument_id));
  const dzis = today();
  const kompletnosc = [...kompl.firmy.values()].filter((f) => f.dokumentow).map((f) => ({ nip: f.nip, firma: f.nazwa, ...R.kompletnoscFirmy(kartaFirmy(f, kompl.wym, dzis)) }));
  const wynik = R.raport({
    okres, filtr: { link, nip }, teraz: Date.now(), linki,
    skany: skany.map((x) => ({ ...x, nip: (x.akta_id && dokNip[x.akta_id]) || digits(x.propozycja?.nip) || null, firma: x.propozycja?.firma ?? null, propozycja: undefined })),
    log, koszty: koszty.map((k) => ({ ...k, usd: k.usd == null ? null : Number(k.usd) })), dokNip,
    akta: akta.filter((a) => !String(a.uploaded_by ?? "").startsWith("skan:")).map((a) => ({ created_at: a.created_at, uploaded_by: a.uploaded_by ?? "", sprawdzil: a.sprawdzil, sprawdzono_at: a.sprawdzono_at, nip: a.nip, odczytany: a.pewnosc != null, ma_koszt: zKosztem.has(a.id) })),
    kolejka: kolejka.map((q) => ({ id: q.id, created_at: q.created_at, status: q.status, link_id: q.link_id, nip: digits(q.propozycja?.nip) || null })),
    klienci, kompletnosc, historia: historia.map((h) => ({ ...h, dzien: String(h.dzien).slice(0, 10) })),
    ust: { ai_dzien: u.ai_dzien, budzet_usd_dzien: u.budzet_usd_dzien, kurs_usd_pln: u.kurs_usd_pln }, dzis: { odczytow: Number(dzisN[0]?.n) || 0, usd: dzisUsd },
  });
  // what the filters can offer: every link, and the firms that appear in the scans or have files here
  const firmy = new Map<string, string>();
  for (const f of wynik.firmy) if (f.nip) firmy.set(f.nip, f.firma);
  for (const k of kompletnosc) firmy.set(k.nip, k.firma);
  return { ...wynik, wybor: { linki: linki.map((l) => ({ id: l.id, nazwa: l.nazwa })), firmy: [...firmy].map(([nip, nazwa]) => ({ nip, nazwa })).sort((a, b) => a.nazwa.localeCompare(b.nazwa, "pl")) } };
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
    if (!v.ok) {
      // for the report: what the link was refused (kind and size only — the file name may be a worker's name)
      await wpis("odmowa", "link", null, { kod: v.kod, mime: String(body.mime ?? "").slice(0, 60), rozmiar: Number(body.rozmiar) || null }, link.id);
      return json({ error: v.error, kod: v.kod }, 400, origin);
    }
    const p = v.plik;
    const juz = await rows(`akta_skany?or=(sha256.eq.${p.sha256},sha256_plik.eq.${p.sha256})&status=not.in.(wysylanie,odrzucony)&select=id&limit=1`);
    if (juz.length) { await wpis("duplikat_przy_wysylce", "link", null, { sha256: p.sha256 }, link.id); return json({ ok: true, duplikat: true }, 200, origin); }
    if (!(await limit("skany-pliki:" + link.id, u.link_dzien)) || !(await limit("skany-pliki", u.wszystkie_dzien))) {
      await wpis("odmowa", "link", null, { kod: "limit" }, link.id);
      return json({ error: "Dzienny limit plików dla tego linku jest wyczerpany. Dokończ jutro.", kod: "limit" }, 429, origin);
    }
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
    if (akcja === "przetworz" || akcja === "dzien" || akcja === "zdrowie" || akcja === "okresy") {
      if (!isCron(req)) return json({ error: "Brak dostępu." }, 403, origin);
      if (akcja === "okresy") {
        // numbers only; the tasks themselves are in the portal's task list
        const dry = body.dry === true, lg = dry ? null : await db("portal_zadania_log", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ zadanie: "akta_okresy" }) });
        const lid = lg?.ok ? (await lg.json())[0]?.id : null;
        try {
          const info = await zadaniaOkresow(dry, today());
          if (lid != null) await (await patch(`portal_zadania_log?id=eq.${lid}`, { ok: true, finished_at: new Date().toISOString(), info })).body?.cancel();
          return json({ ok: true, dry, info }, 200, origin);
        } catch (e) {
          if (lid != null) await (await patch(`portal_zadania_log?id=eq.${lid}`, { ok: false, finished_at: new Date().toISOString(), info: { blad: String((e as Error)?.message ?? e).slice(0, 200) } })).body?.cancel();
          throw e;
        }
      }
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
      return json({ ustawienia: await ust(), odczytow_dzis: dzisAi, usd_dzis: Math.round((await usdDzis()) * 1e4) / 1e4 }, 200, origin);
    }
    if (akcja === "zadania_podglad") return json({ ok: true, ...(await dzien(true)) }, 200, origin);
    if (akcja === "raport") return json(await raport(body), 200, origin);
    if (akcja === "klient_ustalony") {
      const nip = digits(body.nip);
      if (!L.nipOk(nip)) return json({ error: "Nieprawidłowy NIP." }, 400, origin);
      const r = await patch(`klienci_ze_skanow?nip=eq.${nip}&stan=eq.utworzony&uzupelniono_at=is.null`, { uzupelniono_at: new Date().toISOString(), uzupelnil: me }, true);
      const n = r.ok ? (await r.json()).length : 0;
      if (n) await wpis("klient_ustalony", me, null, { nip });
      return json({ ok: true, zmieniono: n }, 200, origin);
    }
    if (akcja === "klient_sprawdz") {
      // the registers asked as for an automatic adding, nothing saved (the register cache may keep the answer)
      const nip = digits(body.nip);
      if (!L.nipOk(nip)) return json({ error: "Nieprawidłowy NIP." }, 400, origin);
      return json({ ok: true, dry: true, ...(await K.zalozKlienta(nip, { zrodlo_nip: "dokument", maxDzien: 0, dry: true }, ZALEZNOSCI)) }, 200, origin);
    }
    if (akcja === "rozdziel_zalegle") {
      // numbers only; every split file is in the trail ("rozdzielono")
      const r = await rozdzielZalegle(body.dry === true, me);
      if (body.dry !== true) await wpis("rozdziel_zalegle", me, null, { plikow: r.plikow, podzielonych: r.podzielonych, czesci: r.czesci, pozostalo: r.pozostalo });
      return json({ ok: true, ...r }, 200, origin);
    }
    if (akcja === "daty_zalegle") {
      // numbers only: how many people and fields; who and what is in the trail (akta_skany_log)
      const dry = body.dry === true;
      const r = await datyZalegle(dry, me);
      if (!dry) await wpis("daty_zalegle", me, null, { osob: r.osob, zapisano: r.zapisano, pola: r.pola });
      return json({ ok: true, ...r }, 200, origin);
    }
    if (akcja === "zdarzenie") {
      if (!ZDARZENIA.has(body.typ)) return json({ error: "Nieznane zdarzenie." }, 400, origin);
      if (body.id != null && !UUID.test(body.id)) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
      await wpis(body.typ, me, body.typ === "karta_pracownika" ? body.id ?? null : null, null);
      return json({ ok: true }, 200, origin);
    }
    if (akcja === "klienci_nowi") {
      const z = await rows("klienci_ze_skanow?select=nip,created_at,updated_at,stan,rejestr,nazwa,powod,uzupelniono_at,uzupelnil,zrodlo_nip&order=created_at.desc&limit=500");
      const nipy = z.filter((x) => x.stan === "utworzony").map((x) => x.nip);
      const kb = nipy.length ? await rows(`klienci_baza?id=in.(${nipy.join(",")})&select=id,nazwa,opiekun,kadrowy,status`) : [];
      const po = new Map(kb.map((k) => [k.id, k]));
      const nowi = z.filter((x) => x.stan === "utworzony").map((x) => {
        const k = po.get(x.nip) ?? {};
        const opiekun = String(k.opiekun ?? "").trim(), kadrowy = String(k.kadrowy ?? "").trim();
        return { nip: x.nip, nazwa: k.nazwa ?? x.nazwa, dodano: x.created_at, rejestr: x.rejestr, zrodlo_nip: x.zrodlo_nip, opiekun, kadrowy, status: k.status ?? null, ustalono: x.uzupelniono_at, ustalil: x.uzupelnil, do_ustalenia: !x.uzupelniono_at && !opiekun && !kadrowy };
      });
      return json({ nowi, nie_znalezione: z.filter((x) => x.stan === "nie_znaleziono").length, admin: ja.admin }, 200, origin);
    }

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
      // the file explorer (Teczki): every firm with filed documents, each person with the state of each requirement
      if (body.pelna === true) {
        return json({ dzis, firmy: [...firmy.values()].filter((f) => f.dokumentow).map((f) => ({
          nip: f.nip, firma: f.nazwa,
          osoby: kartaFirmy(f, wym, dzis).map((o) => ({ id: o.id, osoba: o.osoba, status: o.status, dokumentow: o.dokumentow, brakow: o.brakow, umowa: o.umowa, ustalo: o.ustalo,
            pozycje: o.pozycje.map((x) => ({ kod: x.kod, nazwa: x.nazwa, czesc: x.czesc, poziom: x.poziom, stan: x.stan, wazny_do: x.wazny_do })) })),
        })) }, 200, origin);
      }
      // the overview: every firm with at least one filed document (its files are kept here), numbers only
      const lista = [...firmy.values()].map((f) => {
        const k = f.dokumentow ? kartaFirmy(f, wym, dzis) : [];
        return { nip: f.nip, firma: f.nazwa, osob: f.osoby.length, dokumentow: f.dokumentow, osob_bez_skanow: k.filter((o) => !o.dokumentow && o.status !== "archiwum").length, brakow: k.filter((o) => o.dokumentow).reduce((s, o) => s + o.brakow, 0), niewaznych: k.reduce((s, o) => s + o.pozycje.filter((x) => x.stan === "niewazny" || x.stan === "konczy_sie").length, 0) };
      }).sort((a, b) => a.firma.localeCompare(b.firma, "pl"));
      return json({ dzis, firmy: lista }, 200, origin);
    }

    // ---- the file explorer (Teczki): moving documents, opening and downloading them
    if (akcja === "przenies") {
      const zla = L.zlaListaId(body.ids, 200);
      if (zla) return json({ error: zla }, 400, origin);
      if (body.worker_id != null && !UUID.test(body.worker_id)) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
      if (body.czesc != null && !L.CZESC.test(body.czesc)) return json({ error: "Wybierz część akt." }, 400, origin);
      if (body.podczesc_id !== undefined && body.podczesc_id !== null && !UUID.test(body.podczesc_id)) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
      if (body.worker_id == null && body.czesc == null && body.podczesc_id === undefined) return json({ error: "Wybierz, dokąd przenieść dokumenty." }, 400, origin);
      // a sub-part says the person and the part itself
      let pc: Any = null;
      if (body.podczesc_id) {
        pc = (await rows(`akta_podczesci?id=eq.${body.podczesc_id}&select=id,worker_id,czesc,nr`))[0];
        if (!pc) return json({ error: "Nie ma takiej podczęści." }, 404, origin);
        body.worker_id = pc.worker_id; body.czesc = pc.czesc;
      }
      let worker: L.Cel["worker"] = null;
      if (body.worker_id != null) {
        const w = (await rows(`zatrudnienie_zgloszenia?id=eq.${body.worker_id}&select=id,worker_name,payload->>z_nip,payload->>z_nazwa`))[0];
        if (!w) return json({ error: "Nie ma takiej osoby w Rejestrze." }, 404, origin);
        worker = { id: w.id, worker_name: w.worker_name ?? null, nip: digits(w.z_nip) || null, firma: w.z_nazwa ?? null };
      }
      const ids: string[] = body.ids;
      const docs = await rows(`akta_dokumenty?id=in.(${ids.join(",")})&select=id,status,worker_id,worker_name,czesc,rodzic,podczesc`);
      const plan = L.planPrzeniesienia(docs, ids, { worker, czesc: body.czesc ?? null, ...(body.podczesc_id !== undefined ? { podczesc: body.podczesc_id ?? null } : {}) });
      if (!plan.zmiany.length) return json({ ok: true, przeniesiono: 0, pominiete: plan.pominiete }, 200, origin);
      const pola: Any = { ...(worker ? { worker_id: worker.id, worker_name: worker.worker_name, nip: worker.nip, firma: worker.firma } : {}), ...(body.czesc != null ? { czesc: body.czesc } : {}), podczesc: body.podczesc_id ?? null };
      // one statement for all of them; a document taken out of the file meanwhile is left alone
      const r = await patch(`akta_dokumenty?id=in.(${plan.zmiany.map((z) => z.id).join(",")})&status=eq.przypisany`, pola, true);
      if (!r.ok) { console.error("przenies", r.status); await r.body?.cancel(); return json({ error: "Nie udało się przenieść dokumentów." }, 502, origin); }
      const zrobione = new Set((await r.json()).map((x: Any) => x.id));
      const zmiany = plan.zmiany.filter((z) => zrobione.has(z.id));
      // the originals of split files go with their documents when all of them now lie in one other person's file
      const rodzice = [...new Set(docs.filter((d) => zrobione.has(d.id) && d.rodzic).map((d) => d.rodzic))];
      const zrodla = worker && rodzice.length ? L.zrodlaZaDokumentami(
        await rows(`akta_dokumenty?id=in.(${rodzice.join(",")})&select=id,status,worker_id`),
        await rows(`akta_dokumenty?rodzic=in.(${rodzice.join(",")})&select=id,rodzic,status,worker_id`)) : [];
      for (const s of zrodla) await (await patch(`akta_dokumenty?id=eq.${s.id}&status=eq.zrodlo`, { worker_id: worker!.id, worker_name: worker!.worker_name, nip: worker!.nip, firma: worker!.firma })).body?.cancel();
      // the trail names sub-parts as the file does ("D1"), not by their ids
      const stare = [...new Set(zmiany.map((z) => z.z.podczesc).filter(Boolean))] as string[];
      const etykieta = new Map((stare.length ? await rows(`akta_podczesci?id=in.(${stare.join(",")})&select=id,czesc,nr`) : []).map((x) => [x.id, x.czesc + x.nr]));
      const log = [
        ...zmiany.map((z) => ({ akcja: "przeniesiono", kto: me, skan_id: null, link_id: null, info: { dokument_id: z.id, droga: "teczki", z: { ...z.z, podczesc: etykieta.get(z.z.podczesc ?? "") ?? null }, na: { ...z.na, podczesc: pc ? pc.czesc + pc.nr : null } } })),
        ...zrodla.map((s) => ({ akcja: "przeniesiono", kto: me, skan_id: null, link_id: null, info: { dokument_id: s.id, droga: "zrodlo", z: { worker_id: s.z }, na: { worker_id: s.worker_id } } })),
      ];
      const lg = await db("akta_skany_log", { method: "POST", body: JSON.stringify(log) });
      if (!lg.ok) console.error("log przeniesiono", lg.status);
      await lg.body?.cancel();
      return json({ ok: true, przeniesiono: zmiany.length, zrodel: zrodla.length, pominiete: [...plan.pominiete, ...plan.zmiany.filter((z) => !zrobione.has(z.id)).map((z) => ({ id: z.id, powod: "dokument nie jest już w teczce" }))] }, 200, origin);
    }
    if (akcja === "pliki") {
      const zla = L.zlaListaId(body.ids, 500);
      if (zla) return json({ error: zla }, 400, origin);
      const cel = L.CELE_PLIKOW[body.cel];
      if (!cel) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
      const ids: string[] = [...new Set(body.ids as string[])];
      const docs = await rows(`akta_dokumenty?id=in.(${ids.join(",")})&select=id,path,nazwa,worker_id`);
      if (!docs.length) return json({ error: "Nie znaleziono dokumentów." }, 404, origin);
      // one request signs them all; an address lives minutes, never longer (no public links)
      const r = await st(`object/sign/${AKTA}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn: cel.ttl, paths: docs.map((d) => d.path) }) });
      const podp: Any[] = r.ok ? await r.json() : (await r.body?.cancel(), []);
      const po = new Map(podp.filter((x) => x?.signedURL && !x.error).map((x) => [x.path, x.signedURL]));
      const pliki = docs.filter((d) => po.has(d.path)).map((d) => {
        const u = `${SUPABASE_URL}/storage/v1${po.get(d.path)}`;
        return { id: d.id, url: body.cel === "pobranie" ? `${u}${u.includes("?") ? "&" : "?"}download=${enc(L.nazwaPobrania(d.nazwa))}` : u };
      });
      if (!pliki.length) return json({ error: "Nie udało się otworzyć plików." }, 502, origin);
      await wpis(cel.log, me, null, { dokumentow: pliki.length, osoby: [...new Set(docs.map((d) => d.worker_id).filter(Boolean))], ids: pliki.map((p) => p.id).slice(0, 500) });
      return json({ ok: true, pliki, wazne_s: cel.ttl }, 200, origin);
    }

    // ---- sub-parts of a personnel file (§ 4 ust. 2–4): A1…, D1 a penalty, E1 a check
    if (akcja === "podczesc_nowa") {
      if (!UUID.test(body.worker_id ?? "")) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
      if (!L.PODCZESC.test(body.czesc ?? "")) return json({ error: "Podczęści zakłada się w częściach A–E." }, 400, origin);
      const p = L.polaPodczesci({ data: body.data ?? null, ...body }, body.czesc);
      if (!p.ok) return json({ error: p.error }, 400, origin);
      if (!(await rows(`zatrudnienie_zgloszenia?id=eq.${body.worker_id}&select=id`)).length) return json({ error: "Nie ma takiej osoby w Rejestrze." }, 404, origin);
      if (p.pola.kara_id && !(await rows(`akta_podczesci?id=eq.${p.pola.kara_id}&worker_id=eq.${body.worker_id}&czesc=eq.D&select=id`)).length) return json({ error: "Wybierz karę tej samej osoby." }, 400, origin);
      for (let proba = 0; proba < 3; proba++) {
        const ost = (await rows(`akta_podczesci?worker_id=eq.${body.worker_id}&czesc=eq.${body.czesc}&select=nr&order=nr.desc&limit=1`))[0];
        const nr = (ost?.nr ?? 0) + 1;
        const r = await db("akta_podczesci", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ ...p.pola, worker_id: body.worker_id, czesc: body.czesc, nr, created_by: me }) });
        if (r.status === 409) { await r.body?.cancel(); continue; } // someone took the number a moment ago
        if (!r.ok) { console.error("podczesc", r.status, (await r.text()).slice(0, 200)); return json({ error: "Nie udało się utworzyć podczęści." }, 502, origin); }
        const pc = (await r.json())[0];
        await wpis("podczesc_utworzona", me, null, { worker_id: pc.worker_id, czesc: pc.czesc, nr: pc.nr });
        return json({ ok: true, podczesc: pc }, 200, origin);
      }
      return json({ error: "Spróbuj jeszcze raz." }, 409, origin);
    }
    if (akcja === "podczesc_zmien" || akcja === "podczesc_usun") {
      if (!UUID.test(body.id ?? "")) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
      const pc = (await rows(`akta_podczesci?id=eq.${body.id}&select=*`))[0];
      if (!pc) return json({ error: "Nie ma takiej podczęści." }, 404, origin);
      if (akcja === "podczesc_zmien") {
        const p = L.polaPodczesci(body, pc.czesc);
        if (!p.ok) return json({ error: p.error }, 400, origin);
        if (p.pola.kara_id && !(await rows(`akta_podczesci?id=eq.${p.pola.kara_id}&worker_id=eq.${pc.worker_id}&czesc=eq.D&select=id`)).length) return json({ error: "Wybierz karę tej samej osoby." }, 400, origin);
        const klucze = Object.keys(p.pola);
        if (!klucze.length) return json({ ok: true, podczesc: pc }, 200, origin);
        // another day of removal: the next task is due on that day
        const r = await patch(`akta_podczesci?id=eq.${pc.id}`, { ...p.pola, ...(klucze.some((k) => k !== "nazwa") ? { zadanie_at: null } : {}) }, true);
        if (!r.ok) { await r.body?.cancel(); return json({ error: "Nie udało się zapisać." }, 502, origin); }
        await wpis("podczesc_zmieniona", me, null, { worker_id: pc.worker_id, czesc: pc.czesc, nr: pc.nr, pola: klucze });
        return json({ ok: true, podczesc: (await r.json())[0] }, 200, origin);
      }
      if (body.potwierdz !== true) return json({ error: "Potwierdź usunięcie podczęści." }, 400, origin);
      const dzis = today(), t = L.terminUsuniecia(pc, await rows(`akta_podczesci?worker_id=eq.${pc.worker_id}&select=id,worker_id,czesc,nr,data,kara_id,postepowanie,usun_od`));
      const out = await usunPodczesc(pc, me, dzis);
      await wpis("podczesc_usunieta", me, null, { worker_id: pc.worker_id, czesc: pc.czesc, nr: pc.nr, dokumentow: out.dokumentow, zrodel: out.zrodel, zrodel_niezmienionych: out.zrodel_niezmienionych, przed_terminem: !t.data || t.data > dzis });
      return json({ ok: true, ...out }, 200, origin);
    }
    // ---- the access log (Dziennik dostępu): who opened, downloaded, moved or removed which documents of whom
    if (akcja === "dziennik") {
      const d = await dziennik(body);
      if (body.csv === true) return json({ ok: true, csv: L.dziennikCsv(d.wiersze), wiecej: d.wiecej }, 200, origin);
      return json({ ok: true, ...d }, 200, origin);
    }

    // ---- HR: retention of whole files, their destruction or handing over (przechowanie.ts)
    if (akcja === "przechowanie") {
      const dzis = today(), l = await okresy(dzis);
      const jeden = UUID.test(body.worker_id ?? "") ? l.filter((t) => t.o.id === body.worker_id) : l;
      return json({ ok: true, dzis, mozna_niszczyc: mozna(ja, NISZCZENIE), teczki: jeden.map(teczkaStrony) }, 200, origin);
    }
    if (akcja === "protokoly") {
      const q = UUID.test(body.id ?? "") ? `id=eq.${body.id}` : UUID.test(body.worker_id ?? "") ? `worker_id=eq.${body.worker_id}` : "";
      return json({ ok: true, protokoly: await rows(`akta_protokoly?${q ? q + "&" : ""}select=*&order=created_at.desc&limit=500`) }, 200, origin);
    }
    if (akcja === "przechowanie_zmien") {
      if (!UUID.test(body.worker_id ?? "")) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
      const v = P.polaPrzechowania(body);
      if (!v.ok) return json({ error: v.error }, 400, origin);
      // a shorter period, a lifted hold or a dropped request bring the destruction closer: that needs the destruction key
      if (v.wazne.length && !mozna(ja, NISZCZENIE)) return json(odmowa(NISZCZENIE), 403, origin);
      if (!(await rows(`zatrudnienie_zgloszenia?id=eq.${body.worker_id}&select=id`)).length) return json({ error: "Nie ma tej osoby w Rejestrze." }, 404, origin);
      const stary: Any = (await rows(`akta_przechowanie?worker_id=eq.${body.worker_id}&select=*`))[0] ?? null;
      if (stary?.stan) return json({ error: stary.stan === "zniszczono" ? "Ta teczka została już zniszczona." : "Ta teczka została już wydana." }, 409, origin);
      if (L.zablokowana(stary?.niszczenie_at)) return json({ error: "Teczka jest właśnie niszczona albo wydawana — spróbuj za chwilę." }, 409, origin);
      // 'strona' (kept until the final end) -> 'wiadomosc' (12 months, then the notice) also lifts a hold
      if (stary?.wstrzymanie === "strona" && v.pola.wstrzymanie === "wiadomosc" && !mozna(ja, NISZCZENIE)) return json(odmowa(NISZCZENIE), 403, origin);
      const pola: Any = { ...v.pola, worker_id: body.worker_id, updated_at: new Date().toISOString(), updated_by: me, zadanie_at: null };
      if ("okres" in v.pola || "ria_rok" in v.pola) { pola.okres_kto = me; pola.okres_at = pola.updated_at; }
      if ("wstrzymanie" in v.pola) {
        if (v.pola.wstrzymanie) { pola.wstrzymanie_kto = me; if (!pola.wstrzymanie_od) pola.wstrzymanie_od = stary?.wstrzymanie === v.pola.wstrzymanie ? stary.wstrzymanie_od : today(); }
        else Object.assign(pola, { wstrzymanie_powod: null, wstrzymanie_od: null, wstrzymanie_kto: null, postepowanie_koniec: null, zawiadomiono: null });
      }
      const r = await db("akta_przechowanie?on_conflict=worker_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(pola) });
      if (!r.ok) { console.error("przechowanie", r.status); await r.body?.cancel(); return json({ error: "Nie udało się zapisać." }, 502, origin); }
      await r.body?.cancel();
      // the trail names the fields and the kind of hold, never the reason (a case number) or the dates' meaning
      await wpis("okres_zmieniony", me, null, { worker_id: body.worker_id, pola: Object.keys(v.pola).sort(), ...("wstrzymanie" in v.pola ? { wstrzymanie: v.pola.wstrzymanie ?? null } : {}) });
      const t = (await okresy(today())).find((x) => x.o.id === body.worker_id);
      return json({ ok: true, teczka: t ? teczkaStrony(t) : null }, 200, origin);
    }
    if (akcja === "teczka_zniszcz" || akcja === "teczka_wydaj") {
      if (!UUID.test(body.worker_id ?? "")) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
      if (body.potwierdz !== true) return json({ error: "Potwierdź, że chcesz " + (akcja === "teczka_zniszcz" ? "zniszczyć" : "wydać") + " teczkę." }, 400, origin);
      const sprawdz = (t: Teczka | undefined): Response | null => {
        if (!t) return json({ error: "Nie ma teczki tej osoby." }, 404, origin);
        if (!P.zgodneNazwisko(body.nazwisko, t.o)) return json({ error: "Wpisz nazwisko pracownika dokładnie tak, jak w teczce.", kod: "nazwisko" }, 400, origin);
        if (akcja === "teczka_zniszcz" && !t.r.mozna_zniszczyc) return json({ error: t.r.blokada || "Tej teczki nie można jeszcze zniszczyć.", kod: "termin" }, 409, origin);
        if (akcja === "teczka_wydaj") {
          if (!t.r.mozna_wydac) return json({ error: t.r.blokada || "Tej teczki nie można jeszcze wydać.", kod: "termin" }, 409, origin);
          if (String(body.komu ?? "").trim().length < 3) return json({ error: "Wpisz, komu wydano dokumentację (np. były pracownik osobiście, pełnomocnik)." }, 400, origin);
        }
        return null;
      };
      const znajdz = async () => (await okresy(today())).find((x) => x.o.id === body.worker_id);
      const przed = sprawdz(await znajdz());
      if (przed) return przed;
      // one run at a time for one file (a double click, two people): the row is taken for 15 minutes; while it is,
      // no document can be added to or moved into this file (trigger akta_teczka_zamknieta)
      await (await db("akta_przechowanie?on_conflict=worker_id", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ worker_id: body.worker_id }) })).body?.cancel();
      const lock = await patch(`akta_przechowanie?worker_id=eq.${body.worker_id}&stan=is.null&or=(niszczenie_at.is.null,niszczenie_at.lt.${enc(new Date(Date.now() - L.BLOKADA_MS).toISOString())})`, { niszczenie_at: new Date().toISOString() }, true);
      const wziete = lock.ok ? (await lock.json()).length > 0 : (await lock.body?.cancel(), false);
      if (!wziete) return json({ error: "Ta teczka jest właśnie niszczona albo wydawana, albo już jej nie ma — odśwież stronę." }, 409, origin);
      const zwolnij = async () => { await (await patch(`akta_przechowanie?worker_id=eq.${body.worker_id}&stan=is.null`, { niszczenie_at: null })).body?.cancel(); };
      try {
        // the state again, now that nothing else can change it (a hold or a request set a moment ago counts)
        const t = await znajdz(), po = sprawdz(t);
        if (po) { await zwolnij(); return po; }
        const out = await zniszczTeczke(t!, me, akcja === "teczka_zniszcz" ? "zniszczenie" : "wydanie", body);
        if (!out.ok) { await zwolnij(); return json({ error: out.error, nieusuniete: out.nieusuniete }, 502, origin); }
        return json({ ok: true, protokol: out.protokol }, 200, origin);
      } catch (e) { await zwolnij(); throw e; }
    }

    if (!UUID.test(body.id ?? "")) return json({ error: "Nieprawidłowe żądanie." }, 400, origin);
    if (akcja === "rozdziel") {
      // the Akta page after a document was filed there (by the reading or by a person): split it when the setting says so
      const r = await rozdzielPoPrzyjeciu(body.id, me);
      return json({ ok: true, ...(r ?? { stan: "wylaczone" }) }, 200, origin);
    }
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
      if (!L.CZESC.test(body.czesc ?? "")) return json({ error: "Wybierz część akt." }, 400, origin);
      const w = (await rows(`zatrudnienie_zgloszenia?id=eq.${body.worker_id}&select=id,worker_name,payload->>z_nip,payload->>z_nazwa`))[0];
      if (!w) return json({ error: "Nie ma takiej osoby w Rejestrze." }, 404, origin);
      // one conditional update takes the scan, so two people cannot file it twice
      const lock = await patch(`akta_skany?id=eq.${s.id}&status=eq.${s.status}`, { status: "analiza", analiza_at: new Date().toISOString() }, true);
      if (!lock.ok || !(await lock.json()).length) return json({ error: "Ten skan został właśnie rozpatrzony przez kogoś innego.", kod: "zamkniety" }, 409, origin);
      const p = s.propozycja ?? {}, rodzaj = String(body.rodzaj ?? "").trim().slice(0, 200) || p.rodzaj || null, data_dok = isDate(body.data_dok) ? body.data_dok : null;
      // for the report: was the proposal taken as it was, corrected, or was there no proposal of a person at all
      const zgoda = L.zgodnaZPropozycja(p, { worker_id: w.id, czesc: body.czesc, rodzaj, data_dok });
      const z = await zloz(s, { worker_id: w.id, worker_name: w.worker_name, nip: digits(w.z_nip) || null, firma: w.z_nazwa ?? null, czesc: body.czesc, rodzaj, data_dok, strony: p.strony ?? null, spis: Array.isArray(p.spis) ? p.spis : [], uwagi: p.uwagi ?? null }, me, "osoba", zgoda);
      if (!z.ok) { await (await patch(`akta_skany?id=eq.${s.id}`, { status: s.status })).body?.cancel(); return json({ error: z.error }, 502, origin); }
      const daty = (await ust()).daty_auto === "on" ? await datyPoPrzyjeciu(z.dok, w.id, s.propozycja, { przyjal: me }) : [];
      const rozdzial = await rozdzielPoPrzyjeciu(s.id, "system");
      return json({ ok: true, akta_id: s.id, rejestr: daty.map((x) => ({ pole: x.pole, data: x.data, bylo: x.bylo })), rozdzial }, 200, origin);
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
      await (await patch(`akta_skany?id=eq.${s.id}&status=eq.${s.status}`, { status: "nowy", proby: 0, ponow_przez: me })).body?.cancel();
      await wpis("ponowny_odczyt", me, s.id, { poprzedni: s.status });
      return json({ ok: true }, 200, origin);
    }
    if (akcja === "podziel") {
      if (!otwarty) return json({ error: "Ten skan został już rozpatrzony.", kod: "zamkniety" }, 409, origin);
      // the ranges as HR typed them (the dialog offers the ones derived from the reading)
      const p = await podzielSkan(s, (n) => L.zakresyStron(body.zakresy, n), me);
      if (!p.ok) return json({ error: p.error, ...(p.kod ? { kod: p.kod } : {}), ...(p.stron ? { stron: p.stron } : {}) }, p.http, origin);
      return json({ ok: true, czesci: p.czesci }, 200, origin);
    }
    return json({ error: "Nieznana akcja." }, 400, origin);
  } catch (e) {
    console.error(e);
    return json({ error: "Wewnętrzny błąd serwera." }, 500, origin);
  }
});
