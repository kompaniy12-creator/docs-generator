// deno test -A supabase/functions/skany/handlers_test.ts
// The whole function against an in-memory database, storage, auth server and model: link -> upload -> scheduled
// intake -> HR decisions -> completeness -> digest. Nothing leaves the process; fictional people and firms only.
import { assert, assertEquals } from "jsr:@std/assert@1";

// deno-lint-ignore no-explicit-any
type Any = any;
Deno.env.set("SUPABASE_URL", "http://db.test");
Deno.env.set("SUPABASE_ANON_KEY", "anon");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
Deno.env.set("ANTHROPIC_API_KEY", "klucz-modelu-testowy");
Deno.env.set("CRON_KEY", "cron-testowy");

const NIP = "5260001246";
const T: Record<string, Any[]> = {
  akta_skany_linki: [], akta_skany: [], akta_skany_log: [], akta_dokumenty: [], akta_braki_stan: [], portal_zadania: [], portal_zadania_log: [], klienci_limity: [],
  akta_skany_koszty: [], akta_kompletnosc_hist: [], akta_podczesci: [], akta_przechowanie: [], akta_protokoly: [], klienci_ze_skanow: [], portal_firmy_cache: [], portal_gus_cache: [], klienci_rejestr: [], portal_klienci: [], klienci_zmiany: [],
  portal_ustawienia: [{ key: "akta_skany", value: { zadania: "off" } }],
  klienci_baza: [{ id: "k1", nip: NIP, nazwa: "TEST PORTALU Przykładowa Sp. z o.o.", kadrowy: "KT" }],
  zatrudnienie_zgloszenia: [
    { id: "00000000-0000-4000-8000-000000000001", worker_name: "Jan Testowy", status: "zatrudniony", payload: { z_nip: NIP, z_nazwa: "TEST PORTALU Przykładowa Sp. z o.o.", p_pesel: "90010112345", p_dataur: "1990-01-01", u_typ: "praca", p_obywatelstwo: "polskie" } },
    { id: "00000000-0000-4000-8000-000000000002", worker_name: "Anna Przykładowa", status: "zatrudniony", payload: { z_nip: NIP, z_nazwa: "TEST PORTALU Przykładowa Sp. z o.o.", u_typ: "zlecenie", p_obywatelstwo: "polskie" } },
  ],
  akta_wymagania: [
    { kod: "umowa_o_prace", nazwa: "Umowa o pracę", czesc: "B", umowa: ["praca"], cudzoziemiec: false, po_ustaniu: false, poziom: "wymagany", typy: ["umowa_o_prace"], waznosc: false, termin_pole: null, wiedza_id: "akta-umowa", uwaga: null, kolejnosc: 20 },
    { kod: "orzeczenie", nazwa: "Orzeczenie lekarskie", czesc: "A", umowa: ["praca"], cudzoziemiec: false, po_ustaniu: false, poziom: "wymagany", typy: ["orzeczenie_lekarskie"], waznosc: true, termin_pole: "p_badania_do", wiedza_id: null, uwaga: null, kolejnosc: 40 },
  ],
  portal_wiedza: [],
};
const PLIKI = new Map<string, { bytes: Uint8Array; mime: string }>(); // "<bucket>/<path>"
const LIMITY: Record<string, number> = {};
const USERS: Record<string, Any> = {
  szef: { email: "szef@example.test", app_metadata: { portal: true, portal_admin: true } },
  kadrowa: { email: "kadrowa@example.test", app_metadata: { portal: true, portal_sections: ["kadry"] } },
  bezskanow: { email: "b@example.test", app_metadata: { portal: true, portal_sections: ["kadry"], portal_wylaczone: ["kadry.akta.skany"] } },
  bezedycji: { email: "be@example.test", app_metadata: { portal: true, portal_sections: ["kadry"], portal_wylaczone: ["kadry.akta.edycja"] } },
  bezniszczenia: { email: "bn@example.test", app_metadata: { portal: true, portal_sections: ["kadry"], portal_wylaczone: ["kadry.akta.niszczenie"] } },
  ksiegowa: { email: "ks@example.test", app_metadata: { portal: true, portal_sections: ["onboarding"] } },
};
let odczytow = 0, mfPytan = 0, BEZ_FUNKCJI = false, przedZapisem: (() => void) | null = null;
const RPC_ZMIAN: Any[] = [];
// the VAT register (MF) stand-in: the only register the tests have (no rejestr.io key, no CEIDG / DataPort key)
const MF: Record<string, Any> = {};
const naZewnatrz: string[] = [];
const J = (b: unknown, s = 200, h: Record<string, string> = {}) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...h } });

// one PostgREST condition against a row
function warunek(r: Any, k: string, v: string): boolean {
  if (k === "or") return v.slice(1, -1).split(",").some((c) => { const i = c.indexOf("."); return warunek(r, c.slice(0, i), c.slice(i + 1)); });
  // payload->>x: the text of a key inside a JSON column (null when missing)
  const jp = /^(\w+)->>(\w+)$/.exec(k), x = jp ? (r[jp[1]]?.[jp[2]] == null ? null : String(r[jp[1]][jp[2]])) : r[k];
  const neg = v.startsWith("not."), w = neg ? v.slice(4) : v, i = w.indexOf("."), op = w.slice(0, i), arg = w.slice(i + 1);
  const ok = op === "eq" ? String(x) === arg : op === "neq" ? String(x) !== arg : op === "lt" ? x != null && (typeof x === "number" ? x < Number(arg) : String(x) < arg) : op === "gte" ? x != null && String(x) >= arg
    : op === "gt" ? x != null && (typeof x === "number" ? x > Number(arg) : String(x) > arg) : op === "like" ? x != null && new RegExp("^" + arg.split("*").map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$").test(String(x)) : op === "is" ? (arg === "null" ? x == null : String(x) === arg)
    : op === "in" ? arg.slice(1, -1).split(",").map((s) => s.replace(/^"|"$/g, "")).includes(String(x)) : (() => { throw new Error("nieznany operator: " + k + "=" + v); })();
  return neg ? !ok : ok;
}
// `select`: payload->>x becomes x; a plain column list is honoured (so a test sees exactly what the function asked for)
const splaszcz = (r: Any, select: string | null) => !select || select === "*" ? r
  : Object.fromEntries(select.split(",").map((k) => { const m = /^(\w+)->>(\w+)$/.exec(k); return m ? [m[2], r[m[1]]?.[m[2]] ?? null] : [k, r[k] ?? null]; }));
globalThis.fetch = (async (input: Any, init: Any = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url), h = new Headers(init.headers ?? {}), metoda = String(init.method ?? "GET").toUpperCase();
  if (url.host === "api.anthropic.com") {
    // the "model": the scan's own bytes say what it reads (a JSON document after the PDF marker)
    odczytow++;
    const b = JSON.parse(init.body), data = new TextDecoder().decode(Uint8Array.from(atob(b.messages[0].content[0].source.data), (c) => c.charCodeAt(0)));
    return J({ content: [{ type: "text", text: data.slice(data.indexOf("{")) }], usage: { input_tokens: 6000, output_tokens: 400 } });
  }
  if (url.host === "wl-api.mf.gov.pl") {
    mfPytan++;
    const nip = url.pathname.split("/").pop()!;
    return J({ result: { subject: MF[nip] ?? null, requestId: "t" } });
  }
  if (url.host !== "db.test") { naZewnatrz.push(url.host); throw new Error("nieoczekiwane żądanie: " + url.host); }
  const auth = (h.get("Authorization") ?? "").replace("Bearer ", "");
  if (url.pathname === "/auth/v1/user") return USERS[auth] ? J(USERS[auth]) : J({}, 401);
  assertEquals(auth, "service", url.pathname);
  if (url.pathname.startsWith("/storage/v1/object/")) {
    const p = decodeURIComponent(url.pathname.slice("/storage/v1/object/".length));
    if (p === "copy") { const b = JSON.parse(init.body), src = PLIKI.get(b.bucketId + "/" + b.sourceKey); if (!src) return J({}, 404); PLIKI.set(b.destinationBucket + "/" + b.destinationKey, src); return J({ Key: "x" }); }
    // a folder of a bucket: the objects under the prefix, names relative to it
    if (p.startsWith("list/")) { const b = JSON.parse(init.body), k = p.slice(5) + "/" + b.prefix; return J([...PLIKI.keys()].filter((x) => x.startsWith(k)).map((x) => ({ id: "o-" + x, name: x.slice(k.length) }))); }
    if (p.startsWith("upload/sign/")) return J({ url: "/object/upload/sign/" + p.slice(12) + "?token=jednorazowy" });
    // several files in one request (the explorer): [{ path, signedURL, error }]
    if (/^sign\/[\w-]+$/.test(p)) { const b = JSON.parse(init.body), k = p.slice(5); return J(b.paths.map((x: string) => PLIKI.has(k + "/" + x) ? { path: x, signedURL: "/object/sign/" + k + "/" + x + "?token=t" + b.expiresIn, error: null } : { path: x, signedURL: null, error: "Not found" })); }
    if (p.startsWith("sign/")) return PLIKI.has(p.slice(5)) ? J({ signedURL: "/object/sign/" + p.slice(5) + "?token=podglad" }) : J({}, 404);
    const f = PLIKI.get(p);
    if (metoda === "POST") { PLIKI.set(p, { bytes: new Uint8Array(init.body), mime: h.get("Content-Type") ?? "" }); return J({ Key: p }); }
    if (!f) return J({}, 404);
    if (metoda === "DELETE") { PLIKI.delete(p); return J({}); }
    return new Response(metoda === "HEAD" ? null : f.bytes as BodyInit, { headers: { "content-length": String(f.bytes.length) } });
  }
  const nazwa = url.pathname.slice("/rest/v1/".length);
  if (nazwa.startsWith("rpc/")) {
    const b = JSON.parse(init.body);
    if (nazwa === "rpc/klienci_limit") { LIMITY[b.p_klucz] = (LIMITY[b.p_klucz] ?? 0) + 1; return J(LIMITY[b.p_klucz] <= b.p_max); }
    if (nazwa === "rpc/akta_skany_link_uzyty") { const l = T.akta_skany_linki.find((x) => x.id === b.p_id); l.n_plikow++; l.n_bajtow += b.p_bajty; l.last_used_at = new Date().toISOString(); return J(null); }
    if (nazwa === "rpc/portal_pracownik_po_aliasie") return J(b.p_alias === "KT" ? "kadrowa@example.test" : "");
    if (nazwa === "rpc/portal_pracownik_domyslny") return J("");
    if (nazwa === "rpc/klienci_zapisz") {
      // as the SQL function: one client per id, the history row with who added it
      if (T.portal_klienci.some((x) => x.id === b.p_nowe_id) || T.klienci_baza.some((x) => x.id === b.p_nowe_id)) return J({ message: "klient_istnieje" }, 400);
      T.portal_klienci.push({ id: b.p_nowe_id, nip: b.p_dane.nip, dane: b.p_dane });
      T.klienci_baza.push({ id: b.p_nowe_id, nip: b.p_dane.nip, nazwa: b.p_dane.nazwa, forma: b.p_dane.forma, adres: b.p_dane.adres, miasto: b.p_dane.miasto, opiekun: null, kadrowy: null, status: "obslugiwany" });
      T.klienci_zmiany.push({ klient: b.p_nowe_id, kto: b.p_kto, akcja: "dodanie", zmiany: b.p_zmiany });
      return J(b.p_nowe_id);
    }
    if (nazwa === "rpc/zatrudnienie_payload_zmien") {
      // as the SQL function (migration zatrudnienie_payload_zmien.sql); BEZ_FUNKCJI: the migration is not applied yet
      if (BEZ_FUNKCJI) return J({ code: "PGRST202", message: "Could not find the function" }, 404);
      RPC_ZMIAN.push(b);
      przedZapisem?.(); przedZapisem = null;
      const w = T.zatrudnienie_zgloszenia.find((x) => x.id === b.p_id);
      if (!w) return J({ ok: false, powod: "brak" });
      const v = (x: unknown) => JSON.stringify(x ?? null), konflikt: Any = {};
      for (const [k, x] of Object.entries(b.p_oczekiwane ?? {})) if (v(w.payload[k]) !== v(x)) konflikt[k] = w.payload[k] ?? null;
      if (Object.keys(konflikt).length) return J({ ok: false, powod: "konflikt", konflikt });
      for (const [k, x] of Object.entries(b.p_zmiany)) { if (x === null) delete w.payload[k]; else w.payload[k] = x; }
      return J({ ok: true, id: w.id, payload: w.payload });
    }
    throw new Error("nieznane rpc " + nazwa);
  }
  const tab = T[nazwa]; if (!tab) throw new Error("nieznana tabela " + nazwa);
  const filtry = [...url.searchParams].filter(([k]) => !["select", "order", "limit", "on_conflict"].includes(k));
  const pasuje = (r: Any) => filtry.every(([k, v]) => warunek(r, k, v));
  if (metoda === "GET") {
    let l = tab.filter(pasuje);
    const ord = url.searchParams.get("order"), lim = url.searchParams.get("limit");
    // order and limit only where a test relies on them (the sub-parts' numbers); elsewhere the old stand-in is kept
    if (nazwa !== "akta_podczesci") { const w = l.map((r) => splaszcz(r, url.searchParams.get("select"))); return J(w, 200, { "Content-Range": `0-0/${w.length}` }); }
    if (ord) { const [k, kier] = ord.split(",")[0].split("."); l = [...l].sort((a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * (kier === "desc" ? -1 : 1)); }
    if (lim) l = l.slice(0, Number(lim));
    const w = l.map((r) => splaszcz(r, url.searchParams.get("select"))); return J(w, 200, { "Content-Range": `0-0/${w.length}` });
  }
  if (metoda === "POST") {
    const klucz = url.searchParams.get("on_conflict") ?? (nazwa === "portal_ustawienia" ? "key" : null), nowe: Any[] = [];
    for (const r of [JSON.parse(init.body)].flat()) {
      const stary = klucz ? tab.find((x) => x[klucz] === r[klucz]) : null;
      if (stary) { if ((h.get("Prefer") ?? "").includes("merge-duplicates")) Object.assign(stary, r); continue; }
      if (nazwa === "akta_podczesci" && tab.some((x) => x.worker_id === r.worker_id && x.czesc === r.czesc && x.nr === r.nr)) return J({ code: "23505" }, 409);
      if (nazwa === "akta_protokoly" && tab.some((x) => x.nr === r.nr)) return J({ code: "23505" }, 409);
      const w = { ...(nazwa === "akta_podczesci" ? { id: crypto.randomUUID(), postepowanie: false, kara_id: null, usun_od: null, zadanie_at: null, created_at: new Date().toISOString() } : {}), ...(nazwa === "akta_skany" ? { status: "wysylanie", proby: 0, created_at: new Date().toISOString() } : {}), ...(nazwa === "akta_dokumenty" ? { created_at: new Date().toISOString() } : {}), ...(nazwa === "akta_skany_log" || nazwa === "akta_skany_koszty" ? { at: new Date().toISOString() } : {}), ...(nazwa === "akta_skany_linki" ? { id: crypto.randomUUID(), n_plikow: 0, n_bajtow: 0, revoked_at: null, created_at: new Date().toISOString() } : {}), ...(nazwa === "portal_zadania_log" ? { id: tab.length + 1 } : {}), ...(nazwa === "portal_zadania" ? { status: "nowe" } : {}), ...(nazwa === "akta_protokoly" ? { id: crypto.randomUUID(), created_at: new Date().toISOString() } : {}), ...r };
      tab.push(w); nowe.push(w);
    }
    return J(nowe, 201);
  }
  const trafione = tab.filter(pasuje);
  if (metoda === "PATCH") { const b = JSON.parse(init.body); for (const r of trafione) Object.assign(r, b); return J(trafione); }
  if (metoda === "DELETE") { T[nazwa] = tab.filter((r) => !trafione.includes(r)); return J([]); }
  throw new Error(metoda + " " + nazwa);
}) as typeof fetch;

let handler: (r: Request) => Response | Promise<Response> = () => new Response();
(Deno as Any).serve = (h: Any) => { handler = h; return {}; };
await import("./index.ts");
async function wolaj(body: Any, naglowki: Record<string, string> = {}): Promise<Any> {
  const r = await handler(new Request("http://f.test/skany", { method: "POST", headers: { "Content-Type": "application/json", ...naglowki }, body: JSON.stringify(body) }));
  return { http: r.status, ...(await r.json()) };
}
const jako = (kto: string) => ({ Authorization: "Bearer " + kto }), CRON = { "x-cron-key": "cron-testowy" };
const sha = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))].map((x) => x.toString(16).padStart(2, "0")).join("");
// a "scan": the PDF marker and, after it, what the model stand-in will read from it
const skan = (odczyt: Any, sol = "") => new TextEncoder().encode("%PDF-1.4 " + sol + JSON.stringify(odczyt));
const ODCZYT = (o: Any = {}) => ({
  analiza: "", pracownik: { imie: "Jan", nazwisko: "Testowy", pesel: "90010112345", data_urodzenia: "1990-01-01" }, pracodawca: { nazwa: "TEST PORTALU Przykładowa Sp. z o.o.", nip: NIP },
  dokumenty: [{ strony: "1", rodzaj: "Umowa o pracę", typ: "umowa_o_prace", czesc: "B", data: "2026-01-02", wazny_do: "", osoba: "" }], rodzaj: "Umowa o pracę", czesc: "B", data: "2026-01-02", strony: 1, pewnosc: "wysoka", czytelny: "tak", wiele_osob: false, uwagi: "", ...o,
});
let TOKEN = "";
// what the public page does for one file: announce, put the bytes where the signed address points, confirm
async function wgraj(nazwa: string, bytes: Uint8Array, extra: Any = {}): Promise<Any> {
  const s = await wolaj({ action: "start", nazwa, rozmiar: bytes.length, mime: "application/pdf", sha256: await sha(bytes), partia: crypto.randomUUID(), ...extra }, { "x-skany-token": TOKEN });
  if (s.http !== 200 || s.duplikat) return s;
  const m = /\/object\/upload\/sign\/(.+)\?token=/.exec(s.url)!;
  PLIKI.set(decodeURIComponent(m[1]), { bytes, mime: "application/pdf" });
  const g = await wolaj({ action: "gotowe", id: s.id }, { "x-skany-token": TOKEN });
  return { ...g, id: s.id };
}
const wiersz = (id: string) => T.akta_skany.find((x) => x.id === id);
const opts = { sanitizeOps: false, sanitizeResources: false };

Deno.test("dostęp: bez tokenu, obcy token, zwykłe konto, konto bez sekcji i z wyłączoną funkcją, harmonogram bez klucza", opts, async () => {
  assertEquals((await wolaj({ action: "sesja" })).http, 403);
  assertEquals([(await wolaj({ action: "sesja" }, { "x-skany-token": "A".repeat(43) })).kod], ["brak"]);
  for (const a of ["przetworz", "dzien", "zdrowie"]) assertEquals((await wolaj({ action: a })).http, 403, a);
  assertEquals((await wolaj({ action: "zdrowie" }, { "x-cron-key": "cron-testowx" })).http, 403);
  for (const a of ["stan", "kompletnosc", "linki", "podglad"]) { assertEquals((await wolaj({ action: a })).http, 403, a); assertEquals((await wolaj({ action: a }, jako("ksiegowa"))).http, 403, a); }
  // administrator-only actions are refused to an HR officer; the switched-off key refuses the inbox but not the completeness
  for (const a of ["linki", "link_nowy", "link_uniewaznij", "ustawienia", "zadania_podglad"]) assertEquals((await wolaj({ action: a, nazwa: "X Y" }, jako("kadrowa"))).http, 403, a);
  const o = await wolaj({ action: "stan" }, jako("bezskanow"));
  assertEquals([o.http, o.kod, o.klucz], [403, "wylaczone", "kadry.akta.skany"]);
  assertEquals((await wolaj({ action: "kompletnosc" }, jako("bezskanow"))).http, 200);
  // 20 wrong tokens from one address, then the address is slowed down
  for (let i = 0; i < 20; i++) await wolaj({ action: "sesja" }, { "x-skany-token": "B".repeat(43), "x-forwarded-for": "203.0.113.9" });
  assertEquals((await wolaj({ action: "sesja" }, { "x-skany-token": "B".repeat(43), "x-forwarded-for": "203.0.113.9" })).http, 429);
});

Deno.test("link: tworzy administrator, w bazie tylko skrót; sesja; plik niedozwolony, za duży, duplikat", opts, async () => {
  assertEquals((await wolaj({ action: "link_nowy", nazwa: "X" }, jako("szef"))).http, 400);
  const l = await wolaj({ action: "link_nowy", nazwa: "Osoba Testowa", dni: 30 }, jako("szef"));
  assertEquals(l.http, 200); TOKEN = l.token;
  assert(/^[A-Za-z0-9_-]{43}$/.test(TOKEN));
  const zapis = T.akta_skany_linki[0];
  assert(!JSON.stringify(T).includes(TOKEN), "token nie może być nigdzie zapisany");
  assertEquals([zapis.token_hash.length, zapis.created_by, zapis.nazwa], [64, "szef@example.test", "Osoba Testowa"]);
  const lista = await wolaj({ action: "linki" }, jako("szef"));
  assert(lista.linki.length === 1 && lista.linki[0].stan === "ok" && !("token_hash" in lista.linki[0]) && !JSON.stringify(lista).includes(TOKEN));
  const s = await wolaj({ action: "sesja" }, { "x-skany-token": TOKEN });
  assertEquals([s.http, s.nazwa, s.odbior], [200, "Osoba Testowa", true]);
  assertEquals(Object.keys(s).sort(), ["http", "max_plik", "nazwa", "odbior", "ok", "wazny_do"]); // nothing about earlier uploads
  const zly = (o: Any) => wolaj({ action: "start", nazwa: "a.pdf", rozmiar: 10, mime: "application/pdf", sha256: "a".repeat(64), ...o }, { "x-skany-token": TOKEN });
  assertEquals((await zly({ nazwa: "a.exe" })).kod, "rodzaj");
  assertEquals((await zly({ rozmiar: 25 * 1024 * 1024 })).kod, "rozmiar");
  assertEquals((await zly({ sha256: "x" })).kod, "sha256");
  assertEquals(T.akta_skany.length, 0);
  // the refusals are in the trail for the report: kind and size only, never the file name
  const odm = T.akta_skany_log.filter((x) => x.akcja === "odmowa");
  assertEquals(odm.map((x) => [x.kto, x.info.kod, x.link_id === zapis.id]), [["link", "rodzaj", true], ["link", "rozmiar", true], ["link", "sha256", true]]);
  assert(!JSON.stringify(odm).includes("a.exe"));
});

Deno.test("odbiór: pewny odczyt trafia do akt, niepewny do kolejki; ten sam plik drugi raz nie jest przyjmowany", opts, async () => {
  const pewny = skan(ODCZYT()), w = await wgraj("Umowa Żółć (1).pdf", pewny, { firma: "przykladowa", notatka: "segregator 1" });
  assertEquals(w.http, 200);
  assertEquals([wiersz(w.id).status, wiersz(w.id).path, wiersz(w.id).link_nazwa], ["nowy", w.id + "/Umowa_Zolc_1_.pdf", "Osoba Testowa"]);
  assertEquals((await wgraj("inna nazwa.pdf", pewny)).duplikat, true);
  // an upload that never arrived cannot be confirmed
  const pusty = await wolaj({ action: "start", nazwa: "b.pdf", rozmiar: 99, mime: "application/pdf", sha256: "b".repeat(64) }, { "x-skany-token": TOKEN });
  assertEquals((await wolaj({ action: "gotowe", id: pusty.id }, { "x-skany-token": TOKEN })).kod, "brak_pliku");
  // a file of another size than announced is thrown away
  const klamie = await wolaj({ action: "start", nazwa: "c.pdf", rozmiar: 5, mime: "application/pdf", sha256: "c".repeat(64) }, { "x-skany-token": TOKEN });
  PLIKI.set("akta-skany/" + klamie.id + "/c.pdf", { bytes: new Uint8Array(50), mime: "application/pdf" });
  assertEquals((await wolaj({ action: "gotowe", id: klamie.id }, { "x-skany-token": TOKEN })).kod, "rozmiar");
  assert(!wiersz(klamie.id) && !PLIKI.has("akta-skany/" + klamie.id + "/c.pdf"));
  const niepewny = await wgraj("orzeczenie.pdf", skan(ODCZYT({ pracownik: { imie: "Piotr", nazwisko: "Nowy-Testowy", pesel: "", data_urodzenia: "" }, dokumenty: [{ strony: "1", rodzaj: "Orzeczenie lekarskie", typ: "orzeczenie_lekarskie", czesc: "A", data: "2026-01-01", wazny_do: "2028-01-01", osoba: "" }], rodzaj: "Orzeczenie lekarskie", czesc: "A" })));
  const dwie = await wgraj("teczka.pdf", skan(ODCZYT({ wiele_osob: true, pewnosc: "niska" })));
  const pusta = await wgraj("pusta.pdf", skan(ODCZYT({ czytelny: "nie", dokumenty: [] })));
  const falszywy = await wgraj("udaje.pdf", new TextEncoder().encode("MZ to nie jest PDF"));
  const run = await wolaj({ action: "przetworz" }, CRON);
  assertEquals(run.info, { wzietych: 5, przyjete: 1, kolejka: 4, bledy: 0, limit: false, wylaczone: false, klienci: 0, podzielone: 0, daty: 0, rozdzielone: 0 });
  // two people said, one person in the list of documents: nothing to cut automatically, HR sees why and the ranges
  assertEquals(wiersz(dwie.id).propozycja.podzial, { zakresy: "1", opis: "" });
  assert(wiersz(dwie.id).propozycja.powody.includes("Nie podzielono automatycznie: według odczytu wszystkie dokumenty należą do jednej osoby — sprawdź zakresy i podziel ręcznie."));
  // every reading is in the ledger, with its cost at the price list (6000 in, 400 out at 5 / 25 USD per million)
  assertEquals(T.akta_skany_koszty.map((k) => [k.kto, k.powod, k.ok, k.usd]), Array(4).fill(["auto", "pierwszy", true, 0.04]));
  assertEquals(wiersz(w.id).stron, 1); // counted from the reading (the stand-in PDF has no page objects)
  assertEquals(odczytow, 4); // the fake PDF never reached the model
  // filed: same id, file moved from quarantine to akta-osobowe, row as the Akta page would write it
  const d = T.akta_dokumenty[0], path = w.id + "/Umowa_Zolc_1_.pdf";
  assertEquals([d.id, d.path, d.status, d.worker_id, d.worker_name, d.nip, d.czesc, d.rodzaj, d.data_dok, d.sprawdzil, d.uploaded_by], [w.id, path, "przypisany", "00000000-0000-4000-8000-000000000001", "Jan Testowy", NIP, "B", "Umowa o pracę", "2026-01-02", null, "skan: Osoba Testowa"]);
  assert(PLIKI.has("akta-osobowe/" + path) && !PLIKI.has("akta-skany/" + path));
  assertEquals([wiersz(w.id).status, wiersz(w.id).decyzja, wiersz(w.id).akta_id], ["przyjety", "auto", w.id]);
  assertEquals([wiersz(niepewny.id).status, wiersz(dwie.id).status, wiersz(pusta.id).status, wiersz(falszywy.id).status], ["do_przypisania", "do_podzialu", "nieczytelne", "do_przypisania"]);
  assertEquals(wiersz(niepewny.id).propozycja.nowy_pracownik.nazwisko, "Nowy-Testowy");
  assert(wiersz(falszywy.id).propozycja.powody[0].includes("nie odpowiada"));
  assert(T.akta_skany_log.some((x) => x.akcja === "przyjeto" && x.kto === "auto" && x.skan_id === w.id));
  assertEquals(T.akta_skany_linki[0].n_plikow, 5);
  // nothing left to do: the next run costs nothing
  assertEquals((await wolaj({ action: "przetworz" }, CRON)).info.wzietych, 0);
  assertEquals(odczytow, 4);
});

Deno.test("kadrowa: podgląd, przyjęcie z poprawką, odrzucenie z powodem, przywrócenie, ponowny odczyt; skan raz rozpatrzony jest zamknięty", opts, async () => {
  const k = jako("kadrowa"), s = T.akta_skany.find((x) => x.nazwa === "orzeczenie.pdf"), pusta = T.akta_skany.find((x) => x.nazwa === "pusta.pdf");
  const p = await wolaj({ action: "podglad", id: s.id }, k);
  assert(p.http === 200 && p.url.includes("/object/sign/akta-skany/" + s.id));
  assertEquals((await wolaj({ action: "przyjmij", id: s.id, worker_id: "zly", czesc: "A" }, k)).http, 400);
  assertEquals((await wolaj({ action: "przyjmij", id: s.id, worker_id: "00000000-0000-4000-8000-000000000009", czesc: "A" }, k)).http, 404);
  const ok = await wolaj({ action: "przyjmij", id: s.id, worker_id: "00000000-0000-4000-8000-000000000001", czesc: "A", rodzaj: "Orzeczenie lekarskie", data_dok: "2026-01-01" }, k);
  assertEquals(ok.http, 200);
  const d = T.akta_dokumenty.find((x) => x.id === s.id);
  assertEquals([d.worker_name, d.czesc, d.sprawdzil, d.spis[0].wazny_do, s.status, s.decyzja, s.decyzja_przez], ["Jan Testowy", "A", "kadrowa@example.test", "2028-01-01", "przyjety", "osoba", "kadrowa@example.test"]);
  // filed by HR: the medical certificate's date goes into the empty field of the Rejestr, traceable in the trail
  const jan = T.zatrudnienie_zgloszenia[0];
  assertEquals([ok.rejestr, jan.payload.p_badania_do, jan.payload.u_typ], [[{ pole: "p_badania_do", data: "2028-01-01", bylo: null }], "2028-01-01", "praca"]);
  const wd = T.akta_skany_log.find((x) => x.akcja === "data_do_rejestru_auto");
  assertEquals([wd.kto, wd.skan_id, wd.info.worker_id, wd.info.pole, wd.info.bylo, wd.info.nowa, wd.info.przyczyna, wd.info.przyjal, wd.info.dokument_id], ["system", s.id, jan.id, "p_badania_do", null, "2028-01-01", "przyjecie", "kadrowa@example.test", s.id]);
  assertEquals(s.propozycja.rejestr, [{ pole: "p_badania_do", data: "2028-01-01", bylo: null }]);
  assertEquals((await wolaj({ action: "przyjmij", id: s.id, worker_id: "00000000-0000-4000-8000-000000000001", czesc: "A" }, k)).kod, "zamkniety");
  assertEquals((await wolaj({ action: "odrzuc", id: pusta.id, powod: "" }, k)).http, 400);
  assertEquals((await wolaj({ action: "odrzuc", id: pusta.id, powod: "pusta strona" }, k)).http, 200);
  assertEquals([pusta.status, pusta.powod, PLIKI.has("akta-skany/" + pusta.path)], ["odrzucony", "pusta strona", true]); // the file stays until the retention period ends
  assertEquals((await wolaj({ action: "odrzuc", id: pusta.id, powod: "jeszcze raz" }, k)).kod, "zamkniety");
  assertEquals((await wolaj({ action: "przywroc", id: pusta.id }, k)).http, 200);
  assertEquals(pusta.status, "do_przypisania");
  assertEquals((await wolaj({ action: "ponow", id: pusta.id }, k)).http, 200);
  assertEquals([pusta.status, pusta.proby], ["nowy", 0]);
  await wolaj({ action: "odrzuc", id: (await (async () => { await wolaj({ action: "przetworz" }, CRON); return pusta; })()).id, powod: "pusta strona" }, k);
  for (const a of ["przyjeto", "odrzucono", "przywrocono", "ponowny_odczyt"]) assert(T.akta_skany_log.some((x) => x.akcja === a && x.kto === "kadrowa@example.test"), a);
});

Deno.test("podział PDF: części wracają do odczytu, oryginał zostaje zamknięty", opts, async () => {
  const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
  const pdf = await PDFDocument.create(); for (let i = 0; i < 3; i++) pdf.addPage([200, 200]);
  const bytes: Uint8Array = await pdf.save(), s = T.akta_skany.find((x) => x.nazwa === "teczka.pdf"), k = jako("kadrowa");
  PLIKI.set("akta-skany/" + s.path, { bytes, mime: "application/pdf" });
  assertEquals((await wolaj({ action: "podziel", id: s.id, zakresy: "1-2, 2-3" }, k)).http, 400);
  assertEquals((await wolaj({ action: "podziel", id: s.id, zakresy: "1, 2-9" }, k)).http, 400);
  const r = await wolaj({ action: "podziel", id: s.id, zakresy: "1-2, 3" }, k);
  assertEquals([r.http, r.czesci, s.status], [200, 2, "podzielony"]);
  const dzieci = T.akta_skany.filter((x) => x.rodzic === s.id);
  assertEquals(dzieci.map((x) => [x.nazwa, x.status, x.link_nazwa]), [["teczka_s1-2.pdf", "nowy", "Osoba Testowa"], ["teczka_s3.pdf", "nowy", "Osoba Testowa"]]);
  for (const [i, n] of [[0, 2], [1, 1]]) assertEquals((await PDFDocument.load(PLIKI.get("akta-skany/" + dzieci[i].path)!.bytes)).getPageCount(), n);
  // the parts are real PDFs without a reading inside: the stand-in model cannot answer, they go back to wait
  for (const d of dzieci) d.status = "odrzucony";
});

Deno.test("kompletność i zadania o brakach: podgląd nic nie zapisuje, włączone — jedno zadanie na firmę, drugi przebieg nic nie dodaje", opts, async () => {
  const lista = await wolaj({ action: "kompletnosc" }, jako("kadrowa"));
  assertEquals(lista.firmy, [{ nip: NIP, firma: "TEST PORTALU Przykładowa Sp. z o.o.", osob: 2, dokumentow: 2, osob_bez_skanow: 1, brakow: 0, niewaznych: 0 }]);
  const karta = await wolaj({ action: "kompletnosc", nip: NIP }, jako("kadrowa"));
  assertEquals(karta.osoby.map((o: Any) => [o.osoba, o.dokumentow, o.brakow, o.pozycje.map((p: Any) => p.kod + ":" + p.stan).join(",")]), [["Anna Przykładowa", 0, 0, ""], ["Jan Testowy", 2, 0, "umowa_o_prace:jest,orzeczenie:jest"]]);
  const jan = karta.osoby[1].pozycje[1];
  // the date was written when the scan was filed: the Rejestr agrees with the scan, no button is needed
  assertEquals([jan.wazny_do, jan.ze_skanu, jan.w_rejestrze, jan.pole, jan.rozni_sie], ["2028-01-01", "2028-01-01", "2028-01-01", "p_badania_do", false]);
  const podglad = await wolaj({ action: "zadania_podglad" }, jako("szef"));
  assertEquals(podglad.zadania.length, 1);
  const z = podglad.zadania[0];
  assertEquals([z.assignee, z.tytul, z.link], ["kadrowa@example.test", "Braki w aktach osobowych — TEST PORTALU Przykładowa Sp. z o.o. (1)", "akta.html"]);
  assert(z.opis.includes("Anna Przykładowa: brak jakichkolwiek skanów akt") && !z.tytul.includes("Anna"));
  assertEquals([T.portal_zadania.length, T.akta_braki_stan.length], [0, 0]);
  // switched off: the scheduled run creates nothing either
  assertEquals((await wolaj({ action: "dzien" }, CRON)).info.zadania, 0);
  assertEquals(T.portal_zadania.length, 0);
  assertEquals((await wolaj({ action: "ustawienia", zapisz: { zadania: "on", retencja_dni: 9999 } }, jako("szef"))).ustawienia.retencja_dni, 365);
  assertEquals((await wolaj({ action: "dzien" }, CRON)).info.zadania, 1);
  assertEquals(T.portal_zadania.map((x) => [x.assignee, x.created_by, x.zrodlo, x.pilne, /^akta_braki:\d{10}:\d{4}-\d\d-\d\d$/.test(x.klucz)]), [["kadrowa@example.test", "system", "reczne", false, true]]);
  assertEquals((await wolaj({ action: "dzien" }, CRON)).info.zadania, 0); // the gap is known now
  assertEquals(T.portal_zadania.length, 1);
});

Deno.test("retencja: plik odrzuconego skanu znika po okresie przechowywania, wiersz i ślad zostają; przyjęte i czekające nie są ruszane", opts, async () => {
  const odrz = T.akta_skany.find((x) => x.nazwa === "pusta.pdf"), czeka = T.akta_skany.find((x) => x.nazwa === "udaje.pdf");
  assertEquals(odrz.status, "odrzucony");
  const przed = PLIKI.size;
  await wolaj({ action: "dzien" }, CRON);
  assertEquals(PLIKI.size, przed); // rejected today: stays
  odrz.decyzja_at = new Date(Date.now() - 400 * 86400000).toISOString();
  czeka.created_at = new Date(Date.now() - 400 * 86400000).toISOString();
  const r = await wolaj({ action: "dzien" }, CRON);
  assertEquals(r.info.usunietych_plikow, 1);
  assert(!PLIKI.has("akta-skany/" + odrz.path) && !!odrz.plik_usuniety_at && T.akta_skany.includes(odrz));
  assert(PLIKI.has("akta-skany/" + czeka.path) && czeka.status === "do_przypisania");
  assertEquals([...PLIKI.keys()].filter((k) => k.startsWith("akta-osobowe/")).length, 2);
  assertEquals((await wolaj({ action: "podglad", id: odrz.id }, jako("kadrowa"))).http, 410);
  // the watchdog hears about a scan waiting for more than 3 days
  assertEquals((await wolaj({ action: "zdrowie" }, CRON)).problems.length, 1);
});

Deno.test("limit dzienny odczytów, wstrzymany odbiór, unieważniony i wygasły link", opts, async () => {
  await wolaj({ action: "ustawienia", zapisz: { ai_dzien: 0 } }, jako("szef"));
  const w = await wgraj("limit.pdf", skan(ODCZYT(), "limit "));
  const przed = odczytow, run = await wolaj({ action: "przetworz" }, CRON);
  assertEquals([run.info.limit, run.info.wzietych, odczytow, wiersz(w.id).status, wiersz(w.id).proby], [true, 0, przed, "nowy", 0]);
  await wolaj({ action: "ustawienia", zapisz: { ai_dzien: 300, odbior: "off" } }, jako("szef"));
  assertEquals((await wolaj({ action: "przetworz" }, CRON)).info.wylaczone, true);
  assertEquals((await wolaj({ action: "start", nazwa: "x.pdf", rozmiar: 5, mime: "application/pdf", sha256: "d".repeat(64) }, { "x-skany-token": TOKEN })).http, 503);
  await wolaj({ action: "ustawienia", zapisz: { odbior: "on", link_dzien: 1 } }, jako("szef"));
  assertEquals((await wolaj({ action: "start", nazwa: "x.pdf", rozmiar: 5, mime: "application/pdf", sha256: "d".repeat(64) }, { "x-skany-token": TOKEN })).kod, "limit");
  // a new link replaces the old one; the old token stops working at once
  const stary = TOKEN, nowy = await wolaj({ action: "link_nowy", nazwa: "Osoba Testowa", zastap: T.akta_skany_linki[0].id }, jako("szef"));
  assertEquals((await wolaj({ action: "sesja" }, { "x-skany-token": stary })).kod, "uniewazniony");
  assertEquals((await wolaj({ action: "sesja" }, { "x-skany-token": nowy.token })).http, 200);
  assertEquals((await wolaj({ action: "link_uniewaznij", id: nowy.id }, jako("szef"))).zmieniono, 1);
  assertEquals((await wolaj({ action: "start", nazwa: "y.pdf", rozmiar: 5, mime: "application/pdf", sha256: "e".repeat(64) }, { "x-skany-token": nowy.token })).kod, "uniewazniony");
  const trzeci = await wolaj({ action: "link_nowy", nazwa: "Osoba Testowa", dni: 1 }, jako("szef"));
  T.akta_skany_linki.find((x) => x.id === trzeci.id).expires_at = new Date(Date.now() - 1000).toISOString();
  assertEquals((await wolaj({ action: "sesja" }, { "x-skany-token": trzeci.token })).kod, "wygasl");
  assertEquals(naZewnatrz, []);
});

// ---------------------------------------------------------------- clients added from scans, the report
Deno.test("pracodawca spoza bazy: poprawny NIP z dokumentu -> klient z rejestru; zły NIP, sama podpowiedź, brak w rejestrze, limit dzienny", opts, async () => {
  await wolaj({ action: "ustawienia", zapisz: { link_dzien: 400, klienci_dzien: 3 } }, jako("szef"));
  TOKEN = (await wolaj({ action: "link_nowy", nazwa: "Druga Osoba Testowa", dni: 5 }, jako("szef"))).token;
  MF["1234567802"] = { name: "PRZYKŁADOWA FIRMA TESTOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ", nip: "1234567802", regon: "000000000", workingAddress: "UL. TESTOWA 1, 00-001 WARSZAWA", statusVat: "Czynny" };
  MF["4444444409"] = { name: "Usługi Testowe Jan Fikcyjny", nip: "4444444409", workingAddress: "UL. PRÓBNA 2, 00-002 KRAKÓW" };
  MF["6666666608"] = { name: "Trzecia Firma Testowa", nip: "6666666608", workingAddress: "UL. INNA 3, 00-003 GDAŃSK" };
  const firma = (nip: string, nazwa = "Firma z dokumentu") => ({ pracownik: { imie: "Ola", nazwisko: "Fikcyjna", pesel: "", data_urodzenia: "" }, pracodawca: { nazwa, nip, krs: "" } });
  const nowa = await wgraj("a1.pdf", skan(ODCZYT(firma("1234567802")), "a1"));
  const zla = await wgraj("a2.pdf", skan(ODCZYT(firma("1234567803")), "a2"));
  const hint = await wgraj("a3.pdf", skan(ODCZYT(firma("", "")), "a3"), { firma: "Jakaś firma NIP 3333333304" });
  const brak = await wgraj("a4.pdf", skan(ODCZYT(firma("9876543204")), "a4"));
  const znowu = await wgraj("a5.pdf", skan(ODCZYT(firma("1234567802")), "a5"));
  const pytanPrzed = mfPytan;
  const run = await wolaj({ action: "przetworz" }, CRON);
  assertEquals([run.info.wzietych, run.info.klienci], [6, 1]); // + the scan held back by the limit in the previous test
  // created once, through the same RPC as "Dodaj klienta", marked as added from scans, with the register snapshot
  assertEquals(T.portal_klienci.map((x) => [x.id, x.dane.nazwa, x.dane.forma, x.dane.adres, x.dane.miasto, x.dane.opiekun, x.dane.kadrowy]), [["1234567802", "PRZYKŁADOWA FIRMA TESTOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ", "spółka z o.o.", "UL. TESTOWA 1, 00-001 WARSZAWA", "Warszawa", "", ""]]);
  assert(/^system: skany \(dodany automatycznie ze skanów \d{4}-\d\d-\d\d\)$/.test(T.klienci_zmiany[0].kto));
  assertEquals(T.klienci_rejestr.map((x) => [x.klient, x.zrodlo, x.regon]), [["1234567802", "mf", "000000000"]]);
  assertEquals(T.klienci_ze_skanow.map((x) => [x.nip, x.stan, x.rejestr ?? null, x.zrodlo_nip]), [["1234567802", "utworzony", "mf", "dokument"], ["9876543204", "nie_znaleziono", null, "dokument"]]);
  assert(T.akta_skany_log.some((x) => x.akcja === "klient_utworzony" && x.kto === "system" && x.info.nip === "1234567802"));
  // the scan goes on with the firm known: the person is not in the register, HR is offered the worker card
  assertEquals([wiersz(nowa.id).status, wiersz(nowa.id).propozycja.nip, wiersz(nowa.id).propozycja.nowy_pracownik?.nip], ["do_przypisania", "1234567802", "1234567802"]);
  assertEquals(wiersz(znowu.id).propozycja.nip, "1234567802"); // the second scan finds the client, nothing is added twice
  // a wrong checksum and a hint alone never add anything; the register is asked for the two valid NIPs only
  assertEquals(mfPytan - pytanPrzed, 2);
  assert(wiersz(zla.id).propozycja.powody.includes("Pracodawcy z dokumentu nie ma w bazie klientów."));
  assertEquals(wiersz(hint.id).propozycja.nip, null);
  assert(wiersz(brak.id).propozycja.powody.some((x: string) => x.startsWith("Pracodawca spoza bazy — nie znaleziono w rejestrze")));
  // the same unknown NIP again: the register is not asked a second time
  await wgraj("a6.pdf", skan(ODCZYT(firma("9876543204")), "a6"));
  await wolaj({ action: "przetworz" }, CRON);
  assertEquals(mfPytan - pytanPrzed, 2);
  // the day's cap (3) counts every register lookup (also the one that found nothing): the third passes, the fourth is refused
  const l1 = await wgraj("a7.pdf", skan(ODCZYT(firma("4444444409")), "a7")), l2 = await wgraj("a8.pdf", skan(ODCZYT(firma("6666666608")), "a8"));
  await wolaj({ action: "przetworz" }, CRON);
  assertEquals(T.klienci_baza.find((x) => x.id === "4444444409")?.forma, "JDG");
  assert(!T.klienci_baza.some((x) => x.id === "6666666608"));
  assertEquals(wiersz(l1.id).propozycja.nip, "4444444409");
  assert(wiersz(l2.id).propozycja.powody.some((x: string) => x.includes("dzienny limit automatycznego dodawania (3)")));
  // switched off: nothing is added
  await wolaj({ action: "ustawienia", zapisz: { klienci_auto: "off", klienci_dzien: 20 } }, jako("szef"));
  await wgraj("a9.pdf", skan(ODCZYT(firma("6666666608")), "a9"));
  await wolaj({ action: "przetworz" }, CRON);
  assert(!T.klienci_baza.some((x) => x.id === "6666666608"));
  await wolaj({ action: "ustawienia", zapisz: { klienci_auto: "on" } }, jako("szef"));
  // the list for HR and the administrator: added clients wait "do ustalenia" until settled
  const nowi = await wolaj({ action: "klienci_nowi" }, jako("kadrowa"));
  assertEquals(nowi.nowi.map((x: Any) => [x.nip, x.do_ustalenia]).sort(), [["1234567802", true], ["4444444409", true]]);
  assertEquals((await wolaj({ action: "klient_ustalony", nip: "1234567802" }, jako("kadrowa"))).http, 403);
  assertEquals((await wolaj({ action: "klient_ustalony", nip: "1234567802" }, jako("szef"))).zmieniono, 1);
  assertEquals((await wolaj({ action: "klienci_nowi" }, jako("kadrowa"))).nowi.find((x: Any) => x.nip === "1234567802").do_ustalenia, false);
  // dry run: what would be added, nothing saved
  const przed = T.portal_klienci.length, dry = await wolaj({ action: "klient_sprawdz", nip: "6666666608" }, jako("szef"));
  assertEquals([dry.dry, dry.stan, dry.dane.nazwa, T.portal_klienci.length], [true, "utworzony", "Trzecia Firma Testowa", przed]);
  assertEquals((await wolaj({ action: "klient_sprawdz", nip: "6666666608" }, jako("kadrowa"))).http, 403);
  assertEquals(naZewnatrz, []);
});

Deno.test("raport skanowania: tylko administrator; liczby bez danych pracowników; koszty, kadry, firmy", opts, async () => {
  assertEquals((await wolaj({ action: "raport" })).http, 403);
  assertEquals((await wolaj({ action: "raport" }, jako("kadrowa"))).http, 403);
  assertEquals((await wolaj({ action: "raport" }, jako("ksiegowa"))).http, 403);
  // HR notes a worker card made from a scan
  assertEquals((await wolaj({ action: "zdarzenie", typ: "karta_pracownika", id: T.akta_skany[0].id }, jako("kadrowa"))).http, 200);
  assertEquals((await wolaj({ action: "zdarzenie", typ: "cos" }, jako("kadrowa"))).http, 400);
  // a reason typed by HR never leaves the server, only its kind
  const odrzuc = T.akta_skany.find((x) => x.nazwa === "a2.pdf");
  assertEquals((await wolaj({ action: "odrzuc", id: odrzuc.id, powod: "Kowalski — to nie ta firma" }, jako("kadrowa"))).http, 200);
  const r = await wolaj({ action: "raport" }, jako("szef"));
  assertEquals(r.http, 200);
  const txt = JSON.stringify(r);
  for (const zakazane of ["Kowalski", "Jan Testowy", "Anna Przykładowa", "Nowy-Testowy", "90010112345", "Umowa_Zolc", "orzeczenie.pdf", "segregator", "Ola", "Fikcyjna"]) assert(!txt.includes(zakazane), zakazane);
  const os = r.osoby.find((o: Any) => o.osoba === "Osoba Testowa");
  // 5 files sent through the first link; the parts cut out of a PDF are outcomes, not uploads
  assertEquals([os.plikow, os.stron, os.odmowy, os.duplikatow_przy_wysylce, os.sesji, os.wyniki.w_aktach_kadry, os.wyniki.podzielone], [5, 5, { rodzaj: 1, rozmiar: 1, sha256: 1, limit: 1 }, 1, 1, 1, 1]);
  assertEquals(os.odrzucone_powody["pusta strona"], 1);
  assertEquals(os.wskazane_firmy, [{ nazwa: "przykladowa", plikow: 1 }]);
  // the reading after "Odczytaj ponownie" is put on the person who asked
  assert(r.koszty.wg_zlecajacych.some((k: Any) => k.kto === "kadrowa@example.test" && k.powod === "ponowny" && k.odczytow === 1));
  assertEquals(r.podsumowanie.odczytow, T.akta_skany_koszty.length);
  assertEquals(r.koszty.srednio_na_odczyt_usd, 0.04);
  const k = r.kadry.find((x: Any) => x.kto === "kadrowa@example.test");
  assertEquals([k.poprawione + k.przyjete_propozycja + k.przypisane_bez_propozycji, k.odrzucone, k.podzielone, k.przywrocone, k.ponowne_odczyty, k.karty_pracownika], [1, 3, 1, 1, 1, 1]);
  assert(k.mediana_czekania_h != null);
  assertEquals(r.klienci_auto.dodane, 2);
  assert(r.firmy.some((f: Any) => f.nip === NIP && f.otrzymane >= 1));
  // filters: one link, one firm
  const l = await wolaj({ action: "raport", link: T.akta_skany_linki.find((x) => x.nazwa === "Druga Osoba Testowa").id }, jako("szef"));
  assertEquals(l.osoby.map((o: Any) => o.osoba), ["Druga Osoba Testowa"]);
  const f = await wolaj({ action: "raport", nip: "1234567802" }, jako("szef"));
  assertEquals(f.podsumowanie.plikow, 2);
});

// ---------------------------------------------------------------- automatic split, dates into the Rejestr
// a real PDF of `stron` empty pages with what the model stand-in will read written after its end
async function pdfZOdczytem(stron: number, odczyt: Any, sol: string): Promise<Uint8Array> {
  const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
  const pdf = await PDFDocument.create();
  pdf.setTitle("test " + sol);
  for (let i = 0; i < stron; i++) pdf.addPage([200, 200]);
  const b: Uint8Array = await pdf.save({ useObjectStreams: false }), j = new TextEncoder().encode("\n%" + JSON.stringify(odczyt));
  assert(!new TextDecoder("latin1").decode(b).includes("{"), "the stand-in reads from the first brace");
  const out = new Uint8Array(b.length + j.length); out.set(b); out.set(j, b.length);
  return out;
}
const DOKUMENT = (strony: string, osoba = "", o: Any = {}) => ({ strony, rodzaj: "Umowa o pracę", typ: "umowa_o_prace", czesc: "B", data: "2026-01-02", wazny_do: "", osoba, ...o });

Deno.test("podział automatyczny: czysty odczyt -> części do odczytu (w limicie dziennym); niepewny i część podzielonego zostają dla kadr z podpowiedzią", opts, async () => {
  const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
  const czysty = await wgraj("teczka2.pdf", await pdfZOdczytem(3, ODCZYT({ wiele_osob: true, dokumenty: [DOKUMENT("1-2"), DOKUMENT("3", "Anna Przykładowa")] }), "czysty"));
  const niepewny = await wgraj("teczka3.pdf", await pdfZOdczytem(3, ODCZYT({ wiele_osob: true, pewnosc: "niska", dokumenty: [DOKUMENT("1-2"), DOKUMENT("3", "Anna Przykładowa")] }), "niepewny"));
  const odczytowPrzed = odczytow, run = await wolaj({ action: "przetworz" }, CRON);
  assertEquals([run.info.wzietych, run.info.podzielone, run.info.kolejka, odczytow - odczytowPrzed], [2, 1, 1, 2]);
  // the clean one: closed by the system, two parts waiting for their own reading, the trail says it was automatic
  const s = wiersz(czysty.id), dzieci = T.akta_skany.filter((x) => x.rodzic === s.id);
  assertEquals([s.status, s.decyzja, s.decyzja_przez, s.propozycja.podzial.zakresy], ["podzielony", "auto", "system", "1-2, 3"]);
  assertEquals(dzieci.map((x) => [x.nazwa, x.status, x.link_nazwa]), [["teczka2_s1-2.pdf", "nowy", "Druga Osoba Testowa"], ["teczka2_s3.pdf", "nowy", "Druga Osoba Testowa"]]);
  for (const [i, n] of [[0, 2], [1, 1]]) assertEquals((await PDFDocument.load(PLIKI.get("akta-skany/" + dzieci[i].path)!.bytes)).getPageCount(), n);
  const lg = T.akta_skany_log.find((x) => x.akcja === "podzielono" && x.skan_id === s.id);
  assertEquals([lg.kto, lg.info.auto, lg.info.zakresy, lg.info.czesci.length], ["system", true, [[1, 2], [3, 3]], 2]);
  // the uncertain one: left to HR, with the ranges the dialog offers and the reason
  const n = wiersz(niepewny.id);
  assertEquals([n.status, n.propozycja.podzial.zakresy, n.propozycja.podzial.opis], ["do_podzialu", "1-2, 3", "s. 1-2: Jan Testowy · s. 3: Anna Przykładowa"]);
  assert(n.propozycja.powody.includes("Nie podzielono automatycznie: odczyt jest niepewny — sprawdź zakresy i podziel ręcznie."));
  // the parts are read like any upload: within the day's cap of readings (exhausted -> they wait, nothing is read)
  await wolaj({ action: "ustawienia", zapisz: { ai_dzien: 0 } }, jako("szef"));
  const r2 = await wolaj({ action: "przetworz" }, CRON);
  assertEquals([r2.info.limit, odczytow - odczytowPrzed, dzieci.map((x) => x.status)], [true, 2, ["nowy", "nowy"]]);
  await wolaj({ action: "ustawienia", zapisz: { ai_dzien: 300 } }, jako("szef"));
  // a part that again reads as two people is never cut on its own
  dzieci[1].status = "odrzucony";
  PLIKI.set("akta-skany/" + dzieci[0].path, { bytes: await pdfZOdczytem(2, ODCZYT({ wiele_osob: true, dokumenty: [DOKUMENT("1"), DOKUMENT("2", "Anna Przykładowa")] }), "dziecko"), mime: "application/pdf" });
  await wolaj({ action: "przetworz" }, CRON);
  assertEquals([dzieci[0].status, dzieci[0].propozycja.podzial.zakresy, T.akta_skany.filter((x) => x.rodzic === dzieci[0].id).length], ["do_podzialu", "1, 2", 0]);
  assert(!dzieci[0].propozycja.powody.some((x: string) => x.startsWith("Nie podzielono automatycznie")));
  dzieci[0].status = "odrzucony";
  // switched off: a clean reading waits for HR, with the ranges offered
  await wolaj({ action: "ustawienia", zapisz: { podzial_auto: "off" } }, jako("szef"));
  const wyl = await wgraj("teczka4.pdf", await pdfZOdczytem(2, ODCZYT({ wiele_osob: true, dokumenty: [DOKUMENT("1"), DOKUMENT("2", "Anna Przykładowa")] }), "wylaczony"));
  await wolaj({ action: "przetworz" }, CRON);
  assertEquals([wiersz(wyl.id).status, wiersz(wyl.id).propozycja.podzial.zakresy], ["do_podzialu", "1, 2"]);
  await wolaj({ action: "ustawienia", zapisz: { podzial_auto: "on" } }, jako("szef"));
  // HR splits with the offered ranges through the same path
  const r = await wolaj({ action: "podziel", id: wyl.id, zakresy: wiersz(wyl.id).propozycja.podzial.zakresy }, jako("kadrowa"));
  assertEquals([r.http, r.czesci, wiersz(wyl.id).decyzja, wiersz(wyl.id).decyzja_przez], [200, 2, "osoba", "kadrowa@example.test"]);
  for (const x of T.akta_skany.filter((x) => x.rodzic === wyl.id)) x.status = "odrzucony";
  for (const x of [n]) x.status = "odrzucony";
  assertEquals(naZewnatrz, []);
});

Deno.test("daty do Rejestru: przy przyjęciu późniejsza data wchodzi, wcześniejsza nie; wyłączone; zaległe jednorazowo; niepewny odczyt nigdy; raport liczy", opts, async () => {
  const jan = T.zatrudnienie_zgloszenia[0], przed = { ...jan.payload };
  assertEquals(jan.payload.p_badania_do, "2028-01-01");
  const orz = (wazny_do: string, o: Any = {}) => ODCZYT({ dokumenty: [{ strony: "1", rodzaj: "Orzeczenie lekarskie", typ: "orzeczenie_lekarskie", czesc: "A", data: "2026-11-01", wazny_do, osoba: "" }], rodzaj: "Orzeczenie lekarskie", czesc: "A", ...o });
  const pozniej = await wgraj("o1.pdf", skan(orz("2029-06-30"), "o1"));
  let run = await wolaj({ action: "przetworz" }, CRON);
  assertEquals([run.info.przyjete, run.info.daty, jan.payload.p_badania_do, wiersz(pozniej.id).propozycja.rejestr], [1, 1, "2029-06-30", [{ pole: "p_badania_do", data: "2029-06-30", bylo: "2028-01-01" }]]);
  // the rest of the record is untouched
  assertEquals({ ...jan.payload, p_badania_do: przed.p_badania_do }, przed);
  const wd = T.akta_skany_log.filter((x) => x.akcja === "data_do_rejestru_auto").pop();
  assertEquals([wd.kto, wd.skan_id, wd.info.bylo, wd.info.nowa, wd.info.przyczyna], ["system", pozniej.id, "2028-01-01", "2029-06-30", "przyjecie"]);
  // an earlier date never moves the Rejestr back
  await wgraj("o2.pdf", skan(orz("2027-01-01"), "o2"));
  run = await wolaj({ action: "przetworz" }, CRON);
  assertEquals([run.info.przyjete, run.info.daty, jan.payload.p_badania_do], [1, 0, "2029-06-30"]);
  // switched off: filed, the date waits; the completeness card offers the button
  await wolaj({ action: "ustawienia", zapisz: { daty_auto: "off" } }, jako("szef"));
  const wyl = await wgraj("o3.pdf", skan(orz("2030-01-01"), "o3"));
  run = await wolaj({ action: "przetworz" }, CRON);
  assertEquals([run.info.przyjete, run.info.daty, jan.payload.p_badania_do], [1, 0, "2029-06-30"]);
  const karta = await wolaj({ action: "kompletnosc", nip: NIP }, jako("kadrowa"));
  assertEquals(karta.osoby.find((o: Any) => o.id === jan.id).pozycje.find((p: Any) => p.kod === "orzeczenie").rozni_sie, true);
  await wolaj({ action: "ustawienia", zapisz: { daty_auto: "on" } }, jako("szef"));
  // the one-off catch-up: administrator only; a dry run counts and changes nothing
  assertEquals((await wolaj({ action: "daty_zalegle", dry: true }, jako("kadrowa"))).http, 403);
  const dry = await wolaj({ action: "daty_zalegle", dry: true }, jako("szef"));
  assertEquals([dry.osob, dry.zmian, dry.zapisano, dry.pola, jan.payload.p_badania_do], [1, 1, 0, { p_badania_do: 1 }, "2029-06-30"]);
  assert(!JSON.stringify(dry).includes("Jan"));
  const raz = await wolaj({ action: "daty_zalegle" }, jako("szef"));
  assertEquals([raz.zapisano, jan.payload.p_badania_do], [1, "2030-01-01"]);
  const zl = T.akta_skany_log.filter((x) => x.akcja === "data_do_rejestru_auto").pop();
  assertEquals([zl.skan_id, zl.info.bylo, zl.info.nowa, zl.info.przyczyna, zl.info.zlecil], [wyl.id, "2029-06-30", "2030-01-01", "zaleglosci", "szef@example.test"]);
  assertEquals((await wolaj({ action: "daty_zalegle" }, jako("szef"))).zmian, 0);
  // a low-confidence reading filed by HR: the scan goes to the files, the date does not go to the Rejestr
  const niepewny = await wgraj("o4.pdf", skan(orz("2031-01-01", { pewnosc: "niska" }), "o4"));
  await wolaj({ action: "przetworz" }, CRON);
  assertEquals(wiersz(niepewny.id).status, "do_przypisania");
  const p = await wolaj({ action: "przyjmij", id: niepewny.id, worker_id: jan.id, czesc: "A", rodzaj: "Orzeczenie lekarskie", data_dok: "2026-11-01" }, jako("kadrowa"));
  assertEquals([p.http, p.rejestr, jan.payload.p_badania_do], [200, [], "2030-01-01"]);
  // the report counts them beside the manual button (numbers only)
  await wolaj({ action: "zdarzenie", typ: "data_do_rejestru" }, jako("kadrowa"));
  const r = await wolaj({ action: "raport" }, jako("szef"));
  assertEquals(r.automaty, { podzialy_auto: 1, podzialy_recznie: 2, daty_do_rejestru_auto: 2, daty_do_rejestru_zalegle: 1, daty_do_rejestru_recznie: 1 });
  assertEquals(naZewnatrz, []);
});

Deno.test("daty do Rejestru: tylko jedno pole przez funkcję bazy; zmienione w międzyczasie — nie nadpisane; bez migracji — dotychczasowy zapis", opts, async () => {
  const jan = T.zatrudnienie_zgloszenia[0];
  const orz = (wazny_do: string, sol: string) => skan(ODCZYT({ dokumenty: [{ strony: "1", rodzaj: "Orzeczenie lekarskie", typ: "orzeczenie_lekarskie", czesc: "A", data: "2026-11-01", wazny_do, osoba: "" }], rodzaj: "Orzeczenie lekarskie", czesc: "A" }), sol);
  // the function gets the one field and the value it must still hold — never the whole record
  const ostatni = RPC_ZMIAN[RPC_ZMIAN.length - 1];
  assertEquals([ostatni.p_zmiany, ostatni.p_oczekiwane], [{ p_badania_do: "2030-01-01" }, { p_badania_do: "2029-06-30" }]);
  // HR changes the field just before the write: the scan's date does not overwrite it, nothing is logged
  const logPrzed = T.akta_skany_log.filter((x) => x.akcja === "data_do_rejestru_auto").length;
  przedZapisem = () => { jan.payload.p_badania_do = "2032-02-02"; };
  const s1 = await wgraj("o5.pdf", orz("2031-05-05", "o5"));
  const run = await wolaj({ action: "przetworz" }, CRON);
  assertEquals([wiersz(s1.id).status, run.info.daty, jan.payload.p_badania_do], ["przyjety", 0, "2032-02-02"]);
  assertEquals(T.akta_skany_log.filter((x) => x.akcja === "data_do_rejestru_auto").length, logPrzed);
  // the migration not applied yet: the guarded whole-record write still works
  BEZ_FUNKCJI = true;
  jan.payload.p_badania_do = "2027-01-01";
  await wgraj("o6.pdf", orz("2033-03-03", "o6"));
  const r2 = await wolaj({ action: "przetworz" }, CRON);
  BEZ_FUNKCJI = false;
  assertEquals([r2.info.daty, jan.payload.p_badania_do, jan.payload.u_typ], [1, "2033-03-03", "praca"]);
  assertEquals(naZewnatrz, []);
});

// ---------------------------------------------------------------- a whole personnel file -> one file per document
Deno.test("teczka jednej osoby: po przyjęciu jeden plik na dokument (bez ponownego odczytu), części wg § 3, oryginał ukryty; kompletność bez podwójnego liczenia; nadrabianie bezpieczne do powtórzenia", opts, async () => {
  const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
  const jan = T.zatrudnienie_zgloszenia[0];
  const spis = [DOKUMENT("1", "", { typ: "umowa_o_prace", czesc: "Z", data: "2026-01-02" }), { strony: "2", rodzaj: "Orzeczenie lekarskie", typ: "orzeczenie_lekarskie", czesc: "A", data: "2026-01-01", wazny_do: "2028-01-01", osoba: "" }, { strony: "4", rodzaj: "Karta szkolenia wstępnego BHP", typ: "szkolenie_bhp", czesc: "B", data: "2026-01-03", wazny_do: "", osoba: "" }];
  const t = await wgraj("teczka_jana.pdf", await pdfZOdczytem(4, ODCZYT({ dokumenty: spis, rodzaj: "teczka — 3 dokumenty" }), "teczka"));
  const przed = odczytow, run = await wolaj({ action: "przetworz" }, CRON);
  assertEquals([run.info.przyjete, run.info.rozdzielone, odczytow - przed], [1, 1, 1]); // the parts are not read again
  const rodzic = T.akta_dokumenty.find((x) => x.id === t.id), dzieci = T.akta_dokumenty.filter((x) => x.rodzic === t.id);
  assertEquals([rodzic.status, rodzic.ai.podzial.czesci.length, PLIKI.has("akta-osobowe/" + rodzic.path)], ["zrodlo", 3, true]);
  assertEquals(dzieci.map((x) => [x.nazwa, x.czesc, x.data_dok, x.zakres, x.strony, x.status, x.worker_id, x.spis[0].strony, x.uploaded_by]), [
    ["B_2026-01-02_umowa_o_prace.pdf", "B", "2026-01-02", "1", 1, "przypisany", jan.id, "1", "skan: Druga Osoba Testowa"],
    ["A_2026-01-01_orzeczenie_lekarskie.pdf", "A", "2026-01-01", "2-3", 2, "przypisany", jan.id, "1-2", "skan: Druga Osoba Testowa"],
    ["B_2026-01-03_szkolenie_bhp.pdf", "B", "2026-01-03", "4", 1, "przypisany", jan.id, "1", "skan: Druga Osoba Testowa"],
  ]);
  assertEquals([dzieci[1].spis[0].wazny_do, dzieci[1].uwagi], ["2028-01-01", "Dołączono stronę 3 bez opisu w odczycie (zwykle odwrotna strona kartki)."]);
  for (const [i, n] of [[0, 1], [1, 2], [2, 1]]) assertEquals((await PDFDocument.load(PLIKI.get("akta-osobowe/" + dzieci[i].path)!.bytes)).getPageCount(), n);
  assert(T.akta_skany_log.some((x) => x.akcja === "rozdzielono" && x.kto === "system" && x.skan_id === t.id && x.info.auto === true && x.info.czesci === 3));
  // completeness counts the documents, never the original beside them
  const karta = await wolaj({ action: "kompletnosc", nip: NIP }, jako("kadrowa"));
  const przedJan = karta.osoby.find((o: Any) => o.id === jan.id).dokumentow;
  assertEquals(T.akta_dokumenty.filter((x) => x.worker_id === jan.id && x.status === "przypisany").length, przedJan);
  assert(!T.akta_dokumenty.some((x) => x.status === "przypisany" && x.id === t.id));
  // the explorer's view: every firm with its people and the state of each requirement
  const pelna = await wolaj({ action: "kompletnosc", pelna: true }, jako("kadrowa"));
  assertEquals(pelna.firmy[0].osoby.find((o: Any) => o.id === jan.id).pozycje.find((p: Any) => p.kod === "orzeczenie").czesc, "A");
  // catch-up: administrator only; nothing left to split; an interrupted run is finished without copies
  assertEquals((await wolaj({ action: "rozdziel_zalegle", dry: true }, jako("kadrowa"))).http, 403);
  assertEquals((await wolaj({ action: "rozdziel_zalegle", dry: true }, jako("szef"))).podzielonych, 0);
  rodzic.status = "przypisany"; delete rodzic.ai.podzial; // as if the run had stopped before closing the original
  const dry = await wolaj({ action: "rozdziel_zalegle", dry: true }, jako("szef"));
  assertEquals([dry.plikow, dry.podzielonych, dry.czesci, rodzic.status], [1, 1, 3, "przypisany"]);
  const raz = await wolaj({ action: "rozdziel_zalegle" }, jako("szef"));
  assertEquals([raz.podzielonych, raz.czesci, rodzic.status, T.akta_dokumenty.filter((x) => x.rodzic === t.id).length], [1, 3, "zrodlo", 3]);
  assertEquals((await wolaj({ action: "rozdziel_zalegle" }, jako("szef"))).podzielonych, 0);
  assertEquals(naZewnatrz, []);
});

Deno.test("teczka ze strony Akta: podział na żądanie strony; wyłączone ustawienie; niejednoznaczne zakresy zostają jednym plikiem", opts, async () => {
  const anna = T.zatrudnienie_zgloszenia[1]; // a contract of mandate: her papers are not personnel files -> Z
  const dodaj = async (spis: Any[], stron: number, o: Any = {}) => {
    const id = crypto.randomUUID(), path = id + "/teczka.pdf";
    const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
    const pdf = await PDFDocument.create(); for (let i = 0; i < stron; i++) pdf.addPage([200, 200]);
    PLIKI.set("akta-osobowe/" + path, { bytes: await pdf.save(), mime: "application/pdf" });
    T.akta_dokumenty.push({ id, path, nazwa: "teczka.pdf", mime: "application/pdf", status: "przypisany", uploaded_by: "kadrowa@example.test", nip: NIP, firma: "TEST PORTALU Przykładowa Sp. z o.o.", worker_id: anna.id, worker_name: "Anna Przykładowa", czesc: "B", spis, ai: { pewnosc: "wysoka" }, created_at: new Date().toISOString(), ...o });
    return id;
  };
  const sp = [{ strony: "1", rodzaj: "Karta szkolenia", typ: "szkolenie_bhp", czesc: "B", data: "2026-02-01", wazny_do: "", osoba: "" }, { strony: "2", rodzaj: "Umowa zlecenia", typ: "umowa_zlecenie", czesc: "Z", data: "2026-02-01", wazny_do: "", osoba: "" }];
  const a = await dodaj(sp, 2);
  assertEquals((await wolaj({ action: "rozdziel", id: a }, jako("ksiegowa"))).http, 403);
  const r = await wolaj({ action: "rozdziel", id: a }, jako("kadrowa"));
  assertEquals([r.stan, r.czesci], ["podzielono", 2]);
  assertEquals(T.akta_dokumenty.filter((x) => x.rodzic === a).map((x) => [x.czesc, x.nazwa]), [["Z", "Z_2026-02-01_szkolenie_bhp.pdf"], ["Z", "Z_2026-02-01_umowa_zlecenie.pdf"]]);
  assert(T.akta_skany_log.some((x) => x.akcja === "rozdzielono" && x.kto === "kadrowa@example.test" && x.skan_id === null && x.info.dokument_id === a));
  // overlapping pages: one file, as it was
  const b = await dodaj([{ ...sp[0], strony: "1-2" }, { ...sp[1], strony: "2" }], 2);
  assertEquals((await wolaj({ action: "rozdziel", id: b }, jako("kadrowa"))).powod, "zakresy stron dokumentów nakładają się");
  assertEquals(T.akta_dokumenty.find((x) => x.id === b).status, "przypisany");
  // switched off: nothing happens on filing
  await wolaj({ action: "ustawienia", zapisz: { podzial_dok: "off" } }, jako("szef"));
  const c = await dodaj(sp, 2);
  assertEquals((await wolaj({ action: "rozdziel", id: c }, jako("kadrowa"))).stan, "wylaczone");
  assertEquals(T.akta_dokumenty.find((x) => x.id === c).status, "przypisany");
  await wolaj({ action: "ustawienia", zapisz: { podzial_dok: "on" } }, jako("szef"));
  // the report does not count the cut-out parts as documents added by a person
  const rap = await wolaj({ action: "raport" }, jako("szef"));
  assertEquals(rap.kadry.find((k: Any) => k.kto === "kadrowa@example.test")?.akta_dodane ?? 0, 3); // the three files added "on the Akta page" here
  for (const id of [b, c]) T.akta_dokumenty.find((x) => x.id === id).status = "do_sprawdzenia";
  assertEquals(naZewnatrz, []);
});

Deno.test("teczki: przeniesienie do innej części i osoby (zaznaczone naraz), oryginał idzie za dokumentami, ślad; pliki tylko przez krótkie podpisane adresy z wpisem kto", opts, async () => {
  const [jan, anna] = T.zatrudnienie_zgloszenia;
  const dok = (o: Any) => {
    const id = crypto.randomUUID(), path = id + "/dok.pdf";
    PLIKI.set("akta-osobowe/" + path, { bytes: new TextEncoder().encode("%PDF-1.4 x"), mime: "application/pdf" });
    T.akta_dokumenty.push({ id, path, nazwa: "Umowa \"zlecenia\".pdf", mime: "application/pdf", status: "przypisany", nip: NIP, firma: "TEST PORTALU Przykładowa Sp. z o.o.", worker_id: jan.id, worker_name: "Jan Testowy", czesc: "B", spis: [], created_at: new Date().toISOString(), ...o });
    return id;
  };
  // a scan of Anna's papers misfiled to Jan: the original and its two documents
  const zr = dok({ status: "zrodlo" }), d1 = dok({ rodzic: zr, zakres: "1" }), d2 = dok({ rodzic: zr, zakres: "2" }), d3 = dok({ czesc: "A" }), czeka = dok({ status: "do_sprawdzenia" });
  const r = (id: string) => T.akta_dokumenty.find((x) => x.id === id);
  // who may: editing switched off, another section, nonsense
  assertEquals((await wolaj({ action: "przenies", ids: [d3], czesc: "P" }, jako("bezedycji"))).kod, "wylaczone");
  assertEquals((await wolaj({ action: "przenies", ids: [d3], czesc: "P" }, jako("ksiegowa"))).http, 403);
  assertEquals((await wolaj({ action: "przenies", ids: [d3], czesc: "X" }, jako("kadrowa"))).http, 400);
  assertEquals((await wolaj({ action: "przenies", ids: [d3] }, jako("kadrowa"))).http, 400);
  assertEquals((await wolaj({ action: "przenies", ids: ["../x"], czesc: "P" }, jako("kadrowa"))).http, 400);
  assertEquals((await wolaj({ action: "przenies", ids: [d3], worker_id: crypto.randomUUID() }, jako("kadrowa"))).http, 404);
  // one document to "Dokumenty pracownicze" (P)
  const p = await wolaj({ action: "przenies", ids: [d3], czesc: "P" }, jako("kadrowa"));
  assertEquals([p.http, p.przeniesiono, r(d3).czesc, r(d3).worker_id], [200, 1, "P", jan.id]);
  // the misfiled documents to Anna at once, as Z; the waiting scan is not touched; the original follows them
  const m = await wolaj({ action: "przenies", ids: [d1, d2, czeka, d1], worker_id: anna.id, czesc: "Z" }, jako("kadrowa"));
  assertEquals([m.przeniesiono, m.zrodel, m.pominiete.map((x: Any) => x.powod)], [2, 1, ["dokument nie jest w teczce"]]);
  for (const id of [d1, d2]) assertEquals([r(id).worker_id, r(id).worker_name, r(id).czesc, r(id).nip], [anna.id, "Anna Przykładowa", "Z", NIP]);
  assertEquals([r(zr).worker_id, r(zr).status, r(czeka).worker_id, r(czeka).czesc], [anna.id, "zrodlo", jan.id, "B"]);
  const sl = T.akta_skany_log.filter((x) => x.akcja === "przeniesiono");
  assertEquals(sl.map((x) => [x.kto, x.info.dokument_id, x.info.z.czesc ?? null, x.info.na.czesc ?? null, x.info.droga]), [
    ["kadrowa@example.test", d3, "A", "P", "teczki"], ["kadrowa@example.test", d1, "B", "Z", "teczki"], ["kadrowa@example.test", d2, "B", "Z", "teczki"], ["kadrowa@example.test", zr, null, null, "zrodlo"]]);
  // again: nothing changes, nothing is logged
  assertEquals((await wolaj({ action: "przenies", ids: [d1, d2], worker_id: anna.id, czesc: "Z" }, jako("kadrowa"))).przeniesiono, 0);
  assertEquals(T.akta_skany_log.filter((x) => x.akcja === "przeniesiono").length, 4);
  // one of two documents back to Jan: the original stays with Anna (its pages are now with two people)
  await wolaj({ action: "przenies", ids: [d1], worker_id: jan.id }, jako("kadrowa"));
  assertEquals([r(d1).worker_id, r(d1).czesc, r(zr).worker_id], [jan.id, "Z", anna.id]);

  // files: short-lived addresses only, a download carries the file name, every request is in the trail
  assertEquals((await wolaj({ action: "pliki", ids: [d3], cel: "wszystko" }, jako("kadrowa"))).http, 400);
  assertEquals((await wolaj({ action: "pliki", ids: [d3], cel: "podglad" }, jako("ksiegowa"))).http, 403);
  const o = await wolaj({ action: "pliki", ids: [d3], cel: "podglad" }, jako("bezedycji"));
  assertEquals([o.http, o.wazne_s, o.pliki.length], [200, 300, 1]);
  assert(o.pliki[0].url.startsWith("http://db.test/storage/v1/object/sign/akta-osobowe/" + d3) && !o.pliki[0].url.includes("download="));
  const pb = await wolaj({ action: "pliki", ids: [d3], cel: "pobranie" }, jako("kadrowa"));
  assert(pb.pliki[0].url.endsWith("&download=" + encodeURIComponent("Umowa _zlecenia_.pdf")), pb.pliki[0].url);
  const t = await wolaj({ action: "pliki", ids: [d1, d2, d3, crypto.randomUUID()], cel: "teczka" }, jako("kadrowa"));
  assertEquals([t.pliki.length, t.wazne_s], [3, 900]);
  const wp = T.akta_skany_log.filter((x) => ["otwarto", "pobrano", "pobrano_teczke"].includes(x.akcja));
  assertEquals(wp.map((x) => [x.akcja, x.kto, x.info.dokumentow]), [["otwarto", "be@example.test", 1], ["pobrano", "kadrowa@example.test", 1], ["pobrano_teczke", "kadrowa@example.test", 3]]);
  assert(!JSON.stringify(wp).includes("token="), "adresy nie trafiają do śladu");
  assertEquals(naZewnatrz, []);
});

Deno.test("podczęści: D1/D2 kary, E1 kontrola przy karze; przeniesienie do podczęści; zadanie w dniu usunięcia (bez usuwania); usunięcie całej podczęści ze stronami oryginału, przenumerowanie, ślad bez treści", opts, async () => {
  const [jan] = T.zatrudnienie_zgloszenia;
  const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
  const pdf = await PDFDocument.create(); for (let i = 0; i < 4; i++) pdf.addPage([200, 200 + i]);
  const zr = crypto.randomUUID();
  PLIKI.set("akta-osobowe/" + zr + "/teczka.pdf", { bytes: await pdf.save(), mime: "application/pdf" });
  T.akta_dokumenty.push({ id: zr, path: zr + "/teczka.pdf", nazwa: "teczka.pdf", mime: "application/pdf", status: "zrodlo", worker_id: jan.id, worker_name: "Jan Testowy", czesc: "B", ai: {}, created_at: new Date().toISOString() });
  const dok = (o: Any) => { const id = crypto.randomUUID(), path = id + "/d.pdf"; PLIKI.set("akta-osobowe/" + path, { bytes: new TextEncoder().encode("%PDF-1.4"), mime: "application/pdf" }); T.akta_dokumenty.push({ id, path, nazwa: "d.pdf", mime: "application/pdf", status: "przypisany", nip: NIP, worker_id: jan.id, worker_name: "Jan Testowy", czesc: "D", rodzaj: "Zawiadomienie o ukaraniu", created_at: new Date().toISOString(), ...o }); return id; };
  const nowa = (o: Any) => wolaj({ action: "podczesc_nowa", worker_id: jan.id, ...o }, jako("kadrowa"));
  // who and what may be created
  assertEquals((await wolaj({ action: "podczesc_nowa", worker_id: jan.id, czesc: "D", data: "2025-01-10" }, jako("bezedycji"))).kod, "wylaczone");
  assertEquals((await nowa({ czesc: "P" })).http, 400);
  assertEquals((await nowa({ czesc: "D" })).error, "Wpisz datę ukarania — od niej liczy się rok do usunięcia.");
  assertEquals((await nowa({ czesc: "D", data: "2025-02-30" })).http, 400);
  assertEquals((await nowa({ czesc: "B", postepowanie: true })).http, 400);
  const d1 = (await nowa({ czesc: "D", data: "2025-01-10", nazwa: "Kara 1" })).podczesc, d2 = (await nowa({ czesc: "D", data: "2026-06-01" })).podczesc;
  const e1 = (await nowa({ czesc: "E", data: "2026-05-30", kara_id: d2.id })).podczesc;
  assertEquals([d1.nr, d2.nr, e1.nr, e1.kara_id], [1, 2, 1, d2.id]);
  assertEquals((await nowa({ czesc: "E", data: "2026-05-30", kara_id: crypto.randomUUID() })).error, "Wybierz karę tej samej osoby.");
  // documents into D1: two pages of the original scan, and one plain document
  const a = dok({ rodzic: zr, zakres: "2" }), b = dok({ rodzic: zr, zakres: "3" }), c = dok({});
  const m = await wolaj({ action: "przenies", ids: [a, b, c], podczesc_id: d1.id }, jako("kadrowa"));
  assertEquals([m.przeniesiono, ...[a, b, c].map((id) => T.akta_dokumenty.find((x) => x.id === id).podczesc)], [3, d1.id, d1.id, d1.id]);
  assertEquals(T.akta_skany_log.filter((x) => x.akcja === "przeniesiono").slice(-1)[0].info.na.podczesc, "D1");
  // back out of the sub-part (same part): moves, and only that
  assertEquals((await wolaj({ action: "przenies", ids: [c], podczesc_id: null }, jako("kadrowa"))).przeniesiono, 1);
  assertEquals(T.akta_dokumenty.find((x) => x.id === c).podczesc, null);
  await wolaj({ action: "przenies", ids: [c], podczesc_id: d1.id }, jako("kadrowa"));
  // the daily run: D1 is due (a year and a day after 2025-01-10), D2 and E1 not yet — one task, nothing removed
  const przed = T.akta_dokumenty.length;
  const dz = await wolaj({ action: "dzien" }, CRON);
  assertEquals(dz.info.do_usuniecia, 1);
  const zad = T.portal_zadania.filter((z) => String(z.klucz).startsWith("akta_usun:"));
  assertEquals(zad.map((z) => [z.klucz, z.assignee, z.pilne]), [[`akta_usun:${d1.id}:2026-01-11`, "kadrowa@example.test", true]]);
  assert(zad[0].tytul.includes("D1") && !zad[0].opis.includes("Kara 1"), "zadanie bez treści kary");
  assertEquals(T.akta_dokumenty.length, przed);
  await wolaj({ action: "dzien" }, CRON);
  assertEquals(T.portal_zadania.filter((z) => String(z.klucz).startsWith("akta_usun:")).length, 1);
  // removal: confirmed only, by a person with editing
  assertEquals((await wolaj({ action: "podczesc_usun", id: d1.id }, jako("kadrowa"))).http, 400);
  assertEquals((await wolaj({ action: "podczesc_usun", id: d1.id, potwierdz: true }, jako("bezedycji"))).http, 403);
  const u = await wolaj({ action: "podczesc_usun", id: d1.id, potwierdz: true }, jako("kadrowa"));
  assertEquals([u.ok, u.dokumentow, u.zrodel, u.zrodel_niezmienionych, u.przenumerowano], [true, 3, 1, 0, 1]);
  for (const id of [a, b, c]) assert(!T.akta_dokumenty.some((x) => x.id === id) && !PLIKI.has("akta-osobowe/" + id + "/d.pdf"));
  // the original keeps pages 1 and 4 only
  const po = await PDFDocument.load(PLIKI.get("akta-osobowe/" + zr + "/teczka.pdf")!.bytes);
  assertEquals([po.getPageCount(), po.getPage(0).getHeight(), po.getPage(1).getHeight(), T.akta_dokumenty.find((x) => x.id === zr).strony], [2, 200, 203, 2]);
  // D2 is D1 now; its check still waits for it; the task is closed; the trail has numbers only
  assertEquals([T.akta_podczesci.length, T.akta_podczesci.find((x) => x.id === d2.id).nr, T.akta_podczesci.find((x) => x.id === e1.id).usun_od], [2, 1, null]);
  assertEquals(zad[0].status, "zrobione");
  const wp = T.akta_skany_log.find((x) => x.akcja === "podczesc_usunieta");
  assertEquals(wp.info, { worker_id: jan.id, czesc: "D", nr: 1, dokumentow: 3, zrodel: 1, zrodel_niezmienionych: 0, przed_terminem: false });
  assert(!JSON.stringify(T.akta_skany_log.filter((x) => x.akcja.startsWith("podczesc_"))).includes("Kara 1"));
  // removing the penalty D (now D1) makes its check due today
  await wolaj({ action: "podczesc_zmien", id: d2.id, nazwa: "Nagana" }, jako("kadrowa"));
  const u2 = await wolaj({ action: "podczesc_usun", id: d2.id, potwierdz: true }, jako("kadrowa"));
  assertEquals([u2.dokumentow, T.akta_skany_log.filter((x) => x.akcja === "podczesc_usunieta").slice(-1)[0].info.przed_terminem], [0, true]);
  assert(/^\d{4}-\d{2}-\d{2}$/.test(T.akta_podczesci.find((x) => x.id === e1.id).usun_od));

  // the access log: only with its key; rows name the person and the documents; filters; CSV without formulas
  assertEquals((await wolaj({ action: "dziennik" }, jako("ksiegowa"))).http, 403);
  T.akta_skany_log.push({ at: new Date().toISOString(), akcja: "usunieto", kto: "kadrowa@example.test", skan_id: null, link_id: null, info: { dokument_id: crypto.randomUUID(), worker_id: jan.id, worker_name: "Jan Testowy", czesc: "B", rodzaj: "=HYPERLINK(1)" } });
  const dj = await wolaj({ action: "dziennik", worker_id: jan.id }, jako("kadrowa"));
  assert(dj.wiersze.length > 0 && dj.wiersze.every((r: Any) => r.osoby.some((o: Any) => o.id === jan.id)));
  const akcje = new Set(dj.wiersze.map((r: Any) => r.akcja));
  for (const x of ["przeniesiono", "podczesc_utworzona", "podczesc_usunieta", "usunieto"]) assert(akcje.has(x), x);
  assertEquals((await wolaj({ action: "dziennik", akcja: "podczesc_usunieta" }, jako("kadrowa"))).wiersze.length, 2);
  assertEquals((await wolaj({ action: "dziennik", kto: "nikt@example.test" }, jako("kadrowa"))).wiersze.length, 0);
  const csv = await wolaj({ action: "dziennik", worker_id: jan.id, csv: true }, jako("kadrowa"));
  assert(csv.csv.startsWith("﻿Data i godzina;Kto;Czynność") && csv.csv.includes("'=HYPERLINK(1)") && !csv.csv.includes(";=HYPERLINK"));
  assertEquals(naZewnatrz, []);
});

Deno.test("okres przechowywania teczki: potwierdzenie okresu, wstrzymanie, zadanie bez nazwiska (nic nie znika samo), zniszczenie po wpisaniu nazwiska z protokołem; wydanie zamiast zniszczenia", opts, async () => {
  const ewa = { id: "00000000-0000-4000-8000-0000000000e1", worker_name: "Ewa Archiwalna", status: "archiwum", payload: { z_nip: NIP, z_nazwa: "TEST PORTALU Przykładowa Sp. z o.o.", p_pesel: "85020312345", p_nazwisko: "Archiwalna", u_typ: "praca", u_do: "2015-06-30" } };
  const piotr = { id: "00000000-0000-4000-8000-0000000000e2", worker_name: "Piotr Wydany", status: "archiwum", payload: { z_nip: NIP, z_nazwa: "TEST PORTALU Przykładowa Sp. z o.o.", p_pesel: "80010112345", u_typ: "zlecenie", u_od: "2014-01-01", u_do: "2015-03-31" } };
  T.zatrudnienie_zgloszenia.push(ewa, piotr);
  const dok = (w: Any, czesc: string, o: Any = {}) => { const id = crypto.randomUUID(), path = id + "/skan.pdf"; PLIKI.set("akta-osobowe/" + path, { bytes: new TextEncoder().encode("%PDF-1.4"), mime: "application/pdf" }); T.akta_dokumenty.push({ id, path, nazwa: "skan.pdf", mime: "application/pdf", status: "przypisany", nip: NIP, worker_id: w.id, worker_name: w.worker_name, czesc, rodzaj: "Dokument testowy", created_at: new Date().toISOString(), ...o }); return id; };
  const a = dok(ewa, "A"), b = dok(ewa, "B"), zr = dok(ewa, "B", { status: "zrodlo" });
  PLIKI.set("akta-osobowe/" + a + "/pozostalosc.jpg", { bytes: new Uint8Array([1]), mime: "image/jpeg" }); // something beside the file in its folder
  T.akta_skany.push({ id: b, status: "przyjety", akta_id: b, nazwa: "Ewa_Archiwalna_umowa.pdf", odczyt: { pracownik: { nazwisko: "Archiwalna", pesel: "85020312345" } }, propozycja: { worker_id: ewa.id } });
  T.akta_podczesci.push({ id: crypto.randomUUID(), worker_id: ewa.id, czesc: "D", nr: 1, data: "2014-01-10", postepowanie: false, kara_id: null, usun_od: null });
  T.akta_skany_log.push({ at: new Date().toISOString(), akcja: "otwarto", kto: "kadrowa@example.test", skan_id: null, link_id: null, info: { ids: [a], dokument_id: a } });
  const stan = async (kto = "kadrowa", id = ewa.id) => (await wolaj({ action: "przechowanie", worker_id: id }, jako(kto))).teczki[0];
  const zmien = (o: Any, kto = "kadrowa") => wolaj({ action: "przechowanie_zmien", worker_id: ewa.id, ...o }, jako(kto));

  // no start date in the Rejestr: to be confirmed, 50 years assumed until then; the day's run gives no task
  assertEquals((await wolaj({ action: "przechowanie" }, jako("ksiegowa"))).http, 403);
  let t = await stan();
  assertEquals([t.etap, t.potwierdz, t.okres, t.koniec, t.dokumentow, t.mozna_zniszczyc], ["przechowywanie", true, "50", "2015-06-30", 3, false]);
  assert(!JSON.stringify(t).includes("85020312345"), "bez PESEL na stronie");
  assertEquals((await wolaj({ action: "okresy" })).http, 403);
  assertEquals((await wolaj({ action: "okresy" }, CRON)).info.do_zniszczenia, 0);
  // confirming a shorter period needs the destruction key; editing alone does not do
  assertEquals((await zmien({ okres: "10" }, "bezniszczenia")).kod, "wylaczone");
  assertEquals((await zmien({ okres: "10" }, "bezedycji")).kod, "wylaczone");
  t = (await zmien({ okres: "10" })).teczka;
  assertEquals([t.okres_do, t.odbior_do, t.zniszczyc_od, t.etap, t.stan, t.mozna_zniszczyc, t.ustawione.okres_kto], ["2025-12-31", "2026-01-31", "2026-02-01", "do_zniszczenia", "do_zniszczenia", true, "kadrowa@example.test"]);
  // a hold (art. 94⁴ pkt 1): with a reason; set with editing, lifted only with the destruction key
  assertEquals((await zmien({ wstrzymanie: "strona" })).http, 400);
  assertEquals((await zmien({ wstrzymanie: "strona", wstrzymanie_powod: "sygn. IV P 0/26 (fikcyjna)" }, "bezniszczenia")).teczka.stan, "wstrzymane");
  assertEquals((await wolaj({ action: "teczka_zniszcz", worker_id: ewa.id, nazwisko: "Archiwalna", potwierdz: true }, jako("kadrowa"))).kod, "termin");
  assertEquals((await zmien({ wstrzymanie: "wiadomosc", wstrzymanie_powod: "sygn. IV P 0/26 (fikcyjna)" }, "bezniszczenia")).kod, "wylaczone");
  assertEquals((await zmien({ wstrzymanie: null }, "bezniszczenia")).http, 403);
  t = (await zmien({ wstrzymanie: null })).teczka;
  assertEquals([t.stan, t.ustawione.wstrzymanie_powod], ["do_zniszczenia", null]);
  assert(!JSON.stringify(T.akta_skany_log.filter((x) => x.akcja === "okres_zmieniony")).includes("IV P"), "powód wstrzymania nie trafia do dziennika");
  // the day's run: one task for the HR person of the firm, no surname in the title, nothing removed; again — no second task
  const plikow = PLIKI.size;
  const o1 = await wolaj({ action: "okresy" }, CRON);
  assertEquals([o1.info.do_zniszczenia, o1.info.zadania], [1, 1]);
  const zad = T.portal_zadania.filter((z) => String(z.klucz).startsWith("akta_okres:"));
  assertEquals(zad.map((z) => [z.klucz, z.assignee, z.pilne, z.zrodlo]), [[`akta_okres:${ewa.id}:do_zniszczenia:2026-02-01`, "kadrowa@example.test", true, "reczne"]]);
  assert(!zad[0].tytul.includes("Archiwalna") && zad[0].tytul.includes("E. A."));
  assertEquals([PLIKI.size, (await wolaj({ action: "okresy" }, CRON)).info.zadania, T.portal_zadania.filter((z) => String(z.klucz).startsWith("akta_okres:")).length], [plikow, 0, 1]);
  assertEquals(T.portal_zadania_log.filter((x) => x.zadanie === "akta_okresy").length, 3);
  // destruction: confirmed, the surname typed, only with the key
  const zn = (o: Any, kto = "kadrowa") => wolaj({ action: "teczka_zniszcz", worker_id: ewa.id, potwierdz: true, ...o }, jako(kto));
  assertEquals((await wolaj({ action: "teczka_zniszcz", worker_id: ewa.id, nazwisko: "Archiwalna" }, jako("kadrowa"))).http, 400);
  assertEquals((await zn({ nazwisko: "Archiwalny" })).kod, "nazwisko");
  assertEquals((await zn({ nazwisko: "Archiwalna" }, "bezniszczenia")).kod, "wylaczone");
  // one run at a time: a file another run holds is refused (and takes no period change meanwhile); a stale hold is taken over
  const wiersz = T.akta_przechowanie.find((x) => x.worker_id === ewa.id);
  wiersz.niszczenie_at = new Date().toISOString();
  assertEquals((await zn({ nazwisko: "Archiwalna" })).http, 409);
  assertEquals((await zmien({ wniosek_wydania: "2026-01-15" })).http, 409);
  assertEquals(PLIKI.size, plikow);
  wiersz.niszczenie_at = new Date(Date.now() - 16 * 60000).toISOString();
  const z = await zn({ nazwisko: "  archiwalna ", papier: "akta papierowe zniszczone przez firmę niszczącą (fikcyjną)" });
  assertEquals(z.http, 200);
  const p = z.protokol;
  assertEquals([p.nr, p.rodzaj, p.osoba, p.dokumentow, p.plikow, p.czesci, p.podczesci, p.zatrudnienie_do, p.okres, p.okres_do, p.kto], [new Date().getFullYear() + "/1", "zniszczenie", "Ewa Archiwalna", 2, 3, { A: 1, B: 1 }, 1, "2015-06-30", "10", "2025-12-31", "kadrowa@example.test"]);
  assert(p.podstawa.includes("art. 94⁷ § 1") && !JSON.stringify(p).includes("85020312345") && !JSON.stringify(p).includes("Dokument testowy"));
  // every file of the file is gone (the leftover in a folder too), every row, the sub-part, the intake's reading
  assertEquals([...PLIKI.keys()].filter((k) => [a, b, zr].some((id) => k.includes(id))), []);
  assertEquals(T.akta_dokumenty.filter((d) => d.worker_id === ewa.id).length + T.akta_podczesci.filter((x) => x.worker_id === ewa.id).length, 0);
  const sk = T.akta_skany.find((x) => x.id === b);
  assertEquals([sk.odczyt, sk.propozycja, sk.nazwa], [null, null, "(teczka zniszczona)"]);
  assertEquals([T.akta_przechowanie.find((x) => x.worker_id === ewa.id).stan, zad[0].status], ["zniszczono", "zrobione"]);
  // the access log keeps what it had, and says who destroyed and under which record
  assert(T.akta_skany_log.some((x) => x.akcja === "otwarto" && x.info.dokument_id === a));
  const wpisZ = T.akta_skany_log.find((x) => x.akcja === "teczka_zniszczona");
  assertEquals(wpisZ.info, { worker_id: ewa.id, worker_name: "Ewa Archiwalna", protokol: p.nr, dokumentow: 2, plikow: 3 });
  const dj = await wolaj({ action: "dziennik", akcja: "teczka_zniszczona" }, jako("kadrowa"));
  assertEquals([dj.wiersze.length, dj.wiersze[0].szczegoly, dj.wiersze[0].osoby[0].nazwa], [1, `protokół ${p.nr} · dokumentów: 2`, "Ewa Archiwalna"]);
  // done is done: no second destruction, no more changes; the record can be read again for printing
  t = await stan();
  assertEquals([t.stan, t.mozna_zniszczyc, t.ustawione.protokol_id], ["zniszczono", false, p.id]);
  assertEquals((await zn({ nazwisko: "Archiwalna" })).kod, "termin");
  assertEquals((await zmien({ wniosek_wydania: "2026-01-15" })).http, 409);
  assertEquals((await wolaj({ action: "protokoly", id: p.id }, jako("kadrowa"))).protokoly.map((x: Any) => x.nr), [p.nr]);

  // handing over (art. 94⁷ § 2): a request to collect stops the destruction; who received it is required
  const d2 = dok(piotr, "Z");
  assertEquals((await wolaj({ action: "przechowanie_zmien", worker_id: piotr.id, okres: "10", wniosek_wydania: "2026-01-20" }, jako("kadrowa"))).teczka.mozna_zniszczyc, false);
  assertEquals((await wolaj({ action: "teczka_zniszcz", worker_id: piotr.id, nazwisko: "Wydany", potwierdz: true }, jako("kadrowa"))).kod, "termin");
  assertEquals((await wolaj({ action: "teczka_wydaj", worker_id: piotr.id, nazwisko: "Wydany", potwierdz: true }, jako("kadrowa"))).http, 400);
  const wy = await wolaj({ action: "teczka_wydaj", worker_id: piotr.id, nazwisko: "wydany", potwierdz: true, komu: "Piotr Wydany osobiście" }, jako("kadrowa"));
  assertEquals([wy.protokol.rodzaj, wy.protokol.nr, wy.protokol.komu, wy.protokol.umowa, PLIKI.has("akta-osobowe/" + d2 + "/skan.pdf")], ["wydanie", new Date().getFullYear() + "/2", "Piotr Wydany osobiście", "zlecenie", false]);
  assert(wy.protokol.podstawa.includes("125a"));
  assertEquals((await stan("kadrowa", piotr.id)).stan, "wydano");
  assertEquals(naZewnatrz, []);
});
