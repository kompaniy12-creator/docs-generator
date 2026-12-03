// deno test -A supabase/functions/_shared/mail_html_test.ts
// The HTML layout of the portal mails (mail_html.ts) and the two mails that use it: the komplet (wyslij-komplet) and
// the reminder about the signed scans (zadania/skany.ts). Fictional firms, workers and addresses only; nothing is sent
// (nodemailer's stream transport only builds the message).
import { assert, assertEquals } from "jsr:@std/assert@1";
import nodemailer from "npm:nodemailer@6.9.14";
import { esc, h, LOGO_CID, LOGO_ZALACZNIK, ukladMaila } from "./mail_html.ts";
import { LOGO_PX } from "./mail_logo.ts";
import { rekord } from "./maile.ts";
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
