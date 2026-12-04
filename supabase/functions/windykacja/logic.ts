// windykacja: the rules of overdue invoices, the final payment demand and the suspension of service — no network, no
// database. index.ts reads the data, calls these and writes what they say; blokada.ts (the check other functions use)
// and the tests use the same functions.
//
// What is owed. The invoices come from wFirma: the panel copy windykacja_faktury (collected from the wFirma web panel,
// panel.ts maps a row to a Faktura) when it is fresh, else the table `invoices` (the portal's sync `faktury` and the
// office's invoice bot write it; only read here). An invoice is owed by the client whose NIP it carries (the column
// contractor_nip, else the NIP inside wfirma_data). Its open amount: nothing when it is paid (status or wFirma's
// paymentstate "paid") or a pro forma / offer; else what wFirma says is left (`remaining`), else the total less what
// was already paid (`alreadypaid` — a partial payment), else the total. "Overdue" is computed here from the due date
// and today's Warsaw date — never taken from the stored status, which is only as fresh as the last sync.
//
// Freshness. Each invoice row carries synced_at. Data older than SWIEZE_H hours is "stale": a demand or a block on it
// needs the person's explicit confirmation (they checked wFirma), and the automatic unblock never acts on it.
//
// The steps (owner, 2026-12-04): demand with a 7-day deadline -> the deadline passes unpaid -> a task "block?" for the
// client's caretaker -> a person blocks (never the portal by itself) -> wFirma shows every invoice of the block paid and
// nothing newly overdue -> the portal unblocks by itself. A person may unblock earlier with a reason (an instalment
// agreement). An administrator may make an exception for one kind of action, with a reason, for 1–30 days.

// deno-lint-ignore no-explicit-any
type Any = any;

export const SWIEZE_H = 24;
export const DNI_WEZWANIA = 7;
export const AKCJE_BLOKADY = ["komplet", "formularz", "rozsylka", "przypomnienia", "wszystkie"] as const;
export type AkcjaBlokady = typeof AKCJE_BLOKADY[number];
export const NAZWY_AKCJI: Record<AkcjaBlokady, string> = {
  komplet: "wysyłka kompletu dokumentów", formularz: "nowe zgłoszenia pracowników z formularza", rozsylka: "rozsyłki do klienta",
  przypomnienia: "przypomnienia o terminach dla klienta", wszystkie: "wszystkie wstrzymane działania",
};
export const BIURO_KSIEGOWOSC = "ksiegowosc@td-group.pl", BIURO_TELEFON = "61 600 68 28";
const NIE_DLUG = new Set(["proforma", "offer"]);
/** A row of the panel copy (panel.ts) whose payment state wFirma leaves undefined, or that a complete collection no
 *  longer saw: never owed, and never "paid" either (stanPozycji: brak_danych). */
const BEZ_STANU = new Set(["undefined", "nieznany"]);

export type Faktura = {
  wfirma_id: number | null; invoice_number: string | null; issue_date: string | null; due_date: string | null; amount: number | string | null;
  currency: string | null; status: string | null; paid_date?: string | null; wfirma_data?: unknown; synced_at: string | null; contractor_nip?: string | null;
};
/** An invoice as the demand, the block and the pages list it (amounts in grosze). */
export type Pozycja = { wfirma_id: number | null; numer: string; data: string | null; termin: string | null; kwota: number; razem: number; waluta: string };
export type Sprawa = {
  klient: string; status: "brak" | "wezwanie_wyslane" | "zablokowany"; wezwanie_at?: string | null; termin?: string | null; wezwanie_kwota?: number | string | null;
  wezwanie_faktury?: Pozycja[]; zablokowano_at?: string | null; zablokowal?: string | null; blokada_kwota?: number | string | null; blokada_faktury?: Pozycja[];
};
export type Wyjatek = { akcja: string; od: string; do_kiedy: string; cofnieto_at: string | null };

// ---------------------------------------------------------------- reading an invoice
export const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + "T00:00:00Z"));
/** wfirma_data is stored as a JSON string (the bot's format) or as an object. */
export function daneWf(f: { wfirma_data?: unknown }): Any {
  const v = f.wfirma_data;
  if (v && typeof v === "object") return v;
  if (typeof v === "string") { try { const o = JSON.parse(v); return o && typeof o === "object" ? o : {}; } catch { return {}; } }
  return {};
}
const cyfry = (v: unknown) => String(v ?? "").replace(/\D/g, "");
/** The client's NIP of an invoice, or null. */
export function nipFaktury(f: Faktura): string | null {
  const a = cyfry(f.contractor_nip);
  if (a.length === 10) return a;
  const b = cyfry(daneWf(f).contractor_nip);
  return b.length === 10 ? b : null;
}
/** Amount -> grosze (integer); null when it is not a number. "1 234,50" and "1234.5" both read. */
export function grosze(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const s = typeof v === "number" ? String(v) : String(v).replace(/\s/g, "").replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}
export function zaplacona(f: Faktura): boolean {
  const d = daneWf(f);
  return f.status === "paid" || d.paymentstate === "paid";
}
/** What is still to pay on the invoice, in grosze (0 = nothing). A negative total (a correction) stays negative while
 *  it is open: it lowers the client's debt. */
export function doZaplaty(f: Faktura): number {
  const d = daneWf(f), typ = String(d.type ?? "");
  if (zaplacona(f) || NIE_DLUG.has(typ) || NIE_DLUG.has(String(f.status ?? "")) || BEZ_STANU.has(String(f.status ?? ""))) return 0;
  const razem = grosze(f.amount) ?? 0, pozostalo = grosze(d.remaining), wplacono = grosze(d.alreadypaid);
  let x = pozostalo !== null ? pozostalo : wplacono !== null ? razem - wplacono : razem;
  if (razem >= 0) x = Math.max(0, Math.min(x, razem));
  else x = Math.min(0, Math.max(x, razem));
  return x;
}
/** Open and past its due date on `dzis` (Warsaw date). A day of grace is none: the day after the due date it is late. */
export const poTerminie = (f: Faktura, dzis: string) => doZaplaty(f) > 0 && isDate(f.due_date) && f.due_date! < dzis;
export function dniMiedzy(od: string, doD: string): number {
  return Math.round((Date.parse(doD + "T00:00:00Z") - Date.parse(od + "T00:00:00Z")) / 86400000);
}
export const swieza = (syncedAt: string | null | undefined, nowMs: number, h = SWIEZE_H) => !!syncedAt && !isNaN(Date.parse(syncedAt)) && nowMs - Date.parse(syncedAt) <= h * 3600000;
export function pozycja(f: Faktura): Pozycja {
  return { wfirma_id: f.wfirma_id ?? null, numer: String(f.invoice_number ?? "").slice(0, 60) || "(bez numeru)", data: isDate(f.issue_date) ? f.issue_date : null,
    termin: isDate(f.due_date) ? f.due_date : null, kwota: doZaplaty(f), razem: grosze(f.amount) ?? 0, waluta: waluta(f.currency) };
}
const waluta = (c: unknown) => /^[A-Z]{3}$/.test(String(c ?? "")) ? String(c) : "PLN";
/** Totals per currency, in grosze. */
export function sumy(p: { kwota: number; waluta: string }[]): Record<string, number> {
  const s: Record<string, number> = {};
  for (const x of p) s[x.waluta] = (s[x.waluta] ?? 0) + x.kwota;
  return s;
}

// ---------------------------------------------------------------- the overview
export type Wiersz = { klient: string; faktury: Pozycja[]; ile: number; sumy: Record<string, number>; pln: number; najstarszy: string | null; dni: number; swieze: boolean; synced: string | null };
/** Clients with overdue invoices on `dzis`: count, totals, the oldest due date, days late and whether all of their
 *  overdue rows are fresh; plus what could not be matched to a client (no NIP). */
export function zestawienie(faktury: Faktura[], dzis: string, nowMs: number) {
  const po = new Map<string, { f: Faktura[] }>();
  let bezNip = 0, bezNipGr = 0, ostatnia: string | null = null;
  for (const f of faktury) {
    if (f.synced_at && (!ostatnia || f.synced_at > ostatnia)) ostatnia = f.synced_at;
    // an open credit note (negative amount to settle) lowers the client's debt whatever its due date
    if (doZaplaty(f) < 0) { const n = nipFaktury(f); if (n) (po.get(n) ?? po.set(n, { f: [] }).get(n)!).f.push(f); continue; }
    if (!poTerminie(f, dzis)) continue;
    const nip = nipFaktury(f);
    if (!nip) { bezNip++; bezNipGr += waluta(f.currency) === "PLN" ? doZaplaty(f) : 0; continue; }
    (po.get(nip) ?? po.set(nip, { f: [] }).get(nip)!).f.push(f);
  }
  const klienci: Wiersz[] = [...po.entries()].map(([klient, { f }]) => {
    const p = f.map(pozycja).sort((a, b) => String(a.termin).localeCompare(String(b.termin)));
    const s = sumy(p), najstarszy = p.find((x) => x.kwota > 0)?.termin ?? null; // days late count from what is owed, not from a credit note
    const synced = f.map((x) => x.synced_at ?? "").sort()[0] || null;
    return { klient, faktury: p, ile: p.length, sumy: s, pln: s.PLN ?? 0, najstarszy, dni: najstarszy ? dniMiedzy(najstarszy, dzis) : 0, swieze: f.every((x) => swieza(x.synced_at, nowMs)), synced };
  }).filter((w) => Object.values(w.sumy).some((g) => g > 0)).sort((a, b) => b.dni - a.dni || b.pln - a.pln);
  return { klienci, bez_nip: { ile: bezNip, pln: bezNipGr }, ostatnia_sync: ostatnia, swieze: swieza(ostatnia, nowMs) };
}

// ---------------------------------------------------------------- the demand
/** The payment deadline of a demand sent on `dzis`: 7 days later; a Saturday, Sunday or public holiday moves it to
 *  the next working day (czyWolny from ksieg-terminy.js; without it only weekends are skipped). */
export function terminWezwania(dzis: string, czyWolny?: (d: string) => unknown): string {
  const plus = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const wolny = czyWolny ?? ((d: string) => { const t = new Date(d + "T00:00:00Z").getUTCDay(); return t === 0 || t === 6; });
  let d = plus(dzis, DNI_WEZWANIA);
  for (let i = 0; i < 14 && wolny(d); i++) d = plus(d, 1);
  return d;
}
export type Odmowa = { error: string; kod: string; status: number; [k: string]: unknown };
const odmowa = (status: number, kod: string, error: string, extra: Record<string, unknown> = {}): Odmowa => ({ status, kod, error, ...extra });

/** The stale-data guard: null when every row is fresh or the person confirmed; otherwise the refusal to show. */
export function straznikSwiezosci(f: Faktura[], nowMs: number, potwierdzone: boolean): Odmowa | null {
  if (potwierdzone || (f.length && f.every((x) => swieza(x.synced_at, nowMs)))) return null;
  const najstarsza = f.map((x) => x.synced_at ?? "").sort()[0] || null;
  return odmowa(409, "stare_dane", `Dane faktur z wFirma są nieaktualne (stan na ${dataCzas(najstarsza)}). Sprawdź zaległości w wFirma i potwierdź, że są aktualne.`, { synced: najstarsza });
}
/** May a demand go out now. */
export function mozeWezwac(s: Sprawa | null, poTerm: Faktura[], dzis: string, ponow: boolean): Odmowa | null {
  if (!poTerm.length) return odmowa(409, "brak_zaleglosci", "Ten klient nie ma faktur po terminie.");
  if (s?.status === "zablokowany") return odmowa(409, "zablokowany", "Obsługa tego klienta jest już wstrzymana.");
  if (s?.status === "wezwanie_wyslane" && s.termin && s.termin >= dzis && !ponow) {
    return odmowa(409, "wezwanie_w_toku", `Wezwanie już wysłano (${dataPl(String(s.wezwanie_at ?? "").slice(0, 10))}); termin zapłaty mija ${dataPl(s.termin)}. Wysłać ponownie z nowym terminem?`);
  }
  return null;
}
/** May the service be blocked now: after a demand whose deadline passed, with something still overdue. An
 *  administrator may block without a demand made in the portal (e.g. sent on paper), with a reason. */
export function mozeZablokowac(s: Sprawa | null, poTerm: Faktura[], dzis: string, o: { admin: boolean; bezWezwania: boolean; powod: string | null }): Odmowa | null {
  if (s?.status === "zablokowany") return odmowa(409, "zablokowany", "Obsługa tego klienta jest już wstrzymana.");
  if (!poTerm.length) return odmowa(409, "brak_zaleglosci", "Ten klient nie ma faktur po terminie — nie ma czego blokować.");
  const poWezwaniu = s?.status === "wezwanie_wyslane" && !!s.termin && s.termin < dzis;
  if (poWezwaniu) return null;
  if (o.bezWezwania && o.admin && o.powod) return null;
  if (o.bezWezwania && o.admin) return odmowa(400, "powod", "Podaj powód wstrzymania obsługi bez wezwania z portalu.");
  if (s?.status === "wezwanie_wyslane" && s.termin) return odmowa(409, "termin_trwa", `Termin z wezwania jeszcze trwa (do ${dataPl(s.termin)}). Obsługę można wstrzymać od następnego dnia.`);
  return odmowa(409, "brak_wezwania", "Najpierw wyślij wezwanie ostateczne do zapłaty — obsługę wstrzymuje się dopiero po upływie jego terminu.");
}
/** The deadline passed and something is still unpaid: time for the "block?" task. */
export function czasNaDecyzje(s: Sprawa, poTerm: Faktura[], dzis: string): boolean {
  return s.status === "wezwanie_wyslane" && !!s.termin && s.termin < dzis && poTerm.length > 0;
}

// ---------------------------------------------------------------- paid?
/** The listed invoices, each looked up in the current data (by wFirma id, else by number): paid, still open, or gone
 *  from the data (unknown — never counted as paid). */
export function stanPozycji(lista: Pozycja[], teraz: Faktura[]) {
  const poId = new Map<number, Faktura>(), poNr = new Map<string, Faktura>();
  for (const f of teraz) { if (f.wfirma_id != null) poId.set(Number(f.wfirma_id), f); if (f.invoice_number) poNr.set(String(f.invoice_number), f); }
  return lista.map((p) => {
    const f = (p.wfirma_id != null ? poId.get(Number(p.wfirma_id)) : undefined) ?? poNr.get(p.numer);
    return { p, f: f ?? null, stan: !f || BEZ_STANU.has(String(f.status ?? "")) ? "brak_danych" as const : doZaplaty(f) <= 0 ? "zaplacona" as const : "otwarta" as const };
  });
}
/** The automatic unblock: every invoice of the block is paid, nothing else of the client is overdue, and the data of
 *  all of them is fresh. `faktury` = every invoice row of the client plus the listed ones. */
export function odblokowanie(s: Sprawa, faktury: Faktura[], dzis: string, nowMs: number): { tak: boolean; powod: string } {
  if (s.status !== "zablokowany") return { tak: false, powod: "nie jest zablokowany" };
  const lista = s.blokada_faktury ?? [];
  if (!lista.length) return { tak: false, powod: "brak listy faktur blokady" };
  const st = stanPozycji(lista, faktury);
  const brak = st.filter((x) => x.stan === "brak_danych"), otwarte = st.filter((x) => x.stan === "otwarta");
  if (brak.length) return { tak: false, powod: "brak w danych: " + brak.map((x) => x.p.numer).join(", ") };
  if (otwarte.length) return { tak: false, powod: "nieopłacone: " + otwarte.map((x) => x.p.numer).join(", ") };
  const nowe = faktury.filter((f) => poTerminie(f, dzis));
  if (nowe.length) return { tak: false, powod: "nowe zaległości: " + nowe.map((f) => f.invoice_number).join(", ") };
  // a "yes" only on fresh rows: every invoice of the block was seen paid by a recent sync
  if (!st.every((x) => x.f && swieza(x.f.synced_at, nowMs))) return { tak: false, powod: "dane z wFirma nieaktualne" };
  return { tak: true, powod: "wszystkie faktury blokady opłacone" };
}
/** A pending demand settled: everything it listed is paid and nothing is overdue (fresh data only). */
export function wezwanieSplacone(s: Sprawa, faktury: Faktura[], dzis: string, nowMs: number): boolean {
  if (s.status !== "wezwanie_wyslane" || !(s.wezwanie_faktury ?? []).length) return false;
  const st = stanPozycji(s.wezwanie_faktury!, faktury);
  const wazne = [...st.map((x) => x.f).filter(Boolean) as Faktura[], ...faktury.filter((f) => poTerminie(f, dzis))];
  return wazne.length > 0 && wazne.every((f) => swieza(f.synced_at, nowMs)) && st.every((x) => x.stan === "zaplacona") && !faktury.some((f) => poTerminie(f, dzis));
}

// ---------------------------------------------------------------- does a block stop this action
/** Blocked for `akcja`: the client's case is "zablokowany" and no live exception covers the action. */
export function blokuje(s: Pick<Sprawa, "status"> | null | undefined, wyjatki: Wyjatek[], akcja: AkcjaBlokady, nowMs: number): boolean {
  if (!s || s.status !== "zablokowany") return false;
  return !wyjatki.some((w) => !w.cofnieto_at && (w.akcja === akcja || w.akcja === "wszystkie") && Date.parse(w.od) <= nowMs && Date.parse(w.do_kiedy) > nowMs);
}

// ---------------------------------------------------------------- texts
const MIES = (d: string) => d.slice(8, 10) + "." + d.slice(5, 7);
export const dataPl = (d: string | null | undefined) => isDate(d) ? `${d!.slice(8, 10)}.${d!.slice(5, 7)}.${d!.slice(0, 4)}` : "—";
export function dataCzas(iso: string | null | undefined): string {
  if (!iso || isNaN(Date.parse(iso))) return "brak danych";
  const p = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("day")}.${g("month")}.${g("year")} ${g("hour")}:${g("minute")}`;
}
/** 123456 -> "1 234,56 zł" (a normal space between thousands, so every mail client and Telegram shows it the same). */
export function zl(gr: number, wal = "PLN"): string {
  const neg = gr < 0, a = Math.abs(Math.round(gr)), cale = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return (neg ? "−" : "") + cale + "," + String(a % 100).padStart(2, "0") + " " + (wal === "PLN" ? "zł" : wal);
}
export const kwotaTekst = (s: Record<string, number>) => Object.entries(s).filter(([, g]) => g !== 0).sort(([a], [b]) => (a === "PLN" ? -1 : b === "PLN" ? 1 : a.localeCompare(b))).map(([w, g]) => zl(g, w)).join(" + ") || zl(0);
/** A name or number from the data, as it may stand in a message: one line, no control characters, short. */
export const czysc = (v: unknown, max = 120) => String(v ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const listaNumerow = (p: Pozycja[], max = 12) => p.slice(0, max).map((x) => czysc(x.numer, 60)).join(", ") + (p.length > max ? ` i ${p.length - max} innych` : "");
/** The banner on every page where the client appears. */
export const baner = (kwotaGr: number, od: string | null) => `Obsługa wstrzymana do spłaty zadłużenia: ${zl(kwotaGr)}${od ? ` (od ${MIES(String(od).slice(0, 10))})` : ""}`;

// the legal lines, read in the consolidated text (Dz. U. z 2023 r. poz. 1790, ELI DU/2013/403) on 2026-12-04;
// also in portal_wiedza (migration windykacja.sql)
export const POUCZENIE = "Zgodnie z art. 7 ust. 1 ustawy z dnia 8 marca 2013 r. o przeciwdziałaniu nadmiernym opóźnieniom w transakcjach handlowych (Dz. U. z 2023 r. poz. 1790) " +
  "od dnia wymagalności świadczenia pieniężnego do dnia zapłaty przysługują nam odsetki ustawowe za opóźnienie w transakcjach handlowych. " +
  "Na podstawie art. 10 ust. 1 tej ustawy przysługuje nam także rekompensata za koszty odzyskiwania należności w wysokości równowartości 40 euro " +
  "(gdy wartość świadczenia nie przekracza 5000 zł), 70 euro (gdy jest wyższa niż 5000 zł, ale niższa niż 50 000 zł) albo 100 euro (gdy jest równa lub wyższa od 50 000 zł).";

export type DaneWezwania = { firma: string; nip: string; pozycje: Pozycja[]; termin: string; dzis: string; pouczenie: boolean };
const linijka = (p: Pozycja) => `${czysc(p.numer, 60)} — wystawiona ${dataPl(p.data)}, termin płatności ${dataPl(p.termin)}, do zapłaty ${zl(p.kwota, p.waluta)}` +
  (p.kwota !== p.razem ? ` (z ${zl(p.razem, p.waluta)}; część wpłacona)` : "");
/** The demand: the plain text (also what the sent-mail registry keeps) and the facts the HTML lays out. */
export function trescWezwania(d: DaneWezwania): { subject: string; akapity: string[]; lista: string[]; razem: string; text: string } {
  const firma = czysc(d.firma, 200) || `NIP ${d.nip}`, razem = kwotaTekst(sumy(d.pozycje));
  const akapity = [
    `według naszych zapisów nie zostały opłacone faktury wystawione przez TD Consulting Group sp. z o.o. dla ${firma} (NIP ${d.nip}):`,
  ];
  const lista = d.pozycje.map(linijka);
  const dalej = [
    `Razem do zapłaty: ${razem}.`,
    `WZYWAMY OSTATECZNIE DO ZAPŁATY powyższej kwoty w terminie do dnia ${dataPl(d.termin)}. Wpłaty prosimy dokonać na rachunek bankowy wskazany na fakturze, podając w tytule przelewu numer faktury.`,
    `Jeżeli należność nie zostanie uregulowana w tym terminie, obsługa Państwa firmy przez nasze biuro zostanie wstrzymana do dnia spłaty całego zadłużenia.`,
    ...(d.pouczenie ? [POUCZENIE] : []),
    `Jeżeli płatność została już wykonana, prosimy o przesłanie potwierdzenia w odpowiedzi na tę wiadomość — wtedy prosimy uznać to wezwanie za nieaktualne.`,
  ];
  const text = ["Dzień dobry,", "", akapity[0], "", ...lista.map((l, i) => `${i + 1}. ${l}`), "", ...dalej.flatMap((a) => [a, ""]),
    "Z poważaniem", "Dział księgowości — TD Consulting Group", "", RODO_LINIA].join("\n");
  return { subject: `Wezwanie ostateczne do zapłaty — ${firma}`.replace(/[\r\n]+/g, " ").slice(0, 200), akapity: [...akapity, ...dalej], lista, razem, text };
}
// (the same line as _shared/mail_html.ts RODO_TEKST; index.ts checks they are equal — logic.ts imports nothing)
export const RODO_LINIA = "Informacja o przetwarzaniu danych osobowych (RODO): https://docgenerator.td-group.pl/rodo.html";

/** The client's Telegram messages: plain text (sent without parse_mode, so nothing in a name is markup). */
export function tgWezwanie(firma: string, p: Pozycja[], termin: string, mailDo: string | null): string {
  return [
    `Wezwanie ostateczne do zapłaty — ${czysc(firma)}`,
    "",
    `Nie otrzymaliśmy zapłaty za faktury: ${p.slice(0, 12).map((x) => `${czysc(x.numer, 60)} (${zl(x.kwota, x.waluta)}, termin ${dataPl(x.termin)})`).join("; ")}${p.length > 12 ? ` i ${p.length - 12} innych` : ""}.`,
    `Razem do zapłaty: ${kwotaTekst(sumy(p))}.`,
    "",
    `Prosimy o zapłatę do dnia ${dataPl(termin)} na rachunek wskazany na fakturze. Jeżeli należność nie zostanie uregulowana w tym terminie, obsługa Państwa firmy zostanie wstrzymana do spłaty całego zadłużenia.`,
    "",
    mailDo ? `Wezwanie wysłaliśmy też e-mailem na adres ${mailDo}. Jeżeli płatność została już wykonana, prosimy o przesłanie potwierdzenia w odpowiedzi na tamtą wiadomość.`
      : `Jeżeli płatność została już wykonana, prosimy o przesłanie potwierdzenia na adres ${BIURO_KSIEGOWOSC}.`,
    "",
    "TD Consulting Group",
  ].join("\n");
}
export function tgBlokada(firma: string, p: Pozycja[], kwotaGr: number): string {
  return [
    `Obsługa wstrzymana — ${czysc(firma)}`,
    "",
    `Zaległe faktury (${listaNumerow(p)}) nie zostały opłacone w terminie z wezwania, dlatego obsługa Państwa firmy przez TD Consulting Group została wstrzymana do dnia spłaty zadłużenia.`,
    "",
    `Kwota zadłużenia: ${zl(kwotaGr)}.`,
    "",
    `Po zaksięgowaniu wpłaty obsługa zostanie wznowiona — poinformujemy o tym tutaj. W sprawie płatności prosimy o kontakt: ${BIURO_KSIEGOWOSC}, tel. ${BIURO_TELEFON}.`,
  ].join("\n");
}
export const tgOdblokowanie = (firma: string) => `Obsługa wznowiona — ${czysc(firma)}\n\nObsługa Państwa firmy przez TD Consulting Group została wznowiona. Dziękujemy.`;

/** The office's own messages (the staff Telegram chat). */
export function zespolBlokada(o: { firma: string; nip: string; p: Pozycja[]; kwotaGr: number; kto: string; portal: string; wyjatek?: boolean }): string {
  return [
    `⛔ Obsługa wstrzymana: ${czysc(o.firma)} (NIP ${o.nip})`,
    `Zadłużenie: ${zl(o.kwotaGr)} — faktury: ${listaNumerow(o.p)}.`,
    "Do spłaty nie obsługujemy tej firmy: bez kompletów dokumentów, nowych zgłoszeń z formularza, rozsyłek i przypomnień. Wyjątek — tylko administrator, z powodem.",
    `Wstrzymał(a): ${czysc(o.kto)}`,
    `${o.portal}/windykacja.html`,
  ].join("\n");
}
export function zespolOdblokowanie(o: { firma: string; nip: string; auto: boolean; p: Pozycja[]; kto: string; powod: string | null }): string {
  return o.auto
    ? `✅ Obsługa przywrócona: ${czysc(o.firma)} (NIP ${o.nip}) — wFirma pokazuje opłacone wszystkie zaległe faktury (${listaNumerow(o.p)}).`
    : `✅ Obsługa przywrócona: ${czysc(o.firma)} (NIP ${o.nip}) — odblokował(a) ${czysc(o.kto)}. Powód: ${czysc(o.powod, 300)}`;
}
/** The portal tasks. */
export function zadanieDecyzji(o: { firma: string; nip: string; s: Sprawa; poTerm: Pozycja[]; synced: string | null; swieze: boolean }) {
  return {
    tytul: `Termin wezwania minął — zablokować obsługę ${czysc(o.firma, 150)}?`.slice(0, 200),
    opis: [
      `Wezwanie ostateczne do zapłaty wysłano ${dataPl(String(o.s.wezwanie_at ?? "").slice(0, 10))}; termin zapłaty minął ${dataPl(o.s.termin)}.`,
      `Nadal po terminie (${o.poTerm.length}): ${o.poTerm.slice(0, 20).map((p) => `${czysc(p.numer, 60)} — ${zl(p.kwota, p.waluta)}`).join("; ")}. Razem ${kwotaTekst(sumy(o.poTerm))}.`,
      `Dane faktur z wFirma: stan na ${dataCzas(o.synced)}${o.swieze ? "" : " — NIEAKTUALNE, sprawdź płatności w wFirma przed decyzją"}.`,
      `Decyzja: Księgowość → Windykacja → ${czysc(o.firma, 150)} → „Zablokuj obsługę” (z potwierdzeniem). Portal sam nie blokuje.`,
    ].join("\n\n").slice(0, 4000),
  };
}
export function zadanieBlokady(o: { firma: string; nip: string; p: Pozycja[]; kwotaGr: number; od: string }) {
  return {
    tytul: `Obsługa wstrzymana: ${czysc(o.firma, 150)} — do spłaty zadłużenia`.slice(0, 200),
    opis: [
      `Od ${dataPl(o.od)} nie obsługujemy firmy ${czysc(o.firma, 150)} (NIP ${o.nip}) do spłaty zadłużenia ${zl(o.kwotaGr)} (faktury: ${listaNumerow(o.p, 20)}).`,
      "Wstrzymane: wysyłka kompletów dokumentów, nowe zgłoszenia pracowników z formularza, rozsyłki do klienta i przypomnienia o terminach. Wyjątek może zrobić tylko administrator (z powodem).",
      "Obsługa wróci sama, gdy wFirma pokaże opłacone faktury — dostaniesz wtedy informację. Zamknij to zadanie po zapoznaniu się.",
    ].join("\n\n").slice(0, 4000),
  };
}
