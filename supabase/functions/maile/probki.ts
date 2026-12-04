// Próbki maili — "Wyślij próbki maili do mnie" (page maile.html, administrators only; maile/index.ts action "probki").
//
// One sample of every kind of e-mail the portal sends, built by the REAL builders of each module (the same functions
// the sending code calls) with FICTIONAL data, so the owner sees in his own mailbox exactly how they look.
//
// SAFETY: the only recipient is `adres` — the caller's own address, which index.ts takes from the verified token and
// never from the request. No copy (DW/UDW), no Reply-To to anyone else; every message is assembled here, from fixed
// fields only, and checked once more right before it goes out. Every subject starts with "[PRÓBKA]". Every sample goes
// through zRejestrem (registry: funkcja "maile", rodzaj "probka_…", dział null = administrators only). The client
// login samples carry an obviously fake link that the real builder accepts, but which opens nothing.
// How often: index.ts claims maile_probki_zajmij() first (at most once per 10 minutes per administrator).

import nodemailer from "npm:nodemailer@6.9.14";
import { zRejestrem } from "../_shared/maile.ts";
import { blok, h, LOGO_ZALACZNIK, RODO_TEKST, ukladMaila } from "../_shared/mail_html.ts";
import { messageHtml, messageText, tematKompletu } from "../wyslij-komplet/mail.ts";
import { tekstPrzypomnienia, type Wysylka } from "../zadania/skany.ts";
import { type Item, mailFor } from "../terminy/mail.ts";
import { mailRozsylki } from "../komunikacja/core.ts";
import { mailLogowania } from "../klient/mail.ts";
import { mail as mailStrony } from "../strona/logic.ts";
import { mailRaportu, nazwaRaportu, raportKlienta } from "../rozliczenia/raport.ts";
import { type Pozycja, terminWezwania, trescWezwania } from "../windykacja/logic.ts";
import { mailWezwania } from "../windykacja/mail.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const SMTP_USER = () => env("SMTP_USER") || "kadry@td-group.pl";
const OD = () => `TD Consulting Group — próbki <${SMTP_USER()}>`;

export const PREFIKS = "[PRÓBKA]";
export const CO_ILE_MIN = 10;
/** The caller's address as it may be used: one plain address, nothing that could add a second recipient or a header. */
export const ADRES = /^[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+$/;
// fictional data only (never a real client): the firm, the workers, the amounts
export const FIRMA = "Przykładowa Firma Testowa Sp. z o.o.", PRACOWNIK = "Jan Testowy", PRACOWNIK2 = "Anna Przykładowa";
const NIP = "0000000000";
// matches klient/mail.ts (only the client page with a token in the fragment) and opens nothing
export const LINK_PROBKI = "https://docgenerator.td-group.pl/klient/#t=PROBKAPROBKAPROBKA";

/** Ways out, replaced in the tests (stream transport: nothing is sent). */
export const poczta = {
  skonfigurowana: () => !!env("SMTP_PASS"),
  transport: () => nodemailer.createTransport({ host: env("SMTP_HOST") || "smtp.jdm.pl", port: Number(env("SMTP_PORT") || "465"), secure: true, auth: { user: SMTP_USER(), pass: env("SMTP_PASS") } }),
};

type Plik = { filename: string; content: Uint8Array; contentType: string };
export type Probka = { rodzaj: string; nazwa: string; subject: string; text: string; html: string; pliki: Plik[]; watek?: boolean; sekrety?: string[] };

export const oznacz = (s: string) => `${PREFIKS} ${s.replace(/^\[PRÓBKA\]\s*/, "")}`.replace(/[\r\n]+/g, " ").slice(0, 250);
const plusDni = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const poprzedniMiesiac = (iso: string) => { const [r, m] = iso.split("-").map(Number); return m === 1 ? `${r - 1}-12` : `${r}-${String(m - 1).padStart(2, "0")}`; };
export const dzisWarszawa = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(new Date());

/** A tiny, valid one-page PDF (ASCII only) that says it is a fictional sample. */
export function pdfProbki(linie: string[]): Uint8Array {
  const tekst = linie.map((l) => l.replace(/[^\x20-\x7e]/g, "?").replace(/[\\()]/g, "\\$&"));
  const strumien = `BT /F1 13 Tf 56 790 Td 20 TL ${tekst.map((l) => `(${l}) '`).join(" ")} ET`;
  const obiekty = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${strumien.length} >>\nstream\n${strumien}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const przes: number[] = [];
  obiekty.forEach((o, i) => { przes.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${obiekty.length + 1}\n0000000000 65535 f \n${przes.map((p) => String(p).padStart(10, "0") + " 00000 n \n").join("")}`;
  pdf += `trailer\n<< /Size ${obiekty.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

/** Every sample, in the order they are sent. `adres` appears only where the real mail names its own recipient. */
export function probki(adres: string, dzis: string): Probka[] {
  const te = new TextEncoder();
  // komplet (wyslij-komplet)
  const komplet: Probka = {
    rodzaj: "komplet", nazwa: "Komplet dokumentów do podpisu (z PDF)", subject: tematKompletu(PRACOWNIK),
    text: messageText(PRACOWNIK, FIRMA, "praca"), html: messageHtml(PRACOWNIK, FIRMA, "praca"),
    pliki: [{ filename: "PROBKA_Komplet_Jan_Testowy.pdf", contentType: "application/pdf", content: pdfProbki([
      "PROBKA - dokument fikcyjny", "", "Komplet dokumentow do zatrudnienia: Jan Testowy", "Przykladowa Firma Testowa Sp. z o.o.", "",
      "Ten plik nie jest prawdziwym dokumentem. Wyslany jako przyklad z portalu TD Consulting Group.",
    ]) }],
  };
  // reminder about the signed scans (zadania/skany.ts), a reply in the komplet's thread
  const w: Wysylka = { at: new Date().toISOString(), dzien: dzis, email: adres, message_id: "<probka@td-group.pl>", temat: tematKompletu(PRACOWNIK) };
  const sk = tekstPrzypomnienia(PRACOWNIK, FIRMA, w, 1, true);
  // deadlines of workers' documents (terminy)
  const doc = (k: string, label: string, grupa: Item["doc"]["grupa"]) => ({ k, label, progi: [0], grupa });
  const items: Item[] = [
    { worker_id: "probka-1", worker: PRACOWNIK, nip: NIP, firma: FIRMA, doc: doc("p_karta_do", "karta pobytu", "pobyt"), date: plusDni(dzis, 5), d: 5, prog: 7 },
    { worker_id: "probka-2", worker: PRACOWNIK2, nip: NIP, firma: FIRMA, doc: doc("p_badania_do", "badania lekarskie (orzeczenie)", "badania"), date: plusDni(dzis, 30), d: 30, prog: 30 },
  ];
  const tm = mailFor(FIRMA, items);
  // a broadcast (komunikacja)
  const rz = mailRozsylki("Informacja dla klientów — przykładowa rozsyłka", `Dzień dobry,\n\nto przykładowa rozsyłka do klientów biura. W prawdziwej wiadomości w tym miejscu jest tekst wpisany przez pracownika biura.\nDrugi wiersz tego samego akapitu.\n\nPozdrawiamy\nTD Consulting Group`);
  // the client profile: login and invitation (klient/mail.ts)
  const lg = mailLogowania(LINK_PROBKI, false), zp = mailLogowania(LINK_PROBKI, true);
  // the website form (strona)
  const st = mailStrony({ imie: PRACOWNIK, email: "jan.testowy@example.com", telefon: "+48 000 000 000", firma: FIRMA, jezyk: "pl", strona: "/kontakt/",
    wiadomosc: "Dzień dobry,\nproszę o wycenę obsługi kadrowej dla 3 pracowników.\n\nTo jest wiadomość przykładowa.", wycena: "Kadry i płace: 123,45 zł netto / mies." });
  // the HR billing report (rozliczenia), with the report file as in the real mail
  const mies = poprzedniMiesiac(dzis);
  const rp = mailRaportu({ firma: FIRMA, miesiac: mies, netto: 12345, vat: 2839, brutto: 15184, faktura: null });
  const raport = raportKlienta({ firma: FIRMA, nip: null, miesiac: mies, dzis, pozycje: [{ usluga: "obsluga", osoba: PRACOWNIK, ilosc: "1.00", cena_netto: "123.45", netto: "123.45", vat: "28.39", brutto: "151.84" }] });
  // the final demand for payment (windykacja)
  const pozycje: Pozycja[] = [{ wfirma_id: null, numer: "FV 1/PROBKA/2026", data: plusDni(dzis, -30), termin: plusDni(dzis, -16), kwota: 12345, razem: 12345, waluta: "PLN" }];
  const termin = terminWezwania(dzis);
  const wz = trescWezwania({ firma: FIRMA, nip: NIP, pozycje, termin, dzis, pouczenie: true });
  return [
    komplet,
    { rodzaj: "skany", nazwa: "Przypomnienie o podpisanych skanach (w wątku kompletu)", ...sk, pliki: [], watek: true },
    { rodzaj: "termin", nazwa: "Przypomnienie o kończących się terminach dokumentów", ...tm, pliki: [] },
    { rodzaj: "rozsylka", nazwa: "Rozsyłka do klientów", subject: rz.subject, text: rz.text, html: rz.html, pliki: [] },
    { rodzaj: "logowanie", nazwa: "Profil klienta — link logowania (link fikcyjny)", ...lg, pliki: [], sekrety: [LINK_PROBKI] },
    { rodzaj: "zaproszenie", nazwa: "Profil klienta — zaproszenie (link fikcyjny)", ...zp, pliki: [], sekrety: [LINK_PROBKI] },
    { rodzaj: "strona", nazwa: "Zapytanie z formularza na stronie td-group.pl", ...st, pliki: [] },
    { rodzaj: "raport", nazwa: "Raport rozliczenia usług kadrowych (z raportem HTML)", ...rp,
      pliki: [{ filename: nazwaRaportu(FIRMA, mies), contentType: "text/html; charset=utf-8", content: te.encode(raport) }] },
    { rodzaj: "wezwanie", nazwa: "Wezwanie ostateczne do zapłaty", subject: wz.subject, text: wz.text, html: mailWezwania(wz, { termin, pozycje }), pliki: [] },
  ];
}
/** The names of the samples, for the confirmation on the page. */
export const nazwyProbek = () => probki("probka@example.com", dzisWarszawa()).map((p) => p.nazwa);

/** The closing mail: what was sent, to which single address, and that the data are fictional. */
export function spis(adres: string, wyniki: { nazwa: string; ok: boolean }[]): { subject: string; text: string; html: string } {
  const subject = oznacz(`Spis próbek maili portalu (${wyniki.filter((w) => w.ok).length} z ${wyniki.length})`);
  const linie = wyniki.map((w, i) => `${i + 1}. ${w.nazwa} — ${w.ok ? "wysłano" : "BŁĄD wysyłki"}`);
  const uwaga = `Wszystkie próbki poszły wyłącznie na adres ${adres}. Firma, pracownicy, kwoty, NIP i linki są fikcyjne; linki logowania w próbkach niczego nie otwierają. W rejestrze „Wysłane e-maile” próbki są widoczne tylko dla administratorów (rodzaj „Próbka”).`;
  const text = `Dzień dobry,\n\nna Twoją prośbę portal wysłał próbki swoich wiadomości e-mail:\n\n${linie.join("\n")}\n\n${uwaga}\n\nTD Consulting Group — portal\n\n${RODO_TEKST}`;
  const html = ukladMaila({
    tytul: subject, etykieta: "Próbki maili", zajawka: "Próbki wszystkich wiadomości e-mail portalu — dane fikcyjne.",
    tresc: h`${blok.akapit("Dzień dobry,")}
${blok.akapit("na Twoją prośbę portal wysłał próbki swoich wiadomości e-mail:")}
${blok.pozycje(wyniki.map((w) => ({ tytul: w.nazwa, opis: w.ok ? "wysłano" : "błąd wysyłki", pilne: !w.ok })))}
${blok.notka(uwaga)}
${blok.podpis("Pozdrawiamy", "TD Consulting Group — portal")}`,
  });
  return { subject, text, html };
}

export type WynikProbki = { rodzaj: string; nazwa: string; ok: boolean };
/** Sends every sample, then the list, to `adres` only. A failed sample does not stop the others. */
export async function wyslijProbki(adres: string, kto: string, dzis = dzisWarszawa()): Promise<WynikProbki[]> {
  if (!ADRES.test(adres)) throw new Error("probki: nieprawidłowy adres");
  const tr = poczta.transport(), od = OD();
  let watek: string | null = null;
  const jedna = async (rodzaj: string, m: { subject: string; text: string; html: string; pliki: Plik[]; watek?: boolean; sekrety?: string[] }) => {
    const subject = oznacz(m.subject);
    const wiadomosc = {
      from: od, to: adres, subject, text: m.text, html: m.html,
      attachments: [...m.pliki.map((p) => ({ filename: p.filename, content: p.content, contentType: p.contentType })), LOGO_ZALACZNIK()],
      ...(m.watek && watek ? { inReplyTo: watek, references: [watek] } : {}),
    };
    // the one rule that must never break: one recipient, the caller, no copies, no other reply address
    if (wiadomosc.to !== adres || "cc" in wiadomosc || "bcc" in wiadomosc || "replyTo" in wiadomosc) throw new Error("probki: odbiorca");
    const info = await zRejestrem({
      funkcja: "maile", rodzaj: "probka_" + rodzaj, dzial: null, od, do: adres, temat: subject, tekst: m.text, kto, sekrety: m.sekrety,
      zalaczniki: m.pliki.map((p) => ({ nazwa: p.filename, typ: p.contentType.split(";")[0], bytes: p.content })),
    }, () => tr.sendMail(wiadomosc));
    // deno-lint-ignore no-explicit-any
    return (info as any)?.messageId as string | undefined;
  };
  const wyniki: WynikProbki[] = [];
  for (const p of probki(adres, dzis)) {
    let ok = false;
    try {
      const id = await jedna(p.rodzaj, p);
      if (p.rodzaj === "komplet" && typeof id === "string" && /^<[^<>\s]{1,290}>$/.test(id)) watek = id;
      ok = true;
    } catch (e) { console.error("maile probka", p.rodzaj, String((e as Error)?.message ?? e).replace(/[^\x20-\x7e]/g, " ").slice(0, 120)); }
    wyniki.push({ rodzaj: p.rodzaj, nazwa: p.nazwa, ok });
  }
  try { await jedna("spis", { ...spis(adres, wyniki), pliki: [] }); }
  catch (e) { console.error("maile probka spis", String((e as Error)?.message ?? e).replace(/[^\x20-\x7e]/g, " ").slice(0, 120)); }
  return wyniki;
}
