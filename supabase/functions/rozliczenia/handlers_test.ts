// deno test -A supabase/functions/rozliczenia/handlers_test.ts
// The function against an in-memory database (a small PostgREST stand-in with the lock of closed months, the unique
// keys and the generated amounts) and an in-memory wFirma. Nothing leaves the process; fictional people and firms only.
import { assert, assertEquals } from "jsr:@std/assert@1";

// deno-lint-ignore no-explicit-any
type Any = any;
Deno.env.set("SUPABASE_URL", "http://db.test");
Deno.env.set("SUPABASE_ANON_KEY", "anon");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
Deno.env.set("CRON_KEY", "cron-testowy");
Deno.env.set("ROZLICZENIA_START", "2026-11");
for (const k of ["WFIRMA_ACCESS_KEY", "WFIRMA_SECRET_KEY", "WFIRMA_APP_KEY", "WFIRMA_COMPANY_ID"]) Deno.env.delete(k);

const A = "5260001246", B = "1234567802";
const W = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const karta = (n: number, p: Any, status = "zatrudniony") => ({ id: W(n), status, created_at: "2026-10-01T00:00:00Z", worker_name: null,
  payload: { z_nip: A, z_nazwa: "Przykładowa Sp. z o.o.", p_imiona: "Jan", p_nazwisko: "Testowy" + n, p_obywatelstwo: "polskie", k_zus: "2026-10-01", p_pesel: "85010112345", a_ulica: "Tajna 1", ...p } });
const T: Record<string, Any[]> = {
  zatrudnienie_zgloszenia: [karta(1, { u_od: "2026-11-03", u_typ: "praca" }), karta(2, { u_od: "2026-01-01" }), karta(3, { u_od: "2026-11-10", z_nip: B, z_nazwa: "Druga Testowa" })],
  portal_zadania: [], klienci_obsluga: [{ id: A, nip: A, nazwa: "Przykładowa Sp. z o.o.", status: "obslugiwany", koniec_od: null, zakres_kadry: true }],
  rozliczenia_cennik: [["obsluga", 50, "2026-01-01"], ["zatrudnienie", 50, "2026-01-01"], ["uop", 80, "2026-02-01"], ["powiadomienie", 100, "2026-01-01"],
    ["oswiadczenie", 150, "2026-01-01"], ["zezwolenie", 250, "2026-01-01"], ["dodatkowe", null, "2026-01-01"]].map(([u, n, od]) => ({ usluga: u, klient: null, netto: n, vat_stawka: 23, wazna_od: od, wazna_do: null })),
  rozliczenia_pozycje: [], rozliczenia_miesiace: [], rozliczenia_klienci: [], rozliczenia_partner: [], rozliczenia_kolejka: [],
  // the clients base: A has an e-mail, B none
  portal_klienci: [{ id: A, dane: { nazwa: "Przykładowa Sp. z o.o.", email: "biuro@przykladowa.example; druga@przykladowa.example" } }, { id: B, dane: { nazwa: "Druga Testowa", email: "" } }],
  maile_wyslane: [], maile_pliki: [],
};
const USERS: Record<string, Any> = {
  kadry: { email: "kadrowa@example.test", app_metadata: { portal: true, portal_sections: ["kadry"] } },
  podglad: { email: "podglad@example.test", app_metadata: { portal: true, portal_sections: ["kadry"], portal_wylaczone: ["kadry.rozliczenia.edycja", "kadry.rozliczenia.zatwierdzanie", "kadry.rozliczenia.wfirma", "kadry.rozliczenia.raport"] } },
  bez: { email: "bez@example.test", app_metadata: { portal: true, portal_sections: ["kadry"], portal_wylaczone: ["kadry.rozliczenia"] } },
  ksieg: { email: "ksieg@example.test", app_metadata: { portal: true, portal_sections: ["onboarding"] } },
  admin: { email: "szef@example.test", app_metadata: { portal: true, portal_admin: true } },
};
const naZewnatrz: string[] = [], wf: { akcja: string; body: Any }[] = [];
const PLIKI = new Map<string, string>(); // Storage: path -> text
const WF_FAKTURY: Any[] = [];
let wfAwaria = false;
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const r2 = (x: number) => Math.round(x * 100 + Math.sign(x) * 1e-9) / 100;
function kwoty(l: Any) { const n = r2(Number(l.ilosc) * Number(l.cena_netto)), v = r2(n * l.vat_stawka / 100); return { ...l, netto: n.toFixed(2), vat: v.toFixed(2), brutto: (n + v).toFixed(2) }; }
function wartosc(r: Any, k: string) { return r[k]; }
function warunek(r: Any, k: string, v: string): boolean {
  // or=(a.op.x,b.op.y) — the parts here never hold a comma
  if (k === "or") return v.slice(1, -1).split(",").some((c) => { const j = c.indexOf("."); return warunek(r, c.slice(0, j), c.slice(j + 1)); });
  const i = v.indexOf("."), op = v.slice(0, i), arg = v.slice(i + 1), x = wartosc(r, k);
  if (op === "eq") return String(x ?? "") === arg || (k === "miesiac" && String(x) === arg);
  if (op === "neq") return String(x) !== arg;
  if (op === "is") return arg === "null" ? x == null : String(x) === arg;
  if (op === "gte") return String(x) >= arg;
  if (op === "lte") return Number(x) <= Number(arg);
  if (op === "lt") return x != null && String(x) < arg.replace(/^"|"$/g, "");
  if (op === "in") return arg.slice(1, -1).split(",").map((s) => s.replace(/^"|"$/g, "")).includes(String(x));
  if (op === "like") return new RegExp("^" + arg.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(String(x ?? ""));
  throw new Error("operator " + k + "=" + v);
}
// select with aliases: "q0:payload->z_nip", "od:wazna_od"
function wybierz(r: Any, select: string | null) {
  if (!select || select === "*") return { ...r };
  const o: Any = {};
  for (const c of select.split(",")) {
    const m = /^(\w+):(\w+)->>?(\w+)$/.exec(c), a = /^(\w+):(\w+)$/.exec(c);
    if (m) o[m[1]] = r[m[2]]?.[m[3]] ?? null; else if (a) o[a[1]] = r[a[2]] ?? null; else o[c] = r[c] ?? null;
  }
  return o;
}
const zamkniety = (k: string, m: string) => T.rozliczenia_miesiace.some((x) => x.klient === k && x.miesiac === m && x.status !== "draft");
const LOCK = () => J({ code: "55000", message: "Miesiąc zamknięty" }, 400);
const KLUCZE_PK: Record<string, string[]> = { rozliczenia_pozycje: ["klucz"], rozliczenia_miesiace: ["klient", "miesiac"], rozliczenia_klienci: ["klient"], rozliczenia_partner: ["klient"], portal_zadania: ["klucz"] };
// deno-lint-ignore require-await
globalThis.fetch = (async (input: Any, init: Any = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url), h = new Headers(init.headers ?? {}), metoda = String(init.method ?? "GET").toUpperCase();
  if (url.host === "api2.wfirma.pl") {
    const akcja = url.pathname.slice(1), body = JSON.parse(init.body);
    wf.push({ akcja, body });
    assertEquals([h.get("accessKey"), h.get("appKey"), url.searchParams.get("company_id")], ["a-testowy", "app-testowy", "999"]);
    if (wfAwaria) return J({ status: { code: "ERROR" } });
    if (akcja === "invoices/find") { const v = body.invoices.parameters.conditions.condition.value; const f = WF_FAKTURY.filter((x) => x.id_external === v); return J({ invoices: Object.fromEntries(f.map((x, i) => [String(i), { invoice: x }])), status: { code: "OK" } }); }
    if (akcja === "contractors/find") { const v = body.contractors.parameters.conditions.condition.value; return J({ contractors: v === A || v === "7777777777" ? { "0": { contractor: { id: "501", nip: v } } } : {}, status: { code: "OK" } }); }
    if (akcja === "invoices/add") { const inv = { ...body.invoices["0"].invoice, id: String(9000 + WF_FAKTURY.length), fullnumber: "" }; WF_FAKTURY.push(inv); return J({ invoices: { "0": { invoice: inv } }, status: { code: "OK" } }); }
    return J({ status: { code: "ACTION NOT FOUND" } });
  }
  if (url.host !== "db.test") { naZewnatrz.push(url.host); throw new Error("nieoczekiwane żądanie: " + url.host); }
  if (url.pathname.startsWith("/storage/v1/object/")) {
    assertEquals(h.get("Authorization"), "Bearer service");
    PLIKI.set(url.pathname.slice("/storage/v1/object/".length), typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body));
    return J({ Key: url.pathname });
  }
  if (url.pathname === "/auth/v1/user") { const u = USERS[(h.get("Authorization") ?? "").replace("Bearer ", "")]; return u ? J(u) : J({}, 401); }
  assertEquals(h.get("Authorization"), "Bearer service");
  const nazwa = url.pathname.slice("/rest/v1/".length);
  if (nazwa === "rpc/portal_pracownik_domyslny") return J("kadrowa@example.test");
  if (nazwa.startsWith("rpc/")) return J(null);
  const tab = T[nazwa]; if (!tab) throw new Error("tabela " + nazwa);
  const filtry = [...url.searchParams.entries()].filter(([k]) => !["select", "order", "limit", "on_conflict"].includes(k));
  const pasuje = (r: Any) => filtry.every(([k, v]) => warunek(r, k, v));
  const prefer = h.get("Prefer") ?? "";
  if (metoda === "GET") {
    let out = tab.filter(pasuje);
    const lim = url.searchParams.get("limit"); if (lim) out = out.slice(0, Number(lim));
    const range = h.get("Range"); if (range) { const [a, b] = range.split("-").map(Number); out = out.slice(a, b + 1); }
    return J(out.map((r) => wybierz(r, url.searchParams.get("select"))));
  }
  if (metoda === "POST") {
    const rows = [].concat(JSON.parse(init.body)), pk = KLUCZE_PK[nazwa] ?? ["id"], dodane: Any[] = [];
    for (const r0 of rows as Any[]) {
      let r: Any = { id: crypto.randomUUID(), wylaczona: false, status: nazwa === "rozliczenia_miesiace" ? "draft" : undefined, ...r0 };
      if (nazwa === "rozliczenia_pozycje") { if (zamkniety(r.klient, r.miesiac)) return LOCK(); r = kwoty(r); }
      if (nazwa === "rozliczenia_miesiace" && r.status !== "draft") return LOCK();
      const jest = tab.find((x) => pk.every((k) => x[k] === r[k]));
      if (jest) {
        if (prefer.includes("ignore-duplicates")) continue;
        if (prefer.includes("merge-duplicates")) { Object.assign(jest, r0); continue; }
        return J({ code: "23505" }, 409);
      }
      tab.push(r); dodane.push(r);
    }
    return J(prefer.includes("return=representation") ? dodane : [], 201);
  }
  if (metoda === "PATCH") {
    const zm = JSON.parse(init.body), cel = tab.filter(pasuje);
    for (const r of cel) {
      if (nazwa === "rozliczenia_pozycje" && zamkniety(r.klient, r.miesiac)) return LOCK();
      if (nazwa === "rozliczenia_miesiace" && r.status === "zafakturowany" && zm.status && zm.status !== "zafakturowany") return LOCK();
      const bylo = r.status;
      Object.assign(r, zm);
      if (nazwa === "rozliczenia_pozycje") Object.assign(r, kwoty(r));
      if (nazwa === "rozliczenia_miesiace" && bylo === "draft" && r.status === "zatwierdzony") {
        const l = T.rozliczenia_pozycje.filter((p) => p.klient === r.klient && p.miesiac === r.miesiac && !p.wylaczona);
        const n = l.reduce((a, p) => a + Math.round(Number(p.netto) * 100), 0), v = l.reduce((a, p) => a + Math.round(Number(p.vat) * 100), 0);
        Object.assign(r, { netto: (n / 100).toFixed(2), vat: (v / 100).toFixed(2), brutto: ((n + v) / 100).toFixed(2) });
      }
    }
    return J(prefer.includes("return=representation") ? cel : [], 200);
  }
  if (metoda === "DELETE") {
    for (const r of tab.filter(pasuje)) { if (nazwa === "rozliczenia_pozycje" && zamkniety(r.klient, r.miesiac)) return LOCK(); tab.splice(tab.indexOf(r), 1); }
    return new Response(null, { status: 204 });
  }
  throw new Error(metoda);
}) as typeof fetch;

let handler: (r: Request) => Promise<Response>;
(Deno as Any).serve = (h: Any) => { handler = h; return {}; };
const mod = await import("./index.ts");
const wyslane: Any[] = [];
mod.poczta.wyslij = (m: Any) => { wyslane.push(m); return Promise.resolve({ messageId: "<test@td-group.pl>" }); };
async function wolaj(kto: string | null, body: Any, cron = false) {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (kto) h.Authorization = "Bearer " + kto;
  if (cron) h["x-cron-key"] = "cron-testowy";
  const r = await handler(new Request("http://f.test/rozliczenia", { method: "POST", headers: h, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
}
const poz = (k = A) => T.rozliczenia_pozycje.filter((x) => x.klient === k && x.miesiac === "2026-11-01");

Deno.test("dostęp: bez sekcji Kadry, bez klucza strony, bez klucza akcji, partner tylko dla administratora, cron tylko z kluczem", async () => {
  assertEquals((await wolaj(null, { action: "miesiac", miesiac: "2026-11" })).status, 403);
  assertEquals((await wolaj("ksieg", { action: "miesiac", miesiac: "2026-11" })).status, 403);
  const bez = await wolaj("bez", { action: "miesiac", miesiac: "2026-11" });
  assertEquals([bez.status, bez.body.klucz], [403, "kadry.rozliczenia"]);
  assertEquals((await wolaj("podglad", { action: "przelicz", miesiac: "2026-11" })).body.klucz, "kadry.rozliczenia.edycja");
  assertEquals((await wolaj("podglad", { action: "zatwierdz", miesiac: "2026-11", klient: A })).body.klucz, "kadry.rozliczenia.zatwierdzanie");
  assertEquals((await wolaj("kadry", { action: "partner", klient: A, udzial: 40 })).status, 403);
  assertEquals((await wolaj("kadry", { action: "noc" })).status, 403);
  assertEquals((await wolaj(null, { action: "kolejka" })).status, 403);
  assertEquals((await wolaj("kadry", { action: "constructor" })).status, 400);
  assertEquals(T.rozliczenia_pozycje.length, 0);
});

Deno.test("kolejka: przelicza tylko klientów z kolejki, idempotentnie; podgląd nic nie zapisuje", async () => {
  const v = await wolaj("podglad", { action: "miesiac", miesiac: "2026-11" });
  assertEquals(v.status, 200);
  assertEquals(T.rozliczenia_pozycje.length, 0);       // reading never writes
  assert(v.body.klienci.find((k: Any) => k.klient === A).do_przeliczenia > 0);
  assertEquals(v.body.klienci[0].partner, undefined); // not an administrator
  assert(!JSON.stringify(v.body).includes("85010112345") && !JSON.stringify(v.body).includes("Tajna")); // no PESEL, no address
  T.rozliczenia_kolejka.push({ id: 1, klient: A });
  const r = await wolaj(null, { action: "kolejka" }, true);
  assertEquals(r.status, 200);
  assertEquals(poz().map((x) => x.usluga).sort(), ["obsluga", "uop", "zatrudnienie"]);
  assertEquals(poz(B), []);                           // not queued
  assertEquals(T.rozliczenia_kolejka.length, 0);
  T.rozliczenia_kolejka.push({ id: 2, klient: A });
  await wolaj(null, { action: "kolejka" }, true);
  assertEquals(poz().length, 3);                       // the same again: nothing added
  // a worker leaves before November: his line goes on the next pass
  T.zatrudnienie_zgloszenia[1].payload.u_do = "2026-10-31";
  T.rozliczenia_kolejka.push({ id: 3, klient: A });
  await wolaj(null, { action: "kolejka" }, true);
  assertEquals(poz().map((x) => x.usluga).sort(), ["uop", "zatrudnienie"]);
});

Deno.test("ręczna pozycja, zmiana i wyłączenie z powodem; ta sama usługa pracownika nie dwa razy", async () => {
  assertEquals((await wolaj("kadry", { action: "dodaj", miesiac: "2026-11", klient: A, usluga: "dodatkowe", ilosc: 1, opis: "" })).status, 400);
  assertEquals((await wolaj("kadry", { action: "dodaj", miesiac: "2026-11", klient: A, usluga: "dodatkowe", ilosc: 1, opis: "Szkolenie BHP" })).status, 400); // no price
  const d = await wolaj("kadry", { action: "dodaj", miesiac: "2026-11", klient: A, usluga: "dodatkowe", ilosc: 2, cena: "30", opis: "Szkolenie BHP wstępne" });
  assertEquals([d.status, d.body.pozycja.netto, d.body.pozycja.created_by], [200, "60.00", "kadrowa@example.test"]);
  const z = await wolaj("kadry", { action: "dodaj", miesiac: "2026-11", klient: A, usluga: "zezwolenie", zgloszenie_id: W(1), opis: "Wniosek złożony poza formularzem" });
  assertEquals([z.status, z.body.pozycja.cena_netto, z.body.pozycja.klucz], [200, "250.00", `zezwolenie:${W(1)}`]);
  assertEquals((await wolaj("kadry", { action: "dodaj", miesiac: "2026-11", klient: A, usluga: "zezwolenie", zgloszenie_id: W(1), opis: "Drugi raz" })).status, 409);
  assertEquals((await wolaj("kadry", { action: "dodaj", miesiac: "2026-11", klient: B, usluga: "zezwolenie", zgloszenie_id: W(1), opis: "Inna firma" })).status, 400);
  const uop = poz().find((x) => x.usluga === "uop");
  assertEquals((await wolaj("kadry", { action: "zmien", id: uop.id, cena: "70" })).status, 400); // no reason
  assertEquals((await wolaj("kadry", { action: "zmien", id: uop.id, cena: "70", powod: "Rabat uzgodniony z klientem" })).status, 200);
  const zat = poz().find((x) => x.usluga === "zatrudnienie");
  assertEquals((await wolaj("kadry", { action: "wylacz", id: zat.id, powod: "Przedłużenie, nie nowe zatrudnienie" })).status, 200);
  // the queue leaves staff changes alone
  T.rozliczenia_kolejka.push({ id: 4, klient: A });
  await wolaj(null, { action: "kolejka" }, true);
  const po = poz();
  assertEquals(po.find((x) => x.usluga === "uop").cena_netto, "70.00");
  assertEquals(po.find((x) => x.usluga === "zatrudnienie").wylaczona, true);
});

Deno.test("zatwierdzenie zamyka miesiąc; późniejsza zmiana danych = korekta, nie nowe liczby", async () => {
  const z = await wolaj("kadry", { action: "zatwierdz", miesiac: "2026-11", klient: A });
  assertEquals(z.status, 200);
  assertEquals(z.body.netto, "380.00"); // UoP 70 + zezwolenie 250 + BHP 60 (the excluded hiring does not count)
  // the client's report is kept as a file for the client profile
  const plik = PLIKI.get(`rozliczenia-raporty/${A}/2026-11.html`)!;
  assert(plik.startsWith("<!doctype html>") && plik.includes("Szkolenie BHP wstępne") && plik.includes("data:image/png;base64,"));
  assert(!/<script|Przedłużenie, nie nowe|Rabat uzgodniony|https?:\/\/(?!docgenerator\.td-group\.pl)/.test(plik), "bez skryptów, powodów i obcych adresów");
  assertEquals(T.rozliczenia_miesiace.find((x) => x.klient === A).raport_path, `${A}/2026-11.html`);
  assertEquals((await wolaj("kadry", { action: "dodaj", miesiac: "2026-11", klient: A, usluga: "dodatkowe", cena: "1", opis: "Po zamknięciu" })).status, 409);
  const ile = poz().length;
  T.zatrudnienie_zgloszenia.push(karta(4, { u_od: "2026-11-20" }));
  T.rozliczenia_kolejka.push({ id: 5, klient: A });
  await wolaj(null, { action: "kolejka" }, true);
  assertEquals(poz().length, ile);
  const m = T.rozliczenia_miesiace.find((x) => x.klient === A && x.miesiac === "2026-11-01");
  assertEquals([m.status, m.korekta.dodac], ["zatwierdzony", 2]);
  const v = await wolaj("kadry", { action: "miesiac", miesiac: "2026-11" });
  assert(v.body.flagi.some((f: Any) => f.klient === A && f.rodzaj === "korekta"));
});

Deno.test("wFirma: bez konfiguracji odmowa; szkic (normal_draft) tylko raz; potwierdzenie wymagane; błąd zwalnia blokadę", async () => {
  assertEquals((await wolaj("kadry", { action: "faktura", miesiac: "2026-11", klient: A, potwierdzam: true })).status, 503);
  Deno.env.set("WFIRMA_ACCESS_KEY", "a-testowy"); Deno.env.set("WFIRMA_SECRET_KEY", "s-testowy"); Deno.env.set("WFIRMA_APP_KEY", "app-testowy"); Deno.env.set("WFIRMA_COMPANY_ID", "999");
  assertEquals((await wolaj("kadry", { action: "faktura", miesiac: "2026-11", klient: A })).status, 400);
  assertEquals((await wolaj("kadry", { action: "faktura", miesiac: "2026-11", klient: B, potwierdzam: true })).status, 409); // not approved
  wfAwaria = true;
  assertEquals((await wolaj("kadry", { action: "faktura", miesiac: "2026-11", klient: A, potwierdzam: true })).status, 502);
  assertEquals(T.rozliczenia_miesiace.find((x) => x.klient === A).faktura_start, null);
  wfAwaria = false;
  const f = await wolaj("kadry", { action: "faktura", miesiac: "2026-11", klient: A, potwierdzam: true });
  assertEquals([f.status, f.body.wfirma_id, f.body.juz_byl], [200, 9000, false]);
  const inv = WF_FAKTURY[0];
  assertEquals([inv.type, inv.auto_send, inv.id_external, inv.contractor.id], ["normal_draft", 0, `td-rk-${A}-2026-11`, "501"]);
  assertEquals(T.rozliczenia_miesiace.find((x) => x.klient === A).status, "zafakturowany");
  assertEquals((await wolaj("kadry", { action: "faktura", miesiac: "2026-11", klient: A, potwierdzam: true })).status, 409);
  assertEquals(WF_FAKTURY.length, 1);
  assertEquals((await wolaj("kadry", { action: "cofnij", miesiac: "2026-11", klient: A })).status, 409);
  // a lost answer: the draft exists in wFirma, the portal does not know -> found by id_external, not created again
  T.rozliczenia_kolejka.push({ id: 6, klient: B });
  await wolaj(null, { action: "kolejka" }, true);
  await wolaj("kadry", { action: "ustawienia", klient: B, nabywca_nip: "7777777777", nabywca_nazwa: "Spółka Matka Testowa" });
  await wolaj("kadry", { action: "zatwierdz", miesiac: "2026-11", klient: B });
  WF_FAKTURY.push({ id: "8123", id_external: `td-rk-${B}-2026-11`, fullnumber: "", type: "normal_draft" });
  const g = await wolaj("kadry", { action: "faktura", miesiac: "2026-11", klient: B, potwierdzam: true });
  assertEquals([g.status, g.body.wfirma_id, g.body.juz_byl], [200, 8123, true]);
  assertEquals(wf.filter((x) => x.akcja === "invoices/add").length, 1);
  assertEquals(naZewnatrz, []);
});

Deno.test("wFirma: dwóch klientów z tym samym nabywcą = dwa szkice; zawieszona blokada przejmowana po czasie; zatwierdzenie liczy baza", async () => {
  const C = "9999999999", D = "8888888888";
  for (const k of [C, D]) {
    T.rozliczenia_pozycje.push({ id: crypto.randomUUID(), klient: k, miesiac: "2026-10-01", usluga: "dodatkowe", ilosc: "1.00", cena_netto: "33.33", vat_stawka: 23, netto: "33.33", vat: "7.67", brutto: "41.00", zrodlo: "reczna", opis: "Test", klucz: "reczna:" + k, wylaczona: false });
    await wolaj("kadry", { action: "ustawienia", klient: k, nabywca_nip: "7777777777", nabywca_nazwa: "Spółka Matka Testowa" });
    const z = await wolaj("kadry", { action: "zatwierdz", miesiac: "2026-10", klient: k });
    assertEquals([z.status, z.body.brutto], [200, "41.00"]);
  }
  const przed = WF_FAKTURY.length;
  const c = await wolaj("kadry", { action: "faktura", miesiac: "2026-10", klient: C, potwierdzam: true });
  const d = await wolaj("kadry", { action: "faktura", miesiac: "2026-10", klient: D, potwierdzam: true });
  assertEquals([c.status, c.body.juz_byl, d.status, d.body.juz_byl], [200, false, 200, false]);
  assert(c.body.wfirma_id !== d.body.wfirma_id);
  assertEquals(WF_FAKTURY.length, przed + 2);
  // a claim left by a call that died: refused while fresh, taken over when stale (and the draft found, not doubled)
  const E = "6666666666";
  T.rozliczenia_pozycje.push({ id: crypto.randomUUID(), klient: E, miesiac: "2026-10-01", usluga: "dodatkowe", ilosc: "1.00", cena_netto: "10.00", vat_stawka: 23, netto: "10.00", vat: "2.30", brutto: "12.30", zrodlo: "reczna", opis: "Test", klucz: "reczna:" + E, wylaczona: false });
  await wolaj("kadry", { action: "ustawienia", klient: E, nabywca_nip: "7777777777" });
  await wolaj("kadry", { action: "zatwierdz", miesiac: "2026-10", klient: E });
  const mE = T.rozliczenia_miesiace.find((x) => x.klient === E);
  mE.faktura_start = new Date().toISOString();
  assertEquals((await wolaj("kadry", { action: "faktura", miesiac: "2026-10", klient: E, potwierdzam: true })).status, 409);
  WF_FAKTURY.push({ id: "8200", id_external: `td-rk-${E}-2026-10`, fullnumber: "", type: "normal_draft" });
  mE.faktura_start = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  const e = await wolaj("kadry", { action: "faktura", miesiac: "2026-10", klient: E, potwierdzam: true });
  assertEquals([e.status, e.body.wfirma_id, e.body.juz_byl], [200, 8200, true]);
  // un-approval takes the old report away from the client profile
  const F = "5555555555";
  T.rozliczenia_pozycje.push({ id: crypto.randomUUID(), klient: F, miesiac: "2026-10-01", usluga: "dodatkowe", ilosc: "1.00", cena_netto: "10.00", vat_stawka: 23, netto: "10.00", vat: "2.30", brutto: "12.30", zrodlo: "reczna", opis: "Test", klucz: "reczna:" + F, wylaczona: false });
  await wolaj("kadry", { action: "zatwierdz", miesiac: "2026-10", klient: F });
  assert(T.rozliczenia_miesiace.find((x) => x.klient === F).raport_path);
  assertEquals((await wolaj("kadry", { action: "cofnij", miesiac: "2026-10", klient: F })).status, 200);
  assertEquals(T.rozliczenia_miesiace.find((x) => x.klient === F).raport_path, null);
});

Deno.test("noc: zadanie kontroli bieżącego miesiąca; administrator widzi udział partnera", async () => {
  T.zatrudnienie_zgloszenia.push(karta(5, {})); // no start date: a check for the HR officer
  const n = await wolaj(null, { action: "noc" }, true);
  assertEquals(n.status, 200);
  const adm = await wolaj("admin", { action: "miesiac", miesiac: "2026-11" });
  const a = adm.body.klienci.find((k: Any) => k.klient === A);
  assertEquals([a.partner.udzial, a.partner.kwota], [50, "190.00"]);
  assertEquals((await wolaj("admin", { action: "partner", klient: A, udzial: 40 })).status, 200);
  const a2 = (await wolaj("admin", { action: "miesiac", miesiac: "2026-11" })).body.klienci.find((k: Any) => k.klient === A);
  assertEquals(a2.partner.kwota, "152.00");
  assert(T.portal_zadania.length >= 1, "zadanie kontroli");
  for (const z of T.portal_zadania) { assert(/^rozliczenia(-kontrola)?:/.test(z.klucz)); assert(!/Testowy|85010112345/.test(z.opis), "bez danych osobowych"); }
});

Deno.test("raport do klienta: po zatwierdzeniu, potwierdzenie, adres z bazy klientów, rejestr, wpis na miesiącu; bez poczty i bez adresu odmowa", async () => {
  const wolajR = (kto: string, k: string, potw = true) => wolaj(kto, { action: "raport", miesiac: "2026-11", klient: k, potwierdzam: potw });
  assertEquals((await wolajR("podglad", A)).body.klucz, "kadry.rozliczenia.raport");
  assertEquals((await wolajR("kadry", A)).status, 503); // no SMTP_PASS
  Deno.env.set("SMTP_PASS", "haslo-testowe");
  assertEquals((await wolajR("kadry", A, false)).status, 400);
  // B: approved, but no e-mail in the clients base
  assertEquals((await wolajR("kadry", B)).status, 409);
  // a draft month is never sent
  assertEquals((await wolaj("kadry", { action: "raport", miesiac: "2026-12", klient: A, potwierdzam: true })).status, 409);
  assertEquals(wyslane.length, 0);
  const r = await wolajR("kadry", A);
  assertEquals([r.status, r.body.do], [200, "biuro@przykladowa.example"]);
  assertEquals(wyslane.length, 1);
  const m = wyslane[0];
  assertEquals([m.to, m.bcc], ["biuro@przykladowa.example", "kadry@td-group.pl"]);
  assert(m.subject.includes("listopad 2026") && m.html.includes("cid:") && m.text.includes("rodo.html"));
  assertEquals(m.attachments.map((a: Any) => a.contentType ?? a.filename), ["text/html; charset=utf-8", "image/png"]);
  const zal = new TextDecoder().decode(m.attachments[0].content);
  assert(zal.includes("Rozliczenie usług kadrowych za listopad 2026") && !/<script/i.test(zal));
  // A's draft in wFirma has no number yet: "in preparation", and the invoice is not attached
  assert(m.text.includes("w przygotowaniu") && !m.attachments.some((a: Any) => /pdf/i.test(a.contentType ?? "")));
  // what staff and administrators see stays out of the mail
  assert(!/Rel Project|udział|Rabat uzgodniony|Przedłużenie, nie nowe/.test(m.text + m.html + zal));
  const mies = T.rozliczenia_miesiace.find((x) => x.klient === A && x.miesiac === "2026-11-01");
  assertEquals([mies.raport_wyslal, mies.raport_do, mies.raport_wysylki.length], ["kadrowa@example.test", "biuro@przykladowa.example", 1]);
  // the registry of sent mail got the record (written behind the send)
  await new Promise((ok) => setTimeout(ok, 30));
  const wpis = T.maile_wyslane.at(-1);
  assertEquals([wpis?.funkcja, wpis?.rodzaj, wpis?.dzial], ["rozliczenia", "raport", "kadry.rozliczenia"]);
  // the page shows the send and the address
  const v = (await wolaj("kadry", { action: "miesiac", miesiac: "2026-11" })).body.klienci.find((k: Any) => k.klient === A);
  assertEquals([v.email, v.raport.do], ["biuro@przykladowa.example", "biuro@przykladowa.example"]);
  assertEquals(naZewnatrz, []);
});
