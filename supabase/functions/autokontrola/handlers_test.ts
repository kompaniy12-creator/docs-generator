// deno test -A supabase/functions/autokontrola/handlers_test.ts
// The function against an in-memory database (a small PostgREST stand-in). Checks that it only reads the submission,
// writes nothing but the autokontrola_* tables, stores a result only when it changes, empties the queue, and answers
// staff and the scheduler with the right keys. Nothing leaves the process; fictional people and firms only.
import { assert, assertEquals } from "jsr:@std/assert@1";

// deno-lint-ignore no-explicit-any
type Any = any;
Deno.env.set("SUPABASE_URL", "http://db.test");
Deno.env.set("SUPABASE_ANON_KEY", "anon");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
Deno.env.set("CRON_KEY", "cron-testowy");

function pesel(base10: string) { const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]; let s = 0; for (let i = 0; i < 10; i++) s += w[i] * +base10[i]; return base10 + ((10 - s % 10) % 10); }
const A = "5260001246", B = "1234563218";
const W = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const P1 = pesel("9001011234");
const dane = (o: Any = {}) => ({
  u_typ: "zlecenie", u_stanowisko: "magazynier", u_miejsce: "Testowo", u_od: "2099-01-05", u_do: "2099-03-31", u_stawka: "", u_minimalna: true, u_godziny_zmienne: true,
  z_nazwa: "Przykładowa Sp. z o.o.", z_nip: A, z_ulica: "ul. Fikcyjna 1", z_kod: "00-950", z_miasto: "Testowo", z_email: "biuro@example.com",
  p_imiona: "Jan", p_nazwisko: "Testowy", p_obywatelstwo: "polskie", p_dataur: "1990-01-01", p_miejsceur: "Testowo", p_pesel: P1, p_dowod: "ABC123456",
  a_ulica: "Przykładowa", a_nrdom: "1", a_kod: "00-001", a_miejscowosc: "Testowo", m_same: true, p_email: "jan@example.com", p_gotowka: true, p_nfz: "OW NFZ", p_us: "US Testowo",
  documents: [{ cat: "tozsamosc", path: "f/tozsamosc/1.jpg" }], potw_skany: "2099-01-01T00:00:00Z", potw_rodo: "2099-01-01T00:00:00Z", ...o,
});
const T: Record<string, Any[]> = {
  zatrudnienie_zgloszenia: [
    { id: W(1), status: "nowe", created_at: "2099-01-01T08:00:00Z", payload: dane() },
    { id: W(2), status: "sprawdzone", created_at: "2099-01-01T09:00:00Z", payload: dane({ z_nip: B, a_kod: "00001", p_pesel: pesel("8502021234"), p_dataur: "1985-02-02", p_dowod: "XYZ987654" }) },
    { id: W(3), status: "zatrudniony", created_at: "2098-01-01T09:00:00Z", payload: dane({ p_dowod: "QQQ111111" }) },  // the same PESEL as W(1), employed at A
  ],
  zatrudnienie_oryginaly: [
    { zgloszenie_id: W(1), stan: "oryginal", payload: dane(), status: "nowe", zrodlo: "formularz", zapisano_at: "2099-01-01T08:00:00Z" },
    { zgloszenie_id: W(2), stan: "oryginal", payload: dane({ z_nip: B, a_kod: "00001", p_pesel: pesel("8502021234"), p_dataur: "1985-02-02", p_dowod: "XYZ987654" }), status: "nowe", zrodlo: "formularz", zapisano_at: "2099-01-01T09:00:00Z" },
    { zgloszenie_id: W(3), stan: "nieznany", payload: null, status: null, zrodlo: "sprzed_zapisu", zapisano_at: "2098-01-01T09:00:00Z" },
  ],
  zatrudnienie_zmiany: [
    { id: 1, zgloszenie_id: W(2), at: "2099-01-01T10:00:00Z", rodzaj: "dane", klucz: "a_kod", przed: "00001", po: "00-001", kto: "kadrowa@example.test" },
    { id: 2, zgloszenie_id: W(2), at: "2099-01-01T10:05:00Z", rodzaj: "status", klucz: "status", przed: "nowe", po: "sprawdzone", kto: "kadrowa@example.test" },
  ],
  portal_stawki: [{ valid_from: "2026-01-01", min_wage: 4806, min_hourly: 31.4 }],
  portal_klienci: [{ id: A, dane: { nazwa: "Przykładowa Sp. z o.o.", nip: A, email: "biuro@przykladowa.example" } }, { id: B, dane: { nazwa: "Druga Testowa", nip: B, email: "" } }],
  klienci_baza: [{ id: A, nip: A, status: "obslugiwany" }, { id: B, nip: B, status: "obslugiwany" }],
  windykacja_sprawy: [{ klient: B, status: "zablokowany", blokada_kwota: 100, zablokowano_at: "2098-12-01T00:00:00Z" }],
  windykacja_wyjatki: [],
  klient_wzory: [{ nip: A, typ: "zlecenie", rodzaj: "umowa", nazwa: "Magazynier", slowa: [], domyslny: false, status: "aktywny", stawka: null }],
  autokontrola_wyniki: [], autokontrola_porownania: [], autokontrola_kolejka: [],
};
const USERS: Record<string, Any> = {
  kadry: { email: "kadrowa@example.test", app_metadata: { portal: true, portal_sections: ["kadry"] } },
  bez: { email: "bez@example.test", app_metadata: { portal: true, portal_sections: ["kadry"], portal_wylaczone: ["kadry.zgloszenia"] } },
  ksieg: { email: "ksieg@example.test", app_metadata: { portal: true, portal_sections: ["onboarding"] } },
};
const zapisy: string[] = [], naZewnatrz: string[] = [];
let seq = 0;
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
function wartosc(r: Any, k: string) { const m = /^(\w+)->>(\w+)$/.exec(k); return m ? r[m[1]]?.[m[2]] : r[k]; }
function warunek(r: Any, k: string, v: string): boolean {
  if (k === "or") return v.slice(1, -1).split(",").some((c) => { const i = c.lastIndexOf(".", c.lastIndexOf(".") - 1); return warunek(r, c.slice(0, i), c.slice(i + 1)); });
  const i = v.indexOf("."), op = v.slice(0, i), arg = v.slice(i + 1), x = wartosc(r, k);
  if (op === "eq") return String(x ?? "") === arg;
  if (op === "neq") return String(x) !== arg;
  if (op === "ilike") return String(x ?? "").toLowerCase() === arg.toLowerCase();
  if (op === "lte") return Number(x) <= Number(arg);
  if (op === "in") return arg.slice(1, -1).split(",").includes(String(x));
  if (op === "is") return arg === "null" ? x == null : String(x) === arg;
  throw new Error("operator " + k + "=" + v);
}
function wybierz(r: Any, select: string | null) {
  if (!select || select === "*") return { ...r };
  const o: Any = {};
  for (const c of select.split(",")) {
    const m = /^(\w+):(\w+)->>(\w+)$/.exec(c);
    if (m) o[m[1]] = r[m[2]]?.[m[3]] ?? null; else o[c] = r[c] ?? null;
  }
  return o;
}
// deno-lint-ignore require-await
globalThis.fetch = (async (input: Any, init: Any = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url), method = (init.method ?? "GET").toUpperCase();
  if (url.host === "db.test" && url.pathname === "/auth/v1/user") {
    const u = USERS[String(new Headers(init.headers).get("Authorization") ?? "").replace("Bearer ", "")];
    return u ? J(u) : J({}, 401);
  }
  if (url.host !== "db.test" || !url.pathname.startsWith("/rest/v1/")) { naZewnatrz.push(url.href); return J({}, 500); }
  const tab = url.pathname.slice(9);
  if (!(tab in T)) return J({ message: "no table " + tab }, 404);
  const filtry = [...url.searchParams].filter(([k]) => !["select", "order", "limit", "on_conflict"].includes(k));
  const pasuje = (r: Any) => filtry.every(([k, v]) => warunek(r, k, v));
  if (method !== "GET") zapisy.push(method + " " + tab);
  if (method === "GET") {
    let rows = T[tab].filter(pasuje);
    const ord = url.searchParams.get("order");
    if (ord) { const [k, d] = ord.split("."); rows = rows.slice().sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (d === "desc" ? -1 : 1)); }
    const lim = url.searchParams.get("limit");
    if (lim) rows = rows.slice(0, Number(lim));
    return J(rows.map((r) => wybierz(r, url.searchParams.get("select"))));
  }
  if (method === "POST") {
    const body = JSON.parse(init.body), lista = Array.isArray(body) ? body : [body];
    for (const x of lista) {
      if (tab === "autokontrola_porownania") { const i = T[tab].findIndex((y) => y.zgloszenie_id === x.zgloszenie_id); if (i >= 0) T[tab][i] = { ...T[tab][i], ...x }; else T[tab].push(x); }
      else T[tab].push({ id: ++seq, at: new Date().toISOString(), ...x });
    }
    return new Response(null, { status: 201 });
  }
  if (method === "DELETE") { T[tab] = T[tab].filter((r) => !pasuje(r)); return new Response(null, { status: 204 }); }
  return J({ message: "method" }, 405);
}) as typeof fetch;

let handler: (r: Request) => Promise<Response>;
(Deno as Any).serve = (h: Any) => { handler = h; return {}; };
await import("./index.ts");
async function call(body: Any, kto?: string, cron = false) {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (kto) h.Authorization = "Bearer " + kto;
  if (cron) h["x-cron-key"] = "cron-testowy";
  const r = await handler(new Request("http://f.test/autokontrola", { method: "POST", headers: h, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
}
const wyniki = (id: string, rodzaj = "biezacy") => T.autokontrola_wyniki.filter((x) => x.zgloszenie_id === id && x.rodzaj === rodzaj);
const kody = (x: Any) => x.problemy.map((p: Any) => p.kod);

Deno.test("cron 'kolejka': every queued submission checked, the queue emptied, nothing else written", async () => {
  T.autokontrola_kolejka.push({ id: 101, zgloszenie_id: W(1) }, { id: 102, zgloszenie_id: W(2) }, { id: 103, zgloszenie_id: W(1) });
  const r = await call({ action: "kolejka" }, undefined, true);
  assertEquals(r.status, 200);
  assertEquals(r.body, { sprawdzono: 2, bledy: 0 });
  assertEquals(T.autokontrola_kolejka.length, 0);
  assert(zapisy.every((z) => /autokontrola_/.test(z)), zapisy.join(";"));
  assertEquals(naZewnatrz, []);

  // W(1): complete, a matching firm template, the same person already employed at the firm -> gotowe with a warning
  const b1 = wyniki(W(1))[0];
  assertEquals(b1.werdykt, "gotowe", JSON.stringify(b1.problemy));
  assert(kody(b1).includes("duplikat_zatrudniony") && kody(b1).includes("wzor_klienta"));
  assertEquals(wyniki(W(1), "oryginal").length, 1);
  // W(2): client blocked for debt, a bad postal code in the original -> blokada; HR corrected the code
  const b2 = wyniki(W(2), "oryginal")[0];
  assertEquals(b2.werdykt, "blokada");
  assert(kody(b2).includes("klient_zadluzenie") && kody(b2).includes("kod_pocztowy") && kody(b2).includes("email_firmy_brak") === false);
  const c2 = T.autokontrola_porownania.find((x) => x.zgloszenie_id === W(2));
  assertEquals([c2.wynik, c2.trafione], ["w_toku", ["a_kod"]]);
  assertEquals(T.autokontrola_porownania.find((x) => x.zgloszenie_id === W(1)).wynik, "w_toku");
  // stored problems carry no value of the submission
  const tekst = JSON.stringify(T.autokontrola_wyniki.map((x) => [x.problemy, x.odcisk]).concat(T.autokontrola_porownania.map(({ zgloszenie_id: _, ...x }) => x)));
  for (const v of [P1, "Testowy", "ABC123456", "biuro@example.com", "00001"]) assert(!tekst.includes(v), v);
});

Deno.test("a second run with nothing changed stores no new row; a change of the data does", async () => {
  const n = T.autokontrola_wyniki.length;
  T.autokontrola_kolejka.push({ id: 104, zgloszenie_id: W(1) });
  await call({ action: "kolejka" }, undefined, true);
  assertEquals(T.autokontrola_wyniki.length, n);
  T.zatrudnienie_zgloszenia[0].payload = { ...T.zatrudnienie_zgloszenia[0].payload, p_email: "" };
  T.autokontrola_kolejka.push({ id: 105, zgloszenie_id: W(1) });
  await call({ action: "kolejka" }, undefined, true);
  const b = wyniki(W(1));
  assertEquals(b.length, 2);
  assertEquals(b[1].werdykt, "do_sprawdzenia");
  assertEquals(wyniki(W(1), "oryginal").length, 1, "the original is judged once per rules version");
});

Deno.test("the comparison follows HR: sent after correcting the flagged code = zgodne", async () => {
  T.zatrudnienie_zmiany.push({ id: 3, zgloszenie_id: W(2), at: "2099-01-01T11:00:00Z", rodzaj: "status", klucz: "status", przed: "sprawdzone", po: "wyslane", kto: "kadrowa@example.test" });
  T.zatrudnienie_zgloszenia[1].status = "wyslane";
  T.autokontrola_kolejka.push({ id: 106, zgloszenie_id: W(2) });
  await call({ action: "kolejka" }, undefined, true);
  const c = T.autokontrola_porownania.find((x) => x.zgloszenie_id === W(2));
  // the debt block is a decision rule: sending anyway is not measured as a false alarm of the data
  assertEquals([c.wynik, c.akcja, c.werdykt_auto], ["zgodne", "wyslane", "blokada"]);
});

Deno.test("cron 'noc' checks the open submissions; a submission without its original compares as brak_oryginalu", async () => {
  const r = await call({ action: "noc" }, undefined, true);
  assertEquals(r.status, 200);
  assertEquals(r.body.bledy, 0);
  assert(r.body.sprawdzono >= 2);
  T.autokontrola_kolejka.push({ id: 107, zgloszenie_id: W(3) });
  await call({ action: "kolejka" }, undefined, true);
  assertEquals(T.autokontrola_porownania.find((x) => x.zgloszenie_id === W(3)).wynik, "brak_oryginalu");
});

Deno.test("staff: 'sprawdz' with kadry.zgloszenia; refused without the key, another section, no token, bad id, a wrong cron key", async () => {
  const ok = await call({ action: "sprawdz", id: W(1) }, "kadry");
  assertEquals(ok.status, 200);
  assertEquals(ok.body.werdykt, "do_sprawdzenia");
  assertEquals((await call({ action: "sprawdz", id: W(1) }, "bez")).status, 403);
  assertEquals((await call({ action: "sprawdz", id: W(1) }, "ksieg")).status, 403);
  assertEquals((await call({ action: "sprawdz", id: W(1) })).status, 403);
  assertEquals((await call({ action: "sprawdz", id: "x" }, "kadry")).status, 400);
  assertEquals((await call({ action: "sprawdz", id: W(9) }, "kadry")).status, 404);
  assertEquals((await call({ action: "kolejka" }, "kadry")).status, 400, "staff cannot run the queue");
  const zly = await handler(new Request("http://f.test/autokontrola", { method: "POST", headers: { "x-cron-key": "zly-klucz-xx" }, body: JSON.stringify({ action: "kolejka" }) }));
  assertEquals(zly.status, 403);
  assert(zapisy.every((z) => /autokontrola_/.test(z)), "never writes a submission");
});
