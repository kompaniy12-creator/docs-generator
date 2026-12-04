// deno test -A tools/wfirma-faktury/zbierz_test.ts
// The HTML parsing of the collector (zbierz.js) on saved FICTIONAL fragments shaped like wFirma's pages (test/*.html):
// the sales list (header table + rows table), the contractor list and an invoice view. The collector itself cannot run
// here (it needs a logged-in wFirma session); window.__fkTest makes it return its parsing functions without starting.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { DOMParser } from "jsr:@b-fuze/deno-dom@0.1.56";

// deno-lint-ignore no-explicit-any
type Any = any;
const dir = new URL(".", import.meta.url);
const src = await Deno.readTextFile(new URL("zbierz.js", dir));
const fk: Any = new Function("window", "return (" + src + "\n)")({ __fkTest: true });
const doc = async (f: string) => new DOMParser().parseFromString(await Deno.readTextFile(new URL("test/" + f, dir)), "text/html");

Deno.test("lista sprzedaży: komórki czytane po nagłówku z osobnej tabeli, przesunięcie o pole wyboru, kwoty, daty, waluta, id", async () => {
  const t = fk.faktury(await doc("lista.html"));
  assert(t);
  assertEquals(t.pominiete, 0);
  assertEquals(t.wiersze.map((w: Any) => [w.numer, w.wfirma_id, w.kontrahent, w.data, w.termin, w.razem, w.zaplacono, w.pozostalo, w.waluta]), [
    ["FV 1/11/2026", "910001", "4001", "2026-11-03", "2026-11-17", 1230, 0, 1230, "PLN"],
    ["FV 2/11/2026", "910002", "4002", "2026-11-04", "2026-11-18", 615, 200, 415, "PLN"],
    ["FK 1/11/2026", "910003", "", "2026-11-05", "2026-11-19", -1230.5, 0, -1230.5, "EUR"],
  ]);
  assertEquals([t.wiersze[0].ksef, t.wiersze[1].ksef, t.wiersze[0].nabywca], ["9990000020-20261103-0A1B2C-3D", "", "Alfa Testowa Sp. z o.o."]);
});

Deno.test("lista: bez nagłówka faktur — null; pusta strona tylko z komunikatem wFirma, nie strona logowania", async () => {
  assertEquals(fk.faktury(await doc("kontrahenci.html")), null);
  assertEquals(fk.pusta(await doc("pusta.html")), true);
  assertEquals(fk.pusta(await doc("pusta-no-results.html")), true);
  assertEquals(fk.pusta(await doc("logowanie.html")), false);
  assertEquals(fk.pusta(await doc("lista.html")), false);
});

Deno.test("kontrahenci: id z linku i NIP z sumą kontrolną (zagraniczny bez NIP)", async () => {
  assertEquals(fk.kontrahenci(await doc("kontrahenci.html")), [{ id: "4001", nip: "9990000020" }, { id: "4002", nip: "1234567802" }, { id: "4009", nip: "" }]);
});

Deno.test("podgląd faktury: NIP nabywcy to jedyny NIP poza NIP-em biura; bez NIP-u biura — obca firma", async () => {
  assertEquals(fk.nipZWidoku((await doc("widok.html")).body.textContent), { nip: "1234567802", biuro: true, inne: 1 });
  assertEquals(fk.nipZWidoku("Nabywca NIP 9990000020, drugi NIP 1234567802, NIP 7831916366"), { nip: "", biuro: true, inne: 2 }, "dwa — nie zgadujemy");
  assertEquals(fk.nipZWidoku("NIP: 9990000020").biuro, false);
});

Deno.test("kwoty i daty po polsku; linia wyjścia w kolejności pól", () => {
  assertEquals([fk.kwota("1 230,50 zł"), fk.kwota("−1.230,50 EUR"), fk.kwota("1230.5"), fk.kwota("—")], [{ v: 1230.5, w: "PLN" }, { v: -1230.5, w: "EUR" }, { v: 1230.5, w: "PLN" }, null]);
  assertEquals([fk.data("17.11.2026"), fk.data("2026-11-17 (po terminie)"), fk.data("")], ["2026-11-17", "2026-11-17", ""]);
  assertEquals(fk.POLA, ["numer", "wfirma_id", "ksef", "data", "termin", "razem", "zaplacono", "pozostalo", "waluta", "stan", "nip", "nabywca", "typ", "nip_zrodlo"]);
  assertEquals(JSON.parse(fk.linia({ numer: "FV 1/11/2026", wfirma_id: "910001", razem: 1230, stan: "unpaid", nip: "", typ: "" })),
    ["FV 1/11/2026", "910001", null, null, null, 1230, null, null, null, "unpaid", null, null, null, null]);
});

Deno.test("plik: nazwa wfirma-faktury-YYYYMMDD-HHMM.txt; linie nigdy w window.__fk (tylko liczby)", () => {
  assertEquals(fk.nazwaPliku(new Date(2026, 11, 4, 7, 5)), "wfirma-faktury-20261204-0705.txt");
  assert(!/fk\.linie|__fk\.linie/.test(src), "linie trzymane tylko w domknięciu");
  assert(/URL\.revokeObjectURL/.test(src) && /\.download = /.test(src), "zapis przez <a download> i zwolnienie URL");
});
