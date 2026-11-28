// Akta osobowe — how long a whole personnel file is kept and when it is destroyed or handed over. The rules, free of
// any I/O (tests: przechowanie_test.ts). Read in ELI on 2026-11-28:
//   art. 94 pkt 9b Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245): the employee documentation is kept for the time of the
//     employment and 10 years counted from the end of the calendar year in which the employment ended, unless a
//     separate act gives longer;
//   art. 94⁴: evidence in a proceeding — (1) the employer is a party: kept until its final end, not shorter than the
//     period of 9b; (2) the employer learned of a suit / proceeding: the period is extended by 12 months, then the former
//     employee is notified that the file can be collected within 30 days of receiving the notice, and destroyed if not;
//   art. 94⁵: re-employed by the same employer within the period — the same documentation goes on, the period counts from
//     the end of the year in which the employment that ended last ended;
//   art. 94⁶ pkt 2: the former employee may collect the documentation until the end of the calendar month following the
//     period; art. 94⁷: then the employer destroys it within 12 months (so that its content cannot be restored) and,
//     until it is destroyed, may hand it to the former employee;
//   art. 7 ust. 2–3 of the act of 10 January 2018 (Dz.U. 2018 poz. 357): employment that began before 1 January 2019 —
//     the period of the earlier rules (50 years); for employment begun after 31 December 1998 it is shortened, when the
//     raport informacyjny (ZUS RIA) was filed, to 10 years from the end of the year in which the report was filed;
//   art. 125a ust. 4, 4a, 4b of the act on pensions from FUS (t.j. Dz.U. 2026 poz. 1533): payroll records of employees and
//     of persons on a contract of mandate (art. 6 ust. 1 pkt 1 and 4 of the system act) — 10 years from the end of the
//     year in which they ended work with the payer when reported after 31 December 2018 or when the RIA was filed,
//     otherwise 50 years from the day they ended work. The portal applies the same scheme to part Z (zleceniobiorcy).
// The portal never destroys by itself: on the day it gives HR a task, a person destroys or hands over (index.ts).
import { digits, isDate } from "../akta/odczyt.ts";

export type Okres = "10" | "10_ria" | "50";
export const OKRESY: Okres[] = ["10", "10_ria", "50"];
export type Wstrzymanie = "strona" | "wiadomosc";
/** A row of akta_przechowanie: what HR decided for one person's file (all optional). */
export type Przech = {
  worker_id?: string; koniec?: string | null; okres?: Okres | null; ria_rok?: number | null;
  wstrzymanie?: Wstrzymanie | null; wstrzymanie_powod?: string | null; wstrzymanie_od?: string | null; postepowanie_koniec?: string | null;
  zawiadomiono?: string | null; wniosek_wydania?: string | null; stan?: "wydano" | "zniszczono" | null; protokol_id?: string | null; zadanie_at?: string | null;
};
/** A worker as the Rejestr has them (payload fields flattened); `koniec` = the end HR entered for that record. */
export type Osoba = { id: string; worker_name?: string | null; status?: string | null; u_od?: string | null; u_do?: string | null; u_bezterminowo?: unknown; u_typ?: string | null; p_pesel?: string | null; z_nip?: string | null; koniec?: string | null };
export type Stan = "w_trakcie" | "do_zniszczenia" | "wstrzymane" | "wydano" | "zniszczono";
export type Etap = "zatrudnienie" | "brak_daty" | "przechowywanie" | "odbior" | "zawiadomienie" | "do_zniszczenia" | "wstrzymane" | "wydano" | "zniszczono";
export type Wynik = {
  stan: Stan; etap: Etap; umowa: "praca" | "zlecenie";
  koniec: string | null; koniec_zrodlo: "kadry" | "rejestr" | "ponowne" | null; od: string | null;
  okres: Okres; potwierdz: boolean; okres_do: string | null; odbior_do: string | null; zniszczyc_od: string | null; zniszczyc_do: string | null;
  mozna_wydac: boolean; mozna_zniszczyc: boolean; blokada: string; uwagi: string[]; podstawa: string;
};
export const STAN_PL: Record<Stan, string> = { w_trakcie: "w trakcie", do_zniszczenia: "do zniszczenia", wstrzymane: "wstrzymane", wydano: "wydano", zniszczono: "zniszczono" };
export const PODSTAWA = {
  praca: "art. 94 pkt 9b i art. 94⁴–94⁷ Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245)",
  zlecenie: "art. 125a ust. 4–4b ustawy o emeryturach i rentach z Funduszu Ubezpieczeń Społecznych (t.j. Dz.U. 2026 poz. 1533)",
  przed2019: "art. 7 ust. 2–3 ustawy z dnia 10 stycznia 2018 r. (Dz.U. 2018 poz. 357)",
};

// ---------------------------------------------------------------- dates (UTC calendar days, "YYYY-MM-DD")
export const dataOk = (v: unknown): v is string => {
  if (!isDate(v)) return false;
  const t = Date.parse(v + "T00:00:00Z");
  return !isNaN(t) && v >= "1950-01-01" && v <= "2200-12-31" && new Date(t).toISOString().slice(0, 10) === v;
};
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const ymd = (d: string) => d.split("-").map(Number);
export const plusDni = (d: string, n: number) => iso(Date.parse(d + "T00:00:00Z") + n * 86400000);
/** The same day n years later (29 February -> 28 February). */
export function plusLat(d: string, n: number): string {
  const [y, m, dd] = ymd(d), ost = new Date(Date.UTC(y + n, m, 0)).getUTCDate();
  return iso(Date.UTC(y + n, m - 1, Math.min(dd, ost)));
}
/** The last day of the month that follows the month of `d` (art. 94⁶ pkt 2). */
export function koniecNastMiesiaca(d: string): string { const [y, m] = ymd(d); return iso(Date.UTC(y, m + 1, 0)); }
/** 12 months after `d` (the same day a year on; for an end of a month, the end of that month a year on). */
export function plus12Mies(d: string): string {
  const [y, m, dd] = ymd(d), ost = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return dd === ost ? iso(Date.UTC(y + 1, m, 0)) : plusLat(d, 1);
}
const koniecRoku = (rok: number) => `${rok}-12-31`;
const pl = (d: string | null) => d ? d.split("-").reverse().join(".") : "";

/** When the employment of one Rejestr record ended: the date HR entered, else for a person in the archive the end of the
 *  contract (not when it was for an indefinite time). null = still employed or no date. */
export function koniecZatrudnienia(o: Osoba): string | null {
  if (dataOk(o.koniec)) return o.koniec;
  if (o.status !== "archiwum" || o.u_bezterminowo === true || o.u_bezterminowo === "true") return null;
  return dataOk(o.u_do) ? o.u_do : null;
}
const zakonczone = (o: Osoba) => o.status === "archiwum" || dataOk(o.koniec);

/** The retention of one person's file. `inne`: the other Rejestr records (for re-employment by the same employer, the
 *  same PESEL and NIP); `dzis`: today in Warsaw. */
export function okresPrzechowania(w: Osoba, p: Przech | null | undefined, inne: Osoba[], dzis: string): Wynik {
  const umowa = w.u_typ === "zlecenie" ? "zlecenie" : "praca";
  const r: Wynik = {
    stan: "w_trakcie", etap: "zatrudnienie", umowa, koniec: null, koniec_zrodlo: null, od: null, okres: "10", potwierdz: false,
    okres_do: null, odbior_do: null, zniszczyc_od: null, zniszczyc_do: null, mozna_wydac: false, mozna_zniszczyc: false, blokada: "", uwagi: [], podstawa: PODSTAWA[umowa],
  };
  const q = p ?? {};
  if (q.stan === "zniszczono" || q.stan === "wydano") return { ...r, stan: q.stan, etap: q.stan, blokada: q.stan === "zniszczono" ? "Teczka została zniszczona." : "Teczka została wydana byłemu pracownikowi." };
  // the employer's other records of the same person (art. 94⁵): one documentation, counted from the last end
  const pesel = digits(w.p_pesel), nip = digits(w.z_nip);
  const grupa = pesel.length === 11 && nip.length === 10 ? inne.filter((x) => x.id !== w.id && digits(x.p_pesel) === pesel && digits(x.z_nip) === nip) : [];
  const ja: Osoba = { ...w, koniec: dataOk(q.koniec) ? q.koniec : w.koniec };
  r.od = [ja, ...grupa].map((x) => x.u_od).filter(dataOk).sort()[0] ?? null;
  if (!zakonczone(ja)) { r.uwagi.push("Trwa zatrudnienie — okres przechowywania liczy się od końca roku, w którym ustanie."); return r; }
  if (grupa.some((x) => !zakonczone(x))) {
    r.uwagi.push("Ta osoba znów pracuje u tego samego pracodawcy — dokumentację prowadzi się dalej, a okres liczy się od ustania ostatniego zatrudnienia (art. 94⁵ KP).");
    return r;
  }
  let koniec = koniecZatrudnienia(ja);
  r.koniec_zrodlo = dataOk(q.koniec) ? "kadry" : "rejestr";
  for (const g of grupa) { const k = koniecZatrudnienia(g); if (k && (!koniec || k > koniec)) { koniec = k; r.koniec_zrodlo = "ponowne"; } }
  if (!koniec) {
    r.etap = "brak_daty"; r.koniec_zrodlo = null;
    r.uwagi.push("W Rejestrze nie ma daty ustania zatrudnienia (umowa bez daty końca albo na czas nieokreślony) — wpisz ją, od niej liczy się okres.");
    return r;
  }
  r.koniec = koniec;
  if (r.koniec_zrodlo === "ponowne") r.uwagi.push("Liczone od ustania ostatniego zatrudnienia tej osoby u tego pracodawcy (art. 94⁵ § 2 KP).");
  // the period: 10 years for employment from 2019; before that HR says which (RIA filed: 10 from that year; else 50)
  const przed2019 = !r.od || r.od < "2019-01-01", przed1999 = !!r.od && r.od < "1999-01-01";
  let okres: Okres = q.okres && OKRESY.includes(q.okres) ? q.okres : przed2019 ? "50" : "10";
  if (okres === "10_ria" && (przed1999 || !(Number(q.ria_rok) >= 2019 && Number(q.ria_rok) <= 2100))) {
    r.uwagi.push(przed1999 ? "Zatrudnienie sprzed 1999 r. — raport informacyjny (RIA) go nie obejmuje: 50 lat." : "Brak roku złożenia raportu informacyjnego (RIA) — liczone 50 lat.");
    okres = "50";
  }
  r.okres = okres;
  if (przed2019 && !q.okres) {
    r.potwierdz = true;
    r.uwagi.push((r.od ? `Zatrudnienie od ${pl(r.od)}, sprzed 2019 r.` : "W Rejestrze nie ma daty rozpoczęcia zatrudnienia.") +
      " Potwierdź okres: 10 lat od końca roku złożenia raportu informacyjnego ZUS RIA, 10 lat od końca roku ustania (zatrudnienie od 2019 r.) albo 50 lat (" + PODSTAWA.przed2019 + "). Do potwierdzenia przyjęto 50 lat.");
  }
  let okresDo = okres === "50" ? plusLat(koniec, 50)
    : okres === "10_ria" ? koniecRoku(Math.max(Number(q.ria_rok), ymd(koniec)[0]) + 10)
    : koniecRoku(ymd(koniec)[0] + 10);
  // evidence in a proceeding (art. 94⁴)
  if (q.wstrzymanie === "strona") {
    if (!dataOk(q.postepowanie_koniec)) {
      r.okres_do = okresDo; r.stan = "wstrzymane"; r.etap = "wstrzymane";
      r.blokada = "Dokumentacja jest dowodem w postępowaniu, którego pracodawca jest stroną — przechowuje się ją do prawomocnego zakończenia postępowania (art. 94⁴ pkt 1 KP).";
      return r;
    }
    if (q.postepowanie_koniec! > okresDo) { okresDo = q.postepowanie_koniec!; r.uwagi.push(`Przedłużone do prawomocnego zakończenia postępowania ${pl(okresDo)} (art. 94⁴ pkt 1 KP).`); }
  }
  if (q.wstrzymanie === "wiadomosc") {
    okresDo = plus12Mies(okresDo);
    r.uwagi.push("Okres przedłużony o 12 miesięcy — pracodawca wie o powództwie lub postępowaniu (art. 94⁴ pkt 2 KP); po nim zawiadom byłego pracownika o możliwości odbioru w 30 dni.");
  }
  r.okres_do = okresDo;
  if (q.wstrzymanie === "wiadomosc") {
    const zaw = dataOk(q.zawiadomiono) && q.zawiadomiono! > okresDo ? q.zawiadomiono! : null;
    if (dataOk(q.zawiadomiono) && !zaw) r.uwagi.push(`Zawiadomienie (${pl(q.zawiadomiono!)}) doręczono przed końcem przedłużonego okresu ${pl(okresDo)} — zawiadamia się po jego upływie.`);
    r.odbior_do = zaw ? plusDni(zaw, 30) : null;
    r.zniszczyc_od = zaw ? plusDni(zaw, 31) : null;
  } else {
    r.odbior_do = koniecNastMiesiaca(okresDo);
    r.zniszczyc_od = plusDni(r.odbior_do, 1);
  }
  r.zniszczyc_do = r.odbior_do ? plus12Mies(r.odbior_do) : null;
  if (dzis <= okresDo) r.etap = "przechowywanie";
  else if (!r.zniszczyc_od) { r.etap = "zawiadomienie"; r.blokada = "Najpierw zawiadom byłego pracownika o możliwości odbioru dokumentacji w terminie 30 dni i wpisz datę doręczenia zawiadomienia (art. 94⁴ pkt 2 KP)."; }
  else if (dzis < r.zniszczyc_od) r.etap = "odbior";
  else { r.etap = "do_zniszczenia"; r.stan = "do_zniszczenia"; }
  r.mozna_wydac = r.etap === "odbior" || r.etap === "zawiadomienie" || r.etap === "do_zniszczenia";
  if (r.etap === "odbior") r.blokada = `Były pracownik może odebrać dokumentację do ${pl(r.odbior_do)} (art. 94⁶ pkt 2 KP) — zniszczyć można od ${pl(r.zniszczyc_od)}.`;
  else if (r.etap === "przechowywanie") r.blokada = `Okres przechowywania trwa do ${pl(okresDo)}.`;
  if (r.etap === "do_zniszczenia") {
    if (r.potwierdz) r.blokada = "Potwierdź okres przechowywania (zatrudnienie sprzed 2019 r.).";
    else if (dataOk(q.wniosek_wydania)) r.blokada = `Były pracownik prosił o wydanie dokumentacji (${pl(q.wniosek_wydania!)}) — wydaj ją zamiast niszczyć albo usuń wniosek.`;
    else if (!q?.okres) r.blokada = "Przed zniszczeniem potwierdź okres przechowywania (osoba z uprawnieniem do niszczenia sprawdza daty z Rejestru).";
    else r.mozna_zniszczyc = true;
    if (r.zniszczyc_do && dzis > r.zniszczyc_do) r.uwagi.push(`Termin zniszczenia minął ${pl(r.zniszczyc_do)} (art. 94⁷ § 1 KP) — zniszcz albo wydaj dokumentację niezwłocznie.`);
  }
  return r;
}

/** What HR may set (only the fields that came in). The fields that can shorten the period or lift a hold need the
 *  destruction key as well — `wazne` lists them for the caller. */
export function polaPrzechowania(b: Record<string, unknown>): { ok: true; pola: Przech & { wstrzymanie_powod?: string | null }; wazne: string[] } | { ok: false; error: string } {
  const pola: Record<string, unknown> = {}, wazne: string[] = [];
  const data = (k: string) => {
    if (!(k in b)) return true;
    if (b[k] != null && b[k] !== "" && !dataOk(b[k])) return false;
    pola[k] = b[k] || null; return true;
  };
  for (const k of ["koniec", "postepowanie_koniec", "zawiadomiono", "wniosek_wydania", "wstrzymanie_od"]) if (!data(k)) return { ok: false, error: "Nieprawidłowa data." };
  if ("okres" in b) { if (b.okres != null && b.okres !== "" && !OKRESY.includes(b.okres as Okres)) return { ok: false, error: "Nieznany okres przechowywania." }; pola.okres = b.okres || null; }
  if ("ria_rok" in b) {
    const n = b.ria_rok == null || b.ria_rok === "" ? null : Number(b.ria_rok);
    if (n !== null && !(Number.isInteger(n) && n >= 2019 && n <= 2100)) return { ok: false, error: "Rok złożenia raportu informacyjnego: 2019 lub później." };
    pola.ria_rok = n;
  }
  if (pola.okres === "10_ria" && !(Number(pola.ria_rok ?? b.ria_rok) >= 2019)) return { ok: false, error: "Wpisz rok złożenia raportu informacyjnego ZUS RIA." };
  if ("wstrzymanie" in b) { if (b.wstrzymanie != null && b.wstrzymanie !== "" && b.wstrzymanie !== "strona" && b.wstrzymanie !== "wiadomosc") return { ok: false, error: "Nieznany rodzaj wstrzymania." }; pola.wstrzymanie = b.wstrzymanie || null; }
  if ("wstrzymanie_powod" in b) {
    const s = String(b.wstrzymanie_powod ?? "").replace(/\s+/g, " ").trim();
    if (s.length > 300) return { ok: false, error: "Powód wstrzymania: najwyżej 300 znaków." };
    pola.wstrzymanie_powod = s || null;
  }
  if (pola.wstrzymanie && !pola.wstrzymanie_powod) return { ok: false, error: "Wpisz powód wstrzymania (np. sygnatura sprawy, sąd)." };
  // shortening or lifting: the end, the period, the end of the proceeding, the notice delivered, a hold or a request removed
  for (const k of ["koniec", "okres", "ria_rok", "postepowanie_koniec", "zawiadomiono"]) if (k in pola) wazne.push(k);
  if ("wstrzymanie" in pola && !pola.wstrzymanie) wazne.push("wstrzymanie");
  if ("wniosek_wydania" in pola && !pola.wniosek_wydania) wazne.push("wniosek_wydania");
  return { ok: true, pola: pola as Przech, wazne };
}

/** The surname a person types to confirm: the Rejestr's p_nazwisko, else the last word of the name. Compared without
 *  case and extra spaces (diacritics count: it is the person's name). */
export const nazwiskoOsoby = (w: { worker_name?: string | null; p_nazwisko?: string | null }) =>
  String(w.p_nazwisko || String(w.worker_name ?? "").trim().split(/\s+/).pop() || "").normalize("NFC").replace(/\s+/g, " ").trim();
export function zgodneNazwisko(wpisane: unknown, w: { worker_name?: string | null; p_nazwisko?: string | null }): boolean {
  const a = String(wpisane ?? "").normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("pl"), b = nazwiskoOsoby(w).toLocaleLowerCase("pl");
  return b.length >= 2 && a === b;
}

/** The HR task when a file is due (one per person and day; no content of the file — the part counts only). */
export function zadanieOkresu(workerId: string, osoba: string, firma: string, r: Wynik, dzis: string): { klucz: string; tytul: string; opis: string; link: string; termin: string } {
  const inicjaly = String(osoba ?? "").trim().split(/\s+/).filter(Boolean).map((s) => s[0].toLocaleUpperCase("pl") + ".").join(" ").slice(0, 12);
  const f = String(firma ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const zaw = r.etap === "zawiadomienie";
  const opis = (zaw
    ? `Okres przechowywania dokumentacji pracowniczej (przedłużony o 12 miesięcy, art. 94⁴ pkt 2 KP) minął ${pl(r.okres_do)}. Zawiadom byłego pracownika (papierowo lub elektronicznie) o możliwości odbioru dokumentacji w terminie 30 dni od otrzymania zawiadomienia i o jej zniszczeniu, jeżeli jej nie odbierze; datę doręczenia wpisz w portalu.`
    : `Okres przechowywania dokumentacji pracowniczej minął ${pl(r.okres_do)}, a termin na jej odbiór — ${pl(r.odbior_do)}. Dokumentację niszczy się w sposób uniemożliwiający odtworzenie treści do ${pl(r.zniszczyc_do)} albo, do czasu zniszczenia, wydaje byłemu pracownikowi (art. 94⁷ KP).`) +
    `\nPracownik: ${String(osoba ?? "").slice(0, 120)}${f ? " · " + f : ""}.\nW portalu: Akta osobowe → teczka tej osoby → „Okres przechowywania” → ${zaw ? "„Zawiadomiono”" : "„Zniszcz teczkę…” albo „Wydano…”"} (portal sam niczego nie usuwa). Zniszcz lub wydaj też akta papierowe.`;
  const termin = r.zniszczyc_do && r.zniszczyc_do > dzis ? (plusDni(dzis, 30) < r.zniszczyc_do ? plusDni(dzis, 30) : r.zniszczyc_do) : plusDni(dzis, 7);
  return {
    klucz: `akta_okres:${workerId}:${r.etap}:${r.zniszczyc_od ?? r.okres_do}`,
    tytul: zaw ? `Akta osobowe: zawiadom o odbiorze dokumentacji — ${inicjaly}${f ? " (" + f + ")" : ""}` : `Akta osobowe: teczka do zniszczenia lub wydania — ${inicjaly}${f ? " (" + f + ")" : ""}`,
    opis: opis.slice(0, 3900), link: `akta.html#teczki&w=${workerId}`, termin,
  };
}

export const SPOSOB = "trwałe usunięcie plików skanów z magazynu portalu i wierszy dokumentów z bazy (bez kopii w portalu, bez możliwości odtworzenia)";
/** The record kept after a file is destroyed or handed over: who, when, whose, the employment, how many documents of
 *  which parts, the legal basis. Never the documents' names or content. */
export function protokol(o: { rodzaj: "zniszczenie" | "wydanie"; kto: string; w: Osoba & { z_nazwa?: string | null }; r: Wynik; docs: { czesc?: string | null; status?: string | null; podczesc?: string | null }[]; podczesci: number; komu?: string | null; papier?: string | null; uwagi?: string | null }) {
  const czesci: Record<string, number> = {};
  let dokumentow = 0, plikow = 0;
  for (const d of o.docs) {
    plikow++;
    if (d.status === "zrodlo") continue;
    dokumentow++;
    const c = String(d.czesc ?? "-");
    czesci[c] = (czesci[c] ?? 0) + 1;
  }
  return {
    rodzaj: o.rodzaj, kto: o.kto, worker_id: o.w.id, osoba: String(o.w.worker_name ?? "").slice(0, 200), firma: o.w.z_nazwa ? String(o.w.z_nazwa).slice(0, 300) : null,
    nip: digits(o.w.z_nip).length === 10 ? digits(o.w.z_nip) : null, umowa: o.r.umowa,
    zatrudnienie_od: o.r.od, zatrudnienie_do: o.r.koniec, okres: o.r.okres, okres_do: o.r.okres_do,
    dokumentow, plikow, czesci, podczesci: o.podczesci,
    sposob: o.rodzaj === "zniszczenie" ? SPOSOB : "wydanie dokumentacji byłemu pracownikowi; kopie skanów usunięte z portalu",
    komu: o.komu ? String(o.komu).replace(/\s+/g, " ").trim().slice(0, 200) : null,
    papier: o.papier ? String(o.papier).replace(/\s+/g, " ").trim().slice(0, 300) : null,
    uwagi: o.uwagi ? String(o.uwagi).replace(/\s+/g, " ").trim().slice(0, 500) : null,
    podstawa: (o.rodzaj === "zniszczenie" ? "art. 94⁷ § 1" : "art. 94⁷ § 2") + " w zw. z art. 94 pkt 9b Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245)" +
      (o.r.umowa === "zlecenie" ? "; art. 125a ust. 4a ustawy o emeryturach i rentach z FUS (t.j. Dz.U. 2026 poz. 1533)" : "") +
      (o.r.okres !== "10" ? "; " + PODSTAWA.przed2019 : ""),
  };
}
