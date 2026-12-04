/* Zgłoszenia pracowników — the data of one submission shown in blocks that follow the public form
   (Umowa, Firma, Pracownik, Adres, Kontakt i wypłata, Terminy, Rodzina, Legalizacja) and edited one block at a time.
   Pure functions: the HTML of a block (view or edit) and, for a save, the edited values put into the same keys and
   value formats the public form stores (formularz-pracownika.js collect()), so the komplet generator, Kontrola,
   Rejestr and the scans read them as before. The page (zatrudnienie.js) reads the inputs and saves through
   zatrudnienie-zapis.js. Node tests: tests/zatrudnienie-karta.test.cjs. Fictional data only. */
(function (root) {
  'use strict';
  var KADRY = 'do uzupełnienia przez dział kadr';
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function pusty(v) { return v === undefined || v === null || v === '' || v === false; }
  function str(v) { return v == null || v === false ? '' : String(v).trim(); }
  function isDate(v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !isNaN(new Date(v + 'T00:00:00')); }
  function plData(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('.') : v; }
  function cyfry(v) { return str(v).replace(/\D/g, ''); }
  // the same checks as the public form (formularz-pracownika.js) and narzedzia-ksiegowe.js
  function peselOk(v) {
    if (!/^\d{11}$/.test(v)) return false;
    var w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3], s = 0;
    for (var i = 0; i < 10; i++) s += w[i] * Number(v[i]);
    return (10 - s % 10) % 10 === Number(v[10]);
  }
  function peselData(v) { // PESEL -> RRRR-MM-DD (month carries the century)
    if (!/^\d{11}$/.test(v)) return null;
    var mm = Number(v.slice(2, 4)), wiek = [1900, 2000, 2100, 2200, 1800][Math.floor(mm / 20)];
    return (wiek + Number(v.slice(0, 2))) + '-' + String(mm % 20).padStart(2, '0') + '-' + v.slice(4, 6);
  }
  function nipOk(n) {
    if (!/^\d{10}$/.test(n)) return false;
    var w = [6, 5, 7, 2, 3, 4, 5, 6, 7], s = 0;
    for (var i = 0; i < 9; i++) s += w[i] * Number(n[i]);
    return s % 11 !== 10 && s % 11 === Number(n[9]);
  }
  function mod97(num) { var r = 0; for (var i = 0; i < num.length; i++) r = (r * 10 + Number(num[i])) % 97; return r; }
  function nrbOk(nrb) { return /^\d{26}$/.test(nrb) && mod97(nrb.slice(2) + '2521' + nrb.slice(0, 2)) === 1; }
  // the phone as the public form stores it (formularz-pracownika.js telNorm): '+48 500 000 000' or '+380…'; '' = not a number
  function telNorm(v) {
    var d = str(v).replace(/[\s().-]/g, ''), pl = d.replace(/^(\+48|0048)/, '');
    if (/^48\d{9}$/.test(pl)) pl = pl.slice(2);
    if (/^[1-9]\d{8}$/.test(pl)) return '+48 ' + pl.slice(0, 3) + ' ' + pl.slice(3, 6) + ' ' + pl.slice(6);
    var m = d.replace(/^00/, '+');
    return /^\+[1-9]\d{7,14}$/.test(m) ? m : '';
  }
  // a label from a fixed list by a value from the public form: only the list's own keys (never 'constructor' and the like)
  function etyk(lista, k) { return typeof k === 'string' && Object.prototype.hasOwnProperty.call(lista, k) ? lista[k] : ''; }
  function emailOk(v) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v); }
  function kwota(v) { return parseFloat(str(v).replace(/\s/g, '').replace(',', '.')); }
  function monthsBetween(a, b) { // whole months from a to b (b inclusive), as the public form counts
    var d1 = new Date(a), d2 = new Date(b);
    d2.setDate(d2.getDate() + 1);
    var m = (d2.getFullYear() - d1.getFullYear()) * 12 + (d2.getMonth() - d1.getMonth());
    return d2.getDate() > d1.getDate() ? m + 1 : m;
  }
  // the ZUS registration deadline from u_od (zus-termin.js; absent in node unless loaded) and what the client confirmed
  var ZT = root.ZusTermin || (typeof require === 'function' ? (function () { try { return require('./zus-termin.js'); } catch (e) { return null; } })() : null);
  var ZUS_OSTRZ = { po_terminie: 'po terminie', krotki_termin: 'krótki termin (mniej niż dzień pracy biura)' };
  function zusWiersze(p) {
    var w = [], t = ZT && ZT.termin(str(p.u_od));
    if (t) {
      var s = ZT.stan(str(p.u_od), api.teraz()), znak = null;
      // once Kontrola marks the registration as done (k_zus), the deadline no longer needs attention
      if (p.k_zus) znak = null;
      else if (s.stan === 'po_terminie') znak = ['zus-po', 'termin minął'];
      else if (s.stan === 'krotki_termin') znak = ['do-uz', 'zostało mało czasu'];
      w.push(['Zgłoszenie do ZUS (7 dni od rozpoczęcia)', 'do ' + plData(t) + (p.k_zus ? ' — zgłoszono (Kontrola)' : ''), false, znak]);
    }
    if (etyk(ZUS_OSTRZ, p.zus_ostrzezenie)) {
      var kiedy = '';
      if (typeof p.zus_potwierdzono === 'string' && !isNaN(Date.parse(p.zus_potwierdzono))) { var wz = ZT.warszawa(new Date(p.zus_potwierdzono)); kiedy = plData(wz.data) + ' ' + ('0' + Math.floor(wz.min / 60)).slice(-2) + ':' + ('0' + wz.min % 60).slice(-2); }
      w.push(['Ostrzeżenie ZUS w formularzu', etyk(ZUS_OSTRZ, p.zus_ostrzezenie) + (isDate(p.zus_termin) ? ' (termin ' + plData(p.zus_termin) + ')' : '') +
        ' — klient potwierdził, że odpowiedzialność za termin ponosi pracodawca' + (kiedy ? ', ' + kiedy : '')]);
    }
    return w;
  }
  function cudzoziemiec(p) {
    var O = root.Obywatelstwo;
    return O ? O.cudzoziemiec(p.p_obywatelstwo) : !!str(p.p_obywatelstwo) && !/^(pol|pl$)/i.test(str(p.p_obywatelstwo));
  }

  var TYP_LABEL = { zlecenie: 'umowa zlecenie', praca: 'umowa o pracę' };
  var RODZAJ_LABEL = { probny: 'na okres próbny', okreslony: 'na czas określony', nieokreslony: 'na czas nieokreślony' };
  // the office's price list by key (the same list as supabase/functions/powiadom/logic.ts), never what the form sent
  var ZAMOW = {
    powiadomienie: { nazwa: 'Powiadomienie urzędu pracy o powierzeniu pracy obywatelowi Ukrainy', cena: 100, urzad: 0 },
    oswiadczenie: { nazwa: 'Oświadczenie o powierzeniu pracy cudzoziemcowi (Armenia, Białoruś, Mołdawia, Ukraina)', cena: 150, urzad: 400 },
    zezwolenie_a: { nazwa: 'Zezwolenie na pracę (wniosek do wojewody)', cena: 250, urzad: 400, uw: ', a przy pracy do 3 miesięcy 200 zł' },
  };
  var TERMINY = [
    { k: 'p_karta_do', bt: 'p_karta_bezterm', l: 'Karta pobytu' },
    { k: 'p_paszport_do', bt: 'p_paszport_bezterm', l: 'Paszport' },
    { k: 'p_zezwolenie_do', bt: 'p_zezwolenie_bezterm', l: 'Zezwolenie / wiza' },
    { k: 'p_badania_do', bt: 'p_badania_bezterm', l: 'Badania lekarskie' },
  ];
  var ADRES = ['ulica', 'nrdom', 'nrmiesz', 'kod', 'miejscowosc', 'gmina', 'powiat', 'wojewodztwo'];
  var ADRES_L = { ulica: 'Ulica', nrdom: 'Nr domu', nrmiesz: 'Nr mieszkania', kod: 'Kod pocztowy', miejscowosc: 'Miejscowość', gmina: 'Gmina', powiat: 'Powiat', wojewodztwo: 'Województwo' };
  var CZLONEK = [['imienazwisko', 'Imię i nazwisko', 'text'], ['pesel', 'PESEL', 'pesel'], ['dataur', 'Data urodzenia', 'date'], ['pokrew', 'Pokrewieństwo', 'text'], ['adres', 'Adres zamieszkania', 'text']];

  // ---------------- Fields: label, input type, options (the same values as the public form) ----------------
  // t: text | date | select | check | kwota | godz | email | tel | nip | pesel | kod | konto
  // typ: shown only for this contract type; zal: emptied and locked while that box is ticked; pok: 'key:0' / 'key:1'
  // shown only while that box is unticked / ticked
  var F = {
    u_typ: { l: 'Rodzaj umowy', t: 'select', o: [['zlecenie', 'umowa zlecenie'], ['praca', 'umowa o pracę']] },
    u_rodzaj: { l: 'Rodzaj umowy o pracę', t: 'select', o: [['probny', 'okres próbny (do 3 mies.)'], ['okreslony', 'czas określony (do 33 mies.)']], typ: 'praca', zal: 'u_bezterminowo' },
    u_stanowisko: { l: 'Stanowisko / zakres czynności', t: 'text' },
    u_miejsce: { l: 'Miejsce pracy', t: 'text' },
    u_od: { l: 'Od dnia', t: 'date' },
    u_do: { l: 'Do dnia', t: 'date', zal: 'u_bezterminowo' },
    u_bezterminowo: { l: 'Bezterminowo (na czas nieokreślony)', t: 'check' },
    u_stawka: { l: 'Wynagrodzenie (zł brutto)', t: 'kwota', zal: 'u_minimalna', ph: 'np. 31,40 lub 4806' },
    u_minimalna: { l: 'Minimalne wynagrodzenie / stawka ustawowa', t: 'check' },
    u_jedn: { l: 'Stawka', t: 'select', o: [['godz', 'za godzinę'], ['mies', 'miesięcznie']], typ: 'zlecenie', zal: 'u_minimalna' },
    u_wymiar: { l: 'Wymiar czasu pracy', t: 'select', o: [['pełny etat', 'pełny etat'], ['3/4 etatu', '3/4 etatu'], ['1/2 etatu', '1/2 etatu'], ['1/4 etatu', '1/4 etatu']], typ: 'praca' },
    u_godziny: { l: 'Godzin w miesiącu', t: 'godz', typ: 'zlecenie', zal: 'u_godziny_zmienne', ph: 'np. 160' },
    u_godziny_zmienne: { l: 'Godziny zmienne — klient przesyła co miesiąc', t: 'check', typ: 'zlecenie' },
    z_nazwa: { l: 'Nazwa firmy', t: 'text' },
    z_nip: { l: 'NIP', t: 'nip' },
    z_regon: { l: 'REGON', t: 'text' },
    z_ulica: { l: 'Ulica i nr', t: 'text' },
    z_kod: { l: 'Kod pocztowy', t: 'kod' },
    z_miasto: { l: 'Miejscowość', t: 'text' },
    z_email: { l: 'E-mail firmy', t: 'email' },
    p_imiona: { l: 'Imię (imiona)', t: 'text' },
    p_nazwisko: { l: 'Nazwisko', t: 'text' },
    p_obywatelstwo: { l: 'Obywatelstwo', t: 'text' },
    p_dataur: { l: 'Data urodzenia', t: 'date' },
    p_miejsceur: { l: 'Miejsce urodzenia', t: 'text' },
    p_pesel: { l: 'PESEL', t: 'pesel', zal: 'p_nopesel' },
    p_nopesel: { l: 'Brak numeru PESEL (cudzoziemiec)', t: 'check' },
    p_doc_typ: { l: 'Dokument tożsamości', t: 'select', o: [['dowód osobisty', 'Dowód osobisty'], ['paszport', 'Paszport'], ['karta pobytu', 'Karta pobytu']] },
    p_dowod: { l: 'Seria i numer dokumentu', t: 'text' },
    m_same: { l: 'Adres zameldowania taki sam jak zamieszkania', t: 'check' },
    p_telefon: { l: 'Telefon', t: 'tel' },
    p_email: { l: 'E-mail pracownika', t: 'email' },
    p_gotowka: { l: 'Wynagrodzenie gotówką (bez konta)', t: 'check' },
    p_konto: { l: 'Numer konta', t: 'konto', zal: 'p_gotowka', ph: 'PL00 0000 0000 0000 0000 0000 0000' },
    p_nfz: { l: 'Oddział NFZ', t: 'text' },
    p_us: { l: 'Urząd skarbowy', t: 'text' },
    p_nip: { l: 'NIP pracownika', t: 'nip' },
    r_has: { l: 'Zgłaszam członka rodziny do ubezpieczenia (NFZ)', t: 'check' },
  };
  ADRES.forEach(function (a) {
    F['a_' + a] = { l: ADRES_L[a], t: a === 'kod' ? 'kod' : 'text' };
    F['m_' + a] = { l: ADRES_L[a] + ' (zameldowanie)', t: a === 'kod' ? 'kod' : 'text', pok: 'm_same:0' };
  });
  TERMINY.forEach(function (d) { F[d.k] = { l: d.l + ' — ważne do', t: 'date', zal: d.bt }; F[d.bt] = { l: d.l + ' — bezterminowo', t: 'check' }; });
  CZLONEK.forEach(function (c) { F['r_' + c[0]] = { l: c[1] + ' (osoba 1)', t: c[2], pok: 'r_has:1' }; });

  // labels for the "changed meanwhile" question of zatrudnienie-zapis.js
  var ETYKIETY = { r_dodatkowi: 'Kolejni członkowie rodziny' };
  Object.keys(F).forEach(function (k) { ETYKIETY[k] = F[k].l; });

  // ---------------- What each block shows ----------------
  function adres(p, x) {
    var ul = [str(p[x + 'ulica']), str(p[x + 'nrdom']) + (str(p[x + 'nrmiesz']) ? '/' + str(p[x + 'nrmiesz']) : '')].join(' ').trim();
    return [ul, (str(p[x + 'kod']) + ' ' + str(p[x + 'miejscowosc'])).trim()].filter(Boolean).join(', ');
  }
  function region(p, x) {
    return [['gm.', 'gmina'], ['pow.', 'powiat'], ['woj.', 'wojewodztwo']].filter(function (g) { return str(p[x + g[1]]); })
      .map(function (g) { return g[0] + ' ' + str(p[x + g[1]]); }).join(', ');
  }
  function placa(p) {
    var praca = p.u_typ === 'praca';
    if (p.u_minimalna === true) return 'minimalne ustawowe — ' + (praca ? 'wynagrodzenie miesięczne' : 'stawka godzinowa');
    if (!str(p.u_stawka)) return '';
    return str(p.u_stawka) + ' zł brutto ' + (praca || p.u_jedn === 'mies' ? 'miesięcznie' : 'za godzinę');
  }
  function grupujKonto(v) { var d = cyfry(v); return d.length === 26 ? d.slice(0, 2) + ' ' + d.slice(2).replace(/(\d{4})(?=\d)/g, '$1 ') : str(v); }
  function termin(p, d) { return p[d.bt] === true ? 'bezterminowo' : isDate(p[d.k]) ? plData(p[d.k]) : str(p[d.k]); }
  function czlonkowie(p) {
    if (p.r_has !== true) return [];
    var pierwszy = { imienazwisko: p.r_imienazwisko, pesel: p.r_pesel, dataur: p.r_dataur, pokrew: p.r_pokrew, adres: p.r_adres };
    return [pierwszy].concat(Array.isArray(p.r_dodatkowi) ? p.r_dodatkowi : []).map(function (m) { return m || {}; });
  }
  function zamowienie(p) {
    if (!p.zamow_praca) return null;
    return Object.prototype.hasOwnProperty.call(ZAMOW, p.zamow_praca.k) ? ZAMOW[p.zamow_praca.k] : { nieznane: true };
  }

  // each row: [label, value text, required?]; an empty required value is marked for the HR office
  var BLOKI = [
    { id: 'umowa', tytul: 'Umowa — warunki zatrudnienia', glowny: true,
      pola: ['u_typ', 'u_rodzaj', 'u_stanowisko', 'u_miejsce', 'u_od', 'u_do', 'u_bezterminowo', 'u_stawka', 'u_minimalna', 'u_jedn', 'u_wymiar', 'u_godziny', 'u_godziny_zmienne'],
      wiersze: function (p) {
        var praca = p.u_typ === 'praca', w = [];
        w.push(['Rodzaj umowy', p.u_typ ? (etyk(TYP_LABEL, p.u_typ) || str(p.u_typ)) + (praca && etyk(RODZAJ_LABEL, p.u_rodzaj) ? ' — ' + etyk(RODZAJ_LABEL, p.u_rodzaj) : '') : '', true]);
        w.push([praca ? 'Stanowisko' : p.u_typ === 'zlecenie' ? 'Zakres czynności' : 'Stanowisko / zakres czynności', str(p.u_stanowisko), true]);
        w.push([praca ? 'Miejsce pracy' : 'Miejsce wykonywania', str(p.u_miejsce), true]);
        w.push(['Od dnia', plData(str(p.u_od)), true]);
        w = w.concat(zusWiersze(p));
        w.push(['Do dnia', p.u_bezterminowo === true ? 'bezterminowo (czas nieokreślony)' : plData(str(p.u_do)), true]);
        w.push(['Wynagrodzenie', placa(p), true]);
        if (praca) w.push(['Wymiar czasu pracy', str(p.u_wymiar), true]);
        else w.push(['Liczba godzin', p.u_godziny_zmienne === true ? 'zmienna — klient przesyła liczbę godzin co miesiąc' : str(p.u_godziny) ? str(p.u_godziny) + ' godz. miesięcznie' : '', true]);
        return w;
      } },
    { id: 'firma', tytul: 'Firma (pracodawca / zleceniodawca)',
      pola: ['z_nazwa', 'z_nip', 'z_regon', 'z_ulica', 'z_kod', 'z_miasto', 'z_email'],
      wiersze: function (p) {
        var w = [['Nazwa', str(p.z_nazwa), true], ['NIP', str(p.z_nip), true], ['Adres', [str(p.z_ulica), (str(p.z_kod) + ' ' + str(p.z_miasto)).trim()].filter(Boolean).join(', '), true], ['E-mail', str(p.z_email), false]];
        if (str(p.z_regon)) w.push(['REGON', str(p.z_regon)]);
        return w;
      } },
    { id: 'pracownik', tytul: 'Pracownik',
      pola: ['p_imiona', 'p_nazwisko', 'p_obywatelstwo', 'p_dataur', 'p_miejsceur', 'p_pesel', 'p_nopesel', 'p_doc_typ', 'p_dowod'],
      wiersze: function (p) {
        return [['Imię i nazwisko', (str(p.p_imiona) + ' ' + str(p.p_nazwisko)).trim(), true], ['Obywatelstwo', str(p.p_obywatelstwo), true],
          ['Data urodzenia', plData(str(p.p_dataur)), true], ['Miejsce urodzenia', str(p.p_miejsceur), true],
          ['PESEL', p.p_nopesel === true ? 'brak (zaznaczono w formularzu)' : str(p.p_pesel), true],
          ['Dokument tożsamości', [str(p.p_doc_typ), str(p.p_dowod)].filter(Boolean).join(' '), true]];
      } },
    { id: 'adres', tytul: 'Adres',
      pola: ADRES.map(function (a) { return 'a_' + a; }).concat(['m_same'], ADRES.map(function (a) { return 'm_' + a; })),
      wiersze: function (p) {
        var w = [['Adres zamieszkania', adres(p, 'a_'), true]];
        if (region(p, 'a_')) w.push(['Gmina, powiat, województwo', region(p, 'a_')]);
        if (p.m_same === false) {
          w.push(['Adres zameldowania', adres(p, 'm_'), true]);
          if (region(p, 'm_')) w.push(['Zameldowanie: gmina, powiat, woj.', region(p, 'm_')]);
        } else w.push(['Adres zameldowania', 'taki sam jak zamieszkania']);
        return w;
      } },
    { id: 'kontakt', tytul: 'Kontakt i wypłata',
      pola: ['p_telefon', 'p_email', 'p_gotowka', 'p_konto', 'p_nfz', 'p_us', 'p_nip'],
      wiersze: function (p) {
        return [['Telefon', str(p.p_telefon) || 'nie podano'], ['E-mail', str(p.p_email), true],
          ['Wypłata', p.p_gotowka === true ? 'gotówką (wniosek o wypłatę w gotówce w komplecie)' : str(p.p_konto) ? 'na konto ' + grupujKonto(p.p_konto) : '', true],
          ['Oddział NFZ', str(p.p_nfz), true], ['Urząd skarbowy', str(p.p_us), true], ['NIP pracownika', str(p.p_nip)]];
      } },
    { id: 'terminy', tytul: 'Terminy ważności dokumentów',
      pola: [].concat.apply([], TERMINY.map(function (d) { return [d.k, d.bt]; })),
      // a foreigner's documents, the medical check of an employee, or anything already written there
      kiedy: function (p) { return cudzoziemiec(p) || p.u_typ === 'praca' || TERMINY.some(function (d) { return !pusty(p[d.k]) || p[d.bt] === true; }); },
      wiersze: function (p) {
        var c = cudzoziemiec(p);
        return TERMINY.map(function (d) { return [d.l, termin(p, d), c && d.k === 'p_paszport_do']; });
      } },
    { id: 'rodzina', tytul: 'Członkowie rodziny do ubezpieczenia',
      pola: ['r_has'].concat(CZLONEK.map(function (c) { return 'r_' + c[0]; })), rodzina: true,
      wiersze: function (p) {
        var m = czlonkowie(p);
        if (!m.length) return [['Zgłoszenie', 'nie zgłoszono']];
        return m.map(function (x, i) {
          return ['Osoba ' + (i + 1), [str(x.imienazwisko), str(x.pokrew), str(x.pesel) ? 'PESEL ' + str(x.pesel) : '', isDate(x.dataur) ? 'ur. ' + plData(x.dataur) : '', str(x.adres)].filter(Boolean).join(' · '), true];
        });
      } },
    { id: 'legalizacja', tytul: 'Legalizacja pracy i zamówienie', tylkoPodglad: true,
      kiedy: function (p) { return cudzoziemiec(p) || !!p.zamow_praca || p.praca_sami === true; },
      wiersze: function (p) {
        var z = zamowienie(p), w = [];
        if (cudzoziemiec(p)) w.push(['Cudzoziemiec', 'tak — potrzebny dokument legalizujący pracę (zob. Dokumenty)']);
        if (z && z.nieznane) w.push(['Zamówienie w biurze', 'nierozpoznana pozycja — skontaktuj się z klientem']);
        else if (z) w.push(['Zamówienie w biurze', z.nazwa + ' — ' + z.cena + ' zł · opłata urzędowa: ' + (z.urzad ? z.urzad + ' zł' + (z.uw || '') + ' (firma płaci osobno)' : 'bezpłatnie')]);
        else w.push(['Zamówienie w biurze', 'nie']);
        if (p.praca_sami === true) w.push(['Powiadomienie urzędu pracy', 'obywatel Ukrainy — klient sam złoży powiadomienie w ciągu 7 dni od rozpoczęcia pracy']);
        return w;
      } },
  ];
  var BLOK = {}; BLOKI.forEach(function (b) { BLOK[b.id] = b; });
  function widoczne(p) { return BLOKI.filter(function (b) { return !b.kiedy || b.kiedy(p); }); }

  // ---------------- HTML ----------------
  function wierszHTML(r) {
    var pustaWart = r[1] == null || r[1] === '';
    var v = pustaWart ? (r[2] ? '<span class="pill do-uz">' + KADRY + '</span>' : '<span class="nic">—</span>') : esc(r[1]);
    if (r[3] && !pustaWart) v += ' <span class="pill ' + esc(r[3][0]) + '">' + esc(r[3][1]) + '</span>'; // [class, text] of a mark
    return '<div class="kv-r"><dt>' + esc(r[0]) + '</dt><dd>' + v + '</dd></div>';
  }
  function poleHTML(k, v, p, idp) {
    var f = F[k], id = idp + k, at = ' data-k="' + k + '"';
    var wr = ' class="kv-r kv-f' + (f.t === 'check' ? ' kv-c' : '') + '"' + (f.typ ? ' data-typ="' + f.typ + '"' : '') + (f.zal ? ' data-zal="' + f.zal + '"' : '') + (f.pok ? ' data-pok="' + f.pok + '"' : '');
    if (f.t === 'check') return '<div' + wr + '><label><input type="checkbox" id="' + id + '"' + at + (v === true ? ' checked' : '') + ' /> ' + esc(f.l) + '</label><span class="zb-err" data-err="' + k + '"></span></div>';
    var ctl;
    if (f.t === 'select') {
      var opts = f.o.slice();
      if (!pusty(v) && !opts.some(function (o) { return o[0] === v; })) opts.unshift([v, v + ' (z formularza)']); // keep an unknown value as it is
      if (pusty(v) && k !== 'u_rodzaj' && k !== 'u_jedn') opts.unshift(['', '— wybierz —']);
      ctl = '<select id="' + id + '"' + at + '>' + opts.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === (pusty(v) ? (k === 'u_rodzaj' ? 'okreslony' : '') : v) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>';
    } else {
      var typ = f.t === 'date' ? 'date' : f.t === 'email' ? 'email' : f.t === 'tel' ? 'tel' : 'text';
      var im = { kwota: 'decimal', godz: 'numeric', nip: 'numeric', pesel: 'numeric', tel: 'tel' }[f.t];
      var mx = { godz: 3, pesel: 11, kod: 6, nip: 13 }[f.t];
      ctl = '<input type="' + typ + '" id="' + id + '"' + at + ' value="' + esc(str(v)) + '"' + (im ? ' inputmode="' + im + '"' : '') + (mx ? ' maxlength="' + mx + '"' : '') + (f.ph ? ' placeholder="' + esc(f.ph) + '"' : '') + ' autocomplete="off" />';
    }
    return '<div' + wr + '><dt><label for="' + id + '">' + esc(f.l) + '</label></dt><dd>' + ctl + '<span class="zb-err" data-err="' + k + '"></span></dd></div>';
  }
  function czlonekHTML(m, i, idp) {
    return '<div class="kv-sub" data-rx="' + i + '" data-pok="r_has:1"><div class="kv-subt">Osoba ' + (i + 2) + '</div><dl class="kv">' + CZLONEK.map(function (c) {
      var id = idp + 'rx' + i + '_' + c[0];
      return '<div class="kv-r kv-f"><dt><label for="' + id + '">' + esc(c[1]) + '</label></dt><dd><input type="' + (c[2] === 'date' ? 'date' : 'text') + '" id="' + id + '" data-rf="' + c[0] + '" value="' + esc(str(m[c[0]])) + '"' + (c[2] === 'pesel' ? ' inputmode="numeric" maxlength="11"' : '') + ' autocomplete="off" /><span class="zb-err" data-err="rx' + i + '_' + c[0] + '"></span></dd></div>';
    }).join('') + '</dl></div>';
  }
  /** One block: view, or edit with inputs (edycja). idp: a prefix that keeps the input ids unique on the page. */
  function blokHTML(b, p, edycja, idp) {
    p = p || {}; idp = (idp || 'zb') + '_' + b.id + '_';
    if (b.tylkoPodglad) edycja = false;
    var h = '<section class="zb subgroup' + (b.glowny ? ' zb-glowny' : '') + (edycja ? ' zb-edycja' : '') + '" data-blok="' + b.id + '"><div class="zb-h"><h3>' + esc(b.tytul) + '</h3>';
    if (!b.tylkoPodglad && !edycja) h += '<button type="button" class="mini zb-ed" data-bact="edytuj" data-upr="kadry.dane.edycja" aria-label="Edytuj: ' + esc(b.tytul) + '">Edytuj</button>';
    h += '</div>';
    if (!edycja) return h + '<dl class="kv">' + b.wiersze(p).map(wierszHTML).join('') + '</dl></section>';
    h += '<dl class="kv">' + b.pola.map(function (k) { return poleHTML(k, p[k], p, idp); }).join('') + '</dl>';
    if (b.rodzina) {
      // one empty place for another person; the public form takes up to 8 (MAX_RODZINA)
      var extra = Array.isArray(p.r_dodatkowi) ? p.r_dodatkowi : [];
      h += '<div data-rodz>' + extra.concat(extra.length < 7 ? [{}] : []).map(function (m, i) { return czlonekHTML(m || {}, i, idp); }).join('') + '</div>' +
        '<p class="zb-uw" data-pok="r_has:1">Puste pola kolejnej osoby są pomijane.</p>';
    }
    return h + '<div class="zb-akcje"><button type="button" class="mini zb-zap" data-bact="zapisz">Zapisz</button><button type="button" class="mini zb-anul" data-bact="anuluj">Anuluj</button>' +
      '<span class="zb-msg" data-bmsg role="status" aria-live="polite"></span></div></section>';
  }

  // ---------------- Saving: the values put back into the form's keys and formats ----------------
  /** w: {key: value read from the block's inputs (checkbox = boolean, a locked or hidden field is missing)}
   *  rodz: for the family block, the extra members as read ({imienazwisko, pesel, …} each).
   *  -> { po: {key: value to save}, bledy: {key: Polish message} } — po is compared with the payload by
   *  ZatrudnienieZapis.roznica, so only what really changed is sent. */
  function zbierz(blokId, w, p, rodz) {
    var b = BLOK[blokId], po = {}, bledy = {};
    p = p || {};
    if (!b || b.tylkoPodglad) return { po: po, bledy: { _: 'Tego bloku nie zmienia się tutaj.' } };
    b.pola.forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(w, k)) return; // hidden for this contract type: left as it is
      var v = w[k];
      po[k] = F[k].t === 'check' ? v === true : str(v);
    });
    function blad(k, t) { if (!bledy[k]) bledy[k] = t; }
    function data(k) { if (po[k] && !isDate(po[k])) blad(k, 'Podaj poprawną datę.'); }
    function kod(k) { if (po[k] && !/^\d{2}-\d{3}$/.test(po[k])) blad(k, 'Format 00-000.'); }
    function mail(k) { if (po[k] && !emailOk(po[k])) blad(k, 'Nieprawidłowy e-mail.'); }
    function nip(k) { if (k in po) { po[k] = cyfry(po[k]); if (po[k] && !nipOk(po[k])) blad(k, 'Nieprawidłowy NIP (10 cyfr, cyfra kontrolna).'); } }
    function wymagane(k) { if (k in po && !po[k]) blad(k, 'Pole wymagane.'); }

    if (blokId === 'umowa') {
      var typ = po.u_typ || p.u_typ, bez = po.u_bezterminowo === true;
      if (!typ) blad('u_typ', 'Wybierz rodzaj umowy.');
      // the same rules as the form's collect(): an open-ended contract has no end date, the statutory minimum no amount
      if (bez) { po.u_do = ''; if (typ === 'praca') po.u_rodzaj = 'nieokreslony'; }
      else if (typ === 'praca' && (!po.u_rodzaj || po.u_rodzaj === 'nieokreslony')) po.u_rodzaj = 'okreslony';
      if (po.u_minimalna === true) { po.u_stawka = ''; if (typ === 'zlecenie') po.u_jedn = 'godz'; }
      if (typ === 'praca') po.u_jedn = 'mies';
      if (po.u_godziny_zmienne === true) po.u_godziny = '';
      data('u_od'); data('u_do');
      if (isDate(po.u_od) && isDate(po.u_do)) {
        if (po.u_do < po.u_od) blad('u_do', 'Data zakończenia jest wcześniejsza niż data rozpoczęcia.');
        else if (typ === 'praca') {
          var mies = monthsBetween(po.u_od, po.u_do);
          if (po.u_rodzaj === 'probny' && mies > 3) blad('u_do', 'Okres próbny nie może przekraczać 3 miesięcy.');
          if (po.u_rodzaj === 'okreslony' && mies > 33) blad('u_do', 'Umowa na czas określony nie może przekraczać 33 miesięcy.');
        }
      }
      if (!po.u_stawka && po.u_minimalna !== true) blad('u_stawka', 'Podaj wynagrodzenie albo zaznacz minimalne wynagrodzenie.');
      else if (po.u_stawka) {
        var s = kwota(po.u_stawka);
        if (!/^\d[\d\s]*([.,]\d{1,2})?$/.test(po.u_stawka) || !(s > 0)) blad('u_stawka', 'Podaj kwotę większą od zera, np. 4806 lub 31,40.');
      }
      if (po.u_godziny && !/^\d{1,3}$/.test(po.u_godziny)) blad('u_godziny', 'Podaj liczbę godzin (np. 160).');
    }
    if (blokId === 'firma') { wymagane('z_nazwa'); nip('z_nip'); kod('z_kod'); mail('z_email'); }
    if (blokId === 'pracownik') {
      wymagane('p_imiona'); wymagane('p_nazwisko'); data('p_dataur');
      if (po.p_nopesel === true) po.p_pesel = '';
      if ('p_pesel' in po) po.p_pesel = po.p_pesel.replace(/\s/g, '');
      if (po.p_pesel) {
        if (!peselOk(po.p_pesel)) blad('p_pesel', 'Nieprawidłowy PESEL (suma kontrolna).');
        else if (isDate(po.p_dataur) && peselData(po.p_pesel) !== po.p_dataur) blad('p_dataur', 'Data urodzenia nie zgadza się z PESEL (' + plData(peselData(po.p_pesel)) + ').');
      }
    }
    if (blokId === 'adres') { kod('a_kod'); kod('m_kod'); }
    if (blokId === 'kontakt') {
      mail('p_email'); nip('p_nip');
      if (po.p_gotowka === true) po.p_konto = '';
      if (po.p_konto) { var nrb = po.p_konto.replace(/\s/g, '').replace(/^PL/i, ''); if (!/^\d{26}$/.test(nrb)) blad('p_konto', 'Numer konta musi mieć 26 cyfr.'); else if (!nrbOk(nrb)) blad('p_konto', 'Numer konta ma błędną cyfrę kontrolną — sprawdź cyfry.'); }
      // a number kept from an import in another form is left as it is; a typed one must be a phone number
      if (po.p_telefon) { var tn = telNorm(po.p_telefon); if (tn) po.p_telefon = tn; else if (po.p_telefon !== str(p.p_telefon)) blad('p_telefon', 'Podaj numer: 9 cyfr (polski) albo zagraniczny z kierunkowym, np. +380 50 123 45 67.'); }
    }
    if (blokId === 'terminy') TERMINY.forEach(function (d) { if (po[d.bt] === true) po[d.k] = ''; data(d.k); });
    if (blokId === 'rodzina') {
      data('r_dataur');
      if (po.r_pesel) { po.r_pesel = po.r_pesel.replace(/\s/g, ''); if (!peselOk(po.r_pesel)) blad('r_pesel', 'Nieprawidłowy PESEL.'); }
      if (Array.isArray(rodz)) {
        var stare = Array.isArray(p.r_dodatkowi) ? p.r_dodatkowi : [];
        var nowe = !po.r_has ? [] : rodz.map(function (m, i) {
          var x = {}; CZLONEK.forEach(function (c) { x[c[0]] = str(m[c[0]]); });
          if (x.pesel) { x.pesel = x.pesel.replace(/\s/g, ''); if (!peselOk(x.pesel)) blad('rx' + i + '_pesel', 'Nieprawidłowy PESEL.'); }
          if (x.dataur && !isDate(x.dataur)) blad('rx' + i + '_dataur', 'Podaj poprawną datę.');
          return x;
        }).filter(function (x) { return x.imienazwisko || x.pesel || x.dataur; }); // as the form's extraRodzina()
        // the same members in another key order are no change
        var tak = function (a) { return JSON.stringify(a.map(function (m) { var x = {}; CZLONEK.forEach(function (c) { x[c[0]] = str((m || {})[c[0]]); }); return x; })); };
        po.r_dodatkowi = tak(nowe) === tak(stare) ? stare : nowe;
        // unticked: the form sends no extra members; the first member's fields stay as they were
      }
    }
    return { po: po, bledy: bledy };
  }

  // ---------------- Komplet dokumentów (payload.komplet {path, filename, at}, payload.wyslano [{at, by, email, telegram}]) ----------------
  // The path is in the payload, which a Kadry user can edit: only the shape history.js saves for a komplet is opened,
  // the same check as wyslij-komplet ("umowa-zlecenie/<date>/<id>.pdf"); reading it is then up to the storage RLS.
  function kompletSciezkaOk(path) {
    return typeof path === 'string' && /^umowa-zlecenie\/\d{4}-\d{2}-\d{2}\/[A-Za-z0-9-]{1,64}\.pdf$/.test(path) && path.indexOf('..') === -1;
  }
  // the file name the client gets (wyslij-komplet cleans it the same way)
  function kompletNazwa(n) { return String(n || 'komplet.pdf').replace(/[^A-Za-z0-9_.\-]+/g, '_').slice(0, 120) || 'komplet.pdf'; }
  // DD.MM.RRRR GG:MM in Warsaw time, whatever the computer's zone
  var CZAS_WAW = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function czasWarszawa(iso) {
    var d = new Date(iso); if (!iso || isNaN(d)) return '';
    var c = {}; CZAS_WAW.formatToParts(d).forEach(function (x) { c[x.type] = x.value; });
    return c.day + '.' + c.month + '.' + c.year + ' ' + c.hour + ':' + c.minute;
  }
  function kanaly(w) { return [w.email ? 'e-mail ' + w.email : '', w.telegram ? 'Telegram klienta' : ''].filter(Boolean).join(' i ') || 'kanał nieznany'; }
  /** The state of the submission's komplet. edycja: ISO time of the last data change made in this card (or '').
   *  -> { jest:false } | { jest, ok, path, nazwa, kiedy, wyslano:[{kiedy, komu}] (sends of this file),
   *       wczesniej:{kiedy, komu}|null (last send of an older komplet), nieaktualny } */
  function kompletStan(p, edycja) {
    var k = p && p.komplet && typeof p.komplet === 'object' ? p.komplet : null;
    if (!k || !k.path) return { jest: false };
    var at = Date.parse(k.at || ''), tego = [], stare = [];
    (Array.isArray(p.wyslano) ? p.wyslano : []).forEach(function (w) {
      if (!w || !w.at || isNaN(Date.parse(w.at))) return;
      var x = { kiedy: czasWarszawa(w.at), komu: kanaly(w) };
      (isNaN(at) || Date.parse(w.at) >= at ? tego : stare).push(x);
    });
    var ed = Date.parse(edycja || '');
    return { jest: true, ok: kompletSciezkaOk(k.path), path: String(k.path), nazwa: kompletNazwa(k.filename), kiedy: czasWarszawa(k.at),
      wyslano: tego, wczesniej: stare.length ? stare[stare.length - 1] : null, nieaktualny: !isNaN(ed) && (isNaN(at) || ed > at) };
  }
  // ---------------- Signed scans (zadania/skany.ts writes skany_wplynely and przypomnienia_skany; the card writes
  // przypomnienia_stop and podpisane_sprawdzil; the public form writes potw_skany / potw_rodo — read-only here) ----------------
  var MID = /^<[^<>\s]{1,290}>$/, UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function czas(v) { return typeof v === 'string' && !isNaN(Date.parse(v)) ? v : ''; }
  /** -> { wyslano:{at, kiedy, email, watek}|null (the newest e-mail send), dni (whole days since it), skany:{kiedy, wiadomosc, zalaczniki}|null,
   *       przypomnienia:[{kiedy, ok}] (of the newest komplet mail), wstrzymane:{kiedy, kto}|null, podpisane:{kiedy, kto}|null,
   *       potw:{skany, rodo} (DD.MM.RRRR GG:MM or ''), czeka (status wyslane, no scans yet) } */
  function skanyStan(p, status) {
    p = p || {};
    // e-mail sends of the current komplet file only (as kompletStan and zadania/skany.ts count them)
    var kAt = Date.parse((p.komplet && p.komplet.at) || "");
    var maile = (Array.isArray(p.wyslano) ? p.wyslano : []).filter(function (w) { return w && w.email && czas(w.at) && (isNaN(kAt) || Date.parse(w.at) >= kAt); })
      .sort(function (a, b) { return Date.parse(a.at) - Date.parse(b.at); });
    var w = maile.length ? maile[maile.length - 1] : null, watek = w && MID.test(String(w.message_id || '')) ? w.message_id : '';
    var sk = p.skany_wplynely && typeof p.skany_wplynely === 'object' && czas(p.skany_wplynely.at) ? p.skany_wplynely : null;
    var st = p.przypomnienia_stop && typeof p.przypomnienia_stop === 'object' ? p.przypomnienia_stop : null;
    var pod = p.podpisane_sprawdzil && typeof p.podpisane_sprawdzil === 'object' ? p.podpisane_sprawdzil : null;
    var dni = w ? Math.max(0, Math.floor((api.teraz().getTime() - Date.parse(w.at)) / 86400000)) : null;
    return {
      wyslano: w ? { at: w.at, kiedy: czasWarszawa(w.at), email: String(w.email), watek: watek } : null, dni: dni,
      skany: sk ? { kiedy: czasWarszawa(sk.at), wiadomosc: UUID.test(String(sk.wiadomosc || '')) ? sk.wiadomosc : '', zalaczniki: Number(sk.zalaczniki) || 0 } : null,
      przypomnienia: (Array.isArray(p.przypomnienia_skany) ? p.przypomnienia_skany : []).filter(function (x) { return x && czas(x.at) && watek && x.komplet === watek; })
        .map(function (x) { return { kiedy: czasWarszawa(x.at), ok: x.wynik === 'ok' }; }),
      wstrzymane: st ? { kiedy: czasWarszawa(czas(st.at)), kto: str(st.by) } : null,
      podpisane: pod ? { kiedy: czasWarszawa(czas(pod.at)), kto: str(pod.by) } : null,
      potw: { skany: czasWarszawa(czas(p.potw_skany)), rodo: czasWarszawa(czas(p.potw_rodo)) },
      czeka: status === 'wyslane' && !sk
    };
  }
  function dniTekst(n) { return n === 0 ? 'dziś' : n === 1 ? '1 dzień' : n + ' dni'; }
  /** The client's confirmations from the form (only when the submission has them). */
  function potwHTML(s) {
    if (!s.potw.skany && !s.potw.rodo) return '';
    return '<div class="kv-r"><dt>Klient potwierdził w formularzu</dt><dd data-kstan="potw">' +
      [s.potw.skany ? 'odeśle podpisane skany w odpowiedzi na e-mail (' + esc(s.potw.skany) + ')' : '',
       s.potw.rodo ? 'zapoznał się z informacją o danych osobowych i przekaże ją pracownikowi (' + esc(s.potw.rodo) + ')' : ''].filter(Boolean).join('<br>') + '</dd></div>';
  }
  /** Rows of the scans' state inside the komplet block, and the pause / resume button (data-sact, data-upr). */
  function skanyHTML(p, status) {
    var s = skanyStan(p, status), h = '', akcje = '';
    if (s.podpisane) h += '<div class="kv-r"><dt>Podpisy sprawdził</dt><dd data-kstan="podpisane">' + esc(s.podpisane.kto || '—') + ', ' + esc(s.podpisane.kiedy) + '</dd></div>';
    if (s.skany) {
      h += '<div class="kv-r"><dt>Skany od klienta</dt><dd data-kstan="skany">wpłynęły ' + esc(s.skany.kiedy) + ' (załączniki: ' + s.skany.zalaczniki + ')' +
        (s.skany.wiadomosc ? ' — <a href="poczta.html?w=' + esc(s.skany.wiadomosc) + '" target="_blank" rel="noopener">otwórz w Poczcie</a>' : '') +
        (status === 'wyslane' ? '<br><b>Sprawdź podpisy na wszystkich stronach</b> i kliknij „Skany sprawdzone — podpisane, zatrudnij”.' : '') + '</dd></div>';
    } else if (s.czeka) {
      h += '<div class="kv-r"><dt>Skany od klienta</dt><dd data-kstan="czekamy">czekamy' + (s.dni !== null ? ' — ' + dniTekst(s.dni) + ' od wysłania' : '') + '</dd></div>';
      var ok = s.przypomnienia.filter(function (x) { return x.ok; }), zle = s.przypomnienia.length - ok.length;
      h += '<div class="kv-r"><dt>Przypomnienia do klienta</dt><dd data-kstan="przypomnienia">' +
        (!s.wyslano || !s.wyslano.watek ? '<span class="nic">nie są wysyłane — komplet nie poszedł e-mailem z portalu</span>'
          : (ok.length ? 'wysłane: ' + ok.map(function (x) { return esc(x.kiedy); }).join(', ') : 'jeszcze nie wysłano') + (zle ? ' <span class="nic">(nieudane: ' + zle + ')</span>' : '') +
            (s.wstrzymane ? '<br><span class="zb-msg" data-kstan="wstrzymane">Wstrzymane ' + esc(s.wstrzymane.kiedy) + (s.wstrzymane.kto ? ' (' + esc(s.wstrzymane.kto) + ')' : '') + '</span>' : '')) + '</dd></div>';
      if (s.wyslano && s.wyslano.watek) akcje = s.wstrzymane ? '<button type="button" class="mini" data-sact="wznow" data-upr="kadry.dane.edycja">▶ Wznów przypomnienia</button>'
        : '<button type="button" class="mini" data-sact="wstrzymaj" data-upr="kadry.dane.edycja">⏸ Wstrzymaj przypomnienia</button>';
    }
    return { wiersze: h + potwHTML(s), akcje: akcje };
  }

  /** The card's "Komplet dokumentów" block. Buttons carry data-kact (podglad / pobierz) or data-sact (wstrzymaj / wznow) and data-upr.
   *  status: the submission's status (the scans' state is shown while it is wyslane). */
  function kompletHTML(p, edycja, status) {
    var s = kompletStan(p, edycja), h = '<section class="zb subgroup zb-komplet" data-komplet><div class="zb-h"><h3>Komplet dokumentów</h3></div>';
    // without a usable komplet only the client's confirmations from the form are shown
    var sk = skanyHTML(p, status), pw = potwHTML(skanyStan(p, status)), potw = pw ? '<dl class="kv">' + pw + '</dl>' : '';
    if (!s.jest) return h + '<p class="zb-uw" data-kstan="brak">Nie wygenerowano. Kliknij „Generuj komplet” poniżej — gotowy plik pojawi się tutaj.</p>' + potw + '</section>';
    if (!s.ok) return h + '<p class="zb-uw"><span class="zb-msg" data-kstan="zla">Zapisany komplet ma nieprawidłową ścieżkę pliku — wygeneruj komplet ponownie.</span></p>' + potw + '</section>';
    h += '<dl class="kv"><div class="kv-r"><dt>Plik</dt><dd>' + esc(s.nazwa) + '</dd></div>' +
      '<div class="kv-r"><dt>Wygenerowano</dt><dd>' + (s.kiedy ? esc(s.kiedy) : '<span class="nic">data nieznana</span>') + '</dd></div>' +
      '<div class="kv-r"><dt>Wysłano klientowi</dt><dd data-kstan="' + (s.wyslano.length ? 'wyslany' : 'niewyslany') + '">' +
        (s.wyslano.length ? s.wyslano.map(function (w) { return esc(w.kiedy) + ' — ' + esc(w.komu); }).join('<br>')
          : 'jeszcze nie' + (s.wczesniej ? ' <span class="nic">(poprzedni komplet: ' + esc(s.wczesniej.kiedy) + ' — ' + esc(s.wczesniej.komu) + ')</span>' : '')) +
      '</dd></div>' + sk.wiersze + '</dl>';
    if (s.nieaktualny) h += '<p class="zb-uw"><span class="zb-msg" data-kstan="nieaktualny">Dane zgłoszenia zmieniono po wygenerowaniu tego kompletu — wygeneruj go ponownie przed wysłaniem.</span></p>';
    return h + '<div class="zb-akcje"><button type="button" class="mini" data-kact="podglad" data-upr="kadry.komplet">👁 Podgląd</button>' +
      '<button type="button" class="mini" data-kact="pobierz" data-upr="kadry.komplet">⬇ Pobierz</button>' + sk.akcje + '</div></section>';
  }

  // ---------------- Kontrola automatyczna (shadow mode; supabase/functions/autokontrola, table autokontrola_wyniki) ----------------
  // The rule labels: the same list as REGULY in supabase/functions/autokontrola/logic.ts (its test compares them).
  var AK_REGULY = {
    brak_pola: 'Brak wymaganego pola', pesel_suma: 'PESEL — błędna cyfra kontrolna', pesel_data: 'PESEL niezgodny z datą urodzenia', pesel_brak_polak: 'Obywatel Polski bez PESEL',
    data_format: 'Nieprawidłowa data', nip_firmy: 'NIP firmy nieprawidłowy', nip_pracownika: 'NIP pracownika nieprawidłowy', email_format: 'Nieprawidłowy e-mail',
    email_firmy_brak: 'Brak e-maila firmy (w zgłoszeniu i w bazie)', kod_pocztowy: 'Kod pocztowy nie w formacie 00-000', konto: 'Numer konta nieprawidłowy', telefon: 'Telefon w nieznanym formacie',
    placa_brak: 'Brak wynagrodzenia', placa_format: 'Wynagrodzenie — nieprawidłowa kwota', placa_minimum: 'Wynagrodzenie poniżej minimalnego', placa_niesprawdzalna: 'Stawka miesięczna bez liczby godzin',
    godziny: 'Liczba godzin zlecenia', umowa_daty: 'Data zakończenia przed rozpoczęciem', umowa_koniec_brak: 'Brak daty zakończenia umowy', umowa_probny: 'Okres próbny ponad 3 miesiące',
    umowa_okreslony: 'Umowa na czas określony ponad 33 miesiące', umowa_zakonczona: 'Umowa już się zakończyła', zus_po_terminie: 'Termin zgłoszenia do ZUS minął', zus_krotki: 'Krótki termin zgłoszenia do ZUS',
    dokument_brak: 'Brak wymaganego dokumentu', dokumenty_lista: 'Brak listy plików (zgłoszenie spoza formularza)', dokumenty_tresc: 'Treść skanów — sprawdza człowiek',
    waznosc_przed_startem: 'Dokument nieważny w dniu rozpoczęcia', waznosc_krotsza: 'Dokument ważny krócej niż umowa', waznosc_bezterminowa: 'Umowa bezterminowa, dokument terminowy',
    waznosc_odczyt: 'Daty ważności do odczytania ze skanów', badania_przed_startem: 'Badania lekarskie nieważne w dniu rozpoczęcia',
    legalizacja_powiadomienie: 'Powiadomienie urzędu pracy — obywatelstwo inne niż ukraińskie', legalizacja_oswiadczenie: 'Oświadczenie — obywatelstwo spoza listy',
    legalizacja_nieznana: 'Nierozpoznane zamówienie legalizacji', legalizacja_zamowienie: 'Legalizację przygotuje biuro (zamówienie)', legalizacja_sami: 'Klient sam złoży powiadomienie',
    wzor_brak: 'Firma ma własne wzory, żaden nie pasuje', wzor_stawka: 'Stawka we wzorze firmy inna niż w zgłoszeniu', wzor_czeka: 'Wzór od klienta czeka na przygotowanie',
    wzor_klienta: 'Umowa z wzoru firmy', wzor_standardowy: 'Umowa ze wzoru standardowego', klient_nieznany: 'NIP spoza bazy klientów', klient_wstrzymany: 'Obsługa klienta wstrzymana',
    klient_zakonczony: 'Obsługa klienta zakończona', klient_zadluzenie: 'Klient zablokowany (zadłużenie)', potw_skany: 'Brak potwierdzenia odesłania skanów', potw_rodo: 'Brak oświadczenia RODO klienta',
    duplikat_otwarte: 'Ta sama osoba w innym otwartym zgłoszeniu', duplikat_zatrudniony: 'Osoba już w rejestrze tej firmy', rodzina_pesel: 'PESEL członka rodziny nieprawidłowy',
  };
  var AK_WERDYKT = { gotowe: ['ak-ok', 'gotowe — portal wysłałby komplet sam'], do_sprawdzenia: ['do-uz', 'do sprawdzenia przez kadry'], blokada: ['zus-po', 'blokada — komplet nie może wyjść'] };
  var AK_WAGA = { blokada: ['zus-po', 'blokada'], blad: ['do-uz', 'do poprawy'], uwaga: ['ak-uw', 'uwaga'], reczne: ['ak-info', 'ręcznie'], info: ['ak-info', 'info'] };
  var AK_WYNIK = { zgodne: 'zgodny z decyzją kadr', przeoczenie: 'kadry poprawiły coś, czego kontrola nie wskazała', falszywy_alarm: 'kontrola wskazała coś, czego kadry nie poprawiły',
    czesciowo: 'częściowo zgodny', w_toku: 'czeka na decyzję kadr (wysłanie kompletu)', brak_oryginalu: 'brak danych oryginalnych — nie porównano' };
  var AK_BLOKI = { umowa: 1, firma: 1, pracownik: 1, adres: 1, kontakt: 1, terminy: 1, rodzina: 1, legalizacja: 1, dokumenty: 1, komplet: 1 };
  function akRegula(k) { return etyk(AK_REGULY, k) || String(k || ''); }
  function akPole(k) { return Object.prototype.hasOwnProperty.call(ETYKIETY, k) ? ETYKIETY[k] : ({ documents: 'Dokumenty', potw_skany: 'Potwierdzenie skanów', potw_rodo: 'Oświadczenie RODO', zamow_praca: 'Zamówienie legalizacji', praca_sami: 'Powiadomienie przez klienta' }[k] || String(k || '')); }
  /** The card's "Kontrola automatyczna" block. w: the newest autokontrola_wyniki row (biezacy) or null; c: the
   *  autokontrola_porownania row or null; stan: '' | 'laduje' | 'blad'. Each problem links to its block (data-ak-blok);
   *  the button "Sprawdź teraz" carries data-ak="sprawdz" and data-upr. Shadow mode: the block says the portal sends nothing. */
  function autokontrolaHTML(w, c, stan) {
    var h = '<section class="zb subgroup zb-ak" data-ak-box><div class="zb-h"><h3>Kontrola automatyczna</h3>' +
      '<button type="button" class="mini" data-ak="sprawdz" data-upr="kadry.zgloszenia">Sprawdź teraz</button></div>' +
      '<p class="zb-uw ak-tryb">Tryb testowy — portal niczego nie wysyła sam. Wynik służy do porównania z decyzją kadr.</p>';
    if (stan === 'laduje') return h + '<p class="zb-uw" data-ak-stan="laduje">Wczytuję wynik…</p></section>';
    if (stan === 'blad') return h + '<p class="zb-uw" data-ak-stan="blad">Nie udało się wczytać wyniku kontroli.</p></section>';
    if (!w) return h + '<p class="zb-uw" data-ak-stan="brak">Jeszcze nie sprawdzono — wynik pojawi się w ciągu kilku minut od zapisu zgłoszenia.</p></section>';
    var v = etyk(AK_WERDYKT, w.werdykt) || ['ak-info', String(w.werdykt || '')];
    var pr = Array.isArray(w.problemy) ? w.problemy.filter(function (x) { return x && typeof x === 'object'; }) : [];
    var glowne = pr.filter(function (x) { return x.waga !== 'info'; }), info = pr.filter(function (x) { return x.waga === 'info'; });
    h += '<div class="ak-werdykt" data-ak-werdykt="' + esc(w.werdykt) + '"><span class="pill ' + v[0] + '">' + esc(v[1]) + '</span>' +
      (w.at ? ' <span class="nic">sprawdzono ' + esc(czasWarszawa(w.at)) + '</span>' : '') + '</div>';
    function linia(x) {
      var g = etyk(AK_WAGA, x.waga) || ['ak-info', ''], blok = etyk(AK_BLOKI, x.blok) ? x.blok : '';
      var pl = (Array.isArray(x.pola) ? x.pola : []).map(akPole).filter(Boolean), pola = pl.join(', ');
      return '<li data-ak-kod="' + esc(x.kod) + '"><span class="pill ' + g[0] + '">' + esc(g[1]) + '</span> ' + esc(x.tekst || akRegula(x.kod)) +
        (blok ? ' <button type="button" class="ak-link" data-ak-blok="' + blok + '"' + (pola ? ' title="' + esc(pola) + '"' : '') + '>przejdź do pola' + (pl.length ? ': ' + esc(pl[0]) + (pl.length > 1 ? ' …' : '') : '') + '</button>' : '') + '</li>';
    }
    if (glowne.length) h += '<ul class="ak-lista">' + glowne.map(linia).join('') + '</ul>';
    else h += '<p class="zb-uw">Nie znaleziono problemów.</p>';
    if (info.length) h += '<p class="zb-uw ak-info-l">' + info.map(function (x) { return esc(x.tekst || akRegula(x.kod)); }).join(' · ') + '</p>';
    if (c && etyk(AK_WYNIK, c.wynik)) {
      h += '<p class="zb-uw" data-ak-por="' + esc(c.wynik) + '">Porównanie z pracą kadr: <b>' + esc(AK_WYNIK[c.wynik]) + '</b>' +
        ((c.przeoczone || []).length ? ' — poprawione bez wskazania: ' + esc(c.przeoczone.map(akPole).join(', ')) : '') +
        ((c.falszywe || []).length ? ' — wskazane bez poprawki: ' + esc(c.falszywe.map(akRegula).join(', ')) : '') + '</p>';
    }
    return h + '</section>';
  }
  /** Administrators: the statistics of autokontrola_statystyka() -> HTML (counts, field labels, rule labels only). */
  function autokontrolaStatHTML(s) {
    if (!s || typeof s !== 'object') return '<p class="zb-uw">Brak danych.</p>';
    var n = function (v) { return Number(v) || 0; };
    var lista = function (a, f) { return (Array.isArray(a) && a.length) ? '<ul class="ak-lista">' + a.map(function (x) { return '<li>' + esc(f(x)) + ' — <b>' + n(x.n) + '</b></li>'; }).join('') + '</ul>' : '<p class="zb-uw">—</p>'; };
    var wg = s.wg_wyniku || {}, bz = s.biezace || {};
    return '<dl class="kv ak-stat">' +
      '<div class="kv-r"><dt>Zgodność z decyzją kadr</dt><dd data-ak-proc>' + (s.procent == null ? '<span class="nic">brak decyzji do porównania</span>' : esc(String(s.procent).replace('.', ',')) + ' % (' + n(s.zgodne) + ' z ' + n(s.decyzji) + ')') + '</dd></div>' +
      '<div class="kv-r"><dt>„Gotowe” trafnie / błędnie</dt><dd>' + n(s.gotowe_trafnie) + ' / ' + n(s.gotowe_bledne) + '</dd></div>' +
      '<div class="kv-r"><dt>Wyniki porównania</dt><dd>' + Object.keys(AK_WYNIK).filter(function (k) { return n(wg[k]); }).map(function (k) { return esc(AK_WYNIK[k]) + ': ' + n(wg[k]); }).join('<br>') + '</dd></div>' +
      '<div class="kv-r"><dt>Otwarte zgłoszenia teraz</dt><dd>gotowe: ' + n(bz.gotowe) + ' · do sprawdzenia: ' + n(bz.do_sprawdzenia) + ' · blokada: ' + n(bz.blokada) + '</dd></div>' +
      '</dl>' +
      '<h4 class="ak-h4">Przeoczenia — pola poprawione przez kadry bez wskazania</h4>' + lista(s.przeoczenia, function (x) { return akPole(x.pole); }) +
      '<h4 class="ak-h4">Fałszywe alarmy — reguły bez poprawki</h4>' + lista(s.falszywe, function (x) { return akRegula(x.kod); }) +
      '<h4 class="ak-h4">Najczęstsze problemy w otwartych zgłoszeniach</h4>' + lista(s.problemy_biezace, function (x) { return akRegula(x.kod); });
  }

  var api = { BLOKI: BLOKI, BLOK: BLOK, F: F, ETYKIETY: ETYKIETY, KADRY: KADRY, TYP_LABEL: TYP_LABEL, typ: function (k) { return etyk(TYP_LABEL, k); }, widoczne: widoczne, blokHTML: blokHTML, zbierz: zbierz,
    peselOk: peselOk, nipOk: nipOk, nrbOk: nrbOk, esc: esc, plData: plData,
    AK_REGULY: AK_REGULY, autokontrolaHTML: autokontrolaHTML, autokontrolaStatHTML: autokontrolaStatHTML,
    kompletSciezkaOk: kompletSciezkaOk, kompletNazwa: kompletNazwa, kompletStan: kompletStan, kompletHTML: kompletHTML, czasWarszawa: czasWarszawa, skanyStan: skanyStan, skanyHTML: skanyHTML,
    teraz: function () { return new Date(); } }; // the clock of the ZUS deadline mark (tests set a fixed one)
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ZatrudnienieKarta = api;
})(typeof window !== 'undefined' ? window : globalThis);
