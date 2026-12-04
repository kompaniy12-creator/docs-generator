// node --test tests/pulpit-wlasciciel.test.cjs
// The owner's panels on pulpit.html (pulpit-wlasciciel.js): amounts, months, the ZUS week, freshness, the axis,
// the column chart, the pipeline and the mail kinds. Fictional numbers only.
const test = require('node:test'), assert = require('node:assert/strict');
const W = require('../pulpit-wlasciciel.js');
const Z = require('../zus-termin.js');
const S = W.NBSP;

test('zl: grupy tysięcy, przecinek, grosze tylko poniżej 100 zł', () => {
  assert.equal(W.zl(13780), '13' + S + '780' + S + 'zł');
  assert.equal(W.zl('27194.07'), '27' + S + '194' + S + 'zł');
  assert.equal(W.zl(42.5), '42,50' + S + 'zł');
  assert.equal(W.zl(0), '0' + S + 'zł');
  assert.equal(W.zl(-1250), '−1' + S + '250' + S + 'zł');
  assert.equal(W.zl(null), '0' + S + 'zł');
});

test('krotko: pełna kwota do 10 000, potem tys. i mln', () => {
  assert.equal(W.krotko(9870), '9' + S + '870' + S + 'zł');
  assert.equal(W.krotko(13780), '13,8' + S + 'tys.' + S + 'zł');
  assert.equal(W.krotko(20000, ''), '20' + S + 'tys.');
  assert.equal(W.krotko(513788.1), '514' + S + 'tys.' + S + 'zł');
  assert.equal(W.krotko(1200000), '1,2' + S + 'mln' + S + 'zł');
});

test('miesiac, plData, odmiana', () => {
  assert.equal(W.miesiac('2026-11'), 'listopad 2026');
  assert.equal(W.miesiac('2026-05', true), 'maj');
  assert.equal(W.miesiac('bzdura'), 'bzdura');
  assert.equal(W.plData('2026-10-14T11:52:57Z'), '14.10.2026');
  assert.deepEqual([1, 2, 5, 12, 22, 25, 112].map((n) => W.odmiana(n, 'klient', 'klientów', 'klientów')), ['klient', 'klientów', 'klientów', 'klientów', 'klientów', 'klientów', 'klientów']);
  assert.deepEqual([1, 2, 5, 13, 23].map((n) => W.odmiana(n, 'faktura', 'faktury', 'faktur')), ['faktura', 'faktury', 'faktur', 'faktur', 'faktury']);
});

test('niedziela kończy tydzień (pon–niedz)', () => {
  assert.equal(W.niedziela('2026-12-04'), '2026-12-06'); // Friday
  assert.equal(W.niedziela('2026-12-06'), '2026-12-06'); // Sunday itself
  assert.equal(W.niedziela('2026-12-07'), '2026-12-13'); // Monday
});

test('zus: po terminie / w tym tygodniu / później — terminy z zus-termin.js (święta i soboty)', () => {
  // dzis Fri 4.12.2026, week ends Sun 6.12
  const r = W.zus(['2026-11-20', '2026-11-27', '2026-11-29', '2026-12-03', 'zła data'], '2026-12-04', Z.termin);
  // 20.11 -> 27.11 (past); 27.11 -> 4.12 (today: this week); 29.11 -> 6.12 Sun -> moved to Mon 7.12 (later); 3.12 -> 10.12 (later)
  assert.deepEqual(r, { po_terminie: 1, ten_tydzien: 1, pozniej: 2, najblizszy: '2026-12-04' });
  assert.deepEqual(W.zus([], '2026-12-04', Z.termin), { po_terminie: 0, ten_tydzien: 0, pozniej: 0, najblizszy: null });
});

test('swiezosc: 24 godziny jak windykacja/logic.ts', () => {
  const now = Date.parse('2026-12-04T10:00:00Z');
  assert.equal(W.swiezosc('2026-12-03T12:00:00Z', now).ok, true);
  const s = W.swiezosc('2026-10-14T11:52:57Z', now);
  assert.equal(s.ok, false); assert.equal(s.dni, 50); assert.equal(s.tekst, 'nieaktualne — 50 dni');
  assert.equal(W.swiezosc(null, now).tekst, 'brak synchronizacji');
});

test('skala: okrągły krok, 3–4 linie', () => {
  assert.deepEqual(W.skala(13780), { top: 15000, krok: 5000 });
  assert.deepEqual(W.skala(250), { top: 300, krok: 100 });
  assert.deepEqual(W.skala(0), { top: 1000, krok: 500 });
  const s = W.skala(7400); assert.ok(s.top >= 7400 && s.top / s.krok <= 4);
});

const MIESIACE = [
  { m: '2026-10', netto: 0, klientow: 0, draft: 0, zatwierdzony: 0, zafakturowany: 0, partner: 0 },
  { m: '2026-11', netto: 13780, klientow: 44, draft: 40, zatwierdzony: 3, zafakturowany: 1, partner: 6890 },
  { m: '2026-12', netto: 12130, klientow: 44, draft: 44, zatwierdzony: 0, zafakturowany: 0, partner: 6065 },
];

test('wykres: kolumny, bieżący miesiąc oznaczony, etykiety tylko na dwóch ostatnich, tekst bez HTML z danych', () => {
  const h = W.wykres(MIESIACE, '2026-12');
  assert.equal((h.match(/class="wl-col[ "]/g) || []).length, 3);
  assert.equal((h.match(/class="wl-col teraz"/g) || []).length, 1);
  assert.equal((h.match(/class="wl-val"/g) || []).length, 2);
  assert.match(h, /gru\*/);
  assert.match(h, /aria-label="Netto rozliczeń kadr/);
  assert.match(h, /height:91\.87%/); // 13780 / 15000
  assert.doesNotMatch(W.wykres([{ m: '<b>', netto: 1 }], ''), /<b>/);
});

test('tabela i pasek statusów', () => {
  const t = W.tabela(MIESIACE, true);
  assert.match(t, /<th>Partner<\/th>/);
  assert.ok(t.indexOf('grudzień 2026') < t.indexOf('listopad 2026')); // newest first
  assert.doesNotMatch(W.tabela(MIESIACE, false), /Partner/);
  assert.equal(W.statusy({ draft: 0, zatwierdzony: 0, zafakturowany: 0 }), '');
  const s = W.statusy(MIESIACE[1]);
  assert.match(s, /flex-grow:40/); assert.match(s, /aria-label="Szkice 40, zatwierdzone 3, zafakturowane 1"/);
});

test('etapy lejka w kolejności', () => {
  const e = W.etapy({ nowe: 2, sprawdzone: 1, wyslane_czeka: 3, wyslane_skany: 0, zatrudnieni_mies: 5 });
  assert.deepEqual(e.map((x) => x.n), [2, 1, 3, 0, 5]);
  assert.deepEqual(W.etapy(null).map((x) => x.n), [0, 0, 0, 0, 0]);
});

test('maile: komplety, przypomnienia razem, błędy, nazwy', () => {
  const m = W.maile([{ rodzaj: 'komplet', ok: 4, bledy: 1 }, { rodzaj: 'termin', ok: 2, bledy: 0 }, { rodzaj: 'skany_przypomnienie', ok: 3, bledy: 0 }, { rodzaj: 'nowy_rodzaj', ok: 1, bledy: 0 }]);
  assert.equal(m.komplet, 4); assert.equal(m.przypomnienia, 5); assert.equal(m.bledy, 1); assert.equal(m.wszystkie, 10);
  assert.deepEqual(m.lista[0], { nazwa: 'Komplety dokumentów', ile: 4 });
  assert.ok(m.lista.some((x) => x.nazwa === 'nowy_rodzaj'));
});
