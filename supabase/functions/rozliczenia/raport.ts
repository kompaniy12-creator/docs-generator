// rozliczenia: the client's report and the mail that carries it — no network. The report itself comes from
// rozliczenia-raport.js, an IDENTICAL copy of /rozliczenia-raport.js of the portal (the page downloads the same
// document; logic_test.ts compares the copies — after a change: cp rozliczenia-raport.js supabase/functions/rozliczenia/).
//
// Why an HTML attachment and not a PDF: the edge runtime has no PDF engine with the Polish characters (a PDF would
// mean bundling a PDF library and a font into the function and trusting its text layout), while this HTML is the
// portal's own escaped document — no scripts, no forms, nothing loaded from outside (the logo is inside it as a data:
// image) — that opens in any browser and prints to PDF. The client profile hands out the very same file.
import "./rozliczenia-raport.js";
import { blok, h, RODO_TEKST, ukladMaila } from "../_shared/mail_html.ts";
import { LOGO_PNG_B64 } from "../_shared/mail_logo.ts";
import { NAZWY } from "./logic.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
// deno-lint-ignore no-explicit-any
export const R = (globalThis as any).RozliczeniaRaport;
export const PROFIL_URL = "https://docgenerator.td-group.pl/klient/";

/** The report of one client and month (only lines that count), as a standalone HTML document. */
export function raportKlienta(o: { firma: string; nip: string | null; miesiac: string; pozycje: Any[]; dzis: string }): string {
  return R.raportHtml({ ...o, pozycje: o.pozycje.filter((p) => !p.wylaczona), nazwy: NAZWY, logo: "data:image/png;base64," + LOGO_PNG_B64.replace(/\s+/g, "") });
}
export const nazwaRaportu = (firma: string, m: string) => R.nazwaPliku(firma, m, "html");

/** The mail with the report. `faktura`: the wFirma number when the invoice has one; otherwise it is in preparation.
 *  The invoice itself is never attached: wFirma sends it (or the client finds it in the profile). */
export function mailRaportu(o: { firma: string; miesiac: string; netto: number; vat: number; brutto: number; faktura: string | null }) {
  const okres = R.miesiacPl(o.miesiac);
  // the firm's name comes from the clients base: no line breaks or control characters in a header
  // deno-lint-ignore no-control-regex
  const subject = `Rozliczenie usług kadrowych za ${okres} — ${o.firma}`.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 200);
  const fv = o.faktura
    ? `Faktura nr ${o.faktura} za ten okres przychodzi osobną wiadomością z systemu wFirma.`
    : "Faktura za ten okres jest w przygotowaniu — prześlemy ją osobną wiadomością z systemu wFirma.";
  const text = `Dzień dobry,

w załączniku przesyłamy rozliczenie usług kadrowych za ${okres} dla firmy ${o.firma}: wszystkie usługi z podziałem na pracowników.

Razem netto: ${R.zl(o.netto)}
VAT: ${R.zl(o.vat)}
Razem brutto: ${R.zl(o.brutto)}

${fv}
Raport jest też dostępny w profilu klienta, w sekcji „Rozliczenia”: ${PROFIL_URL}

W razie pytań prosimy o odpowiedź na tę wiadomość.

Pozdrawiamy
Dział kadr — TD Consulting Group

${RODO_TEKST}`;
  const html = ukladMaila({
    tytul: subject,
    zajawka: `Rozliczenie usług kadrowych za ${okres}: ${R.zl(o.brutto)} brutto.`,
    tresc: h`${blok.akapit("Dzień dobry,")}
${blok.akapit(h`w załączniku przesyłamy rozliczenie usług kadrowych za <strong>${okres}</strong> dla firmy <strong>${o.firma}</strong>: wszystkie usługi z podziałem na pracowników.`)}
${blok.dane([["Razem netto", R.zl(o.netto)], ["VAT", R.zl(o.vat)], ["Razem brutto", R.zl(o.brutto)]])}
${blok.notka(fv)}
${blok.akapit("Raport jest też dostępny w profilu klienta, w sekcji „Rozliczenia”.")}
${blok.przycisk("Otwórz profil klienta", PROFIL_URL)}
${blok.akapit("W razie pytań prosimy o odpowiedź na tę wiadomość.")}
${blok.podpis()}`,
  });
  return { subject, text, html };
}
