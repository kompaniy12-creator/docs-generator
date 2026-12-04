// The komplet mail (text + HTML in the portal's layout). No network, nothing started on import: index.ts sends it,
// maile/probki.ts builds the administrator's sample with the very same code.
import { blok, h, RODO_TEKST, ukladMaila } from "../_shared/mail_html.ts";

/** The subject of the komplet mail. */
export const tematKompletu = (worker: string) => `Dokumenty do podpisu — ${worker}`;

// The request comes first: the client must send the signed scans back as a reply to THIS mail — the daily run of
// `zadania` finds the reply in kadry@ by its In-Reply-To / References and reminds the client until it arrives.
export function messageText(worker: string, firma: string, typ: string) {
  const umowa = typ === "praca" ? "umowa o pracę" : "umowa zlecenie";
  return `Dzień dobry,

w załączniku przesyłamy komplet dokumentów do zatrudnienia: ${worker} (${umowa})${firma ? ", " + firma.replace(/\.$/, "") : ""}.

PROSIMY O ODESŁANIE PODPISANYCH SKANÓW W ODPOWIEDZI NA TĘ WIADOMOŚĆ:
1. Proszę wydrukować wszystkie dokumenty z załącznika.
2. Dokumenty podpisuje pracownik oraz osoba reprezentująca firmę.
3. Proszę zeskanować wszystkie strony (PDF albo czytelne zdjęcia).
4. Proszę kliknąć „Odpowiedz” na tę wiadomość i dołączyć skany jako załączniki.

Dlaczego to ważne: umowa musi być podpisana przed dopuszczeniem pracownika do pracy, a podpisane dokumenty pracodawca przechowuje w dokumentacji pracowniczej.

Dopóki skany do nas nie wpłyną, będziemy co kilka dni przypominać o nich w tym wątku. Jeżeli dokumenty zostały już odesłane inną drogą, prosimy o krótką informację w odpowiedzi.

Pozdrawiamy
Dział kadr — TD Consulting Group

${RODO_TEKST}`;
}

// The same mail as HTML (the text above stays its plain-text part and the registry's record): same wording, laid out.
export function messageHtml(worker: string, firma: string, typ: string) {
  const umowa = typ === "praca" ? "umowa o pracę" : "umowa zlecenie";
  return ukladMaila({
    tytul: `Dokumenty do podpisu — ${worker}`,
    zajawka: "Komplet dokumentów do zatrudnienia w załączniku. Prosimy o odesłanie podpisanych skanów w odpowiedzi.",
    tresc: h`${blok.akapit("Dzień dobry,")}
${blok.akapit("w załączniku przesyłamy **komplet dokumentów do zatrudnienia**:")}
${blok.dane([["Pracownik", worker], ["Rodzaj umowy", umowa], ["Firma", firma]])}
${blok.kroki("Prosimy o odesłanie podpisanych skanów w odpowiedzi na tę wiadomość", [
  "Proszę wydrukować wszystkie dokumenty z załącznika.",
  "Dokumenty podpisuje **pracownik** oraz **osoba reprezentująca firmę**.",
  "Proszę zeskanować wszystkie strony (PDF albo czytelne zdjęcia).",
  "Proszę kliknąć **„Odpowiedz”** na tę wiadomość i dołączyć skany jako załączniki.",
])}
${blok.sekcja("Dlaczego to ważne", "Umowa musi być podpisana przed dopuszczeniem pracownika do pracy, a podpisane dokumenty pracodawca przechowuje w dokumentacji pracowniczej.")}
${blok.notka("Dopóki skany do nas nie wpłyną, będziemy co kilka dni przypominać o nich w tym wątku. Jeżeli dokumenty zostały już odesłane inną drogą, prosimy o krótką informację w odpowiedzi.")}
${blok.podpis()}`,
  });
}
