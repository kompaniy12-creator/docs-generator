// The employers' deadline reminder (text + HTML in the portal's layout). No network, nothing started on import:
// index.ts sends it, maile/probki.ts builds the administrator's sample with the very same code.
import { blok, h, RODO_TEKST, ukladMaila } from "../_shared/mail_html.ts";

export type Doc = { k: string; label: string; progi: number[]; grupa: "pobyt" | "paszport" | "badania" | "umowa" };
export type Item = { worker_id: string; worker: string; nip: string; firma: string; doc: Doc; date: string; d: number; prog: number };
export const pl = (iso: string) => iso.split("-").reverse().join(".");

const CO_ZROBIC: Record<Doc["grupa"], string> = {
  pobyt: "Dokument pobytowy lub zezwolenie: pracownik powinien złożyć wniosek o nowy dokument przed upływem ważności obecnego. " +
    "Pracodawca przechowuje kopię ważnego dokumentu uprawniającego do pobytu przez cały okres wykonywania pracy " +
    "(art. 4 ustawy z 20 marca 2025 r. o warunkach dopuszczalności powierzania pracy cudzoziemcom), a powierzenie pracy " +
    "cudzoziemcowi bez podstawy pobytu lub wymaganego zezwolenia jest nielegalne (art. 2 pkt 2 i art. 84 tej ustawy). " +
    "Prosimy o przesłanie skanu nowego dokumentu albo potwierdzenia złożenia wniosku.",
  paszport: "Paszport: prosimy o przesłanie skanu nowego paszportu po jego wymianie.",
  badania: "Badania lekarskie: pracownika nie wolno dopuścić do pracy bez aktualnego orzeczenia lekarskiego " +
    "(art. 229 § 4 Kodeksu pracy). Prosimy o skierowanie pracownika na badania okresowe i przesłanie nowego orzeczenia.",
  umowa: "Umowa: prosimy o informację, czy umowa będzie przedłużona (przygotujemy dokumenty), czy współpraca się kończy.",
};

function termText(d: number) { return d < 0 ? `po terminie ${-d} dni` : d === 0 ? "dzisiaj" : `za ${d} dni`; }
// Subject, text and HTML of one firm's reminder. The text is the plain-text part and what the registry stores;
// the HTML says the same, laid out (mail_html.ts). Worker and firm names come from what clients typed: escaped by h``.
export function mailFor(firma: string, items: Item[]) {
  const sorted = items.slice().sort((a, b) => a.d - b.d);
  const lines = sorted
    .map((i) => `• ${i.worker} — ${i.doc.label}: do ${pl(i.date)} (${termText(i.d)})`);
  const groups = [...new Set(items.map((i) => i.doc.grupa))];
  const text = `Dzień dobry,

przypominamy o zbliżających się terminach dotyczących osób zatrudnionych w firmie ${firma || "Państwa firmie"}:

${lines.join("\n")}

Co należy zrobić:
${groups.map((g) => "– " + CO_ZROBIC[g]).join("\n")}

Nowe dokumenty i informacje prosimy przesłać w odpowiedzi na tę wiadomość.

Wiadomość została wygenerowana automatycznie na podstawie danych przekazanych do biura. Jeżeli któryś termin jest nieaktualny (np. dokument został już wymieniony), prosimy o krótką informację — poprawimy dane.

Pozdrawiamy
Dział kadr — TD Consulting Group

${RODO_TEKST}`;
  const pilne = items.some((i) => i.d <= 7);
  const subject = `${pilne ? "PILNE: " : ""}Kończące się terminy dokumentów pracowników — ${firma || "przypomnienie"}`;
  const html = ukladMaila({
    tytul: subject,
    zajawka: `${pilne ? "Pilne: " : ""}przypomnienie o kończących się terminach dokumentów pracowników (${items.length}).`,
    tresc: h`${blok.akapit("Dzień dobry,")}
${blok.akapit(h`przypominamy o zbliżających się terminach dotyczących osób zatrudnionych w firmie <strong>${firma || "Państwa firmie"}</strong>:`)}
${blok.pozycje(sorted.map((i) => ({ tytul: i.worker, opis: `${i.doc.label}: do ${pl(i.date)} (${termText(i.d)})`, pilne: i.d <= 7 })))}
${blok.kroki("Co jest potrzebne przy tych dokumentach", groups.map((g) => CO_ZROBIC[g]))}
${blok.akapit("Nowe dokumenty i informacje prosimy przesłać **w odpowiedzi na tę wiadomość**.")}
${blok.notka("Wiadomość została wygenerowana automatycznie na podstawie danych przekazanych do biura. Jeżeli któryś termin jest nieaktualny (np. dokument został już wymieniony), prosimy o krótką informację — poprawimy dane.")}
${blok.podpis()}`,
  });
  return { subject, text, html };
}
