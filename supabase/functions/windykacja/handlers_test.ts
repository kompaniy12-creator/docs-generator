// deno test -A supabase/functions/windykacja/handlers_test.ts
// The function against an in-memory database (a small PostgREST stand-in), an in-memory Telegram and a mail stand-in.
// Nothing leaves the process: no e-mail, no Telegram message. Fictional firms, people, chats and invoices only.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { LOGO_CID, RODO_TEKST } from "../_shared/mail_html.ts";
import { opoznienie } from "../_shared/maile.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const TOK_SUB = "111111:SUB-token-testowy-nie-do-pokazania", TOK_GR = "222222:GRUPA-token-testowy-nie-do-pokazania";
Deno.env.set("SUPABASE_URL", "http://db.test");
Deno.env.set("SUPABASE_ANON_KEY", "anon");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
Deno.env.set("CRON_KEY", "cron-testowy");
Deno.env.set("SMTP_PASS", "haslo-testowe");
Deno.env.set("KLIENT_BOT_TOKEN", TOK_SUB);
Deno.env.set("TELEGRAM_BOT_TOKEN", TOK_GR);
opoznienie.ms = 0;

const A = "5260001246", B = "1234567802", C = "7010001454";
const SWIEZO = "2026-12-04T08:05:00Z", STARO = "2026-12-01T08:05:00Z";
const inv = (id: number, nip: string, o: Any = {}) => ({
  wfirma_id: id, invoice_number: `FV ${id}/11/2026`, issue_date: "2026-11-01", due_date: "2026-11-15", amount: "1230.00", currency: "PLN", status: "overdue", paid_date: null,
  synced_at: SWIEZO, contractor_nip: null, wfirma_data: JSON.stringify({ contractor_nip: nip, contractor_name: "z wFirma " + nip, type: "normal", ...(o.dane ?? {}) }), ...o,
});
let T: Record<string, Any[]> = {};
function reset() {
  T = {
    invoices: [inv(1, A), inv(2, A, { due_date: "2026-11-20", amount: "500.00", dane: { alreadypaid: "100.00" } }), inv(3, A, { status: "paid" }), inv(4, B, { synced_at: STARO }), inv(5, C, { due_date: "2026-12-20" })],
    windykacja_sprawy: [], windykacja_historia: [], windykacja_wyjatki: [],
    klienci_baza: [{ id: A, nazwa: "Alfa Testowa Sp. z o.o.", opiekun: "Księgowa T." }, { id: B, nazwa: "Beta <b>Testowa</b>", opiekun: "" }],
    portal_klienci: [{ id: A, dane: { nazwa: "Alfa Testowa Sp. z o.o.", email: "biuro@alfa.example; druga@alfa.example", telegram: "-1001234567890" } }, { id: B, dane: { nazwa: "Beta", email: "", telegram: "" } }],
    klient_subskrypcje: [{ id: "s1", klient: A, chat_id: 7001, aktywna: true, blocked_at: null }],
    klient_komunikacja: [],
    portal_ustawienia: [{ key: "telegram_kadry", value: [{ id: "-100555000111", name: "Kadry" }] }],
    portal_zadania: [],
    portal_pracownicy: [{ email: "kadrowa@example.test", dzialy: ["kadry"], aktywny: true }, { email: "ksiegowa@example.test", dzialy: ["ksiegowosc"], aktywny: true }, { email: "szef@example.test", dzialy: ["zarzad"], aktywny: true }],
    maile_wyslane: [],
  };
}
reset();
const USERS: Record<string, Any> = {
  ksieg: { email: "ksiegowa@example.test", app_metadata: { portal: true, portal_sections: ["onboarding"] } },
  podglad: { email: "podglad@example.test", app_metadata: { portal: true, portal_sections: ["onboarding"], portal_wylaczone: ["ksiegowosc.windykacja.wezwanie", "ksiegowosc.windykacja.blokada", "klienci.baza.kontakty"] } },
  bez: { email: "bez@example.test", app_metadata: { portal: true, portal_sections: ["onboarding"], portal_wylaczone: ["ksiegowosc.windykacja"] } },
  kadry: { email: "kadrowa@example.test", app_metadata: { portal: true, portal_sections: ["kadry"] } },
  admin: { email: "szef@example.test", app_metadata: { portal: true, portal_admin: true } },
};
const tg: { token: string; metoda: string; body: Any }[] = [];
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
function warunek(r: Any, k: string, v: string): boolean {
  if (k === "or") return v.slice(1, -1).split(",").some((c) => { const j = c.indexOf("."); return warunek(r, c.slice(0, j), c.slice(j + 1)); });
  const neg = v.startsWith("not.") ? (v = v.slice(4), true) : false;
  const i = v.indexOf("."), op = v.slice(0, i), arg = v.slice(i + 1), x = r[k];
  let w: boolean;
  if (op === "eq") w = String(x ?? "") === arg;
  else if (op === "neq") w = String(x) !== arg;
  else if (op === "is") w = arg === "null" ? x == null : String(x) === arg;
  else if (op === "lt") w = x != null && String(x) < arg.replace(/^"|"$/g, "");
  else if (op === "in") w = arg.slice(1, -1).split(",").map((s) => s.replace(/^"|"$/g, "")).includes(String(x));
  else if (op === "like") w = new RegExp("^" + arg.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(String(x ?? ""));
  else throw new Error("operator " + k + "=" + v);
  return neg ? !w : w;
}
function wybierz(r: Any, select: string | null) {
  if (!select || select === "*") return structuredClone(r);
  const o: Any = {};
  for (const c of select.split(",")) o[c] = r[c] ?? null;
  return structuredClone(o);
}
const PK: Record<string, string> = { windykacja_sprawy: "klient", portal_zadania: "klucz", maile_wyslane: "id" };
const DEF: Record<string, Any> = {
  windykacja_sprawy: { status: "brak", wezwanie_faktury: [], blokada_faktury: [] }, portal_zadania: { status: "nowe", komentarze: [] },
};
globalThis.fetch = (async (input: Any, init: Any = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url), h = new Headers(init.headers ?? {}), metoda = String(init.method ?? "GET").toUpperCase();
  if (url.host === "api.telegram.org") {
    const [bot, metodaTg] = url.pathname.slice(4).split("/");
    tg.push({ token: bot, metoda: metodaTg, body: JSON.parse(init.body) });
    return J({ ok: true, result: { message_id: tg.length } });
  }
  if (url.host !== "db.test") throw new Error("nieoczekiwane żądanie: " + url.host);
  if (url.pathname === "/auth/v1/user") { const u = USERS[(h.get("Authorization") ?? "").replace("Bearer ", "")]; return u ? J(u) : J({}, 401); }
  assertEquals(h.get("Authorization"), "Bearer service");
  const nazwa = url.pathname.slice("/rest/v1/".length);
  if (nazwa === "rpc/portal_pracownik_po_aliasie") return J(JSON.parse(init.body).p_alias === "Księgowa T." ? "ksiegowa@example.test" : null);
  if (nazwa === "rpc/portal_pracownik_domyslny") return J("domyslna@example.test");
  if (nazwa.startsWith("rpc/")) return J(null);
  const tab = T[nazwa];
  if (!tab) return J({ message: "relation does not exist" }, 404);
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
    const rows = [].concat(JSON.parse(init.body)), pk = PK[nazwa] ?? "id", dodane: Any[] = [];
    for (const r0 of rows as Any[]) {
      const r = { id: crypto.randomUUID(), ...(DEF[nazwa] ?? {}), ...r0, ...(nazwa === "windykacja_historia" ? { at: new Date().toISOString() } : {}) };
      if (tab.find((x) => x[pk] === r[pk])) { if (prefer.includes("ignore-duplicates")) continue; return J({ code: "23505" }, 409); }
      tab.push(r); dodane.push(r);
    }
    return J(prefer.includes("return=representation") ? dodane : [], 201);
  }
  if (metoda === "PATCH") {
    if (nazwa === "windykacja_historia") return J({ code: "55000" }, 400); // append-only, as the trigger
    const zm = JSON.parse(init.body), cel = tab.filter(pasuje);
    for (const r of cel) Object.assign(r, zm);
    return J(prefer.includes("return=representation") ? cel : [], 200);
  }
  throw new Error(metoda + " " + nazwa);
}) as typeof fetch;

let handler: (r: Request) => Promise<Response>;
(Deno as Any).serve = (x: Any) => { handler = x; return {}; };
const mod = await import("./index.ts");
const wyslane: Any[] = [];
mod.poczta.wyslij = (m: Any) => { wyslane.push(m); return Promise.resolve({ messageId: "<test@td-group.pl>" }); };
let TERAZ = Date.parse("2026-12-04T10:00:00Z");
mod.zegar.teraz = () => TERAZ;
async function wolaj(kto: string | null, body: Any, cron = false) {
  const hh: Record<string, string> = { "Content-Type": "application/json" };
  if (kto) hh.Authorization = "Bearer " + kto;
  if (cron) hh["x-cron-key"] = "cron-testowy";
  const r = await handler(new Request("http://f.test/windykacja", { method: "POST", headers: hh, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
}
const sprawa = (k = A) => T.windykacja_sprawy.find((x) => x.klient === k);
const hist = (k = A) => T.windykacja_historia.filter((x) => x.klient === k).map((x) => x.zdarzenie);
const tick = () => new Promise((r) => setTimeout(r, 0));

Deno.test("dostęp: sekcja Księgowość, klucz strony, klucze akcji, wyjątki tylko administrator, cron tylko z kluczem", async () => {
  reset();
  assertEquals((await wolaj(null, { action: "przeglad" })).status, 403);
  assertEquals((await wolaj("kadry", { action: "przeglad" })).status, 403);
  const b = await wolaj("bez", { action: "przeglad" });
  assertEquals([b.status, b.body.klucz], [403, "ksiegowosc.windykacja"]);
  assertEquals((await wolaj("podglad", { action: "wezwanie", klient: A, potwierdzam: true })).body.klucz, "ksiegowosc.windykacja.wezwanie");
  assertEquals((await wolaj("podglad", { action: "blokuj", klient: A, potwierdzam: true })).body.klucz, "ksiegowosc.windykacja.blokada");
  assertEquals((await wolaj("podglad", { action: "odblokuj", klient: A, powod: "raty" })).body.klucz, "ksiegowosc.windykacja.blokada");
  assertEquals((await wolaj("ksieg", { action: "wyjatek", klient: A, akcja: "komplet", powod: "pilny komplet", dni: 1 })).status, 403);
  assertEquals((await wolaj("ksieg", { action: "sprawdz" })).status, 403);
  assertEquals((await wolaj("ksieg", { action: "constructor" })).status, 400);
  assertEquals([T.windykacja_sprawy.length, wyslane.length, tg.length], [0, 0, 0]);
});

Deno.test("przegląd: klienci z fakturami po terminie, sumy z wpłatą częściową, świeżość; czytanie nic nie zapisuje", async () => {
  reset();
  const r = await wolaj("podglad", { action: "przeglad" });
  assertEquals(r.status, 200);
  assertEquals(r.body.klienci.map((k: Any) => k.klient), [A, B]);
  const a = r.body.klienci[0];
  assertEquals([a.nazwa, a.ile, a.pln, a.kwota, a.najstarszy, a.dni, a.swieze, a.opiekun], ["Alfa Testowa Sp. z o.o.", 2, 163000, "1 630,00 zł", "2026-11-15", 19, true, "Księgowa T."]);
  assertEquals(r.body.klienci[1].swieze, false);
  assertEquals(r.body.uprawnienia, { wezwanie: false, blokada: false, wyjatek: false });
  assertEquals(r.body.ostatnia_sync, SWIEZO);
  assertEquals([T.windykacja_sprawy.length, T.windykacja_historia.length], [0, 0]);
  const k = await wolaj("podglad", { action: "klient", klient: A });
  assertEquals(k.body.faktury.map((f: Any) => f.numer), ["FV 1/11/2026", "FV 2/11/2026"]);
  assertEquals(k.body.kontakt, { email: "b***@alfa.example", telegram: 1 }, "bez klucza kontaktów adres zamaskowany");
  assertEquals((await wolaj("admin", { action: "klient", klient: A })).body.kontakt.email, "biuro@alfa.example");
});

Deno.test("wezwanie: podgląd nic nie wysyła; stare dane wymagają potwierdzenia; mail w układzie + Telegram; zapis i historia", async () => {
  reset(); wyslane.length = 0; tg.length = 0;
  const p = await wolaj("ksieg", { action: "wezwanie", klient: A, podglad: true });
  assertEquals([p.status, p.body.termin, p.body.razem, p.body.do, p.body.telegram], [200, "2026-12-11", "1 630,00 zł", "biuro@alfa.example", 1]);
  assert(p.body.html.includes(`src="cid:${LOGO_CID}"`) && p.body.tekst.endsWith(RODO_TEKST));
  assertEquals([wyslane.length, tg.length, T.windykacja_sprawy.length], [0, 0, 0]);
  assertEquals((await wolaj("ksieg", { action: "wezwanie", klient: A })).status, 400, "bez potwierdzenia");
  // stale data (B): refused until confirmed
  const s = await wolaj("ksieg", { action: "wezwanie", klient: B, potwierdzam: true });
  assertEquals([s.status, s.body.kod], [409, "stare_dane"]);
  assertEquals((await wolaj("ksieg", { action: "wezwanie", klient: C, potwierdzam: true })).body.kod, "brak_zaleglosci");
  const w = await wolaj("ksieg", { action: "wezwanie", klient: A, potwierdzam: true });
  assertEquals([w.status, w.body.mail, w.body.do, w.body.telegram, w.body.termin], [200, "ok", "biuro@alfa.example", 1, "2026-12-11"]);
  const m = wyslane[0];
  assertEquals([m.to, m.bcc, m.replyTo], ["biuro@alfa.example", "ksiegowosc@td-group.pl", "ksiegowosc@td-group.pl"]);
  assert(m.subject === "Wezwanie ostateczne do zapłaty — Alfa Testowa Sp. z o.o." && m.attachments.some((x: Any) => x.cid === LOGO_CID));
  assert(m.text.includes("w terminie do dnia 11.12.2026") && m.text.includes("art. 10 ust. 1") && m.html.includes("Wzywamy ostatecznie do zapłaty"));
  assertEquals(tg.map((x) => [x.token, x.metoda, x.body.chat_id, x.body.parse_mode]), [[TOK_SUB, "sendMessage", "7001", undefined]]);
  assert(tg[0].body.text.includes("Razem do zapłaty: 1 630,00 zł.") && tg[0].body.text.includes("biuro@alfa.example"));
  const sp = sprawa()!;
  assertEquals([sp.status, sp.termin, sp.wezwanie_kto, sp.wezwanie_kwota, sp.wezwanie_faktury.length, sp.wezwanie_kanaly.mail], ["wezwanie_wyslane", "2026-12-11", "ksiegowa@example.test", "1630.00", 2, "ok"]);
  assertEquals(hist(), ["wezwanie"]);
  await tick();
  assertEquals(T.maile_wyslane.map((x) => [x.funkcja, x.rodzaj, x.dzial, x.nip]), [["windykacja", "wezwanie", "ksiegowosc.windykacja", A]]);
  // a second demand while the deadline runs: only on purpose
  assertEquals((await wolaj("ksieg", { action: "wezwanie", klient: A, potwierdzam: true })).body.kod, "wezwanie_w_toku");
  // without the legal lines on request
  const bez = await wolaj("ksieg", { action: "wezwanie", klient: A, podglad: true, ponow: true, pouczenie: false });
  assert(!bez.body.tekst.includes("art. 7"));
  // the stale client, confirmed
  const s2 = await wolaj("ksieg", { action: "wezwanie", klient: B, potwierdzam: true, stare_dane: true });
  assertEquals([s2.status, s2.body.kod], [409, "brak_kontaktu"], "B nie ma e-maila ani czatu");
});

Deno.test("klient bez kontaktu: wezwanie odmówione przed wysyłką, sprawa bez zmian", async () => {
  reset(); T.invoices[3].synced_at = SWIEZO;
  const r = await wolaj("ksieg", { action: "wezwanie", klient: B, potwierdzam: true });
  assertEquals([r.status, r.body.kod], [409, "brak_kontaktu"]);
  assertEquals(T.windykacja_sprawy.length, 0);
});

Deno.test("zadanie po terminie, blokada z powiadomieniami, akcje stoją (blokada.ts), wyjątek, automatyczne odblokowanie", async () => {
  reset(); wyslane.length = 0; tg.length = 0;
  TERAZ = Date.parse("2026-12-04T10:00:00Z");
  await wolaj("ksieg", { action: "wezwanie", klient: A, potwierdzam: true });
  // during the deadline: no block, no task
  assertEquals((await wolaj("ksieg", { action: "blokuj", klient: A, potwierdzam: true })).body.kod, "termin_trwa");
  TERAZ = Date.parse("2026-12-11T20:00:00Z");
  T.invoices.forEach((f) => (f.synced_at = "2026-12-11T19:05:00Z"));
  assertEquals((await wolaj(null, { action: "sprawdz" }, true)).body.zadania, 0, "w dniu terminu jeszcze nie");
  TERAZ = Date.parse("2026-12-12T09:00:00Z");
  T.invoices.forEach((f) => (f.synced_at = "2026-12-12T08:05:00Z"));
  const c1 = await wolaj(null, { action: "sprawdz" }, true);
  assertEquals(c1.body.zadania, 1);
  const zad = T.portal_zadania.find((z) => z.klucz.startsWith("windykacja-termin:" + A));
  assertEquals([zad.assignee, zad.tytul, zad.link, zad.pilne], ["ksiegowa@example.test", "Termin wezwania minął — zablokować obsługę Alfa Testowa Sp. z o.o.?", "windykacja.html", true]);
  assert(zad.opis.includes("Portal sam nie blokuje.") && zad.opis.includes("1 630,00 zł"));
  assertEquals((await wolaj(null, { action: "sprawdz" }, true)).body.zadania, 0, "raz");
  assertEquals(sprawa()!.status, "wezwanie_wyslane", "portal sam nie blokuje");
  // the block
  tg.length = 0;
  assertEquals((await wolaj("ksieg", { action: "blokuj", klient: A })).status, 400);
  const b = await wolaj("ksieg", { action: "blokuj", klient: A, potwierdzam: true });
  assertEquals([b.status, b.body.kwota, b.body.zespol_telegram, b.body.zadania, b.body.klient_telegram], [200, "1 630,00 zł", 1, 2, 1]);
  assertEquals(sprawa()!.status, "zablokowany");
  assertEquals(T.portal_zadania.filter((z) => z.klucz.startsWith("windykacja-blokada:")).map((z) => z.assignee).sort(), ["kadrowa@example.test", "ksiegowa@example.test"]);
  assertEquals(zad.status, "zrobione", "zadanie decyzji zamknięte");
  const doZespolu = tg.find((x) => x.body.chat_id === "-100555000111")!, doKlienta = tg.find((x) => x.body.chat_id === "7001")!;
  assertEquals(doZespolu.token, TOK_GR);
  assert(doZespolu.body.text.startsWith("⛔ Obsługa wstrzymana: Alfa Testowa Sp. z o.o. (NIP 5260001246)"));
  assert(doKlienta.body.text.includes("Kwota zadłużenia: 1 630,00 zł.") && doKlienta.body.text.includes("FV 1/11/2026, FV 2/11/2026"));
  assertEquals((await wolaj("ksieg", { action: "blokuj", klient: A, potwierdzam: true })).body.kod, "zablokowany");
  // other functions see it
  const { blokadaKlienta, zablokowani, komunikatBlokady } = await import("./blokada.ts");
  const bk = await blokadaKlienta(A, "komplet");
  assertEquals(bk?.kwota, 163000);
  assert(komunikatBlokady(bk!).includes("1 630,00 zł"));
  assertEquals([...await zablokowani("rozsylka")], [A]);
  assertEquals(await blokadaKlienta(C, "komplet"), null);
  // an exception for the komplet only (administrator, with a reason)
  assertEquals((await wolaj("admin", { action: "wyjatek", klient: A, akcja: "komplet", powod: "", dni: 1 })).status, 400);
  assertEquals((await wolaj("admin", { action: "wyjatek", klient: A, akcja: "komplet", powod: "Pilne zatrudnienie", dni: 31 })).status, 400);
  const wy = await wolaj("admin", { action: "wyjatek", klient: A, akcja: "komplet", powod: "Pilne zatrudnienie — zgoda zarządu", dni: 1 });
  assertEquals(wy.status, 200);
  T.windykacja_wyjatki[0].od = new Date(Date.now() - 60000).toISOString(); // blokada.ts reads the real clock
  T.windykacja_wyjatki[0].do_kiedy = new Date(Date.now() + 86400000).toISOString();
  assertEquals(await blokadaKlienta(A, "komplet"), null);
  assert(await blokadaKlienta(A, "rozsylka"));
  assertEquals((await wolaj("admin", { action: "wyjatek_cofnij", id: wy.body.id })).status, 200);
  assert(await blokadaKlienta(A, "komplet"));
  // a partial payment does not unblock
  T.invoices[0].status = "paid"; T.invoices[1].wfirma_data = JSON.stringify({ contractor_nip: A, alreadypaid: "300.00" });
  assertEquals((await wolaj(null, { action: "sprawdz" }, true)).body.odblokowane, 0);
  // paid on stale data: still not
  T.invoices[1].status = "paid"; T.invoices[1].synced_at = "2026-12-10T08:00:00Z";
  const c2 = await wolaj(null, { action: "sprawdz" }, true);
  assertEquals([c2.body.odblokowane, c2.body.czeka[0].powod], [0, "dane z wFirma nieaktualne"]);
  // fresh: unblocked, staff and client told, the block tasks closed
  tg.length = 0;
  T.invoices[1].synced_at = "2026-12-12T08:05:00Z";
  assertEquals((await wolaj(null, { action: "sprawdz" }, true)).body.odblokowane, 1);
  assertEquals([sprawa()!.status, sprawa()!.odblokowal], ["brak", "system"]);
  assert(tg.some((x) => x.body.text.startsWith("✅ Obsługa przywrócona: Alfa Testowa")) && tg.some((x) => x.body.chat_id === "7001" && x.body.text.startsWith("Obsługa wznowiona")));
  assert(T.portal_zadania.filter((z) => z.klucz.startsWith("windykacja-blokada:")).every((z) => z.status === "zrobione"));
  assertEquals(hist(), ["wezwanie", "zadanie", "blokada", "wyjatek", "wyjatek_cofniety", "odblokowanie_auto"]);
  assertEquals(await blokadaKlienta(A, "komplet"), null);
});

Deno.test("ręczne odblokowanie z powodem; administrator blokuje bez wezwania tylko z powodem", async () => {
  reset(); tg.length = 0;
  TERAZ = Date.parse("2026-12-04T10:00:00Z");
  assertEquals((await wolaj("ksieg", { action: "blokuj", klient: A, potwierdzam: true, bez_wezwania: true, powod: "list polecony" })).body.kod, "brak_wezwania");
  assertEquals((await wolaj("admin", { action: "blokuj", klient: A, potwierdzam: true, bez_wezwania: true })).body.kod, "powod");
  assertEquals((await wolaj("admin", { action: "blokuj", klient: A, potwierdzam: true, bez_wezwania: true, powod: "Wezwanie wysłane listem 20.11" })).status, 200);
  assertEquals((await wolaj("ksieg", { action: "odblokuj", klient: A, powod: "" })).status, 400);
  const o = await wolaj("ksieg", { action: "odblokuj", klient: A, powod: "Porozumienie o spłacie w 3 ratach" });
  assertEquals([o.status, sprawa()!.status, sprawa()!.odblokowanie_powod], [200, "brak", "Porozumienie o spłacie w 3 ratach"]);
  assert(tg.some((x) => x.body.text.includes("Powód: Porozumienie o spłacie w 3 ratach")));
  assertEquals((await wolaj("ksieg", { action: "odblokuj", klient: A, powod: "jeszcze raz" })).status, 409);
});

Deno.test("wezwanie spłacone przed terminem zamyka sprawę (świeże dane)", async () => {
  reset();
  TERAZ = Date.parse("2026-12-04T10:00:00Z");
  await wolaj("ksieg", { action: "wezwanie", klient: A, potwierdzam: true });
  T.invoices[0].status = "paid"; T.invoices[1].status = "paid";
  assertEquals((await wolaj(null, { action: "sprawdz" }, true)).body.splacone, 1);
  assertEquals([sprawa()!.status, hist()], ["brak", ["wezwanie", "splacone"]]);
});

Deno.test("żaden token bota ani sekret nie trafia do odpowiedzi", async () => {
  reset();
  const out = JSON.stringify([await wolaj("admin", { action: "przeglad" }), await wolaj("admin", { action: "klient", klient: A })]);
  for (const s of [TOK_SUB, TOK_GR, "haslo-testowe", "cron-testowy"]) assert(!out.includes(s), s);
});
