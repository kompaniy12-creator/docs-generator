// The HTML of the final demand for payment (the plain text: logic.ts trescWezwania). No network, nothing started on
// import: index.ts sends it, maile/probki.ts builds the administrator's sample with the very same code.
import { blok, h, ukladMaila } from "../_shared/mail_html.ts";
import { czysc, dataPl, type Pozycja, trescWezwania, zl } from "./logic.ts";

export function mailWezwania(t: ReturnType<typeof trescWezwania>, d: { termin: string; pozycje: Pozycja[] }) {
  const html = ukladMaila({
    tytul: "Wezwanie ostateczne do zapłaty", etykieta: "Dział księgowości",
    zajawka: `Razem do zapłaty: ${t.razem}. Termin zapłaty: ${dataPl(d.termin)}.`,
    tresc: h`${blok.akapit("Dzień dobry,")}
${blok.akapit(t.akapity[0])}
${blok.pozycje(d.pozycje.map((p) => ({ tytul: czysc(p.numer, 60), opis: `wystawiona ${dataPl(p.data)} · termin płatności ${dataPl(p.termin)} · do zapłaty ${zl(p.kwota, p.waluta)}${p.kwota !== p.razem ? ` (z ${zl(p.razem, p.waluta)})` : ""}`, pilne: true })))}
${blok.dane([["Razem do zapłaty", t.razem], ["Termin zapłaty", dataPl(d.termin)]])}
${t.akapity.slice(2).map((a) => a.startsWith("WZYWAMY") ? blok.akapit("**Wzywamy ostatecznie do zapłaty** powyższej kwoty w terminie do dnia **" + dataPl(d.termin) + "**. Wpłaty prosimy dokonać na rachunek bankowy wskazany na fakturze, podając w tytule przelewu numer faktury.")
    : a.startsWith("Zgodnie z art.") ? blok.notka(a) : blok.akapit(a))}
${blok.podpis("Z poważaniem", "Dział księgowości — TD Consulting Group")}`,
  });
  return html;
}
