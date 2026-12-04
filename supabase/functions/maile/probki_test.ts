// deno test -A supabase/functions/maile/probki_test.ts
// "Wyślij próbki maili do mnie": every kind of portal mail is built by its real builder, goes ONLY to the caller's own
// address (from the token, never from the request), is recorded in the registry as a sample, administrators only,
// once per 10 minutes. Nothing is sent: nodemailer's stream transport only builds the messages. Fictional data only.
import { assert, assertEquals } from "jsr:@std/assert@1";
import nodemailer from "npm:nodemailer@6.9.14";

// deno-lint-ignore no-explicit-any
type Any = any;
Deno.env.set("SUPABASE_URL", "http://db.test");
Deno.env.set("SUPABASE_ANON_KEY", "anon");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
Deno.env.set("CRON_KEY", "klucz-harmonogramu-testowy");

const ADMIN = "szef@biuro.example.test", ADMIN2 = "drugi.admin@biuro.example.test";
const UZYTKOWNICY: Record<string, Any> = {
  "Bearer admin": { email: "Szef@Biuro.Example.Test", app_metadata: { portal: true, portal_admin: true } },
  "Bearer admin2": { email: ADMIN2, app_metadata: { portal: true, portal_admin: true } },
  "Bearer pracownik": { email: "kadrowa@biuro.example.test", app_metadata: { portal: true, portal_sections: ["kadry"] } },
  "Bearer zly-adres": { email: "a@b.example.test, obcy@example.test", app_metadata: { portal: true, portal_admin: true } },
};
let zegar = Date.now();
let zajete: Record<string, number> = {}, rejestr: Any[] = [], wyslane: Any[] = [], rpcWolania: string[] = [];
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
const reset = () => { zajete = {}; rejestr = []; wyslane = []; rpcWolania = []; zegar = Date.now(); };

// deno-lint-ignore require-await
globalThis.fetch = (async (input: Any, init: Any = {}) => {
  const u = new URL(String(input)), m = init.method ?? "GET", h = new Headers(init.headers);
  assertEquals(u.host, "db.test", "nic nie wychodzi na zewnątrz");
  if (u.pathname === "/auth/v1/user") { const x = UZYTKOWNICY[h.get("Authorization") ?? ""]; return x ? J(x) : J({}, 401); }
  assertEquals(h.get("Authorization"), "Bearer service");
  const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
  if (u.pathname.startsWith("/rest/v1/rpc/")) {
    const fn = u.pathname.slice("/rest/v1/rpc/".length);
    rpcWolania.push(fn);
    // the SQL rule of maile_probki_zajmij(), restated: one claim per address per 10 minutes
    if (fn === "maile_probki_zajmij") {
      const k = String(body.p_kto).toLowerCase();
      if (zajete[k] !== undefined && zegar - zajete[k] < 10 * 60000) return J(false);
      zajete[k] = zegar;
      return J(true);
    }
    if (fn === "maile_plik") return J([{ sciezka: body.p_sha + "/0a1b2c3d", gotowy: true }]);
    if (fn === "klienci_limit") return J(true);
    throw new Error("nieoczekiwane rpc " + fn);
  }
  if (u.pathname === "/rest/v1/maile_wyslane" && m === "POST") { rejestr.push(body); return new Response(null, { status: 201 }); }
  if (u.pathname === "/rest/v1/maile_wyslane" && m === "PATCH") { const id = u.searchParams.get("id")!.slice(3); Object.assign(rejestr.find((r) => r.id === id), body); return new Response(null, { status: 204 }); }
  throw new Error("nieoczekiwane zapytanie " + m + " " + u.pathname);
}) as typeof fetch;

const P = await import("./probki.ts");
const { RODO_TEKST, LOGO_CID } = await import("../_shared/mail_html.ts");
// stream transport: builds the raw message, sends nothing
P.poczta.skonfigurowana = () => true;
P.poczta.transport = (() => {
  const tr = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
  return { sendMail: async (m: Any) => { const info: Any = await tr.sendMail(m); wyslane.push({ m, info, raw: info.message.toString("utf8") }); return info; } };
}) as Any;

let handler: (r: Request) => Promise<Response>;
const serve = Deno.serve;
(Deno as Any).serve = (h: Any) => { handler = h; return {}; };
await import("./index.ts");
(Deno as Any).serve = serve;

const wywolaj = async (token: string | null, body: Any) => {
  const r = await handler(new Request("http://x/", { method: "POST", headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};
const poZapisie = () => new Promise((ok) => setTimeout(ok, 100)); // the registry writes behind the send

const RODZAJE = ["komplet", "skany", "termin", "rozsylka", "logowanie", "zaproszenie", "strona", "raport", "wezwanie"];

Deno.test("administrator: każdy rodzaj maila zbudowany prawdziwym kodem, tylko na własny adres, [PRÓBKA], w rejestrze jako próbka", async () => {
  reset();
  // whatever the request says about addresses is not read
  const r = await wywolaj("admin", { action: "probki", email: "obcy@example.test", do: ["obcy@example.test"], to: "obcy@example.test", adres: "obcy@example.test", bcc: "obcy@example.test" });
  assertEquals(r.status, 200, JSON.stringify(r.body));
  assertEquals(r.body.do, ADMIN);
  assertEquals(r.body.wyniki.map((w: Any) => w.rodzaj), RODZAJE);
  assert(r.body.ok && r.body.wyniki.every((w: Any) => w.ok));
  assertEquals(wyslane.length, RODZAJE.length + 1, "9 próbek + spis");
  for (const { m, info, raw } of wyslane) {
    assertEquals(info.envelope.to, [ADMIN], m.subject);
    assertEquals(m.to, ADMIN);
    assert(!/^(Cc|Bcc|Reply-To):/im.test(raw), m.subject + ": kopia albo inny adres odpowiedzi");
    assert(!raw.includes("obcy@example.test"));
    assert(m.subject.startsWith("[PRÓBKA] "), m.subject);
    assertEquals(m.subject.match(/\[PRÓBKA\]/g)!.length, 1);
    assert(m.html.includes(`src="cid:${LOGO_CID}"`), m.subject + ": bez układu");
    assert(m.text.trimEnd().endsWith(RODO_TEKST), m.subject + ": tekst bez linii RODO");
    assert(m.attachments.some((a: Any) => a.cid === LOGO_CID));
  }
  const po = (rodzaj: string) => wyslane[RODZAJE.indexOf(rodzaj)];
  // what each real builder says (fictional data)
  assert(po("komplet").m.text.includes("Jan Testowy") && po("komplet").m.text.includes("Przykładowa Firma Testowa Sp. z o.o"));
  const pdf = po("komplet").m.attachments.find((a: Any) => a.contentType === "application/pdf");
  assert(pdf && new TextDecoder().decode(pdf.content).startsWith("%PDF-1.4") && pdf.content.length < 2000);
  assert(/Content-Disposition: attachment; filename=PROBKA_Komplet_Jan_Testowy\.pdf/.test(po("komplet").raw));
  // the reminder answers the komplet sample, as the real one answers the komplet
  assertEquals(po("skany").m.inReplyTo, po("komplet").info.messageId);
  assert(po("skany").m.subject.startsWith("[PRÓBKA] Re: Dokumenty do podpisu"));
  assert(po("termin").m.text.includes("Anna Przykładowa") && po("termin").m.text.includes("art. 229 § 4 Kodeksu pracy"));
  for (const k of ["logowanie", "zaproszenie"]) assert(po(k).m.html.includes(`href="${P.LINK_PROBKI}"`), k);
  assert(po("strona").m.text.includes("Nowe zapytanie z formularza"));
  assert(/123,45\szł/.test(po("raport").m.text) && po("raport").m.attachments.some((a: Any) => /^text\/html/.test(a.contentType)));
  assert(po("wezwanie").m.text.includes("WZYWAMY OSTATECZNIE DO ZAPŁATY") && /123,45\szł/.test(po("wezwanie").m.text));
  assert(wyslane.at(-1).m.subject.startsWith("[PRÓBKA] Spis próbek") && wyslane.at(-1).m.text.includes("wyłącznie na adres " + ADMIN));
  // the registry: one record per mail, a sample, administrators only, to the caller only, the fake link never kept
  await poZapisie();
  assertEquals(rejestr.length, RODZAJE.length + 1);
  for (const w of rejestr) {
    assertEquals([w.funkcja, w.dzial, w.do_adresy, w.dw, w.udw, w.kto, w.wynik], ["maile", null, [ADMIN], [], [], ADMIN, "ok"]);
    assert(/^probka_[a-z]+$/.test(w.rodzaj) && w.temat.startsWith("[PRÓBKA]"), w.rodzaj);
  }
  assertEquals(rejestr.map((w) => w.rodzaj).sort(), [...RODZAJE, "spis"].map((r) => "probka_" + r).sort());
  assert(!JSON.stringify(rejestr).includes("PROBKAPROBKA"), "link logowania w rejestrze");
  assertEquals(rejestr.find((w) => w.rodzaj === "probka_komplet").zalaczniki.map((z: Any) => z.nazwa), ["PROBKA_Komplet_Jan_Testowy.pdf"]);
});

Deno.test("nie-administrator, brak logowania, zły adres w koncie: odmowa i nic nie wychodzi", async () => {
  reset();
  for (const action of ["probki", "probki_info"]) {
    assertEquals((await wywolaj("pracownik", { action })).status, 403);
    assertEquals((await wywolaj(null, { action })).status, 403);
    assertEquals((await wywolaj("nieznany", { action })).status, 403);
  }
  const z = await wywolaj("zly-adres", { action: "probki" });
  assertEquals(z.status, 409);
  assertEquals((await wywolaj("zly-adres", { action: "probki_info" })).body.do, null);
  assertEquals([wyslane.length, rpcWolania.includes("maile_probki_zajmij")], [0, false]);
});

Deno.test("limit: raz na 10 minut na administratora; inny administrator osobno", async () => {
  reset();
  assertEquals((await wywolaj("admin", { action: "probki" })).status, 200);
  const n = wyslane.length;
  const drugi = await wywolaj("admin", { action: "probki" });
  assertEquals(drugi.status, 429);
  assert(drugi.body.error.includes("10 minut"));
  assertEquals(wyslane.length, n, "druga próba niczego nie wysłała");
  zegar += 9 * 60000;
  assertEquals((await wywolaj("admin", { action: "probki" })).status, 429);
  assertEquals((await wywolaj("admin2", { action: "probki" })).status, 200);
  assert(wyslane.slice(n).every((x) => x.info.envelope.to.length === 1 && x.info.envelope.to[0] === ADMIN2));
  zegar += 61000;
  assertEquals((await wywolaj("admin", { action: "probki" })).status, 200);
  await poZapisie();
});

Deno.test("probki_info: adres z tokenu i lista próbek; bez skonfigurowanej poczty nic nie jest zajmowane", async () => {
  reset();
  const r = await wywolaj("admin", { action: "probki_info", email: "obcy@example.test" });
  assertEquals([r.status, r.body.do, r.body.probki.length, r.body.co_ile_min], [200, ADMIN, RODZAJE.length, 10]);
  P.poczta.skonfigurowana = () => false;
  try {
    assertEquals((await wywolaj("admin", { action: "probki" })).status, 503);
    assertEquals([wyslane.length, rpcWolania.length], [0, 0]);
  } finally { P.poczta.skonfigurowana = () => true; }
});

Deno.test("PDF próbki: poprawne przesunięcia xref, tylko ASCII", () => {
  const b = P.pdfProbki(["PROBKA - dokument fikcyjny", "Zolc (nawias) \\ ąę"]), t = new TextDecoder().decode(b);
  assert([...t].every((c) => c.charCodeAt(0) < 128));
  const xref = Number(/startxref\n(\d+)/.exec(t)![1]);
  assert(t.slice(xref).startsWith("xref"));
  const off = [...t.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  assertEquals(off.length, 5);
  off.forEach((o, i) => assert(t.slice(o).startsWith(`${i + 1} 0 obj`), String(i)));
  assert(t.includes("(Zolc \\(nawias\\) \\\\ ??)"));
});
