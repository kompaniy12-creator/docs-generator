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
  ksiegowa: { email: "ks@example.test", app_metadata: { portal: true, portal_sections: ["onboarding"] } },
};
let odczytow = 0;
const naZewnatrz: string[] = [];
const J = (b: unknown, s = 200, h: Record<string, string> = {}) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...h } });

// one PostgREST condition against a row
function warunek(r: Any, k: string, v: string): boolean {
  if (k === "or") return v.slice(1, -1).split(",").some((c) => { const i = c.indexOf("."); return warunek(r, c.slice(0, i), c.slice(i + 1)); });
  const neg = v.startsWith("not."), w = neg ? v.slice(4) : v, i = w.indexOf("."), op = w.slice(0, i), arg = w.slice(i + 1), x = r[k];
  const ok = op === "eq" ? String(x) === arg : op === "neq" ? String(x) !== arg : op === "lt" ? x != null && String(x) < arg : op === "is" ? (arg === "null" ? x == null : String(x) === arg)
    : op === "in" ? arg.slice(1, -1).split(",").map((s) => s.replace(/^"|"$/g, "")).includes(String(x)) : (() => { throw new Error("nieznany operator: " + k + "=" + v); })();
  return neg ? !ok : ok;
}
// `select`: payload->>x becomes x; a plain column list is honoured (so a test sees exactly what the function asked for)
const splaszcz = (r: Any, select: string | null) => !select || select === "*" ? r
  : select.includes("payload->>") ? { ...r, ...Object.fromEntries([...select.matchAll(/payload->>(\w+)/g)].map((m) => [m[1], r.payload?.[m[1]] ?? null])) }
  : Object.fromEntries(select.split(",").map((k) => [k, r[k] ?? null]));
globalThis.fetch = (async (input: Any, init: Any = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url), h = new Headers(init.headers ?? {}), metoda = String(init.method ?? "GET").toUpperCase();
  if (url.host === "api.anthropic.com") {
    // the "model": the scan's own bytes say what it reads (a JSON document after the PDF marker)
    odczytow++;
    const b = JSON.parse(init.body), data = new TextDecoder().decode(Uint8Array.from(atob(b.messages[0].content[0].source.data), (c) => c.charCodeAt(0)));
    return J({ content: [{ type: "text", text: data.slice(data.indexOf("{")) }], usage: { input_tokens: 6000, output_tokens: 400 } });
  }
  if (url.host !== "db.test") { naZewnatrz.push(url.host); throw new Error("nieoczekiwane żądanie: " + url.host); }
  const auth = (h.get("Authorization") ?? "").replace("Bearer ", "");
  if (url.pathname === "/auth/v1/user") return USERS[auth] ? J(USERS[auth]) : J({}, 401);
  assertEquals(auth, "service", url.pathname);
  if (url.pathname.startsWith("/storage/v1/object/")) {
    const p = decodeURIComponent(url.pathname.slice("/storage/v1/object/".length));
    if (p === "copy") { const b = JSON.parse(init.body), src = PLIKI.get(b.bucketId + "/" + b.sourceKey); if (!src) return J({}, 404); PLIKI.set(b.destinationBucket + "/" + b.destinationKey, src); return J({ Key: "x" }); }
    if (p.startsWith("upload/sign/")) return J({ url: "/object/upload/sign/" + p.slice(12) + "?token=jednorazowy" });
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
    throw new Error("nieznane rpc " + nazwa);
  }
  const tab = T[nazwa]; if (!tab) throw new Error("nieznana tabela " + nazwa);
  const filtry = [...url.searchParams].filter(([k]) => !["select", "order", "limit", "on_conflict"].includes(k));
  const pasuje = (r: Any) => filtry.every(([k, v]) => warunek(r, k, v));
  if (metoda === "GET") { const w = tab.filter(pasuje).map((r) => splaszcz(r, url.searchParams.get("select"))); return J(w, 200, { "Content-Range": `0-0/${w.length}` }); }
  if (metoda === "POST") {
    const klucz = url.searchParams.get("on_conflict") ?? (nazwa === "portal_ustawienia" ? "key" : null), nowe: Any[] = [];
    for (const r of [JSON.parse(init.body)].flat()) {
      const stary = klucz ? tab.find((x) => x[klucz] === r[klucz]) : null;
      if (stary) { if ((h.get("Prefer") ?? "").includes("merge-duplicates")) Object.assign(stary, r); continue; }
      const w = { ...(nazwa === "akta_skany" ? { status: "wysylanie", proby: 0, created_at: new Date().toISOString() } : {}), ...(nazwa === "akta_skany_linki" ? { id: crypto.randomUUID(), n_plikow: 0, n_bajtow: 0, revoked_at: null, created_at: new Date().toISOString() } : {}), ...(nazwa === "portal_zadania_log" ? { id: tab.length + 1 } : {}), ...r };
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
  assertEquals(run.info, { wzietych: 5, przyjete: 1, kolejka: 4, bledy: 0, limit: false, wylaczone: false });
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
  assertEquals([jan.wazny_do, jan.ze_skanu, jan.pole, jan.rozni_sie], ["2028-01-01", "2028-01-01", "p_badania_do", true]);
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
