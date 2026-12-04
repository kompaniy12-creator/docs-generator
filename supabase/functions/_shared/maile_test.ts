// deno test -A supabase/functions/_shared/maile_test.ts
// The registry of sent e-mails, the recording side: a failure here never touches a send, secrets are never
// stored, one file is kept once. Every request is answered by an in-memory stand-in; nothing is sent.
// Fictional people, firms, links and "secrets" only.
import { assert, assertEquals, assertStrictEquals } from "jsr:@std/assert@1";

// deno-lint-ignore no-explicit-any
type Any = any;
Deno.env.set("SUPABASE_URL", "http://db.test");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
const { BEZ_TRESCI, bezpiecznaNazwa, DANE_USUNIETE, htmlNaTekst, kodBledu, LINK_USUNIETY, maskuj, MAX_PLIK, opoznienie, rekord, zRejestrem } = await import("./maile.ts");
opoznienie.ms = 0;

type Zad = { metoda: string; sciezka: string; body: Any; h: Headers };
const zadania: Zad[] = [], wyjscia: string[] = [];
let tabela: Any[] = [], pliki: Record<string, { sciezka: string; gotowy: boolean }> = {}, magazyn: Record<string, Uint8Array> = {};
let awaria: ((z: Zad) => Response | Error | null) | null = null;
let czekajace: Promise<unknown>[] = [];
(globalThis as Any).EdgeRuntime = { waitUntil: (p: Promise<unknown>) => { czekajace.push(p); } };
console.error = (...a: Any[]) => { wyjscia.push(a.map(String).join(" ")); };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
// deno-lint-ignore require-await
globalThis.fetch = (async (input: Any, init: Any = {}) => {
  const u = new URL(String(input));
  assertEquals(u.host, "db.test", "nic nie wychodzi na zewnątrz");
  assert(init.signal instanceof AbortSignal, "każde żądanie ma limit czasu");
  const z: Zad = { metoda: init.method, sciezka: u.pathname + u.search, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body, h: new Headers(init.headers) };
  zadania.push(z);
  const a = awaria?.(z);
  if (a instanceof Error) throw a;
  if (a) return a;
  if (u.pathname === "/rest/v1/rpc/maile_plik") { pliki[z.body.p_sha] ??= { sciezka: z.body.p_sha + "/0a1b2c3d", gotowy: false }; return J([pliki[z.body.p_sha]]); }
  if (u.pathname === "/rest/v1/maile_wyslane" && z.metoda === "POST") { if (!tabela.some((r) => r.id === z.body.id)) tabela.push(structuredClone(z.body)); return new Response(null, { status: 201 }); }
  if (u.pathname === "/rest/v1/maile_wyslane" && z.metoda === "PATCH") { Object.assign(tabela.find((r) => "eq." + r.id === u.searchParams.get("id")), structuredClone(z.body)); return new Response(null, { status: 204 }); }
  if (u.pathname === "/rest/v1/maile_pliki") { Object.values(pliki).find((p) => "eq." + p.sciezka === u.searchParams.get("sciezka"))!.gotowy = true; return new Response(null, { status: 204 }); }
  if (u.pathname.startsWith("/storage/v1/object/maile-wyslane/")) { magazyn[u.pathname.slice(33)] = z.body; return J({}); }
  throw new Error("nieoczekiwane żądanie " + u.pathname);
}) as typeof fetch;
function reset() { zadania.length = wyjscia.length = 0; tabela = []; pliki = {}; magazyn = {}; awaria = null; czekajace = []; }
const koniec = async () => { await Promise.all(czekajace); };
const M = (o: Any = {}) => ({ funkcja: "wyslij-komplet", rodzaj: "komplet", dzial: "kadry.zgloszenia", od: "Biuro <biuro@example.test>", do: "firma@example.test", temat: "Temat", tekst: "Dzień dobry", ...o });

// ---------------------------------------------------------------- a send is never touched
Deno.test("zapis nie opóźnia wysyłki i nie zmienia wyniku; wysyłka jest dokładnie jedna", async () => {
  reset();
  let ile = 0;
  const info = { messageId: "<abc@example.test>" };
  // the registry does not answer at all: the send is over anyway
  let pusc: (v: Response) => void = () => {};
  const stary = globalThis.fetch;
  globalThis.fetch = (() => new Promise((r) => { pusc = r; })) as typeof fetch;
  try {
    const w = await zRejestrem(M(), () => { ile++; return Promise.resolve(info); });
    assertStrictEquals(w, info);
    assertEquals([ile, czekajace.length], [1, 1]);
  } finally { await new Promise((r) => setTimeout(r, 20)); globalThis.fetch = stary; pusc(new Response(null, { status: 201 })); }
  await koniec();
});

Deno.test("każda awaria rejestru: wysyłka udana pozostaje udana, w konsoli tylko krótki kod bez danych", async () => {
  const awarie: [string, (z: Zad) => Response | Error | null][] = [
    ["sieć", () => new TypeError("error sending request for url (http://db.test/?apikey=service) firma@example.test")],
    ["odmowa bazy", () => J({ message: "tajne: firma@example.test" }, 400)],
    ["baza 503", () => J({}, 503)],
    ["plik: baza", (z) => z.sciezka.includes("maile_plik") ? J({}, 500) : null],
    ["plik: śmieci", (z) => z.sciezka.includes("rpc/maile_plik") ? J([{ sciezka: "../../kopie/x", gotowy: true }]) : null],
    ["plik: magazyn", (z) => z.sciezka.startsWith("/storage") ? J({}, 413) : null],
    ["zapis plików", (z) => z.metoda === "PATCH" && z.sciezka.includes("maile_wyslane") ? J({}, 500) : null],
  ];
  for (const [opis, a] of awarie) {
    reset(); awaria = a;
    let ile = 0;
    const w = await zRejestrem(M({ zalaczniki: [{ nazwa: "a.pdf", typ: "application/pdf", bytes: new Uint8Array([1, 2]) }] }), () => { ile++; return Promise.resolve("<id@example.test>"); });
    await koniec();
    assertEquals([w, ile], ["<id@example.test>", 1], opis);
    assert(wyjscia.length >= 1, opis + ": kod w konsoli");
    for (const x of wyjscia) assert(x.length < 60 && !/example\.test|service|apikey|tajne/.test(x), opis + ": " + x);
    assert(tabela.every((r) => r.zalaczniki.every((z: Any) => z.sciezka === null)), opis + ": bez wskazania nieistniejącej kopii");
  }
  // no background facility, a broken one, data that cannot be read: still nothing is thrown
  const rt = (globalThis as Any).EdgeRuntime;
  try {
    for (const zle of [undefined, { waitUntil: () => { throw new Error("x"); } }]) { reset(); (globalThis as Any).EdgeRuntime = zle; assertEquals(await zRejestrem(M(), () => Promise.resolve(7)), 7); }
  } finally { (globalThis as Any).EdgeRuntime = rt; }
  reset();
  assertEquals(await zRejestrem(null as Any, () => Promise.resolve(8)), 8);
  assertEquals(await zRejestrem(M({ zalaczniki: [null] }), () => Promise.resolve({ get messageId() { throw new Error("x"); } } as Any)).then(() => 9), 9);
  await koniec();
});

Deno.test("nieudana wysyłka: ten sam błąd wraca do nadawcy, w rejestrze jest tylko kod", async () => {
  reset();
  const e = Object.assign(new Error("535 5.7.8 password=TajneHaslo1 rejected for firma@example.test"), { code: "EAUTH", responseCode: 535 });
  let zlapany: unknown = null, ile = 0;
  try { await zRejestrem(M(), () => { ile++; return Promise.reject(e); }); } catch (x) { zlapany = x; }
  await koniec();
  assertStrictEquals(zlapany, e);
  assertEquals([ile, tabela.length, tabela[0].wynik, tabela[0].blad, tabela[0].message_id], [1, 1, "blad", "EAUTH 535", null]);
  assert(!JSON.stringify(tabela).includes("TajneHaslo1"));
  for (const [x, kod] of [[null, "nieznany"], ["haslo", "nieznany"], [{ code: "haslo tajne" }, "nieznany"], [{ responseCode: 550 }, "550"], [{ code: "ETIMEDOUT" }, "ETIMEDOUT"], [{ code: "x".repeat(99), responseCode: "https://a" }, "nieznany"]] as const) assertEquals(kodBledu(x), kod);
});

Deno.test("powtórzony zapis (brak odpowiedzi bazy) nie daje drugiego wiersza i nie powtarza wysyłki", async () => {
  reset();
  let n = 0, ile = 0;
  // the first insert is stored, but its answer is lost
  awaria = (z) => { if (z.metoda === "POST" && z.sciezka.includes("maile_wyslane") && ++n === 1) { tabela.push(structuredClone(z.body)); return new TypeError("zerwane"); } return null; };
  await zRejestrem(M(), () => { ile++; return Promise.resolve(null); });
  await koniec();
  assertEquals([n, ile, tabela.length, tabela[0].wynik], [2, 1, 1, "ok"]);
  assert(zadania.filter((z) => z.sciezka.includes("maile_wyslane")).every((z) => z.sciezka.includes("on_conflict=id") && z.h.get("Prefer")!.includes("ignore-duplicates")));
});

// ---------------------------------------------------------------- secrets
const TAJNE = "Zx9" + "kQ2vR7".repeat(6);
Deno.test("maskuj: linki, które coś otwierają, znikają w każdej postaci", () => {
  const linki = [
    "https://docgenerator.td-group.pl/klient/#t=" + TAJNE, "https://docgenerator.td-group.pl/podpis.html?t=" + TAJNE, "docgenerator.td-group.pl/podpis.html#" + TAJNE,
    "https://t.me/Przyklad_bot?start=abc", "t.me/Przyklad_bot?start=" + TAJNE, "https://t.me/+AbCdEf", "https://t.me/joinchat/abc", "http://telegram.me/joinchat/xyz", "tg://resolve?domain=x&start=abc", "https://chat.whatsapp.com/abc", "T.ME/+abc",
    "https://example.test/wypisz/" + TAJNE, "https://example.test/wypisz?token=1", "https://example.test/reset/550e8400-e29b-41d4-a716-446655440000", "https://jan:haslo@example.test/", "https://example.test/a%2Fb",
    "https://bit.ly/3xYzAbC", "https://example.test/x;sid=1", "https://q7w8e9r0t1y2.example.test/", "https://abc.supabase.co/storage/v1/object/sign/x/y.pdf?token=" + TAJNE, "ftp://example.test/plik?x=1", "HTTPS://EXAMPLE.TEST/?K=1", "https://drive.example.test/file/d/1AbCdEfGh/view",
    // addresses that look like ordinary words or numbers: an invitation, a meeting, a short link, a code
    "https://meet.google.com/abc-defg-hij", "https://example.test/invite/zielony-domek", "https://tinyurl.com/abcdef", "example.test/login/482913", "https://docgenerator.td-group.pl/login/482913", "https://td-group.pl.example.test/zaproszenie/abc", "https://zla-td-group.pl/zaproszenie/abc",
  ];
  for (const l of linki) for (const t of [l, `Link: ${l}.`, `(${l})`, `<${l}>`, `"${l}"`, `a\n${l}\nb`, l.replace("://", "\u200b://").replace("\u200b", "")]) {
    const w = maskuj(t);
    assert(w.includes("usunięt"), t + " -> " + w);
    for (const s of [TAJNE, "start=", "token=", "joinchat/", "+AbCdEf", "550e8400", "jan:haslo", "3xYzAbC", "1AbCdEfGh", "q7w8e9r0", "abc-defg", "zielony-domek", "/abcdef", "482913", "zaproszenie/"]) assert(!w.includes(s), t + " -> " + w);
  }
  for (const t of ["_t.me/+AbCdEf_", "...t.me/+AbCdEf", "jan:haslo@example.test/x?k=AbCdEf"]) assert(!maskuj(t).includes("AbCdEf"), t + " -> " + maskuj(t));
  assertEquals(maskuj("Na jaki adres: biuro@example.test?"), "Na jaki adres: biuro@example.test?");
  // a hidden character inside a link does not save it
  assert(!maskuj("https://t.me/\u200bbot?sta\u200brt=" + TAJNE).includes(TAJNE));
});

Deno.test("maskuj: hasła, kody, tokeny i klucze — z etykietą i bez", () => {
  const przypadki: [string, string][] = [
    ["Hasło: Tajne!1", "Tajne!1"], ["Hasło do pliku PDF to: Tajne!1", "Tajne!1"], ["hasło to Tajne!1", "Tajne!1"], ["Hasło:\nTajne!1", "Tajne!1"], ["hasłem jest Tajne!1", "Tajne!1"], ["Hasło – Tajne!1", "Tajne!1"], ["Hasło Tajne1", "Tajne1"], ["haslo=Tajne!1", "Tajne!1"],
    ["Password: Secret9", "Secret9"], ["Пароль: Секрет9", "Секрет9"], ["пароль це Секрет9", "Секрет9"], ["Код доступу: 482913", "482913"], ["Код подтверждения: 482913", "482913"],
    ["Kod dostępu: 482913", "482913"], ["kod SMS 482913", "482913"], ["Kod weryfikacyjny to 482913", "482913"], ["Kod: 482913", "482913"], ["Twój kod to 482913", "482913"], ["Ваш код – 482913", "482913"], ["PIN: 4829", "4829"], ["pin 4829", "4829"], ["Token: abc", "abc"], ["API key = abc-def", "abc-def"], ["klucz API: abc", "abc"],
    ["123456789:AAFakeFakeFakeFakeFakeFakeFakeFake12", "AAFake"], ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJh", "eyJ"], ["sk-ant-api03-" + TAJNE, "api03"], ["Authorization: Bearer abcdef123456", "abcdef123456"],
    ["x " + TAJNE + " y", TAJNE], ["sha " + "0a1b2c3d".repeat(8), "0a1b2c3d"], ["id 550e8400-e29b-41d4-a716-446655440000", "550e8400"],
  ];
  for (const [t, tajne] of przypadki) { const w = maskuj(t); assert(!w.includes(tajne) && w.includes(DANE_USUNIETE), t + " -> " + w); }
  assertEquals(maskuj("Pierwsza linia\nHasło: abc\nTrzecia linia"), `Pierwsza linia\nHasło: ${DANE_USUNIETE}\nTrzecia linia`);
  // a value named by the sender goes whatever it looks like
  assertEquals(maskuj("Wejdź: zwykle-slowo, dziękujemy", ["zwykle-slowo", "", null, undefined]), `Wejdź: ${DANE_USUNIETE}, dziękujemy`);
});

Deno.test("maskuj: zwykła treść zostaje bez zmian", () => {
  for (const t of [
    "Dzień dobry,\n\nw załączniku przesyłamy komplet dokumentów do zatrudnienia: Jan Testowy (umowa zlecenie), Przykładowa Firma Sp. z o.o.\n\nPozdrawiamy\nDział kadr — TD Consulting Group",
    "• Oksana Testowa — karta pobytu: do 01.02.2027 (za 30 dni)", "Strona: https://td-group.pl/kontakt/ i https://docgenerator.td-group.pl/klient/.", "www.zus.pl, biuro@example.test, example.test",
    "Rachunek: 61 1090 1014 0000 0712 1981 2874 albo PL61109010140000071219812874, NIP 0000000000, kod pocztowy: 00-001, kod PKD: 69.20.Z", "Plik Umowa_zlecenie_Testowy_2026-12-01.pdf", "Opinia: dobra. Wpinka: jedna.", "Termin 20.12.2026/31.12.2026, VAT i JPK_V7",
  ]) assertEquals(maskuj(t), t);
  assertEquals(maskuj("a\r\nb\u0000\u200b"), "a\nb");
  // long nonsense does not hang the masking
  const t0 = performance.now();
  for (const x of ["a.".repeat(100000), "hasło ".repeat(30000), "a".repeat(200000), "http://".repeat(30000), "a-".repeat(100000), "+/=".repeat(60000), "kod ".repeat(50000)]) maskuj(x);
  htmlNaTekst("<".repeat(200000)); htmlNaTekst("<!--".repeat(50000)); htmlNaTekst("<script>".repeat(25000));
  assert(performance.now() - t0 < 5000, "czas " + (performance.now() - t0));
});

Deno.test("mail logowania do profilu i Poczta: tylko metadane, nawet gdy ktoś poda treść i pliki", async () => {
  assertEquals([...BEZ_TRESCI].sort(), ["klient", "poczta"]);
  for (const funkcja of ["klient", "poczta"]) {
    reset();
    await zRejestrem(M({ funkcja, dzial: null, temat: "Logowanie " + "https://x.test/#t=" + TAJNE, tekst: "link https://x.test/#t=" + TAJNE, html: TAJNE, zalaczniki: [{ nazwa: TAJNE, typ: "text/plain", bytes: new Uint8Array([1]) }] }), () => Promise.resolve(1));
    await koniec();
    assertEquals([tabela[0].tresc, tabela[0].bez_tresci, tabela[0].zalaczniki, zadania.length], [null, "bezpieczenstwo", [], 1]);
    assert(!JSON.stringify(zadania).includes(TAJNE));
  }
});

Deno.test("rozsyłka: osobisty link zaproszenia nie trafia do rejestru ani w treści, ani w temacie; HTML tylko jako tekst", async () => {
  reset();
  const link = "https://t.me/Przyklad_bot?start=" + TAJNE;
  await zRejestrem(M({ funkcja: "komunikacja", tekst: `Zapisz się: ${link}\nKoniec`, temat: "Twój link " + link, sekrety: [link] }), () => Promise.resolve("<a@b>"));
  await koniec();
  assertEquals([tabela[0].tresc, tabela[0].temat, tabela[0].message_id], [`Zapisz się: ${LINK_USUNIETY}\nKoniec`, "Twój link " + LINK_USUNIETY, "<a@b>"]);
  assert(!JSON.stringify(zadania).includes(TAJNE));
  const r = await rekord(M({ tekst: undefined, html: `<style>x</style><script>alert(1)</script><p>Witaj &lt;b&gt; <a href="https://x.test/?t=${TAJNE}">tutaj</a><img src="https://sledz.test/x.png" onerror=alert(1)></p>Hasło&#58; abc` }), { ok: true, w: null }, "2026-12-01T10:00:00Z", "id");
  assertEquals(r.tresc, `Witaj <b> tutaj\nHasło: ${DANE_USUNIETE}`);
  // a link lying across the cut is masked before the cut
  const dlugi = "a ".repeat(99995) + link;
  const d = await rekord(M({ tekst: dlugi }), { ok: true, w: null }, "2026-12-01T10:00:00Z", "id");
  assert(d.tresc!.length <= 200100 && !d.tresc!.includes("start=") && !d.tresc!.includes("t.me"));
});

// ---------------------------------------------------------------- attachments
Deno.test("ten sam załącznik w wielu wiadomościach: jedna kopia; inna treść: osobna; kopia gotowa nie jest wysyłana ponownie", async () => {
  reset();
  const a = { nazwa: "Komplet.pdf", typ: "application/pdf", bytes: new Uint8Array([1, 2, 3]) };
  for (let i = 0; i < 4; i++) { await zRejestrem(M({ zalaczniki: [a] }), () => Promise.resolve(1)); await koniec(); }
  await zRejestrem(M({ zalaczniki: [{ ...a, nazwa: "Inna nazwa.pdf" }, { ...a, bytes: new Uint8Array([9]) }] }), () => Promise.resolve(1));
  await koniec();
  const wgrane = zadania.filter((z) => z.sciezka.startsWith("/storage"));
  assertEquals([wgrane.length, Object.keys(magazyn).length, tabela.length], [2, 2, 5]);
  assert(wgrane.every((z) => z.h.get("content-type") === "application/octet-stream"));
  const s = tabela.flatMap((r) => r.zalaczniki);
  assertEquals(new Set(s.map((z: Any) => z.sciezka)).size, 2);
  for (const z of s) { assert(/^[0-9a-f]{64}\/[0-9a-f]{8}$/.test(z.sciezka) && z.sciezka.startsWith(z.sha256)); assertEquals(Object.keys(z).sort(), ["nazwa", "rozmiar", "sciezka", "sha256", "typ"]); }
  assertEquals(tabela[4].zalaczniki[0].nazwa, "Inna nazwa.pdf");
  // the row is written before its files, and the files are asked for only after it
  reset();
  await zRejestrem(M({ zalaczniki: [a] }), () => Promise.resolve(1)); await koniec();
  assertEquals(zadania.map((z) => z.metoda + " " + z.sciezka.split("?")[0].split("/")[3]), ["POST maile_wyslane", "POST rpc", "POST object", "PATCH maile_pliki", "PATCH maile_wyslane"]);
  // too big: named, not copied
  reset();
  await zRejestrem(M({ zalaczniki: [{ ...a, bytes: new Uint8Array(MAX_PLIK + 1) }] }), () => Promise.resolve(1)); await koniec();
  assertEquals([tabela[0].zalaczniki[0].sciezka, tabela[0].zalaczniki[0].rozmiar, zadania.length], [null, MAX_PLIK + 1, 1]);
});

Deno.test("pola rekordu: nazwy plików bez ścieżek, nagłówki bez nowych linii, tylko poprawne NIP i identyfikatory", async () => {
  for (const [n, w] of [["../../etc/passwd", "_.._etc_passwd"], ["C:\\a\\b.pdf", "C__a_b.pdf"], ["", "zalacznik"], ["...", "zalacznik"], ["a\r\nSet-Cookie: x.pdf", "a Set-Cookie_ x.pdf"], ["umowa\u202efdp.exe", "umowa fdp.exe"], ['"; filename="x', "__ filename=_x"], [null, "zalacznik"], ["Żółć.pdf", "Żółć.pdf"]] as const) assertEquals(bezpiecznaNazwa(n), w);
  const dluga = bezpiecznaNazwa("a".repeat(500) + ".pdf");
  assert(dluga.length <= 120);
  const ID = "00000000-0000-4000-8000-000000000001";
  const r = await rekord(M({ temat: "A\r\nBcc: x@example.test", do: ["a@example.test", "", "b@example.test"], udw: "c@example.test", nip: "123", zgloszenia: [ID, "x", ID], kto: "Anna@Example.test", klientNazwa: "", zalaczniki: [{ nazwa: "x", typ: "text/html; x", bytes: new Uint8Array([1]) }] }),
    { ok: true, w: { messageId: "<x>\r\nX: y" } }, "2026-12-01T10:00:00Z", ID);
  assertEquals([r.temat, r.do_adresy, r.udw, r.nip, r.zgloszenia, r.kto, r.klient_nazwa, r.message_id, r.zalaczniki[0].typ], ["A Bcc: x@example.test", ["a@example.test", "b@example.test"], ["c@example.test"], null, [ID], "anna@example.test", null, null, "application/octet-stream"]);
  assertEquals((await rekord(M({ nip: "0000000000" }), { ok: true, w: null }, "", "")).nip, "0000000000");
  assertEquals((await rekord(M(), { ok: true, w: null }, "", "")).kto, "system");
});

Deno.test("nazwa załącznika bez linków, haseł i tokenów; połówka emoji nie odbiera zapisu ani pobrania", async () => {
  const P = (nazwa: string) => ({ nazwa, typ: "application/pdf", bytes: new Uint8Array([1]) });
  const nazwy = ["Umowa_zlecenie_Testowy_2026-12-01.pdf", `podpis ${TAJNE}.pdf`, `https://x.test/#t=${TAJNE}.pdf`, "skan hasło: Tajne!1.pdf", "zwykle-slowo.pdf", "a".repeat(115) + "😀😀.pdf"];
  const r = await rekord(M({ zalaczniki: nazwy.map(P), sekrety: ["zwykle-slowo"], temat: "a".repeat(299) + "😀", tekst: "x\ud800y" + "a ".repeat(99998) + "😀😀", klientNazwa: "F\udc00" }), { ok: true, w: null }, "", "");
  const z = r.zalaczniki.map((x) => x.nazwa);
  assertEquals(z[0], nazwy[0]);
  for (const n of z.slice(1, 5)) assert(n.includes("usunięt") && n.endsWith(".pdf") && !n.includes(TAJNE) && !/Tajne!1|zwykle-slowo/.test(n), n);
  assert(z[5].length <= 120 && z[5].endsWith(".pdf") && encodeURIComponent(z[5]));
  assertEquals((await rekord(M({ zalaczniki: [P(null as Any)] }), { ok: true, w: null }, "", "")).zalaczniki[0].nazwa, "zalacznik");
  assert(JSON.stringify(r).isWellFormed() && !/\\ud[89a-f]/i.test(JSON.stringify(r)), "baza odrzuca połówki znaków");
});

// ---------------------------------------------------------------- every send of the portal goes through the registry
Deno.test("każde wysłanie e-maila w funkcjach przechodzi przez rejestr (Poczta ma własny dziennik)", async () => {
  const katalog = new URL("../", import.meta.url), znalezione: Record<string, number> = {};
  for await (const f of Deno.readDir(katalog)) {
    if (!f.isDirectory) continue;
    for await (const p of Deno.readDir(new URL(f.name + "/", katalog))) {
      if (!p.name.endsWith(".ts") || /_test\.ts$/.test(p.name) || (f.name === "_shared" && p.name === "maile.ts")) continue;
      const src = await Deno.readTextFile(new URL(f.name + "/" + p.name, katalog)), ile = (src.match(/\.sendMail\(/g) ?? []).length;
      if (!ile) continue;
      znalezione[f.name + "/" + p.name] = ile;
      if (f.name !== "poczta") assert(src.includes("zRejestrem({"), f.name + "/" + p.name + ": wysyłka bez rejestru");
    }
  }
  assertEquals(znalezione, { "klient/index.ts": 1, "komunikacja/core.ts": 1, "maile/probki.ts": 1, "poczta/index.ts": 1, "rozliczenia/index.ts": 1, "strona/index.ts": 1, "terminy/index.ts": 1, "windykacja/index.ts": 1, "wyslij-komplet/index.ts": 1, "zadania/index.ts": 1 });
  // the login mail's text is not even handed to the registry, and nobody calls zal.poczta past it
  const klient = await Deno.readTextFile(new URL("klient/index.ts", katalog));
  const wpis = /await zRejestrem\(\{([^]*?)\n {2}\}, \(\) =>/.exec(klient)![1];
  assert(!/tekst|html|link|zalaczniki/.test(wpis), wpis);
  assertEquals((await Deno.readTextFile(new URL("komunikacja/index.ts", katalog))).includes("zal.poczta("), false);
  assertEquals((await Deno.readTextFile(new URL("komunikacja/core.ts", katalog))).match(/zal\.poczta\(/g)?.length, 1);
});
