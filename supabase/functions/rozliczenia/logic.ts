// rozliczenia: the rules of the monthly HR billing — no network, no database. index.ts reads the data, calls these
// and writes what they say; the tests (logic_test.ts) and the read-only check against the old Google Sheet use the
// same functions.
//
// What is billed, per client firm (the employer NIP of the worker card) and month:
//   obsluga        every worker card active at least one day of the month: start (u_od) on or before the last day
//                  and end (u_do; open-ended = none; an archived card without u_do ends on the day it was archived)
//                  on or after the first day. Full price whatever the number of days (owner's decision). A card
//                  still "nowe" (nobody checked it) is not a worker yet; a card without a start date cannot be
//                  placed in time and is reported instead of billed.
//   zatrudnienie   every card whose start date (u_od) falls in the month, once the office has taken the card
//                  (status other than "nowe") — also cards from the wFirma reconciliation and renewals (a new card
//                  or a new start date of the same person; owner, 2026-12-04). Key: card + start date, so the same
//                  start is never billed twice. A renewal is billed and only noted for information.
//   uop            a worker on an umowa o pracę (u_typ "praca"). UOP_TRYB says how (owner to confirm): "miesiecznie"
//                  = the monthly HR service of such a worker is billed at the UoP price (80) instead of obsluga (50)
//                  — what the sheet does (its "UoP" column counts the UoP workers of the month, its "Ilość
//                  pracowników" the others; checked against 11.2026); "przy_zatrudnieniu" = a one-off charge in the
//                  month of the start, on top of obsluga and zatrudnienie.
//   powiadomienie  when the office filed the job-office notification: k_pup (date) on the card, or a paid order
//                  (zamow_praca "powiadomienie") whose task is done — in the month of that date.
//   oswiadczenie,  a paid order of the public form (zamow_praca "oswiadczenie" / "zezwolenie_a") whose task
//   zezwolenie     (portal_zadania klucz "zamow_praca:<card>") is done — in the month it was done.
//   dodatkowe      never computed: staff add it by hand with a description (BHP, medical checks, …).
// Keys: "zatrudnienie:<card>:<start date>", other one-off services "<service>:<card>", a monthly one
// "obsluga|uop:<card>:<RRRR-MM>"; the key is
// unique in the table, so nothing is billed twice, even in another month.

// deno-lint-ignore no-explicit-any
type Any = any;

export const UOP_TRYB: "miesiecznie" | "przy_zatrudnieniu" = "miesiecznie";
export const USLUGI = ["obsluga", "zatrudnienie", "uop", "powiadomienie", "oswiadczenie", "zezwolenie", "dodatkowe"] as const;
export type Usluga = typeof USLUGI[number];
export const NAZWY: Record<Usluga, string> = {
  obsluga: "Obsługa kadrowa pracownika", zatrudnienie: "Zatrudnienie pracownika", uop: UOP_TRYB === "miesiecznie" ? "Obsługa kadrowa pracownika — umowa o pracę" : "Umowa o pracę — przygotowanie",
  powiadomienie: "Powiadomienie urzędu pracy (obywatel Ukrainy)", oswiadczenie: "Oświadczenie o powierzeniu pracy cudzoziemcowi",
  zezwolenie: "Zezwolenie na pracę (wniosek do wojewody)", dodatkowe: "Usługa dodatkowa",
};
export const JEDNOSTKI: Record<Usluga, string> = { obsluga: "os./mies.", zatrudnienie: "os.", uop: UOP_TRYB === "miesiecznie" ? "os./mies." : "os.", powiadomienie: "os.", oswiadczenie: "os.", zezwolenie: "os.", dodatkowe: "usł." };
const ZAMOW_USLUGA: Record<string, Usluga> = { powiadomienie: "powiadomienie", oswiadczenie: "oswiadczenie", zezwolenie_a: "zezwolenie" };

/** The key of a hiring: the card and its start date (a new start date of the same card is a new hiring). */
export const kluczZatrudnienia = (karta: string, od: string) => `zatrudnienie:${karta}:${od}`;
export const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + "T00:00:00Z"));
const dzien = (v: unknown) => (typeof v === "string" && isDate(v.slice(0, 10)) ? v.slice(0, 10) : null);
const cyfry = (v: unknown) => String(v ?? "").replace(/\D/g, "");

// ---------------------------------------------------------------- months
/** "RRRR-MM" -> { od: first day, do: last day, data: first day (the column value) }, or null when malformed. */
export function miesiac(m: unknown): { m: string; od: string; do: string } | null {
  if (typeof m !== "string" || !/^(20\d{2})-(0[1-9]|1[0-2])$/.test(m)) return null;
  const [r, mm] = m.split("-").map(Number);
  const ost = new Date(Date.UTC(r, mm, 0)).getUTCDate();
  return { m, od: `${m}-01`, do: `${m}-${String(ost).padStart(2, "0")}` };
}
export const wMiesiacu = (d: string | null, M: { od: string; do: string }) => !!d && d >= M.od && d <= M.do;

// ---------------------------------------------------------------- clients
/** The client of a worker card: the employer NIP, or "nazwa:<name>" when the card has none (as klienci_baza.id). */
export function klientKarty(p: Any): string | null {
  const n = cyfry(p?.z_nip);
  if (n.length === 10) return n;
  const nazwa = String(p?.z_nazwa ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  return nazwa ? "nazwa:" + nazwa.slice(0, 200) : null;
}
export const KLIENT = /^([0-9]{10}|nazwa:.{1,200})$/;

// ---------------------------------------------------------------- money: grosze, half away from zero
/** Amount (number or numeric string) -> grosze as an integer; NaN for anything else. */
export function grosze(v: unknown): number {
  const s = typeof v === "number" ? v.toFixed(6) : String(v ?? "").trim().replace(",", ".");
  const m = /^(-?)(\d{1,10})(?:\.(\d+))?$/.exec(s);
  if (!m) return NaN;
  const frac = (m[3] ?? "").padEnd(3, "0");
  const g = Number(m[2]) * 100 + Number(frac.slice(0, 2)) + (Number(frac[2]) >= 5 ? 1 : 0);
  return m[1] ? -g : g;
}
export const zl = (g: number) => (g / 100).toFixed(2);
// a*b/d with integers, rounded half away from zero
function mnoz(a: number, b: number, d = 100): number { const x = a * b; return x >= 0 ? Math.floor((x + d / 2) / d) : -Math.floor((-x + d / 2) / d); }
/** One line: netto = round(quantity × price), VAT = round(netto × rate) — the same as the generated columns. */
export function kwotyLinii(ilosc: unknown, cena: unknown, stawka: number) {
  const n = mnoz(grosze(ilosc), grosze(cena));
  const v = mnoz(n, stawka);
  return { netto: n, vat: v, brutto: n + v };
}
/** Totals of lines (grosze): the sum of the lines' own amounts, excluded lines left out. */
export function sumy(linie: { ilosc: unknown; cena_netto: unknown; vat_stawka: number; wylaczona?: boolean }[]) {
  let netto = 0, vat = 0;
  for (const l of linie) { if (l.wylaczona) continue; const k = kwotyLinii(l.ilosc, l.cena_netto, l.vat_stawka); netto += k.netto; vat += k.vat; }
  return { netto, vat, brutto: netto + vat };
}
/** The partner's share of netto (grosze), rounded like a line. */
export const udzialPartnera = (nettoGr: number, procent: number) => mnoz(nettoGr, grosze(procent), 10000);

// ---------------------------------------------------------------- price list
export type Cena = { usluga: string; klient: string | null; netto: number | string | null; vat_stawka: number; od: string; do: string | null };
/** The price of a service for a client on a day: the client's own price wins over the general one; null = none valid. */
export function cenaNa(cennik: Cena[], usluga: string, klient: string, dzien: string): Cena | null {
  const wazne = cennik.filter((c) => c.usluga === usluga && c.od <= dzien && (c.do === null || c.do >= dzien));
  return wazne.find((c) => c.klient === klient) ?? wazne.find((c) => c.klient === null) ?? null;
}

// ---------------------------------------------------------------- worker cards
export type Karta = { id: string; status: string; worker_name?: string | null; created_at?: string; payload: Any };
export type ZadanieZam = { klucz: string; status: string; done_at: string | null };
/** The period of a card: start, end (null = open), and why a date is missing or wrong. */
export function okres(k: Karta): { od: string | null; do: string | null; blad: string | null } {
  const p = k.payload ?? {};
  const od = isDate(p.u_od) ? p.u_od : null;
  let koniec: string | null = null;
  if (p.u_bezterminowo !== true && p.u_bezterminowo !== "true") koniec = isDate(p.u_do) ? p.u_do : k.status === "archiwum" ? dzien(p._archiwum?.at) : null;
  const blad = !od ? "brak_daty" : koniec && koniec < od ? "daty_odwrotne" : null;
  return { od, do: koniec, blad };
}
export const ukrainiec = (p: Any) => /^ukr/.test(String(p?.p_obywatelstwo ?? "").trim().toLowerCase());
export function osobaKarty(k: Karta): string {
  const p = k.payload ?? {};
  const z = `${p.p_imiona ?? ""} ${p.p_nazwisko ?? ""}`.replace(/\s+/g, " ").trim();
  return (z || String(k.worker_name ?? "").trim() || "—").slice(0, 200);
}

export type Wyliczona = {
  klient: string; usluga: Usluga; zgloszenie_id: string; osoba: string; ilosc: number; cena_netto: string; vat_stawka: number;
  klucz: string; zrodlo_ref: string; data_zdarzenia: string;
};
export type Flaga = { klient: string; rodzaj: string; zgloszenie_id?: string; osoba?: string; tekst: string };
export const FLAGI: Record<string, string> = {
  brak_daty: "Karta bez daty rozpoczęcia — nie wiadomo, czy osoba pracowała w tym miesiącu (nie policzono).",
  daty_odwrotne: "Data końca umowy jest wcześniejsza niż data początku (nie policzono).",
  nowe_zgloszenie: "Zgłoszenie jeszcze niesprawdzone przez kadry (nie policzono).",
  zamowienie_otwarte: "Zamówiony dokument legalizujący nie jest jeszcze oznaczony jako zrobiony (zadanie otwarte).",
  ua_bez_powiadomienia: "Obywatel Ukrainy zaczął pracę w tym miesiącu, a na karcie nie ma daty powiadomienia urzędu pracy (k_pup) ani zamówienia.",
  brak_obywatelstwa: "Osoba zaczęła pracę w tym miesiącu, a karta nie ma obywatelstwa ani daty powiadomienia urzędu pracy — sprawdź, czy biuro składało powiadomienie lub wniosek.",
  brak_ceny: "Brak ceny tej usługi w cenniku na ten dzień (nie policzono).",
  w_innym_miesiacu: "Ta usługa jest już rozliczona w innym miesiącu (nie policzono drugi raz).",
  ponowne_zatrudnienie: "Informacja: ta sama osoba miała wcześniej kartę w tej firmie (przedłużenie lub ponowne zatrudnienie) — pozycję policzono.",
  brak_zus: "Zatrudnienie w tym miesiącu bez odnotowanego zgłoszenia do ZUS (k_zus) — sprawdź zgłoszenie (pozycję policzono).",
  brak_nip: "Pracownik firmy bez NIP w Rejestrze — faktury nie da się wystawić, uzupełnij NIP firmy (pozycję policzono).",
  klient_bez_pozycji: "Firma ma w Rejestrze pracowników, ale w tym miesiącu nie wychodzi z nich żadna pozycja — sprawdź daty umów.",
  korekta: "Miesiąc jest już zatwierdzony, a dane w Rejestrze zmieniły się — liczby nie zostały zmienione; sprawdź i zdecyduj o korekcie.",
  zrodlo_zniknelo: "Pozycja zmieniona albo wyłączona ręcznie, a dane, z których powstała, już jej nie uzasadniają — sprawdź.",
};

/** Compute the automatic lines of one month for every client (or one). Pure: same input, same output. */
export function wylicz(o: { miesiac: string; karty: Karta[]; zadania: ZadanieZam[]; cennik: Cena[]; klient?: string | null; uop?: typeof UOP_TRYB }): { linie: Wyliczona[]; flagi: Flaga[] } {
  const uopMies = (o.uop ?? UOP_TRYB) === "miesiecznie";
  const M = miesiac(o.miesiac);
  if (!M) throw new Error("miesiąc");
  const linie: Wyliczona[] = [], flagi: Flaga[] = [];
  const zad = new Map(o.zadania.map((z) => [z.klucz, z]));
  // earlier cards of the same person at the same firm (by PESEL, otherwise by name)
  const kto = (k: Karta) => { const p = k.payload ?? {}; const pesel = cyfry(p.p_pesel); return pesel.length === 11 ? "p:" + pesel : "n:" + osobaKarty(k).toLowerCase(); };
  const poOsobie = new Map<string, Karta[]>();
  for (const k of o.karty) { const kl = klientKarty(k.payload); if (!kl) continue; const x = kl + "|" + kto(k); (poOsobie.get(x) ?? poOsobie.set(x, []).get(x)!).push(k); }

  for (const k of o.karty) {
    const p = k.payload ?? {}, klient = klientKarty(p);
    if (!klient || (o.klient && klient !== o.klient)) continue;
    const osoba = osobaKarty(k), t = okres(k);
    const flaga = (rodzaj: string, extra = "") => flagi.push({ klient, rodzaj, zgloszenie_id: k.id, osoba, tekst: FLAGI[rodzaj] + extra });
    const dodaj = (usluga: Usluga, data: string, klucz: string, ref: string) => {
      const c = cenaNa(o.cennik, usluga, klient, data);
      if (!c || c.netto === null || c.netto === undefined) { flaga("brak_ceny", ` (${NAZWY[usluga]}, ${data})`); return; }
      linie.push({ klient, usluga, zgloszenie_id: k.id, osoba, ilosc: 1, cena_netto: zl(grosze(c.netto)), vat_stawka: c.vat_stawka, klucz, zrodlo_ref: ref, data_zdarzenia: data });
    };
    if (k.status === "nowe") { if (t.od && t.od <= M.do) flaga("nowe_zgloszenie"); continue; }
    if (t.blad) { if (t.blad === "brak_daty" ? k.status !== "archiwum" : t.od! <= M.do) flaga(t.blad); }
    else {
      // obsługa: at least one day of the month
      if (t.od! <= M.do && (t.do === null || t.do >= M.od)) {
        const u: Usluga = uopMies && p.u_typ === "praca" ? "uop" : "obsluga";
        if (klient.startsWith("nazwa:")) flaga("brak_nip");
        dodaj(u, t.od! > M.od ? t.od! : M.od, `${u}:${k.id}:${M.m}`, `karta ${t.od}–${t.do ?? "bezterminowo"}`);
      }
      // zatrudnienie (+ umowa o pracę) in the month of the start
      if (wMiesiacu(t.od, M)) {
        dodaj("zatrudnienie", t.od!, kluczZatrudnienia(k.id, t.od!), `początek pracy ${t.od}`);
        if (!uopMies && p.u_typ === "praca") dodaj("uop", t.od!, `uop:${k.id}:${t.od}`, `umowa o pracę od ${t.od}`);
        const wczesniej = (poOsobie.get(klient + "|" + kto(k)) ?? []).some((x) => x.id !== k.id && isDate(x.payload?.u_od) && x.payload.u_od < t.od!);
        if (wczesniej) flaga("ponowne_zatrudnienie");
        if (!isDate(p.k_zus)) flaga("brak_zus");
        const zam = typeof p.zamow_praca?.k === "string" ? p.zamow_praca.k : "";
        if (!isDate(p.k_pup) && !zam && p.praca_sami !== true) {
          if (ukrainiec(p)) flaga("ua_bez_powiadomienia");
          else if (!String(p.p_obywatelstwo ?? "").trim()) flaga("brak_obywatelstwa");
        }
      }
    }
    // legalisation documents prepared by the office (independent of the contract dates)
    const zamK = typeof p.zamow_praca?.k === "string" && Object.hasOwn(ZAMOW_USLUGA, p.zamow_praca.k) ? p.zamow_praca.k : "";
    const zadanie = zad.get(`zamow_praca:${k.id}`);
    const zrobione = zadanie && zadanie.status === "zrobione" ? dzien(zadanie.done_at) : null;
    if (isDate(p.k_pup) && p.praca_sami !== true) {
      if (wMiesiacu(p.k_pup, M)) dodaj("powiadomienie", p.k_pup, `powiadomienie:${k.id}`, `powiadomienie złożone ${p.k_pup}`);
    } else if (zamK === "powiadomienie" && wMiesiacu(zrobione, M)) dodaj("powiadomienie", zrobione!, `powiadomienie:${k.id}`, `zamówienie wykonane ${zrobione}`);
    if (zamK === "oswiadczenie" || zamK === "zezwolenie_a") {
      if (wMiesiacu(zrobione, M)) dodaj(ZAMOW_USLUGA[zamK], zrobione!, `${ZAMOW_USLUGA[zamK]}:${k.id}`, `zamówienie wykonane ${zrobione}`);
    }
    if (zamK && !zrobione && dzien(k.created_at) !== null && dzien(k.created_at)! <= M.do) flaga("zamowienie_otwarte", ` (${NAZWY[ZAMOW_USLUGA[zamK]]})`);
  }
  // firms with workers in the Rejestr from whom nothing comes this month
  const zLiniami = new Set(linie.map((l) => l.klient)), zKartami = new Set<string>();
  for (const k of o.karty) { const kl = klientKarty(k.payload); if (kl && k.status !== "archiwum" && k.status !== "nowe" && (!o.klient || kl === o.klient)) zKartami.add(kl); }
  for (const kl of zKartami) if (!zLiniami.has(kl)) flagi.push({ klient: kl, rodzaj: "klient_bez_pozycji", tekst: FLAGI.klient_bez_pozycji });
  return { linie, flagi };
}

// ---------------------------------------------------------------- which months follow the data
/** "RRRR-MM" of a day, and the month before / after. */
export const mOf = (d: string) => d.slice(0, 7);
export function mPlus(m: string, n: number): string {
  const [r, mm] = m.split("-").map(Number), x = r * 12 + (mm - 1) + n;
  return `${Math.floor(x / 12)}-${String((x % 12) + 1).padStart(2, "0")}`;
}
/** The months kept in sync with the data automatically: the previous and the current month (the previous one is
 *  billed in the first days of the current), never before the go-live month, plus older draft months that exist. */
export function oknoSynchronizacji(dzis: string, start: string, szkice: string[] = []): string[] {
  const biez = mOf(dzis), out = new Set<string>();
  for (const m of [mPlus(biez, -1), biez]) if (m >= start) out.add(m);
  for (const m of szkice) if (m >= start && m <= biez) out.add(m);
  return [...out].sort();
}
/** The first working day of a month (Mon–Fri, not a public holiday); czyWolny is KsiegTerminy.czyWolny. */
export function pierwszyRoboczy(m: string, czyWolny: (d: string) => string): string {
  let d = m + "-01";
  for (let i = 0; i < 10 && czyWolny(d); i++) d = `${m}-${String(Number(d.slice(8)) + 1).padStart(2, "0")}`;
  return d;
}
/** For an approved or invoiced month: what a recomputation would change, without changing it (null = nothing). */
export function korekta(o: { miesiac: string; klient: string; wyliczone: Wyliczona[]; istniejace: Istniejaca[] }): { dodac: number; usunac: number; zmienic: number } | null {
  const s = synchronizuj({ miesiac: o.miesiac, klient: o.klient, wyliczone: o.wyliczone.filter((w) => w.klient === o.klient), istniejace: o.istniejace, statusy: {} });
  const r = { dodac: s.dodaj.length, usunac: s.usun.length, zmienic: s.zmien.length };
  return r.dodac || r.usunac || r.zmienic ? r : null;
}

/** The text of a task: each client with its checks counted, one line per client. */
export function opisFlag(flagi: Flaga[], nazwy: Map<string, string>): string {
  const po = new Map<string, Map<string, number>>();
  for (const f of flagi) { const x = po.get(f.klient) ?? po.set(f.klient, new Map()).get(f.klient)!; x.set(f.rodzaj, (x.get(f.rodzaj) ?? 0) + 1); }
  const KROTKO: Record<string, string> = { brak_daty: "bez daty początku", daty_odwrotne: "daty odwrócone", nowe_zgloszenie: "niesprawdzone zgłoszenia", zamowienie_otwarte: "zamówienia bez oznaczenia wykonania",
    ua_bez_powiadomienia: "obywatele Ukrainy bez powiadomienia", brak_obywatelstwa: "bez obywatelstwa", brak_ceny: "brak ceny", w_innym_miesiacu: "rozliczone w innym miesiącu",
    ponowne_zatrudnienie: "możliwe przedłużenia", brak_zus: "zatrudnienia bez zgłoszenia ZUS", brak_nip: "pracownicy firmy bez NIP", klient_bez_pozycji: "pracownicy w Rejestrze, brak pozycji",
    korekta: "zmiany po zatwierdzeniu", zrodlo_zniknelo: "pozycje bez źródła" };
  return [...po.entries()].map(([k, x]) => `• ${nazwy.get(k) ?? k.replace(/^nazwa:/, "")}: ` + [...x.entries()].map(([r, n]) => `${KROTKO[r] ?? r} ${n}`).join(", ")).sort((a, b) => a.localeCompare(b, "pl")).join("\n");
}
// ---------------------------------------------------------------- recomputation
export type Istniejaca = {
  id: string; klient: string; miesiac: string; usluga: string; klucz: string; zrodlo: "auto" | "reczna";
  cena_netto: string | number; vat_stawka: number; osoba: string | null; zmieniona_powod: string | null; wylaczona: boolean;
};
/** What a recomputation of month `m` does, given the computed lines, the lines that exist (those of the month and
 *  any line holding one of the computed keys) and the status of each client's month. Only draft months change:
 *  new keys are added, untouched auto lines whose source is gone are removed, untouched auto lines get the current
 *  price and name; lines staff adjusted or excluded are left alone (and reported when their source is gone). */
export function synchronizuj(o: { miesiac: string; wyliczone: Wyliczona[]; istniejace: Istniejaca[]; statusy: Record<string, string>; klient?: string | null }) {
  const data = o.miesiac + "-01";
  const otwarty = (k: string) => (o.statusy[k] ?? "draft") === "draft";
  const poKluczu = new Map(o.istniejace.map((l) => [l.klucz, l]));
  const wyliczoneKlucze = new Set(o.wyliczone.map((w) => w.klucz));
  const dodaj: Wyliczona[] = [], zmien: { id: string; cena_netto: string; vat_stawka: number; osoba: string }[] = [], usun: string[] = [];
  const flagi: Flaga[] = [], zamkniete = new Set<string>();
  for (const w of o.wyliczone) {
    const jest = poKluczu.get(w.klucz);
    if (jest && jest.miesiac !== data) { flagi.push({ klient: w.klient, rodzaj: "w_innym_miesiacu", zgloszenie_id: w.zgloszenie_id, osoba: w.osoba, tekst: FLAGI.w_innym_miesiacu + ` (${NAZWY[w.usluga]}: ${jest.miesiac.slice(5, 7)}.${jest.miesiac.slice(0, 4)})` }); continue; }
    if (!otwarty(w.klient)) { zamkniete.add(w.klient); continue; }
    if (!jest) { dodaj.push(w); continue; }
    if (jest.zrodlo === "auto" && !jest.zmieniona_powod && !jest.wylaczona &&
      (grosze(jest.cena_netto) !== grosze(w.cena_netto) || jest.vat_stawka !== w.vat_stawka || jest.osoba !== w.osoba)) {
      zmien.push({ id: jest.id, cena_netto: w.cena_netto, vat_stawka: w.vat_stawka, osoba: w.osoba });
    }
  }
  for (const l of o.istniejace) {
    if (l.miesiac !== data || l.zrodlo !== "auto" || wyliczoneKlucze.has(l.klucz)) continue;
    if (o.klient && l.klient !== o.klient) continue;
    if (!otwarty(l.klient)) { zamkniete.add(l.klient); continue; }
    if (l.zmieniona_powod || l.wylaczona) flagi.push({ klient: l.klient, rodzaj: "zrodlo_zniknelo", osoba: l.osoba ?? undefined, tekst: FLAGI.zrodlo_zniknelo });
    else usun.push(l.id);
  }
  return { dodaj, zmien, usun, flagi, zamkniete: [...zamkniete].sort() };
}

// ---------------------------------------------------------------- input of the staff actions
export const tekstPowod = (v: unknown, min = 3, max = 500) => { const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : ""; return s.length >= min ? s.slice(0, max) : null; };
/** A quantity: > 0, at most 2 decimals, at most 9999. */
export function czytajIlosc(v: unknown): string | null {
  const g = grosze(v);
  return Number.isFinite(g) && g > 0 && g <= 999900 ? zl(g) : null;
}
/** A netto price: >= 0, at most 2 decimals, at most 1 000 000. */
export function czytajCene(v: unknown): string | null {
  const s = typeof v === "number" ? String(v) : String(v ?? "").trim().replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  const g = grosze(s);
  return g >= 0 && g <= 100000000 ? zl(g) : null;
}

// ---------------------------------------------------------------- wFirma
/** The draft invoice (wFirma "Faktura robocza VAT", type normal_draft — nothing is numbered, booked, mailed or
 *  sent to KSeF until a person issues it in wFirma). Lines are grouped by service, price and VAT rate. */
// payment term on the draft invoice, in days from the issue date (owner, 2026-12-04)
export const TERMIN_PLATNOSCI_DNI = 7;
const plusDni = (iso: string, n: number) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export function fakturaWfirma(o: { miesiac: string; kontrahentId: string; linie: { usluga: string; ilosc: unknown; cena_netto: unknown; vat_stawka: number; opis?: string | null; wylaczona?: boolean }[]; dzis: string; idZewn: string; uwagi?: string | null }) {
  const M = miesiac(o.miesiac);
  if (!M) throw new Error("miesiąc");
  const okresTxt = `${M.m.slice(5, 7)}.${M.m.slice(0, 4)}`;
  const grupy = new Map<string, { name: string; unit: string; setne: number; price: string; vat: string }>();
  for (const l of o.linie) {
    if (l.wylaczona) continue;
    const u = (USLUGI as readonly string[]).includes(l.usluga) ? l.usluga as Usluga : "dodatkowe";
    const name = (u === "dodatkowe" && l.opis ? String(l.opis) : NAZWY[u]) + ` — ${okresTxt}`;
    const price = zl(grosze(l.cena_netto)), key = `${name}|${price}|${l.vat_stawka}`;
    const g = grupy.get(key) ?? grupy.set(key, { name: name.slice(0, 250), unit: JEDNOSTKI[u], setne: 0, price, vat: String(l.vat_stawka) }).get(key)!;
    g.setne += grosze(l.ilosc); // the quantity in hundredths
  }
  const contents: Record<string, unknown> = {};
  [...grupy.values()].forEach((g, i) => { contents[String(i)] = { invoicecontent: { name: g.name, unit: g.unit, count: zl(g.setne), price: g.price, vat: g.vat } }; });
  return {
    invoices: { "0": { invoice: {
      type: "normal_draft", auto_send: 0, price_type: "netto", paymentmethod: "transfer",
      date: o.dzis, paymentdate: plusDni(o.dzis, TERMIN_PLATNOSCI_DNI), disposaldate: M.do, disposaldate_format: "month",
      description: [`Usługi kadrowe za ${okresTxt}.`, o.uwagi ?? ""].filter(Boolean).join(" ").slice(0, 500),
      id_external: o.idZewn, contractor: { id: o.kontrahentId }, invoicecontents: contents,
    } } },
  };
}
