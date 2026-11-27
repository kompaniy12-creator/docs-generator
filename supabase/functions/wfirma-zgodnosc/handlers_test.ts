// deno test -A supabase/functions/wfirma-zgodnosc/handlers_test.ts
// The function against an in-memory database and register: dry run, the real run, a second run with the same list,
// a resolved difference, refusals. Nothing leaves the process; fictional people and firms only.
import { assert, assertEquals } from "jsr:@std/assert@1";

// deno-lint-ignore no-explicit-any
type Any = any;
Deno.env.set("SUPABASE_URL", "http://db.test");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
Deno.env.set("CRON_KEY", "cron-testowy");

const A = "5260001246", C = "1234567802", X = "9876543210";
const W = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T: Record<string, Any[]> = {
  zatrudnienie_zgloszenia: [
    { id: W(1), worker_name: "Anna Przykładowa", status: "zatrudniony", payload: { z_nip: A, z_nazwa: "TEST PORTALU Przykładowa Sp. z o.o.", u_od: "2026-01-01" } },
    { id: W(2), worker_name: "Jan Testowy", status: "zatrudniony", payload: { z_nip: A, u_od: "2026-01-01", u_do: "2027-01-31", k_zus: "2026-01-03" } },
    { id: W(3), worker_name: "Adam Archiwalny", status: "archiwum", payload: { z_nip: A } },
    { id: W(4), worker_name: "Inny Spoza", status: "zatrudniony", payload: { z_nip: X } },
  ],
  klienci_baza: [{ id: A, nip: A, nazwa: "TEST PORTALU Przykładowa Sp. z o.o.", kadrowy: "KT" }],
  portal_zadania: [], wfirma_migawki: [], wfirma_roznice: [], klienci_ze_skanow: [], portal_klienci: [], klienci_zmiany: [], klienci_rejestr: [],
};
const LIMITY: Record<string, number> = {};
const MF: Record<string, Any> = { [C]: { name: "TRZECIA FIRMA TESTOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ", nip: C, regon: "000000000", workingAddress: "UL. TESTOWA 1, 00-001 WARSZAWA", statusVat: "Czynny" } };
const naZewnatrz: string[] = [];
let id = 100;
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
function wartosc(r: Any, k: string) { const m = /^(\w+)->>(\w+)$/.exec(k); return m ? (r[m[1]]?.[m[2]] == null ? null : String(r[m[1]][m[2]])) : r[k]; }
function warunek(r: Any, k: string, v: string): boolean {
  const neg = v.startsWith("not."), w = neg ? v.slice(4) : v, i = w.indexOf("."), op = w.slice(0, i), arg = w.slice(i + 1), x = wartosc(r, k);
  const ok = op === "eq" ? String(x) === arg : op === "is" ? (arg === "null" ? x == null : String(x) === arg)
    : op === "in" ? arg.slice(1, -1).split(",").map((s) => s.replace(/^"|"$/g, "")).includes(String(x))
    : op === "like" ? new RegExp("^" + arg.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(String(x ?? ""))
    : (() => { throw new Error("nieznany operator: " + k + "=" + v); })();
  return neg ? !ok : ok;
}
const splaszcz = (r: Any, select: string | null) => !select || select === "*" ? r
  : Object.fromEntries(select.split(",").map((k) => { const m = /^(\w+)->>(\w+)$/.exec(k); return m ? [m[2], r[m[1]]?.[m[2]] ?? null] : [k, r[k] ?? null]; }));
// deno-lint-ignore require-await
globalThis.fetch = (async (input: Any, init: Any = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url), h = new Headers(init.headers ?? {}), metoda = String(init.method ?? "GET").toUpperCase();
  if (url.host === "wl-api.mf.gov.pl") return J({ result: { subject: MF[url.pathname.split("/").pop()!] ?? null, requestId: "t" } });
  if (url.host !== "db.test") { naZewnatrz.push(url.host); throw new Error("nieoczekiwane żądanie: " + url.host); }
  assertEquals(h.get("Authorization"), "Bearer service");
  const nazwa = url.pathname.slice("/rest/v1/".length);
  if (nazwa.startsWith("rpc/")) {
    const b = JSON.parse(init.body);
    if (nazwa === "rpc/klienci_limit") { LIMITY[b.p_klucz] = (LIMITY[b.p_klucz] ?? 0) + 1; return J(LIMITY[b.p_klucz] <= b.p_max); }
    if (nazwa === "rpc/portal_pracownik_po_aliasie") return J(b.p_alias === "KT" ? "kadrowa@example.test" : "");
    if (nazwa === "rpc/portal_pracownik_domyslny") return J("domyslna@example.test");
    if (nazwa === "rpc/klienci_zapisz") {
      T.portal_klienci.push({ id: b.p_nowe_id, nip: b.p_dane.nip, dane: b.p_dane });
      T.klienci_baza.push({ id: b.p_nowe_id, nip: b.p_dane.nip, nazwa: b.p_dane.nazwa, kadrowy: null });
      T.klienci_zmiany.push({ klient: b.p_nowe_id, kto: b.p_kto });
      return J(b.p_nowe_id);
    }
    throw new Error("nieznane rpc " + nazwa);
  }
  const tab = T[nazwa]; if (!tab) throw new Error("nieznana tabela " + nazwa);
  const filtry = [...url.searchParams].filter(([k]) => !["select", "order", "limit", "on_conflict"].includes(k));
  const pasuje = (r: Any) => filtry.every(([k, v]) => warunek(r, k, v));
  const zakres = (h.get("Range") ?? "0-9999").split("-").map(Number);
  if (metoda === "GET") {
    const [kol, kier] = (url.searchParams.get("order") ?? "").split(".");
    const l = tab.filter(pasuje);
    if (kol) l.sort((x, y) => String(x[kol] ?? "").localeCompare(String(y[kol] ?? "")) * (kier === "desc" ? -1 : 1));
    return J(l.map((r) => splaszcz(r, url.searchParams.get("select"))).slice(zakres[0], zakres[1] + 1));
  }
  if (metoda === "POST") {
    const kl = url.searchParams.get("on_conflict"), nowe: Any[] = [];
    for (const r of [JSON.parse(init.body)].flat()) {
      if (kl && tab.some((x) => x[kl] === r[kl])) continue;
      const w = { ...(["zatrudnienie_zgloszenia", "portal_zadania"].includes(nazwa) ? { id: W(++id) } : {}), ...(nazwa === "wfirma_migawki" || nazwa === "wfirma_roznice" ? { id: ++id } : {}), ...(nazwa === "portal_zadania" ? { status: "nowe" } : {}), ...(nazwa === "wfirma_migawki" ? { wczytano_at: new Date().toISOString() } : {}), ...r };
      tab.push(w); nowe.push(w);
    }
    return J(nowe, 201);
  }
  const trafione = tab.filter(pasuje);
  if (metoda === "PATCH") { const b = JSON.parse(init.body); for (const r of trafione) Object.assign(r, b); return J(trafione); }
  if (metoda === "DELETE") { T[nazwa] = tab.filter((r) => !trafione.includes(r)); if (nazwa === "wfirma_migawki") T.wfirma_roznice = T.wfirma_roznice.filter((x) => !trafione.some((m) => m.id === x.migawka_id)); return J([]); }
  throw new Error(metoda + " " + nazwa);
}) as typeof fetch;

let handler: (r: Request) => Response | Promise<Response> = () => new Response();
(Deno as Any).serve = (f: Any) => { handler = f; return {}; };
await import("./index.ts");
async function wolaj(body: Any, klucz = "cron-testowy"): Promise<Any> {
  const r = await handler(new Request("http://f.test/wfirma-zgodnosc", { method: "POST", headers: { "Content-Type": "application/json", ...(klucz ? { "x-cron-key": klucz } : {}) }, body: JSON.stringify(body) }));
  return { http: r.status, ...(await r.json()) };
}
const teraz = new Date(), dzis = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(teraz);
const za = (dni: number) => new Date(Date.parse(dzis) + dni * 86400000).toISOString().slice(0, 10);
const LISTA = { pobrano_at: teraz.toISOString(), firmy: [
  { nip: A, nazwa: "Przykładowa", wfirma_id: 1, pracownicy: [
    { nazwisko_imie: "Testowy Jan", umowa: "Z", od: "2026-01-01", do: za(400) },    // another end date -> task
    { nazwisko_imie: "Nowa Halina", umowa: "P", od: "2026-11-02", do: null },       // no card -> card
    { nazwisko_imie: "Archiwalny Adam", umowa: "Z", od: "2026-01-01", do: null },   // archived card: report only
    { nazwisko_imie: "Prezes Marek", umowa: "O", od: "2025-01-01", do: null },      // board member: report only
    { nazwisko_imie: "Nieznany Igor", umowa: "?", od: null, do: null },             // no contract, no dates: report only
  ] },                                                                              // Anna: not in wFirma -> task
  { nip: C, nazwa: null, wfirma_id: 2, pracownicy: [{ nazwisko_imie: "Nowy Cezary", umowa: "Z", od: "2026-11-01", do: za(300) }] }, // firm not a client
] };
const opts = { sanitizeOps: false, sanitizeResources: false };

Deno.test("dostęp i format: bez klucza 403, zła lista 400 z opisem błędów", opts, async () => {
  assertEquals((await wolaj({ action: "wczytaj", dane: LISTA }, "")).http, 403);
  assertEquals((await wolaj({ action: "wczytaj", dane: LISTA }, "cron-zly-xx")).http, 403);
  const z = await wolaj({ action: "wczytaj", dane: { ...LISTA, firmy: [{ nip: "123", pracownicy: [] }] } });
  assertEquals([z.http, z.bledy], [400, ["firmy[0].nip: nieprawidłowy NIP."]]);
  assertEquals((await wolaj({ action: "inna", dane: LISTA })).http, 400);
});

Deno.test("próba (dry): plan bez żadnego zapisu", opts, async () => {
  const przed = JSON.stringify(T);
  const r = await wolaj({ action: "wczytaj", dane: LISTA, dry: true });
  assertEquals(r.http, 200);
  assertEquals(JSON.stringify(T), przed);
  assertEquals(r.podsumowanie, { roznic: { inna_data: 1, brak_w_portalu: 2, archiwum_aktywny: 1, organ: 1, umowa_nieznana: 1, brak_w_wfirma: 1 }, kart: 2, zadan: 2, zamknij: 0, klientow: 1, raport: 3 });
  assertEquals(r.plan.karty.map((k: Any) => k.osoba).sort(), ["Nowa Halina", "Nowy Cezary"]);
  assertEquals(r.plan.klienci, [C]);
  assertEquals(naZewnatrz, []);
});

Deno.test("wczytanie: karty, nowy klient z rejestru, zadania dla kadrowej firmy, różnice zapisane; archiwum nietknięte", opts, async () => {
  const arch = JSON.stringify(T.zatrudnienie_zgloszenia[2]);
  const r = await wolaj({ action: "wczytaj", dane: LISTA, kto: "operator" });
  assertEquals([r.http, r.utworzono_kart, r.nowych_zadan], [200, 2, 2]);
  // the card as the Rejestr keeps people: surname split, contract mapped, imported (no ZUS-deadline tasks)
  const h = T.zatrudnienie_zgloszenia.find((x) => x.worker_name === "Halina Nowa");
  assertEquals([h.status, h.payload.z_nip, h.payload.z_nazwa, h.payload.p_nazwisko, h.payload.u_typ, h.payload.u_umowa, h.payload.u_bezterminowo, h.payload._import.zrodlo], ["zatrudniony", A, "TEST PORTALU Przykładowa Sp. z o.o.", "Nowa", "praca", "umowa o pracę", true, "wfirma"]);
  // the employer outside Baza klientów: added from the register like the scans do, marked as coming from wFirma
  const c = T.zatrudnienie_zgloszenia.find((x) => x.worker_name === "Cezary Nowy");
  assertEquals([T.klienci_baza.some((k) => k.nip === C), T.klienci_ze_skanow.find((k) => k.nip === C)?.zrodlo_nip, c.payload.z_nazwa], [true, "wfirma", "TRZECIA FIRMA TESTOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ"]);
  // tasks: for the HR person of the firm (alias in Baza klientów), titles without names
  assertEquals(T.portal_zadania.map((z) => [z.klucz, z.assignee, z.zrodlo, z.created_by, z.status]).sort(), [
    [`wfirma:${A}:brak:${W(1)}`, "kadrowa@example.test", "system", "system", "nowe"], [`wfirma:${A}:data:${W(2)}:${za(400)}`, "kadrowa@example.test", "system", "system", "nowe"]].sort());
  assert(T.portal_zadania.every((z) => !/Anna|Jan|Testowy|Przykładowa Anna/.test(z.tytul) && z.opis.length > 20));
  // nothing else was changed: archived card, Jan's end date
  assertEquals([JSON.stringify(T.zatrudnienie_zgloszenia[2]), T.zatrudnienie_zgloszenia[1].payload.u_do], [arch, "2027-01-31"]);
  // the list and its differences, for the import page
  assertEquals([T.wfirma_migawki.length, T.wfirma_migawki[0].kto, T.wfirma_migawki[0].podsumowanie.kart], [1, "operator", 2]);
  assertEquals(T.wfirma_roznice.map((x) => [x.rodzaj, x.dzialanie, x.wynik]).sort(), [
    ["archiwum_aktywny", "tylko_raport", "karta w archiwum — nie zmieniana"], ["brak_w_portalu", "karta", "utworzono kartę"], ["brak_w_portalu", "karta", "utworzono kartę"],
    ["brak_w_wfirma", "zadanie", "utworzono zadanie"], ["inna_data", "zadanie", "utworzono zadanie"], ["organ", "tylko_raport", "członek organu — nie jest pracownikiem, karty nie tworzy się"],
    ["umowa_nieznana", "tylko_raport", "w wFirma brak rodzaju umowy i dat — karty ani zadania nie utworzono"]].sort());
  assert(!T.zatrudnienie_zgloszenia.some((x) => /Igor/.test(x.worker_name)) && !T.portal_zadania.some((z) => /Igor/.test(z.opis)));
  // the client history names the comparison with wFirma, not the scans
  assert(/^system: wFirma \(dodany automatycznie z porównania z wFirma\) \(\d{4}-\d\d-\d\d\)$/.test(T.klienci_zmiany[0].kto), T.klienci_zmiany[0].kto);
  assert(T.wfirma_roznice.find((x) => x.rodzaj === "brak_w_portalu" && x.osoba === "Nowa Halina").worker_id === h.id);
});

Deno.test("ponowne wczytanie tej samej listy: nic nowego; rozwiązana różnica zamyka zadanie; stare listy usuwane", opts, async () => {
  const kart = T.zatrudnienie_zgloszenia.length, zad = T.portal_zadania.length;
  const r = await wolaj({ action: "wczytaj", dane: LISTA });
  assertEquals([r.utworzono_kart, r.nowych_zadan, T.zatrudnienie_zgloszenia.length, T.portal_zadania.length, T.wfirma_migawki.length], [0, 0, kart, zad, 1]);
  assertEquals(T.wfirma_roznice.filter((x) => x.dzialanie === "karta").length, 0); // the people have cards now
  // HR archives Anna: her task closes itself on the next list; a task of a firm outside the list stays open
  T.zatrudnienie_zgloszenia[0].status = "archiwum";
  T.portal_zadania.push({ id: W(999), klucz: `wfirma:${X}:brak:${W(4)}`, status: "nowe" });
  const nowa = { ...LISTA, pobrano_at: new Date(Date.now() - 1000).toISOString() };
  const r2 = await wolaj({ action: "wczytaj", dane: nowa });
  assertEquals(r2.zamknij, 1);
  assertEquals(T.portal_zadania.find((z) => z.klucz === `wfirma:${A}:brak:${W(1)}`).status, "zrobione");
  assertEquals(T.portal_zadania.find((z) => z.klucz === `wfirma:${X}:brak:${W(4)}`).status, "nowe");
  assertEquals(T.wfirma_migawki.length, 2);
  // retention: the 8 newest lists only
  for (let i = 2; i <= 9; i++) await wolaj({ action: "wczytaj", dane: { ...LISTA, pobrano_at: new Date(Date.now() - i * 1000).toISOString() } });
  assertEquals(T.wfirma_migawki.length, 8);
  assert(T.wfirma_roznice.every((x) => T.wfirma_migawki.some((m) => m.id === x.migawka_id)));
  assertEquals(naZewnatrz, []);
});
