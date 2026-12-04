// deno test -A supabase/functions/maile/handlers_test.ts
// The registry of sent e-mails: who sees, downloads and deletes what; retention and shared files; names and paths.
// Deno.serve is captured; the auth server, the database and the bucket are an in-memory stand-in (the rules that
// live in SQL — maile_lista, maile_pliki_zbedne… — are restated here). Fictional people, firms and files only.
import { assert, assertEquals } from "jsr:@std/assert@1";

// deno-lint-ignore no-explicit-any
type Any = any;
const CRON = "klucz-harmonogramu-testowy";
Deno.env.set("SUPABASE_URL", "http://db.test");
Deno.env.set("SUPABASE_ANON_KEY", "anon");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
Deno.env.set("CRON_KEY", CRON);

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const te = new TextEncoder(), td = new TextDecoder();
const sha = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))].map((x) => x.toString(16).padStart(2, "0")).join("");
const PLIK_A = te.encode("%PDF-fikcyjny komplet"), PLIK_B = te.encode("inny plik"), SHA_A = await sha(PLIK_A), SHA_B = await sha(PLIK_B);
const PA = SHA_A + "/0a1b2c3d", PB = SHA_B + "/0a1b2c3d";
const dni = (n: number) => new Date(Date.now() - n * 86400000).toISOString();

let USER: Any = {}, T: Record<string, Any[]> = {}, magazyn: Record<string, Uint8Array> = {}, LIM: Record<string, number> = {}, awaria: ((m: string, p: string) => boolean) | null = null;
const zadania: { m: string; p: string; body: Any }[] = [], wyjscia: string[] = [];
console.error = (...a: Any[]) => { wyjscia.push(a.map(String).join(" ")); };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
function reset() {
  const w = (n: number, o: Any) => ({ id: ID(n), czas: dni(n), funkcja: "wyslij-komplet", rodzaj: "komplet", dzial: "kadry.zgloszenia", od: "Biuro — Kadry <kadry@example.test>", do_adresy: [`firma${n}@example.test`], dw: [], udw: ["kadry@example.test"],
    temat: "Temat " + n, tresc: "Treść " + n, bez_tresci: null, zalaczniki: [], klient_nazwa: "Firma " + n, nip: null, zgloszenia: [], kto: "system", wynik: "ok", message_id: `<m${n}@example.test>`, blad: null, ...o });
  T = {
    maile_wyslane: [
      w(1, { zalaczniki: [{ nazwa: "../Komplet Żółć.pdf", typ: "application/pdf", rozmiar: PLIK_A.length, sha256: SHA_A, sciezka: PA }, { nazwa: "brak.pdf", typ: "application/pdf", rozmiar: 5, sha256: SHA_B, sciezka: null }] }),
      w(2, { dzial: "kadry.kontrola", funkcja: "terminy", rodzaj: "termin" }),
      w(3, { dzial: "klienci.rozsylki.dziennik", funkcja: "komunikacja", rodzaj: "rozsylka" }),
      w(4, { dzial: null, funkcja: "klient", rodzaj: "logowanie_profil", tresc: null, bez_tresci: "bezpieczenstwo" }),
      w(5, { dzial: null, funkcja: "strona", rodzaj: "formularz_strony" }),
      w(6, { dzial: "cos.nowego" }), w(7, { dzial: "__proto__" }), w(8, { dzial: "klienci.edycja" }),
    ],
    poczta_wyslane: ["kadry", "ksiegowosc"].map((skrzynka, i) => ({ id: i + 1, at: dni(1), kto: "kolega@example.test", skrzynka, odbiorcy_do: [`p${i}@example.test`], odbiorcy_dw: [], odbiorcy_udw: ["ukryty@example.test"], temat: "Poczta " + skrzynka, message_id: "<p@example.test>", zalaczniki: 2, wynik: i ? "wysylanie" : "wyslano", blad: "550 tekst serwera" })),
    maile_pliki: [{ sciezka: PA, usuwany_at: null, uzyto: 0 }], maile_dostep: [], maile_wstrzymane: [], portal_ustawienia: [{ key: "maile", value: { tresc_miesiecy: 12, zapis_miesiecy: 36, zalaczniki_miesiecy: 12 } }],
  };
  magazyn = { [PA]: PLIK_A, [PB]: PLIK_B }; LIM = {}; awaria = null; zadania.length = wyjscia.length = 0;
}
const trzymany = (id: unknown) => T.maile_wstrzymane.some((h) => h.mail === id), granica = (m: number) => dni(m * 30.5);
const uzywany = (s: string) => T.maile_wyslane.some((r) => r.zalaczniki.some((z: Any) => z.sciezka === s));
const RPC: Record<string, (b: Any) => Any> = {
  klienci_limit: (b) => { if ((LIM[b.p_klucz] ?? 0) + 1 > b.p_max) return false; LIM[b.p_klucz] = (LIM[b.p_klucz] ?? 0) + 1; return true; },
  maile_lista: (b) => [
    ...T.maile_wyslane.map((r) => ({ ...r, zrodlo: "rejestr", zalacznikow: r.zalaczniki.length, ma_tresc: r.tresc !== null })),
    ...T.poczta_wyslane.map((p) => ({ id: "p" + p.id, czas: p.at, zrodlo: "poczta", rodzaj: "poczta", dzial: "poczta." + p.skrzynka, do_adresy: p.odbiorcy_do, dw: [], udw: p.odbiorcy_udw, temat: p.temat, kto: p.kto, wynik: "ok", ma_tresc: false })),
  ].filter((r) => b.p_admin === true || b.p_dzialy.includes(r.dzial))
    .filter((r) => (r.czas >= granica(b.p_miesiecy) || (b.p_admin === true && trzymany(r.id))) && (b.p_wstrzymane !== true || (b.p_admin === true && trzymany(r.id)))).map(({ tresc: _t, ...r }) => r).slice(b.p_offset, b.p_offset + b.p_limit),
  maile_usun: (b) => { const i = T.maile_wyslane.findIndex((r) => r.id === b.p_id); if (i < 0) return false; if (trzymany(b.p_id)) return J({ code: "PT409", message: "tajny opis" }, 409); T.maile_wyslane.splice(i, 1); T.maile_dostep.push({ kto: b.p_kto, akcja: "usuniecie", mail: b.p_id }); return true; },
  // an entry is marked only when nothing uses it and nobody touched it lately; a marked one comes back until it is removed
  maile_pliki_zbedne: (b) => T.maile_pliki.filter((p) => (p.usuwany_at || p.uzyto < 1) && !uzywany(p.sciezka)).slice(0, b.p_limit).map((p) => { p.usuwany_at = 1; return p.sciezka; }),
  maile_wstrzymaj: (b) => {
    if (!T.maile_wyslane.some((r) => r.id === b.p_mail) && !T.poczta_wyslane.some((p) => "p" + p.id === b.p_mail)) return "brak";
    if (trzymany(b.p_mail)) return "jest";
    T.maile_wstrzymane.push({ mail: b.p_mail, powod: b.p_powod, kto: b.p_kto, at: dni(0) });
    T.maile_dostep.push({ kto: b.p_kto, akcja: "wstrzymanie", mail: b.p_mail });
    return "ok";
  },
  maile_zwolnij: (b) => {
    if (!trzymany(b.p_mail)) return false;
    T.maile_wstrzymane = T.maile_wstrzymane.filter((h) => h.mail !== b.p_mail);
    T.maile_dostep.push({ kto: b.p_kto, akcja: "zwolnienie", mail: b.p_mail });
    return true;
  },
  maile_sprzataj: (b) => {
    const przed = T.maile_wyslane.length, p = T.poczta_wyslane.length;
    T.maile_wyslane = T.maile_wyslane.filter((r) => r.czas >= granica(b.p_zapis) || trzymany(r.id));
    T.poczta_wyslane = T.poczta_wyslane.filter((r) => r.at >= granica(b.p_zapis) || trzymany("p" + r.id));
    let tresc = 0, zalaczniki = 0;
    for (const r of T.maile_wyslane.filter((r) => !trzymany(r.id))) {
      if (r.czas < granica(b.p_tresc) && !r.tresc_usunieto_at) { tresc++; r.tresc = null; r.bez_tresci ??= "retencja"; r.tresc_usunieto_at = dni(0); }
      if (r.czas < granica(b.p_zalaczniki) && !r.zalaczniki_usunieto_at && r.zalaczniki.length) { zalaczniki++; r.zalaczniki_usunieto_at = dni(0); r.zalaczniki = r.zalaczniki.map(({ sciezka: _s, sha256: _h, ...z }: Any) => z); }
    }
    return { tresc, zalaczniki, zapisy: przed - T.maile_wyslane.length, poczta: p - T.poczta_wyslane.length };
  },
};
// deno-lint-ignore require-await
globalThis.fetch = (async (input: Any, init: Any = {}) => {
  const u = new URL(String(input)), m = init.method ?? "GET", h = new Headers(init.headers), auth = h.get("Authorization");
  assertEquals(u.host, "db.test", "nic nie wychodzi na zewnątrz");
  const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
  if (u.pathname === "/auth/v1/user") return auth === "Bearer osoba" ? J(USER) : J({}, 401);
  assertEquals(auth, "Bearer service");
  zadania.push({ m, p: u.pathname + u.search, body });
  if (awaria?.(m, u.pathname)) return J({ message: "tajny opis firma1@example.test" }, 500);
  if (u.pathname.startsWith("/storage/v1/object/maile-wyslane")) {
    if (m === "DELETE") { for (const p of body.prefixes) delete magazyn[p]; return J([]); }
    const b = magazyn[u.pathname.slice(33)];
    return b ? new Response(b as BodyInit, { headers: { "Content-Type": "text/html" } }) : J({}, 404);
  }
  const t = u.pathname.slice(9);
  if (t.startsWith("rpc/")) { const r = RPC[t.slice(4)](body); return r instanceof Response ? r : J(r); }
  if (t === "maile_wstrzymane") {
    assertEquals([m, u.searchParams.get("select")], ["GET", "mail,powod,kto,at"]);
    return J(T[t].filter((h) => u.searchParams.get("mail")!.slice(4, -1).split(",").includes(h.mail)));
  }
  const q = (k: string) => u.searchParams.get(k)?.replace(/^(eq|gte)\./, "") ?? null;
  if (m === "POST") { T[t].push(body); return new Response(null, { status: 201 }); }
  if (m === "DELETE") {
    assertEquals(t, "maile_pliki"); assertEquals(u.searchParams.get("usuwany_at"), "not.is.null");
    const l = u.searchParams.get("sciezka")!.slice(4, -1).split(",");
    T.maile_pliki = T.maile_pliki.filter((p) => !(p.usuwany_at && l.includes(p.sciezka)));
    return new Response(null, { status: 204 });
  }
  if (t === "portal_ustawienia") return J(T[t].filter((r) => r.key === q("key")));
  if (t === "maile_dostep") return J(T[t].filter((r) => !q("mail") || r.mail === q("mail")));
  return J(structuredClone(T[t].filter((r) => String(r.id) === q("id"))));
}) as typeof fetch;
let H: (r: Request) => Promise<Response> = null as Any;
(Deno as Any).serve = (h: Any) => { H = h; return {}; };
await import("./index.ts");
const L = await import("./logic.ts");

async function surowe(body: Any, o: { token?: string | null; h?: Record<string, string> } = {}): Promise<Response> {
  return await H(new Request("http://f.test/maile", { method: "POST", headers: { ...(o.token === null ? {} : { Authorization: "Bearer " + (o.token ?? "osoba") }), ...o.h }, body: typeof body === "string" ? body : JSON.stringify(body) }));
}
async function wolaj(body: Any, o: Any = {}): Promise<Any> { const r = await surowe(body, o), t = await r.text(); let b: Any = {}; try { b = JSON.parse(t); } catch { b = { plik: t }; } return { http: r.status, ...b }; }
const jako = (meta: Any) => { USER = { email: "Osoba@Example.test", app_metadata: meta }; };
const admin = (o: Any = {}) => jako({ portal: true, portal_admin: true, ...o });
const kadry = (wyl?: unknown) => jako({ portal: true, portal_sections: ["kadry"], ...(wyl === undefined ? {} : { portal_wylaczone: wyl }) });
const ksieg = (wyl?: unknown) => jako({ portal: true, portal_sections: ["onboarding"], ...(wyl === undefined ? {} : { portal_wylaczone: wyl }) });
const AKCJE = [{ action: "lista" }, { action: "szczegoly", id: ID(1) }, { action: "zalacznik", id: ID(1), nr: 0 }, { action: "eml", id: ID(1) }, { action: "usun", id: ID(1) }, { action: "dziennik" },
  { action: "wstrzymaj", id: ID(2), powod: "spór testowy" }, { action: "zwolnij", id: ID(2) }];
const bezDanych = () => assertEquals(zadania.filter((z) => /maile_|poczta_|storage/.test(z.p)), [], "nic nie odczytano");

// ---------------------------------------------------------------- who gets in
Deno.test("bez logowania, z obcym tokenem, bez portalu, bez sekcji, z kluczem publicznym: odmowa przed odczytem czegokolwiek", async () => {
  reset();
  for (const a of [...AKCJE, { action: "sprzataj" }]) {
    for (const o of [{ token: null }, { token: "obcy" }, { token: "anon" }, { token: "service" }]) assertEquals((await wolaj(a, o)).http, 403, a.action);
    for (const meta of [{}, { portal_admin: true }, { portal: "true", portal_admin: true }, { portal: true, portal_sections: [] }, { portal: true, portal_sections: ["rejestracja", "biezaca", "legalizacja"] }]) { jako(meta); assertEquals((await wolaj(a)).http, 403, a.action + JSON.stringify(meta)); }
  }
  bezDanych();
  for (const zle of ["", "[]", "null", "x", "5"]) assertEquals((await wolaj(zle)).http, 400);
  assertEquals((await wolaj(JSON.stringify({ action: "lista", x: "a".repeat(6000) }))).http, 413);
  admin();
  for (const a of ["constructor", "__proto__", "", undefined, 5, {}]) assertEquals((await wolaj({ action: a })).http, 400, String(a));
  assertEquals((await H(new Request("http://f.test/maile", { method: "GET" }))).status, 405);
});

Deno.test("wyłączony klucz rejestru, przodek albo zepsuta lista: odmowa; wyłączone pobieranie zostawia podgląd; administrator bez ograniczeń", async () => {
  for (const wyl of [["klienci.maile"], ["klienci"], "tekst", {}, 1]) {
    reset(); kadry(wyl);
    for (const a of AKCJE) assertEquals([(await wolaj(a)).kod, (await wolaj(a)).klucz], ["wylaczone", "klienci.maile"], a.action);
    bezDanych();
  }
  reset(); kadry(["klienci.maile.pobieranie"]);
  for (const a of ["zalacznik", "eml"]) assertEquals((await wolaj({ action: a, id: ID(1), nr: 0 })).klucz, "klienci.maile.pobieranie");
  assertEquals((await wolaj({ action: "szczegoly", id: ID(1) })).mail.tresc, "Treść 1");
  assertEquals((await wolaj({ action: "lista" })).ja, { admin: false, pobieranie: false });
  for (const wyl of [["klienci"], "tekst"]) { reset(); admin({ portal_wylaczone: wyl }); for (const a of AKCJE) assertEquals((await wolaj(a)).http, 200, a.action); }
});

// [who, the rows they see; the send log of Poczta (p1, p2) is the administrator's alone] — the same for the list and for every action on a single row
const WSZYSTKIE = [...Array.from({ length: 8 }, (_x, i) => ID(i + 1)), "p1", "p2"];
const MACIERZ: [string, () => void, string[]][] = [
  ["administrator", () => admin(), WSZYSTKIE],
  ["kadry", () => kadry(), [ID(1), ID(2), ID(3)]],
  ["księgowość", () => ksieg(), [ID(3)]],
  ["bez listy sekcji = wszystkie sekcje", () => jako({ portal: true }), [ID(1), ID(2), ID(3)]],
  ["kadry bez zgłoszeń", () => kadry(["kadry.zgloszenia"]), [ID(2), ID(3)]],
  ["kadry bez modułu Kadry", () => kadry(["kadry"]), [ID(3)]],
  ["kadry bez kontroli i rozsyłek", () => kadry(["kadry.kontrola", "klienci.rozsylki"]), [ID(1)]],
  ["kadry bez dziennika rozsyłek", () => kadry(["klienci.rozsylki.dziennik"]), [ID(1), ID(2)]],
  ["kadry bez skrzynki", () => kadry(["poczta.kadry"]), [ID(1), ID(2), ID(3)]],
  ["księgowość bez poczty", () => ksieg(["poczta"]), [ID(3)]],
  ["księgowość bez niczego", () => ksieg(["poczta", "klienci.rozsylki", "ksiegowosc.windykacja"]), []],
];
for (const [opis, kto, widzi] of MACIERZ) {
  Deno.test("dostęp do wierszy: " + opis, async () => {
    reset(); kto();
    const l = await wolaj({ action: "lista" });
    assertEquals([l.http, l.wiersze.map((w: Any) => w.id)], [200, widzi]);
    if (!widzi.length) assert(!zadania.some((z) => z.p.includes("maile_lista")), "pusta lista działów nie pyta bazy");
    // a row one may not see answers exactly like one that does not exist, and leaves no trace in the log
    const nieMa = await wolaj({ action: "szczegoly", id: ID(99) });
    assertEquals(nieMa.http, 404);
    for (const id of WSZYSTKIE) {
      for (const action of ["szczegoly", "zalacznik", "eml"]) {
        T.maile_dostep = [];
        const r = await wolaj({ action, id, nr: 0 });
        if (!widzi.includes(id)) { assertEquals(r, nieMa, action + id); assertEquals(T.maile_dostep, []); }
        else assert(action !== "szczegoly" || r.mail.id === id, action + id);
      }
      if (opis !== "administrator") assertEquals((await wolaj({ action: "usun", id })).http, 403);
    }
    assertEquals([T.maile_wyslane.length, T.poczta_wyslane.length], [8, 2]);
    // even if the database handed out too much, the function drops it
    const bylo = RPC.maile_lista;
    RPC.maile_lista = (b) => bylo({ ...b, p_admin: true });
    try { assertEquals((await wolaj({ action: "lista" })).wiersze.map((w: Any) => w.id), widzi); } finally { RPC.maile_lista = bylo; }
  });
}

Deno.test("Poczta: tylko metadane, bez tekstu błędu serwera; nie da się jej pobrać ani usunąć z rejestru", async () => {
  reset(); admin();
  const r = await wolaj({ action: "szczegoly", id: "p1" });
  assertEquals([r.mail.tresc, r.mail.bez_tresci, r.mail.zalaczniki, r.mail.zalacznikow, r.mail.temat, r.mail.wynik, r.mail.blad], [null, "poczta", [], 2, "Poczta kadry", "ok", null]);
  assert(!JSON.stringify(r).includes("tekst serwera"));
  assertEquals(T.maile_dostep, [{ kto: "osoba@example.test", akcja: "otwarcie", mail: "p1", szczegoly: null }]);
  admin();
  assertEquals((await wolaj({ action: "szczegoly", id: "p2" })).mail.wynik, "niepewny");
  for (const action of ["eml", "zalacznik", "usun"]) assertEquals((await wolaj({ action, id: "p1", nr: 0 })).http, 400);
  assertEquals(T.poczta_wyslane.length, 2);
});

Deno.test("rozsyłki: adresy zamaskowane dla osób bez danych kontaktowych — na liście, w szczegółach, w .eml i w wyszukiwaniu", async () => {
  for (const [kto, pelne] of [[() => admin(), true], [() => kadry(), true], [() => kadry(["klienci.baza.kontakty"]), false], [() => kadry(["klienci.baza"]), false], [() => ksieg(), false]] as [() => void, boolean][]) {
    reset(); kto();
    const l = await wolaj({ action: "lista" }), w = l.wiersze.find((x: Any) => x.id === ID(3)), s = await wolaj({ action: "szczegoly", id: ID(3) }), e = await wolaj({ action: "eml", id: ID(3) });
    const adres = pelne ? "firma3@example.test" : "f***@example.test";
    assertEquals([w.do_adresy, s.mail.do_adresy, e.plik.includes("To: " + adres)], [[adres], [adres], true]);
    if (!pelne) assert(!(JSON.stringify([l, s]) + e.plik).includes("firma3@"));
    assertEquals(zadania.find((z) => z.p.includes("maile_lista"))!.body.p_bez_adresow, pelne ? [] : ["klienci.rozsylki.dziennik"]);
  }
  assertEquals(["jan@x.test", "j@x.test", "jan", "", "a@b@c.test"].map(L.maskaAdresu), ["j***@x.test", "j***@x.test", "j***", "", "a***@c.test"]);
});

// ---------------------------------------------------------------- downloads
Deno.test("załącznik: wymuszone pobranie, bezpieczna nazwa, zgodna suma kontrolna, wpis w dzienniku; złe numery i ścieżki", async () => {
  reset(); kadry();
  const r = await surowe({ action: "zalacznik", id: ID(1), nr: 0 });
  assertEquals([r.status, r.headers.get("content-type"), r.headers.get("x-content-type-options"), r.headers.get("cache-control"), r.headers.get("content-security-policy")], [200, "application/octet-stream", "nosniff", "no-store", "default-src 'none'; sandbox"]);
  assertEquals(r.headers.get("content-disposition"), `attachment; filename="_Komplet ____.pdf"; filename*=UTF-8''_Komplet%20%C5%BB%C3%B3%C5%82%C4%87.pdf`);
  assertEquals(new Uint8Array(await r.arrayBuffer()), PLIK_A);
  assertEquals(T.maile_dostep, [{ kto: "osoba@example.test", akcja: "zalacznik", mail: ID(1), szczegoly: "plik nr 1" }]);
  // the details name the files safely and never say where they are kept
  const d = await wolaj({ action: "szczegoly", id: ID(1) });
  assertEquals(d.mail.zalaczniki, [{ nr: 0, nazwa: "_Komplet Żółć.pdf", rozmiar: PLIK_A.length, kopia: true }, { nr: 1, nazwa: "brak.pdf", rozmiar: 5, kopia: false }]);
  assert(!JSON.stringify(d).includes(SHA_A));
  for (const nr of [-1, 2, 99, 0.5, "0", null, "__proto__", "length", undefined]) assertEquals((await wolaj({ action: "zalacznik", id: ID(1), nr })).http, 404, String(nr));
  assertEquals((await wolaj({ action: "zalacznik", id: ID(1), nr: 1 })).http, 404);
  // a path that is not exactly <its sha256>/<8 hex> is never asked of the bucket
  for (const sciezka of ["../kopie/x", PB, SHA_A + "/../" + PB, PA + "/x", "/" + PA, PA + "?x=1", PA.toUpperCase()]) {
    reset(); T.maile_wyslane[0].zalaczniki[0].sciezka = sciezka;
    assertEquals((await wolaj({ action: "zalacznik", id: ID(1), nr: 0 })).http, 502, sciezka);
    assert(!zadania.some((z) => z.p.includes("/storage/")), sciezka);
  }
  // changed or missing content is not handed out
  reset(); magazyn[PA] = PLIK_B; assertEquals((await wolaj({ action: "zalacznik", id: ID(1), nr: 0 })).http, 502);
  reset(); magazyn = {}; assertEquals((await wolaj({ action: "zalacznik", id: ID(1), nr: 0 })).http, 502);
  // ids
  reset(); admin();
  for (const id of ["", null, 5, {}, [ID(1)], "x", ID(1) + "&select=*", ID(1) + "\n", "p", "p0", "p-1", "p1&x", "p1\n", "p" + "9".repeat(40), "*"]) for (const action of ["szczegoly", "zalacznik", "eml", "usun", "wstrzymaj", "zwolnij"]) assertEquals((await wolaj({ action, id, nr: 0, powod: "spór testowy" })).http, 404, action + JSON.stringify(id));
});

Deno.test("bez wpisu w dzienniku albo bez licznika nic nie jest wydawane; limity; błędy bez szczegółów", async () => {
  for (const b of [{ action: "szczegoly", id: ID(1) }, { action: "zalacznik", id: ID(1), nr: 0 }, { action: "eml", id: ID(1) }]) {
    for (const co of ["/rest/v1/maile_dostep", "/rest/v1/rpc/klienci_limit"]) {
      reset(); kadry(); awaria = (_m, p) => p === co;
      const r = await wolaj(b);
      assertEquals([r.http, r.error], [500, "Wewnętrzny błąd serwera."]);
      assert(!/Treść 1|fikcyjny|tajny/.test(JSON.stringify(r)) && !wyjscia.join().includes("example.test"));
      assert(!zadania.some((z) => z.p.includes("/storage/")));
    }
  }
  reset(); kadry(); LIM["maile-pobranie:osoba@example.test"] = 200; LIM["maile-otwarcie:osoba@example.test"] = 500; LIM["maile-lista:osoba@example.test"] = 3000;
  for (const a of AKCJE.slice(0, 4)) assertEquals((await wolaj(a)).http, 429, a.action);
  assertEquals(T.maile_dostep, []);
});

Deno.test(".eml: oznaczony jako kopia, z treścią i plikami; nagłówków nie da się dopisać; brak treści = brak pliku", async () => {
  reset(); kadry();
  const r = await surowe({ action: "eml", id: ID(1) }), t = td.decode(await r.arrayBuffer());
  assert(/^attachment; filename="kopia-\d{4}-\d\d-\d\d-00000000\.eml"/.test(r.headers.get("content-disposition")!));
  assert(t.startsWith("X-Portal-Kopia: ") && t.includes("\r\nFrom: ") && t.includes("<kadry@example.test>\r\n") && t.includes("\r\nMessage-ID: <m1@example.test>\r\n"));
  // the file may be passed on: no blind copies in it (the page still shows them)
  assert(!/^(Resent-)?Bcc:/im.test(t));
  assertEquals((await wolaj({ action: "szczegoly", id: ID(1) })).mail.udw, ["kadry@example.test"]);
  T.maile_dostep = T.maile_dostep.filter((x) => x.akcja === "eml");
  const czesci = t.split(/--=_kopia_[0-9a-f]{32}/).slice(1, -1), tresc = (c: string) => Uint8Array.from(atob(c.split("\r\n\r\n")[1].replace(/\s/g, "")), (x) => x.charCodeAt(0));
  assertEquals(czesci.length, 2);
  const tekst = td.decode(tresc(czesci[0]));
  assert(tekst.startsWith("[KOPIA Z REJESTRU PORTALU") && tekst.includes("Bez kopii plików: brak.pdf") && tekst.endsWith("Treść 1"), tekst);
  assertEquals(tresc(czesci[1]), PLIK_A);
  assert(czesci[1].includes("Content-Disposition: attachment"));
  assertEquals(T.maile_dostep.map((x) => x.akcja), ["eml"]);
  // stored values with line breaks or rubbish never become headers
  const zly = td.decode(L.budujEml({ id: "x\r\nX-Zly: 1", czas: "2026-12-01T10:00:00Z", od: "A\r\nX-Zly: 1 <a@example.test>", do_adresy: ["b@example.test\r\nX-Zly: 1", "c@example.test"], dw: ["nie adres"], temat: "T\r\nX-Zly: 1", tresc: "t", message_id: "<a@b>\r\nX-Zly: 1", wynik: "blad" },
    [{ nazwa: 'a"\r\nX-Zly: 1.pdf', typ: "text/html\r\nX-Zly: 1", bytes: new Uint8Array([1]), rozmiar: 1 }]));
  assert(!/^X-Zly/m.test(zly) && zly.includes("To: c@example.test\r\n") && !zly.includes("Cc:") && !zly.includes("Message-ID"));
  assert(zly.includes("Date: Tue, 01 Dec 2026 10:00:00 +0000\r\n"));
  admin();
  assertEquals((await wolaj({ action: "eml", id: ID(4) })).http, 404);
});

// ---------------------------------------------------------------- deleting, retention, shared files
Deno.test("usuwanie: tylko administrator, zapisane; plik znika dopiero, gdy nie używa go żadna wiadomość", async () => {
  reset();
  T.maile_wyslane[1].zalaczniki = [{ nazwa: "x.pdf", sciezka: PA, sha256: SHA_A }];
  kadry(); assertEquals((await wolaj({ action: "usun", id: ID(1) })).http, 403); assertEquals((await wolaj({ action: "dziennik" })).http, 403);
  assertEquals(T.maile_wyslane.length, 8);
  admin();
  assertEquals((await wolaj({ action: "usun", id: ID(1) })).ok, true);
  assertEquals([PA in magazyn, T.maile_pliki.length], [true, 1], "druga wiadomość nadal go używa");
  assertEquals((await wolaj({ action: "usun", id: ID(1) })).http, 404);
  assertEquals((await wolaj({ action: "usun", id: ID(2) })).ok, true);
  assertEquals([PA in magazyn, T.maile_pliki.length], [false, 0]);
  assertEquals((await wolaj({ action: "dziennik" })).wpisy.map((x: Any) => [x.kto, x.akcja, x.mail]), [["osoba@example.test", "usuniecie", ID(1)], ["osoba@example.test", "usuniecie", ID(2)]]);
  assertEquals((await wolaj({ action: "dziennik", id: ID(2) })).wpisy.length, 1);
  assertEquals((await wolaj({ action: "dziennik", id: "x&kto=eq.y" })).http, 404);
  // a storage failure does not undo the deletion; the next cleaning finishes it
  reset(); admin(); awaria = (m, p) => m === "DELETE" && p.startsWith("/storage");
  assertEquals((await wolaj({ action: "usun", id: ID(1) })).ok, true);
  assertEquals([T.maile_pliki.length, PA in magazyn], [1, true]);
  awaria = null;
  assertEquals((await wolaj({ action: "sprzataj" }, { token: null, h: { "x-cron-key": CRON } })).pliki, 1);
  assertEquals([T.maile_pliki.length, PA in magazyn], [0, false]);
});

Deno.test("sprzątanie: tylko harmonogram; powtarzalne; wspólny plik zostaje, dopóki używa go nowsza wiadomość; przerwane w połowie kończy się przy następnym", async () => {
  const cron = (h: Record<string, string> = { "x-cron-key": CRON }) => wolaj({ action: "sprzataj" }, { token: null, h });
  reset(); admin();
  assertEquals((await wolaj({ action: "sprzataj" })).http, 403, "administrator też nie");
  for (const k of ["", "zly", CRON + "x", CRON.slice(0, -1) + "X"]) assertEquals((await cron({ "x-cron-key": k })).http, 403);
  assertEquals(zadania, []);
  // the scheduler's key opens nothing else
  for (const a of AKCJE) assertEquals((await wolaj(a, { token: null, h: { "x-cron-key": CRON } })).http, 403, a.action);

  // an old and a newer mail with the same file, one past the whole period, and a file of the old one alone
  const z = (sciezka: string, sha256: string) => ({ nazwa: "x.pdf", typ: "application/pdf", rozmiar: 1, sha256, sciezka });
  T.maile_wyslane[0].czas = dni(400); T.maile_wyslane[0].zalaczniki = [z(PA, SHA_A), z(PB, SHA_B)];
  T.maile_wyslane[1].zalaczniki = [z(PA, SHA_A)];
  T.maile_wyslane[2].czas = dni(1200);
  T.maile_pliki = [PA, PB].map((sciezka) => ({ sciezka, usuwany_at: null, uzyto: 0 }));
  // dies between the database and the bucket
  awaria = (m, p) => m === "DELETE" && p.startsWith("/storage");
  assertEquals((await cron()).http, 500);
  assertEquals([T.maile_wyslane.length, T.maile_wyslane[0].tresc, T.maile_wyslane[0].bez_tresci, T.maile_wyslane[0].zalaczniki[0]], [7, null, "retencja", { nazwa: "x.pdf", typ: "application/pdf", rozmiar: 1 }]);
  assertEquals([PA in magazyn, PB in magazyn], [true, true]);
  // dies after the bucket: the entry is still marked
  awaria = (m, p) => m === "DELETE" && p === "/rest/v1/maile_pliki";
  assertEquals((await cron()).http, 500);
  assertEquals([PA in magazyn, PB in magazyn, T.maile_pliki.length], [true, false, 2]);
  awaria = null;
  assertEquals(await cron(), { http: 200, ok: true, usunieto: { tresc: 0, zalaczniki: 0, zapisy: 0, poczta: 0 }, pliki: 1 });
  assertEquals(await cron(), { http: 200, ok: true, usunieto: { tresc: 0, zalaczniki: 0, zapisy: 0, poczta: 0 }, pliki: 0 });
  assertEquals([PA in magazyn, T.maile_pliki.map((p) => p.sciezka)], [true, [PA]]);
  // the old mail still shows as a record, without text and without a copy to download
  kadry();
  assertEquals((await wolaj({ action: "zalacznik", id: ID(1), nr: 0 })).http, 404);
  assertEquals((await wolaj({ action: "eml", id: ID(1) })).http, 404);

  // wrong settings: no record is touched and it is said so; no settings: the defaults
  // (the older setting without zalaczniki_miesiecy is one of them: it must not delete at 36 months)
  for (const value of [{ tresc_miesiecy: 0, zapis_miesiecy: 36, zalaczniki_miesiecy: 12 }, { tresc_miesiecy: 36, zapis_miesiecy: 36 }]) {
    reset(); T.portal_ustawienia[0].value = value; T.maile_wyslane[0].czas = T.poczta_wyslane[0].at = dni(5000);
    assertEquals((await cron()).http, 500);
    assert(!zadania.some((x) => x.p.includes("maile_sprzataj")) && T.maile_wyslane.length === 8 && T.poczta_wyslane.length === 2);
    admin(); assertEquals((await wolaj({ action: "lista" })).okresy, null);
  }
  // the database still without the new function: an error, and nothing is removed
  reset(); T.maile_wyslane[0].czas = dni(5000); awaria = (_m, p) => p.endsWith("/rpc/maile_sprzataj");
  assertEquals((await cron()).http, 500);
  assertEquals([T.maile_wyslane.length, PA in magazyn], [8, true]);
  reset(); T.portal_ustawienia = [];
  await cron();
  assertEquals(zadania.find((x) => x.p.includes("maile_sprzataj"))!.body, { p_tresc: 84, p_zapis: 84, p_zalaczniki: 36 });
  // settings that cannot be read are not "no settings"
  reset(); awaria = (_m, p) => p === "/rest/v1/portal_ustawienia";
  assertEquals((await cron()).http, 500);
  assertEquals(T.maile_wyslane.length, 8);
  // past the period a record is closed at once, before the nightly cleaning removes it
  reset(); admin(); T.maile_wyslane[0].czas = dni(1200);
  assertEquals((await wolaj({ action: "szczegoly", id: ID(1) })).http, 404);
  assertEquals((await wolaj({ action: "lista" })).okresy, { tresc: 12, zapis: 36, zalaczniki: 12 });
  assertEquals(zadania.find((x) => x.p.includes("maile_lista"))!.body.p_miesiecy, 36);
});

Deno.test("„nie usuwać — spór”: tylko administrator, powód wymagany i niewidoczny dla innych, chroni przed sprzątaniem i usunięciem", async () => {
  const cron = () => wolaj({ action: "sprzataj" }, { token: null, h: { "x-cron-key": CRON } });
  const powod = "Spór testowy o termin";
  // nobody else sets, lifts or lists holds
  reset(); T.maile_wstrzymane = [{ mail: ID(2), powod, kto: "szef@example.test", at: dni(1) }];
  for (const kto of [kadry, ksieg]) {
    kto();
    for (const b of [{ action: "wstrzymaj", id: ID(3), powod }, { action: "zwolnij", id: ID(2) }, { action: "lista", wstrzymane: true }]) assertEquals((await wolaj(b)).http, 403, b.action);
  }
  bezDanych();
  kadry();
  const r = JSON.stringify([await wolaj({ action: "lista" }), await wolaj({ action: "szczegoly", id: ID(2) })]);
  assert(!r.includes("wstrzym") && !r.includes("Spór") && !r.includes("szef@"), "ani oznaczenia, ani powodu");
  assert(!zadania.some((z) => z.p.includes("maile_wstrzymane")), "nie pyta nawet o oznaczenia");

  // setting: the reason is checked by the server and goes nowhere but the hold itself
  reset(); admin();
  for (const zly of [undefined, "", "  ", "ab", "x".repeat(301), {}]) assertEquals((await wolaj({ action: "wstrzymaj", id: ID(1), powod: zly })).http, 400);
  assertEquals(T.maile_wstrzymane, []);
  for (const id of [ID(1), "p1"]) {
    assertEquals(await wolaj({ action: "wstrzymaj", id, powod: "  " + powod + "\n" }), { http: 200, ok: true });
    assertEquals((await wolaj({ action: "wstrzymaj", id, powod: "inny powód" })).http, 409);
  }
  for (const id of [ID(99), "p99"]) for (const action of ["wstrzymaj", "zwolnij"]) assertEquals((await wolaj({ action, id, powod })).http, 404);
  assertEquals(T.maile_wstrzymane.map((h) => [h.mail, h.powod, h.kto]), [[ID(1), powod, "osoba@example.test"], ["p1", powod, "osoba@example.test"]]);
  assertEquals(T.maile_dostep.map((x) => x.akcja + x.mail), ["wstrzymanie" + ID(1), "wstrzymaniep1"]);
  assert(!JSON.stringify([(await wolaj({ action: "dziennik" })), wyjscia]).includes("Spór"));
  const l = await wolaj({ action: "lista", wstrzymane: true });
  assertEquals(l.wiersze.map((w: Any) => [w.id, w.wstrzymanie.powod, w.wstrzymanie.usunie]), [[ID(1), powod, []], ["p1", powod, []]]);
  assertEquals((await wolaj({ action: "lista" })).wiersze.filter((w: Any) => w.wstrzymanie === null).length, 8);
  assertEquals((await wolaj({ action: "szczegoly", id: "p1" })).mail.wstrzymanie.powod, powod);

  // deleting by hand: a clear refusal, also when only the database knows of the hold; any other failure stays a failure
  const u = await wolaj({ action: "usun", id: ID(1) });
  assertEquals([u.http, T.maile_wyslane.length, PA in magazyn], [409, 8, true]);
  assert(u.error.includes("najpierw zdejmij to oznaczenie") && !JSON.stringify(u).includes("tajny"));
  awaria = (_m, p) => p.endsWith("/rpc/maile_usun");
  assertEquals((await wolaj({ action: "usun", id: ID(1) })).http, 500);
  awaria = null;

  // long past every period: kept whole by the cleaning, open and downloadable — for administrators
  T.maile_wyslane[0].czas = T.poczta_wyslane[0].at = T.poczta_wyslane[1].at = dni(4000);
  assertEquals((await cron()).usunieto, { tresc: 0, zalaczniki: 0, zapisy: 0, poczta: 1 });
  assertEquals([T.poczta_wyslane.map((p) => p.id), T.maile_wyslane[0].tresc, PA in magazyn], [[1], "Treść 1", true]);
  const p = (await wolaj({ action: "lista" })).wiersze.filter((w: Any) => w.wstrzymanie);
  assertEquals(p.map((w: Any) => [w.id, w.wstrzymanie.usunie]), [[ID(1), ["zapis"]], ["p1", ["zapis"]]]);
  assertEquals([(await wolaj({ action: "szczegoly", id: ID(1) })).mail.tresc, (await wolaj({ action: "szczegoly", id: "p1" })).http], ["Treść 1", 200]);
  assertEquals(new Uint8Array(await (await surowe({ action: "zalacznik", id: ID(1), nr: 0 })).arrayBuffer()), PLIK_A);
  assertEquals((await surowe({ action: "eml", id: ID(1) })).status, 200);
  // to anybody else the record is as closed as if it had been removed
  kadry();
  const brak = await wolaj({ action: "szczegoly", id: ID(99) });
  for (const action of ["szczegoly", "zalacznik", "eml"]) assertEquals(await wolaj({ action, id: ID(1), nr: 0 }), brak);
  assert(!(await wolaj({ action: "lista" })).wiersze.some((w: Any) => w.id === ID(1)));
  // …and within the record's period its text and files are closed at their own limits
  T.maile_wyslane[0].czas = dni(500);
  const s = await wolaj({ action: "szczegoly", id: ID(1) });
  assertEquals([s.mail.tresc, s.mail.bez_tresci, s.mail.zalaczniki.map((z: Any) => z.kopia), s.mail.zalaczniki_po_okresie], [null, "retencja", [false, false], true]);
  for (const action of ["zalacznik", "eml"]) assertEquals((await wolaj({ action, id: ID(1), nr: 0 })).http, 404);
  assertEquals((await wolaj({ action: "lista" })).wiersze.find((w: Any) => w.id === ID(1)).ma_tresc, false);
  admin();
  assertEquals((await wolaj({ action: "szczegoly", id: ID(1) })).mail.tresc, "Treść 1");
  T.maile_wyslane[0].czas = dni(4000);

  // lifting: the reason is gone, both steps are in the log, the next cleaning removes the mail and then its file
  for (const id of [ID(1), "p1"]) assertEquals(await wolaj({ action: "zwolnij", id }), { http: 200, ok: true });
  assertEquals([T.maile_wstrzymane, T.maile_dostep.slice(-2).map((x) => x.akcja + x.mail)], [[], ["zwolnienie" + ID(1), "zwolnieniep1"]]);
  assertEquals((await wolaj({ action: "zwolnij", id: ID(2) })).http, 409);
  assertEquals((await wolaj({ action: "szczegoly", id: ID(1) })).http, 404);
  assertEquals(await cron(), { http: 200, ok: true, usunieto: { tresc: 0, zalaczniki: 0, zapisy: 1, poczta: 1 }, pliki: 1 });
  assertEquals([T.poczta_wyslane, PA in magazyn], [[], false]);

  // wrong settings stop the deleting, not the closing: what a hold has kept stays closed to others (default periods)
  for (const [ile, http] of [[4000, 404], [1200, 200]]) {
    reset(); kadry(); T.portal_ustawienia[0].value = { tresc_miesiecy: 0 }; T.maile_wyslane[0].czas = dni(ile);
    T.maile_wstrzymane = [{ mail: ID(1), powod, kto: "szef@example.test", at: dni(1) }];
    const x = await wolaj({ action: "szczegoly", id: ID(1) }), l = await wolaj({ action: "lista" });
    assertEquals([x.http, l.wiersze.some((w: Any) => w.id === ID(1)), l.okresy], [http, http === 200, null]);
    if (http === 200) assertEquals(x.mail.zalaczniki.map((z: Any) => z.kopia), [false, false]);
    assertEquals((await wolaj({ action: "zalacznik", id: ID(1), nr: 0 })).http, 404);
  }

  // when the holds cannot be read, an administrator gets an error, not a mail that looks free
  reset(); admin(); awaria = (_m, x) => x === "/rest/v1/maile_wstrzymane";
  for (const b of [{ action: "lista" }, { action: "szczegoly", id: ID(1) }, { action: "usun", id: ID(1) }]) assertEquals((await wolaj(b)).http, 500);
  assertEquals(T.maile_wyslane.length, 8);
});

Deno.test("załączniki wygasają przed treścią: zostają nazwy, rozmiary, treść i zapis", async () => {
  reset(); admin();
  T.portal_ustawienia[0].value = { tresc_miesiecy: 84, zapis_miesiecy: 84, zalaczniki_miesiecy: 36 };
  T.maile_wyslane[0].czas = dni(1200);
  const r = await wolaj({ action: "sprzataj" }, { token: null, h: { "x-cron-key": CRON } });
  assertEquals([r.usunieto, r.pliki, PA in magazyn], [{ tresc: 0, zalaczniki: 1, zapisy: 0, poczta: 0 }, 1, false]);
  const m = (await wolaj({ action: "szczegoly", id: ID(1) })).mail;
  assertEquals([m.tresc, m.bez_tresci, m.zalaczniki_po_okresie, m.zalaczniki.map((z: Any) => [z.nazwa, z.rozmiar, z.kopia])], ["Treść 1", null, true, [["_Komplet Żółć.pdf", PLIK_A.length, false], ["brak.pdf", 5, false]]]);
  assertEquals((await surowe({ action: "eml", id: ID(1) })).status, 200);
});

Deno.test("okresy, filtry i granice dnia w Warszawie", async () => {
  const ust = (tresc_miesiecy: unknown, zapis_miesiecy: unknown, zalaczniki_miesiecy?: unknown) => ({ tresc_miesiecy, zapis_miesiecy, zalaczniki_miesiecy });
  assertEquals([L.okresy(null), L.okresy(undefined), L.okresy(ust(84, 84, 36)), L.okresy(ust(1, 120, 120))], [{ tresc: 84, zapis: 84, zalaczniki: 36 }, { tresc: 84, zapis: 84, zalaczniki: 36 }, { tresc: 84, zapis: 84, zalaczniki: 36 }, { tresc: 1, zapis: 120, zalaczniki: 120 }]);
  for (const v of ["12", 5, [], true, {}, { tresc_miesiecy: 6 }, { zalaczniki_miesiecy: 36 }, ust(36, 36), ust(0, 84, 36), ust(-1, 84, 36), ust("84", 84, 36), ust(1.5, 84, 36), ust(85, 84, 36), ust(84, 121, 36), ust(84, 84, 0), ust(84, 84, 85), ust(84, 84, "36"), ust(84, 84, null), ust(84, NaN, 36)]) assertEquals(L.okresy(v), null, JSON.stringify(v));
  // reasons and what goes after lifting
  assertEquals([L.powodWstrzymania("  spór\n o  termin "), L.powodWstrzymania("abc"), L.powodWstrzymania("ż".repeat(300))], ["spór o termin", "abc", "ż".repeat(300)]);
  for (const v of ["", "  ", "ab", " a ", "😀a", "x".repeat(301), null, undefined, 12345, ["spór"], {}]) assertEquals(L.powodWstrzymania(v), null, JSON.stringify(v));
  const O = { tresc: 60, zapis: 84, zalaczniki: 36 }, stary = (m: number) => ({ czas: dni(m * 30.5 + 5), ma_tresc: true, zalacznikow: 1 });
  assertEquals([1, 36, 60, 84].map((m) => L.poZwolnieniu(stary(m), O)), [[], ["zalaczniki"], ["tresc", "zalaczniki"], ["zapis"]]);
  assertEquals([36, 84].map((m) => L.poZwolnieniu({ ...stary(m), ma_tresc: false, zrodlo: "poczta" }, O)), [[], ["zapis"]]); // no copies of files here
  assertEquals([L.poZwolnieniu({ ...stary(60), ma_tresc: false, zalacznikow: 0 }, O), L.poZwolnieniu(stary(84), null)], [[], []]);
  assertEquals([L.poczatekDnia("2026-12-01"), L.poczatekDnia("2026-07-01"), L.poczatekDnia("2026-03-29"), L.poczatekDnia("2026-03-29", 1), L.poczatekDnia("2026-10-25", 1)],
    ["2026-11-30T23:00:00.000Z", "2026-06-30T22:00:00.000Z", "2026-03-28T23:00:00.000Z", "2026-03-29T22:00:00.000Z", "2026-10-25T23:00:00.000Z"]);
  reset(); admin();
  for (const f of [{ od: "x" }, { od: "2026-02-30" }, { od: "2026-12-02", do: "2026-12-01" }, { dzial: "kadry" }, { dzial: "__proto__" }, { dzial: 5 }, { wynik: "x" }, { nip: "1" }, { zgloszenie: "1" }]) assertEquals((await wolaj({ action: "lista", ...f })).http, 400, JSON.stringify(f));
  bezDanych();
  await wolaj({ action: "lista", szukaj: "  Jan_100%  *\n(x) ", od: "2026-12-01", do: "2026-12-01", dzial: "inne", wynik: "blad", nip: "0000000000", zgloszenie: ID(7), strona: 2, p_admin: true, p_limit: 9999 });
  assertEquals(zadania.find((z) => z.p.includes("maile_lista"))!.body, {
    p_szukaj: ["jan_100%", "*", "(x)"], p_od: "2026-11-30T23:00:00.000Z", p_do: "2026-12-01T23:00:00.000Z", p_dzial: "inne", p_wynik: "blad", p_nip: "0000000000", p_zgloszenie: ID(7),
    p_limit: 51, p_offset: 100, p_admin: true, p_dzialy: [], p_bez_adresow: [], p_miesiecy: 36,
  }); // (no p_wstrzymane unless asked for)
  // nothing the page sends can widen the access
  reset(); kadry();
  await wolaj({ action: "lista", p_admin: true, p_dzialy: ["poczta.ksiegowosc"], admin: true });
  const b = zadania.find((z) => z.p.includes("maile_lista"))!.body;
  assertEquals([b.p_admin, b.p_dzialy], [false, ["kadry.zgloszenia", "kadry.kontrola", "kadry.rozliczenia", "klienci.rozsylki.dziennik"]]);
  // paging: one row more than a page says that there is a next one
  reset(); admin(); T.maile_wyslane = Array.from({ length: 60 }, (_x, i) => ({ ...T.maile_wyslane[0], id: ID(i + 100) })); T.poczta_wyslane = [];
  const s0 = await wolaj({ action: "lista" }), s1 = await wolaj({ action: "lista", strona: 1 });
  assertEquals([s0.wiersze.length, s0.dalej, s1.wiersze.length, s1.dalej, s1.strona], [50, true, 10, false, 1]);
});

Deno.test("migracja: RLS bez żadnego dostępu z przeglądarki, prywatny bucket w kopii plików, zadanie harmonogramu jak inne", async () => {
  const czytaj = (p: string) => Deno.readTextFile(new URL(p, import.meta.url));
  const sql = await czytaj("../../migrations/maile_wyslane.sql");
  for (const t of ["maile_wyslane", "maile_pliki", "maile_dostep"]) assert(new RegExp(`alter table public\\.${t} +enable row level security`).test(sql), t);
  assert(sql.includes("revoke all on public.maile_wyslane, public.maile_pliki, public.maile_dostep from anon, authenticated"));
  assert(!/create policy|to (anon|authenticated)\b|grant [^;]* on /i.test(sql.replace(/grant execute on function/g, "")));
  assert(sql.includes("revoke all on sequence public.maile_dostep_id_seq from anon, authenticated"));
  assert(sql.includes("$$select public.portal_cron_call('maile', 'sprzataj')$$") && sql.includes("cron.unschedule(jobname)"));
  const funkcje = [...sql.matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1]).filter((f) => f !== "maile_szukaj_trg");
  for (const f of funkcje) assert(sql.includes(`'${f}(`), f + ": brak odebrania uprawnień");
  assert((await import("../kopia/logic.ts")).BUCKETY.includes("maile-wyslane"));
  // the newer migration: the same rules, the older versions dropped, only the untouched setting changed
  const nowa = await czytaj("../../migrations/maile_przechowywanie.sql");
  assert(/alter table public\.maile_wstrzymane enable row level security/.test(nowa) && nowa.includes("revoke all on public.maile_wstrzymane from anon, authenticated, service_role;\ngrant select on public.maile_wstrzymane to service_role;"));
  assert(nowa.includes("current_setting('transaction_isolation') <> 'read committed'") && nowa.includes("before truncate on public.%I"));
  assert(!/create policy|generated always|serial|to (anon|authenticated)\b/i.test(nowa));
  for (const m of nowa.matchAll(/create or replace function public\.(\w+)[^]*?as \$\$/g)) {
    assert(m[0].includes("security definer set search_path = ''"), m[1]);
    assert(m[1] === "maile_wstrzymane_trg" ? nowa.includes("revoke all on function public.maile_wstrzymane_trg()") : nowa.includes(`'${m[1]}(`), m[1] + ": brak odebrania uprawnień");
  }
  assert(nowa.includes("drop function if exists public.maile_sprzataj(integer, integer);") && nowa.includes("drop function if exists public.maile_lista(boolean,"));
  assert(nowa.includes(`and value = '{"tresc_miesiecy": 36, "zapis_miesiecy": 36}'::jsonb`));
  assert(Object.keys(L.DZIALY).every((d) => /^[a-z][a-z0-9_.]{1,79}$/.test(d)));
});
