// deno test -A supabase/functions/kopia/handlers_test.ts
// The storage backup and the attachments of e-mails (bucket maile-wyslane): cleaning and restoring. Deno.serve is
// captured; the database and the storage are stand-ins (the SQL itself is tested on a real database). Fictional data.
import { assert, assertEquals } from "jsr:@std/assert@1";

// deno-lint-ignore no-explicit-any
type Any = any;
const CRON = "klucz-harmonogramu-testowy";
Deno.env.set("SUPABASE_URL", "http://db.test");
Deno.env.set("SUPABASE_ANON_KEY", "anon");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
Deno.env.set("CRON_KEY", CRON);

const SC = "a".repeat(64) + "/0a1b2c3d";
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
let zadania: { m: string; p: string; q: URLSearchParams; body: Any }[] = [], rpc: Record<string, () => Response> = {}, kandydaci: Any[] = [], rekord: Any = null, zrodla: Any[] = [];
console.error = () => {};
// deno-lint-ignore require-await
globalThis.fetch = (async (input: Any, init: Any = {}) => {
  const u = new URL(String(input)), m = init.method ?? "GET", body = typeof init.body === "string" ? JSON.parse(init.body) : null;
  assertEquals(u.host, "db.test");
  if (u.pathname === "/auth/v1/user") return J({ email: "szef@example.test", app_metadata: { portal_admin: new Headers(init.headers).get("Authorization") === "Bearer admin" } });
  zadania.push({ m, p: u.pathname, q: u.searchParams, body });
  const t = u.pathname.slice(9);
  if (t === "rpc/kopie_lista_zrodel") return J(zrodla);
  if (t === "kopie_pliki" && m === "POST") return J([]); // (claimed by another run: nothing is copied here)
  if (t.startsWith("rpc/")) return rpc[t.slice(4)]?.() ?? J({}, 404);
  if (u.pathname.startsWith("/storage/")) return J({});
  if (t === "portal_ustawienia") return J([{ value: { dni_po_usunieciu: 90 } }]);
  if (t === "kopie_pliki" && m === "GET") return J(u.searchParams.has("id") ? [rekord] : kandydaci);
  return new Response(null, { status: 204 });
}) as typeof fetch;
let H: (r: Request) => Promise<Response> = null as Any;
(Deno as Any).serve = (h: Any) => { H = h; return {}; };
await import("./index.ts");
async function wolaj(body: Any, h: Record<string, string>): Promise<Any> {
  zadania = [];
  const r = await H(new Request("http://f.test/kopia", { method: "POST", headers: h, body: JSON.stringify(body) }));
  return { http: r.status, ...await r.json() };
}
const skasowane = () => zadania.filter((z) => z.m === "DELETE" && z.p.startsWith("/storage/")).map((z) => z.p.slice("/storage/v1/object/kopie/".length));
const log = () => zadania.filter((z) => z.p === "/rest/v1/kopie_log" && z.m === "POST").map((z) => z.body);

Deno.test("sprzątanie: załączniki e-maili wskazuje tylko baza (30 dni); reszta po 90 dniach jak dotąd", async () => {
  const stare = "2020-01-01T00:00:00Z";
  kandydaci = [
    { id: 1, bucket: "akta-osobowe", kopia_sciezka: "akta-osobowe/v/a.pdf", zrodlo_usuniete_at: stare, zastapiona_at: null },
    // even if the query returned one, its dates decide nothing
    { id: 2, bucket: "maile-wyslane", kopia_sciezka: "maile-wyslane/v/" + SC, zrodlo_usuniete_at: stare, zastapiona_at: stare },
  ];
  rpc = { kopie_maile_do_usuniecia: () => J([{ id: 3, kopia_sciezka: "maile-wyslane/v/inny" }]) };
  const r = await wolaj({ action: "sprzataj" }, { "x-cron-key": CRON });
  assertEquals([r.ok, r.dni, r.dni_maile, r.maile_sprawdzone, r.usuniete], [true, 90, 30, true, 2]);
  assertEquals(skasowane(), ["akta-osobowe/v/a.pdf", "maile-wyslane/v/inny"]);
  assertEquals(zadania.find((z) => z.p.endsWith("/kopie_maile_do_usuniecia"))!.body, { p_dni: 30 });
  assertEquals(zadania.find((z) => z.p.endsWith("/kopie_pliki") && z.m === "GET")!.q.get("bucket"), "neq.maile-wyslane");
  assertEquals(zadania.filter((z) => z.m === "PATCH").map((z) => z.q.get("id")), ["eq.1", "eq.3"]);

  // no (proper) answer: no attachment is touched, the other buckets are cleaned, and the run says so
  for (const zle of [() => J({}, 500), () => J({}, 404), () => J({ message: "x" }), () => J(null), () => new Response("x")]) {
    rpc = { kopie_maile_do_usuniecia: zle };
    const b = await wolaj({ action: "sprzataj" }, { "x-cron-key": CRON });
    assertEquals([b.http, b.ok, b.maile_sprawdzone, skasowane()], [200, false, false, ["akta-osobowe/v/a.pdf"]]);
    assertEquals([log()[0].ok, log()[0].info.maile_sprawdzone], [false, false]);
  }
  kandydaci = []; rpc = { kopie_maile_do_usuniecia: () => J([]) };
  assertEquals([(await wolaj({ action: "sprzataj" }, { "x-cron-key": CRON })).ok, log(), skasowane()], [true, [], []]);
});

Deno.test("przywracanie załącznika e-maila: tylko za zgodą bazy, w dzienniku bez ścieżki; inne buckety bez zmian", async () => {
  const admin = { Authorization: "Bearer admin" }, kopie = () => zadania.filter((z) => z.p.endsWith("/object/copy"));
  rekord = { id: 7, bucket: "maile-wyslane", sciezka: SC, kopia_sciezka: "maile-wyslane/v/" + SC };
  for (const odp of [false, null, "true", {}]) {
    rpc = { kopie_maile_przywroc: () => J(odp) };
    const r = await wolaj({ action: "przywroc", id: 7 }, admin);
    assertEquals([r.http, kopie().length], [409, 0], String(odp));
    assert(!JSON.stringify([r, log()]).includes(SC) && log()[0].ok === false);
  }
  // the check failed: nothing is restored
  for (const s of [404, 500]) { rpc = { kopie_maile_przywroc: () => J({}, s) }; assertEquals([(await wolaj({ action: "przywroc", id: 7 }, admin)).http, kopie().length], [500, 0]); }
  rpc = { kopie_maile_przywroc: () => J(true) };
  assertEquals((await wolaj({ action: "przywroc", id: 7 }, admin)).ok, true);
  assertEquals(zadania.find((z) => z.p.endsWith("/kopie_maile_przywroc"))!.body, { p_sciezka: SC });
  assertEquals(kopie().map((z) => z.body), [{ bucketId: "kopie", sourceKey: rekord.kopia_sciezka, destinationBucket: "maile-wyslane", destinationKey: SC }]);
  assert(zadania.findIndex((z) => z.p.endsWith("/kopie_maile_przywroc")) < zadania.findIndex((z) => z.p.endsWith("/object/copy")), "najpierw pytanie, potem plik");
  assertEquals([(await wolaj({ action: "przywroc", id: 7 }, { Authorization: "Bearer ktos" })).http, zadania.length], [403, 0]);
  rekord = { id: 8, bucket: "podpisy", sciezka: "a.pdf", kopia_sciezka: "podpisy/v/a.pdf" }; rpc = {};
  assertEquals([(await wolaj({ action: "przywroc", id: 8 }, admin)).ok, kopie().length, zadania.some((z) => z.p.includes("/rpc/"))], [true, 1, false]);
});

Deno.test("kopiowanie: załączniki e-maili na końcu — nie opóźniają kopii innych bucketów", async () => {
  kandydaci = [];
  const z = (bucket: string, sciezka: string) => ({ bucket, sciezka, updated_at: "2026-12-01T10:00:00Z", rozmiar: 5, etag: "e1" });
  // in the order of the database (by bucket): more attachments than one run takes, then a scan
  zrodla = [...Array.from({ length: 50 }, (_x, i) => z("maile-wyslane", "a".repeat(64) + "/" + String(i).padStart(8, "0"))), z("podpisy", "a.pdf"), z("zatrudnienie-dokumenty", "b.pdf")];
  const r = await wolaj({ action: "zbierz" }, { "x-cron-key": CRON });
  assertEquals([r.zajete, r.zostalo], [40, 12]);
  const proby = zadania.filter((x) => x.p.endsWith("/kopie_pliki") && x.m === "POST").map((x) => x.body.bucket);
  assertEquals(proby.slice(0, 3), ["podpisy", "zatrudnienie-dokumenty", "maile-wyslane"]);
});
