// Autokontrola zgłoszeń — the automatic check of a worker submission, in SHADOW mode (owner, 2026-12-04, step 2 of
// "auto komplet"). Pure rules, no database: index.ts reads the data, calls sprawdz() and porownaj(), stores the result.
// Nothing here generates, sends or changes a submission.
//
// sprawdz(zgloszenie, kontekst) -> { werdykt, problemy, wersja }
//   werdykt  "gotowe"          the portal would generate and send the komplet itself
//            "do_sprawdzenia"  at least one problem of weight "blad": a person must look
//            "blokada"         the komplet may not go out at all (client blocked / unknown / service ended)
//   problemy [{ kod, waga, rodzaj, pola, blok, tekst }]
//            waga    blokada | blad (changes the verdict) | uwaga (worth a look, verdict unchanged) |
//                    reczne (what only a person can check now: the contents of the scans) | info
//            rodzaj  "dane"     fixed by correcting the fields in `pola` — measured against what HR corrected
//                    "decyzja"  a decision (late ZUS, duplicate, template, client) — not measured by corrections
//            tekst   Polish, never a value of the submission (no names, numbers or amounts: the rows are kept)
//
// porownaj(auto, zmiany) -> how the verdict on the ORIGINAL data compares with what HR then did (zatrudnienie_zmiany).
//
// The same rules as the pages, reused rather than retyped where they are pure scripts: zus-termin.js (with
// ksieg-terminy.js) and klient-wzory.js are byte copies of the portal files (logic_test.ts checks that). The rest
// repeats formularz-pracownika.js validate() / zatrudnienie-karta.js zbierz(), and the tests run the card's own
// checks on the same values. Document scans are NOT read here (no extra AI in shadow mode): their contents are "reczne".

import "../asystent/ksieg-terminy.js";
import "./zus-termin.js";
import "./klient-wzory.js";

// deno-lint-ignore no-explicit-any
type Any = any;
const ZT = (globalThis as Any).ZusTermin;
const KW = (globalThis as Any).KlientWzory;

/** Bump when a rule changes: results of every version are kept apart in the statistics. */
export const WERSJA_REGUL = "2026-12-04.1";

export type Werdykt = "gotowe" | "do_sprawdzenia" | "blokada";
export type Waga = "blokada" | "blad" | "uwaga" | "reczne" | "info";
export type Problem = { kod: string; waga: Waga; rodzaj: "dane" | "decyzja"; pola: string[]; blok: string; tekst: string };
export type Wynik = { werdykt: Werdykt; problemy: Problem[]; wersja: string };
export type Zgl = { id: string; status?: string | null; created_at?: string | null; payload: Record<string, unknown> | null };
export type Stawka = { valid_from: string; min_wage: number | string; min_hourly: number | string };
export type Wzor = { typ: string; rodzaj?: string; nazwa: string; slowa?: string[] | null; domyslny?: boolean; status: string; stawka?: string | null };
export type Inny = { id: string; status: string | null; z_nip: string; pesel: string; dowod: string };
export type Klient = { znany: boolean; status?: string | null; email?: boolean };
export type Kontekst = {
  teraz: Date;
  stawki?: Stawka[] | null;
  /** undefined / null = not read (the rule is skipped, never guessed) */
  klient?: Klient | null;
  blokada?: boolean | null;
  wzory?: Wzor[] | null;
  /** other submissions with the same PESEL or identity document number (the caller filters, the rule decides) */
  inne?: Inny[] | null;
  /** zatrudnienie_oryginaly.zrodlo: 'formularz' = the public form */
  zrodlo?: string | null;
};

// ---------------------------------------------------------------- the rule catalogue (labels for the statistics)
export const REGULY: Record<string, { opis: string; rodzaj: "dane" | "decyzja" }> = {
  brak_pola: { opis: "Brak wymaganego pola", rodzaj: "dane" },
  pesel_suma: { opis: "PESEL — błędna cyfra kontrolna", rodzaj: "dane" },
  pesel_data: { opis: "PESEL niezgodny z datą urodzenia", rodzaj: "dane" },
  pesel_brak_polak: { opis: "Obywatel Polski bez PESEL", rodzaj: "dane" },
  data_format: { opis: "Nieprawidłowa data", rodzaj: "dane" },
  nip_firmy: { opis: "NIP firmy nieprawidłowy", rodzaj: "dane" },
  nip_pracownika: { opis: "NIP pracownika nieprawidłowy", rodzaj: "dane" },
  email_format: { opis: "Nieprawidłowy e-mail", rodzaj: "dane" },
  email_firmy_brak: { opis: "Brak e-maila firmy (w zgłoszeniu i w bazie)", rodzaj: "dane" },
  kod_pocztowy: { opis: "Kod pocztowy nie w formacie 00-000", rodzaj: "dane" },
  konto: { opis: "Numer konta nieprawidłowy", rodzaj: "dane" },
  telefon: { opis: "Telefon w nieznanym formacie", rodzaj: "dane" },
  placa_brak: { opis: "Brak wynagrodzenia", rodzaj: "dane" },
  placa_format: { opis: "Wynagrodzenie — nieprawidłowa kwota", rodzaj: "dane" },
  placa_minimum: { opis: "Wynagrodzenie poniżej minimalnego", rodzaj: "dane" },
  placa_niesprawdzalna: { opis: "Stawka miesięczna bez liczby godzin", rodzaj: "dane" },
  godziny: { opis: "Liczba godzin zlecenia", rodzaj: "dane" },
  umowa_daty: { opis: "Data zakończenia przed rozpoczęciem", rodzaj: "dane" },
  umowa_koniec_brak: { opis: "Brak daty zakończenia umowy", rodzaj: "dane" },
  umowa_probny: { opis: "Okres próbny ponad 3 miesiące", rodzaj: "dane" },
  umowa_okreslony: { opis: "Umowa na czas określony ponad 33 miesiące", rodzaj: "dane" },
  umowa_zakonczona: { opis: "Umowa już się zakończyła", rodzaj: "dane" },
  zus_po_terminie: { opis: "Termin zgłoszenia do ZUS minął", rodzaj: "decyzja" },
  zus_krotki: { opis: "Krótki termin zgłoszenia do ZUS", rodzaj: "decyzja" },
  dokument_brak: { opis: "Brak wymaganego dokumentu", rodzaj: "dane" },
  dokumenty_lista: { opis: "Brak listy plików (zgłoszenie spoza formularza)", rodzaj: "decyzja" },
  dokumenty_tresc: { opis: "Treść skanów — sprawdza człowiek", rodzaj: "decyzja" },
  waznosc_przed_startem: { opis: "Dokument nieważny w dniu rozpoczęcia", rodzaj: "dane" },
  waznosc_krotsza: { opis: "Dokument ważny krócej niż umowa", rodzaj: "dane" },
  waznosc_bezterminowa: { opis: "Umowa bezterminowa, dokument terminowy", rodzaj: "decyzja" },
  waznosc_odczyt: { opis: "Daty ważności do odczytania ze skanów", rodzaj: "dane" },
  badania_przed_startem: { opis: "Badania lekarskie nieważne w dniu rozpoczęcia", rodzaj: "dane" },
  legalizacja_powiadomienie: { opis: "Powiadomienie urzędu pracy — obywatelstwo inne niż ukraińskie", rodzaj: "dane" },
  legalizacja_oswiadczenie: { opis: "Oświadczenie — obywatelstwo spoza listy", rodzaj: "dane" },
  legalizacja_nieznana: { opis: "Nierozpoznane zamówienie legalizacji", rodzaj: "dane" },
  legalizacja_zamowienie: { opis: "Legalizację przygotuje biuro (zamówienie)", rodzaj: "decyzja" },
  legalizacja_sami: { opis: "Klient sam złoży powiadomienie", rodzaj: "decyzja" },
  wzor_brak: { opis: "Firma ma własne wzory, żaden nie pasuje", rodzaj: "decyzja" },
  wzor_stawka: { opis: "Stawka we wzorze firmy inna niż w zgłoszeniu", rodzaj: "decyzja" },
  wzor_czeka: { opis: "Wzór od klienta czeka na przygotowanie", rodzaj: "decyzja" },
  wzor_klienta: { opis: "Umowa z wzoru firmy", rodzaj: "decyzja" },
  wzor_standardowy: { opis: "Umowa ze wzoru standardowego", rodzaj: "decyzja" },
  klient_nieznany: { opis: "NIP spoza bazy klientów", rodzaj: "decyzja" },
  klient_wstrzymany: { opis: "Obsługa klienta wstrzymana", rodzaj: "decyzja" },
  klient_zakonczony: { opis: "Obsługa klienta zakończona", rodzaj: "decyzja" },
  klient_zadluzenie: { opis: "Klient zablokowany (zadłużenie)", rodzaj: "decyzja" },
  potw_skany: { opis: "Brak potwierdzenia odesłania skanów", rodzaj: "decyzja" },
  potw_rodo: { opis: "Brak oświadczenia RODO klienta", rodzaj: "decyzja" },
  duplikat_otwarte: { opis: "Ta sama osoba w innym otwartym zgłoszeniu", rodzaj: "decyzja" },
  duplikat_zatrudniony: { opis: "Osoba już w rejestrze tej firmy", rodzaj: "decyzja" },
  rodzina_pesel: { opis: "PESEL członka rodziny nieprawidłowy", rodzaj: "dane" },
};

// ---------------------------------------------------------------- small helpers (as zatrudnienie-karta.js)
const str = (v: unknown) => v == null || v === false ? "" : String(v).trim();
const cyfry = (v: unknown) => str(v).replace(/\D/g, "");
export function isDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; // no 30.02
}
export function peselOk(v: string) {
  if (!/^\d{11}$/.test(v)) return false;
  const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
  let s = 0;
  for (let i = 0; i < 10; i++) s += w[i] * Number(v[i]);
  return (10 - s % 10) % 10 === Number(v[10]);
}
export function peselData(v: string): string | null {
  if (!/^\d{11}$/.test(v)) return null;
  const mm = Number(v.slice(2, 4)), wiek = [1900, 2000, 2100, 2200, 1800][Math.floor(mm / 20)];
  return (wiek + Number(v.slice(0, 2))) + "-" + String(mm % 20).padStart(2, "0") + "-" + v.slice(4, 6);
}
export function nipOk(n: string) {
  if (!/^\d{10}$/.test(n)) return false;
  const w = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  let s = 0;
  for (let i = 0; i < 9; i++) s += w[i] * Number(n[i]);
  return s % 11 !== 10 && s % 11 === Number(n[9]);
}
function mod97(num: string) { let r = 0; for (const c of num) r = (r * 10 + Number(c)) % 97; return r; }
export const nrbOk = (nrb: string) => /^\d{26}$/.test(nrb) && mod97(nrb.slice(2) + "2521" + nrb.slice(0, 2)) === 1;
const emailOk = (v: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
function telOk(v: string) {
  const d = v.replace(/[\s().-]/g, "");
  let pl = d.replace(/^(\+48|0048)/, "");
  if (/^48\d{9}$/.test(pl)) pl = pl.slice(2);
  return /^[1-9]\d{8}$/.test(pl) || /^\+[1-9]\d{7,14}$/.test(d.replace(/^00/, "+"));
}
const kwota = (v: unknown) => parseFloat(str(v).replace(/\s/g, "").replace(",", "."));
function monthsBetween(a: string, b: string) { // whole months from a to b (b inclusive), as the form and the card count
  const d1 = new Date(a + "T00:00:00"), d2 = new Date(b + "T00:00:00");
  d2.setDate(d2.getDate() + 1);
  const m = (d2.getFullYear() - d1.getFullYear()) * 12 + (d2.getMonth() - d1.getMonth());
  return d2.getDate() > d1.getDate() ? m + 1 : m;
}
// obywatelstwo.js (BEZ): Poland, EU, EEA, Switzerland — no residence / work documents (Dz.U. 2025 poz. 621)
export const BEZ_POBYTU = /^(pl$|pol|niem|franc|wlos|hiszp|portug|holend|niderl|belg|luksemb|austriac|irland|dun|szwed|fin|eston|lotew|lotw|litew|czes|slowac|slowen|wegier|rumun|bulgar|chorwac|grec|cypr|malt|island|norwe|liechtenst|lichtenszt|szwajcar)/;
function normObyw(t: unknown) { return String(t ?? "").trim().toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[̀-ͯ]/g, ""); }
export const cudzoziemiec = (t: unknown) => { const o = normObyw(t); return !!o && !BEZ_POBYTU.test(o); };
export const polak = (t: unknown) => /^(pl$|pol)/.test(normObyw(t));
export const ukraina = (t: unknown) => /^(ukr|ua$)/.test(normObyw(t));
// § 2 rozp. Dz.U. 2025 poz. 1617: the oświadczenie is for citizens of Armenia, Belarus, Moldova and Ukraine
const OSWIADCZENIE = /^(arm|bialorus|bialoru|mold|ukr|ua$|by$|md$|am$)/;
const ZAMOWIENIA = ["powiadomienie", "oswiadczenie", "zezwolenie_a"];
const ETAT: Record<string, number> = { "pełny etat": 1, "3/4 etatu": 0.75, "1/2 etatu": 0.5, "1/4 etatu": 0.25 };
// the fallback of stawki.js when portal_stawki cannot be read
const STAWKI_ZAPAS: Stawka[] = [
  { valid_from: "2026-01-01", min_wage: 4806, min_hourly: 31.4 },
  { valid_from: "2027-01-01", min_wage: 4950, min_hourly: 32.3 },
];
export function stawkaNa(stawki: Stawka[] | null | undefined, dzien: string) {
  const rows = (stawki && stawki.length ? stawki : STAWKI_ZAPAS).slice().sort((a, b) => a.valid_from < b.valid_from ? -1 : 1);
  let cur = rows[0];
  for (const r of rows) if (r.valid_from <= dzien) cur = r;
  return { wage: Number(cur.min_wage), hourly: Number(cur.min_hourly) };
}

// the card block a field is edited in (zatrudnienie-karta.js BLOKI) — the link from a problem to its fix
export function blokPola(k: string): string {
  if (/^u_/.test(k)) return "umowa";
  if (/^z_/.test(k)) return "firma";
  if (/^(a|m)_/.test(k)) return "adres";
  if (/^r_/.test(k)) return "rodzina";
  if (/^p_(karta|paszport|zezwolenie|badania)_/.test(k)) return "terminy";
  if (/^p_(telefon|email|gotowka|konto|nfz|us|nip)$/.test(k)) return "kontakt";
  if (/^p_/.test(k)) return "pracownik";
  if (k === "zamow_praca" || k === "praca_sami") return "legalizacja";
  if (k === "documents") return "dokumenty";
  return "komplet";
}

// the required fields of the card (rows marked "do uzupełnienia przez dział kadr": the komplet would print that text)
const WYMAGANE: [string, string][] = [
  ["u_typ", "Rodzaj umowy"], ["u_stanowisko", "Stanowisko / zakres czynności"], ["u_miejsce", "Miejsce pracy"], ["u_od", "Data rozpoczęcia"],
  ["z_nazwa", "Nazwa firmy"], ["z_nip", "NIP firmy"], ["z_ulica", "Adres firmy"], ["z_miasto", "Miejscowość firmy"],
  ["p_imiona", "Imię"], ["p_nazwisko", "Nazwisko"], ["p_obywatelstwo", "Obywatelstwo"], ["p_dataur", "Data urodzenia"], ["p_miejsceur", "Miejsce urodzenia"],
  ["p_dowod", "Seria i numer dokumentu tożsamości"],
  ["a_ulica", "Adres zamieszkania — ulica"], ["a_nrdom", "Adres zamieszkania — nr domu"], ["a_kod", "Adres zamieszkania — kod pocztowy"], ["a_miejscowosc", "Adres zamieszkania — miejscowość"],
  ["p_email", "E-mail pracownika"], ["p_nfz", "Oddział NFZ"], ["p_us", "Urząd skarbowy"],
];
const DOKUMENTY: Record<string, string> = { tozsamosc: "Paszport / dowód osobisty", pobyt: "Dokument legalizujący pobyt", praca: "Dokument legalizujący pracę" };
// the category of an uploaded file: {cat} as the form stores it, else the folder in the path (<folder>/<cat>/<n>.<ext>)
function kategoria(d: Any): string {
  if (d && typeof d.cat === "string") return d.cat;
  const m = /^[^/]+\/([a-z]+)\/[^/]+$/.exec(String(d?.path ?? ""));
  return m ? m[1] : "";
}
const OTWARTE = ["nowe", "sprawdzone", "wyslane"];

// ---------------------------------------------------------------- the check
export function sprawdz(z: Zgl, k: Kontekst): Wynik {
  const p: Record<string, Any> = (z.payload && typeof z.payload === "object") ? z.payload as Any : {};
  const out: Problem[] = [];
  const dodaj = (kod: string, waga: Waga, pola: string[], tekst: string, blok?: string) =>
    out.push({ kod, waga, rodzaj: REGULY[kod]?.rodzaj ?? "dane", pola, blok: blok ?? blokPola(pola[0] ?? ""), tekst });
  const dzis = ZT.warszawa(k.teraz).data as string;
  const typ = str(p.u_typ), praca = typ === "praca", obc = cudzoziemiec(p.p_obywatelstwo);

  // ---- required fields
  for (const [f, l] of WYMAGANE) if (!str(p[f])) dodaj("brak_pola", "blad", [f], `Brak: ${l}.`);
  if (p.p_nopesel !== true && !str(p.p_pesel)) dodaj("brak_pola", "blad", ["p_pesel"], "Brak: PESEL (albo zaznaczenia „brak numeru PESEL”).");
  if (p.p_gotowka !== true && !str(p.p_konto)) dodaj("brak_pola", "blad", ["p_konto"], "Brak: numer konta (albo zaznaczenia „wypłata gotówką”).");
  if (p.m_same === false) for (const f of ["m_ulica", "m_nrdom", "m_kod", "m_miejscowosc"]) if (!str(p[f])) dodaj("brak_pola", "blad", [f], "Brak: adres zameldowania (inny niż zamieszkania) jest niepełny.");
  if (praca && !str(p.u_wymiar)) dodaj("brak_pola", "blad", ["u_wymiar"], "Brak: wymiar czasu pracy.");

  // ---- PESEL and date of birth
  const pesel = str(p.p_pesel).replace(/\s/g, "");
  if (p.p_nopesel !== true && pesel) {
    if (!peselOk(pesel)) dodaj("pesel_suma", "blad", ["p_pesel"], "PESEL ma błędną cyfrę kontrolną.");
    else if (isDate(p.p_dataur) && peselData(pesel) !== p.p_dataur) dodaj("pesel_data", "blad", ["p_pesel", "p_dataur"], "Data urodzenia nie zgadza się z PESEL.");
  }
  if (p.p_nopesel === true && polak(p.p_obywatelstwo)) dodaj("pesel_brak_polak", "blad", ["p_pesel", "p_nopesel"], "Obywatel Polski bez numeru PESEL — sprawdź.");
  if (str(p.p_dataur) && !isDate(p.p_dataur)) dodaj("data_format", "blad", ["p_dataur"], "Data urodzenia ma nieprawidłowy format.");

  // ---- formats
  const znip = cyfry(p.z_nip);
  if (str(p.z_nip) && !nipOk(znip)) dodaj("nip_firmy", "blad", ["z_nip"], "NIP firmy jest nieprawidłowy (10 cyfr, cyfra kontrolna).");
  if (str(p.p_nip) && !nipOk(cyfry(p.p_nip))) dodaj("nip_pracownika", "blad", ["p_nip"], "NIP pracownika jest nieprawidłowy.");
  if (str(p.z_email) && !emailOk(str(p.z_email))) dodaj("email_format", "blad", ["z_email"], "E-mail firmy jest nieprawidłowy.");
  if (str(p.p_email) && !emailOk(str(p.p_email))) dodaj("email_format", "blad", ["p_email"], "E-mail pracownika jest nieprawidłowy.");
  if (!emailOk(str(p.z_email)) && k.klient && k.klient.znany && k.klient.email === false) {
    dodaj("email_firmy_brak", "blad", ["z_email"], "Nie ma adresu e-mail firmy ani w zgłoszeniu, ani w bazie klientów — komplet nie miałby dokąd pójść.");
  }
  for (const f of ["a_kod", "z_kod"].concat(p.m_same === false ? ["m_kod"] : [])) {
    if (str(p[f]) && !/^\d{2}-\d{3}$/.test(str(p[f]))) dodaj("kod_pocztowy", "blad", [f], "Kod pocztowy nie jest w formacie 00-000.");
  }
  if (p.p_gotowka !== true && str(p.p_konto)) {
    const nrb = str(p.p_konto).replace(/\s/g, "").replace(/^PL/i, "");
    if (!/^\d{26}$/.test(nrb)) dodaj("konto", "blad", ["p_konto"], "Numer konta musi mieć 26 cyfr.");
    else if (!nrbOk(nrb)) dodaj("konto", "blad", ["p_konto"], "Numer konta ma błędną cyfrę kontrolną.");
  }
  if (str(p.p_telefon) && !telOk(str(p.p_telefon))) dodaj("telefon", "uwaga", ["p_telefon"], "Telefon w nieznanym formacie.");

  // ---- contract dates and duration
  const od = str(p.u_od), doo = str(p.u_do), bez = p.u_bezterminowo === true;
  if (od && !isDate(od)) dodaj("data_format", "blad", ["u_od"], "Data rozpoczęcia ma nieprawidłowy format.");
  if (doo && !isDate(doo)) dodaj("data_format", "blad", ["u_do"], "Data zakończenia ma nieprawidłowy format.");
  if (typ && !bez && !doo) dodaj("umowa_koniec_brak", "blad", ["u_do"], "Brak daty zakończenia umowy (albo zaznaczenia „bezterminowo”).");
  if (isDate(od) && isDate(doo) && !bez) {
    if (doo < od) dodaj("umowa_daty", "blad", ["u_do", "u_od"], "Data zakończenia jest wcześniejsza niż data rozpoczęcia.");
    else if (praca) {
      const mies = monthsBetween(od, doo);
      if (p.u_rodzaj === "probny" && mies > 3) dodaj("umowa_probny", "blad", ["u_do", "u_rodzaj"], "Okres próbny nie może przekraczać 3 miesięcy (art. 25 § 2 KP).");
      if (p.u_rodzaj === "okreslony" && mies > 33) dodaj("umowa_okreslony", "blad", ["u_do", "u_rodzaj"], "Umowa na czas określony nie może przekraczać 33 miesięcy (art. 25¹ § 1 KP).");
    }
    if (doo < dzis && doo >= od) dodaj("umowa_zakonczona", "blad", ["u_do"], "Data zakończenia umowy już minęła.");
  }

  // ---- ZUS registration deadline (zus-termin.js; once Kontrola marks it done, it no longer matters)
  if (isDate(od) && !p.k_zus) {
    const s = ZT.stan(od, k.teraz);
    if (s && s.stan === "po_terminie") dodaj("zus_po_terminie", "blad", ["u_od"], `Termin zgłoszenia do ZUS minął ${ZT.plData(s.termin)} (7 dni od rozpoczęcia).`);
    else if (s && s.stan === "krotki_termin") dodaj("zus_krotki", "uwaga", ["u_od"], `Termin zgłoszenia do ZUS: ${ZT.plData(s.termin)} — zostało mniej niż dzień pracy biura.`);
  }

  // ---- wage against the statutory minimum on the start date
  if (p.u_minimalna !== true) {
    const s = str(p.u_stawka);
    if (!s) dodaj("placa_brak", "blad", ["u_stawka"], "Brak wynagrodzenia (kwoty albo zaznaczenia „minimalne”).");
    else if (!/^\d[\d\s]*([.,]\d{1,2})?$/.test(s) || !(kwota(s) > 0)) dodaj("placa_format", "blad", ["u_stawka"], "Wynagrodzenie nie jest poprawną kwotą.");
    else {
      const st = stawkaNa(k.stawki, isDate(od) ? od : dzis), v = kwota(s);
      if (praca) {
        const min = Math.round(st.wage * (ETAT[str(p.u_wymiar)] || 1) * 100) / 100;
        if (v < min) dodaj("placa_minimum", "blad", ["u_stawka", "u_wymiar"], "Wynagrodzenie miesięczne jest niższe niż minimalne na dzień rozpoczęcia (dla tego wymiaru etatu).");
      } else if (typ === "zlecenie") {
        if (p.u_jedn === "mies") {
          const h = Number(str(p.u_godziny));
          if (h > 0) { if (v / h < st.hourly) dodaj("placa_minimum", "blad", ["u_stawka", "u_godziny"], "Stawka miesięczna podzielona przez liczbę godzin jest niższa niż minimalna stawka godzinowa."); }
          else dodaj("placa_niesprawdzalna", "uwaga", ["u_stawka", "u_godziny"], "Stawka miesięczna bez liczby godzin — nie da się sprawdzić minimalnej stawki godzinowej.");
        } else if (v < st.hourly) dodaj("placa_minimum", "blad", ["u_stawka"], "Stawka jest niższa niż minimalna stawka godzinowa na dzień rozpoczęcia.");
      }
    }
  }
  if (typ === "zlecenie" && p.u_godziny_zmienne !== true) {
    if (!str(p.u_godziny)) dodaj("godziny", "blad", ["u_godziny"], "Brak liczby godzin (albo zaznaczenia „godziny zmienne”).");
    else if (!/^\d{1,3}$/.test(str(p.u_godziny))) dodaj("godziny", "blad", ["u_godziny"], "Liczba godzin nie jest liczbą całkowitą.");
  }

  // ---- documents attached for the citizenship (the form's DOC_CATS: identity always; stay and work for a foreigner)
  if (Array.isArray(p.documents)) {
    const jest = new Set((p.documents as Any[]).map(kategoria));
    const potrzebne = ["tozsamosc"].concat(obc ? ["pobyt", "praca"] : []);
    for (const c of potrzebne) {
      if (jest.has(c)) continue;
      if (c === "praca" && (p.zamow_praca || p.praca_sami === true)) continue; // covered by an order / the client's own notice
      dodaj("dokument_brak", "blad", ["documents"], `Nie dołączono: ${DOKUMENTY[c]}.`, "dokumenty");
    }
    if (jest.size) dodaj("dokumenty_tresc", "reczne", ["documents"], "Zgodność danych ze skanami (nazwisko, numer i ważność dokumentów) sprawdza człowiek — tryb testowy nie czyta skanów.", "dokumenty");
  } else dodaj("dokumenty_lista", "reczne", ["documents"], "Zgłoszenie bez listy plików z formularza — dokumenty sprawdza człowiek.", "dokumenty");

  // ---- validity of the foreigner's documents against the contract (and the medical check of an employee)
  if (obc) {
    const dok: [string, string, string, boolean][] = [["p_karta_do", "p_karta_bezterm", "Karta pobytu", true], ["p_zezwolenie_do", "p_zezwolenie_bezterm", "Zezwolenie / wiza", true], ["p_paszport_do", "p_paszport_bezterm", "Paszport", false]];
    for (const [f, bt, l, twardy] of dok) {
      if (p[bt] === true || !str(p[f])) continue;
      if (!isDate(p[f])) { dodaj("data_format", "blad", [f], `${l}: nieprawidłowa data ważności.`); continue; }
      if (isDate(od) && p[f] < od) dodaj("waznosc_przed_startem", "blad", [f, "u_od"], `${l}: ważność kończy się przed dniem rozpoczęcia.`);
      else if (!bez && isDate(doo) && p[f] < doo) dodaj("waznosc_krotsza", twardy ? "blad" : "uwaga", [f, "u_do"], `${l}: ważny krócej niż umowa.`);
      else if (bez && twardy) dodaj("waznosc_bezterminowa", "uwaga", [f], `${l}: umowa bezterminowa, a dokument ma termin ważności.`);
    }
    const legal = ["p_karta_do", "p_zezwolenie_do"].some((f) => isDate(p[f])) || p.p_karta_bezterm === true || p.p_zezwolenie_bezterm === true;
    if (!legal || !(isDate(p.p_paszport_do) || p.p_paszport_bezterm === true)) {
      dodaj("waznosc_odczyt", "reczne", (legal ? [] : ["p_karta_do", "p_zezwolenie_do"]).concat(isDate(p.p_paszport_do) || p.p_paszport_bezterm === true ? [] : ["p_paszport_do"]), "Daty ważności dokumentów cudzoziemca nie są wpisane — odczytaj je ze skanów (Terminy).");
    }
  }
  if (praca && isDate(p.p_badania_do) && isDate(od) && p.p_badania_do < od) dodaj("badania_przed_startem", "uwaga", ["p_badania_do"], "Orzeczenie lekarskie traci ważność przed dniem rozpoczęcia.");

  // ---- legalisation of work (Dz.U. 2025 poz. 621; art. 5a ust. 1 — notification for Ukrainian citizens)
  const zam = p.zamow_praca && typeof p.zamow_praca === "object" ? str((p.zamow_praca as Any).k) : "";
  if (p.praca_sami === true && !ukraina(p.p_obywatelstwo)) dodaj("legalizacja_powiadomienie", "blad", ["praca_sami", "p_obywatelstwo"], "Powiadomienie urzędu pracy dotyczy obywateli Ukrainy — przy innym obywatelstwie potrzebny jest inny dokument.");
  if (p.zamow_praca) {
    if (!ZAMOWIENIA.includes(zam)) dodaj("legalizacja_nieznana", "blad", ["zamow_praca"], "Nierozpoznane zamówienie dokumentu legalizującego pracę.");
    else {
      if (zam === "powiadomienie" && !ukraina(p.p_obywatelstwo)) dodaj("legalizacja_powiadomienie", "blad", ["zamow_praca", "p_obywatelstwo"], "Zamówiono powiadomienie urzędu pracy, a obywatelstwo nie jest ukraińskie.");
      if (zam === "oswiadczenie" && !OSWIADCZENIE.test(normObyw(p.p_obywatelstwo))) dodaj("legalizacja_oswiadczenie", "uwaga", ["zamow_praca", "p_obywatelstwo"], "Oświadczenie o powierzeniu pracy dotyczy obywateli Armenii, Białorusi, Mołdawii i Ukrainy — sprawdź obywatelstwo.");
      dodaj("legalizacja_zamowienie", "info", ["zamow_praca"], "Dokument legalizujący pracę przygotuje biuro (zamówienie klienta).");
    }
  }
  if (p.praca_sami === true && ukraina(p.p_obywatelstwo)) dodaj("legalizacja_sami", "info", ["praca_sami"], "Klient sam złoży powiadomienie urzędu pracy w ciągu 7 dni od rozpoczęcia pracy.");

  // ---- the firm's own contract template for the position (klient-wzory.js dopasuj, as the komplet generator picks it)
  if (k.wzory && typ) {
    const wl = k.wzory.filter((w) => w.typ === typ && (w.rodzaj ?? "umowa") === "umowa");
    const aktywne = wl.filter((w) => w.status === "aktywny");
    if (wl.some((w) => w.status === "do_przygotowania")) dodaj("wzor_czeka", "uwaga", ["u_stanowisko"], "Firma przysłała wzór umowy, który czeka na przygotowanie w biurze.");
    if (!aktywne.length) dodaj("wzor_standardowy", "info", ["u_stanowisko"], "Firma nie ma własnego wzoru umowy tego rodzaju — użyty będzie wzór standardowy.");
    else {
      const w = KW.dopasuj(aktywne, str(p.u_stanowisko));
      if (!w) dodaj("wzor_brak", "blad", ["u_stanowisko"], "Firma ma własne wzory umów, ale żaden nie pasuje do stanowiska i nie ma domyślnego — wybierz wzór ręcznie.");
      else {
        dodaj("wzor_klienta", "info", ["u_stanowisko"], "Umowa będzie ze wzoru firmy.");
        if (KW.konfliktStawki(w.stawka, str(p.u_stawka), p.u_minimalna === true)) dodaj("wzor_stawka", "uwaga", ["u_stawka"], "Wzór firmy ma stałą stawkę inną niż w zgłoszeniu — w umowie zostanie stawka ze wzoru.");
      }
    }
  }

  // ---- the client: known, served, not blocked for debt
  if (nipOk(znip)) {
    if (k.klient && !k.klient.znany) dodaj("klient_nieznany", "blokada", ["z_nip"], "NIP firmy nie występuje w bazie klientów biura.");
    else if (k.klient && k.klient.status === "zakonczony") dodaj("klient_zakonczony", "blokada", ["z_nip"], "Obsługa tego klienta jest zakończona.");
    else if (k.klient && k.klient.status === "wstrzymany") dodaj("klient_wstrzymany", "blokada", ["z_nip"], "Obsługa tego klienta jest wstrzymana.");
    if (k.blokada === true) dodaj("klient_zadluzenie", "blokada", ["z_nip"], "Klient zablokowany w Windykacji — komplet nie może zostać wysłany.");
  }

  // ---- the client's two confirmations at the send button of the public form (since 2026-12-03)
  if (k.zrodlo === "formularz") {
    if (!str(p.potw_skany)) dodaj("potw_skany", "blad", ["potw_skany"], "W zgłoszeniu brak potwierdzenia, że klient odeśle podpisane skany.", "komplet");
    if (!str(p.potw_rodo)) dodaj("potw_rodo", "blad", ["potw_rodo"], "W zgłoszeniu brak oświadczenia klienta o przekazaniu danych pracownika (RODO).", "komplet");
  }

  // ---- duplicates: the same PESEL or identity document in another open submission
  const dowod = str(p.p_dowod).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const ten = (x: Inny) => x.id !== z.id && ((pesel.length === 11 && x.pesel === pesel) || (dowod.length >= 5 && x.dowod === dowod));
  const inne = (k.inne ?? []).filter(ten);
  if (inne.some((x) => OTWARTE.includes(String(x.status)))) dodaj("duplikat_otwarte", "blad", ["p_pesel", "p_dowod"], "Ta sama osoba (PESEL lub numer dokumentu) jest w innym otwartym zgłoszeniu.", "pracownik");
  else if (znip && inne.some((x) => x.status === "zatrudniony" && x.z_nip === znip)) dodaj("duplikat_zatrudniony", "uwaga", ["p_pesel", "p_dowod"], "Ta osoba jest już w rejestrze tej firmy — sprawdź, czy to nowa umowa.", "pracownik");

  // ---- family members to insure
  if (p.r_has === true) {
    const ps = [str(p.r_pesel)].concat(Array.isArray(p.r_dodatkowi) ? (p.r_dodatkowi as Any[]).map((m) => str(m?.pesel)) : []);
    if (ps.some((x) => x && !peselOk(x.replace(/\s/g, "")))) dodaj("rodzina_pesel", "blad", ["r_pesel"], "PESEL członka rodziny ma błędną cyfrę kontrolną.");
    if (!str(p.r_imienazwisko)) dodaj("brak_pola", "blad", ["r_imienazwisko"], "Brak: imię i nazwisko członka rodziny.");
  }

  const werdykt: Werdykt = out.some((x) => x.waga === "blokada") ? "blokada" : out.some((x) => x.waga === "blad") ? "do_sprawdzenia" : "gotowe";
  const kol: Record<Waga, number> = { blokada: 0, blad: 1, uwaga: 2, reczne: 3, info: 4 };
  out.sort((a, b) => kol[a.waga] - kol[b.waga]);
  return { werdykt, problemy: out, wersja: WERSJA_REGUL };
}

/** A short fingerprint of a result: a new row is stored only when it differs from the last one. */
export function odcisk(w: Wynik): string {
  return w.wersja + "|" + w.werdykt + "|" + w.problemy.map((x) => x.kod + ":" + x.waga + ":" + x.pola.join("+")).sort().join(",");
}

// ---------------------------------------------------------------- the comparison with what HR did
export type Zmiana = { id?: number; at: string; rodzaj: string; klucz: string; przed: unknown; po: unknown; kto: string };
export type WynikPorownania = "w_toku" | "zgodne" | "przeoczenie" | "falszywy_alarm" | "czesciowo" | "brak_oryginalu";
export type Porownanie = {
  wynik: WynikPorownania; werdykt_auto: Werdykt | null; akcja: "wyslane" | "zatrudniony" | null; akcja_at: string | null;
  poprawione: string[]; kosmetyczne: string[]; trafione: string[]; przeoczone: string[]; falszywe: string[];
  sprawdzone_at: string | null; komplet_at: string | null; wyslane_at: string | null; zatrudniony_at: string | null;
};
// the same text in another form (case, spaces, punctuation) — zatrudnienie_zmiany_statystyka's "kosmetyczne"
function kosmetyczna(a: unknown, b: unknown) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const n = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  return n(a) === n(b);
}
const pusta = (v: unknown) => v == null || v === "" || (Array.isArray(v) && !v.length) || (typeof v === "object" && !Array.isArray(v) && !Object.keys(v as object).length);

/** auto: the verdict on the original data (null = the original is unknown).
 *  zmiany: zatrudnienie_zmiany of the submission in order (values are only compared in memory, never kept).
 *  The decision point is the first send of the komplet (status 'wyslane'); without one, the move to 'zatrudniony'.
 *  "poprawione" = data keys a person changed before that point (empty -> filled counts, case-only edits do not).
 *  "trafione" = corrected keys (format-only fixes too) a "dane" problem pointed at; "przeoczone" = corrected keys no problem pointed at;
 *  "falszywe" = codes of "dane" problems (blad / blokada) whose fields nobody corrected. */
export function porownaj(auto: Wynik | null, zmiany: Zmiana[]): Porownanie {
  const lista = zmiany.slice().sort((a, b) => (a.id ?? 0) - (b.id ?? 0) || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const pierwszy = (st: string) => lista.find((x) => x.rodzaj === "status" && x.po === st)?.at ?? null;
  const sprawdzone_at = pierwszy("sprawdzone"), wyslane_at = pierwszy("wyslane"), zatrudniony_at = pierwszy("zatrudniony");
  const komplet_at = lista.find((x) => x.rodzaj === "obieg" && x.klucz === "komplet" && !pusta(x.po))?.at ?? null;
  const akcja = wyslane_at ? "wyslane" as const : zatrudniony_at ? "zatrudniony" as const : null;
  const akcja_at = wyslane_at ?? zatrudniony_at;
  const baza = { werdykt_auto: auto?.werdykt ?? null, akcja, akcja_at, sprawdzone_at, komplet_at, wyslane_at, zatrudniony_at };
  const granica = akcja ? lista.findIndex((x) => x.rodzaj === "status" && x.po === akcja) : lista.length;
  const przed = lista.slice(0, granica).filter((x) => x.rodzaj === "dane" && x.kto !== "system");
  const popr = new Set<string>(), kosm = new Set<string>();
  for (const x of przed) {
    if (pusta(x.przed) && pusta(x.po)) continue;
    if (kosmetyczna(x.przed, x.po)) kosm.add(x.klucz); else popr.add(x.klucz);
  }
  for (const k of popr) kosm.delete(k);
  const poprawione = [...popr].sort(), kosmetyczne = [...kosm].sort();
  if (!auto) return { wynik: "brak_oryginalu", ...baza, poprawione, kosmetyczne, trafione: [], przeoczone: [], falszywe: [] };
  const danePr = auto.problemy.filter((x) => x.rodzaj === "dane" && (x.waga === "blad" || x.waga === "blokada" || x.waga === "uwaga" || x.waga === "reczne"));
  const wskazane = new Set(danePr.flatMap((x) => x.pola));
  // a format fix of a flagged field ("00001" -> "00-001") is a hit even though only punctuation changed
  const trafione = [...new Set(poprawione.concat(kosmetyczne))].filter((k) => wskazane.has(k)).sort();
  const ruszone = new Set([...popr, ...kosm]);
  const przeoczone = poprawione.filter((k) => !wskazane.has(k));
  const falszywe = [...new Set(danePr.filter((x) => (x.waga === "blad" || x.waga === "blokada") && !x.pola.some((f) => ruszone.has(f))).map((x) => x.kod))].sort();
  if (!akcja) return { wynik: "w_toku", ...baza, poprawione, kosmetyczne, trafione, przeoczone, falszywe };
  const wynik: WynikPorownania = przeoczone.length && falszywe.length ? "czesciowo" : przeoczone.length ? "przeoczenie" : falszywe.length ? "falszywy_alarm" : "zgodne";
  return { wynik, ...baza, poprawione, kosmetyczne, trafione, przeoczone, falszywe };
}
