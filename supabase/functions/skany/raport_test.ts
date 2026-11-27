// deno test -A supabase/functions/skany/raport_test.ts
// The counting of the scans report on fictional rows: sittings, hours, outcomes, costs, HR, firms, filters.
import { assert, assertEquals } from "jsr:@std/assert@1";
import * as R from "./raport.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const L1 = "00000000-0000-4000-8000-0000000000a1", L2 = "00000000-0000-4000-8000-0000000000a2";
const NIP_A = "5260001246", NIP_B = "1234567802";
let n = 0;
const id = () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
// Warsaw is UTC+1 in late November: 09:00 Warsaw = 08:00Z
const skan = (o: Partial<R.Skan>): R.Skan => ({
  id: id(), created_at: "2026-11-20T08:00:00.000Z", link_id: L1, link_nazwa: "Skanująca Testowa", firma_hint: null, rozmiar: 1048576, mime: "application/pdf",
  status: "przyjety", decyzja: "auto", decyzja_przez: "auto", decyzja_at: null, powod: null, rodzic: null, stron: 2, nip: NIP_A, firma: "Firma A Testowa", ...o,
});
function dane(o: Partial<R.Dane> = {}): R.Dane {
  return {
    okres: R.okres("2026-11-01", "2026-11-30", Date.parse("2026-11-30T12:00:00Z")), filtr: {}, teraz: Date.parse("2026-11-30T12:00:00Z"),
    linki: [{ id: L1, nazwa: "Skanująca Testowa", created_at: "2026-11-01T00:00:00Z", expires_at: "2026-12-31T00:00:00Z", revoked_at: null },
      { id: L2, nazwa: "Drugi Skanujący", created_at: "2026-11-01T00:00:00Z", expires_at: "2026-11-02T00:00:00Z", revoked_at: null }],
    skany: [], log: [], koszty: [], dokNip: {}, akta: [], kolejka: [], klienci: [{ nip: NIP_A, nazwa: "Firma A Testowa", kadrowy: "KT" }, { nip: NIP_B, nazwa: "Firma B Testowa", kadrowy: null }],
    kompletnosc: [], historia: [], ust: { ai_dzien: 300, budzet_usd_dzien: 0, kurs_usd_pln: 4 }, dzis: { odczytow: 7, usd: 0.28 }, ...o,
  };
}

Deno.test("czas warszawski: północ, dzień i godzina także przy zmianie czasu; okres najwyżej rok", () => {
  assertEquals(new Date(R.polnocW("2026-11-20")).toISOString(), "2026-11-19T23:00:00.000Z");
  assertEquals(new Date(R.polnocW("2026-07-01")).toISOString(), "2026-06-30T22:00:00.000Z");
  assertEquals(new Date(R.polnocW("2026-03-29")).toISOString(), "2026-03-28T23:00:00.000Z"); // the day the clocks go forward
  assertEquals([R.dzienW("2026-11-19T23:30:00Z"), R.godzinaW("2026-11-19T23:30:00Z")], ["2026-11-20", 0]);
  const o = R.okres("2026-11-30", "2026-11-01", Date.parse("2026-11-30T12:00:00Z"));
  assertEquals([o.od, o.do], ["2026-11-01", "2026-11-30"]);
  assertEquals(new Date(o.koniec).toISOString(), "2026-11-30T23:00:00.000Z");
  assertEquals(R.okres("2020-01-01", "2026-11-30", Date.parse("2026-11-30T12:00:00Z")).od, "2025-11-30");
  assertEquals(R.okres("zle", null, Date.parse("2026-11-30T12:00:00Z")).od, "2026-11-01"); // default: the last 30 days
  assertEquals(R.okres(null, "2099-01-01", Date.parse("2026-11-30T12:00:00Z")).do, "2026-11-30"); // never in the future
});

Deno.test("powód odrzucenia -> rodzaj (tekst nie wychodzi z serwera); mediana", () => {
  assertEquals(["to duplikat", "Pusta strona", "nieczytelny, rozmazany", "plik HEIC", "to nie ta firma", "brak podpisu", ""].map(R.rodzajPowodu),
    ["duplikat", "pusta strona", "nieczytelny / zła jakość", "zły format", "zły dokument / nie ta firma", "inny powód", "bez powodu"]);
  assertEquals([R.mediana([]), R.mediana([3, 1, 2]), R.mediana([4, 1, 2, 3])], [null, 2, 2.5]);
});

Deno.test("osoba skanująca: pliki, strony, MB, sesje (przerwa < 20 min), godziny, wyniki i jakość, odmowy i duplikaty", () => {
  const t = (min: number) => new Date(Date.parse("2026-11-20T08:00:00Z") + min * 60000).toISOString();
  const s = [
    skan({ created_at: t(0) }), skan({ created_at: t(10), stron: null }), skan({ created_at: t(25), status: "do_przypisania", decyzja: null }), // one sitting: 0–25 min
    skan({ created_at: t(120), status: "odrzucony", decyzja: "osoba", powod: "nieczytelne", stron: 1, mime: "image/jpeg" }), // a second sitting
    skan({ created_at: t(121), status: "nieczytelne", decyzja: null, firma_hint: "Firma  A" }),
    skan({ link_id: L2, link_nazwa: "Drugi Skanujący", created_at: "2026-11-21T19:00:00Z", status: "duplikat", nip: NIP_B }),
  ];
  // a part cut out of a scan by HR: an outcome, not an upload
  s.push(skan({ created_at: t(200), rodzic: s[2].id, status: "przyjety", decyzja: "osoba" }));
  const log: R.Wpis[] = [
    { at: t(5), skan_id: null, link_id: L1, akcja: "odmowa", kto: "link", info: { kod: "rodzaj" } },
    { at: t(6), skan_id: null, link_id: L1, akcja: "odmowa", kto: "link", info: { kod: "rodzaj" } },
    { at: t(7), skan_id: null, link_id: L1, akcja: "duplikat_przy_wysylce", kto: "link", info: null },
  ];
  const r = R.raport(dane({ skany: s, log }));
  const a = r.osoby.find((o) => o.osoba === "Skanująca Testowa")!;
  assertEquals([a.plikow, a.stron, a.plikow_bez_liczby_stron, a.mb, a.duplikatow, a.odmow, a.odmowy], [5, 7, 1, 5, 1, 2, { rodzaj: 2 }]);
  assertEquals([a.sesji, a.minut_w_sesjach, a.plikow_na_godz, a.dni_aktywnych], [2, 26, 12, 1]); // 3 files in 25 min + 2 in 1 min = 5 files in 26 min, about 12 an hour
  assertEquals(a.godziny[9] + a.godziny[11], 5); // 09:00–09:25 and 11:00–11:01 Warsaw
  assertEquals(a.wyniki, { w_aktach_auto: 2, w_aktach_kadry: 1, czeka_na_odczyt: 0, do_przypisania: 1, do_podzialu: 0, nieczytelne: 1, zly_format: 0, blad_odczytu: 0, odrzucone_przez_kadry: 1, duplikat: 0, podzielone: 0 });
  assertEquals(a.odrzucone_powody, { "nieczytelny / zła jakość": 1 });
  assertEquals(a.jakosc, { auto_proc: 33.3, nieuzyteczne_proc: 33.3 });
  assertEquals(a.wskazane_firmy, [{ nazwa: "Firma A", plikow: 1 }]);
  assertEquals(a.link, "aktywny");
  const b = r.osoby.find((o) => o.osoba === "Drugi Skanujący")!;
  assertEquals([b.plikow, b.duplikatow_po_odczycie, b.link, b.godziny[20]], [1, 1, "wygasł", 1]);
  assertEquals(r.sesje.length, 3);
  assertEquals(r.podsumowanie.plikow, 6);
  assertEquals(r.dzienne.map((d) => [d.dzien, d.osoba, d.plikow]), [["2026-11-20", "Skanująca Testowa", 5], ["2026-11-21", "Drugi Skanujący", 1]]);
});

Deno.test("koszty: dzień, osoba, firma, zlecający, średnio na odczyt / skan / stronę, limity dnia, PLN po kursie z ustawień", () => {
  const s1 = skan({ stron: 4 }), s2 = skan({ stron: 1, link_id: L2, link_nazwa: "Drugi Skanujący", nip: NIP_B });
  const k = (o: Partial<R.Koszt>): R.Koszt => ({ at: "2026-11-20T09:00:00Z", zrodlo: "skany", skan_id: s1.id, dokument_id: null, link_id: L1, kto: "auto", powod: "pierwszy", model: "claude-opus-4-8", wejscie: 6000, wyjscie: 400, usd: 0.04, ok: true, ...o });
  const DOK = "00000000-0000-4000-8000-00000000d0c1";
  const koszty = [
    k({}), k({ kto: "kadrowa@example.test", powod: "ponowny", at: "2026-11-21T09:00:00Z" }), k({ skan_id: s2.id, link_id: L2, usd: 0.02, ok: false }),
    k({ zrodlo: "akta", skan_id: null, link_id: null, dokument_id: DOK, kto: "kadrowa@example.test", powod: "akta", usd: 0.1 }),
    k({ model: "nieznany-model", usd: null, skan_id: s2.id, link_id: L2 }), k({ odtworzone: true, at: "2026-11-02T09:00:00Z" }),
  ];
  const r = R.raport(dane({ skany: [s1, s2], koszty, dokNip: { [DOK]: NIP_A } }));
  assertEquals([r.podsumowanie.odczytow, r.podsumowanie.usd, r.podsumowanie.pln], [6, 0.24, 0.96]);
  assertEquals(r.koszty.dzienne.map((d) => [d.dzien, d.odczytow, d.usd]), [["2026-11-02", 1, 0.04], ["2026-11-20", 4, 0.16], ["2026-11-21", 1, 0.04]]);
  assertEquals(r.koszty.wg_osob.map((d) => [d.osoba, d.odczytow, d.nieudanych, d.usd]), [["Skanująca Testowa", 3, 0, 0.12], ["strona Akta (dodane przez kadry)", 1, 0, 0.1], ["Drugi Skanujący", 2, 1, 0.02]]);
  assertEquals(r.koszty.wg_firm.map((d) => [d.firma, d.usd]), [["Firma A Testowa", 0.22], ["Firma B Testowa", 0.02]]);
  assert(r.koszty.wg_zlecajacych.some((z) => z.kto === "kadrowa@example.test" && z.powod === "ponowny" && z.usd === 0.04));
  assertEquals([r.koszty.srednio_na_odczyt_usd, r.koszty.srednio_na_skan_usd, r.koszty.srednio_na_strone_usd], [0.04, 0.08, 0.028]); // 0.24 / 6 readings; 0.24 / 3 documents; (0.12 + 0.02) / (4 + 1) pages of the scans
  assertEquals(r.koszty.limity, { odczytow_dzis: 7, limit_odczytow: 300, usd_dzis: 0.28, pln_dzis: 1.12, budzet_usd_dzien: null, pelny_dzien_usd: 12, pelny_dzien_pln: 48 });
  assertEquals(r.koszty.dokumenty.map((x) => [x.zrodlo, x.odczytow, x.usd]), [["link", 3, 0.12], ["strona Akta", 1, 0.1], ["link", 2, 0.02]]);
  assert(r.koszty.dokumenty.every((x) => x.dokument.length === 8)); // a short id, never a file name
  assert(r.uwagi.some((u) => u.includes("odtworzono")) && r.uwagi.some((u) => u.includes("bez ceny")));
  // the period's filters: one link drops the Akta page; one firm keeps its readings only
  assertEquals(R.raport(dane({ skany: [s1, s2], koszty, dokNip: { [DOK]: NIP_A }, filtr: { link: L2 } })).podsumowanie.odczytow, 2);
  assertEquals(R.raport(dane({ skany: [s1, s2], koszty, dokNip: { [DOK]: NIP_A }, filtr: { nip: NIP_A } })).podsumowanie.odczytow, 4);
});

Deno.test("kadry: decyzje z dziennika, czas od wgrania (mediana), strona Akta; zaległości wg kadrowej; firmy z kompletnością i trendem", () => {
  const s1 = skan({ created_at: "2026-11-20T08:00:00Z", status: "przyjety", decyzja: "osoba" }), s2 = skan({ created_at: "2026-11-20T08:00:00Z", status: "odrzucony", decyzja: "osoba", nip: NIP_B });
  const w = (at: string, akcja: string, kto: string, skan_id: string | null, info: Any = null): R.Wpis => ({ at, skan_id, link_id: null, akcja, kto, info });
  const log = [
    w("2026-11-20T10:00:00Z", "przyjeto", "kadrowa@example.test", s1.id, { decyzja: "osoba", zgodnie: true, bez_propozycji: false }),
    w("2026-11-20T14:00:00Z", "odrzucono", "kadrowa@example.test", s2.id, { powod: "x" }),
    w("2026-11-21T08:00:00Z", "przyjeto", "druga@example.test", s1.id, { decyzja: "osoba", zgodnie: false, bez_propozycji: false }),
    w("2026-11-21T09:00:00Z", "ponowny_odczyt", "druga@example.test", s1.id), w("2026-11-21T09:00:00Z", "przyjeto", "auto", s1.id, { decyzja: "auto" }),
    w("2026-11-21T09:30:00Z", "data_do_rejestru", "druga@example.test", null),
  ];
  const akta = [{ created_at: "2026-11-20T09:00:00Z", uploaded_by: "druga@example.test", sprawdzil: "kadrowa@example.test", sprawdzono_at: "2026-11-21T09:00:00Z", nip: NIP_A, odczytany: true, ma_koszt: false }];
  const kolejka = [
    { id: "q1", created_at: "2026-11-30T06:00:00Z", status: "do_przypisania", nip: NIP_A, link_id: L1 }, { id: "q2", created_at: "2026-11-25T12:00:00Z", status: "nieczytelne", nip: NIP_A, link_id: L1 },
    { id: "q3", created_at: "2026-11-29T00:00:00Z", status: "blad", nip: null, link_id: L1 }, { id: "q4", created_at: "2026-11-30T11:00:00Z", status: "nowy", nip: null, link_id: L1 },
  ];
  const r = R.raport(dane({ skany: [s1, s2], log, akta, kolejka, kompletnosc: [{ nip: NIP_A, firma: "Firma A Testowa", osob: 3, osob_bez_skanow: 1, wymaganych: 8, jest: 6 }],
    historia: [{ dzien: "2026-11-28", nip: NIP_A, wymaganych: 8, jest: 4 }, { dzien: "2026-11-29", nip: NIP_A, wymaganych: 8, jest: 6 }] }));
  const k = r.kadry.find((x) => x.kto === "kadrowa@example.test")!, d = r.kadry.find((x) => x.kto === "druga@example.test")!;
  assertEquals([k.decyzji, k.przyjete_propozycja, k.odrzucone, k.mediana_czekania_h, k.akta_zatwierdzone], [2, 1, 1, 4, 1]);
  assertEquals([d.decyzji, d.poprawione, d.ponowne_odczyty, d.daty_do_rejestru, d.akta_dodane, d.mediana_czekania_h], [1, 1, 1, 1, 1, 24]);
  assert(!r.kadry.some((x) => x.kto === "auto"));
  assertEquals(r.kadry_dzienne, [{ dzien: "2026-11-20", kto: "kadrowa@example.test", decyzji: 2 }, { dzien: "2026-11-21", kto: "druga@example.test", decyzji: 1 }]);
  assertEquals(r.zaleglosci.wiek, { do_24h: 1, od_1_do_3_dni: 1, ponad_3_dni: 1 });
  assertEquals(r.zaleglosci.czeka_na_odczyt, 1);
  assertEquals(r.zaleglosci.wg_kadrowych.map((g) => [g.kadrowy, g.czeka, g.najstarszy_h]), [["KT", 2, 120], ["firma nieustalona", 1, 36]]);
  const fa = r.firmy.find((f) => f.nip === NIP_A)!;
  assertEquals([fa.otrzymane, fa.w_aktach, fa.kompletnosc_proc, fa.osob_bez_skanow, fa.trend], [1, 1, 75, 1, [{ dzien: "2026-11-28", proc: 50 }, { dzien: "2026-11-29", proc: 75 }]]);
  assertEquals(r.firmy.find((f) => f.nip === NIP_B)!.odrzucone_duplikaty, 1);
  assert(r.uwagi.some((u) => u.includes("strony Akta odczytano przed")));
});

Deno.test("kompletność firmy z karty: wymagane pozycje obecne / wszystkie, osoby bez skanów (bez archiwum)", () => {
  const osoby = [
    { dokumentow: 2, status: "zatrudniony", pozycje: [{ poziom: "wymagany", stan: "jest" }, { poziom: "wymagany", stan: "konczy_sie" }, { poziom: "wymagany", stan: "brak" }, { poziom: "zalecany", stan: "brak" }] },
    { dokumentow: 0, status: "zatrudniony", pozycje: [] }, { dokumentow: 0, status: "archiwum", pozycje: [] },
  ];
  assertEquals(R.kompletnoscFirmy(osoby), { osob: 3, osob_bez_skanow: 1, wymaganych: 3, jest: 2 });
});

Deno.test("automaty: podziały i daty do Rejestru — automatyczne obok ręcznych; filtr firmy; poza okresem nie liczone", () => {
  const s1 = skan({ status: "podzielony", decyzja: "auto" }), s2 = skan({ nip: NIP_B, status: "przyjety" });
  const w = (at: string, akcja: string, kto: string, skan_id: string | null, info: Any = null): R.Wpis => ({ at, skan_id, link_id: null, akcja, kto, info });
  const log = [
    w("2026-11-20T10:00:00Z", "podzielono", "system", s1.id, { auto: true, zakresy: [[1, 2], [3, 3]] }),
    w("2026-11-20T11:00:00Z", "podzielono", "kadrowa@example.test", s2.id, { zakresy: [[1, 1], [2, 2]] }),
    w("2026-11-20T12:00:00Z", "data_do_rejestru_auto", "system", s1.id, { przyczyna: "przyjecie", pole: "p_badania_do" }),
    w("2026-11-20T12:00:00Z", "data_do_rejestru_auto", "system", s2.id, { przyczyna: "przyjecie", pole: "p_karta_do" }),
    w("2026-11-21T12:00:00Z", "data_do_rejestru_auto", "system", null, { przyczyna: "zaleglosci", pole: "p_badania_do" }),
    w("2026-11-21T13:00:00Z", "data_do_rejestru", "kadrowa@example.test", null),
    w("2026-10-01T13:00:00Z", "data_do_rejestru_auto", "system", s1.id, { przyczyna: "przyjecie" }),
  ];
  const r = R.raport(dane({ skany: [s1, s2], log }));
  assertEquals(r.automaty, { podzialy_auto: 1, podzialy_recznie: 1, daty_do_rejestru_auto: 2, daty_do_rejestru_zalegle: 1, daty_do_rejestru_recznie: 1 });
  // the system is not a person of HR; the manual split stays with the person who did it
  assert(!r.kadry.some((x) => x.kto === "system"));
  assertEquals(r.kadry.find((x) => x.kto === "kadrowa@example.test")!.podzielone, 1);
  // one firm: only what is tied to its scans
  assertEquals(R.raport(dane({ skany: [s1, s2], log, filtr: { nip: NIP_A } })).automaty, { podzialy_auto: 1, podzialy_recznie: 0, daty_do_rejestru_auto: 1, daty_do_rejestru_zalegle: 0, daty_do_rejestru_recznie: 0 });
});
