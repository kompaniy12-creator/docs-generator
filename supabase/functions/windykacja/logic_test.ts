// deno test supabase/functions/windykacja/logic_test.ts
// The rules of overdue invoices, the demand and the block. Fictional firms, invoices and NIPs only.
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  baner, blokuje, czasNaDecyzje, czysc, doZaplaty, type Faktura, kwotaTekst, mozeWezwac, mozeZablokowac, nipFaktury, odblokowanie, poTerminie, pozycja, POUCZENIE, RODO_LINIA,
  type Sprawa, straznikSwiezosci, sumy, swieza, terminWezwania, tgBlokada, tgWezwanie, trescWezwania, wezwanieSplacone, zespolBlokada, zestawienie, zl,
} from "./logic.ts";
import { RODO_TEKST } from "../_shared/mail_html.ts";
import "../asystent/ksieg-terminy.js";

// deno-lint-ignore no-explicit-any
type Any = any;
const A = "5260001246", B = "1234567802";
const TERAZ = Date.parse("2026-12-04T10:00:00Z"), DZIS = "2026-12-04";
const SWIEZO = "2026-12-04T08:05:00Z", STARO = "2026-12-02T08:05:00Z";
const f = (o: Partial<Faktura> & { dane?: Any }): Faktura => ({
  wfirma_id: 1, invoice_number: "FV 1/11/2026", issue_date: "2026-11-01", due_date: "2026-11-15", amount: "1230.00", currency: "PLN", status: "overdue", paid_date: null,
  synced_at: SWIEZO, contractor_nip: null, ...o, wfirma_data: JSON.stringify({ contractor_nip: A, contractor_name: "Alfa Testowa Sp. z o.o.", type: "normal", ...(o.dane ?? {}) }),
});

Deno.test("faktura: NIP z kolumny albo z danych wFirma; kwota do zapłaty z wpłatą częściową, opłacona, proforma, korekta", () => {
  assertEquals(nipFaktury(f({})), A);
  assertEquals(nipFaktury(f({ contractor_nip: B })), B);
  assertEquals(nipFaktury({ ...f({}), wfirma_data: { contractor_nip: "526-000-12-46" } }), A, "obiekt zamiast tekstu, z myślnikami");
  assertEquals(nipFaktury({ ...f({}), wfirma_data: "{zepsute" }), null);
  assertEquals(doZaplaty(f({})), 123000);
  assertEquals(doZaplaty(f({ dane: { alreadypaid: "230.00" } })), 100000, "wpłata częściowa (portal: alreadypaid)");
  assertEquals(doZaplaty(f({ dane: { alreadypaid: "0.00", remaining: "430,50" } })), 43050, "bot: remaining ma pierwszeństwo");
  assertEquals(doZaplaty(f({ dane: { remaining: "5000" } })), 123000, "pozostało nie może przekroczyć kwoty faktury");
  assertEquals(doZaplaty(f({ status: "paid" })), 0);
  assertEquals(doZaplaty(f({ status: "issued", dane: { paymentstate: "paid" } })), 0, "paymentstate z wFirma");
  assertEquals(doZaplaty(f({ dane: { type: "proforma" } })), 0);
  assertEquals(doZaplaty(f({ amount: "-200.00" })), -20000, "korekta in minus obniża dług");
});

Deno.test("po terminie: liczone z terminu płatności i dzisiejszej daty, nie z zapisanego statusu", () => {
  assert(poTerminie(f({ status: "issued", due_date: "2026-12-03" }), DZIS), "status 'issued' z dawnej synchronizacji, a termin minął");
  assert(!poTerminie(f({ status: "overdue", due_date: "2026-12-04" }), DZIS), "w dniu terminu jeszcze nie po terminie");
  assert(!poTerminie(f({ due_date: null }), DZIS));
  assert(!poTerminie(f({ status: "paid" }), DZIS));
  assert(!poTerminie(f({ dane: { remaining: "0.00" } }), DZIS), "spłacona do zera");
});

Deno.test("zestawienie: liczba, suma, najstarszy termin, dni spóźnienia, świeżość; bez NIP osobno", () => {
  const z = zestawienie([
    f({ wfirma_id: 1, due_date: "2026-11-15" }), f({ wfirma_id: 2, invoice_number: "FV 2/11/2026", due_date: "2026-11-20", amount: "500", dane: { alreadypaid: "100" } }),
    f({ wfirma_id: 3, due_date: "2026-12-10" }), f({ wfirma_id: 4, status: "paid" }),
    f({ wfirma_id: 5, contractor_nip: B, due_date: "2026-12-01", synced_at: STARO }),
    { ...f({ wfirma_id: 6 }), wfirma_data: JSON.stringify({ contractor_name: "Bez NIP" }) },
    f({ wfirma_id: 7, contractor_nip: B, due_date: "2026-11-01", amount: "-50", currency: "PLN" }),
  ], DZIS, TERAZ);
  assertEquals(z.klienci.map((k) => k.klient), [A, B]);
  const a = z.klienci[0];
  assertEquals([a.ile, a.pln, a.najstarszy, a.dni, a.swieze], [2, 163000, "2026-11-15", 19, true]);
  const b = z.klienci[1];
  assertEquals([b.ile, b.pln, b.swieze], [2, 118000, false], "an open credit note (minus 50 zł) lowers the debt");
  assertEquals(z.bez_nip, { ile: 1, pln: 123000 });
  assertEquals(z.ostatnia_sync, SWIEZO);
  assert(z.swieze);
});

Deno.test("termin wezwania: 7 dni, sobota / niedziela / święto przesuwa na dzień roboczy", () => {
  const czyWolny = (globalThis as Any).KsiegTerminy.czyWolny;
  assertEquals(terminWezwania("2026-12-04", czyWolny), "2026-12-11", "piątek + 7 = piątek");
  assertEquals(terminWezwania("2026-12-05", czyWolny), "2026-12-14", "sobota + 7 = sobota -> poniedziałek");
  assertEquals(terminWezwania("2026-12-17", czyWolny), "2026-12-28", "24, 25, 26 grudnia i niedziela");
  assertEquals(terminWezwania("2026-11-04", czyWolny), "2026-11-12", "11 listopada");
  assertEquals(terminWezwania("2026-12-05"), "2026-12-14", "bez kalendarza: tylko weekend");
});

Deno.test("strażnik świeżości: stare dane wymagają potwierdzenia", () => {
  assertEquals(straznikSwiezosci([f({})], TERAZ, false), null);
  const o = straznikSwiezosci([f({}), f({ synced_at: STARO })], TERAZ, false)!;
  assertEquals([o.status, o.kod, o.synced], [409, "stare_dane", STARO]);
  assert(o.error.includes("02.12.2026 09:05"), o.error);
  assertEquals(straznikSwiezosci([f({ synced_at: STARO })], TERAZ, true), null, "potwierdzone przez pracownika");
  assert(straznikSwiezosci([], TERAZ, false), "bez danych nie ma czego uznać za aktualne");
  assert(swieza(SWIEZO, TERAZ) && !swieza(STARO, TERAZ) && !swieza(null, TERAZ));
});

const S = (o: Partial<Sprawa>): Sprawa => ({ klient: A, status: "brak", ...o });
Deno.test("wezwanie: tylko przy fakturach po terminie, nie przy blokadzie, drugie tylko na życzenie", () => {
  const po = [f({})];
  assertEquals(mozeWezwac(null, [], DZIS, false)?.kod, "brak_zaleglosci");
  assertEquals(mozeWezwac(null, po, DZIS, false), null);
  assertEquals(mozeWezwac(S({ status: "zablokowany" }), po, DZIS, true)?.kod, "zablokowany");
  const w = S({ status: "wezwanie_wyslane", wezwanie_at: "2026-12-01T10:00:00Z", termin: "2026-12-08" });
  assertEquals(mozeWezwac(w, po, DZIS, false)?.kod, "wezwanie_w_toku");
  assertEquals(mozeWezwac(w, po, DZIS, true), null);
  assertEquals(mozeWezwac({ ...w, termin: "2026-12-03" }, po, DZIS, false), null, "termin minął — nowe wezwanie bez pytania");
});

Deno.test("blokada: dopiero po terminie wezwania; administrator bez wezwania tylko z powodem", () => {
  const po = [f({})], adm = { admin: true, bezWezwania: false, powod: null };
  assertEquals(mozeZablokowac(null, po, DZIS, { ...adm, admin: false })?.kod, "brak_wezwania");
  assertEquals(mozeZablokowac(S({ status: "wezwanie_wyslane", termin: "2026-12-04" }), po, DZIS, adm)?.kod, "termin_trwa", "w dniu terminu jeszcze nie");
  assertEquals(mozeZablokowac(S({ status: "wezwanie_wyslane", termin: "2026-12-03" }), po, DZIS, adm), null);
  assertEquals(mozeZablokowac(S({ status: "wezwanie_wyslane", termin: "2026-12-03" }), [], DZIS, adm)?.kod, "brak_zaleglosci", "spłacone w międzyczasie");
  assertEquals(mozeZablokowac(null, po, DZIS, { admin: true, bezWezwania: true, powod: null })?.kod, "powod");
  assertEquals(mozeZablokowac(null, po, DZIS, { admin: true, bezWezwania: true, powod: "wezwanie listem poleconym 20.11" }), null);
  assertEquals(mozeZablokowac(null, po, DZIS, { admin: false, bezWezwania: true, powod: "x x x x x" })?.kod, "brak_wezwania", "nie-administrator nie omija wezwania");
  assertEquals(mozeZablokowac(S({ status: "zablokowany" }), po, DZIS, adm)?.kod, "zablokowany");
});

Deno.test("zadanie 'zablokować?': termin minął i nadal nieopłacone", () => {
  const w = S({ status: "wezwanie_wyslane", termin: "2026-12-03" });
  assert(czasNaDecyzje(w, [f({})], DZIS));
  assert(!czasNaDecyzje({ ...w, termin: "2026-12-04" }, [f({})], DZIS), "termin jeszcze trwa");
  assert(!czasNaDecyzje(w, [], DZIS), "opłacone");
  assert(!czasNaDecyzje(S({ status: "zablokowany", termin: "2026-12-01" }), [f({})], DZIS));
});

Deno.test("odblokowanie automatyczne: wszystkie faktury blokady opłacone, nic nowego po terminie, tylko świeże dane", () => {
  const lista = [pozycja(f({ wfirma_id: 1 })), pozycja(f({ wfirma_id: 2, invoice_number: "FV 2/11/2026" }))];
  const s = S({ status: "zablokowany", zablokowano_at: "2026-12-01T10:00:00Z", blokada_faktury: lista });
  const oplacone = [f({ wfirma_id: 1, status: "paid" }), f({ wfirma_id: 2, invoice_number: "FV 2/11/2026", status: "paid" })];
  assertEquals(odblokowanie(s, oplacone, DZIS, TERAZ), { tak: true, powod: "wszystkie faktury blokady opłacone" });
  // a partial payment is not a payment
  assertEquals(odblokowanie(s, [oplacone[0], f({ wfirma_id: 2, invoice_number: "FV 2/11/2026", dane: { alreadypaid: "1000.00" } })], DZIS, TERAZ).tak, false);
  assertEquals(odblokowanie(s, [oplacone[0], f({ wfirma_id: 2, invoice_number: "FV 2/11/2026", dane: { remaining: "0.01" } })], DZIS, TERAZ).powod, "nieopłacone: FV 2/11/2026");
  // paid in full through partial payments
  assertEquals(odblokowanie(s, [oplacone[0], f({ wfirma_id: 2, invoice_number: "FV 2/11/2026", dane: { alreadypaid: "1230.00" } })], DZIS, TERAZ).tak, true);
  // stale rows never unblock
  assertEquals(odblokowanie(s, [oplacone[0], { ...oplacone[1], synced_at: STARO }], DZIS, TERAZ), { tak: false, powod: "dane z wFirma nieaktualne" });
  // a new overdue invoice keeps the block
  assertEquals(odblokowanie(s, [...oplacone, f({ wfirma_id: 9, invoice_number: "FV 9/11/2026", due_date: "2026-12-02" })], DZIS, TERAZ).powod, "nowe zaległości: FV 9/11/2026");
  // a new invoice not yet due does not
  assertEquals(odblokowanie(s, [...oplacone, f({ wfirma_id: 9, due_date: "2026-12-20" })], DZIS, TERAZ).tak, true);
  // an invoice gone from the data is unknown, not paid
  assertEquals(odblokowanie(s, [oplacone[0]], DZIS, TERAZ).powod, "brak w danych: FV 2/11/2026");
  assertEquals(odblokowanie({ ...s, status: "wezwanie_wyslane" }, oplacone, DZIS, TERAZ).tak, false);
  assertEquals(odblokowanie({ ...s, blokada_faktury: [] }, oplacone, DZIS, TERAZ).tak, false);
});

Deno.test("wezwanie spłacone: zamyka sprawę tylko na świeżych danych", () => {
  const s = S({ status: "wezwanie_wyslane", wezwanie_at: "2026-12-01T10:00:00Z", termin: "2026-12-08", wezwanie_faktury: [pozycja(f({}))] });
  assert(wezwanieSplacone(s, [f({ status: "paid" })], DZIS, TERAZ));
  assert(!wezwanieSplacone(s, [f({ status: "paid", synced_at: STARO })], DZIS, TERAZ));
  assert(!wezwanieSplacone(s, [f({ dane: { alreadypaid: "1" } })], DZIS, TERAZ));
  assert(!wezwanieSplacone(s, [f({ status: "paid" }), f({ wfirma_id: 5, due_date: "2026-12-01" })], DZIS, TERAZ));
});

Deno.test("blokuje: wyjątek administratora na jedną akcję albo wszystkie, w swoim czasie, chyba że cofnięty", () => {
  const z = { status: "zablokowany" as const };
  const w = (akcja: string, o: Any = {}) => ({ akcja, od: "2026-12-04T09:00:00Z", do_kiedy: "2026-12-05T09:00:00Z", cofnieto_at: null, ...o });
  assert(blokuje(z, [], "komplet", TERAZ));
  assert(!blokuje({ status: "wezwanie_wyslane" }, [], "komplet", TERAZ), "samo wezwanie niczego nie blokuje");
  assert(!blokuje(null, [], "komplet", TERAZ));
  assert(!blokuje(z, [w("komplet")], "komplet", TERAZ));
  assert(blokuje(z, [w("komplet")], "rozsylka", TERAZ), "wyjątek dotyczy tylko swojej akcji");
  assert(!blokuje(z, [w("wszystkie")], "formularz", TERAZ));
  assert(blokuje(z, [w("komplet", { cofnieto_at: "2026-12-04T09:30:00Z" })], "komplet", TERAZ), "cofnięty");
  assert(blokuje(z, [w("komplet", { do_kiedy: "2026-12-04T09:59:59Z" })], "komplet", TERAZ), "wygasł");
  assert(blokuje(z, [w("komplet", { od: "2026-12-04T11:00:00Z" })], "komplet", TERAZ), "jeszcze nie obowiązuje");
});

Deno.test("teksty: kwoty, baner, treść wezwania z pouczeniem albo bez, RODO", () => {
  assertEquals(zl(123456), "1 234,56 zł");
  assertEquals(zl(-5000), "−50,00 zł");
  assertEquals(zl(10000000, "EUR"), "100 000,00 EUR");
  assertEquals(kwotaTekst({ EUR: 1000, PLN: 250000 }), "2 500,00 zł + 10,00 EUR");
  assertEquals(kwotaTekst({}), "0,00 zł");
  assertEquals(baner(163000, "2026-12-01T10:00:00Z"), "Obsługa wstrzymana do spłaty zadłużenia: 1 630,00 zł (od 01.12)");
  assertEquals(RODO_LINIA, RODO_TEKST);
  const p = [pozycja(f({})), pozycja(f({ wfirma_id: 2, invoice_number: "FV 2/11/2026", amount: "500", dane: { alreadypaid: "100" } }))];
  const t = trescWezwania({ firma: "Alfa Testowa Sp. z o.o.", nip: A, pozycje: p, termin: "2026-12-11", dzis: DZIS, pouczenie: true });
  assertEquals(t.subject, "Wezwanie ostateczne do zapłaty — Alfa Testowa Sp. z o.o.");
  for (const s of ["NIP 5260001246", "1. FV 1/11/2026 — wystawiona 01.11.2026, termin płatności 15.11.2026, do zapłaty 1 230,00 zł", "2. FV 2/11/2026", "do zapłaty 400,00 zł (z 500,00 zł; część wpłacona)",
    "Razem do zapłaty: 1 630,00 zł.", "w terminie do dnia 11.12.2026", "rachunek bankowy wskazany na fakturze", "obsługa Państwa firmy przez nasze biuro zostanie wstrzymana do dnia spłaty całego zadłużenia",
    "art. 7 ust. 1", "Dz. U. z 2023 r. poz. 1790", "art. 10 ust. 1", "40 euro", "70 euro", "100 euro", "Dział księgowości — TD Consulting Group"]) assert(t.text.includes(s), s);
  assert(t.text.endsWith("\n" + RODO_TEKST));
  const bez = trescWezwania({ firma: "Alfa", nip: A, pozycje: p, termin: "2026-12-11", dzis: DZIS, pouczenie: false });
  assert(!bez.text.includes("art. 7") && !bez.text.includes("euro") && !bez.akapity.includes(POUCZENIE));
  // a header cannot be broken by a name
  assert(!/[\r\n]/.test(trescWezwania({ firma: "Zła\r\nBcc: x@zly.example", nip: A, pozycje: p, termin: "2026-12-11", dzis: DZIS, pouczenie: true }).subject));
});

Deno.test("wiadomości Telegram: tekst bez znaczników, nazwy oczyszczone, kwoty i numery faktur", () => {
  const p = [pozycja(f({ invoice_number: "FV <b>1</b>\n/11" }))];
  const zla = "Alfa\u0000 <a href='https://zly.example'>kliknij</a>\n\nNowa linia";
  assertEquals(czysc(zla), "Alfa <a href='https://zly.example'>kliknij</a> Nowa linia");
  const w = tgWezwanie(zla, p, "2026-12-11", "biuro@alfa.example");
  assert(w.startsWith("Wezwanie ostateczne do zapłaty — Alfa <a href") && !w.includes("\u0000"));
  assert(w.includes("FV <b>1</b> /11 (1 230,00 zł, termin 15.11.2026)") && w.includes("do dnia 11.12.2026") && w.includes("biuro@alfa.example"));
  const b = tgBlokada("Alfa Testowa", p, 123000);
  assert(b.includes("Kwota zadłużenia: 1 230,00 zł.") && b.includes("FV <b>1</b> /11") && b.includes("ksiegowosc@td-group.pl"));
  const z = zespolBlokada({ firma: "Alfa Testowa", nip: A, p: Array.from({ length: 15 }, (_x, i) => pozycja(f({ invoice_number: "FV " + i }))), kwotaGr: 1, kto: "ksiegowa@example.test", portal: "https://docgenerator.td-group.pl" });
  assert(z.includes("i 3 innych") && z.includes("NIP 5260001246") && z.endsWith("/windykacja.html"));
  assertEquals(sumy(p), { PLN: 123000 });
});

Deno.test("zestawienie: otwarta korekta (ujemna) zmniejsza dług klienta", () => {
  const dzis = "2026-12-04", nip = "5260001246", now = Date.parse("2026-12-04T10:00:00Z"), s = "2026-12-04T09:00:00Z";
  const z = zestawienie([
    { wfirma_id: 1, invoice_number: "FV/1", issue_date: "2026-10-01", due_date: "2026-10-08", amount: 500, currency: "PLN", status: "overdue", contractor_nip: nip, synced_at: s },
    { wfirma_id: 2, invoice_number: "KOR/1", issue_date: "2026-11-20", due_date: "2026-12-20", amount: -200, currency: "PLN", status: "issued", contractor_nip: nip, synced_at: s },
  ] as never, dzis, now);
  assertEquals(z.klienci.length, 1);
  assertEquals(z.klienci[0].pln, 30000); // grosze
  assertEquals(z.klienci[0].najstarszy, "2026-10-08");
});
