// Akta osobowe: reads a scanned document and files it under the right firm, worker and part.
//
// POST { action: "rozpoznaj", id }   portal JWT, Kadry section
//   Loads the scan (bucket akta-osobowe), asks the model who the document is about, which
//   employer, what kinds of documents are inside and to which part of the personnel file they
//   belong (A–E per § 3 of the regulation on employee documentation; Z = civil-law contractor),
//   then looks the person up among the office's workers. A clear match is filed at once;
//   anything doubtful goes to "do sprawdzenia" with the candidates, for a person to decide.
//   Nothing is ever filed on a guess.
// POST { action: "rozpoznaj", id, force: true }   a document a person has already confirmed or that is
//   already filed ("przypisany"): without `force` -> 409 kod "przypisany". With it the scan is read
//   again, but nothing a person decided changes (worker, firm, part, kind, date, notes, status):
//   the new reading is only stored in `ai.ponowny_odczyt` -> { ok, status, ponowny: true }.
// One reading at a time per document (a conditional update takes the lock) and at most
// MAX_ODCZYT_DZIEN readings a day per user (table klienci_limity) -> 429 kod "limit".

import { mozna, odmowa, wylaczone, type Wyl } from "../_shared/uprawnienia.ts";
import { digits, isDate, MAX_BYTES, norm, odczytaj, ranking, wierszKosztu } from "./odczyt.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const BUCKET = "akta-osobowe";
const MAX_ODCZYT_DZIEN = 150; // readings a day per user — each one is a paid request
async function limit(klucz: string, max: number): Promise<boolean> {
  const r = await db("rpc/klienci_limit", { method: "POST", body: JSON.stringify({ p_klucz: klucz, p_max: max, p_ile: 1 }) });
  return r.ok && (await r.json()) === true; // no counter, no paid call
}
const enc = encodeURIComponent;

function cors(origin: string | null) {
  return { "Access-Control-Allow-Origin": origin ?? "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Vary": "Origin" };
}
function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors(origin) } });
}
function db(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
}
const KLUCZ = "kadry.akta.ai"; // Uprawnienia szczegółowe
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

// deno-lint-ignore no-explicit-any
type Any = any;

async function workers(): Promise<Any[]> {
  const out: Any[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await db("zatrudnienie_zgloszenia?select=id,worker_name,status,payload->>z_nip,payload->>z_nazwa,payload->>p_pesel,payload->>p_dataur,payload->>p_imiona,payload->>p_nazwisko", { headers: { Range: `${from}-${from + 999}`, "Range-Unit": "items" } });
    if (!r.ok) throw new Error("pracownicy: " + r.status);
    const part = await r.json();
    out.push(...part);
    if (part.length < 1000) break;
  }
  return out;
}
const TOO_BIG = "Plik jest za duży do automatycznego odczytu (ponad 24 MB) — zeskanuj w niższej rozdzielczości albo podziel na części.";
Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);
  const ja = await portalKadry(req);
  if (!ja) return json({ error: "Brak dostępu (portal, sekcja Kadry)." }, 403, origin);
  // the per-function switch-off list: this function has one action, reading a scan with the model
  if (!mozna(ja, KLUCZ)) return json(odmowa(KLUCZ), 403, origin);
  const me = ja.email;
  if (!ANTHROPIC_KEY) return json({ error: "Brak konfiguracji odczytu dokumentów." }, 500, origin);
  let body: Any;
  try { body = await req.json(); } catch { return json({ error: "Nieprawidłowy JSON." }, 400, origin); }
  if (body.action !== "rozpoznaj" || !/^[0-9a-f-]{36}$/i.test(body.id ?? "")) return json({ error: "Nieznana akcja." }, 400, origin);
  const id = body.id;
  const force = body.force === true;
  // a confirmed / filed document keeps its status and its notes whatever happens to the new reading
  let chroniony = false, poprzedni = "nowy";
  const fail = async (msg: string) => {
    await db(`akta_dokumenty?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(chroniony ? { status: poprzedni } : { status: "blad", uwagi: msg }) });
    return json({ error: msg }, 200, origin);
  };

  try {
    const r = await db(`akta_dokumenty?id=eq.${id}&select=*`);
    const row = r.ok ? (await r.json())[0] : null;
    if (!row) return json({ error: "Nie znaleziono dokumentu." }, 404, origin);
    const potwierdzony = !!row.sprawdzil || row.status === "przypisany";
    if (potwierdzony && !force) return json({ error: "Ten dokument jest już przypisany albo potwierdzony przez osobę. Ponowny odczyt trzeba wyraźnie potwierdzić — nie zmieni on przypisania.", kod: "przypisany" }, 409, origin);
    if (row.status === "analiza" && Date.now() - Date.parse(row.analiza_at ?? "") < 120000) return json({ error: "Ten dokument jest właśnie odczytywany." }, 200, origin);
    // the path comes from a row the browser inserted: accept only "<row id>/<plain file name>" inside our bucket
    if (typeof row.path !== "string" || !/^[0-9a-f-]{36}\/[A-Za-z0-9_.\-]+$/i.test(row.path) || row.path.includes("..") || !row.path.startsWith(row.id + "/")) return potwierdzony ? json({ error: "Nieprawidłowa ścieżka pliku." }, 200, origin) : await fail("Nieprawidłowa ścieżka pliku.");
    if (Number(row.rozmiar) > MAX_BYTES) return potwierdzony ? json({ error: TOO_BIG }, 200, origin) : await fail(TOO_BIG);
    if (!(await limit("akta-odczyt:" + me.toLowerCase(), MAX_ODCZYT_DZIEN))) return json({ error: "Dzienny limit odczytów (" + MAX_ODCZYT_DZIEN + ") jest wyczerpany — pozostałe dokumenty przypisz ręcznie albo odczytaj jutro.", kod: "limit" }, 429, origin);
    // one reading at a time per document (each one is a paid request): the lock is taken by a single
    // conditional update, so two requests arriving together cannot both get it
    const stara = new Date(Date.now() - 120000).toISOString();
    const lock = await db(`akta_dokumenty?id=eq.${id}&or=(status.neq.analiza,analiza_at.is.null,analiza_at.lt.${enc(stara)})`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ status: "analiza", analiza_at: new Date().toISOString() }) });
    if (!lock.ok || !(await lock.json()).length) return json({ error: "Ten dokument jest właśnie odczytywany." }, 200, origin);
    chroniony = potwierdzony; poprzedni = row.status === "analiza" ? "do_sprawdzenia" : row.status;

    const f = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${row.path.split("/").map(encodeURIComponent).join("/")}`, { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } });
    if (!f.ok) return await fail("Nie udało się odczytać pliku z magazynu.");
    if (Number(f.headers.get("content-length") ?? 0) > MAX_BYTES) return await fail(TOO_BIG);
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (bytes.length > MAX_BYTES) return await fail(TOO_BIG);
    const mime = row.mime || (row.nazwa.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg");
    const o = await odczytaj(bytes, mime, ANTHROPIC_KEY);
    // every paid reading is counted for the scans report (who asked, tokens, cost); a failed count never stops the reading
    const k = await db("akta_skany_koszty", { method: "POST", body: JSON.stringify(wierszKosztu(o.zuzycie, { zrodlo: "akta", kto: me, powod: chroniony ? "ponowny" : "akta", ok: o.ok, dokument_id: id })) }).catch(() => null);
    if (k && !k.ok) console.error("koszt", k.status);
    await k?.body?.cancel();
    if (!o.ok) return await fail(o.powod === "model" ? "Odczyt nie powiódł się (" + o.http + ") — spróbuj ponownie albo przypisz ręcznie." : "Odczyt zwrócił nieczytelną odpowiedź — spróbuj ponownie albo przypisz ręcznie.");
    const a: Any = o.a;

    // the uploader may have said which firm the scans belong to: then only its workers are considered
    const hint = digits(row.nip);
    const rk = ranking(a, await workers(), hint), { best, kandydaci } = rk;
    // papers of several people in one file are never assigned to one of them on their own
    const glowna = norm([a.pracownik?.imie, a.pracownik?.nazwisko].filter(Boolean).join(" "));
    const sure = rk.sure && a.wiele_osob !== true && !(Array.isArray(a.dokumenty) ? a.dokumenty : []).some((d: Any) => norm(d?.osoba) && norm(d.osoba) !== glowna);
    if (chroniony) {
      // a person has decided about this document: the new reading is kept beside it, nothing else changes
      const odczyt = {
        at: new Date().toISOString(), przez: me, rodzaj: String(a.rodzaj ?? "").slice(0, 200), czesc: a.czesc ?? null, data: isDate(a.data) ? a.data : null, strony: Number(a.strony) || null,
        uwagi: String(a.uwagi ?? "").slice(0, 600), dokumenty: Array.isArray(a.dokumenty) ? a.dokumenty.slice(0, 80) : [],
        pracownik: a.pracownik, pracodawca: a.pracodawca, pewnosc: a.pewnosc, analiza: String(a.analiza ?? "").slice(0, 600), kandydaci,
      };
      await db(`akta_dokumenty?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ status: poprzedni, ai: { ...(row.ai && typeof row.ai === "object" ? row.ai : {}), ponowny_odczyt: odczyt } }) });
      return json({ ok: true, status: poprzedni, ponowny: true }, 200, origin);
    }
    const patch: Any = {
      status: sure ? "przypisany" : "do_sprawdzenia",
      rodzaj: String(a.rodzaj ?? "").slice(0, 200) || null, czesc: a.czesc ?? null, data_dok: isDate(a.data) ? a.data : null,
      strony: Number(a.strony) || null, spis: Array.isArray(a.dokumenty) ? a.dokumenty.slice(0, 80) : [],
      uwagi: String(a.uwagi ?? "").slice(0, 600) || null,
      ai: { pracownik: a.pracownik, pracodawca: a.pracodawca, pewnosc: a.pewnosc, analiza: String(a.analiza ?? "").slice(0, 600), kandydaci },
    };
    if (sure && best) Object.assign(patch, { worker_id: best.w.id, worker_name: best.w.worker_name, nip: digits(best.w.z_nip) || null, firma: best.w.z_nazwa ?? null });
    else {
      // at least the firm, when the employer on the paper is one of our clients
      const nip = digits(a.pracodawca.nip) || hint;
      if (nip.length === 10) { const k = await db(`portal_klienci?nip=eq.${nip}&select=dane`); const kl = k.ok ? (await k.json())[0] : null; if (kl) Object.assign(patch, { nip, firma: kl.dane?.nazwa ?? a.pracodawca.nazwa }); }
      patch.worker_name = [a.pracownik.imie, a.pracownik.nazwisko].filter(Boolean).join(" ") || null;
    }
    await db(`akta_dokumenty?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(patch) });
    return json({ ok: true, status: patch.status }, 200, origin);
  } catch (e) {
    console.error(e);
    return await fail("Błąd podczas odczytu — spróbuj ponownie.");
  }
});
