// deno test supabase/functions/skany/przechowanie_test.ts   — fictional people and firms only
import { assert, assertEquals } from "jsr:@std/assert@1";
import * as P from "./przechowanie.ts";

const NIP = "5260001246";
const W = (o: Partial<P.Osoba> = {}): P.Osoba => ({ id: "w1", worker_name: "Jan Testowy", status: "archiwum", u_od: "2020-03-01", u_do: "2024-08-23", u_typ: "praca", p_pesel: "90010112345", z_nip: NIP, ...o });

Deno.test("daty: rok, koniec następnego miesiąca, 12 miesięcy, 29 lutego", () => {
  assertEquals([P.plusLat("2024-02-29", 1), P.plusLat("2024-08-23", 50), P.koniecNastMiesiaca("2034-12-31"), P.koniecNastMiesiaca("2035-01-15")], ["2025-02-28", "2074-08-23", "2035-01-31", "2035-02-28"]);
  assertEquals([P.plus12Mies("2035-01-31"), P.plus12Mies("2036-02-29"), P.plus12Mies("2035-03-10"), P.plusDni("2035-12-31", 31)], ["2036-01-31", "2037-02-28", "2036-03-10", "2036-01-31"]);
  assert(!P.dataOk("2024-02-30") && !P.dataOk("24-01-01") && P.dataOk("2024-02-29"));
});

Deno.test("art. 94 pkt 9b: 10 lat od końca roku ustania; odbiór do końca następnego miesiąca; potem zniszczenie w 12 miesięcy", () => {
  const w = W();
  const r = P.okresPrzechowania(w, null, [w], "2026-11-28");
  assertEquals([r.stan, r.etap, r.koniec, r.okres, r.okres_do, r.odbior_do, r.zniszczyc_od, r.zniszczyc_do, r.potwierdz], ["w_trakcie", "przechowywanie", "2024-08-23", "10", "2034-12-31", "2035-01-31", "2035-02-01", "2036-01-31", false]);
  assert(!r.mozna_wydac && !r.mozna_zniszczyc);
  assertEquals(P.okresPrzechowania(w, null, [], "2034-12-31").etap, "przechowywanie");
  const o = P.okresPrzechowania(w, null, [], "2035-01-01");
  assertEquals([o.etap, o.stan, o.mozna_wydac, o.mozna_zniszczyc], ["odbior", "w_trakcie", true, false]);
  assertEquals(P.okresPrzechowania(w, null, [], "2035-02-01").mozna_zniszczyc, false); // the period must be confirmed first
  const z = P.okresPrzechowania(w, { okres: "10" }, [], "2035-02-01");
  assertEquals([z.etap, z.stan, z.mozna_wydac, z.mozna_zniszczyc, z.uwagi.length], ["do_zniszczenia", "do_zniszczenia", true, true, 0]);
  assert(P.okresPrzechowania(w, null, [], "2036-02-01").uwagi.some((u) => u.includes("Termin zniszczenia minął")));
  // the end HR entered wins over the contract's end; the employer's other record of the same person (art. 94⁵)
  assertEquals(P.okresPrzechowania(w, { koniec: "2025-01-10" }, [], "2026-11-28").okres_do, "2035-12-31");
  const ponownie = W({ id: "w2", u_od: "2026-01-05", u_do: "2026-06-30" });
  const g = P.okresPrzechowania(w, null, [w, ponownie], "2026-11-28");
  assertEquals([g.koniec, g.koniec_zrodlo, g.okres_do], ["2026-06-30", "ponowne", "2036-12-31"]);
  assertEquals(P.okresPrzechowania(w, null, [W({ id: "w3", status: "zatrudniony", u_do: null })], "2026-11-28").etap, "zatrudnienie");
  assertEquals(P.okresPrzechowania(w, null, [W({ id: "w4", status: "zatrudniony", z_nip: "1132191233" })], "2026-11-28").etap, "przechowywanie"); // another employer
});

Deno.test("bez ustania: zatrudniony, archiwum bez daty końca, umowa bezterminowa", () => {
  assertEquals(P.okresPrzechowania(W({ status: "zatrudniony" }), null, [], "2040-01-01").etap, "zatrudnienie");
  assertEquals(P.okresPrzechowania(W({ u_do: "" }), null, [], "2040-01-01").etap, "brak_daty");
  assertEquals(P.okresPrzechowania(W({ u_bezterminowo: true }), null, [], "2040-01-01").etap, "brak_daty");
  assertEquals(P.okresPrzechowania(W({ u_bezterminowo: true }), { koniec: "2027-05-31" }, [], "2040-01-01").okres_do, "2037-12-31");
  // a date HR entered ends the employment even before the record went to the archive
  assertEquals(P.okresPrzechowania(W({ status: "zatrudniony" }), { koniec: "2026-10-31" }, [], "2026-11-28").okres_do, "2036-12-31");
});

Deno.test("zatrudnienie sprzed 2019: do potwierdzenia (50 lat), RIA — 10 lat od roku raportu, sprzed 1999 tylko 50", () => {
  const w = W({ u_od: "2010-05-01", u_do: "2020-04-30" });
  const r = P.okresPrzechowania(w, null, [], "2026-11-28");
  assertEquals([r.okres, r.potwierdz, r.okres_do], ["50", true, "2070-04-30"]);
  assert(r.uwagi[0].includes("sprzed 2019"));
  assertEquals(P.okresPrzechowania(w, { okres: "10_ria", ria_rok: 2019 }, [], "2026-11-28").okres_do, "2030-12-31"); // the later of the report and the end
  assertEquals(P.okresPrzechowania(w, { okres: "10_ria", ria_rok: 2021 }, [], "2026-11-28").okres_do, "2031-12-31");
  assertEquals(P.okresPrzechowania(w, { okres: "10" }, [], "2026-11-28").potwierdz, false);
  // RIA does not cover employment from before 1999
  const s = P.okresPrzechowania(W({ u_od: "1995-01-01", u_do: "2020-04-30" }), { okres: "10_ria", ria_rok: 2019 }, [], "2026-11-28");
  assertEquals([s.okres, s.okres_do], ["50", "2070-04-30"]);
  // no start date in the Rejestr: also to confirm; unconfirmed is never destroyed
  const n = P.okresPrzechowania(W({ u_od: "", u_do: "2019-03-31" }), null, [], "2080-01-01");
  assertEquals([n.potwierdz, n.etap, n.mozna_zniszczyc], [true, "do_zniszczenia", false]);
});

Deno.test("art. 94⁴: strona postępowania wstrzymuje do prawomocnego końca (nie krócej niż 9b); wiadomość o sprawie +12 miesięcy i zawiadomienie", () => {
  const w = W();
  const s = P.okresPrzechowania(w, { wstrzymanie: "strona", wstrzymanie_powod: "sygn. akt IV P 1/26 (fikcyjna)" }, [], "2040-01-01");
  assertEquals([s.stan, s.etap, s.mozna_zniszczyc, s.mozna_wydac], ["wstrzymane", "wstrzymane", false, false]);
  assertEquals(P.okresPrzechowania(w, { wstrzymanie: "strona", postepowanie_koniec: "2030-06-01" }, [], "2040-01-01").okres_do, "2034-12-31");
  const d = P.okresPrzechowania(w, { wstrzymanie: "strona", postepowanie_koniec: "2036-03-15" }, [], "2036-03-20");
  assertEquals([d.okres_do, d.odbior_do, d.zniszczyc_od, d.etap], ["2036-03-15", "2036-04-30", "2036-05-01", "odbior"]);
  const m = P.okresPrzechowania(w, { wstrzymanie: "wiadomosc", wstrzymanie_powod: "pozew (fikcyjny)" }, [], "2036-01-02");
  assertEquals([m.okres_do, m.etap, m.zniszczyc_od, m.mozna_zniszczyc, m.mozna_wydac], ["2035-12-31", "zawiadomienie", null, false, true]);
  assertEquals(P.okresPrzechowania(w, { wstrzymanie: "wiadomosc" }, [], "2035-12-31").etap, "przechowywanie");
  const z = P.okresPrzechowania(w, { wstrzymanie: "wiadomosc", zawiadomiono: "2036-01-10" }, [], "2036-02-09");
  assertEquals([z.odbior_do, z.zniszczyc_od, z.etap], ["2036-02-09", "2036-02-10", "odbior"]);
  assertEquals(P.okresPrzechowania(w, { wstrzymanie: "wiadomosc", zawiadomiono: "2036-01-10", okres: "10" }, [], "2036-02-10").mozna_zniszczyc, true);
  assert(P.okresPrzechowania(w, { wstrzymanie: "wiadomosc", zawiadomiono: "2035-06-01" }, [], "2036-02-10").uwagi.some((u) => u.includes("przed końcem")));
});

Deno.test("wniosek o wydanie blokuje zniszczenie; stan końcowy; zleceniobiorca — art. 125a", () => {
  const w = W();
  const r = P.okresPrzechowania(w, { wniosek_wydania: "2035-01-20" }, [], "2035-03-01");
  assertEquals([r.mozna_zniszczyc, r.mozna_wydac], [false, true]);
  assert(r.blokada.includes("prosił o wydanie"));
  assertEquals(P.okresPrzechowania(w, { stan: "zniszczono" }, [], "2035-03-01").stan, "zniszczono");
  assertEquals(P.okresPrzechowania(w, { stan: "wydano" }, [], "2035-03-01").etap, "wydano");
  const z = P.okresPrzechowania(W({ u_typ: "zlecenie" }), null, [], "2026-11-28");
  assertEquals([z.umowa, z.okres_do], ["zlecenie", "2034-12-31"]);
  assert(z.podstawa.includes("125a"));
});

Deno.test("pola z formularza: daty, okres, RIA, powód; co wymaga uprawnienia do niszczenia", () => {
  assertEquals((P.polaPrzechowania({ koniec: "2024-02-30" }) as { error: string }).error, "Nieprawidłowa data.");
  assertEquals((P.polaPrzechowania({ okres: "15" }) as { error: string }).error, "Nieznany okres przechowywania.");
  assertEquals((P.polaPrzechowania({ okres: "10_ria" }) as { error: string }).error, "Wpisz rok złożenia raportu informacyjnego ZUS RIA.");
  assertEquals((P.polaPrzechowania({ wstrzymanie: "strona" }) as { error: string }).error, "Wpisz powód wstrzymania (np. sygnatura sprawy, sąd).");
  const a = P.polaPrzechowania({ wstrzymanie: "strona", wstrzymanie_powod: "  sygn.   X  ", wniosek_wydania: "2035-01-02" });
  assert(a.ok); assertEquals([a.pola.wstrzymanie_powod, a.wazne], ["sygn. X", []]);
  const b = P.polaPrzechowania({ okres: "10", koniec: "2024-08-23", wstrzymanie: null, wniosek_wydania: "" });
  assert(b.ok); assertEquals(b.wazne.sort(), ["koniec", "okres", "wniosek_wydania", "wstrzymanie"]);
});

Deno.test("nazwisko do potwierdzenia, zadanie bez treści akt, protokół z liczbami", () => {
  assert(P.zgodneNazwisko(" testowy ", { worker_name: "Jan Testowy" }) && !P.zgodneNazwisko("Testow", { worker_name: "Jan Testowy" }));
  assert(P.zgodneNazwisko("Żółć-Przykładowa", { worker_name: "Anna X", p_nazwisko: "Żółć-Przykładowa" }) && !P.zgodneNazwisko("Zolc-Przykladowa", { p_nazwisko: "Żółć-Przykładowa" }));
  assert(!P.zgodneNazwisko("", { worker_name: "" }));
  const r = P.okresPrzechowania(W(), null, [], "2035-03-01");
  const z = P.zadanieOkresu("w1", "Jan Testowy", "TEST PORTALU Przykładowa Sp. z o.o.", r, "2035-03-01");
  assertEquals([z.klucz, z.tytul, z.termin], ["akta_okres:w1:do_zniszczenia:2035-02-01", "Akta osobowe: teczka do zniszczenia lub wydania — J. T. (TEST PORTALU Przykładowa Sp. z o.o.)", "2035-03-31"]);
  assert(!z.tytul.includes("Testowy") && z.opis.includes("art. 94⁷"));
  const p = P.protokol({ rodzaj: "zniszczenie", kto: "kadrowa@example.test", w: { ...W(), z_nazwa: "TEST PORTALU Przykładowa Sp. z o.o." }, r, podczesci: 1,
    docs: [{ czesc: "A", status: "przypisany" }, { czesc: "B", status: "przypisany" }, { czesc: "B", status: "przypisany" }, { czesc: "B", status: "zrodlo" }] });
  assertEquals([p.dokumentow, p.plikow, p.czesci, p.zatrudnienie_od, p.zatrudnienie_do, p.okres_do, p.nip], [3, 4, { A: 1, B: 2 }, "2020-03-01", "2024-08-23", "2034-12-31", NIP]);
  assert(p.podstawa.startsWith("art. 94⁷ § 1") && !JSON.stringify(p).includes("90010112345"), "bez PESEL");
});
