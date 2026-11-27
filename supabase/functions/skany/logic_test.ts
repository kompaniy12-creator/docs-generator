// deno test supabase/functions/skany/logic_test.ts   — fictional people and firms only
import { assert, assertEquals } from "jsr:@std/assert@1";
import * as L from "./logic.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const NIP_A = "5260001246", NIP_B = "1132191233"; // valid checksums, fictional firms
const KL: L.Klient[] = [{ nip: NIP_A, nazwa: "TEST PORTALU Przykładowa Sp. z o.o." }, { nip: NIP_B, nazwa: "Inna Testowa S.A." }];
const W = (id: string, nazwa: string, nip: string, o: Any = {}) => ({ id, worker_name: nazwa, status: "zatrudniony", z_nip: nip, z_nazwa: KL.find((k) => k.nip === nip)?.nazwa, p_pesel: "", p_dataur: "", ...o });
const WORKERS = [W("w1", "Jan Testowy", NIP_A, { p_pesel: "90010112345", p_dataur: "1990-01-01" }), W("w2", "Anna Przykładowa", NIP_A), W("w3", "Jan Testowy", NIP_B)];
const A = (o: Any = {}) => ({
  pracownik: { imie: "Jan", nazwisko: "Testowy", pesel: "90010112345", data_urodzenia: "1990-01-01" }, pracodawca: { nazwa: "TEST PORTALU Przykładowa Sp. z o.o.", nip: NIP_A },
  dokumenty: [{ strony: "1", rodzaj: "umowa o pracę", typ: "umowa_o_prace", czesc: "B", data: "2026-01-02", wazny_do: "", osoba: "" }],
  rodzaj: "umowa o pracę", czesc: "B", data: "2026-01-02", strony: 1, pewnosc: "wysoka", czytelny: "tak", wiele_osob: false, uwagi: "", ...o,
});

Deno.test("token: 32 losowe bajty, tylko skrót trafia do bazy, kształt sprawdzany", async () => {
  const t = L.nowyToken(), t2 = L.nowyToken();
  assert(L.tokenOk(t) && t !== t2 && t.length === 43);
  for (const zly of ["", "abc", t + "x", t.slice(1), t.replace(/.$/, "="), null, 5, "../" + t.slice(3)]) assert(!L.tokenOk(zly), String(zly));
  assertEquals(await L.sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assertEquals((await L.sha256Hex(t)).length, 64);
});
Deno.test("link: brak / unieważniony / wygasły / ważny", () => {
  const teraz = Date.parse("2026-11-27T10:00:00Z");
  assertEquals(L.linkStan(null, teraz), "brak");
  assertEquals(L.linkStan({ id: "1", nazwa: "x", expires_at: "2026-12-01T00:00:00Z", revoked_at: null }, teraz), "ok");
  assertEquals(L.linkStan({ id: "1", nazwa: "x", expires_at: "2026-11-27T09:59:59Z", revoked_at: null }, teraz), "wygasl");
  assertEquals(L.linkStan({ id: "1", nazwa: "x", expires_at: "2026-12-01T00:00:00Z", revoked_at: "2026-11-26T00:00:00Z" }, teraz), "uniewazniony");
});
Deno.test("plik: rozmiar, rodzaj po rozszerzeniu, suma kontrolna, bezpieczna nazwa", () => {
  const sha = "a".repeat(64), ok = (o: Any) => L.sprawdzPlik({ nazwa: "skan.pdf", rozmiar: 1000, mime: "application/pdf", sha256: sha, ...o });
  assertEquals(ok({}), { ok: true, plik: { nazwa: "skan.pdf", rozmiar: 1000, mime: "application/pdf", sha256: sha } });
  assertEquals((ok({ nazwa: "IMG_1.HEIC", mime: "" }) as Any).plik.mime, "image/heic");
  assertEquals((ok({ nazwa: "zdjecie", mime: "image/jpeg" }) as Any).plik.mime, "image/jpeg");
  // the extension decides: an executable announced as a PDF is refused, a PDF announced as something else is a PDF
  assertEquals((ok({ nazwa: "wirus.exe", mime: "application/pdf" }) as Any).kod, "rodzaj");
  assertEquals((ok({ nazwa: "a.pdf", mime: "text/html" }) as Any).plik.mime, "application/pdf");
  assertEquals((ok({ rozmiar: L.MAX_PLIK + 1 }) as Any).kod, "rozmiar");
  assertEquals((ok({ rozmiar: 0 }) as Any).kod, "pusty");
  assertEquals((ok({ rozmiar: 1.5 }) as Any).kod, "pusty");
  assertEquals((ok({ sha256: "xyz" }) as Any).kod, "sha256");
  assertEquals((ok({ nazwa: " " }) as Any).kod, "nazwa");
  assertEquals(L.bezpiecznaNazwa("../../etc/Umowa Żółć (1).pdf"), "Umowa_Zolc_1_.pdf");
  assertEquals(L.bezpiecznaNazwa("..\\..\\x"), "x");
  assertEquals(L.bezpiecznaNazwa("…"), "skan");
  assert(/^[A-Za-z0-9_.-]+$/.test(L.bezpiecznaNazwa("a b/c d..e..pdf")) && !L.bezpiecznaNazwa("a..b").includes(".."));
});
Deno.test("rodzaj z pierwszych bajtów i zgodność z deklaracją", () => {
  const b = (...x: number[]) => new Uint8Array([...x, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assertEquals(L.rodzajZBajtow(b(0x25, 0x50, 0x44, 0x46)), "application/pdf");
  assertEquals(L.rodzajZBajtow(b(0xff, 0xd8, 0xff)), "image/jpeg");
  assertEquals(L.rodzajZBajtow(b(0x89, 0x50, 0x4e, 0x47)), "image/png");
  assertEquals(L.rodzajZBajtow(new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0])), "image/heic");
  assertEquals(L.rodzajZBajtow(b(0x4d, 0x5a)), "");
  assert(L.zgodnyRodzaj("application/pdf", "application/pdf") && L.zgodnyRodzaj("image/heic", "image/heif"));
  assert(!L.zgodnyRodzaj("", "application/pdf") && !L.zgodnyRodzaj("image/jpeg", "application/pdf"));
});
Deno.test("ustawienia: nieznane klucze odpadają, liczby w granicach, przełączniki tylko on/off", () => {
  assertEquals(L.ustawienia(null), L.DOMYSLNE);
  const u = L.ustawienia({ ai_dzien: 999999, na_przebieg: 0, retencja_dni: 1, zadania: "tak", auto: "off", obcy: 1 });
  assertEquals([u.ai_dzien, u.na_przebieg, u.retencja_dni, u.zadania, u.auto, (u as Any).obcy], [2000, 1, 7, "off", "off", undefined]);
});
Deno.test("NIP: suma kontrolna", () => {
  assert(L.nipOk(NIP_A) && L.nipOk("526-000-12-46"));
  assert(!L.nipOk("5260001247") && !L.nipOk("0000000000") && !L.nipOk("123"));
});
Deno.test("firma: NIP z dokumentu, dokładna nazwa, podpowiedź skanującego, konflikt, firma spoza bazy", () => {
  assertEquals(L.znajdzFirme({ nip: NIP_A, nazwa: "cokolwiek" }, "", KL).firma, { nip: NIP_A, nazwa: KL[0].nazwa, zrodlo: "nip" });
  assertEquals(L.znajdzFirme({ nip: "", nazwa: "Test Portalu Przykładowa spółka z o.o." }, "", KL).firma?.zrodlo, "nazwa");
  assertEquals(L.znajdzFirme({ nip: "", nazwa: "" }, "przykladowa", KL).firma, { nip: NIP_A, nazwa: KL[0].nazwa, zrodlo: "podpowiedz" });
  assertEquals(L.znajdzFirme({ nip: "", nazwa: "" }, "NIP 113-219-12-33", KL).firma?.nip, NIP_B);
  // "testowa" fits both clients: no firm
  assertEquals(L.znajdzFirme({}, "test", [{ nip: NIP_A, nazwa: "Testowa Jeden" }, { nip: NIP_B, nazwa: "Testowa Dwa" }]).firma, null);
  const k = L.znajdzFirme({ nip: NIP_A, nazwa: "" }, "Inna Testowa", KL);
  assertEquals([k.firma?.nip, k.konflikt], [NIP_A, true]);
  // an employer that is not a client: the hint must not paper over it
  const n = L.znajdzFirme({ nip: "7010000001", nazwa: "Obca Firma Sp. z o.o." }, "przykladowa", KL);
  assertEquals([n.firma, n.nieznana], [null, true]);
});
Deno.test("decyzja: jednoznaczny odczyt trafia do akt, reszta do kolejki z powodem", () => {
  const d = L.zdecyduj(A(), WORKERS, KL, "");
  assertEquals([d.status, d.powody, d.propozycja.worker_id, d.propozycja.nip, d.propozycja.czesc], ["przyjety", [], "w1", NIP_A, "B"]);
  // automatic filing switched off: the same reading waits for a person, proposal intact
  const off = L.zdecyduj(A(), WORKERS, KL, "", false);
  assertEquals([off.status, off.propozycja.worker_id, off.powody.length], ["do_przypisania", "w1", 1]);
  // the model was not sure
  assertEquals(L.zdecyduj(A({ pewnosc: "niska" }), WORKERS, KL, "").status, "do_przypisania");
  // name only, no PESEL, no birth date: 60 + 30 for the firm = 90, but the same name at another firm is filtered by the firm
  const bezPesel = A({ pracownik: { imie: "Jan", nazwisko: "Testowy", pesel: "", data_urodzenia: "" } });
  assertEquals(L.zdecyduj(bezPesel, WORKERS, KL, "").status, "przyjety");
  // no firm on the paper and no hint: two people called Jan Testowy -> a person decides
  const bezFirmy = L.zdecyduj({ ...bezPesel, pracodawca: { nazwa: "", nip: "" } }, WORKERS, KL, "");
  assertEquals(bezFirmy.status, "do_przypisania");
  assert(bezFirmy.propozycja.kandydaci.length === 2);
  // the uploader's hint settles the firm, but a name alone (60 + 30) with the firm from a hint is still a strong match
  assertEquals(L.zdecyduj({ ...bezPesel, pracodawca: { nazwa: "", nip: "" } }, WORKERS, KL, "Inna Testowa").propozycja.worker_id, "w3");
  // the paper says firm A, the uploader said firm B
  const konf = L.zdecyduj(A(), WORKERS, KL, "Inna Testowa");
  assertEquals(konf.status, "do_przypisania");
  assert(konf.powody.some((p) => p.includes("inny niż firma wskazana")));
});
Deno.test("decyzja: nieznana osoba znanej firmy -> propozycja karty; kilka osób -> do podziału; pusta strona -> nieczytelne", () => {
  const nowa = L.zdecyduj(A({ pracownik: { imie: "Piotr", nazwisko: "Nowy-Testowy", pesel: "85050512345", data_urodzenia: "1985-05-05" } }), WORKERS, KL, "");
  assertEquals(nowa.status, "do_przypisania");
  assertEquals(nowa.propozycja.nowy_pracownik, { imie: "Piotr", nazwisko: "Nowy-Testowy", pesel: "85050512345", data_urodzenia: "1985-05-05", nip: NIP_A, firma: KL[0].nazwa });
  assertEquals(nowa.propozycja.worker_id, null);
  // unknown firm: no card is proposed
  assertEquals(L.zdecyduj(A({ pracownik: { imie: "Piotr", nazwisko: "Nowy", pesel: "", data_urodzenia: "" }, pracodawca: { nazwa: "Obca Sp. z o.o.", nip: "" } }), WORKERS, KL, "").propozycja.nowy_pracownik, undefined);
  const wiele = L.zdecyduj(A({ wiele_osob: true }), WORKERS, KL, "");
  assertEquals([wiele.status, wiele.propozycja.worker_id], ["do_podzialu", null]);
  const inna = A(); inna.dokumenty.push({ strony: "2", rodzaj: "orzeczenie lekarskie", typ: "orzeczenie_lekarskie", czesc: "A", data: "", wazny_do: "", osoba: "Anna Przykładowa" });
  assertEquals(L.zdecyduj(inna, WORKERS, KL, "").status, "do_podzialu");
  assertEquals(L.zdecyduj(A({ czytelny: "nie", dokumenty: [] }), WORKERS, KL, "").status, "nieczytelne");
  assertEquals(L.zdecyduj({ pracownik: { imie: "", nazwisko: "", pesel: "", data_urodzenia: "" }, pracodawca: { nazwa: "", nip: "" }, dokumenty: [], czytelny: "tak" }, WORKERS, KL, "").status, "nieczytelne");
  // PESEL fits but the surname on the paper is another person's: never filed alone
  assertEquals(L.zdecyduj(A({ pracownik: { imie: "Jan", nazwisko: "Zupełnieinny", pesel: "90010112345", data_urodzenia: "" } }), WORKERS, KL, "").status, "do_przypisania");
});
Deno.test("zakresy stron do podziału", () => {
  assertEquals(L.zakresyStron("1-2, 3, 4-6", 6), { ok: true, zakresy: [[1, 2], [3, 3], [4, 6]] });
  assertEquals(L.zakresyStron(["1", "2–3"], 3), { ok: true, zakresy: [[1, 1], [2, 3]] });
  for (const zle of ["1-3", "1-2,2-3", "2,1", "0-1,2", "1,9", "a,b", ""]) assertEquals(L.zakresyStron(zle, 4).ok, false, zle);
});
Deno.test("rodzaj dokumentu z opisu i z odczytu; część akt zostaje przy dokumencie", () => {
  const T: [string, string][] = [["Umowa o pracę na czas określony", "umowa_o_prace"], ["Aneks do umowy o pracę", "aneks"], ["Orzeczenie lekarskie — badanie okresowe", "orzeczenie_lekarskie"], ["Skierowanie na badania lekarskie", "skierowanie_badania"],
    ["Karta szkolenia wstępnego BHP", "szkolenie_bhp"], ["Informacja o warunkach zatrudnienia", "informacja_warunki"], ["Kopia świadectwa pracy", "swiadectwo_pracy"], ["Wypowiedzenie umowy o pracę", "rozwiazanie_umowy"],
    ["Umowa zlecenie", "umowa_zlecenie"], ["Karta pobytu", "dokument_pobytowy"], ["Zezwolenie na pracę", "podstawa_pracy"], ["Oświadczenie o ryzyku zawodowym", "ryzyko_zawodowe"], ["Kwestionariusz osobowy", "kwestionariusz"], ["Notatka", "inny"], ["", "inny"]];
  for (const [opis, typ] of T) assertEquals(L.typZRodzaju(opis), typ, opis);
  // several documents in one scan: each with its own kind and validity
  assertEquals(L.typyDokumentu({ id: "d1", spis: [{ rodzaj: "umowa o pracę", typ: "umowa_o_prace", data: "2026-01-02" }, { rodzaj: "orzeczenie lekarskie", typ: "inny", data: "2026-01-01", wazny_do: "2028-01-01" }] }).map((x) => [x.typ, x.wazny_do]), [["umowa_o_prace", null], ["orzeczenie_lekarskie", "2028-01-01"]]);
  // a person corrected the description: it wins, and the validity read for another kind is dropped
  assertEquals(L.typyDokumentu({ id: "d2", rodzaj: "Umowa o pracę", sprawdzil: "k@example.test", data_dok: "2026-02-02", spis: [{ typ: "orzeczenie_lekarskie", wazny_do: "2028-01-01" }] }), [{ typ: "umowa_o_prace", data: "2026-02-02", wazny_do: null, akta_id: "d2" }]);
  // an old row without kinds: read from the description
  assertEquals(L.typyDokumentu({ id: "d3", rodzaj: "Orzeczenie lekarskie", spis: [] })[0].typ, "orzeczenie_lekarskie");
});
const WYM: L.Wymaganie[] = [
  { kod: "umowa_o_prace", nazwa: "Umowa o pracę", czesc: "B", umowa: ["praca"], cudzoziemiec: false, po_ustaniu: false, poziom: "wymagany", typy: ["umowa_o_prace"], waznosc: false, termin_pole: null, wiedza_id: "akta-umowa", uwaga: null, kolejnosc: 20 },
  { kod: "orzeczenie", nazwa: "Orzeczenie lekarskie", czesc: "A", umowa: ["praca"], cudzoziemiec: false, po_ustaniu: false, poziom: "wymagany", typy: ["orzeczenie_lekarskie"], waznosc: true, termin_pole: "p_badania_do", wiedza_id: null, uwaga: null, kolejnosc: 40 },
  { kod: "regulamin", nazwa: "Regulamin", czesc: "B", umowa: ["praca"], cudzoziemiec: false, po_ustaniu: false, poziom: "warunkowy", typy: ["regulamin"], waznosc: false, termin_pole: null, wiedza_id: null, uwaga: null, kolejnosc: 80 },
  { kod: "swiadectwo_pracy", nazwa: "Świadectwo pracy", czesc: "C", umowa: ["praca"], cudzoziemiec: false, po_ustaniu: true, poziom: "wymagany", typy: ["swiadectwo_pracy"], waznosc: false, termin_pole: null, wiedza_id: null, uwaga: null, kolejnosc: 90 },
  { kod: "umowa_zlecenie", nazwa: "Umowa zlecenie", czesc: "Z", umowa: ["zlecenie"], cudzoziemiec: false, po_ustaniu: false, poziom: "zalecany", typy: ["umowa_zlecenie"], waznosc: false, termin_pole: null, wiedza_id: null, uwaga: null, kolejnosc: 100 },
  { kod: "cudz_umowa", nazwa: "Umowa pisemna z cudzoziemcem", czesc: null, umowa: ["praca", "zlecenie"], cudzoziemiec: true, po_ustaniu: false, poziom: "wymagany", typy: ["umowa_o_prace", "umowa_zlecenie"], waznosc: false, termin_pole: null, wiedza_id: null, uwaga: null, kolejnosc: 110 },
  { kod: "cudz_pobyt", nazwa: "Dokument pobytowy", czesc: "B", umowa: ["praca", "zlecenie"], cudzoziemiec: true, po_ustaniu: false, poziom: "wymagany", typy: ["dokument_pobytowy"], waznosc: true, termin_pole: "p_karta_do", wiedza_id: null, uwaga: null, kolejnosc: 120 },
];
const DZIS = "2026-11-27";
const stany = (k: ReturnType<typeof L.kompletnosc>) => Object.fromEntries(k.pozycje.map((p) => [p.kod, p.stan]));
Deno.test("kompletność: umowa o pracę, obywatel Polski", () => {
  const w = { id: "w1", status: "zatrudniony", payload: { u_typ: "praca", p_obywatelstwo: "polskie", p_badania_do: "2026-12-10" } };
  const pusto = L.kompletnosc(w, [], WYM, DZIS);
  assertEquals(stany(pusto), { umowa_o_prace: "brak", orzeczenie: "brak", regulamin: "brak" });
  assertEquals(pusto.brakow, 2); // the conditional one is shown but not counted
  const docs = [{ id: "d1", rodzaj: "umowa o pracę", spis: [{ typ: "umowa_o_prace" }] }, { id: "d2", rodzaj: "orzeczenie lekarskie", spis: [{ typ: "orzeczenie_lekarskie", wazny_do: "2026-12-10" }] }];
  const k = L.kompletnosc(w, docs, WYM, DZIS);
  assertEquals(stany(k), { umowa_o_prace: "jest", orzeczenie: "konczy_sie", regulamin: "brak" });
  assertEquals(k.brakow, 1);
  assertEquals(L.kluczeBrakow("w1", k.pozycje), ["w1:orzeczenie:konczy_sie:2026-12-10"]);
  // the later of the two dates counts; a newer date on the scan than in the Rejestr is pointed out
  const nowsze = L.kompletnosc(w, [docs[0], { id: "d3", rodzaj: "orzeczenie lekarskie", spis: [{ typ: "orzeczenie_lekarskie", wazny_do: "2028-11-01" }] }], WYM, DZIS);
  const o = nowsze.pozycje.find((p) => p.kod === "orzeczenie")!;
  assertEquals([o.stan, o.wazny_do, o.w_rejestrze, o.rozni_sie], ["jest", "2028-11-01", "2026-12-10", true]);
  // expired
  const stare = L.kompletnosc({ ...w, payload: { ...w.payload, p_badania_do: "2026-11-01" } }, [docs[0], { id: "d4", rodzaj: "orzeczenie lekarskie", spis: [{ typ: "orzeczenie_lekarskie", wazny_do: "2026-11-01" }] }], WYM, DZIS);
  assertEquals(stany(stare).orzeczenie, "niewazny");
});
Deno.test("kompletność: cudzoziemiec, zlecenie, ustanie zatrudnienia, brak danych w Rejestrze", () => {
  const ua = L.kompletnosc({ id: "w2", status: "zatrudniony", payload: { u_typ: "zlecenie", p_obywatelstwo: "ukraińskie", p_karta_do: "2026-11-20" } }, [{ id: "d1", rodzaj: "umowa zlecenie", spis: [{ typ: "umowa_zlecenie" }] }, { id: "d2", rodzaj: "karta pobytu", spis: [{ typ: "dokument_pobytowy" }] }], WYM, DZIS);
  assertEquals([ua.cudzoziemiec, stany(ua)], [true, { umowa_zlecenie: "jest", cudz_umowa: "jest", cudz_pobyt: "niewazny" }]);
  // EU citizen: no residence papers asked
  const de = L.kompletnosc({ id: "w3", status: "zatrudniony", payload: { u_typ: "zlecenie", p_obywatelstwo: "niemieckie" } }, [], WYM, DZIS);
  assertEquals([de.cudzoziemiec, stany(de), de.brakow], [false, { umowa_zlecenie: "brak" }, 0]);
  // employment ended: the copy of the certificate is asked for, an old medical certificate is no longer "expired"
  const arch = L.kompletnosc({ id: "w4", status: "archiwum", payload: { u_typ: "praca", p_obywatelstwo: "polskie" } }, [{ id: "d1", rodzaj: "orzeczenie lekarskie", spis: [{ typ: "orzeczenie_lekarskie", wazny_do: "2020-01-01" }] }], WYM, DZIS);
  assertEquals([stany(arch).swiadectwo_pracy, stany(arch).orzeczenie], ["brak", "jest"]);
  const doDaty = L.kompletnosc({ id: "w5", status: "zatrudniony", payload: { u_typ: "praca", p_obywatelstwo: "polskie", u_do: "2026-10-31" } }, [], WYM, DZIS);
  assert("swiadectwo_pracy" in stany(doDaty));
  // nothing known about the contract: only the requirements common to both kinds, and it says so
  const nic = L.kompletnosc({ id: "w6", status: "zatrudniony", payload: {} }, [], WYM, DZIS);
  assertEquals([Object.keys(stany(nic)), nic.uwagi.length], [[], 2]);
});
Deno.test("zadanie o brakach: tytuł bez nazwisk, osoby w opisie, klucz na firmę i dzień", () => {
  const poz: L.Pozycja = { kod: "orzeczenie", nazwa: "Orzeczenie lekarskie", czesc: "A", poziom: "wymagany", stan: "niewazny", wazny_do: "2026-11-01", w_rejestrze: null, rozni_sie: false, dokumentow: 1, wiedza_id: null, uwaga: null };
  const z = L.zadanieBrakow("TEST PORTALU Przykładowa Sp. z o.o.", NIP_A, [{ osoba: "Jan Testowy", pozycje: [poz, { ...poz, kod: "umowa_o_prace", nazwa: "Umowa o pracę", stan: "brak", wazny_do: null }] }], DZIS);
  assertEquals(z.klucz, `akta_braki:${NIP_A}:${DZIS}`);
  assertEquals(z.tytul, "Braki w aktach osobowych — TEST PORTALU Przykładowa Sp. z o.o. (2)");
  assert(!z.tytul.includes("Testowy") && z.opis.includes("Jan Testowy: Orzeczenie lekarskie — nieważny (01.11.2026); Umowa o pracę — brak"));
  assert(/^[a-z0-9-]+\.html/.test(z.link) && z.tytul.length <= 300 && z.opis.length <= 4000);
  const duzo = L.zadanieBrakow("F", NIP_A, Array.from({ length: 300 }, (_, i) => ({ osoba: "Osoba Testowa " + i, pozycje: [poz] })), DZIS);
  assert(duzo.opis.length <= 4000 && duzo.opis.includes("kolejnych osób"));
});

Deno.test("raport: zgodność decyzji z propozycją, liczba stron PDF, nowe ustawienia (budżet, kurs, klienci ze skanów)", async () => {
  const p = { worker_id: "w1", czesc: "B", rodzaj: "Umowa o pracę", data_dok: "2026-01-02" };
  assertEquals(L.zgodnaZPropozycja(p, { worker_id: "w1", czesc: "B", rodzaj: "umowa o prace", data_dok: "2026-01-02" }), { zgodnie: true, bez_propozycji: false, zmienione: [] });
  assertEquals(L.zgodnaZPropozycja(p, { worker_id: "w2", czesc: "A", rodzaj: "Umowa o pracę", data_dok: null }).zmienione, ["pracownik", "czesc", "data"]);
  assertEquals(L.zgodnaZPropozycja({ worker_id: null }, { worker_id: "w1", czesc: "B", rodzaj: null, data_dok: null }).bez_propozycji, true);
  const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
  const pdf = await PDFDocument.create(); for (let i = 0; i < 3; i++) pdf.addPage([100, 100]);
  assertEquals(L.stronyPdf(await pdf.save({ useObjectStreams: false })), 3);
  assertEquals(L.stronyPdf(new TextEncoder().encode("%PDF-1.4 /Type /Pages /Count 2")), null); // only the page tree: unknown
  const u = L.ustawienia({ budzet_usd_dzien: "2,5", kurs_usd_pln: 99, klienci_auto: "nie", klienci_dzien: 999 });
  assertEquals([u.budzet_usd_dzien, u.kurs_usd_pln, u.klienci_auto, u.klienci_dzien], [2.5, 20, "on", 200]);
  assertEquals([L.DOMYSLNE.klienci_auto, L.DOMYSLNE.klienci_dzien, L.DOMYSLNE.budzet_usd_dzien], ["on", 20, 0]);
});

// ---------------------------------------------------------------- automatic split and dates into the Rejestr
const DOK = (strony: string, osoba = "", typ = "umowa_o_prace") => ({ strony, rodzaj: typ, typ, czesc: "B", data: "", wazny_do: "", osoba });
Deno.test("podział z odczytu: czysty, nakładanie, brakujące strony, jedna osoba, niepewny odczyt, poza plikiem", () => {
  // Jan pages 1-2, Anna page 3, Jan again 4-5: three parts, the order of the file kept
  const czysty = L.podzialZOdczytu(A({ wiele_osob: true, dokumenty: [DOK("1"), DOK("2"), DOK("3", "Anna Przykładowa"), DOK("4-5", "Testowy Jan")] }), 5);
  assert(czysty.ok);
  assertEquals([czysty.zakresy, czysty.osoby, czysty.sugestia], [[[1, 2], [3, 3], [4, 5]], ["Jan Testowy", "Anna Przykładowa", "Testowy Jan"], "1-2, 3, 4-5"]);
  assertEquals(czysty.opis, "s. 1-2: Jan Testowy · s. 3: Anna Przykładowa · s. 4-5: Testowy Jan");
  // the ranges parse the same way HR types them
  assertEquals((L.zakresyStron(czysty.sugestia, 5) as Any).zakresy, czysty.zakresy);
  // pages counted from the reading when the file did not say (PDF with compressed page objects)
  assert(L.podzialZOdczytu(A({ dokumenty: [DOK("1-2"), DOK("3", "Anna Przykładowa")] }), null).ok);
  const nie = (o: Any, stron: number | null = 3) => L.podzialZOdczytu(A(o), stron) as Any;
  const nakladanie = nie({ dokumenty: [DOK("1-2"), DOK("2-3", "Anna Przykładowa")] });
  assertEquals([nakladanie.ok, nakladanie.powod, nakladanie.sugestia], [false, "zakresy stron dokumentów nakładają się", "1-2, 2-3"]);
  const luka = nie({ dokumenty: [DOK("1"), DOK("3", "Anna Przykładowa")] });
  // a page in no document: not cut, but HR is offered the two parts
  assertEquals([luka.ok, luka.powod, luka.sugestia], [false, "nie każda strona pliku należy do któregoś dokumentu", "1, 3"]);
  assertEquals(nie({ dokumenty: [DOK("1-2"), DOK("3", "Anna Przykładowa")] }, 4).powod, "nie każda strona pliku należy do któregoś dokumentu");
  assertEquals(nie({ dokumenty: [DOK("1-2"), DOK("3-4", "Anna Przykładowa")] }).powod, "zakres stron wychodzi poza plik");
  assertEquals(nie({ dokumenty: [DOK("1"), DOK("2-3", "Jan Testowy")] }).powod, "według odczytu wszystkie dokumenty należą do jednej osoby");
  assertEquals(nie({ dokumenty: [DOK("1-3")], wiele_osob: true }).powod, "według odczytu wszystkie dokumenty należą do jednej osoby");
  const niepewny = nie({ pewnosc: "niska", dokumenty: [DOK("1-2"), DOK("3", "Anna Przykładowa")] });
  assertEquals([niepewny.ok, niepewny.powod, niepewny.sugestia], [false, "odczyt jest niepewny", "1-2, 3"]);
  assertEquals(nie({ dokumenty: [DOK("1, 3"), DOK("2", "Anna Przykładowa")] }).powod, "strony dokumentu nie są podane jako jeden zakres");
  assertEquals(nie({ dokumenty: [DOK(""), DOK("2", "Anna Przykładowa")] }).powod, "strony dokumentu nie są podane jako jeden zakres");
  assertEquals(nie({ pracownik: { imie: "", nazwisko: "" }, dokumenty: [DOK("1-2"), DOK("3", "Anna Przykładowa")] }).powod, "nie wiadomo, czyj jest któryś dokument");
  assertEquals(nie({ czytelny: "nie", dokumenty: [] }).powod, "brak listy dokumentów ze stronami");
});
Deno.test("ustawienia: automatyczny podział i daty do Rejestru domyślnie włączone, wyłączane osobno", () => {
  assertEquals([L.DOMYSLNE.podzial_auto, L.DOMYSLNE.daty_auto], ["on", "on"]);
  const u = L.ustawienia({ podzial_auto: "off", daty_auto: "tak" });
  assertEquals([u.podzial_auto, u.daty_auto], ["off", "on"]);
});
Deno.test("daty do Rejestru: puste pole, późniejsza, wcześniejsza, błędna data, niepewny odczyt, archiwum, nie dotyczy", () => {
  const w = (p: Any = {}, status = "zatrudniony") => ({ id: "w1", status, payload: { u_typ: "praca", p_obywatelstwo: "polskie", ...p } });
  const orz = (wazny_do: string, o: Any = {}) => ({ id: "d-" + wazny_do, rodzaj: "orzeczenie lekarskie", spis: [{ typ: "orzeczenie_lekarskie", wazny_do }], pewnosc: "wysoka", ...o });
  const zm = (ww: Any, docs: Any[]) => L.datyDoRejestru(ww, docs, WYM, DZIS);
  assertEquals(zm(w(), [orz("2028-01-01")]), [{ pole: "p_badania_do", data: "2028-01-01", bylo: null, kod: "orzeczenie", akta_id: "d-2028-01-01" }]);
  assertEquals(zm(w({ p_badania_do: "" }), [orz("2028-01-01")])[0].bylo, "");
  assertEquals(zm(w({ p_badania_do: "2027-05-01" }), [orz("2028-01-01")]).map((z) => [z.bylo, z.data]), [["2027-05-01", "2028-01-01"]]);
  // never earlier, nothing when equal
  assertEquals(zm(w({ p_badania_do: "2029-01-01" }), [orz("2028-01-01")]), []);
  assertEquals(zm(w({ p_badania_do: "2028-01-01" }), [orz("2028-01-01")]), []);
  // a value typed in another shape is not overwritten
  assertEquals(zm(w({ p_badania_do: "01.01.2027" }), [orz("2028-01-01")]), []);
  // impossible or absurd dates of a reading
  for (const zla of ["2027-02-30", "2028-13-01", "1899-01-01", "2200-01-01", "28.01.2028", ""]) assertEquals(zm(w(), [orz(zla)]), [], zla);
  // a low-confidence reading never writes; the confident one of two documents does
  assertEquals(zm(w(), [orz("2028-01-01", { pewnosc: "niska" })]), []);
  assertEquals(zm(w(), [orz("2030-01-01", { pewnosc: "niska" }), orz("2028-01-01")]).map((z) => z.data), ["2028-01-01"]);
  // several documents: the latest valid date
  assertEquals(zm(w({ p_badania_do: "2027-01-01" }), [orz("2028-01-01"), orz("2029-06-30"), orz("2027-02-30")]).map((z) => [z.data, z.akta_id]), [["2029-06-30", "d-2029-06-30"]]);
  // HR changed the kind of the document: a date read for another kind is not taken
  assertEquals(zm(w(), [orz("2028-01-01", { rodzaj: "umowa o pracę", sprawdzil: "kadrowa@example.test" })]), []);
  // archived worker; a contract of mandate (the medical certificate is not a requirement there); a Pole's residence card
  assertEquals(zm(w({}, "archiwum"), [orz("2028-01-01")]), []);
  assertEquals(zm(w({ u_typ: "zlecenie" }), [orz("2028-01-01")]), []);
  const karta = { id: "k1", rodzaj: "karta pobytu", spis: [{ typ: "dokument_pobytowy", wazny_do: "2029-03-31" }], pewnosc: "srednia" };
  assertEquals(zm(w(), [karta]), []);
  assertEquals(zm(w({ p_obywatelstwo: "ukraińskie", p_karta_do: "2027-03-31" }), [karta, orz("2028-01-01")]).map((z) => [z.pole, z.bylo, z.data]), [["p_badania_do", null, "2028-01-01"], ["p_karta_do", "2027-03-31", "2029-03-31"]]);
  assert(L.POLE_TERMINU.test("p_badania_do") && !L.POLE_TERMINU.test("u_do") && !L.POLE_TERMINU.test("p_badania_do;drop"));
});

// ---------------------------------------------------------------- a whole personnel file -> one file per document
const SP = (strony: string, typ: string, czesc = "B", o: Any = {}) => ({ strony, rodzaj: typ.replace(/_/g, " "), typ, czesc, data: "2026-03-01", wazny_do: "", osoba: "", ...o });
Deno.test("części akt wg § 3: umowa o pracę — litera z odczytu tylko gdy dozwolona; zlecenie — wszystko w Z; nieznana umowa — z dokumentów", () => {
  assertEquals(L.czescDokumentu("umowa_o_prace", "Z", "praca"), "B");
  assertEquals(L.czescDokumentu("szkolenie_bhp", "A", "praca"), "B");
  assertEquals(L.czescDokumentu("orzeczenie_lekarskie", "B", "praca"), "B"); // a periodic examination
  assertEquals(L.czescDokumentu("orzeczenie_lekarskie", "Z", "praca"), "A");
  assertEquals(L.czescDokumentu("swiadectwo_pracy", "A", "praca"), "A"); // from a former employer
  assertEquals(L.czescDokumentu("swiadectwo_pracy", "B", "praca"), "C");
  assertEquals(L.czescDokumentu("rozwiazanie_umowy", "B", "praca"), "C");
  assertEquals([L.czescDokumentu("inny", "E", "praca"), L.czescDokumentu("inny", "D", "praca"), L.czescDokumentu("inny", "Z", "praca"), L.czescDokumentu("inny", "", "praca")], ["E", "D", null, null]);
  assertEquals(L.czescDokumentu("umowa_zlecenie", "B", "praca"), "Z"); // a civil contract stays apart also for an employee
  for (const t of ["szkolenie_bhp", "paszport", "pit2", "inny", "umowa_o_prace"]) assertEquals(L.czescDokumentu(t, "B", "zlecenie"), "Z", t);
  assertEquals([L.czescDokumentu("ppk", "", ""), L.czescDokumentu("ppk", "A", ""), L.czescDokumentu("inny", "", "")], ["B", "A", null]);
  // the contract: the Rejestr, or the documents when it is silent; a contract of employment in the file wins
  assertEquals(L.umowaTeczki("zlecenie", [SP("1", "szkolenie_bhp")]), "zlecenie");
  assertEquals(L.umowaTeczki("", [SP("1", "umowa_zlecenie"), SP("2", "pit2")]), "zlecenie");
  assertEquals(L.umowaTeczki("zlecenie", [SP("1", "umowa_o_prace")]), "praca");
  assertEquals(L.umowaTeczki(undefined, [SP("1", "pit2")]), "");
});
Deno.test("teczka -> dokumenty: czysty podział, strona bez opisu dołączona do poprzedniego, nakładanie, poza plikiem, inna osoba, niepewny, jeden dokument", () => {
  const row = (spis: Any[], o: Any = {}) => ({ spis, ai: { pewnosc: "wysoka" }, ...o });
  const r = L.podzialNaDokumenty(row([SP("1", "umowa_o_prace", "Z"), SP("2-3", "orzeczenie_lekarskie", "A", { wazny_do: "2028-01-01", data: "" }), SP("5", "szkolenie_bhp", "B", { data: "2026-02-30" })]), 6, "praca");
  assert(r.ok);
  assertEquals(r.czesci.map((c) => [c.zakres, c.czesc, c.data, c.nazwa, c.dolaczone]), [
    ["1", "B", "2026-03-01", "B_2026-03-01_umowa_o_prace.pdf", []],
    ["2-4", "A", null, "A_bez_daty_orzeczenie_lekarskie.pdf", [4]],
    ["5-6", "B", null, "B_bez_daty_szkolenie_bhp.pdf", [6]], // an impossible date is not taken
  ]);
  assertEquals(r.czesci[1].dok.wazny_do, "2028-01-01");
  // pages before the first document go with it; the order of the reading does not matter
  const p = L.podzialNaDokumenty(row([SP("4", "pit2"), SP("2-3", "umowa_o_prace")]), 4, "praca") as Any;
  assertEquals(p.czesci.map((c: Any) => [c.zakres, c.dok.typ, c.dolaczone]), [["1-3", "umowa_o_prace", [1]], ["4", "pit2", []]]);
  // a document of an unknown kind keeps a name from its description
  assertEquals((L.podzialNaDokumenty(row([SP("1", "inny", "B", { rodzaj: "Zaświadczenie o niekaralności" }), SP("2", "pit2")]), 2, "praca") as Any).czesci[0].nazwa, "B_2026-03-01_zaswiadczenie_o_niekaralnosci.pdf");
  const nie = (spis: Any[], stron = 4, o: Any = {}) => (L.podzialNaDokumenty(row(spis, o), stron, "praca") as Any).powod;
  assertEquals(nie([SP("1-2", "umowa_o_prace"), SP("2-3", "pit2")]), "zakresy stron dokumentów nakładają się");
  assertEquals(nie([SP("1-2", "umowa_o_prace"), SP("3-5", "pit2")]), "zakres stron wychodzi poza plik");
  assertEquals(nie([SP("1", "umowa_o_prace"), SP("1, 3", "pit2")]), "strony dokumentu nie są podane jako jeden zakres");
  assertEquals(nie([SP("1", "umowa_o_prace"), SP("2", "pit2", "B", { osoba: "Anna Przykładowa" })]), "w pliku są dokumenty innej osoby");
  assertEquals(nie([SP("1", "umowa_o_prace"), SP("2", "pit2")], 4, { ai: { pewnosc: "niska" } }), "odczyt jest niepewny");
  assertEquals(nie([SP("1-4", "umowa_o_prace")]), "w pliku jest jeden dokument");
  assertEquals(nie([SP("1", "umowa_o_prace"), SP("2", "pit2")], 0), "nie wiadomo, ile stron ma plik");
  // a civil contract file: everything in Z
  assertEquals((L.podzialNaDokumenty(row([SP("1", "szkolenie_bhp"), SP("2", "paszport", "A"), SP("3", "umowa_zlecenie")]), 3, "zlecenie") as Any).czesci.map((c: Any) => c.czesc), ["Z", "Z", "Z"]);
});
Deno.test("porządek w części: chronologicznie, bez daty na końcu, przy tej samej dacie kolejność stron", () => {
  const d = (data_dok: string | null, zakres: string, created_at = "2026-11-27T10:00:00Z") => ({ data_dok, zakres, created_at });
  assertEquals(L.porzadekCzesci([d(null, "1"), d("2026-03-01", "5"), d("2025-01-01", "9"), d("2026-03-01", "2")]).map((x) => x.zakres), ["9", "2", "5", "1"]);
});
Deno.test("decyzja: część pojedynczego dokumentu wg umowy osoby (zleceniobiorca -> Z, pracownik -> B)", () => {
  const ws = [W("w1", "Jan Testowy", NIP_A, { p_pesel: "90010112345", p_dataur: "1990-01-01", u_typ: "zlecenie" })];
  const szk = A({ dokumenty: [{ strony: "1", rodzaj: "karta szkolenia", typ: "szkolenie_bhp", czesc: "B", data: "2026-01-02", wazny_do: "", osoba: "" }], czesc: "B" });
  assertEquals(L.zdecyduj(szk, ws, KL, null).propozycja.czesc, "Z");
  assertEquals(L.zdecyduj(szk, [{ ...ws[0], u_typ: "praca" }], KL, null).propozycja.czesc, "B");
  assertEquals(L.zdecyduj(A({ czesc: "Z" }), [{ ...ws[0], u_typ: "praca" }], KL, null).propozycja.czesc, "B"); // umowa o pracę read as Z
});

Deno.test("teczki: plan przeniesienia, oryginał za dokumentami, lista id, nazwa pobrania", () => {
  const W = "00000000-0000-4000-8000-00000000000a", V = "00000000-0000-4000-8000-00000000000b";
  const docs = [{ id: "a", status: "przypisany", worker_id: W, worker_name: "X", czesc: "B" }, { id: "b", status: "zrodlo", worker_id: W, czesc: "B" }, { id: "c", status: "przypisany", worker_id: W, czesc: "P" }];
  const p = L.planPrzeniesienia(docs, ["a", "b", "c", "zz", "a"], { czesc: "P" });
  assertEquals(p.zmiany.map((z) => [z.id, z.z.czesc, z.na.czesc, z.na.worker_id]), [["a", "B", "P", W]]);
  assertEquals(p.pominiete.map((x) => x.powod), ["dokument nie jest w teczce", "bez zmian", "nie ma takiego dokumentu"]);
  assertEquals(L.planPrzeniesienia(docs, ["c"], { worker: { id: V, worker_name: "Y", nip: null, firma: null } }).zmiany[0].na, { worker_id: V, worker_name: "Y", czesc: "P", podczesc: null });
  const zr = [{ id: "s", status: "zrodlo", worker_id: W }, { id: "t", status: "zrodlo", worker_id: W }, { id: "u", status: "przypisany", worker_id: W }];
  const dz = [{ rodzic: "s", status: "przypisany", worker_id: V }, { rodzic: "s", status: "przypisany", worker_id: V }, { rodzic: "t", status: "przypisany", worker_id: V }, { rodzic: "t", status: "przypisany", worker_id: W }, { rodzic: "u", status: "przypisany", worker_id: V }];
  assertEquals(L.zrodlaZaDokumentami(zr, dz), [{ id: "s", worker_id: V, z: W }]);
  assertEquals([L.zlaListaId([], 5), L.zlaListaId([W, W, W], 2), L.zlaListaId(["x"], 5), L.zlaListaId([W], 5)], ["Zaznacz co najmniej jeden dokument.", "Jednorazowo najwyżej 2 dokumentów.", "Nieprawidłowe żądanie.", null]);
  assertEquals([L.nazwaPobrania('a/b"c\n.pdf'), L.nazwaPobrania(""), L.CZESC.test("P"), L.CZESC.test("F")], ["a_b_c_.pdf", "dokument", true, false]);
});

Deno.test("podczęści: termin usunięcia D (rok i dzień), E (rok, z karą, postępowanie, data kadr), A–C bez terminu; strony oryginału; północ w Warszawie; wiersz dziennika", () => {
  const D = { id: "d", worker_id: "w", czesc: "D", nr: 1, data: "2025-03-10" }, E = { id: "e", worker_id: "w", czesc: "E", nr: 1, data: "2025-01-05" };
  assertEquals(L.terminUsuniecia(D).data, "2026-03-11");
  assertEquals(L.terminUsuniecia({ ...D, data: "2024-02-29" }).data, "2025-03-01");
  assertEquals(L.terminUsuniecia({ ...D, data: null }), { data: null, powod: "wpisz datę ukarania" });
  assertEquals(L.terminUsuniecia({ ...D, usun_od: "2025-06-01" }).data, "2025-06-01");
  assertEquals(L.terminUsuniecia(E).data, "2026-01-05");
  assertEquals(L.terminUsuniecia({ ...E, kara_id: "d" }, [D]).data, "2026-03-11");
  assertEquals(L.terminUsuniecia({ ...E, postepowanie: true }).data, null);
  assertEquals(L.terminUsuniecia({ ...E, postepowanie: true, usun_od: "2027-01-01" }).data, "2027-01-01");
  assertEquals(L.terminUsuniecia({ ...D, czesc: "B" }), { data: null, powod: "" });
  // a loop of links does not hang
  assertEquals(typeof L.terminUsuniecia({ ...E, kara_id: "e", czesc: "E" }, [{ ...E, kara_id: "e" }]).powod, "string");
  assertEquals(L.stronyDoUsuniecia(["2", "4-5", "9", null, "x"], 6), [1, 3, 4]);
  assertEquals([L.polnocPl("2026-01-15"), L.polnocPl("2026-07-01")], ["2026-01-14T23:00:00.000Z", "2026-06-30T22:00:00.000Z"]);
  assertEquals(L.polaPodczesci({ nazwa: "  a  b ", kara_id: null }, "D"), { ok: true, pola: { nazwa: "a b", kara_id: null } });
  const docs = new Map([["x", { id: "x", rodzaj: "Umowa", worker_id: "w" }]]), osoby = new Map([["w", "Jan Testowy"], ["v", "Anna Przykładowa"]]);
  const r = L.wierszDziennika({ at: "2026-11-28T08:00:00Z", akcja: "przeniesiono", kto: "k@example.test", info: { dokument_id: "x", z: { worker_id: "v", czesc: "B" }, na: { worker_id: "w", czesc: "P", podczesc: null } } }, docs, osoby)!;
  assertEquals([r.opis, r.osoby.map((o) => o.nazwa).sort(), r.dokumenty, r.szczegoly], ["przeniesienie", ["Anna Przykładowa", "Jan Testowy"], [{ id: "x", nazwa: "Umowa", usuniety: false }], "Anna Przykładowa → Jan Testowy · część B → P · poza podczęść"]);
  assertEquals(L.wierszDziennika({ akcja: "ustawienia", info: {} }, docs, osoby), null);
  assertEquals(L.wierszDziennika({ at: "x", akcja: "otwarto", kto: "k", info: { ids: ["gone"], osoby: ["w"] } }, docs, osoby)!.dokumenty[0], { id: "gone", nazwa: "dokument usunięty", usuniety: true });
  assertEquals(L.czasPl("2026-07-01T10:00:00Z"), "2026-07-01 12:00:00");
});
