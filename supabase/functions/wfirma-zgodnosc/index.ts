// Zgodność z wFirma (function wfirma-zgodnosc): the staff lists of the client firms in wFirma (Kadry) against the portal's Rejestr.
// The lists are read from the office's wFirma account in a browser (the public API gives no staff list with contracts) and
// handed over as JSON — the format and every rule are in logic.ts.
//
// Scheduled / operator (header x-cron-key; no portal user can call it):
//   POST { action: "wczytaj", dane, dry? }
//     dry: true  -> the plan only (what would be created, which tasks opened / closed), nothing is written
//     otherwise  -> the list is kept (wfirma_migawki, 8 newest, at most 9 weeks), then:
//        a) people active in wFirma without a card -> a card in the Rejestr (unknown contract and no dates: reported only)
//           -> (status zatrudniony, payload._import
//           {zrodlo: "wfirma"}); an employer missing from Baza klientów is added from the register the way scans do it
//           (skany/klient_auto.ts), marked "do ustalenia"; board members (O) are only reported
//        b-d) differences -> one task per person for the firm's HR person (key wfirma:<nip>:<kind>:<card>…, never twice);
//           a task whose difference is gone is closed by the next run; archived cards are never touched
//        the differences go to wfirma_roznice for the import page ("Zgodność z wFirma")
//     Safe to repeat: the same list is one list, cards are checked again just before they are created, tasks have
//     fixed keys.
// Answers carry counts and the plan; nothing is sent to anyone.

import * as K from "../skany/klient_auto.ts";
import { osobaZKadr } from "../zadania/osoba.ts";
import * as L from "./logic.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const CRON_KEY = Deno.env.get("CRON_KEY") ?? "";
const MAX_REJESTR_DZIEN = 300; // the daily cap of paid register requests shared with Baza klientów and scans ("rejestr")
const KLIENCI_DZIEN = 50;       // new clients a day from wFirma (counted with the scans' "skany-klienci")
const MIGAWEK = 8, MIGAWKA_DNI = 63;
const enc = encodeURIComponent;
// deno-lint-ignore no-explicit-any
type Any = any;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
function db(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
}
// the error code of a failed PostgREST answer, never its text: a failing row is quoted there with names and dates
async function kod(r: Response): Promise<string> {
  const t = await r.text().catch(() => "");
  try { return String(JSON.parse(t)?.code ?? "").slice(0, 12); } catch { return ""; }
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
function isCron(req: Request) {
  const k = req.headers.get("x-cron-key") ?? "";
  if (!CRON_KEY || k.length !== CRON_KEY.length) return false;
  let diff = 0;
  for (let i = 0; i < k.length; i++) diff |= k.charCodeAt(i) ^ CRON_KEY.charCodeAt(i);
  return diff === 0;
}
const dzisW = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(new Date());
const plusDni = (d: string, n: number) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
async function sha256Hex(s: string) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function limit(klucz: string, max: number): Promise<boolean> {
  const r = await db("rpc/klienci_limit", { method: "POST", body: JSON.stringify({ p_klucz: klucz, p_max: max, p_ile: 1 }) });
  return r.ok && (await r.json()) === true;
}
// the register for one NIP — the same chain and the same daily cap as the scans (klient_auto.ts)
const ZALEZNOSCI: K.Zaleznosci = { db, limit: (k, m) => limit(k, m), rejestr: K.rejestr(limit, MAX_REJESTR_DZIEN) };

const KARTY = "zatrudnienie_zgloszenia?select=id,worker_name,status,payload->>z_nip,payload->>z_nazwa,payload->>p_imiona,payload->>p_nazwisko,payload->>u_od,payload->>u_do,payload->>u_bezterminowo,payload->>u_typ&order=id";

/** The plan for one list (nothing written). */
async function przygotuj(dane: L.Dane) {
  const dzis = dzisW();
  const [karty, klienci, otwarte] = await Promise.all([
    wszystkie<L.Karta>(KARTY),
    wszystkie<{ nip: string; nazwa: string }>("klienci_baza?select=nip,nazwa&nip=not.is.null&order=id"),
    wszystkie<{ klucz: string }>("portal_zadania?klucz=like.wfirma%3A*&status=in.(nowe,w_toku)&select=klucz&order=id"),
  ]);
  const firmy = new Map(klienci.filter((k) => /^\d{10}$/.test(String(k.nip))).map((k) => [String(k.nip), k.nazwa]));
  const roznice = L.porownaj(dane, karty, dzis);
  const plan = L.planuj(roznice, dane, firmy, otwarte);
  return { dzis, roznice, plan, firmy };
}

async function wczytaj(dane: L.Dane, kto: string) {
  const { dzis, roznice, plan, firmy } = await przygotuj(dane);
  const teraz = new Date().toISOString();
  // the list: the same file loaded again is the same list (its differences are written anew)
  const suma = await sha256Hex(JSON.stringify(dane));
  const osob = dane.firmy.reduce((s, f) => s + f.pracownicy.length, 0);
  const m = await db("wfirma_migawki?on_conflict=suma", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ pobrano_at: dane.pobrano_at, suma, kto, firm: dane.firmy.length, osob, dane }) });
  if (!m.ok) throw new Error("migawka: " + m.status + " " + (await kod(m)));
  await m.body?.cancel();
  const migawka = (await wszystkie<{ id: number }>(`wfirma_migawki?suma=eq.${suma}&select=id`))[0]?.id;
  if (!migawka) throw new Error("migawka: brak po zapisie");

  // employers missing from Baza klientów: added from the register, as the scans do it
  const klienci: Any[] = [];
  for (const nip of plan.klienci) {
    const w = await K.zalozKlienta(nip, { zrodlo_nip: "wfirma", maxDzien: KLIENCI_DZIEN, kto: "system: wFirma (dodany automatycznie z porównania z wFirma)" }, ZALEZNOSCI);
    klienci.push({ nip, stan: w.stan, nazwa: (w as Any).nazwa ?? null, powod: (w as Any).powod ?? null });
    if (w.stan === "utworzony" || w.stan === "istnieje") firmy.set(nip, w.nazwa);
  }
  // a) cards; each one is checked again right before it is made (another run or a person may have added it)
  const wynik = new Map<string, { worker_id?: string | null; wynik: string }>(); // "<nip>|<name key>" -> the card
  let kart = 0;
  for (const r of plan.karty) {
    const firma = firmy.get(r.nip) ?? r.firma;
    const teraz2 = await wszystkie<L.Karta>(`${KARTY}&payload->>z_nip=eq.${r.nip}`);
    const juz = teraz2.find((k) => L.klucz(k.worker_name || `${k.p_imiona ?? ""} ${k.p_nazwisko ?? ""}`) === r.klucz);
    if (juz) { wynik.set(r.nip + "|" + r.klucz, { worker_id: juz.id, wynik: "karta już jest" }); continue; }
    const n = L.nowaKarta(r, firma ?? null, dane.pobrano_at, teraz);
    const ins = await db("zatrudnienie_zgloszenia", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ status: "zatrudniony", worker_name: n.worker_name, payload: n.payload, doc_paths: [] }) });
    if (!ins.ok) { wynik.set(r.nip + "|" + r.klucz, { wynik: "nie udało się utworzyć karty (" + ins.status + ")" }); await ins.body?.cancel(); continue; }
    const id = (await ins.json())[0]?.id ?? null;
    kart++;
    wynik.set(r.nip + "|" + r.klucz, { worker_id: id, wynik: "utworzono kartę" });
  }
  // b-d) tasks for the firm's HR person; one key per person and kind, never twice
  let zadan = 0;
  const osoby = new Map<string, string>(), zadWynik = new Map<string, string>();
  for (const z of plan.zadania) {
    let assignee = osoby.get(z.nip);
    if (assignee === undefined) { assignee = await osobaZKadr(db, z.nip); osoby.set(z.nip, assignee); }
    if (!assignee) { zadWynik.set(z.klucz, "brak osoby z kadr — zadania nie utworzono"); continue; }
    const r = await db("portal_zadania?on_conflict=klucz", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify({ klucz: z.klucz, tytul: z.tytul.slice(0, 300), opis: z.opis.slice(0, 4000), link: z.link, termin: plusDni(dzis, 7), pilne: false, assignee, created_by: "system", zrodlo: "system" }) });
    if (r.ok) { const n = (await r.json()).length; zadan += n; zadWynik.set(z.klucz, n ? "utworzono zadanie" : "zadanie już jest"); }
    else { zadWynik.set(z.klucz, "nie udało się utworzyć zadania"); console.error("zadanie", r.status, await kod(r)); }
  }
  // the difference is gone -> the task closes itself (only tasks of firms this list covered)
  for (let i = 0; i < plan.zamknij.length; i += 50) {
    const czesc = plan.zamknij.slice(i, i + 50).map((k) => `"${k}"`).join(",");
    await (await db(`portal_zadania?klucz=in.(${enc(czesc)})&status=in.(nowe,w_toku)`, { method: "PATCH", body: JSON.stringify({ status: "zrobione", done_at: teraz, done_by: "system" }) })).body?.cancel();
  }
  // the differences of this list, for the import page
  await (await db(`wfirma_roznice?migawka_id=eq.${migawka}`, { method: "DELETE" })).body?.cancel();
  const wiersze = roznice.map((r) => {
    const w = r.rodzaj === "brak_w_portalu" ? wynik.get(r.nip + "|" + r.klucz) : undefined;
    const z = L.zadanie(r, firmy);
    const firma = firmy.get(r.rodzaj === "inna_firma" ? r.nip_portal ?? r.nip : r.nip) ?? dane.firmy.find((f) => f.nip === r.nip)?.nazwa ?? null;
    return {
      migawka_id: migawka, nip: r.nip, firma, rodzaj: r.rodzaj, osoba: r.osoba ? r.osoba.slice(0, 200) : null,
      worker_id: w?.worker_id ?? r.worker_id, wf: r.wf ?? null, portal: r.portal ?? null,
      dzialanie: r.rodzaj === "brak_w_portalu" ? "karta" : z ? "zadanie" : "tylko_raport",
      zadanie_klucz: z?.klucz ?? null,
      wynik: w?.wynik ?? (z ? zadWynik.get(z.klucz) ?? null : r.rodzaj === "organ" ? "członek organu — nie jest pracownikiem, karty nie tworzy się" : r.rodzaj === "umowa_nieznana" ? "w wFirma brak rodzaju umowy i dat — karty ani zadania nie utworzono" : r.rodzaj === "archiwum_aktywny" ? "karta w archiwum — nie zmieniana" : r.rodzaj === "firma_pusta" ? "pusta lista w wFirma — sprawdź pobranie danych" : null),
    };
  });
  for (let i = 0; i < wiersze.length; i += 500) {
    const r = await db("wfirma_roznice", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(wiersze.slice(i, i + 500)) });
    if (!r.ok) console.error("roznice", r.status, await kod(r)); else await r.body?.cancel();
  }
  const pods = { ...L.podsumowanie(roznice, plan), utworzono_kart: kart, nowych_zadan: zadan, klienci: klienci.map((k) => ({ nip: k.nip, stan: k.stan })), dzis };
  await (await db(`wfirma_migawki?id=eq.${migawka}`, { method: "PATCH", body: JSON.stringify({ podsumowanie: pods, wczytano_at: teraz }) })).body?.cancel();
  // retention: the newest lists only
  const stare = await wszystkie<{ id: number; wczytano_at: string }>("wfirma_migawki?select=id,wczytano_at&order=wczytano_at.desc");
  const granica = new Date(Date.now() - MIGAWKA_DNI * 86400000).toISOString();
  const usun = stare.filter((x, i) => i >= MIGAWEK || x.wczytano_at < granica).map((x) => x.id).filter((id) => id !== migawka);
  if (usun.length) await (await db(`wfirma_migawki?id=in.(${usun.join(",")})`, { method: "DELETE" })).body?.cancel();
  return { ok: true, migawka, ...pods, klienci };
}

/** The plan in words, for the operator's dry run (names are the operator's own data in the office). */
function opisPlanu(p: L.Plan, roznice: L.Roznica[]) {
  return {
    karty: p.karty.map((k) => ({ nip: k.nip, firma: k.firma, osoba: k.osoba, umowa: k.wf?.umowa, od: k.wf?.od, do: k.wf?.do })),
    zadania: p.zadania.map((z) => ({ klucz: z.klucz, tytul: z.tytul, opis: z.opis })),
    zamknij: p.zamknij, klienci: p.klienci,
    raport: p.raport.map((r) => ({ rodzaj: r.rodzaj, nip: r.nip, osoba: r.osoba, wf: r.wf })),
    roznic: roznice.length,
  };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!isCron(req)) return json({ error: "Brak dostępu." }, 403);
  let body: Any;
  try { body = await req.json(); } catch { return json({ error: "Nieprawidłowy JSON." }, 400); }
  if (body?.action !== "wczytaj") return json({ error: "Nieznana akcja." }, 400);
  const v = L.waliduj(body.dane);
  if (!v.ok) return json({ error: "Lista z wFirma odrzucona — popraw i wyślij ponownie.", bledy: v.bledy }, 400);
  try {
    if (body.dry === true) {
      const { roznice, plan } = await przygotuj(v.dane);
      return json({ ok: true, dry: true, ostrzezenia: v.ostrzezenia, podsumowanie: L.podsumowanie(roznice, plan), plan: opisPlanu(plan, roznice) });
    }
    return json({ ...(await wczytaj(v.dane, String(body.kto ?? "wfirma").slice(0, 200) || "wfirma")), ostrzezenia: v.ostrzezenia });
  } catch (e) {
    console.error(e);
    return json({ error: "Wewnętrzny błąd serwera." }, 500);
  }
});
