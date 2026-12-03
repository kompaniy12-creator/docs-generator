// deno test supabase/functions/klient/wzory_test.ts
// The firm's own templates in the client profile: only its own NIP, the path is the server's, the file is
// recognised by its bytes, limits, withdrawing only a waiting upload. All data is fictional (memstore.ts).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { biuroAkcja, klientAkcja, type Plik, type Staff } from "./portal.ts";
import { KONTO_A, KONTO_B, memStore, NIP_A, NIP_B, NIP_C } from "./memstore.ts";
import { docxZewnetrzne, sprawdzWzor, WZOR_MAX, WZOR_NA_DOBE, zipNazwy } from "./wzory.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const NOW = Date.parse("2026-12-03T10:00:00Z");
function env() { let t = NOW; const m = memStore(() => t); return { d: { store: m.store, now: () => t }, db: m.db, tick: (ms: number) => { t += ms; } }; }
async function A(e: ReturnType<typeof env>, body: Any, k: Any = KONTO_A, pliki: Plik[] = []) { const o = await klientAkcja(e.d, k, body, pliki); assert(o, "akcja nieznana"); return o; }
const plik = (nazwa: string, bytes: Uint8Array, typ = ""): Plik => ({ nazwa, typ, bytes });

// a stored (uncompressed) ZIP with these entries — enough for the central directory the check reads
function zip(nazwy: string[], tresc: Record<string, string> = {}): Uint8Array {
  const enc = new TextEncoder(), lokalne: number[] = [], centralny: number[] = [], offs: number[] = [];
  const le = (n: number, b: number) => Array.from({ length: b }, (_, i) => (n >>> (8 * i)) & 0xff);
  for (const n of nazwy) {
    const nb = [...enc.encode(n)], dane = [...enc.encode(tresc[n] ?? "<x/>")];
    offs.push(lokalne.length);
    lokalne.push(...le(0x04034b50, 4), ...le(20, 2), 0, 0, 0, 0, 0, 0, 0, 0, ...le(0, 4), ...le(dane.length, 4), ...le(dane.length, 4), ...le(nb.length, 2), 0, 0, ...nb, ...dane);
  }
  nazwy.forEach((n, i) => {
    const nb = [...enc.encode(n)], dl = enc.encode(tresc[n] ?? "<x/>").length;
    centralny.push(...le(0x02014b50, 4), ...le(20, 2), ...le(20, 2), 0, 0, 0, 0, 0, 0, 0, 0, ...le(0, 4), ...le(dl, 4), ...le(dl, 4), ...le(nb.length, 2), 0, 0, 0, 0, 0, 0, 0, 0, ...le(0, 4), ...le(offs[i], 4), ...nb);
  });
  const eocd = [...le(0x06054b50, 4), 0, 0, 0, 0, ...le(nazwy.length, 2), ...le(nazwy.length, 2), ...le(centralny.length, 4), ...le(lokalne.length, 4), 0, 0];
  return new Uint8Array([...lokalne, ...centralny, ...eocd]);
}
const DOCX = zip(["[Content_Types].xml", "_rels/.rels", "word/document.xml"]);
const ZWYKLY_ZIP = zip(["readme.txt", "program.exe"]);
const DOCM = zip(["[Content_Types].xml", "word/document.xml", "word/vbaProject.bin"]);
const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF");
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0]);
const OLE = (zWord: boolean) => { const b = new Uint8Array(2048); b.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]); if (zWord) b.set([..."WordDocument"].flatMap((c) => [c.charCodeAt(0), 0]), 1024); return b; };
const nowy = (x: Any = {}) => ({ action: "wzor_nowy", nip: NIP_A, nazwa: "Kierowca kat. B", typ: "zlecenie", rodzaj: "umowa", uwagi: "Wzór obowiązuje od stycznia.", ...x });
const kadrowa: Staff = { email: "kadrowa@biuro.test", admin: false, sekcje: ["kadry"], wyl: [] };
const admin: Staff = { email: "admin@biuro.test", admin: true, sekcje: null, wyl: [] };

Deno.test("rozpoznanie pliku: DOCX tylko z word/document.xml, PDF, DOC tylko Word; rozszerzenie musi się zgadzać", () => {
  assertEquals(zipNazwy(DOCX), ["[Content_Types].xml", "_rels/.rels", "word/document.xml"]);
  assertEquals(zipNazwy(EXE), null);
  const ok = (p: Plik) => { const s = sprawdzWzor(p); return s.ok ? s.rodzaj : (s as Any).kod; };
  assertEquals(ok(plik("umowa.docx", DOCX)), "docx");
  assertEquals(ok(plik("umowa.pdf", PDF)), "pdf");
  assertEquals(ok(plik("umowa.doc", OLE(true))), "doc");
  assertEquals(ok(plik("bez_rozszerzenia", DOCX)), "docx");
  // a ZIP that is not a Word document, an exe renamed to .docx, an Excel/Outlook OLE file, a macro document
  assertEquals(ok(plik("umowa.docx", ZWYKLY_ZIP)), "typ");
  assertEquals(ok(plik("umowa.docx", EXE)), "typ");
  assertEquals(ok(plik("umowa.doc", OLE(false))), "typ");
  assertEquals(ok(plik("umowa.docx", DOCM)), "makra");
  assertEquals(ok(plik("umowa.docx", new TextEncoder().encode("<html><script>alert(1)</script>"))), "typ");
  // a truncated ZIP (no central directory)
  assertEquals(ok(plik("umowa.docx", DOCX.subarray(0, 60))), "typ");
  // the bytes say PDF, the name says DOCX
  assertEquals(ok(plik("umowa.docx", PDF)), "niezgodny");
  assertEquals(ok(plik("umowa.docx", new Uint8Array(0))), "pusty");
  const duzy = new Uint8Array(WZOR_MAX + 1); duzy.set(PDF);
  assertEquals(ok(plik("umowa.pdf", duzy)), "rozmiar");
});

Deno.test("wzory: cudzy NIP -> 403 dla każdej akcji, bez śladu i bez zapisu", async () => {
  const e = env();
  for (const action of ["wzory", "wzor_nowy", "wzor_wycofaj"]) {
    for (const nip of [NIP_B, "", "123", `${NIP_A}0`, null]) {
      const o = await A(e, { ...nowy(), action, nip, id: "99999999-0000-4000-8000-000000000101" }, KONTO_A, [plik("a.docx", DOCX)]);
      assertEquals(o.status, 403, `${action} ${nip}`);
      assert(!JSON.stringify(o.body).includes("Cudzy"));
    }
  }
  assertEquals([e.db.wzory.length, e.db.pliki.size, e.db.log.length, e.db.zadania.length], [4, 0, 0, 0]);
});

Deno.test("wzory: lista tylko własnej firmy; bez treści, ścieżek i archiwum biura; status słowami", async () => {
  const e = env();
  const o = await A(e, { action: "wzory", nip: NIP_A });
  assertEquals(o.status, 200);
  assertEquals(o.body.wzory.map((w: Any) => [w.nazwa, w.zrodlo, w.status_opis, w.mozna_wycofac]), [
    ["Klauzula RODO firmy", "klient", "aktywny", false], ["Magazynier", "biuro", "aktywny", false],
  ]);
  assertEquals(Object.keys(o.body.wzory[0]).sort(), ["dodano", "id", "mozna_wycofac", "nazwa", "plik", "rodzaj", "status", "status_opis", "typ", "zmieniono", "zrodlo"]);
  // the office's template: the name only, never its file
  assertEquals(o.body.wzory[1].plik, null);
  const s = JSON.stringify(o.body);
  assert(!s.includes(`${NIP_A}/`) && !s.includes("TAJNA") && !s.includes("Cudzy") && !s.includes("Stary wzór biura"));
  // the other firm sees only its own
  const b = await A(e, { action: "wzory", nip: NIP_B }, KONTO_B);
  assertEquals(b.body.wzory.map((w: Any) => [w.nazwa, w.status_opis, w.mozna_wycofac]), [["Cudzy wzór", "czeka na przygotowanie przez biuro", true]]);
  // a firm without HR service: no templates
  assertEquals((await A(e, { action: "wzory", nip: NIP_C })).status, 403);
});

Deno.test("wzor_nowy: zapis pod ścieżką serwera, status do przygotowania, zadanie dla kadrowej, dziennik", async () => {
  const e = env();
  // whatever the browser says about the path, id, status or NIP is ignored
  const o = await A(e, nowy({ plik_path: `${NIP_B}/00000000-0000-4000-8000-000000000000.docx`, id: "99999999-0000-4000-8000-000000000101", status: "aktywny", zrodlo: "biuro", klient_konto_id: KONTO_B.id, tresc: "{{x}}" }),
    KONTO_A, [plik("../../Umowa <Kierowca>.docx", DOCX, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")]);
  assertEquals([o.status, o.body.status_opis], [200, "czeka na przygotowanie przez biuro"]);
  const w = e.db.wzory.find((x) => x.id === o.body.id);
  assertEquals([w.nip, w.typ, w.rodzaj, w.nazwa, w.zrodlo, w.status, w.tresc, w.klient_konto_id, w.uwagi], [NIP_A, "zlecenie", "umowa", "Kierowca kat. B", "klient", "do_przygotowania", "", KONTO_A.id, "Wzór obowiązuje od stycznia."]);
  assertEquals(w.plik_path, `${NIP_A}/${w.id}.docx`);
  assert(/^[0-9]{10}\/[0-9a-f-]{36}\.(docx|doc|pdf)$/.test(w.plik_path)); // the table's own check
  assertEquals(w.plik_nazwa, ".._.._Umowa Kierowca.docx");
  assert(e.db.pliki.has(`klient-wzory/${w.plik_path}`) && e.db.pliki.size === 1);
  assert(e.db.wzory.find((x) => x.id === "99999999-0000-4000-8000-000000000101").nip === NIP_B); // untouched
  const t = e.db.zadania[0];
  assertEquals([t.assignee, t.klucz, t.link, t.created_by], ["kadrowa@biuro.test", `klient-wzor:${w.id}`, "umowa-zlecenie.html", "system"]);
  assert(t.opis.includes(NIP_A) && t.opis.includes("Kierowca kat. B") && t.opis.includes("Wczytaj plik klienta") && t.opis.length <= 4000);
  assertEquals([e.db.log.at(-1).akcja, e.db.log.at(-1).info.plik], ["wzor_nowy", "docx"]);
  // the list shows it as the firm's own, ready to withdraw
  const l = (await A(e, { action: "wzory", nip: NIP_A })).body.wzory;
  assertEquals([l[0].nazwa, l[0].zrodlo, l[0].mozna_wycofac, l[0].plik], ["Kierowca kat. B", "klient", true, ".._.._Umowa Kierowca.docx"]);
  // a PDF and a DOC are taken as they are, under their own extension
  const p = await A(e, nowy({ nazwa: "Załącznik nr 2 – RODO", rodzaj: "zalacznik", uwagi: "" }), KONTO_A, [plik("rodo.pdf", PDF)]);
  assertEquals(p.status, 200);
  assertEquals(e.db.wzory.find((x) => x.id === p.body.id).plik_path, `${NIP_A}/${p.body.id}.pdf`);
  const dc = await A(e, nowy({ nazwa: "Kucharz", typ: "praca" }), KONTO_A, [plik("kucharz.doc", OLE(true))]);
  assertEquals(e.db.wzory.find((x) => x.id === dc.body.id).plik_path, `${NIP_A}/${dc.body.id}.doc`);
});

Deno.test("wzor_nowy: walidacja, złe pliki, za duży plik, duplikat nazwy; nic nie zostaje zapisane", async () => {
  const e = env();
  for (const [zm, kod] of [[{ nazwa: " " }, "nazwa"], [{ nazwa: "<>" }, "nazwa"], [{ typ: "dzielo" }, "typ_umowy"], [{ rodzaj: "aneks" }, "rodzaj"]] as [Any, string][]) {
    const o = await A(e, nowy(zm), KONTO_A, [plik("a.docx", DOCX)]);
    assertEquals([o.status, o.body.kod], [400, kod], JSON.stringify(zm));
  }
  assertEquals((await A(e, nowy())).body.kod, "liczba");
  assertEquals((await A(e, nowy(), KONTO_A, [plik("a.docx", DOCX), plik("b.docx", DOCX)])).body.kod, "liczba");
  for (const [p, kod] of [[plik("umowa.docx", EXE), "typ"], [plik("program.exe", EXE), "typ"], [plik("umowa.docx", ZWYKLY_ZIP), "typ"], [plik("umowa.docx", DOCM), "makra"], [plik("umowa.docx", PDF), "niezgodny"]] as [Plik, string][]) {
    const o = await A(e, nowy(), KONTO_A, [p]);
    assertEquals([o.status, o.body.kod], [400, kod], p.nazwa);
  }
  const duzy = new Uint8Array(WZOR_MAX + 1); duzy.set(PDF);
  const z = await A(e, nowy(), KONTO_A, [plik("umowa.pdf", duzy)]);
  assertEquals([z.status, z.body.kod], [413, "rozmiar"]);
  // the same name for the same kind and contract type (the database's unique index too)
  assertEquals((await A(e, nowy({ nazwa: "magazynier " }), KONTO_A, [plik("a.docx", DOCX)])).body.kod, "duplikat");
  assertEquals([e.db.wzory.length, e.db.pliki.size, e.db.zadania.length, e.db.log.length], [4, 0, 0, 0]);
  // a failed upload leaves no row; a failed insert leaves no file
  e.db.uploadOk = false;
  assertEquals((await A(e, nowy(), KONTO_A, [plik("a.docx", DOCX)])).status, 502);
  e.db.uploadOk = true;
  const ins = e.d.store.wzorInsert;
  e.d.store.wzorInsert = () => Promise.resolve("duplikat");
  assertEquals((await A(e, nowy(), KONTO_A, [plik("a.docx", DOCX)])).body.kod, "duplikat");
  e.d.store.wzorInsert = ins;
  assertEquals([e.db.wzory.length, e.db.pliki.size], [4, 0]);
});

Deno.test("wzor_nowy: limit na dobę na konto; podgląd biura nic nie przesyła", async () => {
  const e = env();
  for (let i = 0; i < WZOR_NA_DOBE; i++) assertEquals((await A(e, nowy({ nazwa: `Stanowisko ${i}` }), KONTO_A, [plik("a.docx", DOCX)])).status, 200);
  const o = await A(e, nowy({ nazwa: "Jeszcze jeden" }), KONTO_A, [plik("a.docx", DOCX)]);
  assertEquals([o.status, o.body.kod], [429, "limit"]);
  e.tick(86400000 + 1000);
  assertEquals((await A(e, nowy({ nazwa: "Jeszcze jeden" }), KONTO_A, [plik("a.docx", DOCX)])).status, 200);
  // the office's preview: listing only
  const p = await biuroAkcja(e.d, admin, { action: "biuro_podglad", nip: NIP_A, akcja: { action: "wzory" } });
  assertEquals(p.status, 200);
  for (const action of ["wzor_nowy", "wzor_wycofaj"]) assertEquals((await biuroAkcja(e.d, admin, { action: "biuro_podglad", nip: NIP_A, akcja: nowy({ action }) })).status, 400);
  assertEquals((await klientAkcja(e.d, { id: "", email: "admin@biuro.test", nip: [NIP_A], nazwa: null }, nowy(), [plik("a.docx", DOCX)]))!.status, 403);
  assertEquals((await biuroAkcja(e.d, kadrowa, { action: "biuro_podglad", nip: NIP_A, akcja: { action: "wzory" } })).status, 403);
});

Deno.test("wzor_wycofaj: tylko własny wzór czekający na przygotowanie; plik usunięty, zadanie anulowane", async () => {
  const e = env();
  const o = await A(e, nowy(), KONTO_A, [plik("a.docx", DOCX)]);
  const id = o.body.id, path = e.db.wzory.find((x) => x.id === id).plik_path;
  // an active template, the office's template, another firm's upload, a made-up id
  for (const [x, status] of [["99999999-0000-4000-8000-000000000003", 409], ["99999999-0000-4000-8000-000000000001", 409], ["99999999-0000-4000-8000-000000000101", 404], ["abc", 404], ["99999999-0000-4000-8000-0000000000ff", 404]] as [string, number][]) {
    assertEquals((await A(e, { action: "wzor_wycofaj", nip: NIP_A, id: x })).status, status, x);
  }
  // another firm's account cannot withdraw it, even with its own NIP
  assertEquals((await A(e, { action: "wzor_wycofaj", nip: NIP_B, id }, KONTO_B)).status, 404);
  assertEquals(e.db.wzory.length, 5);
  const w = await A(e, { action: "wzor_wycofaj", nip: NIP_A, id });
  assertEquals(w.status, 200);
  assert(!e.db.wzory.some((x) => x.id === id) && !e.db.pliki.has(`klient-wzory/${path}`));
  assertEquals(e.db.zadania[0].status, "anulowane");
  assertEquals(e.db.log.at(-1).akcja, "wzor_wycofany");
  // once the office prepared it, the client can no longer take it back
  const o2 = await A(e, nowy({ nazwa: "Kucharz" }), KONTO_A, [plik("a.docx", DOCX)]);
  e.db.wzory.find((x) => x.id === o2.body.id).status = "aktywny";
  assertEquals((await A(e, { action: "wzor_wycofaj", nip: NIP_A, id: o2.body.id })).body.kod, "w_uzyciu");
  assert(e.db.wzory.some((x) => x.id === o2.body.id));
});

Deno.test("plik: długie rozszerzenie nie omija sprawdzenia; nazwa do pobrania kończy się prawdziwym typem", async () => {
  const ok = (p: Plik) => { const s = sprawdzWzor(p); return s.ok ? s.rodzaj : (s as Any).kod; };
  // the office downloads the file under the client's name: "umowa.website" / "umowa.library" must not get through
  assertEquals(ok(plik("umowa.website", DOCX)), "niezgodny");
  assertEquals(ok(plik("umowa.docx.library", DOCX)), "niezgodny");
  assertEquals(ok(plik("umowa.pdf.desktop", PDF)), "niezgodny");
  const e = env();
  const o = await A(e, nowy(), KONTO_A, [plik("bez rozszerzenia", DOCX)]);
  assertEquals(e.db.wzory.find((x) => x.id === o.body.id).plik_nazwa, "bez rozszerzenia.docx");
});

Deno.test("plik: makra w DOC, osadzone obiekty i zewnętrzne szablony w DOCX są odrzucane; zwykłe linki przechodzą", async () => {
  const ok = (p: Plik) => { const s = sprawdzWzor(p); return s.ok ? s.rodzaj : (s as Any).kod; };
  // a Word 97 file with a VBA project, its directory near the end of the file
  const doc = new Uint8Array(6 * 1024 * 1024); doc.set(OLE(true).subarray(0, 1100));
  doc.set([..."_VBA_PROJECT"].flatMap((c) => [c.charCodeAt(0), 0]), doc.length - 4096);
  assertEquals(ok(plik("umowa.doc", doc)), "makra");
  // the WordDocument stream named past the first 4 MB is still a Word file
  const dalej = new Uint8Array(6 * 1024 * 1024); dalej.set(OLE(false)); dalej.set([..."WordDocument"].flatMap((c) => [c.charCodeAt(0), 0]), 5 * 1024 * 1024);
  assertEquals(ok(plik("umowa.doc", dalej)), "doc");
  assertEquals(ok(plik("umowa.docx", zip(["[Content_Types].xml", "word/document.xml", "word/embeddings/oleObject1.bin"]))), "makra");
  const R = (t: string) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${t}</Relationships>`;
  const szablon = zip(["[Content_Types].xml", "word/document.xml", "word/_rels/settings.xml.rels"], {
    "word/_rels/settings.xml.rels": R(`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="https://przyklad.test/szablon.dotm" TargetMode="External"/>`),
  });
  const obraz = zip(["[Content_Types].xml", "word/document.xml", "word/_rels/document.xml.rels"], {
    "word/_rels/document.xml.rels": R(`<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="file://serwer.test/x.png" TargetMode="External"/>`),
  });
  const link = zip(["[Content_Types].xml", "word/document.xml", "word/_rels/document.xml.rels"], {
    "word/_rels/document.xml.rels": R(`<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://przyklad.test/" TargetMode="External"/>`),
  });
  assertEquals(await docxZewnetrzne(szablon), "zewnetrzne");
  assertEquals(await docxZewnetrzne(obraz), "zewnetrzne");
  assertEquals(await docxZewnetrzne(link), "");
  assertEquals(await docxZewnetrzne(DOCX), "");
  const e = env();
  const o = await A(e, nowy(), KONTO_A, [plik("umowa.docx", szablon)]);
  assertEquals([o.status, o.body.kod, e.db.pliki.size, e.db.log.length], [400, "zewnetrzne", 0, 0]);
  assertEquals((await A(e, nowy(), KONTO_A, [plik("umowa.docx", link)])).status, 200);
});

Deno.test("wzor_nowy: równoległe przesłania nie omijają limitu na dobę", async () => {
  const e = env();
  const wyniki = await Promise.all(Array.from({ length: 12 }, (_, i) => A(e, nowy({ nazwa: `Równolegle ${i}` }), KONTO_A, [plik("a.docx", DOCX)])));
  const przyjete = wyniki.filter((o) => o.status === 200).length;
  assert(przyjete <= WZOR_NA_DOBE, `przyjęto ${przyjete}`);
  assertEquals(e.db.wzory.filter((w) => w.klient_konto_id === KONTO_A.id && w.status === "do_przygotowania").length, przyjete);
  assertEquals(e.db.pliki.size, przyjete);
});

Deno.test("docxZewnetrzne: atrybut w cudzej wartości, encje, dysk lokalny, nieczytelne .rels", async () => {
  const R = (t: string) => `<Relationships>${t}</Relationships>`;
  const z = (rel: string) => zip(["[Content_Types].xml", "word/document.xml", "word/_rels/settings.xml.rels"], { "word/_rels/settings.xml.rels": R(rel) });
  const T = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate";
  // a fake Target inside another attribute's value does not make a web address local
  assertEquals(await docxZewnetrzne(z(`<Relationship Id="a Target='C:/x.dotx'" Type="${T}" Target="https://przyklad.test/t.dotm" TargetMode="External"/>`)), "zewnetrzne");
  // "External" written with an entity is still external
  assertEquals(await docxZewnetrzne(z(`<Relationship Id="r1" Type="${T}" Target="\\\\serwer.test\\t.dotm" TargetMode="&#69;xternal"/>`)), "zewnetrzne");
  // a template on the author's own disk is fine
  assertEquals(await docxZewnetrzne(z(`<Relationship Id="r1" Type="${T}" Target="file:///C:\\Szablony\\Firma.dotx" TargetMode="External"/>`)), "");
  // a .rels part that cannot be read (here: marked encrypted) is refused as a whole
  const zly = z(`<Relationship Id="r1"/>`), i = zly.findLastIndex((_, k) => zly[k] === 0x50 && zly[k + 1] === 0x4b && zly[k + 2] === 1 && zly[k + 3] === 2);
  zly[i + 8] |= 1;
  assertEquals(await docxZewnetrzne(zly), "typ");
  const e = env();
  assertEquals((await A(e, nowy(), KONTO_A, [plik("umowa.docx", zly)])).body.kod, "typ");
});
