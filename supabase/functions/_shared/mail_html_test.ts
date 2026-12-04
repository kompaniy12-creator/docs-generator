// deno test -A supabase/functions/_shared/mail_html_test.ts
// The HTML layout of the portal mails (mail_html.ts) and the two mails that use it: the komplet (wyslij-komplet) and
// the reminder about the signed scans (zadania/skany.ts). Fictional firms, workers and addresses only; nothing is sent
// (nodemailer's stream transport only builds the message).
import { assert, assertEquals } from "jsr:@std/assert@1";
import nodemailer from "npm:nodemailer@6.9.14";
import { esc, h, LOGO_CID, LOGO_ZALACZNIK, ukladMaila } from "./mail_html.ts";
import { LOGO_PX } from "./mail_logo.ts";
import { rekord } from "./maile.ts";
import { mailRaportu } from "../rozliczenia/raport.ts";
import "../zadania/ksieg-terminy.js";
import { ostatniaWysylka, SKAN_OBRAZ_MIN, tekstPrzypomnienia, toSkan } from "../zadania/skany.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
// wyslij-komplet/index.ts starts its server when imported: only its handler is caught here
const serve = Deno.serve;
(Deno as Any).serve = () => ({});
const { messageHtml, messageText } = await import("../wyslij-komplet/index.ts");
(Deno as Any).serve = serve;

const ZLY = `Jan <script>alert("x")</script> & "Syn" 'ów'`;
const FIRMA_ZLA = `Alfa <img src=https://zly.example/p.png onerror=alert(1)> Sp. z o.o.`;
const wys = { at: "2026-12-03T09:00:00Z", by: "hr@td.example", email: "kadry@firma-alfa.example", telegram: false, message_id: "<komplet-1@td-group.pl>", temat: "Dokumenty do podpisu — Jan Testowy" };
const W = ostatniaWysylka({ wyslano: [wys] })!;

// every URL the HTML could load or open: attributes of real tags (escaped text is only text) and CSS url()
const adresy = (html: string) => (html.match(/<[a-z][^<>]*>/gi) ?? []).flatMap((t) => [...t.matchAll(/\s(?:href|src|background|action|poster)\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]))
  .concat([...html.matchAll(/url\(([^)]*)\)/gi)].map((m) => m[1]));
const dozwolony = (u: string) => u === "cid:" + LOGO_CID || /^mailto:[a-z0-9.-]+@td-group\.pl$/i.test(u) || /^https:\/\/(?:[a-z0-9-]+\.)*td-group\.pl(?:\/[^\s]*)?$/i.test(u);

Deno.test("h``: wartości są escapowane, Html nie; esc", () => {
  assertEquals(esc(`<a href="x">&'</a>`), "&#60;a href=&#34;x&#34;&#62;&#38;&#39;&#60;/a&#62;");
  assertEquals(h`<b>${"<i>"}</b>${h`<i>ok</i>`}${null}${["<", h`>`]}`.s, "<b>&#60;i&#62;</b><i>ok</i>&#60;>");
});

Deno.test("komplet: escapowanie imienia i firmy, ta sama treść co tekst, logo z CID, bez zewnętrznych adresów", () => {
  const html = messageHtml(ZLY, FIRMA_ZLA, "praca");
  assert(!html.includes("<script") && !html.includes("<img src=https://zly"), "wartość klienta nie została escapowana");
  assert(html.includes("Alfa &#60;img src=https://zly.example/p.png onerror=alert(1)&#62; Sp. z o.o."));
  assert(html.includes("Jan &#60;script&#62;alert(&#34;x&#34;)&#60;/script&#62; &#38; &#34;Syn&#34; &#39;ów&#39;"));
  assert(html.includes(`src="cid:${LOGO_CID}"`) && html.includes(`alt="TD Consulting Group"`));
  assert(html.includes(`width="${LOGO_PX.w / 2}"`));
  for (const u of adresy(html)) assert(dozwolony(u), "niedozwolony adres: " + u);
  // the plain text and the HTML carry the same request
  const text = messageText("Jan Testowy", "Alfa Testowa Sp. z o.o.", "zlecenie"), ht = messageHtml("Jan Testowy", "Alfa Testowa Sp. z o.o.", "zlecenie");
  for (const s of ["Jan Testowy", "umowa zlecenie", "Alfa Testowa Sp. z o.o.", "wydrukować wszystkie dokumenty", "zeskanować wszystkie strony", "Odpowiedz", "Dlaczego to ważne", "przypominać o nich w tym wątku", "Dział kadr — TD Consulting Group"]) {
    assert(text.includes(s) && ht.includes(s), s);
  }
  assert(ht.includes("kadry@td-group.pl") && ht.includes("KRS 0001136960") && ht.includes("NIP 7831916366"));
  // no firm: no empty row
  assert(!messageHtml("Jan Testowy", "", "praca").includes(">Firma<"));
});

Deno.test("przypomnienie: escapowanie, treść jak w tekście, ostatnie przypomnienie, potwierdzenie z formularza", () => {
  const a = tekstPrzypomnienia(ZLY, FIRMA_ZLA, W, 1, false);
  assert(!a.html.includes("<script") && !a.html.includes("<img src=https://zly") && a.html.includes("&#60;img src=https://zly"));
  for (const u of adresy(a.html)) assert(dozwolony(u), "niedozwolony adres: " + u);
  const b = tekstPrzypomnienia("Jan Testowy", "Alfa Testowa Sp. z o.o.", W, 4, true);
  for (const s of ["03.12.2026", "kadry@firma-alfa.example", "W formularzu zgłoszenia potwierdzili Państwo", "To ostatnie automatyczne przypomnienie.", "Umowa musi być podpisana", "prześlemy je ponownie"]) {
    assert(b.text.includes(s) && b.html.includes(s), s);
  }
  const c = tekstPrzypomnienia("Jan Testowy", "", W, 1, false);
  assert(!c.html.includes("formularzu") && !c.html.includes("ostatnie"));
  // the subject is the HTML title, escaped
  assert(tekstPrzypomnienia("J", "", { ...W, temat: "<b>x</b>" }, 1, false).html.includes("<title>&#60;b&#62;x&#60;/b&#62;</title>"));
});

Deno.test("logo: mały PNG, poniżej progu skanu (odpowiedź z cytowanym logo nie jest skanem)", () => {
  const z = LOGO_ZALACZNIK();
  assertEquals([...z.content.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert(z.content.length < 30 * 1024 && z.content.length < SKAN_OBRAZ_MIN, String(z.content.length));
  assertEquals(z.cid, LOGO_CID);
  assertEquals(z.contentDisposition, "inline");
  assertEquals(toSkan({ nazwa: z.filename, typ: z.contentType, rozmiar: z.content.length }), false);
});

// the raw message as nodemailer builds it for the SMTP server
async function zbuduj(o: Any): Promise<string> {
  const tr = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
  const info: Any = await tr.sendMail({ from: "TD Consulting Group — Kadry <kadry@td-group.pl>", to: "kadry@firma-alfa.example", bcc: "kadry@td-group.pl", ...o });
  return info.message.toString("utf8");
}
const typy = (raw: string) => [...raw.matchAll(/^Content-Type: ([a-z]+\/[a-z.+-]+)/gim)].map((m) => m[1].toLowerCase());

Deno.test("MIME kompletu: mixed > alternative(text, related(html, logo)) + PDF; rozmiar bez PDF", async () => {
  const pdf = new TextEncoder().encode("%PDF-1.4\n% test\n");
  const raw = await zbuduj({ subject: "Dokumenty do podpisu — Jan Testowy", text: messageText("Jan Testowy", "Alfa Testowa Sp. z o.o.", "praca"), html: messageHtml("Jan Testowy", "Alfa Testowa Sp. z o.o.", "praca"),
    attachments: [{ filename: "komplet.pdf", content: pdf, contentType: "application/pdf" }, LOGO_ZALACZNIK()] });
  assertEquals(typy(raw), ["multipart/mixed", "multipart/alternative", "text/plain", "multipart/related", "text/html", "image/png", "application/pdf"]);
  assert(new RegExp(`Content-ID: <${LOGO_CID.replace(/\./g, "\\.")}>`).test(raw));
  assert(/Content-Disposition: inline; filename=logo-td-consulting-group\.png/.test(raw));
  assert(/Content-Disposition: attachment; filename=komplet\.pdf/.test(raw));
  const bez = await zbuduj({ subject: "x", text: messageText("Jan Testowy", "Alfa Testowa Sp. z o.o.", "praca"), html: messageHtml("Jan Testowy", "Alfa Testowa Sp. z o.o.", "praca"), attachments: [LOGO_ZALACZNIK()] });
  console.log("rozmiar maila bez PDF:", bez.length, "B; HTML:", messageHtml("Jan Testowy", "Alfa Testowa Sp. z o.o.", "praca").length, "B");
  assert(bez.length < 60 * 1024, String(bez.length));
});

Deno.test("MIME przypomnienia: w wątku, alternative(text, related(html, logo)), bez innych plików", async () => {
  const m = tekstPrzypomnienia("Jan Testowy", "Alfa Testowa Sp. z o.o.", W, 1, true);
  const raw = await zbuduj({ subject: m.subject, text: m.text, html: m.html, attachments: [LOGO_ZALACZNIK()], inReplyTo: W.message_id, references: [W.message_id] });
  assertEquals(typy(raw), ["multipart/alternative", "text/plain", "multipart/related", "text/html", "image/png"]);
  assert(raw.includes("In-Reply-To: <komplet-1@td-group.pl>") && raw.includes("References: <komplet-1@td-group.pl>"));
  assert(!/Content-Disposition: attachment/.test(raw));
  console.log("rozmiar przypomnienia:", raw.length, "B");
  assert(raw.length < 60 * 1024);
});

Deno.test("rejestr: zapisuje tekst i tylko przekazane pliki (logo nie jest kopią załącznika)", async () => {
  const pdf = new TextEncoder().encode("%PDF-1.4\n");
  const text = messageText("Jan Testowy", "Alfa Testowa Sp. z o.o.", "praca");
  const r = await rekord({ funkcja: "wyslij-komplet", rodzaj: "komplet", dzial: "kadry.zgloszenia", od: "TD <kadry@td-group.pl>", do: "kadry@firma-alfa.example", temat: "T", tekst: text,
    zalaczniki: [{ nazwa: "komplet.pdf", typ: "application/pdf", bytes: pdf }] }, { ok: true, w: { messageId: "<a@td-group.pl>" } }, "2026-12-03T09:00:00Z", crypto.randomUUID());
  assertEquals(r.tresc, text);
  assertEquals(r.zalaczniki.map((z) => z.nazwa), ["komplet.pdf"]);
});

Deno.test("układ: tabele, styl w atrybutach, max 600 px, jasny schemat, bez skryptów", () => {
  const html = ukladMaila({ tytul: "T", tresc: h`<p>x</p>` });
  assert(html.startsWith("<!DOCTYPE html>") && html.includes(`lang="pl"`));
  assert(html.includes("max-width:600px") && html.includes(`name="color-scheme" content="light"`));
  assert(!/<script|<link|@import|<iframe|<form/i.test(html));
  // every text cell sets its own colour (no text left to a client's default on a darkened background)
  for (const m of html.matchAll(/<td\b[^>]*style="([^"]*font-family[^"]*)"/g)) assert(/(?:^|;)color:#/.test(m[1]), m[1]);
});

// ---------------------------------------------------------------- the other mails of the portal (2026-12-03)
const { mailFor } = await (async () => { (Deno as Any).serve = () => ({}); try { return await import("../terminy/index.ts"); } finally { (Deno as Any).serve = serve; } })();
import { RODO_TEKST, RODO_URL } from "./mail_html.ts";
import { mail as mailStrony } from "../strona/logic.ts";
import { APP as APP_KLIENTA, mailLogowania } from "../klient/mail.ts";
import { mailRozsylki } from "../komunikacja/core.ts";

const doc = (k: string, label: string, grupa: string) => ({ k, label, progi: [0], grupa });
const pozycje = (worker: string): Any[] => [
  { worker_id: "1", worker, nip: "1234567890", firma: "x", doc: doc("p_karta_do", "karta pobytu", "pobyt"), date: "2026-12-08", d: 5, prog: 7 },
  { worker_id: "2", worker: "Anna Przykładowa", nip: "1234567890", firma: "x", doc: doc("p_badania_do", "badania lekarskie (orzeczenie)", "badania"), date: "2027-01-02", d: 30, prog: 30 },
];
const LINK = APP_KLIENTA + "#t=AbC_dEf-123456789012345678901234567890abcd";
// each converted mail: [name, subject/text/html]
const PRZYKLADY = (zly: string, firma: string) => ({
  terminy: mailFor(firma, pozycje(zly)),
  rozsylka: mailRozsylki(`Informacja dla ${firma}`, `Dzień dobry ${zly},\n\nnowe stawki od stycznia: https://zly.example/"><script>alert(1)</script>\nDrugi wiersz\n\n\nPozdrawiamy\nBiuro`),
  logowanie: mailLogowania(LINK, false),
  zaproszenie: mailLogowania(LINK, true),
  raport: mailRaportu({ firma, miesiac: "2026-11", netto: 38000, vat: 8740, brutto: 46740, faktura: null }),
  strona: mailStrony({ imie: zly, email: "jan@example.com", telefon: "", firma, wiadomosc: `Dzień dobry,\n<b>proszę</b> o wycenę & kontakt.\n\nDziękuję`, wycena: "Księgowość: 500 zł", jezyk: "pl", strona: "/kontakt/" }),
});

Deno.test("nowe maile: escapowanie, logo z CID, link RODO, tekst kończy się RODO, adresy tylko nasze", () => {
  for (const [nazwa, m] of Object.entries(PRZYKLADY(ZLY, FIRMA_ZLA))) {
    assert(!/<script|<img src=https:\/\/zly|<b>proszę/.test(m.html), nazwa + ": wartość nie została escapowana");
    assert(m.html.includes(`src="cid:${LOGO_CID}"`) && m.html.includes(`href="${RODO_URL}"`), nazwa);
    assert(m.text.endsWith("\n\n" + RODO_TEKST) || m.text.endsWith("\n" + RODO_TEKST), nazwa + ": tekst bez linii RODO");
    for (const u of adresy(m.html)) assert(dozwolony(u), nazwa + ": niedozwolony adres: " + u);
    assert(!/<script|<link|@import|<iframe|<form/i.test(m.html), nazwa);
  }
  const p = PRZYKLADY(ZLY, FIRMA_ZLA);
  assert(p.terminy.html.includes("Jan &#60;script&#62;") && p.terminy.html.includes("Alfa &#60;img src=https://zly.example/p.png"));
  assert(p.rozsylka.html.includes("https://zly.example/&#34;&#62;&#60;script&#62;") && !p.rozsylka.html.includes(`href="https://zly`));
  assert(p.strona.html.includes("&#60;b&#62;proszę&#60;/b&#62; o wycenę &#38; kontakt."));
});

Deno.test("nowe maile: HTML mówi to samo co tekst", () => {
  const p = PRZYKLADY("Jan Testowy", "Alfa Testowa Sp. z o.o.");
  for (const s of ["Jan Testowy", "Anna Przykładowa", "karta pobytu: do 08.12.2026 (za 5 dni)", "badania lekarskie (orzeczenie): do 02.01.2027 (za 30 dni)", "art. 229 § 4 Kodeksu pracy", "w odpowiedzi na tę wiadomość", "poprawimy dane", "Dział kadr — TD Consulting Group"]) {
    assert(p.terminy.text.includes(s) && p.terminy.html.includes(s), "terminy: " + s);
  }
  assert(p.terminy.subject.startsWith("PILNE: ") && p.terminy.html.includes(">PILNE<"));
  // the broadcast: paragraphs from blank lines, <br> from line breaks, the staff's own text and nothing added but the layout
  assert(p.rozsylka.html.includes("Dzień dobry Jan Testowy,</p>") && /Drugi wiersz/.test(p.rozsylka.html) && p.rozsylka.html.includes("<br>Drugi wiersz") && p.rozsylka.html.includes(">Pozdrawiamy<br>Biuro</p>"));
  assertEquals(p.rozsylka.text, `Dzień dobry Jan Testowy,\n\nnowe stawki od stycznia: https://zly.example/"><script>alert(1)</script>\nDrugi wiersz\n\n\nPozdrawiamy\nBiuro\n\n${RODO_TEKST}`);
  assert(!p.rozsylka.html.includes("Dział kadr — TD"), "rozsyłka: bez podpisu działu, autor podpisuje się sam");
  for (const s of ["ważny 20 minut", "jednorazowy", "Przy pierwszym wejściu ustawią Państwo własne hasło", "zignorować tę wiadomość", LINK]) assert(p.logowanie.text.includes(s), s);
  assert(p.logowanie.html.includes(`href="${LINK}"`) && p.logowanie.html.includes(">Zaloguj się do profilu</a>") && p.zaproszenie.html.includes(">Otwórz profil klienta</a>"));
  assertEquals(p.logowanie.html.split(LINK).length - 1, 3, "link: przycisk, adres jako tekst i jego href — nic więcej");
  for (const s of ["Nowe zapytanie z formularza", "jan@example.com", "Księgowość: 500 zł", "Odpowiedz na tę wiadomość"]) assert(p.strona.text.includes(s) && p.strona.html.includes(s), "strona: " + s);
  assert(p.strona.html.includes(">Formularz na stronie<") && p.strona.html.includes(">Telefon<"));
});

Deno.test("logowanie klienta: tekst ani HTML nie trafiają do rejestru (wpis bez treści, baza i tak odrzuca)", async () => {
  const src = await Deno.readTextFile(new URL("../klient/index.ts", import.meta.url));
  const wpis = /await zRejestrem\(\{([^]*?)\n {2}\}, \(\) =>/.exec(src)![1];
  assert(!/tekst|html|link|zalaczniki/.test(wpis), wpis);
  assert(/sendMail\(\{ from, to: k\.email, subject, text, html, attachments: \[LOGO_ZALACZNIK\(\)\] \}\)/.test(src));
  const m = mailLogowania(LINK, true);
  // even if someone passed them, a "klient" record keeps neither text nor HTML nor files
  const r = await rekord({ funkcja: "klient", rodzaj: "zaproszenie_profil", dzial: null, od: "TD <kadry@td-group.pl>", do: "jan@example.com", temat: m.subject, tekst: m.text, html: m.html,
    zalaczniki: [{ nazwa: "logo.png", typ: "image/png", bytes: LOGO_ZALACZNIK().content }] }, { ok: true, w: null }, "2026-12-03T09:00:00Z", crypto.randomUUID());
  assertEquals([r.tresc, r.zalaczniki.length, r.bez_tresci], [null, 0, "bezpieczenstwo"]);
  assert(!JSON.stringify(r).includes("#t="));
  // a link the button cannot take
  let blad = false;
  try { mailLogowania(`javascript:alert(1)`, false); } catch { blad = true; }
  assert(blad);
  // only the portal own client page with a token: no other site, no other page, nothing after the token
  for (const zly of ["https://docgenerator.td-group.pl.zly.example/klient/#t=AbC_dEf-1234567890123456", "https://zly.example/klient/#t=AbC_dEf-1234567890123456", "https://docgenerator.td-group.pl/index.html#t=AbC_dEf-1234567890123456", LINK + "&x=1", APP_KLIENTA]) {
    let odrzucony = false;
    try { mailLogowania(zly, true); } catch { odrzucony = true; }
    assert(odrzucony, zly);
  }
});

Deno.test("MIME nowych maili: alternative(text, related(html, logo)), nagłówki zostają", async () => {
  for (const [nazwa, m] of Object.entries(PRZYKLADY("Jan Testowy", "Alfa Testowa Sp. z o.o."))) {
    const raw = await zbuduj({ subject: m.subject, text: m.text, html: m.html, attachments: [LOGO_ZALACZNIK()], replyTo: nazwa === "strona" ? { name: "Jan Testowy", address: "jan@example.com" } : undefined });
    assertEquals(typy(raw), ["multipart/alternative", "text/plain", "multipart/related", "text/html", "image/png"], nazwa);
    assert(new RegExp(`Content-ID: <${LOGO_CID.replace(/\./g, "\\.")}>`).test(raw), nazwa);
    if (nazwa === "strona") assert(raw.includes("Reply-To: Jan Testowy <jan@example.com>"));
    assert(raw.length < 80 * 1024, nazwa + " " + raw.length);
  }
});

// ---------------------------------------------------------------- the rule, for every mail to come
// Poczta: staff's own correspondence with their own signatures, sent exactly as they wrote it (owner, 2026-12-03).
const BEZ_UKLADU: Record<string, string> = { "poczta/index.ts": "osobista korespondencja pracowników z ich własnymi podpisami — wysyłana tak, jak ją napisali" };
Deno.test("każda funkcja wysyłająca e-mail używa układu (ukladMaila + logo + RODO); wyjątek tylko z listy", async () => {
  const katalog = new URL("../", import.meta.url), nadawcy: string[] = [];
  for await (const f of Deno.readDir(katalog)) {
    if (!f.isDirectory || f.name === "_shared") continue;
    const pliki: Record<string, string> = {};
    for await (const p of Deno.readDir(new URL(f.name + "/", katalog))) {
      if (p.isFile && p.name.endsWith(".ts") && !/_test\.ts$/.test(p.name)) pliki[p.name] = await Deno.readTextFile(new URL(f.name + "/" + p.name, katalog));
    }
    const wszystko = Object.values(pliki).join("\n");
    for (const [n, src] of Object.entries(pliki)) {
      if (!/\.sendMail\(|\bzRejestrem\(\{/.test(src.replace(/^\s*\/\/.*$/gm, ""))) continue;
      const sciezka = f.name + "/" + n;
      nadawcy.push(sciezka);
      if (BEZ_UKLADU[sciezka]) continue;
      assert(src.includes("LOGO_ZALACZNIK()"), sciezka + ": wysyłka bez logo (LOGO_ZALACZNIK) — każdy mail portalu ma firmowy układ");
      assert(/\bukladMaila\(/.test(wszystko), f.name + ": mail bez ukladMaila() z _shared/mail_html.ts");
      assert(wszystko.includes("RODO_TEKST"), f.name + ": tekst maila bez linii RODO (RODO_TEKST)");
    }
  }
  nadawcy.sort();
  assertEquals(nadawcy, ["klient/index.ts", "komunikacja/core.ts", "maile/probki.ts", "poczta/index.ts", "rozliczenia/index.ts", "strona/index.ts", "terminy/index.ts", "windykacja/index.ts", "wyslij-komplet/index.ts", "zadania/index.ts"]);
  for (const k of Object.keys(BEZ_UKLADU)) assert(nadawcy.includes(k), "nieaktualny wyjątek: " + k);
});
