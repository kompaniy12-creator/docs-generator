// Akta osobowe — the reading of a scan and the search for the person it is about.
// One place for the `akta` function (a scan added on the Akta page) and for `skany` (scans sent through
// an upload link and taken in by the scheduler): the same prompt, the same schema, the same scoring.

export const MODEL = "claude-opus-4-8";
export const MAX_BYTES = 24 * 1024 * 1024;
export const MAX_OBRAZ = 5 * 1024 * 1024; // an image larger than this is refused by the reader
// USD per million tokens [input, output] — Anthropic's price list, read 2026-11-27. A model missing here is
// recorded with its tokens and a cost of null ("brak ceny") rather than a guess.
export const CENY: Record<string, [number, number]> = { "claude-opus-4-8": [5, 25] };
export function kosztUsd(model: string, wejscie: number, wyjscie: number): number | null {
  const c = CENY[model];
  return c ? Math.round(wejscie * c[0] + wyjscie * c[1]) / 1e6 : null;
}
/** One paid reading as a row of akta_skany_koszty (the report of the scans counts the money from these rows). */
export function wierszKosztu(z: Zuzycie | undefined, pola: { zrodlo: "skany" | "akta"; kto: string; powod: string; ok: boolean; skan_id?: string | null; dokument_id?: string | null; link_id?: string | null }) {
  const we = z?.wejscie ?? 0, wy = z?.wyjscie ?? 0, model = z?.model ?? MODEL;
  return { skan_id: null, dokument_id: null, link_id: null, ...pola, kto: String(pola.kto).slice(0, 200), model, wejscie: we, wyjscie: wy, usd: kosztUsd(model, we, wy) };
}

// deno-lint-ignore no-explicit-any
type Any = any;
export const norm = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/gi, "l").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
export const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
export const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

// kinds of documents the completeness check knows (table akta_wymagania refers to these codes)
export const TYPY = [
  "umowa_o_prace", "aneks", "informacja_warunki", "kwestionariusz", "orzeczenie_lekarskie", "skierowanie_badania",
  "szkolenie_bhp", "zapoznanie_bhp", "ryzyko_zawodowe", "regulamin", "swiadectwo_pracy", "rozwiazanie_umowy",
  "umowa_zlecenie", "rachunek_zlecenie", "oswiadczenie_zleceniobiorcy", "dokument_pobytowy", "podstawa_pracy", "paszport",
  "pit2", "ppk", "rodo", "inny",
] as const;

export const SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["analiza", "pracownik", "pracodawca", "dokumenty", "rodzaj", "czesc", "data", "strony", "pewnosc", "czytelny", "wiele_osob", "uwagi"],
  properties: {
    analiza: { type: "string", description: "Krótko: co widać w skanie i po czym rozpoznano osobę i pracodawcę." },
    pracownik: {
      type: "object", additionalProperties: false, required: ["imie", "nazwisko", "pesel", "data_urodzenia"],
      properties: { imie: { type: "string" }, nazwisko: { type: "string" }, pesel: { type: "string" }, data_urodzenia: { type: "string", description: "RRRR-MM-DD albo pusty" } },
    },
    pracodawca: { type: "object", additionalProperties: false, required: ["nazwa", "nip", "krs"], properties: { nazwa: { type: "string" }, nip: { type: "string" }, krs: { type: "string", description: "Numer KRS pracodawcy, gdy jest w dokumencie; inaczej pusty." } } },
    dokumenty: {
      type: "array", description: "Każdy odrębny dokument w skanie, w kolejności stron; razem obejmują wszystkie strony pliku.",
      items: {
        type: "object", additionalProperties: false, required: ["strony", "rodzaj", "typ", "czesc", "data", "wazny_do", "osoba"],
        properties: {
          strony: { type: "string", description: "Strony pliku (licząc od 1, nie numeracja nadrukowana) jako jeden zakres, np. 1 albo 2-4; każda strona tylko w jednym dokumencie, pustą dołącz do poprzedniego." }, rodzaj: { type: "string" },
          typ: { type: "string", enum: [...TYPY], description: "Rodzaj dokumentu ze słownika; „inny”, gdy żaden nie pasuje." },
          czesc: { type: "string", enum: ["A", "B", "C", "D", "E", "Z"] }, data: { type: "string", description: "data dokumentu RRRR-MM-DD albo pusty" },
          wazny_do: { type: "string", description: "Data, do której dokument jest ważny (orzeczenie lekarskie — termin następnego badania; dokument pobytowy, zezwolenie, paszport — data ważności), RRRR-MM-DD albo pusty." },
          osoba: { type: "string", description: "Imię i nazwisko osoby, której dotyczy ten dokument — tylko gdy jest to inna osoba niż w polu „pracownik”; w przeciwnym razie pusty." },
        },
      },
    },
    rodzaj: { type: "string", description: "Rodzaj głównego dokumentu albo „teczka — N dokumentów”." },
    czesc: { type: "string", enum: ["A", "B", "C", "D", "E", "Z"], description: "Część akt głównego dokumentu." },
    data: { type: "string", description: "Data głównego dokumentu RRRR-MM-DD albo pusty." },
    strony: { type: "integer" },
    pewnosc: { type: "string", enum: ["wysoka", "srednia", "niska"] },
    czytelny: { type: "string", enum: ["tak", "czesciowo", "nie"], description: "„nie” — pusta strona albo skan, z którego nie da się nic odczytać." },
    wiele_osob: { type: "boolean", description: "Prawda, gdy w skanie są dokumenty więcej niż jednej osoby (pracownika / zleceniobiorcy)." },
    uwagi: { type: "string", description: "Wątpliwości: nieczytelne fragmenty, kilka osób w jednym skanie, brak podpisu itp. Pusty, gdy brak." },
  },
};
// Parts A–E follow § 3 of the regulation on employee documentation (Dz.U. 2026 poz. 474, t.j.), read in ELI on
// 2026-11-27: medical referrals and certificates of a person being hired belong to part A (§ 3 pkt 1), the periodic
// and follow-up ones of an employee to part B (§ 3 pkt 2 lit. r), the ones after the end of work with carcinogens
// to part C (§ 3 pkt 3 lit. g). Papers of a foreigner's stay and work have no part of their own in the regulation;
// the office keeps them with the course of employment (B).
export const PROMPT = `To skan dokumentu (albo kilku dokumentów) z papierowych akt osobowych prowadzonych przez biuro kadrowe w Polsce.
Ustal: 1) kogo dotyczy — pracownika / zleceniobiorcę (imię, nazwisko, PESEL i data urodzenia, jeśli są widoczne), 2) pracodawcę / zleceniodawcę (nazwa, NIP, numer KRS — jeśli są widoczne), 3) jakie dokumenty są w skanie, na których stronach i do której części akt osobowych należą.

Części akt osobowych (§ 3 rozporządzenia w sprawie dokumentacji pracowniczej):
A — ubieganie się o zatrudnienie: kwestionariusz osobowy kandydata, świadectwa pracy z poprzednich miejsc, dyplomy i świadectwa, skierowanie na badania wstępne i orzeczenie lekarskie osoby przyjmowanej do pracy (także orzeczenie przeniesione od poprzedniego pracodawcy).
B — nawiązanie i przebieg zatrudnienia: kwestionariusz osobowy pracownika, umowa o pracę i aneksy, zakres czynności, informacja o warunkach zatrudnienia, potwierdzenia zapoznania się (regulamin pracy, BHP, ryzyko zawodowe, RODO, monitoring), szkolenia BHP, skierowania i orzeczenia z badań okresowych i kontrolnych w trakcie zatrudnienia, wypowiedzenia zmieniające, odpowiedzialność materialna, urlopy rodzicielskie / wychowawcze / bezpłatne, oświadczenia rodzica, PIT-2, PPK, praca zdalna, nagrody, podnoszenie kwalifikacji, dokumenty legalizujące pobyt i pracę cudzoziemca.
C — ustanie zatrudnienia: wypowiedzenie lub porozumienie o rozwiązaniu umowy, kopia świadectwa pracy, wnioski o świadectwo pracy, zajęcia komornicze, umowa o zakazie konkurencji po ustaniu zatrudnienia.
D — kary porządkowe i odpowiedzialność porządkowa.
E — kontrola trzeźwości lub środków działających podobnie do alkoholu.
Z — dokumenty zleceniobiorcy lub wykonawcy dzieła (umowa zlecenie / o dzieło, rachunki, oświadczenia zleceniobiorcy) — to nie są akta osobowe pracownika.

Słownik „typ”: umowa_o_prace; aneks (aneks, porozumienie zmieniające, wypowiedzenie zmieniające); informacja_warunki (informacja o warunkach zatrudnienia); kwestionariusz (kwestionariusz osobowy kandydata albo pracownika, oświadczenie o danych osobowych); orzeczenie_lekarskie; skierowanie_badania; szkolenie_bhp (karta szkolenia wstępnego, zaświadczenie o szkoleniu okresowym); zapoznanie_bhp (potwierdzenie zapoznania się z przepisami i zasadami BHP); ryzyko_zawodowe (potwierdzenie poinformowania o ryzyku zawodowym); regulamin (potwierdzenie zapoznania się z regulaminem pracy albo obwieszczeniem); swiadectwo_pracy (wydane przez tego pracodawcę); rozwiazanie_umowy (wypowiedzenie, porozumienie stron, rozwiązanie bez wypowiedzenia); umowa_zlecenie (także umowa o dzieło); rachunek_zlecenie; oswiadczenie_zleceniobiorcy; dokument_pobytowy (karta pobytu, wiza, zezwolenie na pobyt, zaświadczenie o ochronie czasowej, stempel w paszporcie); podstawa_pracy (zezwolenie na pracę, oświadczenie o powierzeniu pracy, powiadomienie urzędu pracy); paszport (paszport albo inny dokument tożsamości); pit2; ppk; rodo (klauzula informacyjna, upoważnienie do przetwarzania danych); inny.

Zasady: niczego nie zgaduj. Jeśli pole nie jest widoczne — zostaw puste. Imię i nazwisko przepisz dokładnie tak, jak w dokumencie (łacińskimi literami). PESEL tylko gdy jest czytelny w całości (11 cyfr). „wazny_do” tylko wtedy, gdy data ważności albo termin następnego badania jest wpisany w dokumencie. Gdy skan dotyczy kilku osób, ustaw „wiele_osob” i przy każdym dokumencie innej osoby wpisz ją w polu „osoba” — pewność oceniaj wtedy jak zwykle (czytelność, dane osób, granice dokumentów). Gdy nie da się ustalić osoby albo stron dokumentu, napisz to w „uwagi” i ustaw pewność „niska”. Pusta strona albo skan nie do odczytania: „czytelny” = „nie”, lista dokumentów pusta.`;

// how well a worker fits what was read: PESEL decides, otherwise the name plus the employer or the birth date
export function score(w: Any, a: Any): number {
  const pesel = digits(a.pracownik.pesel);
  if (pesel.length === 11 && digits(w.p_pesel) === pesel) {
    // a PESEL alone is not enough to file without a person: the surname read from the scan must agree too
    const sur = norm(a.pracownik.nazwisko ?? "");
    return sur && norm(w.worker_name || `${w.p_imiona} ${w.p_nazwisko}`).split(" ").includes(sur) ? 100 : 70;
  }
  const want = norm(`${a.pracownik.imie} ${a.pracownik.nazwisko}`).split(" ").filter(Boolean).sort().join(" ");
  const have = norm(w.worker_name || `${w.p_imiona} ${w.p_nazwisko}`).split(" ").filter(Boolean).sort().join(" ");
  if (!want || !have) return 0;
  let s = 0;
  if (want === have) s = 60;
  else {
    const A = want.split(" "), B = have.split(" ");
    const common = A.filter((x) => B.includes(x)).length;
    // the surname and at least one given name, e.g. a second name missing on one side
    if (common >= 2 && norm(a.pracownik.nazwisko).split(" ").every((x) => B.includes(x))) s = 45;
    else return 0;
  }
  const nip = digits(a.pracodawca.nip);
  if (nip.length === 10 && digits(w.z_nip) === nip) s += 30;
  else { const fn = norm(a.pracodawca.nazwa).replace(/\b(spolka|z|o|ograniczona|odpowiedzialnoscia|sp|sa)\b/g, "").trim(), wn = norm(w.z_nazwa); if (fn.length > 3 && (wn.includes(fn) || fn.includes(wn.replace(/\b(sp|z|o)\b/g, "").trim()))) s += 22; }
  if (isDate(a.pracownik.data_urodzenia) && w.p_dataur === a.pracownik.data_urodzenia) s += 20;
  return s;
}

export type Kandydat = { id: string; nazwa: string; firma: string; nip: string; status: string; wynik: number };
/** The workers that fit the reading, best first; `nipFirmy` (10 digits) narrows the search to one firm. */
export function ranking(a: Any, workers: Any[], nipFirmy = ""): { best: { w: Any; s: number } | undefined; second: { w: Any; s: number } | undefined; sure: boolean; kandydaci: Kandydat[] } {
  const all = workers.filter((w) => nipFirmy.length !== 10 || digits(w.z_nip) === nipFirmy);
  const ranked = all.map((w) => ({ w, s: score(w, a) })).filter((x) => x.s >= 45).sort((x, y) => y.s - x.s);
  const best = ranked[0], second = ranked[1];
  // filed automatically only when the match is strong, unique, and the model was not in doubt
  const sure = !!best && best.s >= 80 && (!second || best.s - second.s >= 15) && a.pewnosc !== "niska";
  const kandydaci = ranked.slice(0, 5).map((x) => ({ id: x.w.id, nazwa: x.w.worker_name, firma: x.w.z_nazwa, nip: x.w.z_nip, status: x.w.status, wynik: x.s }));
  return { best, second, sure, kandydaci };
}

export type Zuzycie = { model: string; wejscie: number; wyjscie: number };
// a failed reading still carries what it cost when the model answered (an unreadable answer is billed too)
export type Odczyt = { ok: true; a: Any; zuzycie: Zuzycie } | { ok: false; http: number; powod: "model" | "odpowiedz"; zuzycie?: Zuzycie };
/** One paid request: the scan (PDF or image) goes to the model, the structured reading comes back. */
export async function odczytaj(bytes: Uint8Array, mime: string, klucz: string): Promise<Odczyt> {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const block = mime === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: mime, data: btoa(bin) } }
    : { type: "image", source: { type: "base64", media_type: /^image\/(jpeg|png|webp|gif)$/.test(mime) ? mime : "image/jpeg", data: btoa(bin) } };
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": klucz, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: MODEL, max_tokens: 4096, messages: [{ role: "user", content: [block, { type: "text", text: PROMPT }] }], output_config: { format: { type: "json_schema", schema: SCHEMA } } }),
  });
  if (!res.ok) { console.error("model", res.status, (await res.text()).slice(0, 300)); return { ok: false, http: res.status, powod: "model" }; }
  const out = await res.json();
  const text = (out.content ?? []).find((b: Any) => b.type === "text")?.text;
  const zuzycie = { model: MODEL, wejscie: Number(out.usage?.input_tokens) || 0, wyjscie: Number(out.usage?.output_tokens) || 0 };
  try { return { ok: true, a: JSON.parse(text), zuzycie }; }
  catch { return { ok: false, http: 200, powod: "odpowiedz", zuzycie }; }
}
