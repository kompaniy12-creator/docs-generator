// deno test supabase/functions/rozliczenia/logic_test.ts
// The billing rules without a database. Fictional people and firms only.
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  type Cena, cenaNa, czytajCene, czytajIlosc, fakturaWfirma, grosze, type Istniejaca, type Karta, klientKarty, korekta, kwotyLinii, miesiac,
  oknoSynchronizacji, opisFlag, okres, pierwszyRoboczy, sumy, synchronizuj, udzialPartnera, wylicz, type Wyliczona, zl,
} from "./logic.ts";
import "../asystent/ksieg-terminy.js";

// deno-lint-ignore no-explicit-any
const KT = (globalThis as any).KsiegTerminy;
const A = "5260001246", B = "1234567802";
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CENNIK: Cena[] = [
  { usluga: "obsluga", klient: null, netto: 50, vat_stawka: 23, od: "2026-01-01", do: null },
  { usluga: "zatrudnienie", klient: null, netto: 50, vat_stawka: 23, od: "2026-01-01", do: null },
  { usluga: "uop", klient: null, netto: 80, vat_stawka: 23, od: "2026-02-01", do: null },
  { usluga: "powiadomienie", klient: null, netto: 100, vat_stawka: 23, od: "2026-01-01", do: null },
  { usluga: "oswiadczenie", klient: null, netto: 150, vat_stawka: 23, od: "2026-01-01", do: null },
  { usluga: "zezwolenie", klient: null, netto: 250, vat_stawka: 23, od: "2026-01-01", do: null },
];
const karta = (n: number, p: Record<string, unknown>, status = "zatrudniony", created_at = "2026-01-01T00:00:00Z"): Karta =>
  ({ id: ID(n), status, created_at, worker_name: null, payload: { z_nip: A, p_imiona: "Jan", p_nazwisko: "Testowy" + n, p_obywatelstwo: "polskie", k_zus: "2026-01-02", ...p } });
const ile = (l: Wyliczona[], u: string, kl = A) => l.filter((x) => x.usluga === u && x.klient === kl).length;
const licz = (m: string, karty: Karta[], extra: Partial<Parameters<typeof wylicz>[0]> = {}) => wylicz({ miesiac: m, karty, zadania: [], cennik: CENNIK, ...extra });

Deno.test("miesiąc: granice, luty przestępny, zły format", () => {
  assertEquals(miesiac("2026-11"), { m: "2026-11", od: "2026-11-01", do: "2026-11-30" });
  assertEquals(miesiac("2028-02")!.do, "2028-02-29");
  assertEquals(miesiac("2026-02")!.do, "2026-02-28");
  for (const z of ["2026-13", "2026-1", "26-11", "", null, "2026-11-01"]) assertEquals(miesiac(z), null);
});

Deno.test("obsługa: co najmniej jeden dzień w miesiącu — granice, środek miesiąca, bezterminowo, przez kilka miesięcy", () => {
  const k = [
    karta(1, { u_od: "2026-11-30" }),                                   // starts on the last day
    karta(2, { u_od: "2026-10-01", u_do: "2026-11-01" }),               // ends on the first day
    karta(3, { u_od: "2026-10-01", u_do: "2026-10-31" }),               // ended before
    karta(4, { u_od: "2026-12-01" }),                                   // starts after
    karta(5, { u_od: "2026-11-10", u_do: "2026-11-12" }),               // three days in the middle
    karta(6, { u_od: "2026-01-01", u_bezterminowo: true, u_do: "2026-03-01" }), // open-ended wins over a stale end
    karta(7, { u_od: "2026-09-15", u_do: "2027-02-28" }),               // spans months
    karta(8, { u_od: "2026-05-01" }, "archiwum"),                       // archived without an end and without the date of archiving: open
    karta(9, { u_od: "2026-05-01", _archiwum: { at: "2026-10-08T10:00:00Z" } }, "archiwum"), // archived 8.10: ended then
  ];
  const l = licz("2026-11", k).linie.filter((x) => x.usluga === "obsluga").map((x) => x.zgloszenie_id).sort();
  assertEquals(l, [ID(1), ID(2), ID(5), ID(6), ID(7), ID(8)]);
  // the same card month after month: once per month, each month its own key
  const dec = licz("2026-12", [k[6]]).linie, jan = licz("2027-01", [k[6]]).linie;
  assertEquals([dec[0].klucz, jan[0].klucz], [`obsluga:${ID(7)}:2026-12`, `obsluga:${ID(7)}:2027-01`]);
  assertEquals(okres(k[8]), { od: "2026-05-01", do: "2026-10-08", blad: null });
});

Deno.test("zatrudnienie i umowa o pracę: w miesiącu początku, raz na kartę; tryb UoP miesięczny i jednorazowy", () => {
  const k = [karta(1, { u_od: "2026-11-03", u_typ: "praca" }), karta(2, { u_od: "2026-11-20", u_typ: "zlecenie" }), karta(3, { u_od: "2026-10-31", u_typ: "praca" })];
  const mies = licz("2026-11", k, { uop: "miesiecznie" }).linie;
  assertEquals([ile(mies, "zatrudnienie"), ile(mies, "uop"), ile(mies, "obsluga")], [2, 2, 1]); // UoP workers billed at the UoP rate instead of obsluga
  assertEquals(mies.find((x) => x.usluga === "uop" && x.zgloszenie_id === ID(1))!.cena_netto, "80.00");
  const jedn = licz("2026-11", k, { uop: "przy_zatrudnieniu" }).linie;
  assertEquals([ile(jedn, "zatrudnienie"), ile(jedn, "uop"), ile(jedn, "obsluga")], [2, 1, 3]);
  assertEquals(jedn.find((x) => x.usluga === "uop")!.klucz, `uop:${ID(1)}:2026-11-03`);
  assertEquals(jedn.find((x) => x.usluga === "zatrudnienie" && x.zgloszenie_id === ID(1))!.klucz, `zatrudnienie:${ID(1)}:2026-11-03`);
  // the next month: no second hiring
  assertEquals(ile(licz("2026-12", k).linie, "zatrudnienie"), 0);
  // all keys of one run are distinct
  const kl = mies.map((x) => x.klucz);
  assertEquals(new Set(kl).size, kl.length);
});

Deno.test("zatrudnienie: każda karta ze startem w miesiącu — import z wFirma i przedłużenie też; ten sam start nigdy dwa razy", () => {
  const stara = karta(1, { u_od: "2026-03-01", u_do: "2026-10-31", p_pesel: "85010112345" });
  const nowa = karta(2, { u_od: "2026-11-01", p_pesel: "85010112345" }); // renewal: a new card of the same person
  const imp = karta(3, { u_od: "2026-11-15", _import: { zrodlo: "wfirma" }, p_obywatelstwo: undefined });
  const r = licz("2026-11", [stara, nowa, imp]);
  assertEquals(r.linie.filter((x) => x.usluga === "zatrudnienie").map((x) => x.klucz).sort(), [`zatrudnienie:${ID(2)}:2026-11-01`, `zatrudnienie:${ID(3)}:2026-11-15`]);
  assert(r.flagi.some((f) => f.rodzaj === "ponowne_zatrudnienie" && f.zgloszenie_id === ID(2) && f.tekst.startsWith("Informacja")));
  // a new start date on the same card in a later month: a new hiring
  const dalej = { ...nowa, payload: { ...nowa.payload, u_od: "2027-02-01" } };
  assertEquals(licz("2027-02", [dalej]).linie.filter((x) => x.usluga === "zatrudnienie").map((x) => x.klucz), [`zatrudnienie:${ID(2)}:2027-02-01`]);
  // the same start, already billed in November: not billed again by December's run
  const w = licz("2026-11", [nowa]).linie.filter((x) => x.usluga === "zatrudnienie");
  const s = synchronizuj({ miesiac: "2026-12", wyliczone: w, istniejace: [ist({ id: "z", miesiac: "2026-11-01", usluga: "zatrudnienie", klucz: w[0].klucz })], statusy: {} });
  assertEquals(s.dodaj, []);
});

Deno.test("nic nie jest zgadywane: nowe zgłoszenie, brak daty, daty odwrócone, brak ceny — zgłoszone, nie policzone", () => {
  const k = [karta(1, { u_od: "2026-11-05" }, "nowe"), karta(2, {}), karta(3, { u_od: "2026-11-10", u_do: "2026-11-01" }), karta(4, { u_od: "2026-01-10", u_typ: "praca" })];
  const r = licz("2026-11", k);
  assertEquals(r.linie.filter((x) => [ID(1), ID(2), ID(3)].includes(x.zgloszenie_id)), []);
  const fl = r.flagi.map((f) => f.rodzaj);
  for (const f of ["nowe_zgloszenie", "brak_daty", "daty_odwrotne"]) assert(fl.includes(f), f);
  // a UoP worker in January 2026: no UoP price yet (from 1.02.2026) -> reported, not billed at another price
  const jan = licz("2026-01", [k[3]]);
  assertEquals(ile(jan.linie, "uop") + ile(jan.linie, "obsluga"), 0);
  assert(jan.flagi.some((f) => f.rodzaj === "brak_ceny"));
});

Deno.test("legalizacja: k_pup, zamówienia wykonane w miesiącu; otwarte zamówienie tylko zgłoszone; brak ZUS i powiadomienia zgłoszone", () => {
  const k = [
    karta(1, { u_od: "2026-10-01", k_pup: "2026-11-04" }),
    karta(2, { u_od: "2026-10-01", zamow_praca: { k: "oswiadczenie" } }),
    karta(3, { u_od: "2026-10-01", zamow_praca: { k: "zezwolenie_a" } }),
    karta(4, { u_od: "2026-10-01", zamow_praca: { k: "powiadomienie" } }),
    karta(5, { u_od: "2026-11-02", p_obywatelstwo: "ukraińskie", k_zus: undefined }),
    karta(6, { u_od: "2026-10-01", k_pup: "2026-11-04", praca_sami: true }),   // the client filed it himself
  ];
  const zad = [
    { klucz: `zamow_praca:${ID(2)}`, status: "zrobione", done_at: "2026-11-15T12:00:00Z" },
    { klucz: `zamow_praca:${ID(3)}`, status: "nowe", done_at: null },
    { klucz: `zamow_praca:${ID(4)}`, status: "zrobione", done_at: "2026-12-01T08:00:00Z" },
  ];
  const r = licz("2026-11", k, { zadania: zad });
  assertEquals([ile(r.linie, "powiadomienie"), ile(r.linie, "oswiadczenie"), ile(r.linie, "zezwolenie")], [1, 1, 0]);
  const fl = (n: number) => r.flagi.filter((f) => f.zgloszenie_id === ID(n)).map((f) => f.rodzaj).sort();
  assertEquals(fl(3), ["zamowienie_otwarte"]);
  assertEquals(fl(5), ["brak_zus", "ua_bez_powiadomienia"]);
  assertEquals(ile(licz("2026-12", k, { zadania: zad }).linie, "powiadomienie"), 1); // done on 1.12 -> December
});

Deno.test("klient: NIP pracodawcy albo nazwa:…; firma bez NIP i firma bez pozycji zgłoszone", () => {
  assertEquals(klientKarty({ z_nip: "526-000-12-46" }), A);
  assertEquals(klientKarty({ z_nip: "", z_nazwa: "  Przykładowa   Firma " }), "nazwa:przykładowa firma");
  assertEquals(klientKarty({}), null);
  const r = licz("2026-11", [karta(1, { z_nip: "", z_nazwa: "Bez Nipu", u_od: "2026-01-01" }), karta(2, { z_nip: B, u_od: "2026-01-01", u_do: "2026-03-31" })]);
  assert(r.flagi.some((f) => f.rodzaj === "brak_nip" && f.klient === "nazwa:bez nipu"));
  assert(r.flagi.some((f) => f.rodzaj === "klient_bez_pozycji" && f.klient === B));
});

Deno.test("cennik: ważność dat, cena klienta wygrywa z ogólną", () => {
  const c: Cena[] = [...CENNIK, { usluga: "obsluga", klient: B, netto: 45, vat_stawka: 23, od: "2026-06-01", do: "2026-12-31" },
    { usluga: "zatrudnienie", klient: null, netto: 60, vat_stawka: 23, od: "2027-01-01", do: null }];
  c[1] = { ...c[1], do: "2026-12-31" };
  assertEquals(cenaNa(c, "obsluga", B, "2026-05-31")!.netto, 50);
  assertEquals(cenaNa(c, "obsluga", B, "2026-06-01")!.netto, 45);
  assertEquals(cenaNa(c, "obsluga", A, "2026-06-01")!.netto, 50);
  assertEquals(cenaNa(c, "obsluga", B, "2027-01-01")!.netto, 50);
  assertEquals(cenaNa(c, "zatrudnienie", A, "2026-12-31")!.netto, 50);
  assertEquals(cenaNa(c, "zatrudnienie", A, "2027-01-01")!.netto, 60);
  assertEquals(cenaNa(c, "uop", A, "2026-01-31"), null);
  // the line takes the price of its own day
  const l = wylicz({ miesiac: "2026-11", karty: [karta(1, { z_nip: B, u_od: "2026-01-01" })], zadania: [], cennik: c }).linie;
  assertEquals(l[0].cena_netto, "45.00");
});

Deno.test("kwoty: grosze, VAT od każdej pozycji, suma = suma pozycji, udział partnera", () => {
  assertEquals(grosze("50"), 5000); assertEquals(grosze(0.125), 13); assertEquals(grosze("0,05"), 5); assert(Number.isNaN(grosze("abc")));
  assertEquals(kwotyLinii(1, 50, 23), { netto: 5000, vat: 1150, brutto: 6150 });
  assertEquals(kwotyLinii(1, "0.05", 23), { netto: 5, vat: 1, brutto: 6 });   // 1.15 gr -> 1 gr
  assertEquals(kwotyLinii(3, "0.05", 23), { netto: 15, vat: 3, brutto: 18 }); // 3.45 gr -> 3 gr
  assertEquals(kwotyLinii(1, "0.10", 23), { netto: 10, vat: 2, brutto: 12 }); // 2.3 gr -> 2 gr
  assertEquals(kwotyLinii("1.5", "33.33", 23), { netto: 5000, vat: 1150, brutto: 6150 }); // 49.995 -> 50.00
  // ten lines of 0.05: per-line VAT 10 × 1 gr = 10 gr, not round(23 % of 50 gr) = 12 gr
  const l = Array.from({ length: 10 }, () => ({ ilosc: 1, cena_netto: "0.05", vat_stawka: 23 }));
  assertEquals(sumy(l), { netto: 50, vat: 10, brutto: 60 });
  assertEquals(sumy([...l, { ilosc: 1, cena_netto: 100, vat_stawka: 23, wylaczona: true }]).netto, 50);
  assertEquals(udzialPartnera(61500, 50), 30750);
  assertEquals(udzialPartnera(5, 50), 3);
  assertEquals(zl(12345), "123.45");
  assertEquals([czytajIlosc("2"), czytajIlosc("0"), czytajIlosc("-1"), czytajIlosc("1,5")], ["2.00", null, null, "1.50"]);
  assertEquals([czytajCene("50"), czytajCene("12,345"), czytajCene("-1"), czytajCene("0")], ["50.00", null, null, "0.00"]);
});

const ist = (o: Partial<Istniejaca>): Istniejaca => ({ id: "x", klient: A, miesiac: "2026-11-01", usluga: "obsluga", klucz: "k", zrodlo: "auto", cena_netto: "50.00", vat_stawka: 23, osoba: "Jan Testowy1", zmieniona_powod: null, wylaczona: false, ...o });
Deno.test("przeliczenie: idempotentne; dodaje nowe, usuwa auto bez źródła, nie rusza ręcznych i zmienionych; zamknięty miesiąc nietknięty", () => {
  const w = licz("2026-11", [karta(1, { u_od: "2026-11-03" }), karta(2, { u_od: "2026-01-01" })]).linie;
  const s1 = synchronizuj({ miesiac: "2026-11", wyliczone: w, istniejace: [], statusy: {} });
  assertEquals([s1.dodaj.length, s1.zmien.length, s1.usun.length], [3, 0, 0]);
  // after writing them: nothing more to do
  const zapisane = s1.dodaj.map((x, i) => ist({ id: "id" + i, klient: x.klient, usluga: x.usluga, klucz: x.klucz, cena_netto: x.cena_netto, osoba: x.osoba }));
  const s2 = synchronizuj({ miesiac: "2026-11", wyliczone: w, istniejace: zapisane, statusy: {} });
  assertEquals([s2.dodaj.length, s2.zmien.length, s2.usun.length], [0, 0, 0]);
  // source gone: the auto line goes, a manual one stays, an adjusted one stays and is reported
  const stare = [ist({ id: "a", klucz: "obsluga:gone:2026-11" }), ist({ id: "b", klucz: "reczna:1", zrodlo: "reczna" }), ist({ id: "c", klucz: "obsluga:gone2:2026-11", zmieniona_powod: "rabat" })];
  const s3 = synchronizuj({ miesiac: "2026-11", wyliczone: w, istniejace: [...zapisane, ...stare], statusy: {} });
  assertEquals(s3.usun, ["a"]);
  assert(s3.flagi.some((f) => f.rodzaj === "zrodlo_zniknelo"));
  // a new price: an untouched auto line follows, an adjusted one keeps the staff's price
  const drozej = w.map((x) => ({ ...x, cena_netto: "55.00" }));
  const s4 = synchronizuj({ miesiac: "2026-11", wyliczone: drozej, istniejace: [...zapisane.slice(0, 2), { ...zapisane[2], zmieniona_powod: "uzgodniono" }], statusy: {} });
  assertEquals(s4.zmien.map((z) => z.id).sort(), ["id0", "id1"]);
  // approved month: no change at all, only listed as closed
  const s5 = synchronizuj({ miesiac: "2026-11", wyliczone: w, istniejace: stare, statusy: { [A]: "zatwierdzony" } });
  assertEquals([s5.dodaj.length, s5.zmien.length, s5.usun.length, s5.zamkniete], [0, 0, 0, [A]]);
  // …and the correction says what would change
  assertEquals(korekta({ miesiac: "2026-11", klient: A, wyliczone: w, istniejace: stare }), { dodac: 3, usunac: 1, zmienic: 0 });
  assertEquals(korekta({ miesiac: "2026-11", klient: A, wyliczone: w, istniejace: zapisane }), null);
  // the same one-off service already billed in another month: never twice
  const zatr = w.find((x) => x.usluga === "zatrudnienie")!;
  const s6 = synchronizuj({ miesiac: "2026-11", wyliczone: [zatr], istniejace: [ist({ id: "o", miesiac: "2026-10-01", usluga: "zatrudnienie", klucz: zatr.klucz })], statusy: {} });
  assertEquals(s6.dodaj, []);
  assert(s6.flagi.some((f) => f.rodzaj === "w_innym_miesiacu"));
});

Deno.test("okno synchronizacji i pierwszy dzień roboczy", () => {
  assertEquals(oknoSynchronizacji("2026-12-04", "2026-11"), ["2026-11", "2026-12"]);
  assertEquals(oknoSynchronizacji("2026-11-20", "2026-11"), ["2026-11"]);
  assertEquals(oknoSynchronizacji("2027-01-02", "2026-11", ["2026-11", "2026-10"]), ["2026-11", "2026-12", "2027-01"]);
  assertEquals(pierwszyRoboczy("2027-01", KT.czyWolny), "2027-01-04"); // 1.01 holiday, 2–3 weekend
  assertEquals(pierwszyRoboczy("2026-12", KT.czyWolny), "2026-12-01");
  assertEquals(pierwszyRoboczy("2026-11", KT.czyWolny), "2026-11-02"); // 1.11 Sunday + holiday
});

Deno.test("wFirma: faktura robocza (normal_draft), bez wysyłki, pozycje zgrupowane, wyłączone pominięte", () => {
  const b = fakturaWfirma({ miesiac: "2026-11", kontrahentId: "77", dzis: "2026-12-04", idZewn: "td-rk-" + A + "-2026-11", uwagi: "gotówka", linie: [
    { usluga: "obsluga", ilosc: 1, cena_netto: "50.00", vat_stawka: 23 }, { usluga: "obsluga", ilosc: 1, cena_netto: "50.00", vat_stawka: 23 },
    { usluga: "uop", ilosc: 1, cena_netto: "80.00", vat_stawka: 23 }, { usluga: "dodatkowe", ilosc: 2, cena_netto: "30.00", vat_stawka: 23, opis: "Szkolenie BHP" },
    { usluga: "obsluga", ilosc: 1, cena_netto: "50.00", vat_stawka: 23, wylaczona: true }] });
  const inv = b.invoices["0"].invoice;
  assertEquals([inv.type, inv.auto_send, inv.price_type, inv.disposaldate, inv.contractor.id], ["normal_draft", 0, "netto", "2026-11-30", "77"]);
  assert(inv.description.includes("11.2026") && inv.description.includes("gotówka"));
  // deno-lint-ignore no-explicit-any
  const poz = Object.values(inv.invoicecontents as Record<string, any>).map((x) => x.invoicecontent);
  assertEquals(poz.map((p) => [p.count, p.price, p.vat]), [["2.00", "50.00", "23"], ["1.00", "80.00", "23"], ["2.00", "30.00", "23"]]);
  assert(poz[2].name.startsWith("Szkolenie BHP"));
  assertEquals((b.invoices["0"].invoice as Record<string, unknown>).paymentdate, "2026-12-11"); // 7 days from 04.12
  assertThrows(() => fakturaWfirma({ miesiac: "zly", kontrahentId: "1", dzis: "2026-12-04", idZewn: "x", linie: [] }));
});

Deno.test("treść zadania: klient i liczba uwag, bez danych osobowych", () => {
  const t = opisFlag([{ klient: A, rodzaj: "brak_zus", osoba: "Jan Testowy", tekst: "" }, { klient: A, rodzaj: "brak_zus", tekst: "" }, { klient: "nazwa:bez nipu", rodzaj: "brak_nip", tekst: "" }], new Map([[A, "Przykładowa Sp. z o.o."]]));
  assertEquals(t, "• bez nipu: pracownicy firmy bez NIP 1\n• Przykładowa Sp. z o.o.: zatrudnienia bez zgłoszenia ZUS 2");
  assert(!t.includes("Jan"));
});

Deno.test("raport: kopia modułu raportu w funkcji jest identyczna z /rozliczenia-raport.js portalu; e-mail mówi o fakturze", async () => {
  const tu = await Deno.readTextFile(new URL("./rozliczenia-raport.js", import.meta.url)), zrodlo = await Deno.readTextFile(new URL("../../../rozliczenia-raport.js", import.meta.url));
  assertEquals(tu, zrodlo, "skopiuj ponownie: cp rozliczenia-raport.js supabase/functions/rozliczenia/");
  const { mailRaportu, raportKlienta } = await import("./raport.ts");
  const z = mailRaportu({ firma: "Alfa <b>Testowa</b>", miesiac: "2026-11", netto: 10000, vat: 2300, brutto: 12300, faktura: "FV/1/11/2026" });
  assert(z.text.includes("Faktura nr FV/1/11/2026") && z.html.includes("Faktura nr FV/1/11/2026") && z.html.includes("Alfa &#60;b&#62;Testowa"));
  const bez = mailRaportu({ firma: "Alfa", miesiac: "2026-11", netto: 0, vat: 0, brutto: 0, faktura: null });
  assert(bez.text.includes("w przygotowaniu") && bez.text.includes("123,00") === false);
  const r = raportKlienta({ firma: "Alfa", nip: "5260001246", miesiac: "2026-11", dzis: "2026-12-04", pozycje: [{ usluga: "obsluga", osoba: "Jan Testowy", ilosc: "1.00", cena_netto: "50.00", netto: "50.00", vat: "11.50", brutto: "61.50" }, { usluga: "obsluga", osoba: "Ukryty Testowy", ilosc: "1.00", cena_netto: "50.00", netto: "50.00", vat: "11.50", brutto: "61.50", wylaczona: true }] });
  assert(r.includes("Jan Testowy") && !r.includes("Ukryty") && r.includes("data:image/png;base64,") && !/<script|src="https?:/.test(r));
});
