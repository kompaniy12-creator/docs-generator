// node --test tests/uzupelnij.test.cjs
// Do uzupełnienia (uzupelnij-reguly.js): which worker cards and firms make the Rejestr / the HR billing imprecise,
// the groups, the billing window, the task text without workers' names, and the copy used by the function zadania.
// Fictional people and firms only.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
global.window = global; // obywatelstwo.js is a browser file
require('../obywatelstwo.js');
const R = require('../uzupelnij-reguly.js');
const czytaj = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const NIP_A = '1234563218', NIP_B = '5260001246';
const DZIS = '2026-12-04';
let seq = 0;
const karta = (payload, o = {}) => ({ id: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'), worker_name: o.osoba || 'Jan Testowy', status: o.status || 'zatrudniony', payload });
const pelna = (extra = {}) => Object.assign({ z_nazwa: 'Firma Testowa Alfa', z_nip: NIP_A, u_typ: 'zlecenie', u_od: '2025-03-01', u_do: '2027-02-28', p_obywatelstwo: 'ukraińskie' }, extra);
const firmaA = { id: NIP_A, nip: NIP_A, nazwa: 'Firma Testowa Alfa', status: 'obslugiwany', koniec_od: null, zakres_kadry: true };
const policz = (karty, o = {}) => R.policz(Object.assign({ karty, firmy: [firmaA], ustawienia: [], dzis: DZIS, start: '2026-11', cudzoziemiec: window.Obywatelstwo.cudzoziemiec }, o));
const grupa = (w, kod) => w.grupy.find((g) => g.kod === kod).pozycje;

test('kopia dla funkcji zadania jest identyczna', () => {
  assert.equal(czytaj('supabase/functions/zadania/uzupelnij-reguly.js'), czytaj('uzupelnij-reguly.js'), 'cp uzupelnij-reguly.js supabase/functions/zadania/');
});

test('pełna karta nie ma braków; archiwum i niesprawdzone zgłoszenia są pomijane', () => {
  const w = policz([karta(pelna()), karta({ z_nazwa: 'X' }, { status: 'nowe' }), karta({ z_nazwa: 'Y' }, { status: 'archiwum' })]);
  assert.equal(w.razem, 0);
  assert.deepEqual(w.grupy.map((g) => g.kod), ['bez_konca', 'bez_startu', 'daty_odwrotne', 'firma_bez_nip', 'firma_decyzja', 'bez_zus', 'bez_pup', 'bez_obywatelstwa']);
});

test('umowa bez daty końca: brak u_do i brak „bezterminowo”; bezterminowa (także "true") jest w porządku', () => {
  const a = karta(pelna({ u_do: undefined })), b = karta(pelna({ u_do: '', u_bezterminowo: true })), c = karta(pelna({ u_do: undefined, u_bezterminowo: 'true' }));
  const d = karta(pelna({ u_do: '31.12.2026' }));
  const p = grupa(policz([a, b, c, d]), 'bez_konca');
  assert.deepEqual(p.map((x) => x.id), [a.id, d.id]);
  assert.equal(p[1].brak, 'nieprawidłowa data końca umowy');
  assert.equal(p[0].klient, NIP_A);
});

test('bez daty rozpoczęcia i daty odwrócone (bezterminowa nie ma końca, więc nie jest odwrócona)', () => {
  const a = karta(pelna({ u_od: undefined })), b = karta(pelna({ u_od: '2026-05-01', u_do: '2026-04-30' })), c = karta(pelna({ u_od: '2026-05-01', u_do: '2026-04-30', u_bezterminowo: true }));
  const w = policz([a, b, c]);
  assert.deepEqual(grupa(w, 'bez_startu').map((x) => x.id), [a.id]);
  assert.deepEqual(grupa(w, 'daty_odwrotne').map((x) => x.id), [b.id]);
});

test('ZUS i urząd pracy: tylko start w oknie rozliczeniowym i nie później niż dziś', () => {
  const stary = karta(pelna({ u_od: '2026-10-31' }));
  const nowy = karta(pelna({ u_od: '2026-11-03', _import: { z: 'wfirma' } }));
  const jutro = karta(pelna({ u_od: '2026-12-05' }));
  const zus = karta(pelna({ u_od: '2026-12-01', k_zus: '2026-12-02' }));
  const w = policz([stary, nowy, jutro, zus]);
  assert.equal(w.od, '2026-11-01');
  assert.deepEqual(grupa(w, 'bez_zus').map((x) => x.id), [nowy.id]);
  assert.equal(grupa(w, 'bez_zus')[0].import, true);
  assert.deepEqual(grupa(w, 'bez_pup').map((x) => x.id).sort(), [nowy.id, zus.id].sort());
});

test('urząd pracy: nie dotyczy Polaka i obywatela UE, zamówienia biura ani powiadomienia składanego przez klienta', () => {
  const od = { u_od: '2026-12-01', k_zus: '2026-12-01' };
  const pl = karta(pelna(Object.assign({ p_obywatelstwo: 'polskie' }, od))), lt = karta(pelna(Object.assign({ p_obywatelstwo: 'litewskie' }, od)));
  const zam = karta(pelna(Object.assign({ zamow_praca: { k: 'powiadomienie' } }, od))), sami = karta(pelna(Object.assign({ praca_sami: true }, od)));
  const zrob = karta(pelna(Object.assign({ k_pup: '2026-12-02' }, od))), by = karta(pelna(Object.assign({ p_obywatelstwo: 'białoruskie' }, od)));
  const p = grupa(policz([pl, lt, zam, sami, zrob, by]), 'bez_pup');
  assert.deepEqual(p.map((x) => x.id), [by.id]);
  assert.equal(p[0].obywatelstwo, 'białoruskie');
});

test('obywatelstwo: puste albo same spacje', () => {
  const a = karta(pelna({ p_obywatelstwo: '  ' })), b = karta(pelna({ p_obywatelstwo: undefined }));
  assert.equal(grupa(policz([a, b]), 'bez_obywatelstwa').length, 2);
});

test('okno rozliczeniowe: poprzedni miesiąc, nigdy przed startem rozliczeń; przełom roku', () => {
  assert.equal(R.oknoOd('2026-12-04', '2026-11'), '2026-11-01');
  assert.equal(R.oknoOd('2026-11-15', '2026-11'), '2026-11-01');
  assert.equal(R.oknoOd('2027-01-10', '2026-11'), '2026-12-01');
  assert.equal(R.oknoOd('2027-03-01', ''), '2027-02-01');
});

test('firma bez NIP: jedna pozycja na firmę z listą jej kart; bez NIP nie ma decyzji o rozliczeniu', () => {
  const a = karta(pelna({ z_nip: '', z_nazwa: 'Bezimienna  Spółka' })), b = karta(pelna({ z_nip: '12', z_nazwa: 'bezimienna spółka' }));
  const w = policz([a, b], { firmy: [], ustawienia: [] });
  const f = grupa(w, 'firma_bez_nip');
  assert.equal(f.length, 1);
  assert.equal(f[0].klient, 'nazwa:bezimienna spółka');
  assert.deepEqual(f[0].karty.sort(), [a.id, b.id].sort());
  assert.equal(f[0].pracownikow, 2);
  assert.equal(grupa(w, 'firma_decyzja').length, 0);
});

test('firma do decyzji: spoza bazy, zakończona, wstrzymana, bez osoby z kadr — dopóki nikt nie ustawił rozliczeń', () => {
  const kB = karta(pelna({ z_nip: NIP_B, z_nazwa: 'Firma Testowa Beta' }));
  const baza = (o) => [firmaA, Object.assign({ id: NIP_B, nip: NIP_B, nazwa: 'Beta z bazy', status: 'obslugiwany', koniec_od: null, zakres_kadry: true }, o)];
  assert.match(grupa(policz([kB], { firmy: [firmaA] }), 'firma_decyzja')[0].brak, /nie ma w Bazie/);
  assert.match(grupa(policz([kB], { firmy: baza({ status: 'zakonczony', koniec_od: '2026-10-31' }) }), 'firma_decyzja')[0].brak, /zakończona od 31\.10\.2026/);
  assert.equal(grupa(policz([kB], { firmy: baza({ status: 'zakonczony', koniec_od: '2027-01-31' }) }), 'firma_decyzja').length, 0, 'koniec dopiero w przyszłości');
  assert.match(grupa(policz([kB], { firmy: baza({ status: 'wstrzymany' }) }), 'firma_decyzja')[0].brak, /wstrzymana/);
  const bez = grupa(policz([kB], { firmy: baza({ zakres_kadry: false }) }), 'firma_decyzja')[0];
  assert.match(bez.brak, /osoby z kadr/);
  assert.equal(bez.firma, 'Beta z bazy');
  assert.equal(bez.nip, NIP_B);
  // a decision (any settings row) closes it; without access to the settings nothing is reported
  assert.equal(grupa(policz([kB], { firmy: baza({ zakres_kadry: false }), ustawienia: [{ klient: NIP_B, zawieszony: false, bez_faktury: false }] }), 'firma_decyzja').length, 0);
  assert.equal(grupa(policz([kB], { firmy: baza({ zakres_kadry: false }), ustawienia: null }), 'firma_decyzja').length, 0);
  assert.equal(grupa(policz([kB], { firmy: null }), 'firma_decyzja').length, 0);
  assert.equal(grupa(policz([karta(pelna())]), 'firma_decyzja').length, 0, 'obsługiwany klient kadrowy');
});

test('NIP: suma kontrolna', () => {
  assert.equal(R.nipPoprawny(NIP_A), true);
  assert.equal(R.nipPoprawny('123-456-32-18'), true);
  assert.equal(R.nipPoprawny('1234563219'), false);
  assert.equal(R.nipPoprawny('0000000000'), false);
  assert.equal(R.nipPoprawny('123'), false);
});

test('klient karty jak w rozliczeniach (logic.ts klientKarty)', () => {
  assert.equal(R.klientKarty({ z_nip: 'PL 123-456-32-18' }), NIP_A);
  assert.equal(R.klientKarty({ z_nazwa: '  Duża   Firma ' }), 'nazwa:duża firma');
  assert.equal(R.klientKarty({}), null);
  const logic = czytaj('supabase/functions/rozliczenia/logic.ts');
  assert.match(logic, /if \(n\.length === 10\) return n;/);
  assert.match(logic, /return nazwa \? "nazwa:" \+ nazwa\.slice\(0, 200\) : null;/);
});

test('uwagi rozliczenia: pomija te, które strona pokrywa sama, i informacyjne; zna wszystkie kody z logic.ts', () => {
  const f = R.flagiDoPokazania([{ rodzaj: 'brak_daty' }, { rodzaj: 'brak_ceny' }, { rodzaj: 'brak_zus' }, { rodzaj: 'klient_bez_pozycji' }, { rodzaj: 'ponowne_zatrudnienie' }, null]);
  assert.deepEqual(f.map((x) => x.rodzaj), ['brak_ceny', 'klient_bez_pozycji']);
  const kody = [...czytaj('supabase/functions/rozliczenia/logic.ts').matchAll(/^  ([a-z_]+): "/gm)].map((m) => m[1]);
  assert.ok(kody.length >= 14);
  for (const k of R.FLAGI_POMIJANE) assert.ok(kody.includes(k), 'nieznany kod flagi: ' + k);
});

test('kolejność: wg firmy, potem pracownika', () => {
  const w = policz([karta(pelna({ z_nazwa: 'Zeta', p_obywatelstwo: '' }), { osoba: 'B' }), karta(pelna({ z_nazwa: 'Alfa', p_obywatelstwo: '' }), { osoba: 'Z' }), karta(pelna({ z_nazwa: 'Zeta', p_obywatelstwo: '' }), { osoba: 'A' })]);
  assert.deepEqual(grupa(w, 'bez_obywatelstwa').map((x) => x.firma + '/' + x.osoba), ['Alfa/Z', 'Zeta/A', 'Zeta/B']);
});

test('zadanie: liczby i nazwy firm, nigdy nazwisk pracowników; nic otwartego = brak zadania', () => {
  const k = [karta(pelna({ u_do: undefined }), { osoba: 'Olena Fikcyjna' }), karta(pelna({ u_do: undefined }), { osoba: 'Piotr Zmyślony' }),
    karta(pelna({ z_nazwa: 'Firma Testowa Beta', z_nip: NIP_B, p_obywatelstwo: '' }), { osoba: 'Anna Przykładowa' })];
  const t = R.opisZadania(policz(k, { firmy: [firmaA], ustawienia: [] }), '12.2026');
  assert.equal(t.tytul, 'Do uzupełnienia w Rejestrze: 4 sprawy (12.2026)');
  assert.match(t.opis, /• Umowy bez daty końca: 2 \(Firma Testowa Alfa — 2\)/);
  assert.match(t.opis, /• Pracownicy bez obywatelstwa: 1 \(Firma Testowa Beta — 1\)/);
  assert.match(t.opis, /• Firmy do decyzji w rozliczeniach: 1 \(Firma Testowa Beta\)/);
  for (const n of ['Olena', 'Piotr', 'Anna', 'Fikcyjna', 'Zmyślony', 'Przykładowa']) { assert.ok(!t.opis.includes(n), n); assert.ok(!t.tytul.includes(n), n); }
  assert.equal(R.opisZadania(policz([karta(pelna())]), '12.2026'), null);
  // many firms: the first five, then "i jeszcze"
  const duzo = Array.from({ length: 7 }, (_, i) => karta(pelna({ z_nazwa: 'Firma ' + i, p_obywatelstwo: '' })));
  assert.match(R.opisZadania(policz(duzo), '12.2026').opis, /, i jeszcze 2\)/);
});

test('odmiana', () => {
  assert.deepEqual([1, 2, 4, 5, 12, 22, 25, 101].map((n) => R.odmiana(n, 'sprawa', 'sprawy', 'spraw')), ['sprawa', 'sprawy', 'sprawy', 'spraw', 'spraw', 'sprawy', 'spraw', 'spraw']);
});

test('strona: zapis przez ZatrudnienieZapis, pola ładowane obejmują każde pole poprawek, uprawnienia na przyciskach', () => {
  const js = czytaj('uzupelnij.js'), html = czytaj('uzupelnij.html');
  const pola = JSON.parse(/var POLA = (\[[^\]]+\])/.exec(js)[1].replace(/'/g, '"'));
  for (const f of ['u_od', 'u_do', 'u_bezterminowo', 'k_zus', 'k_pup', 'praca_sami', 'p_obywatelstwo', 'z_nip', 'z_nazwa', 'zamow_praca', '_import']) assert.ok(pola.includes(f), f);
  assert.match(js, /window\.ZatrudnienieZapis\.zapisz\(window\.sb, id, r\.zmiany, r\.oczekiwane/);
  assert.match(js, /data-upr="kadry\.dane\.edycja"/);
  assert.match(js, /data-upr="kadry\.rozliczenia\.ustawienia"/);
  assert.match(js, /class="ps-more" data-ps-more=/);
  for (const s of ['obywatelstwo.js', 'zatrudnienie-zapis.js', 'uzupelnij-reguly.js', 'uzupelnij.js', 'auth-guard.js']) assert.ok(html.includes(s), s);
  assert.ok(Array.isArray(window.Obywatelstwo.LISTA) && window.Obywatelstwo.LISTA.includes('ukraińskie'));
});
