// node --test tests/rozliczenia-raport.test.cjs — helpers of rozliczenia-kadr.html (amounts, grouping, client report).
// Fictional people and firms only.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../rozliczenia-raport.js');

const P = [
  { id: '1', usluga: 'obsluga', zgloszenie_id: 'a', osoba: 'Jan Testowy', ilosc: '1.00', cena_netto: '50.00', netto: '50.00', vat: '11.50', brutto: '61.50', vat_stawka: 23, data_zdarzenia: '2026-11-01' },
  { id: '2', usluga: 'zatrudnienie', zgloszenie_id: 'a', osoba: 'Jan Testowy', ilosc: '1.00', cena_netto: '50.00', netto: '50.00', vat: '11.50', brutto: '61.50', vat_stawka: 23, data_zdarzenia: '2026-11-03' },
  { id: '3', usluga: 'uop', zgloszenie_id: 'b', osoba: 'Anna Przykładowa', ilosc: '1.00', cena_netto: '80.00', netto: '80.00', vat: '18.40', brutto: '98.40', vat_stawka: 23 },
  { id: '4', usluga: 'dodatkowe', zgloszenie_id: null, osoba: null, opis: 'Szkolenie BHP <wstępne>', ilosc: '3.00', cena_netto: '0.05', netto: '0.15', vat: '0.03', brutto: '0.18', vat_stawka: 23 },
  { id: '5', usluga: 'obsluga', zgloszenie_id: 'c', osoba: 'Wyłączony Testowy', ilosc: '1.00', cena_netto: '50.00', netto: '50.00', vat: '11.50', brutto: '61.50', vat_stawka: 23, wylaczona: true },
];
const NAZWY = { obsluga: 'Obsługa kadrowa pracownika', zatrudnienie: 'Zatrudnienie pracownika', uop: 'Obsługa kadrowa pracownika — umowa o pracę', dodatkowe: 'Usługa dodatkowa' };

test('kwoty: grosze i zapis po polsku', () => {
  assert.equal(R.gr('50.00'), 5000); assert.equal(R.gr('0,05'), 5); assert.equal(R.gr(null), 0); assert.equal(R.gr('x'), 0);
  assert.equal(R.zl(123456), '1 234,56 zł'); assert.equal(R.zl(5), '0,05 zł'); assert.equal(R.zl(-1500, true), '−15,00');
  assert.equal(R.ilosc('2.00'), '2'); assert.equal(R.ilosc('1.50'), '1,50');
  assert.equal(R.miesiacPl('2026-11'), 'listopad 2026'); assert.equal(R.dataPl('2026-11-03T10:00:00Z'), '03.11.2026');
});

test('sumy: z kwot pozycji (VAT od pozycji), bez wyłączonych', () => {
  assert.deepEqual(R.sumy(P), { netto: 18015, vat: 4143, brutto: 22158, ile: 4 });
  assert.deepEqual(R.sumy([]), { netto: 0, vat: 0, brutto: 0, ile: 0 });
});

test('grupowanie: usługi w kolejności cennika, pracownicy alfabetycznie, pozostałe na końcu', () => {
  const g = R.poUsludze(P, NAZWY);
  assert.deepEqual(g.map((x) => x.usluga), ['obsluga', 'uop', 'zatrudnienie', 'dodatkowe']);
  assert.equal(g[0].ilosc, 1); assert.equal(g[0].netto, 5000); assert.equal(g[0].pozycje.length, 2); // the excluded line is listed, not counted
  const o = R.poPracowniku(P);
  assert.deepEqual(o.map((x) => x.osoba), ['Anna Przykładowa', 'Jan Testowy', '']);
  assert.equal(o[1].pozycje.length, 2); assert.equal(o[1].netto, 10000);
});

test('raport dla klienta: każda usługa per pracownik, podsumowanie, bez wyłączonych, wartości uciekane, stopka RODO', () => {
  const h = R.raportHtml({ firma: 'Przykładowa <Sp. z o.o.>', nip: '5260001246', miesiac: '2026-11', pozycje: P, nazwy: NAZWY, dzis: '2026-12-04' });
  assert.match(h, /^<!doctype html>/);
  assert.match(h, /Rozliczenie usług kadrowych za listopad 2026/);
  assert.match(h, /Przykładowa &lt;Sp\. z o\.o\.&gt; · NIP 5260001246/);
  assert.match(h, /Jan Testowy/); assert.match(h, /Anna Przykładowa/); assert.match(h, /Pozostałe usługi/);
  assert.match(h, /Szkolenie BHP &lt;wstępne&gt;/);
  assert.match(h, /Zatrudnienie pracownika <span[^>]*>\(03\.11\.2026\)/);
  assert.ok(!h.includes('Wyłączony Testowy'));
  assert.match(h, /Razem netto[\s\S]*180,15 zł/); assert.match(h, /Razem brutto[\s\S]*221,58 zł/);
  assert.match(h, /rodo\.html/); assert.match(h, /NIP 7831916366/);
  assert.ok(!/<script/i.test(h));
  const pusty = R.raportHtml({ firma: 'X', miesiac: '2026-11', pozycje: [], dzis: '2026-12-04' });
  assert.match(pusty, /nie było usług do rozliczenia/);
});

test('nazwa pliku: bez znaków diakrytycznych i znaków specjalnych', () => {
  assert.equal(R.nazwaPliku('Łąka & Żurek Sp. z o.o.', '2026-11'), 'Rozliczenie_kadry_2026-11_Laka_Zurek_Sp_z_o_o.html');
  assert.equal(R.nazwaPliku('', '2026-11', 'pdf'), 'Rozliczenie_kadry_2026-11_klient.pdf');
});
