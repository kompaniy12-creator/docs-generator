// deno test supabase/functions/windykacja/panel_test.ts
// The panel copy of the office's invoices (windykacja_faktury): reading a loader row, the mapping to the rules of
// logic.ts, the choice of source, working days, and the plan of a load. Fictional invoices and NIPs only.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { doZaplaty, odblokowanie, poTerminie, type Sprawa, stanPozycji, zestawienie } from "./logic.ts";
import { dniRobocze, kontrola, liczby, minusMiesiace, naFakture, nipPoprawny, normalizuj, okno, planImportu, type WierszPanelu, wybierzZrodlo } from "./panel.ts";
import "../asystent/ksieg-terminy.js";

// deno-lint-ignore no-explicit-any
type Any = any;
const KT = (globalThis as Any).KsiegTerminy;
const A = "5260001246", B = "1234567802";
const TERAZ = "2026-12-04T10:00:00.000Z", DZIS = "2026-12-04", NOW = Date.parse(TERAZ);
const W = (o: Partial<WierszPanelu> = {}): WierszPanelu => ({
  numer: "FV 1/11/2026", wfirma_id: 501, ksef: null, typ: null, data_wystawienia: "2026-11-01", termin: "2026-11-15", razem: "1230.00", zaplacono: "0.00", pozostalo: "1230.00",
  waluta: "PLN", nabywca: "Alfa Testowa Sp. z o.o.", nabywca_nip: A, nip_zrodlo: "kontrahent", stan: "unpaid", stan_wfirma: "unpaid", synced_at: "2026-12-04T07:30:00.000Z",
  pierwszy_raz: "2026-11-02T07:00:00.000Z", zmieniono_at: "2026-11-02T07:00:00.000Z", brak_od: null, ...o,
});

Deno.test("wiersz ładowarki: kwoty po polsku, daty, stan, NIP z sumą kontrolną; złe wiersze odrzucone", () => {
  const r = normalizuj({ numer: " FV 7/11/2026 ", wfirma_id: "777", data: "2026-11-03", termin: "2026-11-17", razem: "1 230,50", zaplacono: "230,50", pozostalo: "1000", waluta: "PLN", stan: "unpaid", nip: "PL 526-000-12-46", nabywca: "Alfa\nTestowa", nip_zrodlo: "faktura" }, TERAZ);
  assert("w" in r);
  assertEquals([r.w.numer, r.w.wfirma_id, r.w.razem, r.w.zaplacono, r.w.pozostalo, r.w.nabywca_nip, r.w.nabywca, r.w.nip_zrodlo, r.w.synced_at], ["FV 7/11/2026", 777, "1230.50", "230.50", "1000.00", A, "Alfa Testowa", "faktura", TERAZ]);
  assertEquals((normalizuj({ numer: "X", razem: "1", stan: "paid", nip: "1234567890" }, TERAZ) as Any).w.nabywca_nip, null, "zła suma kontrolna");
  assertEquals((normalizuj({ numer: "X", razem: "1", stan: "częściowo" }, TERAZ) as Any).blad, "X: stan „częściowo”");
  assert("blad" in normalizuj({ numer: "X", razem: "abc", stan: "paid" }, TERAZ));
  assert("blad" in normalizuj({ numer: "X", razem: "1", stan: "paid", termin: "15.11.2026" }, TERAZ));
  assert("blad" in normalizuj({ razem: "1", stan: "paid" }, TERAZ));
  assertEquals([nipPoprawny(A), nipPoprawny("7831916366"), nipPoprawny("12345")], [A, "7831916366", null]);
});

Deno.test("wiersz panelu jako faktura: do zapłaty z „Pozostało”, opłacona, bez stanu, proforma, nieznana", () => {
  assertEquals(doZaplaty(naFakture(W())), 123000);
  assertEquals(doZaplaty(naFakture(W({ zaplacono: "230.00", pozostalo: "1000.00" }))), 100000, "wpłata częściowa");
  assertEquals(doZaplaty(naFakture(W({ pozostalo: null, zaplacono: "30.00" }))), 120000, "bez „Pozostało”: razem minus wpłacono");
  assertEquals(doZaplaty(naFakture(W({ stan: "paid", pozostalo: "0.00" }))), 0);
  assertEquals(doZaplaty(naFakture(W({ stan: "undefined" }))), 0, "bez stanu płatności — nie dług");
  assertEquals(doZaplaty(naFakture(W({ typ: "Faktura pro forma" }))), 0);
  assertEquals(doZaplaty(naFakture(W({ stan: "nieznany", brak_od: TERAZ }))), 0);
  assertEquals(doZaplaty(naFakture(W({ razem: "-200.00", pozostalo: "-200.00" }))), -20000, "korekta in minus");
  assert(poTerminie(naFakture(W()), DZIS));
  // a block's invoice that has no payment state or vanished is "brak danych" — never paid, so never an automatic unblock
  const p = { wfirma_id: 501, numer: "FV 1/11/2026", data: "2026-11-01", termin: "2026-11-15", kwota: 123000, razem: 123000, waluta: "PLN" };
  assertEquals(stanPozycji([p], [naFakture(W({ stan: "undefined" }))])[0].stan, "brak_danych");
  assertEquals(stanPozycji([p], [naFakture(W({ stan: "paid", pozostalo: "0.00" }))])[0].stan, "zaplacona");
  const s: Sprawa = { klient: A, status: "zablokowany", blokada_faktury: [p] };
  assertEquals(odblokowanie(s, [naFakture(W({ stan: "nieznany", brak_od: TERAZ }))], DZIS, NOW).tak, false);
  assertEquals(odblokowanie(s, [naFakture(W({ stan: "paid", pozostalo: "0.00" }))], DZIS, NOW).tak, true);
  // the overview reads it as any invoice: by NIP; without a NIP apart
  const z = zestawienie([W(), W({ numer: "FV 2/11/2026", nabywca_nip: null, wfirma_id: 502 }), W({ numer: "FV 3/11/2026", stan: "paid", wfirma_id: 503 })].map(naFakture), DZIS, NOW);
  assertEquals([z.klienci.map((k) => [k.klient, k.ile, k.pln]), z.bez_nip], [[[A, 1, 123000]], { ile: 1, pln: 123000 }]);
});

Deno.test("źródło: kopia z panelu, gdy świeża albo nowsza niż synchronizacja invoices", () => {
  assertEquals(wybierzZrodlo(null, "2026-10-14T11:52:57Z", NOW), "invoices");
  assertEquals(wybierzZrodlo("2026-12-04T07:30:00Z", "2026-10-14T11:52:57Z", NOW), "panel");
  assertEquals(wybierzZrodlo("2026-11-20T07:30:00Z", "2026-10-14T11:52:57Z", NOW), "panel", "obie stare: nowsza");
  assertEquals(wybierzZrodlo("2026-11-20T07:30:00Z", "2026-12-04T08:00:00Z", NOW), "invoices", "API znowu działa i jest świeższe");
  assertEquals(wybierzZrodlo("2026-12-04T07:30:00Z", "2026-12-04T08:00:00Z", NOW), "panel", "świeża kopia ma pierwszeństwo");
  assertEquals(wybierzZrodlo("2026-11-20T07:30:00Z", null, NOW), "panel");
});

Deno.test("dni robocze: weekend i święta nie liczą się; miesiące wstecz; okno zbierania", () => {
  assertEquals(dniRobocze("2026-11-27T08:00:00Z", "2026-11-30", KT.czyWolny), 1, "piątek -> poniedziałek");
  assertEquals(dniRobocze("2026-11-27T08:00:00Z", "2026-12-01", KT.czyWolny), 2);
  assertEquals(dniRobocze("2026-11-27T08:00:00Z", "2026-12-02", KT.czyWolny), 3);
  assertEquals(dniRobocze("2026-11-10T09:00:00Z", "2026-11-12", KT.czyWolny), 1, "11 listopada");
  assertEquals(dniRobocze("2026-12-04T22:30:00Z", "2026-12-07", KT.czyWolny), 1, "23:30 w Warszawie to już sobota");
  assertEquals([minusMiesiace("2026-12-04", 24), minusMiesiace("2026-03-31", 1)], ["2024-12-04", "2026-02-28"]);
  assertEquals(okno("2024-12", "2026-12"), { od: "2024-12-01", doDnia: "2026-12-31" });
  assertEquals(okno("2026-02", "2026-02")?.doDnia, "2026-02-28");
  assertEquals([okno("2026-12", "2026-01"), okno("", "2026-01")], [null, null]);
});

Deno.test("plan wczytania: nowe, zmienione, NIP zachowany, braki tylko przy pełnym zbieraniu i w jego oknie", () => {
  const stare = [
    W(),                                                                                         // still unpaid -> paid now
    W({ numer: "FV 2/11/2026", wfirma_id: 502, termin: "2026-12-03", synced_at: "2026-12-02T07:30:00.000Z" }), // due yesterday: crossed since last look
    W({ numer: "FV 3/11/2026", wfirma_id: 503 }),                                               // unchanged, NIP known
    W({ numer: "FV 4/11/2026", wfirma_id: 504, termin: "2026-12-20" }),                         // gone from wFirma
    W({ numer: "FV 9/01/2024", wfirma_id: 90, data_wystawienia: "2024-01-10", termin: "2024-01-24" }), // outside the window: untouched
  ];
  const nowe = [
    W({ stan: "paid", stan_wfirma: "paid", zaplacono: "1230.00", pozostalo: "0.00", synced_at: TERAZ }),
    W({ numer: "FV 2/11/2026", wfirma_id: 502, termin: "2026-12-03", synced_at: TERAZ }),
    W({ numer: "FV 3/11/2026", wfirma_id: 503, nabywca_nip: null, nip_zrodlo: null, synced_at: TERAZ }),
    W({ numer: "FV 5/12/2026", wfirma_id: 505, data_wystawienia: "2026-11-05", termin: "2026-11-19", nabywca_nip: B, synced_at: TERAZ }),  // new, already overdue
  ];
  const o = { pelny: true, od: "2024-12-01", doDnia: "2026-12-31", terazIso: TERAZ, dzis: DZIS };
  const p = planImportu(stare, nowe, o);
  assertEquals([p.roznice.nowe, p.roznice.zmienione], [1, 1]);
  assertEquals(p.upsert.find((w) => w.numer === "FV 3/11/2026")!.nabywca_nip, A, "NIP z wcześniejszego zbierania zostaje");
  assertEquals(p.upsert.find((w) => w.numer === "FV 3/11/2026")!.zmieniono_at, "2026-11-02T07:00:00.000Z", "bez zmian treści");
  assertEquals(p.upsert.find((w) => w.numer === "FV 3/11/2026")!.synced_at, TERAZ, "ale widziana teraz");
  assertEquals(p.upsert.find((w) => w.numer === "FV 5/12/2026")!.pierwszy_raz, TERAZ);
  assertEquals(p.nieznane, ["FV 4/11/2026"]);
  assertEquals([p.roznice.nowo_oplacone.ile, p.roznice.nowo_oplacone.pln, p.roznice.nowo_oplacone.numery], [1, 123000, ["FV 1/11/2026"]]);
  assertEquals(p.roznice.nowo_po_terminie.numery, ["FV 2/11/2026", "FV 5/12/2026"]);
  assertEquals(p.liczby, { wszystkie: 6, oplacone: 1, nieoplacone: 4, nieoplacone_pln: 492000, po_terminie: 4, po_terminie_pln: 492000, bez_stanu: 0, nieznane: 1, bez_nip: 0 });
  // an invoice overdue already at the previous look is not "new" again
  const drugi = planImportu(p.upsert, p.upsert.map((w) => ({ ...w, synced_at: "2026-12-05T07:30:00.000Z" })), { ...o, terazIso: "2026-12-05T08:00:00.000Z", dzis: "2026-12-05" });
  assertEquals([drugi.roznice.nowo_po_terminie.ile, drugi.roznice.nowe, drugi.roznice.zmienione], [0, 0, 0]);
  // partial: nothing missing
  assertEquals(planImportu(stare, nowe, { ...o, pelny: false }).nieznane, []);
  // a row seen again after being unknown
  const wraca = planImportu([W({ stan: "nieznany", brak_od: "2026-12-01T08:00:00Z" })], [W({ synced_at: TERAZ })], o);
  assertEquals([wraca.roznice.wrocily, wraca.upsert[0].stan, wraca.upsert[0].brak_od], [1, "unpaid", null]);
});

Deno.test("retencja: opłacone sprzed 24 miesięcy nie wracają; usuwane po 90 dniach bez zmian; nieopłacone zostają", () => {
  const stare = [
    W({ numer: "FV 1/10/2024", data_wystawienia: "2024-10-01", stan: "paid", stan_wfirma: "paid", pozostalo: "0.00", zmieniono_at: "2025-01-10T08:00:00Z" }),
    W({ numer: "FV 2/10/2024", data_wystawienia: "2024-10-02", stan: "paid", stan_wfirma: "paid", pozostalo: "0.00", zmieniono_at: "2026-11-20T08:00:00Z" }),  // paid recently
    W({ numer: "FV 3/10/2024", data_wystawienia: "2024-10-03" }),                                                                                              // old, unpaid
  ];
  const nowe = [W({ numer: "FV 9/09/2024", data_wystawienia: "2024-09-09", stan: "paid", stan_wfirma: "paid", pozostalo: "0.00", synced_at: TERAZ })];
  const p = planImportu(stare, nowe, { pelny: false, od: null, doDnia: null, terazIso: TERAZ, dzis: DZIS });
  assertEquals([p.usun, p.pominiete_retencja, p.upsert.length], [["FV 1/10/2024"], 1, 0]);
  assertEquals(p.liczby.wszystkie, 2);
});

Deno.test("liczby i kontrola: ostatnie wczytanie, ostatnie pełne, dni robocze, stare po 2 dniach roboczych", () => {
  const l = liczby([W(), W({ numer: "b", stan: "undefined" }), W({ numer: "c", stan: "paid" }), W({ numer: "d", termin: "2026-12-20", waluta: "EUR" }), W({ numer: "e", nabywca_nip: null })], DZIS);
  assertEquals(l, { wszystkie: 5, oplacone: 1, nieoplacone: 3, nieoplacone_pln: 246000, po_terminie: 2, po_terminie_pln: 246000, bez_stanu: 1, nieznane: 0, bez_nip: 1 });
  const imp = [
    { at: "2026-12-02T08:10:00Z", pobrano_at: "2026-12-02T08:00:00Z", pelny: false, wierszy: 10, liczby: l, roznice: {} },
    { at: "2026-11-27T08:10:00Z", pobrano_at: "2026-11-27T08:00:00Z", pelny: true, wierszy: 900, liczby: l, roznice: {} },
  ];
  const k = kontrola(imp, "2026-12-02", KT.czyWolny);
  assertEquals([k.ostatni?.pelny, k.ostatni_pelny, k.dni_robocze, k.stare], [false, "2026-11-27T08:00:00Z", 3, true]);
  assertEquals(kontrola(imp.slice(1), "2026-12-01", KT.czyWolny).stare, false, "2 dni robocze — jeszcze nie");
  assertEquals(kontrola([], DZIS).stare, false, "przed pierwszym wczytaniem nic");
  assertEquals(kontrola(imp.slice(0, 1), DZIS).stare, true, "nigdy pełne");
});

Deno.test("retencja: „nieznany” usuwany 24 miesiące po brak_od; nieopłacone i bez stanu po 6 latach od terminu (albo wystawienia)", () => {
  const stare = [
    W({ numer: "N1", stan: "nieznany", brak_od: "2024-12-03T08:00:00Z" }),                           // 24 months + 1 day
    W({ numer: "N2", stan: "nieznany", brak_od: "2024-12-05T08:00:00Z" }),                           // not yet
    W({ numer: "U1", data_wystawienia: "2020-11-01", termin: "2020-11-30" }),                        // due 6 years + ago
    W({ numer: "U2", data_wystawienia: "2020-11-20", termin: "2020-12-10" }),                        // due less than 6 years ago
    W({ numer: "U3", stan: "undefined", data_wystawienia: "2020-10-01", termin: null }),             // no due date: the issue date
    W({ numer: "P1", stan: "paid", stan_wfirma: "paid", data_wystawienia: "2020-10-01", termin: "2020-10-15", pozostalo: "0.00", zmieniono_at: "2026-11-30T08:00:00Z" }), // paid, changed lately
  ];
  const nowe = [W({ numer: "U9", data_wystawienia: "2019-01-01", termin: "2019-01-15", synced_at: TERAZ })]; // too old: never inserted
  const p = planImportu(stare, nowe, { pelny: false, od: null, doDnia: null, terazIso: TERAZ, dzis: DZIS });
  assertEquals([p.usun_nieznane, p.usun_przedawnione.sort(), p.usun, p.pominiete_retencja, p.upsert.length], [["N1"], ["U1", "U3"], [], 1, 0]);
  assertEquals(p.liczby.wszystkie, 3, "N2, U2, P1 zostają");
});
