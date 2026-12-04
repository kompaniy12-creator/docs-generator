// deno test -A supabase/functions/windykacja/stopy_test.ts
// The stops of a debt block in the OTHER functions: the komplet is not sent (wyslij-komplet), the public NIP lookup
// says "suspended" without any amount (klient-by-nip), a broadcast skips the client (komunikacja rozwiaz) — and an
// administrator's exception lets exactly its own action through. The database and the outside world are an in-memory
// stand-in; nothing is sent. Fictional firms and people only.
import { assert, assertEquals } from "jsr:@std/assert@1";

// deno-lint-ignore no-explicit-any
type Any = any;
Deno.env.set("SUPABASE_URL", "http://db.test");
Deno.env.set("SUPABASE_ANON_KEY", "anon");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
Deno.env.set("SMTP_PASS", "haslo-testowe");
Deno.env.set("TELEGRAM_BOT_TOKEN", "333333:token-testowy");
Deno.env.delete("REJESTR_IO_KEY");

const A = "5260001246"; // a valid NIP (checksum), fictional firm
const ZGL = "00000000-0000-4000-8000-000000000001";
const T: Record<string, Any[]> = {
  windykacja_sprawy: [{ klient: A, status: "zablokowany", blokada_kwota: "1630.00", zablokowano_at: "2026-12-12T09:00:00+00:00" }],
  windykacja_wyjatki: [],
  zatrudnienie_zgloszenia: [{ id: ZGL, worker_name: "Jan Testowy", status: "sprawdzone", payload: { z_nip: A, z_nazwa: "Alfa Testowa Sp. z o.o.", z_email: "biuro@alfa.example", u_typ: "zlecenie",
    komplet: { path: "umowa-zlecenie/2026-12-12/abc.pdf", filename: "komplet.pdf", at: "2026-12-12T08:00:00Z" } } }],
  portal_klienci: [{ id: A, nip: A, dane: { nazwa: "Alfa Testowa Sp. z o.o.", nip: A, email: "biuro@alfa.example", telegram: "-1001", adres: "ul. Testowa 1, 00-001 Warszawa", miasto: "Warszawa" } }],
  portal_doc_history: [],
};
const zewnatrz: string[] = [], zapytania: string[] = [];
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
globalThis.fetch = (async (input: Any, init: Any = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url), h = new Headers(init.headers ?? {});
  if (url.host !== "db.test") { zewnatrz.push(url.host); return J({ ok: true }); }
  if (url.pathname === "/auth/v1/user") return (h.get("Authorization") ?? "") === "Bearer kadry" ? J({ email: "kadrowa@example.test", app_metadata: { portal: true, portal_sections: ["kadry"] } }) : J({}, 401);
  const nazwa = url.pathname.replace("/rest/v1/", "");
  zapytania.push(nazwa);
  if (nazwa === "rpc/klienci_limit") return J(true);
  if (nazwa.startsWith("rpc/")) return J(null);
  const tab = T[nazwa];
  if (!tab) return J({ message: "relation does not exist" }, 404);
  const f = [...url.searchParams.entries()].filter(([k]) => !["select", "limit", "order"].includes(k));
  return J(tab.filter((r) => f.every(([k, v]) => v === "is.null" ? r[k] == null : v.startsWith("eq.") ? String(r[k]) === v.slice(3) : true)));
}) as typeof fetch;

const serwery: ((r: Request) => Promise<Response>)[] = [];
const serve = Deno.serve;
(Deno as Any).serve = (x: Any) => { serwery.push(x); return {}; };
await import("../wyslij-komplet/index.ts");
await import("../klient-by-nip/index.ts");
(Deno as Any).serve = serve;
const [komplet, poNip] = serwery;
const { rozwiaz, kanalyStrategii, czyscTresc, POWOD_BLOKADY } = await import("../komunikacja/logic.ts");
const { zablokowani } = await import("./blokada.ts");

const wolaj = async (h: (r: Request) => Promise<Response>, body: Any, auth = "kadry") => {
  const r = await h(new Request("http://f.test/x", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + auth }, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};
const wyjatek = (akcja: string) => [{ klient: A, akcja, od: new Date(Date.now() - 60000).toISOString(), do_kiedy: new Date(Date.now() + 3600000).toISOString(), cofnieto_at: null }];

Deno.test("komplet: wysyłka odmówiona (423) przed licznikiem, plikiem i pocztą; info pokazuje blokadę; wyjątek 'komplet' przepuszcza", async () => {
  T.windykacja_wyjatki = []; zewnatrz.length = 0; zapytania.length = 0;
  const r = await wolaj(komplet, { action: "send", id: ZGL, mail: true, telegram: true });
  assertEquals([r.status, r.body.kod], [423, "blokada"]);
  assert(r.body.error.includes("1 630,00 zł") && r.body.error.includes("12.12.2026"), r.body.error);
  assertEquals(zewnatrz, [], "ani SMTP, ani Telegram, ani plik");
  assert(!zapytania.includes("rpc/klienci_limit") && !zapytania.includes("portal_doc_history"), zapytania.join(","));
  const i = await wolaj(komplet, { action: "info", id: ZGL });
  assertEquals([i.status, i.body.blokada.kwota], [200, 163000]);
  // the exception for another action changes nothing; its own action goes on to the next checks
  T.windykacja_wyjatki = wyjatek("rozsylka");
  assertEquals((await wolaj(komplet, { action: "send", id: ZGL, mail: true })).status, 423);
  T.windykacja_wyjatki = wyjatek("komplet");
  zapytania.length = 0;
  const p = await wolaj(komplet, { action: "send", id: ZGL, mail: true });
  assert(p.status !== 423 && zapytania.includes("portal_doc_history"), "po wyjątku sprawdzanie idzie dalej");
  T.windykacja_wyjatki = [];
});

Deno.test("formularz (klient-by-nip): tylko znacznik 'wstrzymane', bez kwoty i bez słowa o zadłużeniu", async () => {
  const r = await poNip(new Request("http://f.test/klient-by-nip?nip=" + A, { headers: { "x-forwarded-for": "10.0.0.1" } }));
  const b = await r.json(), s = JSON.stringify(b);
  assertEquals([r.status, b.found, b.wstrzymane], [200, true, true]);
  for (const zakazane of ["1630", "1 630", "zadłuż", "dług", "windykac", "zablok", "2026-12-12"]) assert(!s.includes(zakazane), zakazane);
  T.windykacja_wyjatki = wyjatek("formularz");
  const b2 = await (await poNip(new Request("http://f.test/klient-by-nip?nip=" + A, { headers: { "x-forwarded-for": "10.0.0.1" } }))).json();
  assertEquals([b2.found, b2.wstrzymane], [true, undefined]);
  T.windykacja_wyjatki = [];
});

Deno.test("rozsyłka: zablokowany klient trafia do 'brak' z powodem, inni dostają", async () => {
  const kl: Any[] = [
    { id: A, nip: A, nazwa: "Alfa Testowa", email: "biuro@alfa.example", telefon: "", grupa: "", jezyk: "pl" },
    { id: "1234567802", nip: "1234567802", nazwa: "Beta Testowa", email: "biuro@beta.example", telefon: "", grupa: "", jezyk: "pl" },
  ];
  const stop = await zablokowani("rozsylka");
  assertEquals([...stop], [A]);
  const p = rozwiaz(kl, new Map(), new Map(), { typ: "serwisowa", strategia: "wszystkie", kanaly: kanalyStrategii("wszystkie", { mail: true }), tresc: (czyscTresc({ mail: { temat: { pl: "Informacja" }, tresc: { pl: "Treść testowa" } }, fallback: ["pl"] }) as Any).tresc }, stop);
  assertEquals(p.dostawy.map((d: Any) => [d.klient, d.kanal, d.powod]), [[A, "brak", POWOD_BLOKADY], ["1234567802", "mail", null]]);
  T.windykacja_wyjatki = wyjatek("wszystkie");
  assertEquals((await zablokowani("rozsylka")).size, 0);
  T.windykacja_wyjatki = [];
});
