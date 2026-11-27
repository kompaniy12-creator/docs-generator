// deno test supabase/functions/wfirma-zgodnosc/logic_test.ts — fictional people and firms only
import { assert, assertEquals } from "jsr:@std/assert@1";
import * as L from "./logic.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const A = "5260001246", B = "1132191233", C = "1234567802"; // valid checksums, fictional firms
const DZIS = "2026-11-27", TERAZ = Date.parse("2026-11-27T22:00:00Z");
const P = (nazwisko_imie: string, umowa: L.Umowa = "Z", od: string | null = "2026-01-01", d: string | null = null): L.PracownikWf => ({ nazwisko_imie, umowa, od, do: d });
const dane = (firmy: Any[]): L.Dane => ({ pobrano_at: "2026-11-27T21:00:00.000Z", firmy: firmy.map((f) => ({ nazwa: null, wfirma_id: null, ...f })) });
let n = 0;
const K = (worker_name: string, z_nip: string, o: Any = {}): L.Karta => ({ id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, worker_name, status: "zatrudniony", z_nip, u_od: "2026-01-01", u_do: null, ...o });

Deno.test("format listy: poprawna przechodzi; zły NIP, data, umowa, nazwisko, firma dwa razy, brak listy — całość odrzucona", () => {
  const ok = L.waliduj({ pobrano_at: "2026-11-27T21:00:00Z", firmy: [{ nip: A, nazwa: "Firma Testowa", wfirma_id: 12, pracownicy: [{ nazwisko_imie: "Testowy  Jan", umowa: "P", od: "2026-01-01", do: "" }] }, { nip: B, pracownicy: [] }] }, TERAZ);
  assert(ok.ok);
  assertEquals(ok.dane.firmy[0], { nip: A, nazwa: "Firma Testowa", wfirma_id: "12", pracownicy: [{ nazwisko_imie: "Testowy Jan", umowa: "P", od: "2026-01-01", do: null }] });
  assertEquals(ok.ostrzezenia, [`Firma ${B}: pusta lista pracowników w wFirma.`]);
  const zle = (o: Any) => { const v = L.waliduj({ pobrano_at: "2026-11-27T21:00:00Z", firmy: [{ nip: A, pracownicy: [P("Testowy Jan")] }], ...o }, TERAZ); return v.ok ? [] : v.bledy; };
  assertEquals(zle({ firmy: [{ nip: "1234567890", pracownicy: [] }] }), ["firmy[0].nip: nieprawidłowy NIP."]);
  assertEquals(zle({ firmy: [{ nip: A, pracownicy: [] }, { nip: A, pracownicy: [] }] }), [`firmy[1].nip: firma ${A} występuje dwa razy.`]);
  assertEquals(zle({ firmy: [{ nip: A }] }), ["firmy[0].pracownicy: brak listy (pusta lista to [])."]);
  assertEquals(zle({ firmy: [{ nip: A, pracownicy: [P("Testowy Jan", "X" as Any)] }] }), ["firmy[0].pracownicy[0].umowa: jedna z P, Z, D, O, ?."]);
  assertEquals(zle({ firmy: [{ nip: A, pracownicy: [P("Testowy Jan", "Z", "2026-02-30")] }] }), ["firmy[0].pracownicy[0].od: data RRRR-MM-DD albo null."]);
  assertEquals(zle({ firmy: [{ nip: A, pracownicy: [P("Testowy Jan", "Z", "2026-05-01", "2026-04-01")] }] }), ["firmy[0].pracownicy[0]: koniec umowy przed jej początkiem."]);
  assertEquals(zle({ firmy: [{ nip: A, pracownicy: [P("Jan")] }, { nip: B, pracownicy: [P("<b>Testowy</b> Jan")] }] }).length, 2);
  assertEquals(zle({ pobrano_at: "2026-12-30T00:00:00Z" }), ["pobrano_at: data z przyszłości."]);
  assertEquals(zle({ pobrano_at: "2026-10-01T00:00:00Z" }), ["pobrano_at: dane starsze niż 14 dni — pobierz je ponownie."]);
  assertEquals(zle({ pobrano_at: "wczoraj" }).length, 1);
  assertEquals(L.waliduj(null).ok, false);
  assertEquals(L.waliduj({ pobrano_at: "2026-11-27T21:00:00Z", firmy: [] }, TERAZ).ok, false);
});

Deno.test("osoba w wFirma: kilka umów to jedna osoba; aktywna, gdy któraś umowa trwa; liczy się ostatnia aktywna", () => {
  const o = L.osobyWf({ nip: A, nazwa: null, wfirma_id: null, pracownicy: [P("Testowy Jan", "Z", "2025-01-01", "2025-12-31"), P("JAN TESTOWY", "P", "2026-01-01", null), P("Przykładowa Anna", "Z", "2025-01-01", "2026-11-26")] }, DZIS);
  assertEquals(o.map((x) => [x.klucz, x.aktywny, x.umowa, x.od, x.do, x.umow]), [["jan testowy", true, "P", "2026-01-01", null, 2], ["anna przykladowa", false, "Z", "2025-01-01", "2026-11-26", 1]]);
  // ending today is still active
  assertEquals(L.osobyWf({ nip: A, nazwa: null, wfirma_id: null, pracownicy: [P("Testowy Jan", "Z", "2026-01-01", DZIS)] }, DZIS)[0].aktywny, true);
  assertEquals([L.klucz("Łucja Żółć-Nowak"), L.klucz("NOWAK ZOLC lucja")], ["lucja nowak zolc", "lucja nowak zolc"]);
});

Deno.test("porównanie: brak w portalu, brak w wFirma, umowa skończona, inna firma, inna data, archiwum, organ, pusta lista", () => {
  n = 0;
  const karty = [
    K("Jan Testowy", A, { u_do: "2027-01-31" }),                    // in both, another end date
    K("Anna Przykładowa", A),                                        // not in wFirma
    K("Piotr Fikcyjny", A, { u_do: "2026-12-31" }),                  // contract ended in wFirma
    K("Ewa Próbna", B),                                              // in wFirma under firm A
    K("Adam Archiwalny", A, { status: "archiwum" }),                 // archived, active in wFirma
    K("Ola Ostatnia", C),                                            // firm C: empty list in wFirma
    K("Zofia Zgodna", A, { u_do: "2027-06-30" }),                    // the same on both sides
    K("Inny Spoza", "9876543210"),                                   // a firm not in the file: not compared
  ];
  const d = dane([
    { nip: A, pracownicy: [P("Testowy Jan", "Z", "2026-01-01", "2027-03-31"), P("Fikcyjny Piotr", "Z", "2026-01-01", "2026-10-31"), P("Próbna Ewa"), P("Archiwalny Adam"), P("Nowa Halina", "P", "2026-11-02", null), P("Prezes Marek", "O", "2025-01-01"), P("Zgodna Zofia", "Z", "2026-01-01", "2027-06-30"), P("Dawny Karol", "Z", "2024-01-01", "2024-12-31")] },
    { nip: B, pracownicy: [] },
    { nip: C, pracownicy: [] },
  ]);
  const r = L.porownaj(d, karty, DZIS);
  const s = r.map((x) => `${x.rodzaj}:${x.nip}:${x.osoba}`).sort();
  assertEquals(s, [
    `archiwum_aktywny:${A}:Archiwalny Adam`, `brak_w_portalu:${A}:Nowa Halina`, `brak_w_wfirma:${A}:Anna Przykładowa`, `firma_pusta:${C}:`,
    `inna_data:${A}:Jan Testowy`, `inna_firma:${A}:Ewa Próbna`, `koniec_w_wfirma:${A}:Piotr Fikcyjny`, `organ:${A}:Prezes Marek`,
  ].sort());
  // Ewa: one difference ("another firm"), not also "not in wFirma" for firm B; firm B's empty list is not "all gone" because nobody else is missing there
  assertEquals(r.find((x) => x.rodzaj === "inna_firma")!.nip_portal, B);
  assert(!r.some((x) => x.rodzaj === "firma_pusta" && x.nip === B));
  // a board member of firm A with an employee card at firm B: reported only, no "another firm" task
  n = 50;
  const ro = L.porownaj(dane([{ nip: A, pracownicy: [P("Członek Zarządu", "O", "2025-01-01")] }, { nip: B, pracownicy: [P("Zarządu Członek", "Z")] }]), [K("Członek Zarządu", B)], DZIS);
  assertEquals(ro.map((x) => x.rodzaj), ["organ"]);
  // a past contract of somebody without a card is nobody's business
  assert(!r.some((x) => x.osoba.includes("Karol")));
  // open-ended contract of employment in wFirma against an end date in the Rejestr; unknown contract never compared
  n = 100;
  const r2 = L.porownaj(dane([{ nip: A, pracownicy: [P("Testowy Jan", "P", "2026-01-01", null), P("Przykładowa Anna", "?", null, null)] }]), [K("Jan Testowy", A, { u_do: "2026-12-31" }), K("Anna Przykładowa", A, { u_do: "2026-12-31" })], DZIS);
  assertEquals(r2.map((x) => x.rodzaj), ["inna_data"]);
  // the Rejestr says open-ended, wFirma has a date
  assertEquals(L.porownaj(dane([{ nip: A, pracownicy: [P("Testowy Jan", "Z", "2026-01-01", "2027-01-01")] }]), [K("Jan Testowy", A, { u_bezterminowo: "true" })], DZIS).map((x) => x.rodzaj), ["inna_data"]);
});

Deno.test("decyzje: karta z danymi umowy, zadania o stałym kluczu bez nazwisk w tytule, zamykanie tylko w firmach z pliku, nowi klienci", () => {
  n = 200;
  const karty = [K("Anna Przykładowa", A), K("Ewa Próbna", B), K("Jan Testowy", A, { u_do: "2027-01-31" })];
  const d = dane([{ nip: A, nazwa: "Firma A z wFirma", pracownicy: [P("Nowa Halina Maria", "P", "2026-11-02", null), P("Próbna Ewa", "Z", "2026-10-01", "2027-09-30"), P("Testowy Jan", "Z", "2026-01-01", "2027-03-31"), P("Dzieło Daria", "D", "2026-11-01", "2026-12-15"), P("Nieznana Iza", "?", "2026-11-01", null), P("Pusty Olek", "?", null, null)] }, { nip: C, pracownicy: [P("Nowy Cezary", "Z", "2026-11-01", "2027-10-31")] }]);
  const firmy = new Map([[A, "Firma A Sp. z o.o."], [B, "Firma B S.A."]]);
  const otwarte = [{ klucz: `wfirma:${A}:brak:00000000-0000-4000-8000-000000000999` }, { klucz: `wfirma:9876543210:brak:00000000-0000-4000-8000-000000000998` }, { klucz: `zus:x` }];
  const r = L.porownaj(d, karty, DZIS), p = L.planuj(r, d, firmy, otwarte);
  // cards: name split (surname first in wFirma), contract mapped to the Rejestr's values
  const kh = L.nowaKarta(p.karty.find((k) => k.osoba.startsWith("Nowa"))!, "Firma A Sp. z o.o.", d.pobrano_at, "2026-11-27T22:00:00.000Z");
  assertEquals(kh, { worker_name: "Halina Maria Nowa", payload: { z_nip: A, z_nazwa: "Firma A Sp. z o.o.", p_imiona: "Halina Maria", p_nazwisko: "Nowa", m_same: true, u_typ: "praca", u_umowa: "umowa o pracę", u_od: "2026-11-02", u_bezterminowo: true, _import: { zrodlo: "wfirma", at: "2026-11-27T22:00:00.000Z", pobrano_at: d.pobrano_at } } });
  const kd = L.nowaKarta(p.karty.find((k) => k.osoba.startsWith("Dzieło"))!, null, d.pobrano_at, "x").payload;
  assertEquals([kd.u_typ, kd.u_umowa, kd.u_do, kd.u_bezterminowo, "z_nazwa" in kd], ["zlecenie", "umowa o dzieło", "2026-12-15", undefined, false]);
  // unknown contract but a start date: a card without the contract fields; no contract and no dates: reported only
  const ki = L.nowaKarta(p.karty.find((k) => k.osoba.startsWith("Nieznana"))!, null, d.pobrano_at, "x").payload;
  assertEquals([ki.u_typ, ki.u_umowa, ki.u_od], [undefined, undefined, "2026-11-01"]);
  assertEquals(r.filter((x) => x.rodzaj === "umowa_nieznana").map((x) => x.osoba), ["Pusty Olek"]);
  assert(!p.karty.some((k) => k.osoba === "Pusty Olek") && p.raport.some((x) => x.osoba === "Pusty Olek"));
  assertEquals(p.karty.map((k) => [k.nip, k.firma]), [[A, "Firma A Sp. z o.o."], [A, "Firma A Sp. z o.o."], [A, "Firma A Sp. z o.o."], [C, null]]);
  // a firm missing from Baza klientów is to be added
  assertEquals(p.klienci, [C]);
  // tasks: Anna (not in wFirma), Ewa (another firm — for firm B's HR person), Jan (another end date)
  const kl = p.zadania.map((z) => z.klucz).sort();
  assertEquals(kl, [`wfirma:${A}:brak:${karty[0].id}`, `wfirma:${A}:data:${karty[2].id}:2027-03-31`, `wfirma:${B}:firma:${karty[1].id}:${A}`].sort());
  for (const z of p.zadania) {
    assert(!/Anna|Ewa|Jan|Testowy|Próbna|Przykładowa/.test(z.tytul), z.tytul); // titles go out in Telegram reminders
    assert(z.tytul.startsWith("Sprawdź:") && z.link === `kontrola.html#w=${z.klucz.split(":")[3]}`);
  }
  assert(p.zadania.find((z) => z.klucz.includes(":firma:"))!.opis.includes("Firma A Sp. z o.o. (NIP " + A));
  // closing: a task of a firm in this file whose difference is gone; never one of a firm the file did not cover
  assertEquals(p.zamknij, [`wfirma:${A}:brak:00000000-0000-4000-8000-000000000999`]);
  assertEquals(L.nipyZadania(`wfirma:${B}:firma:${karty[1].id}:${A}`), [B, A]);
  assertEquals(L.podsumowanie(r, p).kart, 4);
});

Deno.test("ponowne uruchomienie: po utworzeniu kart i z tymi samymi zadaniami plan jest pusty (poza tym, co tylko w raporcie)", () => {
  n = 300;
  const d = dane([{ nip: A, pracownicy: [P("Nowa Halina", "P", "2026-11-02", null), P("Prezes Marek", "O", "2025-01-01")] }]);
  const karty: L.Karta[] = [K("Anna Przykładowa", A)];
  const p1 = L.planuj(L.porownaj(d, karty, DZIS), d, new Map([[A, "Firma A"]]), []);
  assertEquals([p1.karty.length, p1.zadania.length, p1.raport.length], [1, 1, 1]);
  // what the first run did: the card exists (as the function writes it), the task is open
  const nk = L.nowaKarta(p1.karty[0], "Firma A", d.pobrano_at, "x");
  karty.push(K(nk.worker_name, A, { p_imiona: nk.payload.p_imiona, p_nazwisko: nk.payload.p_nazwisko, u_od: nk.payload.u_od, u_bezterminowo: true }));
  const p2 = L.planuj(L.porownaj(d, karty, DZIS), d, new Map([[A, "Firma A"]]), p1.zadania);
  assertEquals([p2.karty.length, p2.zadania.map((z) => z.klucz), p2.zamknij, p2.raport.map((r) => r.rodzaj)], [0, p1.zadania.map((z) => z.klucz), [], ["organ"]]);
  // Anna is archived by HR: her task is closed by the next run
  karty[0].status = "archiwum";
  const p3 = L.planuj(L.porownaj(d, karty, DZIS), d, new Map([[A, "Firma A"]]), p1.zadania);
  assertEquals([p3.zadania.length, p3.zamknij], [0, [p1.zadania[0].klucz]]);
});

Deno.test("nazwa: wFirma „Nazwisko Imię” -> karta „Imię Nazwisko”", () => {
  assertEquals(L.rozdzielNazwe("Kowalska-Nowak Anna Maria"), { p_nazwisko: "Kowalska-Nowak", p_imiona: "Anna Maria", worker_name: "Anna Maria Kowalska-Nowak" });
  assertEquals(L.rozdzielNazwe("TESTOWY JAN"), { p_nazwisko: "TESTOWY", p_imiona: "JAN", worker_name: "JAN TESTOWY" });
});
