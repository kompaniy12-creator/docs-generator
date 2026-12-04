// Autokontrola zgłoszeń — the automatic check of worker submissions in SHADOW mode (logic.ts says what is checked).
// It reads a submission and its context, stores the verdict, and compares the verdict on the ORIGINAL data with what
// the HR officer then did. It never generates or sends a komplet and never writes zatrudnienie_zgloszenia: the only
// tables it writes are autokontrola_wyniki, autokontrola_porownania and autokontrola_kolejka.
//
// Scheduler (header x-cron-key):
//   { action: "kolejka" }  every 2 minutes while the queue holds something: the submissions a trigger queued (new, data
//                          changed while open, status changed)
//   { action: "noc" }      nightly: every open submission and every one still "w toku" in the comparison (a new rules
//                          version, a client blocked meanwhile, the ZUS deadline passing)
// Staff (POST JSON, portal JWT with the Kadry section):
//   { action: "sprawdz", id }   kadry.zgloszenia — check this submission now (the card's "Sprawdź teraz"); returns the
//                               current result. Writes only the result tables.
// The card and the statistics read the tables directly (RLS; statistics: autokontrola_statystyka(), administrators).

import { type Inny, type Klient, type Kontekst, odcisk, porownaj, sprawdz, type Stawka, WERSJA_REGUL, type Wynik, type Wzor, type Zgl, type Zmiana } from "./logic.ts";
import { kluczAkcji, mozna, odmowa, wylaczone, type Wyl } from "../_shared/uprawnienia.ts";
import { loadKlienci, okMail } from "../_shared/klienci.ts";
import { zablokowani } from "../windykacja/blokada.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const env = (k: string) => Deno.env.get(k) ?? "";
const SUPABASE_URL = env("SUPABASE_URL"), ANON = env("SUPABASE_ANON_KEY"), SERVICE = env("SUPABASE_SERVICE_ROLE_KEY"), CRON_KEY = env("CRON_KEY");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OTWARTE = ["nowe", "sprawdzone", "wyslane"];
const AKCJE: Record<string, string> = { sprawdz: "kadry.zgloszenia" };
const PARTIA = 60;   // submissions per queue run (well inside the function's time limit)

function cors(origin: string | null) {
  return { "Access-Control-Allow-Origin": origin ?? "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Vary": "Origin" };
}
function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(origin) } });
}
class Blad extends Error { constructor(message: string, public status = 400) { super(message); } }
function db(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json", "x-portal-funkcja": "autokontrola", ...(init.headers ?? {}) } });
}
async function dbJson<T = Any>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await db(path, init);
  if (!r.ok) {
    // code and message only: a refused row's details would hold personal data
    const t = await r.text();
    let e: Any = null; try { e = JSON.parse(t); } catch { /* not JSON */ }
    throw new Error(path.split("?")[0] + ": " + r.status + " " + (e ? `${e.code ?? ""} ${String(e.message ?? "").slice(0, 120)}` : ""));
  }
  return r.status === 204 ? (null as T) : await r.json().catch(() => null as T);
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

// ---------------------------------------------------------------- what one run reads once
type Wspolne = { stawki: Stawka[] | null; klienci: Map<string, { email: string }> | null; blokady: Set<string>; baza: Map<string, string | null> };
async function wspolne(): Promise<Wspolne> {
  const [stawki, klienci, blokady] = await Promise.all([
    dbJson<Stawka[]>("portal_stawki?select=valid_from,min_wage,min_hourly&order=valid_from.asc").catch(() => null),
    loadKlienci().catch(() => null),
    zablokowani("komplet"),   // empty when unreadable: a block is a business decision, not a guess
  ]);
  return { stawki, klienci, blokady, baza: new Map() };
}
const cyfry = (v: unknown) => String(v ?? "").replace(/\D/g, "");

async function klient(nip: string, w: Wspolne): Promise<Klient | null> {
  if (!/^\d{10}$/.test(nip) || !w.klienci) return null;
  if (!w.baza.has(nip)) {
    const r = await dbJson<{ status: string }[]>(`klienci_baza?select=status&or=(id.eq.${nip},nip.eq.${nip})&limit=1`).catch(() => null);
    w.baza.set(nip, r === null ? "?" : r[0]?.status ?? null);
  }
  const st = w.baza.get(nip), k = w.klienci.get(nip);
  if (st === "?") return null;   // unreadable: the rule is skipped
  return { znany: !!k || st != null, status: st ?? null, email: !!(k && okMail(k.email)) };
}
async function wzory(nip: string): Promise<Wzor[] | null> {
  if (!/^\d{10}$/.test(nip)) return null;
  return await dbJson<Wzor[]>(`klient_wzory?select=typ,rodzaj,nazwa,slowa,domyslny,status,stawka&nip=eq.${nip}&status=neq.archiwalny`).catch(() => null);
}
// other submissions of the same person: PESEL or the identity document number (only these keys are read)
async function inne(p: Any): Promise<Inny[]> {
  const pesel = cyfry(p?.p_pesel), dowod = String(p?.p_dowod ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const war: string[] = [];
  if (pesel.length === 11) war.push(`payload->>p_pesel.eq.${pesel}`);
  if (dowod.length >= 5 && dowod.length <= 30) war.push(`payload->>p_dowod.ilike.${dowod}`);   // the same number in any letter case
  if (!war.length) return [];
  const r = await dbJson<Any[]>(`zatrudnienie_zgloszenia?select=id,status,z_nip:payload->>z_nip,pesel:payload->>p_pesel,dowod:payload->>p_dowod&or=(${war.join(",")})&status=neq.archiwum&limit=50`).catch(() => []);
  return (r ?? []).map((x) => ({ id: x.id, status: x.status, z_nip: cyfry(x.z_nip), pesel: cyfry(x.pesel), dowod: String(x.dowod ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "") }));
}

type Zapisany = { id: number; rodzaj: string; odcisk: string };
async function ostatni(id: string, rodzaj: string): Promise<Zapisany | null> {
  const r = await dbJson<Zapisany[]>(`autokontrola_wyniki?select=id,rodzaj,odcisk&zgloszenie_id=eq.${id}&rodzaj=eq.${rodzaj}&order=id.desc&limit=1`);
  return r[0] ?? null;
}
async function zapisz(id: string, rodzaj: "biezacy" | "oryginal", w: Wynik, status: string | null, zrodlo: string | null): Promise<void> {
  const o = odcisk(w), last = await ostatni(id, rodzaj);
  if (last && last.odcisk === o) return;
  await dbJson("autokontrola_wyniki", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
    zgloszenie_id: id, rodzaj, status_zgl: status, zrodlo, odcisk: o, wersja_regul: w.wersja, werdykt: w.werdykt, problemy: w.problemy,
    bledow: w.problemy.filter((x) => x.waga === "blad" || x.waga === "blokada").length,
  }) });
}

/** One submission: the current verdict, the verdict on its original data (once per rules version) and the comparison. */
export async function przelicz(id: string, w: Wspolne, teraz = new Date()): Promise<Wynik | null> {
  const [z] = await dbJson<Zgl[]>(`zatrudnienie_zgloszenia?select=id,status,created_at,payload&id=eq.${id}`);
  if (!z) return null;   // deleted meanwhile: its results went with it (on delete cascade)
  const [o] = await dbJson<Any[]>(`zatrudnienie_oryginaly?select=stan,payload,status,zrodlo,zapisano_at&zgloszenie_id=eq.${id}`);
  const p = z.payload ?? {}, nip = cyfry((p as Any).z_nip);
  const kt: Kontekst = { teraz, stawki: w.stawki, klient: await klient(nip, w), blokada: /^\d{10}$/.test(nip) ? w.blokady.has(nip) : null,
    wzory: await wzory(nip), inne: await inne(p), zrodlo: o?.zrodlo ?? null };
  const biezacy = sprawdz(z, kt);
  await zapisz(id, "biezacy", biezacy, z.status ?? null, kt.zrodlo ?? null);

  // the original data as they came in, judged at the moment they came in (client state and duplicates as known now)
  let auto: Wynik | null = null;
  if (o?.stan === "oryginal" && o.payload) {
    const po = o.payload, npo = cyfry(po.z_nip);
    const ko: Kontekst = { ...kt, teraz: new Date(o.zapisano_at), klient: npo === nip ? kt.klient : await klient(npo, w),
      blokada: /^\d{10}$/.test(npo) ? w.blokady.has(npo) : null, wzory: npo === nip ? kt.wzory : await wzory(npo), inne: await inne(po) };
    auto = sprawdz({ id, status: o.status, created_at: z.created_at, payload: po }, ko);
    await zapisz(id, "oryginal", auto, o.status ?? null, o.zrodlo ?? null);
  }
  const zm = await dbJson<Zmiana[]>(`zatrudnienie_zmiany?select=id,at,rodzaj,klucz,przed,po,kto&zgloszenie_id=eq.${id}&order=id.asc&limit=5000`);
  const c = porownaj(auto, zm);   // the values of the log are compared here and dropped; only keys and codes are stored
  await dbJson("autokontrola_porownania?on_conflict=zgloszenie_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({
    zgloszenie_id: id, wersja_regul: WERSJA_REGUL, ...c, przeliczono_at: teraz.toISOString() }) });
  return biezacy;
}

async function kolejka(): Promise<{ sprawdzono: number; bledy: number }> {
  const q = await dbJson<{ id: number; zgloszenie_id: string }[]>(`autokontrola_kolejka?select=id,zgloszenie_id&order=id.asc&limit=${PARTIA * 4}`);
  if (!q.length) return { sprawdzono: 0, bledy: 0 };
  const ids = [...new Set(q.map((x) => x.zgloszenie_id))].slice(0, PARTIA);
  const w = await wspolne();
  let bledy = 0;
  for (const id of ids) {
    try { await przelicz(id, w); } catch (e) { bledy++; console.error("autokontrola", String((e as Error)?.message ?? e).slice(0, 200)); }
  }
  // the processed entries only (later ones for the same submission wait for the next run)
  const maks = Math.max(...q.filter((x) => ids.includes(x.zgloszenie_id)).map((x) => x.id));
  await dbJson(`autokontrola_kolejka?id=lte.${maks}&zgloszenie_id=in.(${ids.join(",")})`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  return { sprawdzono: ids.length, bledy };
}
async function noc(): Promise<{ sprawdzono: number; bledy: number }> {
  const otw = await dbJson<{ id: string }[]>(`zatrudnienie_zgloszenia?select=id&status=in.(${OTWARTE.join(",")})&order=created_at.desc&limit=500`);
  const wt = await dbJson<{ zgloszenie_id: string }[]>("autokontrola_porownania?select=zgloszenie_id&wynik=eq.w_toku&limit=500");
  const ids = [...new Set(otw.map((x) => x.id).concat(wt.map((x) => x.zgloszenie_id)))];
  const w = await wspolne();
  let bledy = 0;
  for (const id of ids) {
    try { await przelicz(id, w); } catch (e) { bledy++; console.error("autokontrola noc", String((e as Error)?.message ?? e).slice(0, 200)); }
  }
  return { sprawdzono: ids.length, bledy };
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);
  let b: Any;
  try { b = await req.json(); } catch { return json({ error: "Nieprawidłowy JSON." }, 400, origin); }
  try {
    if (isCron(req)) {
      if (b?.action === "kolejka") return json(await kolejka(), 200, origin);
      if (b?.action === "noc") return json(await noc(), 200, origin);
      return json({ error: "Nieznana akcja." }, 400, origin);
    }
    const ja = await portalKadry(req);
    if (!ja) return json({ error: "Brak dostępu (portal, sekcja Kadry)." }, 403, origin);
    const klucz = kluczAkcji(AKCJE, b?.action, "kadry.zgloszenia");
    if (!mozna(ja, klucz)) return json(odmowa(klucz), 403, origin);
    if (b?.action !== "sprawdz") throw new Blad("Nieznana akcja.");
    const id = String(b.id ?? "");
    if (!UUID.test(id)) throw new Blad("Brak identyfikatora zgłoszenia.");
    const w = await przelicz(id, await wspolne());
    if (!w) throw new Blad("Nie znaleziono zgłoszenia.", 404);
    return json({ ok: true, werdykt: w.werdykt, problemy: w.problemy, wersja: w.wersja }, 200, origin);
  } catch (e) {
    if (e instanceof Blad) return json({ error: e.message }, e.status, origin);
    console.error("autokontrola", String((e as Error)?.message ?? e).slice(0, 300));
    return json({ error: "Wewnętrzny błąd serwera." }, 500, origin);
  }
});
