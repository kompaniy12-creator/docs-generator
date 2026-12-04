// deno test -A supabase/functions/autokontrola/logic_test.ts
// The rules of the shadow check, one by one, on fictional submissions (made-up people and firms; identifiers carry
// correct check digits only where a test needs a valid one). Nothing here touches a database.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { BEZ_POBYTU, blokPola, cudzoziemiec, type Kontekst, nipOk, nrbOk, odcisk, peselOk, porownaj, REGULY, sprawdz, stawkaNa, WERSJA_REGUL, type Wynik, type Zmiana } from "./logic.ts";
import "../../../zatrudnienie-karta.js";

// deno-lint-ignore no-explicit-any
type Any = any;
const KARTA = (globalThis as Any).ZatrudnienieKarta;

function pesel(base10: string) { const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]; let s = 0; for (let i = 0; i < 10; i++) s += w[i] * +base10[i]; return base10 + ((10 - s % 10) % 10); }
function nrb(bban24: string) { const m = (n: string) => { let r = 0; for (const c of n) r = (r * 10 + +c) % 97; return r; }; return String(98 - m(bban24 + "252100")).padStart(2, "0") + bban24; }
const PESEL = pesel("9001011234"); // 1990-01-01
const KONTO = nrb("109010140000071219812874");
const NIP = "5260001246";
// Monday 2026-12-07 09:00 Warsaw: a start on 2026-12-14 leaves the ZUS deadline far away
const TERAZ = new Date("2026-12-07T08:00:00Z");

const BAZA = {
  u_typ: "zlecenie", u_stanowisko: "magazynier", u_miejsce: "Testowo, ul. Fikcyjna 1", u_od: "2026-12-14", u_do: "2027-05-31", u_bezterminowo: false,
  u_stawka: "32,00", u_minimalna: false, u_jedn: "godz", u_godziny: "", u_godziny_zmienne: true,
  z_nazwa: "Przykładowa Sp. z o.o.", z_nip: NIP, z_ulica: "ul. Fikcyjna 1", z_kod: "00-950", z_miasto: "Testowo", z_email: "biuro@example.com",
  p_imiona: "Jan", p_nazwisko: "Testowy", p_obywatelstwo: "polskie", p_dataur: "1990-01-01", p_miejsceur: "Testowo", p_pesel: PESEL, p_nopesel: false,
  p_doc_typ: "dowód osobisty", p_dowod: "ABC123456", a_ulica: "Przykładowa", a_nrdom: "12", a_kod: "00-001", a_miejscowosc: "Testowo", m_same: true,
  p_email: "jan.testowy@example.com", p_telefon: "+48 500 000 000", p_gotowka: false, p_konto: KONTO, p_nfz: "Mazowiecki OW NFZ", p_us: "US Testowo",
  r_has: false, r_dodatkowi: [], zamow_praca: null, praca_sami: false,
  documents: [{ cat: "tozsamosc", label: "Paszport", path: "f1/tozsamosc/1.jpg", name: "skan.jpg" }],
  potw_skany: "2026-12-07T07:00:00Z", potw_rodo: "2026-12-07T07:00:00Z",
};
const KT: Kontekst = { teraz: TERAZ, klient: { znany: true, status: "obslugiwany", email: true }, blokada: false, wzory: [], inne: [], zrodlo: "formularz" };
const chk = (p: Record<string, unknown>, k: Partial<Kontekst> = {}, id = "z-1") => sprawdz({ id, status: "nowe", payload: { ...BAZA, ...p } }, { ...KT, ...k });
const kody = (w: Wynik, waga?: string) => w.problemy.filter((x) => !waga || x.waga === waga).map((x) => x.kod);
const ma = (w: Wynik, kod: string, waga?: string) => w.problemy.some((x) => x.kod === kod && (!waga || x.waga === waga));

Deno.test("a complete Polish submission is 'gotowe' (only the manual look at the scans and the standard template remain)", () => {
  const w = chk({});
  assertEquals(w.werdykt, "gotowe", JSON.stringify(w.problemy));
  assertEquals(kody(w, "blad"), []);
  assert(ma(w, "dokumenty_tresc", "reczne"));
  assert(ma(w, "wzor_standardowy", "info"));
  assertEquals(w.wersja, WERSJA_REGUL);
});

Deno.test("every problem has a known code, a block and no value of the submission in its text", () => {
  const w = chk({ p_pesel: "90010112340", z_nip: "1234567890", p_konto: "12", u_stawka: "10", a_kod: "00001", p_email: "zly", u_do: "2026-12-01" });
  for (const x of w.problemy) {
    assert(REGULY[x.kod], x.kod);
    assert(x.blok && x.tekst, x.kod);
    for (const v of ["90010112340", "1234567890", "Jan", "Testowy", "00001", "zly", KONTO]) assert(!x.tekst.includes(v), `${x.kod}: ${x.tekst}`);
  }
});

Deno.test("required fields: each missing one is a 'blad' on its own field and block", () => {
  for (const f of ["u_typ", "u_stanowisko", "u_miejsce", "u_od", "z_nazwa", "z_nip", "z_ulica", "z_miasto", "p_imiona", "p_nazwisko", "p_obywatelstwo", "p_dataur", "p_miejsceur", "p_dowod", "a_ulica", "a_nrdom", "a_kod", "a_miejscowosc", "p_email", "p_nfz", "p_us"]) {
    const w = chk({ [f]: "" });
    assertEquals(w.werdykt, "do_sprawdzenia", f);
    const x = w.problemy.find((y) => y.kod === "brak_pola" && y.pola[0] === f);
    assert(x, f);
    assertEquals(x!.blok, blokPola(f));
  }
  assert(ma(chk({ p_pesel: "" }), "brak_pola"));
  assert(!ma(chk({ p_pesel: "", p_nopesel: true, p_obywatelstwo: "ukraińskie", documents: [{ cat: "tozsamosc" }, { cat: "pobyt" }, { cat: "praca" }], p_karta_do: "2028-01-01", p_paszport_do: "2030-01-01" }), "brak_pola"));
  assert(ma(chk({ p_konto: "" }), "brak_pola"));
  assert(!ma(chk({ p_konto: "", p_gotowka: true }), "brak_pola"));
  assert(ma(chk({ m_same: false }), "brak_pola"));
  assert(ma(chk({ u_typ: "praca", u_wymiar: "", u_stawka: "5000" }), "brak_pola"));
  assert(ma(chk({ r_has: true, r_imienazwisko: "" }), "brak_pola"));
});

Deno.test("PESEL: check digit, the date of birth, a Polish citizen without PESEL", () => {
  assert(ma(chk({ p_pesel: PESEL.slice(0, 10) + ((+PESEL[10] + 1) % 10) }), "pesel_suma"));
  const w = chk({ p_dataur: "1990-01-02" });
  assert(ma(w, "pesel_data"));
  assertEquals(w.problemy.find((x) => x.kod === "pesel_data")!.pola, ["p_pesel", "p_dataur"]);
  assert(ma(chk({ p_pesel: "", p_nopesel: true }), "pesel_brak_polak"));
  assert(ma(chk({ p_dataur: "1990-02-30" }), "data_format"));
});

Deno.test("formats: NIP of the firm and the worker, e-mails, postal codes, account, phone", () => {
  assert(ma(chk({ z_nip: "5260001247" }), "nip_firmy"));
  assert(ma(chk({ p_nip: "1234567890" }), "nip_pracownika"));
  assert(!ma(chk({ p_nip: NIP }), "nip_pracownika"));
  assert(ma(chk({ z_email: "biuro@" }), "email_format"));
  assert(ma(chk({ p_email: "jan at example" }), "email_format"));
  assert(ma(chk({ a_kod: "00001" }), "kod_pocztowy"));
  assert(ma(chk({ z_kod: "0-001" }), "kod_pocztowy"));
  assert(ma(chk({ m_same: false, m_ulica: "A", m_nrdom: "1", m_kod: "1234", m_miejscowosc: "B" }), "kod_pocztowy"));
  assert(ma(chk({ p_konto: "1234" }), "konto"));
  assert(ma(chk({ p_konto: KONTO.slice(0, 25) + ((+KONTO[25] + 1) % 10) }), "konto"));
  assert(!ma(chk({ p_konto: "PL " + KONTO.replace(/(\d{4})/g, "$1 ") }), "konto"));
  assert(ma(chk({ p_telefon: "12" }), "telefon", "uwaga"));
  assertEquals(chk({ p_telefon: "12" }).werdykt, "gotowe");
});

Deno.test("e-mail of the firm: missing in the submission and in the clients base is a 'blad'", () => {
  assert(ma(chk({ z_email: "" }, { klient: { znany: true, status: "obslugiwany", email: false } }), "email_firmy_brak"));
  assert(!ma(chk({ z_email: "" }, { klient: { znany: true, status: "obslugiwany", email: true } }), "email_firmy_brak"));
  assert(!ma(chk({ z_email: "" }, { klient: null }), "email_firmy_brak"), "not read = not guessed");
});

Deno.test("wage: missing, malformed, under the minimum for the start date (umowa o pracę by etat, zlecenie by hour)", () => {
  assert(ma(chk({ u_stawka: "" }), "placa_brak"));
  assert(!ma(chk({ u_stawka: "", u_minimalna: true }), "placa_brak"));
  assert(ma(chk({ u_stawka: "abc" }), "placa_format"));
  assert(ma(chk({ u_stawka: "31,00" }), "placa_minimum"));          // 2026: 31,40 zł / h
  assert(!ma(chk({ u_stawka: "31,40" }), "placa_minimum"));
  assert(ma(chk({ u_od: "2027-01-04", u_do: "2027-05-31", u_stawka: "32,00" }), "placa_minimum"), "2027: 32,30 zł / h");
  const praca = { u_typ: "praca", u_rodzaj: "okreslony", u_jedn: "mies", u_wymiar: "pełny etat", u_godziny_zmienne: false };
  assert(ma(chk({ ...praca, u_stawka: "4800" }), "placa_minimum"));
  assert(!ma(chk({ ...praca, u_stawka: "4806" }), "placa_minimum"));
  assert(!ma(chk({ ...praca, u_wymiar: "1/2 etatu", u_stawka: "2403" }), "placa_minimum"));
  assert(ma(chk({ ...praca, u_wymiar: "1/2 etatu", u_stawka: "2402" }), "placa_minimum"));
  assert(ma(chk({ u_jedn: "mies", u_stawka: "3000", u_godziny: "100", u_godziny_zmienne: false }), "placa_minimum"));
  assert(ma(chk({ u_jedn: "mies", u_stawka: "5000" }), "placa_niesprawdzalna", "uwaga"));
  // the rates from portal_stawki win over the fallback
  assert(!ma(chk({ u_stawka: "31,00" }, { stawki: [{ valid_from: "2026-01-01", min_wage: 4000, min_hourly: 30 }] }), "placa_minimum"));
  assertEquals(stawkaNa(null, "2026-06-01"), { wage: 4806, hourly: 31.4 });
});

Deno.test("hours of a zlecenie: missing without 'zmienne', not a number", () => {
  assert(ma(chk({ u_godziny_zmienne: false, u_godziny: "" }), "godziny"));
  assert(ma(chk({ u_godziny_zmienne: false, u_godziny: "12.5" }), "godziny"));
  assert(!ma(chk({ u_godziny_zmienne: false, u_godziny: "160" }), "godziny"));
});

Deno.test("contract dates and duration limits (art. 25 § 2, art. 25¹ § 1 KP)", () => {
  assert(ma(chk({ u_do: "" }), "umowa_koniec_brak"));
  assert(!ma(chk({ u_do: "", u_bezterminowo: true }), "umowa_koniec_brak"));
  assert(ma(chk({ u_do: "2026-12-01" }), "umowa_daty"));
  const praca = { u_typ: "praca", u_jedn: "mies", u_wymiar: "pełny etat", u_stawka: "5000" };
  assert(ma(chk({ ...praca, u_rodzaj: "probny", u_do: "2027-03-14" }), "umowa_probny"));
  assert(!ma(chk({ ...praca, u_rodzaj: "probny", u_do: "2027-03-13" }), "umowa_probny"));
  assert(ma(chk({ ...praca, u_rodzaj: "okreslony", u_do: "2029-09-14" }), "umowa_okreslony"));
  assert(!ma(chk({ ...praca, u_rodzaj: "okreslony", u_do: "2029-09-13" }), "umowa_okreslony"));
  assert(ma(chk({ u_od: "2026-11-01", u_do: "2026-11-30" }), "umowa_zakonczona"));
  assert(ma(chk({ u_od: "2026-13-01" }), "data_format"));
});

Deno.test("ZUS deadline (zus-termin.js): past is a 'blad', short is an 'uwaga', done in Kontrola is nothing", () => {
  const po = chk({ u_od: "2026-11-20" });
  assert(ma(po, "zus_po_terminie", "blad"));
  assertEquals(po.problemy.find((x) => x.kod === "zus_po_terminie")!.rodzaj, "decyzja");
  assert(!ma(chk({ u_od: "2026-11-20", k_zus: "2026-11-21" }), "zus_po_terminie"));
  // start 2026-11-30 -> deadline Mon 2026-12-07; at 15:00 Warsaw only 2 office hours are left
  assert(ma(chk({ u_od: "2026-11-30" }, { teraz: new Date("2026-12-07T14:00:00Z") }), "zus_krotki", "uwaga"));
  assert(!ma(chk({}), "zus_po_terminie") && !ma(chk({}), "zus_krotki"));
});

Deno.test("documents for the citizenship: identity always; stay and work for a foreigner unless ordered or notified", () => {
  assert(ma(chk({ documents: [] }), "dokument_brak"));
  const ua = { p_obywatelstwo: "ukraińskie", p_karta_do: "2028-01-01", p_paszport_do: "2030-01-01" };
  const w = chk({ ...ua });
  assertEquals(w.problemy.filter((x) => x.kod === "dokument_brak").length, 2);
  assertEquals(w.problemy.find((x) => x.kod === "dokument_brak")!.blok, "dokumenty");
  const pelne = [{ cat: "tozsamosc" }, { cat: "pobyt" }, { cat: "praca" }];
  assert(!ma(chk({ ...ua, documents: pelne }), "dokument_brak"));
  assertEquals(chk({ ...ua, documents: pelne.slice(0, 2), praca_sami: true }).problemy.filter((x) => x.kod === "dokument_brak").length, 0);
  assertEquals(chk({ ...ua, documents: pelne.slice(0, 2), zamow_praca: { k: "oswiadczenie" } }).problemy.filter((x) => x.kod === "dokument_brak").length, 0);
  // the category from the path when {cat} is missing (older rows)
  assert(!ma(chk({ ...ua, documents: [{ path: "f/tozsamosc/1.jpg" }, { path: "f/pobyt/2.pdf" }, { path: "f/praca/3.pdf" }] }), "dokument_brak"));
  // an EU citizen needs neither stay nor work documents
  assert(!ma(chk({ p_obywatelstwo: "niemieckie" }), "dokument_brak"));
  // a row without the form's list of files: only the manual note
  const imp = chk({ documents: undefined });
  assert(ma(imp, "dokumenty_lista", "reczne") && !ma(imp, "dokument_brak"));
});

Deno.test("validity of a foreigner's documents against the contract", () => {
  const ua = { p_obywatelstwo: "ukraińskie", documents: [{ cat: "tozsamosc" }, { cat: "pobyt" }, { cat: "praca" }], p_paszport_do: "2030-01-01" };
  assert(ma(chk({ ...ua, p_karta_do: "2026-12-10" }), "waznosc_przed_startem", "blad"));
  assert(ma(chk({ ...ua, p_karta_do: "2027-03-01" }), "waznosc_krotsza", "blad"));
  assert(ma(chk({ ...ua, p_karta_do: "2028-01-01", p_paszport_do: "2027-03-01" }), "waznosc_krotsza", "uwaga"), "a passport shorter than the contract is a warning");
  assert(ma(chk({ ...ua, p_zezwolenie_do: "2028-01-01", u_bezterminowo: true, u_do: "" }), "waznosc_bezterminowa", "uwaga"));
  assert(!ma(chk({ ...ua, p_karta_bezterm: true }), "waznosc_odczyt"));
  assert(ma(chk({ ...ua }), "waznosc_odczyt", "reczne"));
  assert(ma(chk({ ...ua, p_karta_do: "2028-01-01", p_paszport_do: "" }), "waznosc_odczyt", "reczne"));
  assert(ma(chk({ ...ua, p_karta_do: "1.1.2028" }), "data_format"));
  assertEquals(chk({ ...ua, p_karta_do: "2028-01-01" }).werdykt, "gotowe");
  // medical check of an employee
  assert(ma(chk({ u_typ: "praca", u_rodzaj: "okreslony", u_jedn: "mies", u_wymiar: "pełny etat", u_stawka: "5000", p_badania_do: "2026-12-01" }), "badania_przed_startem", "uwaga"));
});

Deno.test("legalisation chosen: notification only for Ukrainians, oświadczenie list, unknown order", () => {
  const docs = [{ cat: "tozsamosc" }, { cat: "pobyt" }];
  const base = { documents: docs, p_karta_do: "2028-01-01", p_paszport_do: "2030-01-01" };
  assert(ma(chk({ ...base, p_obywatelstwo: "indyjskie", praca_sami: true }), "legalizacja_powiadomienie", "blad"));
  assert(ma(chk({ ...base, p_obywatelstwo: "ukraińskie", praca_sami: true }), "legalizacja_sami", "info"));
  assert(ma(chk({ ...base, p_obywatelstwo: "gruzińskie", zamow_praca: { k: "powiadomienie" } }), "legalizacja_powiadomienie"));
  assert(ma(chk({ ...base, p_obywatelstwo: "gruzińskie", zamow_praca: { k: "oswiadczenie" } }), "legalizacja_oswiadczenie", "uwaga"));
  assert(!ma(chk({ ...base, p_obywatelstwo: "mołdawskie", zamow_praca: { k: "oswiadczenie" } }), "legalizacja_oswiadczenie"));
  assert(ma(chk({ ...base, p_obywatelstwo: "filipińskie", zamow_praca: { k: "zezwolenie_a" } }), "legalizacja_zamowienie", "info"));
  assert(ma(chk({ ...base, p_obywatelstwo: "filipińskie", zamow_praca: { k: "constructor" } }), "legalizacja_nieznana", "blad"));
});

Deno.test("client templates (klient-wzory.js dopasuj): standard, matched, none fits, rate conflict, waiting", () => {
  const w = (o: Record<string, unknown>) => ({ typ: "zlecenie", rodzaj: "umowa", nazwa: "Kierowca", slowa: [], domyslny: false, status: "aktywny", stawka: null, ...o });
  assert(ma(chk({}, { wzory: [] }), "wzor_standardowy", "info"));
  assert(ma(chk({}, { wzory: [w({ typ: "praca" })] }), "wzor_standardowy"), "a template of another contract type does not count");
  assert(ma(chk({ u_stanowisko: "kierowca" }, { wzory: [w({})] }), "wzor_klienta", "info"));
  assert(ma(chk({ u_stanowisko: "magazynier" }, { wzory: [w({})] }), "wzor_brak", "blad"));
  assert(ma(chk({ u_stanowisko: "magazynier" }, { wzory: [w({}), w({ nazwa: "Ogólna", domyslny: true })] }), "wzor_klienta"), "the default one is used");
  assert(ma(chk({ u_stanowisko: "kierowca", u_stawka: "35,00" }, { wzory: [w({ stawka: "33,00" })] }), "wzor_stawka", "uwaga"));
  assert(ma(chk({}, { wzory: [w({ status: "do_przygotowania" })] }), "wzor_czeka", "uwaga"));
  assert(!ma(chk({}, { wzory: null }), "wzor_standardowy"), "not read = no rule");
});

Deno.test("client: unknown NIP, service ended / suspended, debt block -> 'blokada'", () => {
  assertEquals(chk({}, { klient: { znany: false } }).werdykt, "blokada");
  assert(ma(chk({}, { klient: { znany: true, status: "zakonczony", email: true } }), "klient_zakonczony", "blokada"));
  assert(ma(chk({}, { klient: { znany: true, status: "wstrzymany", email: true } }), "klient_wstrzymany", "blokada"));
  const d = chk({}, { blokada: true });
  assert(ma(d, "klient_zadluzenie", "blokada"));
  assertEquals(d.werdykt, "blokada");
  assertEquals(chk({}, { klient: null, blokada: null }).werdykt, "gotowe", "not read = not blocked");
});

Deno.test("the client's confirmations are required only for submissions from the public form", () => {
  assert(ma(chk({ potw_skany: "" }), "potw_skany"));
  assert(ma(chk({ potw_rodo: undefined }), "potw_rodo"));
  assert(!ma(chk({ potw_skany: "", potw_rodo: "" }, { zrodlo: "portal" }), "potw_skany"));
});

Deno.test("duplicates: the same PESEL or document number in another open submission; already in the register", () => {
  const inny = (o: Record<string, unknown>) => ({ id: "z-2", status: "nowe", z_nip: NIP, pesel: "", dowod: "", ...o });
  assert(ma(chk({}, { inne: [inny({ pesel: PESEL })] }), "duplikat_otwarte", "blad"));
  assert(ma(chk({ p_dowod: "abc 123456" }, { inne: [inny({ dowod: "ABC123456" })] }), "duplikat_otwarte"));
  assert(!ma(chk({}, { inne: [inny({ id: "z-1", pesel: PESEL })] }), "duplikat_otwarte"), "itself is no duplicate");
  assert(!ma(chk({}, { inne: [inny({ pesel: PESEL, status: "archiwum" })] }), "duplikat_otwarte"));
  assert(ma(chk({}, { inne: [inny({ pesel: PESEL, status: "zatrudniony" })] }), "duplikat_zatrudniony", "uwaga"));
  assert(!ma(chk({}, { inne: [inny({ pesel: PESEL, status: "zatrudniony", z_nip: "1234567802" })] }), "duplikat_zatrudniony"));
});

Deno.test("family members: a wrong PESEL of any member", () => {
  assert(ma(chk({ r_has: true, r_imienazwisko: "Anna Testowa", r_pesel: "12345678901" }), "rodzina_pesel"));
  assert(ma(chk({ r_has: true, r_imienazwisko: "Anna Testowa", r_pesel: pesel("9202021234"), r_dodatkowi: [{ pesel: "11111111111" }] }), "rodzina_pesel"));
  assert(!ma(chk({ r_has: true, r_imienazwisko: "Anna Testowa", r_pesel: pesel("9202021234") }), "rodzina_pesel"));
});

Deno.test("verdict order: blokada over blad over the rest; problems sorted by weight", () => {
  const w = chk({ p_email: "" }, { blokada: true });
  assertEquals(w.werdykt, "blokada");
  assertEquals(w.problemy[0].waga, "blokada");
  assert(odcisk(w) !== odcisk(chk({})));
  assertEquals(odcisk(chk({})), odcisk(chk({})));
});

Deno.test("an empty or odd payload never throws", () => {
  for (const p of [null, {}, { u_od: 5, documents: "x", r_has: true, r_dodatkowi: [null], zamow_praca: "x" }]) {
    const w = sprawdz({ id: "z", payload: p as Any }, { teraz: TERAZ });
    assert(["gotowe", "do_sprawdzenia", "blokada"].includes(w.werdykt));
  }
});

// ---------------------------------------------------------------- the same checks as the card and the form
Deno.test("PESEL / NIP / account checks agree with zatrudnienie-karta.js", () => {
  for (const v of [PESEL, "90010112340", "44051401359", "02270803628", "1"]) assertEquals(peselOk(v), KARTA.peselOk(v), v);
  for (const v of [NIP, "5260001247", "1234563218", "0000000000"]) assertEquals(nipOk(v), KARTA.nipOk(v), v);
  for (const v of [KONTO, "1" + KONTO.slice(1), "12"]) assertEquals(nrbOk(v), KARTA.nrbOk(v), v);
});
Deno.test("the citizenship list is the one of obywatelstwo.js", async () => {
  const src = await Deno.readTextFile(new URL("../../../obywatelstwo.js", import.meta.url));
  assertEquals(/var BEZ = (\/.*\/);/.exec(src)![1], String(BEZ_POBYTU));
  assert(cudzoziemiec("ukraińskie") && !cudzoziemiec("Polska") && !cudzoziemiec("PL") && !cudzoziemiec(""));
});
Deno.test("zus-termin.js and klient-wzory.js here are byte copies of the portal's files", async () => {
  for (const f of ["zus-termin.js", "klient-wzory.js"]) {
    assertEquals(await Deno.readTextFile(new URL("./" + f, import.meta.url)), await Deno.readTextFile(new URL("../../../" + f, import.meta.url)), "skopiuj ponownie: cp " + f + " supabase/functions/autokontrola/");
  }
});

// ---------------------------------------------------------------- the comparison with what HR did
const Z = (id: number, rodzaj: string, klucz: string, przed: unknown, po: unknown, kto = "kadrowa@example.test"): Zmiana => ({ id, at: `2026-12-07T1${id % 10}:00:00Z`, rodzaj, klucz, przed, po, kto });
const status = (id: number, po: string) => Z(id, "status", "status", null, po);

Deno.test("porownaj: 'gotowe' and sent without corrections = zgodne", () => {
  const c = porownaj(chk({}), [status(1, "sprawdzone"), Z(2, "obieg", "komplet", null, { path: "x" }, "system"), status(3, "wyslane")]);
  assertEquals(c.wynik, "zgodne");
  assertEquals(c.akcja, "wyslane");
  assert(c.sprawdzone_at && c.komplet_at && c.wyslane_at);
});
Deno.test("porownaj: 'gotowe' but HR corrected a field = przeoczenie (by field)", () => {
  const c = porownaj(chk({}), [Z(1, "dane", "u_stanowisko", "magazyn", "magazynier"), status(2, "wyslane")]);
  assertEquals(c.wynik, "przeoczenie");
  assertEquals(c.przeoczone, ["u_stanowisko"]);
});
Deno.test("porownaj: a flagged field corrected = zgodne; a flagged field left as it was = falszywy alarm", () => {
  const auto = chk({ a_kod: "00001" });
  const ok = porownaj(auto, [Z(1, "dane", "a_kod", "00001", "00-001"), status(2, "wyslane")]);
  assertEquals([ok.wynik, ok.trafione, ok.kosmetyczne], ["zgodne", ["a_kod"], ["a_kod"]]);
  const f = porownaj(auto, [status(1, "wyslane")]);
  assertEquals(f.wynik, "falszywy_alarm");
  assertEquals(f.falszywe, ["kod_pocztowy"]);
  const cz = porownaj(auto, [Z(1, "dane", "p_nfz", "A", "B"), status(2, "wyslane")]);
  assertEquals(cz.wynik, "czesciowo");
});
Deno.test("porownaj: case-only edits, system changes and changes after the send do not count", () => {
  const c = porownaj(chk({}), [Z(1, "dane", "p_nazwisko", "testowy", "Testowy"), Z(2, "dane", "p_karta_do", null, "2028-01-01", "system"),
    status(3, "wyslane"), Z(4, "dane", "u_miejsce", "A", "B")]);
  assertEquals(c.wynik, "zgodne");
  assertEquals(c.kosmetyczne, ["p_nazwisko"]);
  assertEquals(c.poprawione, []);
});
Deno.test("porownaj: a decision rule (late ZUS) sent anyway is no false alarm; a read-from-scan date filled is a hit", () => {
  const auto = chk({ u_od: "2026-11-20", p_obywatelstwo: "ukraińskie", documents: [{ cat: "tozsamosc" }, { cat: "pobyt" }, { cat: "praca" }] });
  const c = porownaj(auto, [Z(1, "dane", "p_karta_do", null, "2028-01-01"), Z(2, "dane", "p_paszport_do", "", "2030-01-01"), status(3, "wyslane")]);
  assertEquals(c.wynik, "zgodne");
  assertEquals(c.trafione, ["p_karta_do", "p_paszport_do"]);
  assertEquals(c.przeoczone, []);
});
Deno.test("porownaj: not sent yet = w_toku; employed without a portal send = decision at 'zatrudniony'; no original = brak_oryginalu", () => {
  assertEquals(porownaj(chk({}), [status(1, "sprawdzone")]).wynik, "w_toku");
  const z = porownaj(chk({}), [status(1, "zatrudniony")]);
  assertEquals([z.wynik, z.akcja], ["zgodne", "zatrudniony"]);
  assertEquals(porownaj(null, [status(1, "wyslane")]).wynik, "brak_oryginalu");
});

Deno.test("the card's rule labels (zatrudnienie-karta.js AK_REGULY) are the catalogue's", () => {
  assertEquals(KARTA.AK_REGULY, Object.fromEntries(Object.entries(REGULY).map(([k, v]) => [k, v.opis])));
});
