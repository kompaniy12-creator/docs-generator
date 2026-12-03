// node --test tests/klient-wzory.test.cjs
// Client templates (klient-wzory.js): DOCX (mammoth HTML) -> template markup, fields proposed for the usual blanks,
// checks before generating, the wage check and picking the template for a position. Fictional firms and people only.
const test = require('node:test'), assert = require('node:assert/strict');
const K = require('../klient-wzory.js');

// mammoth's HTML of a small contract, with the markers mammothOpcje puts in (⁅C⁆ centred, ⁅N0:2.;⁆ number)
const M = (k) => '⁅' + k + '⁆';
const HTML = [
  '<p>' + M('C') + '<strong>UMOWA ZLECENIA</strong></p>',
  '<p>numer ………………</p><p>z dnia ……………………, zawarta w Testowie</p>',
  '<p><strong>Przykład sp. z o.o.</strong>, reprezentowaną przez Annę Testową,<br />zwaną dalej <strong>Zleceniodawcą</strong>,</p>',
  '<p><strong><br />Panią/Panem………………………</strong>, legitymującym(-ą) się paszportem/dowodem os. seria i nr ……………, zamieszkały/-a przy ul. ………………………, </p>',
  '<p>numer PESEL: …………………,</p>',
  '<h3><a id="_x"></a><strong>§ 1 Przedmiot umowy</strong></h3>',
  '<ol><li>' + M('N0:1.;') + 'Przedmiotem umowy są usługi jako <strong>kierowca</strong>, obejmujące:</li></ol>',
  '<ul><li>przewóz towarów,</li><li>załadunek<ul><li>i rozładunek,</li></ul></li></ul>',
  '<ol><li>' + M('N0:2.;') + '<strong>Podstawa Prawna: </strong>Kodeks cywilny.</li></ol>',
  '<h3><a id="_y"></a>Zleceniodawca może rozwiązać Umowę ze skutkiem natychmiastowym w przypadku:</h3>',
  '<h3>' + M('B0;') + 'powtarzających się odmów,</h3>',
  '<p><strong>§ 4 Wynagrodzenie</strong></p>',
  '<ol><li>' + M('N0:1.;') + 'Wynagrodzenie w wysokości 31,40 PLN brutto za godzinę. (słownie: trzydzieści jeden złotych, 40/100 ).</li></ol>',
  '<p>Zleceniobiorca – imię i nazwisko: ______________________________</p><p>telefon: ______________</p><p>e-mail: ______________</p>',
  '<p>Umowa została zawarta na czas od …………………r. do ..…………………….r.</p>',
  '<p>Dane będą przechowywane w okresie od ……… r. do ……… r.</p>',
  '<p><strong>Podpisy:</strong></p>',
  '<p>………………………………………                                ………………………………………</p>',
  '<p>             Zleceniodawca                                                                   Zleceniobiorca     </p>',
  '<p><strong>                 Załącznik nr 1 – Zakres czynności</strong></p>',
  '<p>…………………………………………                            ..……………………………………<br />Zleceniodawca                                                             Zleceniobiorca</p>',
  '<p>                                                                                         _______________________________</p>',
  '<p><em>                                                     </em>(podpis zleceniobiorcy)</p>',
].join('');

test('mammoth HTML -> markup: title, headings, numbered and bullet points, bold, signatures, page break', () => {
  const t = K.htmlNaWzor(HTML).split('\n');
  assert.equal(t[0], '# UMOWA ZLECENIA');
  assert.ok(t.includes('**Przykład sp. z o.o.**, reprezentowaną przez Annę Testową,'));
  assert.ok(t.includes('zwaną dalej **Zleceniodawcą**,'), 'a <br> starts a new line');
  assert.ok(t.includes('## § 1 Przedmiot umowy'));
  assert.ok(t.includes('1. Przedmiotem umowy są usługi jako **kierowca**, obejmujące:'));
  assert.ok(t.includes('- przewóz towarów,') && t.includes('  - i rozładunek,'), 'nested bullets keep their level');
  assert.ok(t.includes('2. **Podstawa Prawna:** Kodeks cywilny.'), 'numbering continues as in Word, bold spaces moved out');
  assert.ok(t.includes('Zleceniodawca może rozwiązać Umowę ze skutkiem natychmiastowym w przypadku:'), 'a long heading-style sentence is a paragraph');
  assert.ok(t.includes('- powtarzających się odmów,'), 'a bulleted heading-style paragraph is a point');
  assert.ok(t.includes('## § 4 Wynagrodzenie'), 'an all-bold § paragraph is a heading');
  assert.ok(t.includes('[podpisy: Zleceniodawca | Zleceniobiorca]'));
  const i = t.indexOf('# Załącznik nr 1 – Zakres czynności');
  assert.ok(i > 0 && t[i - 1] === '[nowa strona]', 'an annex starts on a new page');
  assert.equal(t[t.length - 1], '[podpis prawy: podpis zleceniobiorcy]');
  assert.ok(!t.some((l) => /\s{2,}/.test(l.trim())), 'runs of spaces collapsed');
});

test('mammothOpcje: centred paragraphs and Word numbering (continued per list, restarted per list)', () => {
  const fake = { transforms: { paragraph: (fn) => fn } };
  const tr = K.mammothOpcje(fake).transformDocument;
  const L1 = { isOrdered: true, level: '0' }, L2 = { isOrdered: true, level: '0' }, B = { isOrdered: false, level: '0' }, L1b = { isOrdered: true, level: '1' };
  const p = (numbering, alignment) => ({ type: 'paragraph', numbering, alignment, children: [{ type: 'run', children: [{ type: 'text', value: 'x' }] }] });
  const lab = (q) => q.children[0].children[0].value;
  assert.equal(lab(tr(p(L1))), '⁅N0:1.;⁆');
  assert.equal(lab(tr(p(B))), '⁅B0;⁆');
  assert.equal(lab(tr(p(L1))), '⁅N0:2.;⁆', 'the same list continues after an interruption');
  assert.equal(lab(tr(p(L1b))), '⁅N1:a);⁆');
  assert.equal(lab(tr(p(L1b))), '⁅N1:b);⁆');
  assert.equal(lab(tr(p(L2, 'center'))), '⁅CN0:1.;⁆', 'another list starts at 1');
  assert.equal(lab(tr(p(L1))), '⁅N0:3.;⁆');
  assert.equal(lab(tr(p(L1b))), '⁅N1:a);⁆', 'a sub-list restarts under a new point');
  const plain = p(null, null);
  assert.equal(tr(plain), plain, 'other paragraphs untouched');
});

test('fields proposed for the usual blanks; what is left is reported', () => {
  const r = K.zaproponujPola(K.htmlNaWzor(HTML));
  const t = r.tekst;
  assert.ok(t.includes('numer {{numer}}'));
  assert.ok(t.includes('z dnia {{data_zawarcia}}, zawarta w Testowie'));
  assert.ok(t.includes('**Panią/Panem {{imie_nazwisko}}**, legitymującym(-ą) się paszportem/dowodem os. seria i nr {{dokument}}, zamieszkały/-a przy {{adres_ul}},'));
  assert.ok(t.includes('numer PESEL: {{pesel}},'));
  assert.ok(t.includes('imię i nazwisko: {{imie_nazwisko}}') && t.includes('telefon: {{telefon}}') && t.includes('e-mail: {{email}}'));
  assert.ok(t.includes('Umowa została zawarta na czas od {{data_od}} r. do {{data_do}} r.'));
  const pola = Object.fromEntries(r.zmiany.map((z) => [z.pole, z.ile]));
  assert.deepEqual(pola, { imie_nazwisko: 2, dokument: 1, adres_ul: 1, pesel: 1, numer: 1, data_zawarcia: 1, telefon: 1, email: 1, data_od: 1 });
  // the retention period is not the worker's data: left as a blank and flagged
  const s = K.sprawdz(t);
  assert.deepEqual(s.nieznane, []);
  assert.equal(s.luki.length, 2);
  assert.match(s.luki[0], /przechowywane w okresie od ____/);
  // signature lines are not blanks; {{do_wpisania}} marks a blank left on purpose
  assert.deepEqual(K.sprawdz('[podpisy]\n[podpis prawy: podpis]\nod {{do_wpisania}} r.'), { nieznane: [], luki: [] });
  assert.deepEqual(K.sprawdz('Pan {{imie}} i {{pesel}}').nieznane, ['imie']);
  // a template without blanks stays as it was
  assert.deepEqual(K.zaproponujPola('Treść bez luk.'), { tekst: 'Treść bez luk.', zmiany: [] });
});

test('wage written in the template and the wage in the submission', () => {
  assert.equal(K.wykryjStawke('wynagrodzenie w wysokości 31,40 PLN brutto za godzinę.'), '31,40');
  assert.equal(K.wykryjStawke('w wysokości **43 PLN** brutto za godzinę'), '43');
  assert.equal(K.wykryjStawke('przysługuje wynagrodzenie w wysokości minimalnej stawki godzinowej obowiązującej'), 'minimalna');
  assert.equal(K.wykryjStawke('Stawka godzinowa może ulec zmianie w związku ze zmianami minimalnej stawki godzinowej'), '');
  assert.equal(K.konfliktStawki('31,40', '31.4', false), '');
  assert.equal(K.konfliktStawki('31,40', '', false), '');
  assert.match(K.konfliktStawki('31,40', '35', false), /stałą stawkę 31,40 zł.*35 zł/);
  assert.match(K.konfliktStawki('31,40', '', true), /minimalne wynagrodzenie/);
  assert.match(K.konfliktStawki('minimalna', '35', false), /minimalną stawkę/);
  assert.equal(K.konfliktStawki('minimalna', '', true), '');
  assert.equal(K.konfliktStawki('', '99', false), '');
});

test('template for a position: case and diacritics do not matter; keywords; default; none', () => {
  const W = [
    { id: 'k', rodzaj: 'umowa', nazwa: 'Kierowca' },
    { id: 'r', rodzaj: 'umowa', nazwa: 'Kierownik restauracji', slowa: ['kierownik lokalu'] },
    { id: 's', rodzaj: 'umowa', nazwa: 'Sprzątaczka', slowa: ['sprzątacz', 'pomoc kuchenna'] },
    { id: 'z', rodzaj: 'zalacznik', nazwa: 'Kierowca RODO' },
  ];
  const id = (s, w) => (K.dopasuj(w || W, s) || {}).id || null;
  assert.equal(id('KIEROWCA'), 'k');
  assert.equal(id('kierowca kat. B'), 'k');
  assert.equal(id('Kierownik Restauracji'), 'r');
  assert.equal(id('kierownik lokalu gastronomicznego'), 'r');
  assert.equal(id('sprzataczka'), 's');
  assert.equal(id('Pomoc kuchenna'), 's');
  assert.equal(id('kierownik'), 'r', 'a position inside a name');
  assert.equal(id('kelner'), null, 'no match and no default: the TD standard');
  assert.equal(id(''), null);
  assert.equal(id('kelner', W.concat([{ id: 'd', rodzaj: 'umowa', nazwa: 'Ogólna', domyslny: true }])), 'd');
  assert.equal(K.nazwaZPliku('UZ_KIEROWNIK_restauracji.docx'), 'Kierownik restauracji');
  assert.equal(K.nazwaZPliku('zalacznik_2_RODO.docx'), '2 rodo');
});

test('template lines for the renderer; bold parts; footnote stars of the standard contract are not bold', () => {
  const P = K.parsujLinie;
  assert.deepEqual(P(''), { typ: 'odstep' });
  assert.deepEqual(P('[podpisy]'), { typ: 'podpisy', lewy: '', prawy: '' });
  assert.deepEqual(P('[podpisy: Zleceniodawca | Zleceniobiorca]'), { typ: 'podpisy', lewy: 'Zleceniodawca', prawy: 'Zleceniobiorca' });
  assert.deepEqual(P('[podpis]'), { typ: 'podpis', prawy: false, podpis: '' });
  assert.deepEqual(P('[podpis prawy: podpis zleceniobiorcy]'), { typ: 'podpis', prawy: true, podpis: 'podpis zleceniobiorcy' });
  assert.deepEqual(P('[nowa strona]'), { typ: 'strona' });
  assert.equal(P('# Umowa').typ, 'tytul');
  assert.equal(P('## § 1').typ, 'naglowek');
  assert.equal(P('### 1. Cel').typ, 'naglowek3');
  assert.equal(P('^ tekst').typ, 'srodek');
  assert.deepEqual(P('    - punkt'), { typ: 'kropka', tekst: 'punkt', poziom: 2 });
  assert.equal(P('12. punkt').typ, 'punkt');
  assert.equal(P('1) punkt').typ, 'punkt');
  assert.equal(P('b) punkt').typ, 'punkt');
  assert.equal(P('a: {{imie_nazwisko}}').typ, 'akapit');
  assert.deepEqual(K.pogrubienia('a **b** c'), [{ t: 'a ', b: false }, { t: 'b', b: true }, { t: ' c', b: false }]);
  assert.deepEqual(K.pogrubienia('**Kierowca**,'), [{ t: 'Kierowca', b: true }, { t: ',', b: false }]);
  for (const s of ['2. Przyczyny uzasadniające zawarcie umowy**: ....', '** Dotyczy umowy o pracę', '*** Dotyczy wyłącznie umowy', 'skreślić)***.']) {
    assert.equal(K.maPogrubienie(s), false, s);
    assert.equal(K.bezPogrubien(s), s);
  }
  assert.equal(K.bezPogrubien('**a** i **b**'), 'a i b');
});

test('docxZaDuzy: a zip whose parts unpack past the limit, a file over 10 MB and a non-zip are refused before mammoth', () => {
  // a minimal zip: one central directory entry + the end record; the declared unpacked size is what is checked
  function zip(rozmiar, ile) {
    const wpisy = [];
    for (let k = 0; k < (ile || 1); k++) {
      const cd = Buffer.alloc(46 + 5); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt32LE(rozmiar, 24); cd.writeUInt16LE(5, 28); cd.write('a.xml', 46);
      wpisy.push(cd);
    }
    const cd = Buffer.concat(wpisy), eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(wpisy.length, 8); eocd.writeUInt16LE(wpisy.length, 10);
    eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(0, 16);
    return new Uint8Array(Buffer.concat([cd, eocd]));
  }
  assert.equal(K.docxZaDuzy(zip(200000)), '');
  assert.match(K.docxZaDuzy(zip(0xfffffff0)), /po rozpakowaniu jest za duży/);
  assert.match(K.docxZaDuzy(zip(30 * 1024 * 1024, 3)), /po rozpakowaniu jest za duży/, 'the sum of the parts counts');
  assert.match(K.docxZaDuzy(new Uint8Array(11 * 1024 * 1024)), /ponad 10 MB/);
  assert.match(K.docxZaDuzy(new TextEncoder().encode('to nie jest zip')), /nieprawidłowy|nie jest prawidłowy/);
  assert.equal(K.docxZaDuzy(zip(100).buffer), '', 'an ArrayBuffer too');
});

test('client uploads waiting for the office: both contract types counted, file kind, checks before activation', () => {
  const lista = [
    { nazwa: 'Kierowca', typ: 'zlecenie', rodzaj: 'umowa', status: 'do_przygotowania' },
    { nazwa: 'Klauzula RODO', typ: 'praca', rodzaj: 'zalacznik', status: 'do_przygotowania' },
    { nazwa: 'Magazynier', typ: 'praca', rodzaj: 'umowa', status: 'aktywny' },
  ];
  const s = K.opisCzekajacych(lista);
  assert.match(s, /do przygotowania: 2 —/);
  assert.match(s, /„Kierowca” \(umowa, umowa zlecenia\)/);
  assert.match(s, /„Klauzula RODO” \(załącznik, umowa o pracę\)/);
  assert.doesNotMatch(s, /Magazynier/);
  assert.equal(K.opisCzekajacych([lista[2]]), '');
  assert.equal(K.etykietaWzoru(lista[1]), 'Załącznik: Klauzula RODO · umowa o pracę — od klienta, do przygotowania');
  assert.equal(K.etykietaWzoru(lista[2]), 'Umowa: Magazynier · umowa o pracę');
  assert.equal(K.plikRodzaj('1234567890/00000000-0000-4000-8000-000000000001.docx'), 'docx');
  assert.equal(K.plikRodzaj('1234567890/00000000-0000-4000-8000-000000000001.DOC'), 'doc');
  assert.equal(K.plikRodzaj('1234567890/x.pdf'), 'pdf');
  assert.equal(K.plikRodzaj(null), '');
  assert.equal(K.plikRodzaj('1234567890/x.docx.exe'), '');
  assert.deepEqual(K.uwagiAktywacji('Zleceniobiorca: {{imie_nazwisko}}, PESEL {{pesel}}'), []);
  const u = K.uwagiAktywacji('Zleceniobiorca: ______________ {{foo}}');
  assert.equal(u.length, 2); assert.match(u[0], /\{\{foo\}\}/); assert.match(u[1], /1 niewypełnione/);
  assert.match(K.uwagiAktywacji('Umowa bez pól.')[0], /nie ma żadnego pola/);
});
