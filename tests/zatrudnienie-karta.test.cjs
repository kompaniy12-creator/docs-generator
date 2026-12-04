// node --test tests/zatrudnienie-karta.test.cjs
// The card of a worker submission (zatrudnienie-karta.js): blocks shown, required terms marked for the HR office,
// and an edit put back into the same keys and value formats the public form stores. Fictional people only.
const test = require('node:test'), assert = require('node:assert/strict');
const K = require('../zatrudnienie-karta.js');
const Z = require('../zatrudnienie-zapis.js');

// fictional identifiers with correct check digits
function pesel(base10) { const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]; let s = 0; for (let i = 0; i < 10; i++) s += w[i] * +base10[i]; return base10 + ((10 - s % 10) % 10); }
function nrb(bban24) { const m = (n) => { let r = 0; for (const c of n) r = (r * 10 + +c) % 97; return r; }; return String(98 - m(bban24 + '252100')).padStart(2, '0') + bban24; }
const PESEL = pesel('9001011234'); // 1990-01-01
const KONTO = nrb('109010140000071219812874');

// the key set of a real submission (umowa zlecenie, wage left for the HR office), with made-up values
const ZLECENIE = {
  a_gmina: 'Testowo', a_kod: '00-001', a_miejscowosc: 'Testowo', a_nrdom: '12', a_nrmiesz: '3', a_powiat: 'testowski', a_ulica: 'Przykładowa', a_wojewodztwo: 'mazowieckie',
  documents: [{ path: 'x/paszport/1.jpg', label: 'Paszport', name: 'skan.jpg' }],
  m_same: true, p_dataur: '1990-01-01', p_doc_typ: 'dowód osobisty', p_dowod: 'ABC123456', p_email: 'jan.testowy@example.com', p_gotowka: false,
  p_imiona: 'Jan', p_miejsceur: 'Testowo', p_nazwisko: 'Testowy', p_nfz: 'Mazowiecki OW NFZ', p_obywatelstwo: 'polskie', p_pesel: PESEL,
  p_telefon: '+48 500 000 000', p_us: 'US Testowo', u_do: '2027-05-31', u_godziny_zmienne: true, u_jedn: 'godz', u_miejsce: 'Testowo, ul. Fikcyjna 1',
  u_od: '2026-12-08', u_stanowisko: 'magazyn', u_typ: 'zlecenie', u_stawka: '', u_minimalna: false, u_bezterminowo: false, u_godziny: '',
  z_email: 'biuro@example.com', z_kod: '00-950', z_miasto: 'Testowo', z_nazwa: 'Przykładowa Sp. z o.o.', z_nip: '5260001246', z_regon: '000000000', z_ulica: 'ul. Fikcyjna 1',
  p_nopesel: false, praca_sami: false, r_has: false, r_dodatkowi: [], zamow_praca: null,
};
// what the page reads from a block's inputs that show the payload unchanged (fields of the other contract type hidden)
function wejscie(blokId, p) {
  const b = K.BLOK[blokId], w = {};
  b.pola.forEach((k) => {
    const f = K.F[k];
    if (f.typ && f.typ !== p.u_typ) return;
    if (f.pok) { const [cb, on] = f.pok.split(':'); if ((on === '1') !== (p[cb] === true)) return; }
    w[k] = f.t === 'check' ? p[k] === true : (f.zal && p[f.zal] === true ? '' : (p[k] == null ? (k === 'u_rodzaj' ? 'okreslony' : '') : p[k]));
  });
  return w;
}

test('widok: bloki w kolejności formularza; puste warunki umowy oznaczone dla działu kadr, nie ukryte', () => {
  assert.deepEqual(K.widoczne(ZLECENIE).map((b) => b.id), ['umowa', 'firma', 'pracownik', 'adres', 'kontakt', 'rodzina']);
  const h = K.blokHTML(K.BLOK.umowa, ZLECENIE, false, 't');
  assert.match(h, /Wynagrodzenie<\/dt><dd><span class="pill do-uz">do uzupełnienia przez dział kadr<\/span>/);
  assert.match(h, /Liczba godzin<\/dt><dd>zmienna — klient przesyła liczbę godzin co miesiąc/);
  assert.match(h, /Zakres czynności<\/dt><dd>magazyn/);
  assert.match(h, /Do dnia<\/dt><dd>31\.05\.2027/);
  assert.match(h, /data-upr="kadry\.dane\.edycja"/);
  assert.match(K.blokHTML(K.BLOK.adres, ZLECENIE, false, 't'), /Adres zameldowania<\/dt><dd>taki sam jak zamieszkania/);
  const kontakt = K.blokHTML(K.BLOK.kontakt, Object.assign({}, ZLECENIE, { p_konto: KONTO }), false, 't');
  assert.match(kontakt, new RegExp('na konto ' + KONTO.slice(0, 2) + ' ' + KONTO.slice(2, 6)));
});

test('widok: cudzoziemiec z terminami, umowa o pracę, minimalne, gotówka, brak PESEL, zamówienie', () => {
  const p = Object.assign({}, ZLECENIE, { p_obywatelstwo: 'ukraińskie', p_nopesel: true, p_pesel: '', p_karta_do: '2027-03-31', p_paszport_bezterm: true,
    u_typ: 'praca', u_rodzaj: 'okreslony', u_wymiar: '1/2 etatu', u_minimalna: true, u_jedn: 'mies', p_gotowka: true, zamow_praca: { k: 'oswiadczenie' } });
  assert.deepEqual(K.widoczne(p).map((b) => b.id), ['umowa', 'firma', 'pracownik', 'adres', 'kontakt', 'terminy', 'rodzina', 'legalizacja']);
  const u = K.blokHTML(K.BLOK.umowa, p, false, 't');
  assert.match(u, /umowa o pracę — na czas określony/);
  assert.match(u, /minimalne ustawowe — wynagrodzenie miesięczne/);
  assert.match(u, /Wymiar czasu pracy<\/dt><dd>1\/2 etatu/);
  assert.match(K.blokHTML(K.BLOK.pracownik, p, false, 't'), /PESEL<\/dt><dd>brak/);
  const t = K.blokHTML(K.BLOK.terminy, p, false, 't');
  assert.match(t, /Karta pobytu<\/dt><dd>31\.03\.2027/);
  assert.match(t, /Paszport<\/dt><dd>bezterminowo/);
  assert.match(K.blokHTML(K.BLOK.kontakt, p, false, 't'), /gotówką/);
  const l = K.blokHTML(K.BLOK.legalizacja, p, false, 't');
  assert.match(l, /Oświadczenie o powierzeniu pracy cudzoziemcowi.*150 zł/);
  assert.doesNotMatch(l, /data-bact="edytuj"/); // the order is not changed here
});

test('wartości zawsze ucieczkowane — w widoku i w polach edycji', () => {
  const zly = '<img src=x onerror=alert(1)>"';
  const p = Object.assign({}, ZLECENIE, { u_stanowisko: zly, p_imiona: zly, u_typ: zly });
  for (const b of K.BLOKI) for (const ed of [false, true]) {
    const h = K.blokHTML(b, p, ed, 't');
    assert.doesNotMatch(h, /<img/, b.id + (ed ? ' edycja' : ''));
  }
});

test('edycja bez zmian nie wysyła niczego — klucze i formaty jak z formularza', () => {
  const praca = Object.assign({}, ZLECENIE, { u_typ: 'praca', u_rodzaj: 'probny', u_wymiar: 'pełny etat', u_jedn: 'mies', u_stawka: '4806', u_do: '2027-03-07',
    p_obywatelstwo: 'ukraińskie', p_karta_do: '2027-01-01', m_same: false, m_ulica: 'Inna', m_kod: '00-002', p_konto: KONTO,
    r_has: true, r_imienazwisko: 'Anna Testowa', r_pesel: pesel('1521011234'), r_dodatkowi: [{ pesel: '', dataur: '2019-05-05', imienazwisko: 'Ola Testowa', pokrew: 'dziecko', adres: '' }] });
  for (const p of [ZLECENIE, praca]) for (const b of K.widoczne(p)) {
    if (b.tylkoPodglad) continue;
    const rodz = b.rodzina ? (p.r_dodatkowi || []).concat([{}]) : null;
    const z = K.zbierz(b.id, wejscie(b.id, p), p, rodz);
    // a submission sent without a wage cannot be saved from Umowa until the wage is filled in (required since 2026-12-03)
    if (b.id === 'umowa' && !p.u_stawka && p.u_minimalna !== true) { assert.ok(z.bledy.u_stawka, 'brak stawki'); continue; }
    assert.deepEqual(z.bledy, {}, b.id);
    assert.deepEqual(Z.roznica(p, z.po).zmiany, {}, b.id + ' ' + p.u_typ);
  }
});

test('umowa: bezterminowo, minimalne, typ umowy — jak collect() formularza; walidacja kwoty i dat', () => {
  let z = K.zbierz('umowa', Object.assign(wejscie('umowa', ZLECENIE), { u_stawka: '31,40', u_godziny_zmienne: false, u_godziny: '160' }), ZLECENIE);
  assert.deepEqual(Z.roznica(ZLECENIE, z.po).zmiany, { u_stawka: '31,40', u_godziny_zmienne: false, u_godziny: '160' });
  z = K.zbierz('umowa', Object.assign(wejscie('umowa', ZLECENIE), { u_bezterminowo: true, u_minimalna: true, u_stawka: '', u_jedn: '' }), ZLECENIE);
  assert.equal(z.po.u_do, ''); assert.equal(z.po.u_jedn, 'godz'); assert.equal(z.po.u_stawka, '');
  // switching to umowa o pracę: the form's values for that type
  z = K.zbierz('umowa', { u_typ: 'praca', u_rodzaj: '', u_bezterminowo: true, u_stawka: '5000', u_wymiar: 'pełny etat', u_od: '2026-12-08', u_do: '' }, ZLECENIE);
  assert.equal(z.po.u_rodzaj, 'nieokreslony'); assert.equal(z.po.u_jedn, 'mies');
  for (const zla of ['-5', '0', 'abc', '12,345']) assert.ok(K.zbierz('umowa', { u_typ: 'zlecenie', u_stawka: zla }, ZLECENIE).bledy.u_stawka, zla);
  assert.ok(K.zbierz('umowa', { u_typ: 'zlecenie', u_od: '2027-01-10', u_do: '2027-01-01' }, ZLECENIE).bledy.u_do);
  assert.ok(K.zbierz('umowa', { u_typ: 'praca', u_rodzaj: 'probny', u_od: '2026-12-01', u_do: '2027-06-30' }, ZLECENIE).bledy.u_do);
  assert.ok(K.zbierz('umowa', { u_typ: 'zlecenie', u_od: '2026-13-45' }, ZLECENIE).bledy.u_od);
  assert.ok(K.zbierz('umowa', { u_typ: 'zlecenie', u_godziny: '16h' }, ZLECENIE).bledy.u_godziny);
  assert.ok(K.zbierz('umowa', { u_typ: 'zlecenie', u_stawka: '' }, ZLECENIE).bledy.u_stawka, 'stawka wymagana');
  assert.ok(!K.zbierz('umowa', { u_typ: 'zlecenie', u_stawka: '', u_minimalna: true }, ZLECENIE).bledy.u_stawka, 'albo minimalna');
});

test('pracownik, firma, kontakt: PESEL, NIP, konto, e-mail, kod', () => {
  assert.ok(K.zbierz('pracownik', Object.assign(wejscie('pracownik', ZLECENIE), { p_pesel: '90010112345' }), ZLECENIE).bledy.p_pesel);
  assert.match(K.zbierz('pracownik', Object.assign(wejscie('pracownik', ZLECENIE), { p_dataur: '1991-01-01' }), ZLECENIE).bledy.p_dataur, /nie zgadza się z PESEL \(01\.01\.1990\)/);
  const bez = K.zbierz('pracownik', Object.assign(wejscie('pracownik', ZLECENIE), { p_nopesel: true, p_pesel: '' }), ZLECENIE);
  assert.deepEqual(Z.roznica(ZLECENIE, bez.po).zmiany, { p_nopesel: true, p_pesel: '' });
  assert.ok(K.zbierz('pracownik', Object.assign(wejscie('pracownik', ZLECENIE), { p_nazwisko: ' ' }), ZLECENIE).bledy.p_nazwisko);
  const f = K.zbierz('firma', Object.assign(wejscie('firma', ZLECENIE), { z_nip: '526-000-12-46' }), ZLECENIE);
  assert.equal(f.po.z_nip, '5260001246'); assert.deepEqual(f.bledy, {});
  assert.ok(K.zbierz('firma', Object.assign(wejscie('firma', ZLECENIE), { z_nip: '5260001247', z_email: 'zly@', z_kod: '00950' }), ZLECENIE).bledy.z_nip);
  const k = K.zbierz('kontakt', Object.assign(wejscie('kontakt', ZLECENIE), { p_konto: 'PL' + KONTO.slice(0, 25) + ((+KONTO[25] + 1) % 10) }), ZLECENIE);
  assert.match(k.bledy.p_konto, /cyfrę kontrolną/);
  assert.deepEqual(K.zbierz('kontakt', Object.assign(wejscie('kontakt', ZLECENIE), { p_konto: 'PL ' + KONTO }), ZLECENIE).bledy, {});
  assert.equal(K.zbierz('kontakt', Object.assign(wejscie('kontakt', ZLECENIE), { p_gotowka: true, p_konto: '' }), ZLECENIE).po.p_konto, '');
  assert.ok(K.zbierz('adres', Object.assign(wejscie('adres', ZLECENIE), { a_kod: '1234' }), ZLECENIE).bledy.a_kod);
});

test('terminy i rodzina: bezterminowo czyści datę; kolejni członkowie jak w formularzu; nie zmienia się dokumentów ani statusu', () => {
  const t = K.zbierz('terminy', Object.assign(wejscie('terminy', ZLECENIE), { p_karta_bezterm: true, p_karta_do: '' }), ZLECENIE);
  assert.deepEqual(Z.roznica(ZLECENIE, t.po).zmiany, { p_karta_bezterm: true });
  const r = K.zbierz('rodzina', Object.assign(wejscie('rodzina', ZLECENIE), { r_has: true, r_imienazwisko: 'Anna Testowa' }), ZLECENIE, [{ imienazwisko: 'Ola Testowa', pesel: '', dataur: '2019-05-05', pokrew: 'dziecko', adres: '' }, {}]);
  assert.deepEqual(r.po.r_dodatkowi, [{ imienazwisko: 'Ola Testowa', pesel: '', dataur: '2019-05-05', pokrew: 'dziecko', adres: '' }]);
  assert.ok(K.zbierz('rodzina', { r_has: true }, ZLECENIE, [{ pesel: '123' }]).bledy.rx0_pesel);
  // keys no block may write
  const wszystkie = [].concat(...K.BLOKI.filter((b) => b.pola).map((b) => b.pola));
  for (const k of ['documents', 'status', 'wyslano', 'komplet', '_powiadomiono', 'zamow_praca', 'praca_sami', 'k_zus', 'k_pup']) assert.ok(!wszystkie.includes(k), k);
  assert.ok(K.zbierz('legalizacja', { zamow_praca: 'x' }, ZLECENIE).bledy._);
  // extra keys typed into the inputs object are ignored
  assert.ok(!('komplet' in K.zbierz('firma', Object.assign(wejscie('firma', ZLECENIE), { komplet: 'x' }), ZLECENIE).po));
});

test('dane z formularza publicznego: członkowie rodziny i nazwy z prototypu nie psują widoku', () => {
  const zly = '<svg onload=alert(1)>';
  const p = Object.assign({}, ZLECENIE, { r_has: true, r_imienazwisko: zly, r_dodatkowi: [{ imienazwisko: zly, adres: zly }, null, 'x', 5], u_typ: 'constructor', u_rodzaj: '__proto__' });
  for (const ed of [false, true]) assert.doesNotMatch(K.blokHTML(K.BLOK.rodzina, p, ed, 't'), /<svg/);
  const h = K.blokHTML(K.BLOK.umowa, p, false, 't');
  assert.doesNotMatch(h, /function|native code/);
  assert.match(h, /Rodzaj umowy<\/dt><dd>constructor</);
  assert.equal(K.typ('toString'), '');
  assert.equal(K.typ('praca'), 'umowa o pracę');
});

test('telefon zapisany jak w formularzu (telNorm); stary numer z importu zostaje', () => {
  const w = (tel) => K.zbierz('kontakt', Object.assign(wejscie('kontakt', ZLECENIE), { p_telefon: tel }), ZLECENIE);
  assert.equal(w('500000000').po.p_telefon, '+48 500 000 000');
  assert.equal(w('0048 500-000-000').po.p_telefon, '+48 500 000 000');
  assert.equal(w('00380501234567').po.p_telefon, '+380501234567');
  assert.ok(w('12').bledy.p_telefon);
  const stary = Object.assign({}, ZLECENIE, { p_telefon: 'tel. 500 000 000 wew. 2' });
  const s = K.zbierz('kontakt', Object.assign(wejscie('kontakt', stary), { p_nfz: 'Śląski OW NFZ' }), stary);
  assert.deepEqual(s.bledy, {});
  assert.deepEqual(Z.roznica(stary, s.po).zmiany, { p_nfz: 'Śląski OW NFZ' });
});

test('umowa: termin zgłoszenia do ZUS z u_od, oznaczenie po terminie / krótki termin, potwierdzenie klienta (tylko podgląd)', () => {
  const zegar = K.teraz;
  try {
    K.teraz = () => new Date('2026-12-03T12:00:00+01:00');
    // u_od 2026-12-08 -> deadline 15.12.2026, plenty of time: no mark
    let h = K.blokHTML(K.BLOK.umowa, ZLECENIE, false, 't');
    assert.match(h, /Zgłoszenie do ZUS \(7 dni od rozpoczęcia\)<\/dt><dd>do 15\.12\.2026<\/dd>/);
    // u_od 2026-11-20 -> 27.11.2026 passed; the client's acknowledgment shown
    const p = Object.assign({}, ZLECENIE, { u_od: '2026-11-20', zus_termin: '2026-11-27', zus_ostrzezenie: 'po_terminie', zus_potwierdzono: '2026-12-03T10:15:00.000Z' });
    h = K.blokHTML(K.BLOK.umowa, p, false, 't');
    assert.match(h, /do 27\.11\.2026 <span class="pill zus-po">termin minął<\/span>/);
    assert.match(h, /Ostrzeżenie ZUS w formularzu<\/dt><dd>po terminie \(termin 27\.11\.2026\) — klient potwierdził, że odpowiedzialność za termin ponosi pracodawca, 03\.12\.2026 11:15/);
    // u_od 2026-11-26 -> 03.12.2026 today at 12:00: 5 office hours left
    h = K.blokHTML(K.BLOK.umowa, Object.assign({}, ZLECENIE, { u_od: '2026-11-26' }), false, 't');
    assert.match(h, /do 03\.12\.2026 <span class="pill do-uz">zostało mało czasu<\/span>/);
    // an unknown warning value from the public form is not shown; no u_od, no row
    assert.doesNotMatch(K.blokHTML(K.BLOK.umowa, Object.assign({}, p, { zus_ostrzezenie: '<b>x' }), false, 't'), /Ostrzeżenie ZUS|<b>x/);
    assert.doesNotMatch(K.blokHTML(K.BLOK.umowa, Object.assign({}, ZLECENIE, { u_od: '' }), false, 't'), /Zgłoszenie do ZUS/);
    // the ZUS keys are not edited from the card: not among the block's fields, an edit leaves them out
    assert.ok(!K.BLOK.umowa.pola.some((k) => /^zus_/.test(k)));
    const z = K.zbierz('umowa', Object.assign(wejscie('umowa', p), { u_stawka: '31,40', zus_ostrzezenie: 'x', zus_termin: '2030-01-01' }), p);
    assert.ok(!Object.keys(z.po).some((k) => /^zus_/.test(k)));
  } finally { K.teraz = zegar; }
});

test('komplet: otwierana tylko ścieżka z history.js; stan: wygenerowano, wysłano, dane zmienione po', () => {
  // the same shape as wyslij-komplet accepts
  assert.ok(K.kompletSciezkaOk('umowa-zlecenie/2026-12-03/ab12-cd34.pdf'));
  for (const zla of ['umowa-zlecenie/2026-12-03/../x.pdf', 'zatrudnienie-dokumenty/2026-12-03/a.pdf', 'umowa-zlecenie/2026-12-03/a.PDF',
    'umowa-zlecenie/2026-12-03/a b.pdf', '/umowa-zlecenie/2026-12-03/a.pdf', 'umowa-zlecenie/26-12-03/a.pdf', '', null, 12, { path: 'x' }]) {
    assert.equal(K.kompletSciezkaOk(zla), false, String(zla));
  }
  assert.equal(K.kompletNazwa('Umowa zlecenie — Jan Testowy.pdf'), 'Umowa_zlecenie_Jan_Testowy.pdf');
  assert.equal(K.kompletNazwa(''), 'komplet.pdf');
  // Warsaw time whatever the zone of the computer: 09:30 UTC in winter = 10:30, in summer = 11:30
  assert.equal(K.czasWarszawa('2026-12-03T09:30:00Z'), '03.12.2026 10:30');
  assert.equal(K.czasWarszawa('2026-07-01T09:30:00Z'), '01.07.2026 11:30');
  assert.equal(K.czasWarszawa('nie data'), '');

  // no komplet
  assert.deepEqual(K.kompletStan({}, ''), { jest: false });
  let h = K.kompletHTML(ZLECENIE, '');
  assert.match(h, /data-kstan="brak"/); assert.match(h, /Nie wygenerowano/); assert.doesNotMatch(h, /data-kact/);

  const komplet = { path: 'umowa-zlecenie/2026-12-03/ab12-cd34.pdf', filename: 'Umowa_zlecenie_Jan_Testowy.pdf', at: '2026-12-03T09:30:00Z' };
  // generated, not sent; an older komplet was sent before it
  let p = Object.assign({}, ZLECENIE, { komplet, wyslano: [{ at: '2026-12-02T08:00:00Z', by: 'kadry@example.com', email: 'biuro@example.com', telegram: false }] });
  let s = K.kompletStan(p, '');
  assert.equal(s.ok, true); assert.equal(s.kiedy, '03.12.2026 10:30'); assert.deepEqual(s.wyslano, []);
  assert.deepEqual(s.wczesniej, { kiedy: '02.12.2026 09:00', komu: 'e-mail biuro@example.com' }); assert.equal(s.nieaktualny, false);
  h = K.kompletHTML(p, '');
  assert.match(h, /Umowa_zlecenie_Jan_Testowy\.pdf/); assert.match(h, /data-kstan="niewyslany">jeszcze nie/);
  assert.match(h, /data-kact="podglad" data-upr="kadry\.komplet"/); assert.match(h, /data-kact="pobierz" data-upr="kadry\.komplet"/);
  assert.doesNotMatch(h, /nieaktualny/);

  // sent by e-mail and Telegram after it was generated
  p = Object.assign({}, p, { wyslano: p.wyslano.concat([{ at: '2026-12-03T10:05:00Z', email: 'biuro@example.com', telegram: true }]) });
  s = K.kompletStan(p, '');
  assert.deepEqual(s.wyslano, [{ kiedy: '03.12.2026 11:05', komu: 'e-mail biuro@example.com i Telegram klienta' }]);
  assert.match(K.kompletHTML(p, ''), /data-kstan="wyslany">03\.12\.2026 11:05 — e-mail biuro@example\.com i Telegram klienta/);

  // data changed after the komplet: marked; a change before it is not
  assert.equal(K.kompletStan(p, '2026-12-03T09:31:00Z').nieaktualny, true);
  assert.equal(K.kompletStan(p, '2026-12-03T09:29:00Z').nieaktualny, false);
  assert.match(K.kompletHTML(p, '2026-12-03T09:31:00Z'), /data-kstan="nieaktualny">Dane zgłoszenia zmieniono po wygenerowaniu/);

  // an edited payload: a path outside the komplet shape has no buttons; the name is escaped
  h = K.kompletHTML(Object.assign({}, p, { komplet: { path: 'zatrudnienie-dokumenty/x/paszport.jpg', filename: 'a.pdf' } }), '');
  assert.match(h, /data-kstan="zla"/); assert.doesNotMatch(h, /data-kact/);
  h = K.kompletHTML(Object.assign({}, p, { komplet: Object.assign({}, komplet, { filename: '<img src=x>.pdf' }) }), '');
  assert.doesNotMatch(h, /<img/);
});

test('skany: czekamy, przypomnienia, wstrzymanie, skany wpłynęły, potwierdzenia z formularza', () => {
  const stary = K.teraz;
  K.teraz = () => new Date('2026-12-08T09:00:00Z');
  try {
    const komplet = { path: 'umowa-zlecenie/2026-12-03/ab12-cd34.pdf', filename: 'Umowa.pdf', at: '2026-12-03T08:00:00Z' };
    const MID = '<komplet-1@td-group.pl>';
    const wys = { at: '2026-12-03T09:00:00Z', by: 'kadry@example.com', email: 'biuro@example.com', telegram: false, message_id: MID, temat: 'Dokumenty do podpisu — Jan Testowy' };
    let p = Object.assign({}, ZLECENIE, { komplet, wyslano: [wys] });
    // an older submission: no confirmations, nothing about them
    let h = K.kompletHTML(p, '', 'wyslane');
    assert.doesNotMatch(h, /potwierdził/);
    assert.match(h, /data-kstan="czekamy">czekamy — 5 dni od wysłania/);
    assert.match(h, /data-kstan="przypomnienia">jeszcze nie wysłano/);
    assert.match(h, /data-sact="wstrzymaj" data-upr="kadry\.dane\.edycja"/);
    // reminders of this komplet mail only; a failed one counted apart
    p = Object.assign({}, p, { przypomnienia_skany: [
      { at: '2026-12-07T05:30:00Z', n: 1, do: 'biuro@example.com', komplet: MID, wynik: 'ok' },
      { at: '2026-12-01T05:30:00Z', n: 1, do: 'biuro@example.com', komplet: '<stary@td-group.pl>', wynik: 'ok' },
      { at: '2026-12-08T05:30:00Z', n: 2, do: 'biuro@example.com', komplet: MID, wynik: 'blad' }] });
    h = K.kompletHTML(p, '', 'wyslane');
    assert.match(h, /wysłane: 07\.12\.2026 06:30 <span class="nic">\(nieudane: 1\)/);
    // paused
    h = K.kompletHTML(Object.assign({}, p, { przypomnienia_stop: { at: '2026-12-08T08:00:00Z', by: 'kadry@example.com' } }), '', 'wyslane');
    assert.match(h, /data-kstan="wstrzymane">Wstrzymane 08\.12\.2026 09:00 \(kadry@example\.com\)/);
    assert.match(h, /data-sact="wznow"/); assert.doesNotMatch(h, /data-sact="wstrzymaj"/);
    // Telegram only: no reminders, no button
    h = K.kompletHTML(Object.assign({}, p, { wyslano: [{ at: wys.at, email: 'biuro@example.com', telegram: true }] }), '', 'wyslane');
    assert.match(h, /nie są wysyłane — komplet nie poszedł e-mailem z portalu/); assert.doesNotMatch(h, /data-sact/);
    // scans arrived: a link to the message in Poczta (only a uuid), no pause button
    const sk = { at: '2026-12-08T07:00:00Z', wiadomosc: '33333333-0000-4000-8000-000000000003', zalaczniki: 2 };
    h = K.kompletHTML(Object.assign({}, p, { skany_wplynely: sk }), '', 'wyslane');
    assert.match(h, /data-kstan="skany">wpłynęły 08\.12\.2026 08:00 \(załączniki: 2\) — <a href="poczta\.html\?w=33333333-0000-4000-8000-000000000003"/);
    assert.match(h, /Skany sprawdzone — podpisane, zatrudnij/); assert.doesNotMatch(h, /data-sact|data-kstan="czekamy"/);
    h = K.kompletHTML(Object.assign({}, p, { skany_wplynely: Object.assign({}, sk, { wiadomosc: '"><script>' }) }), '', 'wyslane');
    assert.doesNotMatch(h, /poczta\.html|<script/);
    // not sent yet: no scans rows at all
    assert.doesNotMatch(K.kompletHTML(Object.assign({}, ZLECENIE, { komplet }), '', 'sprawdzone'), /Skany od klienta|Przypomnienia/);
    // the client's confirmations from the form, read-only, also before a komplet exists
    const potw = { potw_skany: '2026-12-02T14:10:00Z', potw_rodo: '2026-12-02T14:10:00Z' };
    h = K.kompletHTML(Object.assign({}, p, potw), '', 'wyslane');
    assert.match(h, /Klient potwierdził w formularzu<\/dt><dd data-kstan="potw">odeśle podpisane skany w odpowiedzi na e-mail \(02\.12\.2026 15:10\)<br>zapoznał się z informacją o danych osobowych/);
    assert.match(K.kompletHTML(Object.assign({}, ZLECENIE, potw), '', 'nowe'), /data-kstan="brak">[^]*data-kstan="potw"/);
    // who checked the signatures
    assert.match(K.kompletHTML(Object.assign({}, p, { podpisane_sprawdzil: { at: '2026-12-08T10:00:00Z', by: 'kadry@example.com' } }), '', 'zatrudniony'), /Podpisy sprawdził<\/dt><dd data-kstan="podpisane">kadry@example\.com, 08\.12\.2026 11:00/);
  } finally { K.teraz = stary; }
});

test('edycja bloku nigdy nie zapisuje potwierdzeń z formularza ani stanu skanów', () => {
  const p = Object.assign({}, ZLECENIE, { potw_skany: '2026-12-02T14:10:00Z', potw_rodo: '2026-12-02T14:10:00Z', skany_wplynely: { at: '2026-12-08T07:00:00Z' }, przypomnienia_stop: { at: 'x' } });
  const chronione = ['potw_skany', 'potw_rodo', 'skany_wplynely', 'przypomnienia_skany', 'przypomnienia_stop', 'podpisane_sprawdzil'];
  K.BLOKI.filter((b) => b.pola).forEach((b) => {
    chronione.forEach((k) => assert.ok(!b.pola.includes(k), b.id + ' ma pole ' + k));
    const z = K.zbierz(b.id, wejscie(b.id, p), p, []);
    const d = Z.roznica(p, z.po);
    chronione.forEach((k) => assert.ok(!(k in z.po) && !(k in d.zmiany), b.id + ' zapisuje ' + k));
  });
});

// ---------------- Kontrola automatyczna (shadow mode) ----------------
test('autokontrolaHTML: says it is a test mode, shows the verdict, links each problem to its block, escapes texts', () => {
  const w = { at: '2026-12-07T08:00:00Z', werdykt: 'do_sprawdzenia', problemy: [
    { kod: 'kod_pocztowy', waga: 'blad', pola: ['a_kod'], blok: 'adres', tekst: 'Kod pocztowy nie jest w formacie 00-000.' },
    { kod: 'dokumenty_tresc', waga: 'reczne', pola: ['documents'], blok: 'dokumenty', tekst: 'Treść skanów <b>' },
    { kod: 'x', waga: 'blad', pola: [], blok: 'constructor', tekst: 'zły blok' },
    { kod: 'wzor_standardowy', waga: 'info', pola: ['u_stanowisko'], blok: 'umowa', tekst: 'Wzór standardowy.' }] };
  const h = K.autokontrolaHTML(w, { wynik: 'przeoczenie', przeoczone: ['u_stanowisko'], falszywe: ['kod_pocztowy'] });
  assert.match(h, /Tryb testowy — portal niczego nie wysyła sam/);
  assert.match(h, /data-ak-werdykt="do_sprawdzenia"/);
  assert.match(h, /data-ak-blok="adres"[^>]*>przejdź do pola: Kod pocztowy/);
  assert.match(h, /data-ak-blok="dokumenty"/);
  assert.doesNotMatch(h, /data-ak-blok="constructor"/, 'only the card\'s own blocks');
  assert.match(h, /Treść skanów &lt;b&gt;/);
  assert.match(h, /Wzór standardowy\./);             // info line, not in the list
  assert.match(h, /data-ak-por="przeoczenie"/);
  assert.match(h, /Stanowisko \/ zakres czynności/);   // the field's label, not its key
  assert.match(h, /Kod pocztowy nie w formacie 00-000/); // the rule's label
  assert.match(h, /data-ak="sprawdz" data-upr="kadry.zgloszenia"/);
});
test('autokontrolaHTML: not checked yet / loading / error / ready without problems', () => {
  assert.match(K.autokontrolaHTML(null), /data-ak-stan="brak"/);
  assert.match(K.autokontrolaHTML(null, null, 'laduje'), /data-ak-stan="laduje"/);
  assert.match(K.autokontrolaHTML(null, null, 'blad'), /data-ak-stan="blad"/);
  const h = K.autokontrolaHTML({ werdykt: 'gotowe', problemy: [] }, null);
  assert.match(h, /gotowe — portal wysłałby komplet sam/);
  assert.match(h, /Nie znaleziono problemów/);
  assert.match(K.autokontrolaHTML({ werdykt: 'blokada', problemy: 'x' }), /blokada — komplet nie może wyjść/);
});
test('autokontrolaStatHTML: percentages, labels of fields and rules, counts only', () => {
  const h = K.autokontrolaStatHTML({ procent: 87.5, zgodne: 7, decyzji: 8, gotowe_trafnie: 5, gotowe_bledne: 1, wg_wyniku: { zgodne: 7, przeoczenie: 1, w_toku: 3 },
    biezace: { gotowe: 2, do_sprawdzenia: 4 }, przeoczenia: [{ pole: 'p_nfz', n: 1 }], falszywe: [{ kod: 'telefon', n: 2 }], problemy_biezace: [{ kod: 'brak_pola', n: 4 }] });
  assert.match(h, /87,5 % \(7 z 8\)/);
  assert.match(h, /Oddział NFZ — <b>1<\/b>/);
  assert.match(h, /Telefon w nieznanym formacie — <b>2<\/b>/);
  assert.match(h, /do sprawdzenia: 4/);
  assert.match(K.autokontrolaStatHTML({ procent: null }), /brak decyzji do porównania/);
  assert.match(K.autokontrolaStatHTML(null), /Brak danych/);
});
