// windykacja: the office's sales invoices collected from the wFirma web panel (table windykacja_faktury; the collector
// and the loader are in tools/wfirma-faktury). No network, no database: index.ts reads, calls these and writes.
//
// A row of the panel becomes the same Faktura the rules in logic.ts read from `invoices`, so every rule (overdue,
// open amount, freshness, the automatic unblock) works on either source. Which source is used: wybierzZrodlo().
//
// A load (action import_panel) is planned here: upsert what was seen, mark as "nieznany" what a COMPLETE collection
// did not see (never paid; deleted only by retention), drop old rows (retention below), count the state after the load and the
// differences since the previous one (for the "Kontrola faktur" box). Numbers of invoices only — no buyer names in the
// counts or the differences.

import { dniMiedzy, doZaplaty, type Faktura, grosze, isDate, poTerminie, swieza } from "./logic.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

export const BIURO_WFIRMA = "767942";          // TD CONSULTING GROUP in wFirma: the only firm whose invoices load
export const RETENCJA_MIES = 24;               // paid invoices issued earlier than this are not kept
export const RETENCJA_SPOKOJ_DNI = 90;         // …and only after 90 days without a change
export const RETENCJA_NIEZNANE_MIES = 24;      // a row gone from wFirma ("nieznany") is deleted 24 months after brak_od
// Unpaid or without a payment state: deleted when the due date (the issue date when there is none) is more than 6 years
// ago. Art. 118 KC: 6 years in general, 3 years for claims of a business (end of the calendar year) — 6 years is the
// safety margin, after which the office cannot claim the debt anyway.
export const RETENCJA_NIEOPLACONE_LAT = 6;
export const STARE_DNI_ROBOCZE = 2;            // the newest complete collection older than this: a task for a person
export const STANY = ["paid", "unpaid", "undefined"] as const;
export type StanWf = typeof STANY[number];

export type WierszPanelu = {
  numer: string; wfirma_id: number | null; ksef: string | null; typ: string | null; data_wystawienia: string | null; termin: string | null;
  razem: string; zaplacono: string | null; pozostalo: string | null; waluta: string; nabywca: string | null; nabywca_nip: string | null;
  nip_zrodlo: "kontrahent" | "faktura" | null; stan: StanWf | "nieznany"; stan_wfirma: StanWf; synced_at: string;
  pierwszy_raz?: string; zmieniono_at?: string; brak_od?: string | null;
};

// ---------------------------------------------------------------- reading one row of the loader
const NIP_WAGI = [6, 5, 7, 2, 3, 4, 5, 6, 7];
/** A Polish NIP with a valid check digit (10 digits), or null. */
export function nipPoprawny(v: unknown): string | null {
  const s = String(v ?? "").replace(/^PL/i, "").replace(/\D/g, "");
  if (s.length !== 10) return null;
  const k = NIP_WAGI.reduce((a, w, i) => a + w * Number(s[i]), 0) % 11;
  return k !== 10 && k === Number(s[9]) ? s : null;
}
const kwotaTxt = (v: unknown): string | null => { const g = grosze(v); return g === null ? null : (g / 100).toFixed(2); };
const krotki = (v: unknown, max: number) => { const s = String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim(); return s ? s.slice(0, max) : null; };

/** One invoice from the loader -> a row of windykacja_faktury, or the reason it is refused. */
export function normalizuj(x: Any, syncedAt: string): { w: WierszPanelu } | { blad: string } {
  if (!x || typeof x !== "object") return { blad: "nie obiekt" };
  const numer = krotki(x.numer, 80);
  if (!numer) return { blad: "brak numeru" };
  const stan = String(x.stan ?? "");
  if (!(STANY as readonly string[]).includes(stan)) return { blad: `${numer}: stan „${stan.slice(0, 20)}”` };
  const razem = kwotaTxt(x.razem);
  if (razem === null) return { blad: `${numer}: kwota` };
  for (const k of ["data", "termin"]) if (x[k] != null && x[k] !== "" && !isDate(x[k])) return { blad: `${numer}: ${k}` };
  for (const k of ["zaplacono", "pozostalo"]) if (x[k] != null && x[k] !== "" && kwotaTxt(x[k]) === null) return { blad: `${numer}: ${k}` };
  const id = Number(x.wfirma_id);
  const nip = nipPoprawny(x.nip);
  return { w: {
    numer, wfirma_id: Number.isSafeInteger(id) && id > 0 ? id : null, ksef: krotki(x.ksef, 80), typ: krotki(x.typ, 40),
    data_wystawienia: isDate(x.data) ? x.data : null, termin: isDate(x.termin) ? x.termin : null,
    razem, zaplacono: kwotaTxt(x.zaplacono), pozostalo: kwotaTxt(x.pozostalo),
    waluta: /^[A-Z]{3}$/.test(String(x.waluta ?? "")) ? String(x.waluta) : "PLN",
    nabywca: krotki(x.nabywca, 200), nabywca_nip: nip, nip_zrodlo: nip && (x.nip_zrodlo === "kontrahent" || x.nip_zrodlo === "faktura") ? x.nip_zrodlo : null,
    stan: stan as StanWf, stan_wfirma: stan as StanWf, synced_at: syncedAt, brak_od: null,
  } };
}

// ---------------------------------------------------------------- a row as the rules read it
const PROFORMA = /pro[\s-]?forma|oferta/i;
/** A row of windykacja_faktury as the Faktura of logic.ts. Paid: wFirma's state. Unpaid: what wFirma says is left
 *  (Pozostało), else the total less what was paid. A pro forma / offer is never owed. "undefined" (wFirma shows no
 *  payment state) is neither owed nor paid (logic.ts BEZ_STANU). */
export function naFakture(w: WierszPanelu): Faktura {
  const proforma = PROFORMA.test(String(w.typ ?? "")) || /^(PRO|PF)\s/i.test(w.numer);
  const status = w.stan === "paid" ? "paid" : w.stan === "undefined" ? "undefined" : w.stan === "nieznany" ? "nieznany" : proforma ? "proforma" : "unpaid";
  return {
    wfirma_id: w.wfirma_id ?? null, invoice_number: w.numer, issue_date: w.data_wystawienia, due_date: w.termin, amount: w.razem, currency: w.waluta,
    status, paid_date: null, synced_at: w.synced_at, contractor_nip: w.nabywca_nip,
    wfirma_data: { contractor_nip: w.nabywca_nip, contractor_name: w.nabywca, remaining: w.pozostalo, alreadypaid: w.zaplacono, paymentstate: w.stan, type: proforma ? "proforma" : "normal", source: "panel" },
  };
}

/** Which data windykacja uses: the panel copy when it is fresh, or newer than the API sync of `invoices`, or the only
 *  one there is; else `invoices`. */
export function wybierzZrodlo(panelOstatnia: string | null, invoicesOstatnia: string | null, nowMs: number): "panel" | "invoices" {
  if (!panelOstatnia || isNaN(Date.parse(panelOstatnia))) return "invoices";
  if (swieza(panelOstatnia, nowMs) || !invoicesOstatnia || isNaN(Date.parse(invoicesOstatnia))) return "panel";
  return Date.parse(panelOstatnia) >= Date.parse(invoicesOstatnia) ? "panel" : "invoices";
}

// ---------------------------------------------------------------- dates
export const dataWarszawa = (iso: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(new Date(iso));
const plusDni = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
/** Working days that passed after the day of `odIso` up to and including `dzis` (Warsaw dates). czyWolny from
 *  ksieg-terminy.js (weekends and public holidays); without it only weekends are skipped. */
export function dniRobocze(odIso: string, dzis: string, czyWolny?: (d: string) => unknown): number {
  const wolny = czyWolny ?? ((d: string) => { const t = new Date(d + "T00:00:00Z").getUTCDay(); return t === 0 || t === 6; });
  let n = 0;
  for (let d = plusDni(dataWarszawa(odIso), 1), i = 0; d <= dzis && i < 400; d = plusDni(d, 1), i++) if (!wolny(d)) n++;
  return n;
}
/** `dzis` less n months (the same day; the end of a shorter month). */
export function minusMiesiace(dzis: string, n: number): string {
  const [y, m, d] = dzis.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 - n, 1)), ost = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, ost))).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- counts
export type Liczby = {
  wszystkie: number; oplacone: number; nieoplacone: number; nieoplacone_pln: number; po_terminie: number; po_terminie_pln: number;
  bez_stanu: number; nieznane: number; bez_nip: number;
};
/** The state of the table (amounts in grosze, PLN only). bez_nip: open invoices that cannot be matched to a client. */
export function liczby(rows: WierszPanelu[], dzis: string): Liczby {
  const l: Liczby = { wszystkie: rows.length, oplacone: 0, nieoplacone: 0, nieoplacone_pln: 0, po_terminie: 0, po_terminie_pln: 0, bez_stanu: 0, nieznane: 0, bez_nip: 0 };
  for (const w of rows) {
    if (w.stan === "nieznany") { l.nieznane++; continue; }
    if (w.stan === "undefined") { l.bez_stanu++; continue; }
    if (w.stan === "paid") { l.oplacone++; continue; }
    const f = naFakture(w), g = doZaplaty(f), pln = w.waluta === "PLN";
    if (g <= 0) continue;
    l.nieoplacone++; if (pln) l.nieoplacone_pln += g;
    if (poTerminie(f, dzis)) { l.po_terminie++; if (pln) l.po_terminie_pln += g; }
    if (!w.nabywca_nip) l.bez_nip++;
  }
  return l;
}

// ---------------------------------------------------------------- the plan of a load
const POLA = ["wfirma_id", "ksef", "typ", "data_wystawienia", "termin", "waluta", "nabywca", "nabywca_nip", "nip_zrodlo", "stan"] as const;
const KWOTY = ["razem", "zaplacono", "pozostalo"] as const;
function inny(a: WierszPanelu, b: WierszPanelu): boolean {
  return POLA.some((k) => (a[k] ?? null) !== (b[k] ?? null)) || KWOTY.some((k) => grosze(a[k]) !== grosze(b[k]));
}
const otwartaPoTerminie = (w: WierszPanelu, dzis: string) => w.stan === "unpaid" && poTerminie(naFakture(w), dzis);
type Lista = { ile: number; pln: number; numery: string[] };
const lista = (): Lista => ({ ile: 0, pln: 0, numery: [] });
const dopisz = (l: Lista, w: WierszPanelu, g = 0) => { l.ile++; if (w.waluta === "PLN") l.pln += g; if (l.numery.length < 50) l.numery.push(w.numer); };

export type Plan = {
  upsert: WierszPanelu[]; nieznane: string[]; usun: string[]; usun_nieznane: string[]; usun_przedawnione: string[]; pominiete_retencja: number;
  liczby: Liczby; roznice: { nowe: number; zmienione: number; wrocily: number; nowo_oplacone: Lista; nowo_po_terminie: Lista; nieznane: Lista };
};
/** What a load changes. `stare`: the table now; `nowe`: the rows of this collection (normalised, unique numbers);
 *  `pelny`: every month of the window [od, doDnia] was read — only then is a row of that window that was not seen
 *  marked "nieznany". */
export function planImportu(stare: WierszPanelu[], nowe: WierszPanelu[], o: { pelny: boolean; od: string | null; doDnia: string | null; terazIso: string; dzis: string }): Plan {
  const poNr = new Map(stare.map((w) => [w.numer, w]));
  const granica = minusMiesiace(o.dzis, RETENCJA_MIES), spokoj = new Date(Date.parse(o.terazIso) - RETENCJA_SPOKOJ_DNI * 86400000).toISOString();
  const r: Plan["roznice"] = { nowe: 0, zmienione: 0, wrocily: 0, nowo_oplacone: lista(), nowo_po_terminie: lista(), nieznane: lista() };
  const stary = (w: WierszPanelu) => !!w.data_wystawienia && w.data_wystawienia < granica;
  const granicaNieznane = minusMiesiace(o.dzis, RETENCJA_NIEZNANE_MIES) + "T00:00:00Z", granicaLat = minusMiesiace(o.dzis, RETENCJA_NIEOPLACONE_LAT * 12);
  const przedawniona = (w: WierszPanelu) => (w.stan === "unpaid" || w.stan === "undefined") && !!(w.termin ?? w.data_wystawienia) && String(w.termin ?? w.data_wystawienia) < granicaLat;
  const po = new Map<string, WierszPanelu>(stare.map((w) => [w.numer, w]));
  const upsert: WierszPanelu[] = [];
  let pominiete = 0;
  const widziane = new Set<string>();
  for (const n0 of nowe) {
    const s = poNr.get(n0.numer);
    widziane.add(n0.numer);
    if (!s && ((n0.stan === "paid" && stary(n0)) || przedawniona(n0))) { pominiete++; continue; } // past retention: never kept
    // the same invoice keeps the buyer's NIP found earlier when this collection could not read it
    const n = !n0.nabywca_nip && s?.nabywca_nip ? { ...n0, nabywca_nip: s.nabywca_nip, nip_zrodlo: s.nip_zrodlo } : n0;
    const zmiana = !s || inny(s, n);
    const w: WierszPanelu = { ...n, pierwszy_raz: s?.pierwszy_raz ?? o.terazIso, zmieniono_at: zmiana ? o.terazIso : (s!.zmieniono_at ?? o.terazIso), brak_od: null };
    if (!s) r.nowe++; else if (zmiana) r.zmienione++;
    if (s?.stan === "nieznany") r.wrocily++;
    if (s && w.stan === "paid" && (s.stan === "unpaid" || (s.stan === "nieznany" && s.stan_wfirma === "unpaid")) && doZaplaty(naFakture({ ...s, stan: "unpaid" })) > 0) dopisz(r.nowo_oplacone, w, doZaplaty(naFakture({ ...s, stan: "unpaid" })));
    // newly overdue: overdue today, and not already overdue on the day the previous collection saw it
    if (otwartaPoTerminie(w, o.dzis) && !(s && otwartaPoTerminie(s, dataWarszawa(s.synced_at)))) dopisz(r.nowo_po_terminie, w, doZaplaty(naFakture(w)));
    po.set(w.numer, w);
    upsert.push(w);
  }
  const nieznane: string[] = [];
  if (o.pelny && o.od && o.doDnia) {
    for (const s of stare) {
      if (widziane.has(s.numer) || s.stan === "nieznany" || !s.data_wystawienia || s.data_wystawienia < o.od || s.data_wystawienia > o.doDnia) continue;
      nieznane.push(s.numer);
      dopisz(r.nieznane, s, s.stan === "unpaid" ? Math.max(0, doZaplaty(naFakture(s))) : 0);
      po.set(s.numer, { ...s, stan: "nieznany", brak_od: o.terazIso });
    }
  }
  // retention (after this load): paid, issued before the limit, unchanged for 90 days; gone from wFirma for 24 months;
  // unpaid / no state with the due date (else the issue date) more than 6 years ago
  const wszystkie = [...po.values()];
  const usun = wszystkie.filter((w) => w.stan === "paid" && stary(w) && String(w.zmieniono_at ?? o.terazIso) < spokoj).map((w) => w.numer);
  const usunNieznane = wszystkie.filter((w) => w.stan === "nieznany" && !!w.brak_od && Date.parse(w.brak_od) < Date.parse(granicaNieznane)).map((w) => w.numer);
  const usunStare = wszystkie.filter(przedawniona).map((w) => w.numer);
  const doUsuniecia = new Set([...usun, ...usunNieznane, ...usunStare]);
  for (const n of doUsuniecia) po.delete(n);
  const wTabeli = (l: string[]) => l.filter((n) => poNr.has(n));
  return {
    upsert: upsert.filter((w) => !doUsuniecia.has(w.numer)), nieznane: nieznane.filter((n) => !doUsuniecia.has(n)),
    usun: wTabeli(usun), usun_nieznane: wTabeli(usunNieznane), usun_przedawnione: wTabeli(usunStare), pominiete_retencja: pominiete,
    liczby: liczby([...po.values()], o.dzis), roznice: r,
  };
}

/** The window of a collection from the loader ("YYYY-MM" or a date) -> the first and the last day. */
export function okno(od: unknown, doM: unknown): { od: string; doDnia: string } | null {
  const m = (v: unknown) => { const s = String(v ?? ""); return /^\d{4}-\d{2}$/.test(s) ? s : isDate(s) ? s.slice(0, 7) : null; };
  const a = m(od), b = m(doM);
  if (!a || !b || a > b) return null;
  const [y, mm] = b.split("-").map(Number);
  return { od: a + "-01", doDnia: new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10) };
}

/** The "Kontrola faktur" facts of the overview: the last load and how old the newest complete collection is. */
export function kontrola(ostatnie: Any[], dzis: string, czyWolny?: (d: string) => unknown) {
  const ost = ostatnie[0] ?? null, pelny = ostatnie.find((x) => x.pelny) ?? null;
  const ref = pelny?.pobrano_at ?? null;
  const dni = ref ? dniRobocze(ref, dzis, czyWolny) : null;
  return {
    ostatni: ost ? { at: ost.at, pobrano_at: ost.pobrano_at, pelny: !!ost.pelny, wierszy: ost.wierszy, liczby: ost.liczby, roznice: ost.roznice, uwagi: ost.uwagi ?? null } : null,
    ostatni_pelny: ref, dni_robocze: dni, stare: ost ? (dni === null || dni > STARE_DNI_ROBOCZE) : false,
    dni_od: ref ? dniMiedzy(dataWarszawa(ref), dzis) : null,
  };
}
