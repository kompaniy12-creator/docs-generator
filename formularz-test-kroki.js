/* TEST VARIANT: the worker intake form shown one step at a time (formularz-test.html).
   Fields, rules and reading of documents stay in formularz-test.js; this file only decides what is shown. */
(function () {
  'use strict';
  var A = window.FormApi, $ = function (id) { return document.getElementById(id); };
  var form = $('form'), kroki = Array.prototype.slice.call(form.querySelectorAll('.krok')), N = kroki.length;
  var teraz = 1, najdalej = 1, zPodsumowania = false, odczytane = false, zajete = false;

  // ---------------- What is shown inside the steps ----------------
  function val(id) { return ($(id).value || '').trim(); }
  function zmien(el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
  function pokaz(el, tak) { el.classList.toggle('zwin', !tak); }

  // step 1: the NIP first; a firm we know is shown as a card, its fields only when somebody wants to change them
  var pytanoNip = '', recznie = false;
  function nip() { return val('z_nip').replace(/\D/g, ''); }
  function rysujFirme() {
    var jest = !!val('z_nazwa'), karta = jest && !recznie;
    $('firmaKarta').hidden = !karta;
    $('fkNazwa').textContent = val('z_nazwa');
    $('fkAdres').textContent = [val('z_ulica'), val('z_miasto')].filter(Boolean).join(', ');
    pokaz($('firmaPola'), recznie);
    pokaz($('firmaMail'), jest || recznie);
    $('firmaRecznie').hidden = recznie;
    $('firmaRecznie').textContent = karta ? 'Popraw dane firmy' : 'Wpisz dane firmy ręcznie';
    $('gusBtn').style.display = karta ? 'none' : '';
    kroki[0].querySelector('.nawig').style.display = jest || recznie ? '' : 'none'; // one main button at a time
  }
  $('firmaRecznie').addEventListener('click', function () { recznie = true; rysujFirme(); $('z_nazwa').focus(); });
  form.addEventListener('firma-ok', function () {
    recznie = !(val('z_nazwa') && val('z_miasto') && val('z_ulica')); // the register gave only a part: ask for the rest
    ['z_nazwa', 'z_miasto', 'z_ulica'].forEach(function (i) { A.clearErr($(i)); });
    blad(''); rysujFirme();
  });
  form.addEventListener('firma-brak', function () { if (!val('z_nazwa')) rysujFirme(); });
  $('gusBtn').addEventListener('click', function () { pytanoNip = nip(); });
  $('z_nip').addEventListener('input', function () {
    var n = nip();
    if (val('z_nip') !== n) $('z_nip').value = n; // pasted with dashes or spaces
    if (n === pytanoNip) return;
    if (pytanoNip && !recznie) { ['z_nazwa', 'z_miasto', 'z_ulica', 'z_regon', 'z_kod'].forEach(function (i) { $(i).value = ''; }); } // another NIP is another firm
    pytanoNip = ''; $('gusStatus').className = 'ai-status'; rysujFirme();
    if (A.nipValid(n) && !$('gusBtn').disabled) $('gusBtn').click(); // ten correct digits: no need to press anything
  });

  // step 2: contract -> citizenship -> terms
  var innyObyw = false;
  function rysujUmowe() {
    var typ = val('u_typ'), ob = val('p_obywatelstwo'), znane = false;
    $('wyborTyp').querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.v === typ)); });
    $('odObyw').hidden = !typ;
    var przyciski = $('wyborObyw').querySelectorAll('button');
    przyciski.forEach(function (b) {
      var on = !!b.dataset.v && !innyObyw && b.dataset.v === ob.toLowerCase();
      znane = znane || on; b.setAttribute('aria-pressed', String(on));
    });
    var inne = innyObyw || (!!ob && !znane);
    przyciski[przyciski.length - 1].setAttribute('aria-pressed', String(inne));
    pokaz($('obywPole'), inne);
    $('odWarunki').hidden = !(typ && ob);
    // the notes on 800+ and the residence card concern foreigners, once there is a pay to compare
    $('u_800').style.display = ob && !A.bezPobytu() && (val('u_stawka') || $('u_minimalna').checked) ? '' : 'none';
  }
  $('wyborTyp').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    $('u_typ').value = b.dataset.v; A.clearErr($('u_typ')); blad(''); zmien($('u_typ')); rysujWszystko();
  });
  $('wyborObyw').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    innyObyw = !b.dataset.v;
    $('p_obywatelstwo').value = b.dataset.v; A.clearErr($('p_obywatelstwo')); blad(''); zmien($('p_obywatelstwo')); rysujWszystko();
    if (innyObyw) $('p_obywatelstwo').focus();
  });

  // step 3: what this person needs; the rest folded
  function rysujDokumenty() {
    A.DOC_CATS.forEach(function (c) {
      var el = A.catEls[c.key], pliki = A.docFiles[c.key].length;
      if (!c.required) { if (el.parentNode !== $('docCats2')) $('docCats2').appendChild(el); if (pliki) $('docWiecej').open = true; }
      // not asked for from a Polish / EU citizen — unless something has already been added or ordered there
      if (c.cudz) el.style.display = A.catRequired(c) || pliki || (c.zamow && (A.zamowienie(c.key) || A.samiPowiadomia(c.key))) ? '' : 'none';
    });
    var czytaj = A.maPlikiDoOdczytu() && !odczytane;
    if (!zajete) $('dalejDok').textContent = czytaj ? 'Odczytaj dane i przejdź dalej' : 'Dalej';
    $('bezOdczytu').hidden = !czytaj || zajete;
    $('aiInfo').hidden = !czytaj;
  }
  form.addEventListener('pliki', function () { if (!zajete) odczytane = false; blad(''); setTimeout(rysujDokumenty); });

  function rysujWszystko() {
    rysujFirme(); rysujUmowe(); rysujDokumenty();
    $('opisPrac').textContent = odczytane ? 'Odczytaliśmy dane z dokumentów. Porównaj je z dokumentem i uzupełnij, czego brakuje.' : 'Wpisz dane tak, jak w dokumencie tożsamości.';
    if (['p_karta_do', 'p_paszport_do', 'p_zezwolenie_do', 'p_badania_do'].some(val)) $('terminy').open = true;
    if (val('p_nip')) $('nipPrac').open = true;
    if ($('r_has').checked) $('rodzina').open = true;
  }
  form.addEventListener('change', function () { setTimeout(rysujUmowe); });
  form.addEventListener('input', function (e) { if (e.isTrusted && e.target.id === 'p_obywatelstwo') innyObyw = true; if (/^(u_|p_obyw)/.test(e.target.id || '')) setTimeout(rysujUmowe); });

  // ---------------- Moving between the steps ----------------
  function blad(t) { var e = kroki[teraz - 1].querySelector('.krok-blad'); e.textContent = t; e.classList.toggle('show', !!t); }
  function idz(n, historia) {
    blad('');
    teraz = Math.max(1, Math.min(N, n)); najdalej = Math.max(najdalej, teraz);
    kroki.forEach(function (k, i) { k.classList.toggle('on', i === teraz - 1); });
    var k = kroki[teraz - 1];
    document.body.classList.toggle('w-toku', teraz > 1);
    if (teraz === N) { zPodsumowania = false; podsumuj(); }
    k.querySelectorAll('[data-dalej]').forEach(function (b) { if (b.id !== 'dalejDok') b.textContent = zPodsumowania ? 'Zapisz i wróć do podsumowania' : 'Dalej'; });
    rysujWszystko();
    $('postepNazwa').textContent = k.dataset.nazwa;
    $('postepNr').textContent = 'Krok ' + teraz + ' z ' + N;
    $('postepTor').style.transform = 'scaleX(' + teraz / N + ')';
    // the phone's "back" goes to the previous step, not out of the form
    if (historia !== false) try { history.pushState({ krok: teraz }, ''); } catch (e) { /* ignore */ }
    if (historia !== 'start') { window.scrollTo(0, 0); k.querySelector('h2').focus({ preventScroll: true }); }
    form.dispatchEvent(new Event('change')); // the draft remembers the step
  }
  window.addEventListener('popstate', function (e) {
    if (zajete || $('done').classList.contains('show')) return;
    idz(Math.min((e.state && e.state.krok) || 1, najdalej), false);
  });

  function pokazPole(el) {
    var k = el.closest('.krok'), n = kroki.indexOf(k) + 1;
    if (n && n !== teraz) { zPodsumowania = teraz === N; idz(n); if (zPodsumowania) blad('Uzupełnij zaznaczone miejsca.'); }
    if (el.closest('#firmaPola')) { recznie = true; rysujFirme(); }
    for (var d = el.closest('details'); d; d = d.parentNode.closest('details')) d.open = true;
    if (el.id === 'p_obywatelstwo') { pokaz($('obywPole'), true); }
    if (el.id === 'u_typ') el = $('wyborTyp').querySelector('button');
    var spokojnie = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: spokojnie ? 'auto' : 'smooth', block: 'center' });
    if (el.focus) el.focus({ preventScroll: true });
  }

  // the rules of the whole form, of which only this step's are shown now
  function bledyKroku() {
    var k = kroki[teraz - 1], moje = [];
    A.validate().forEach(function (el) { if (k.contains(el)) { if (moje.indexOf(el) < 0) moje.push(el); } });
    form.querySelectorAll('.invalid').forEach(function (el) {
      if (k.contains(el)) return;
      el.classList.remove('invalid');
      var e = (el.id && form.querySelector('.err[data-for="' + el.id + '"]')) || el.parentNode.querySelector('.err');
      if (e) e.classList.remove('show');
    });
    return moje;
  }
  function brakDokumentow() {
    var m = A.missingRequiredDocs();
    if (m.length) { blad('Brakuje: ' + m.map(function (c) { return c.label; }).join(', ') + '.'); pokazPole(A.catEls[m[0].key]); }
    return m.length > 0;
  }
  async function dalej(bezOdczytu) {
    if (zajete) return;
    blad('');
    if (teraz === 1 && !val('z_nazwa') && !recznie) {
      if ($('gusBtn').disabled) return;
      if (A.nipValid(nip()) && nip() !== pytanoNip) { $('gusBtn').click(); return; }
      if (!nip()) { A.setErr($('z_nip'), 'Wpisz NIP firmy albo wybierz „Wpisz dane firmy ręcznie”.'); return $('z_nip').focus(); }
      if (!A.nipValid(nip())) { A.setErr($('z_nip'), 'Ten NIP jest nieprawidłowy. Sprawdź cyfry.'); return $('z_nip').focus(); }
      recznie = true; rysujFirme(); return $('z_nazwa').focus();
    }
    if (teraz === 2 && !val('u_typ')) return blad('Wybierz rodzaj umowy.');
    if (teraz === 2 && !val('p_obywatelstwo')) return blad(innyObyw ? 'Wpisz obywatelstwo pracownika.' : 'Wybierz obywatelstwo pracownika.');
    if (teraz === 3) {
      if (brakDokumentow()) return;
      if (!bezOdczytu && !odczytane && A.maPlikiDoOdczytu()) {
        zajete = true; $('dalejDok').disabled = true; $('dalejDok').textContent = 'Odczytuję dane…'; $('bezOdczytu').hidden = true;
        kroki[2].querySelector('[data-wstecz]').disabled = true;
        var ok = false;
        try { ok = await A.odczytaj(); } finally {
          zajete = false; $('dalejDok').disabled = false; kroki[2].querySelector('[data-wstecz]').disabled = false;
          odczytane = ok; innyObyw = false; rysujWszystko();
        }
        if (!ok) return; // the reason is shown; "wpiszę dane ręcznie" leads on
        // the document may show another citizenship than the one chosen: then other documents are needed
        if (A.missingRequiredDocs().length) { brakDokumentow(); return; }
      }
    }
    var b = bledyKroku();
    if (b.length) {
      blad(b.length === 1 ? 'Popraw zaznaczone pole.' : 'Popraw zaznaczone pola (' + b.length + ').');
      return pokazPole(b[0]);
    }
    var nast = zPodsumowania ? N : teraz + 1;
    idz(nast);
  }
  form.addEventListener('click', function (e) {
    if (e.target.closest('[data-dalej]')) dalej(false);
    else if (e.target.closest('[data-wstecz]')) { zPodsumowania = false; idz(teraz - 1); }
    var z = e.target.closest('[data-zmien]');
    if (z) { zPodsumowania = true; idz(Number(z.dataset.zmien)); }
  });
  $('bezOdczytu').addEventListener('click', function () { dalej(true); });

  // ---------------- Summary ----------------
  function dzien(id) { return val(id).split('-').reverse().join('.'); }
  function podsumuj() {
    var praca = val('u_typ') === 'praca', kadry = 'uzupełni dział kadr';
    var zam = A.zamowienie('praca'), dok = A.DOC_CATS.filter(function (c) { return A.catActive(c) && A.docFiles[c.key].length; }).map(function (c) { return c.label + ' (' + A.docFiles[c.key].length + ')'; });
    if (zam) dok.push('zamówienie w biurze: ' + zam.nazwa);
    if (A.samiPowiadomia('praca')) dok.push('powiadomienie urzędu pracy: po Twojej stronie');
    var placa = $('u_minimalna').checked ? 'minimalna ustawowa' : val('u_stawka') ? val('u_stawka') + ' zł brutto ' + (praca || val('u_jedn') === 'mies' ? 'miesięcznie' : 'za godzinę') : '';
    var adres = function (p) { return [[val(p + 'ulica'), val(p + 'nrdom') + (val(p + 'nrmiesz') ? '/' + val(p + 'nrmiesz') : '')].join(' ').trim(), (val(p + 'kod') + ' ' + val(p + 'miejscowosc')).trim()].filter(Boolean).join(', '); };
    var rodz = !$('r_has').checked ? 0 : 1 + $('rodzinaExtra').children.length;
    var cz = [
      [1, 'Firma', [['Nazwa', val('z_nazwa')], ['Adres', [val('z_ulica'), val('z_miasto')].filter(Boolean).join(', ')], ['NIP', nip() || kadry], ['E-mail', A.emailZnany() ? 'zapisany w biurze' : val('z_email')]]],
      [2, 'Umowa', [['Rodzaj', praca ? 'umowa o pracę' : 'umowa zlecenie'], ['Obywatelstwo', val('p_obywatelstwo')], [praca ? 'Stanowisko' : 'Zakres czynności', val('u_stanowisko') || kadry], ['Miejsce', val('u_miejsce') || kadry],
        ['Od', dzien('u_od') || kadry], ['Do', $('u_bezterminowo').checked ? 'bezterminowo' : dzien('u_do')], ['Wynagrodzenie', placa || kadry],
        praca ? ['Wymiar', val('u_wymiar')] : ['Godziny', $('u_godziny_zmienne').checked ? 'zmienne, podawane co miesiąc' : val('u_godziny') + ' miesięcznie']]],
      [3, 'Dokumenty', [['Dodane', dok.join('; ')]]],
      [4, 'Pracownik', [['Imię i nazwisko', val('p_imiona') + ' ' + val('p_nazwisko')], ['PESEL', $('p_nopesel').checked ? 'brak' : val('p_pesel')], ['Urodzenie', dzien('p_dataur') + ', ' + val('p_miejsceur')], ['Dokument', val('p_doc_typ') + ' ' + val('p_dowod')]]],
      [5, 'Adres', [['Zamieszkanie', adres('a_')], ['Zameldowanie', $('m_same').checked ? 'taki sam' : adres('m_') || kadry]]],
      [6, 'Kontakt i wypłata', [['E-mail', val('p_email')], ['Telefon', val('p_telefon') || 'nie podano'], ['Wypłata', $('p_gotowka').checked ? 'gotówką' : val('p_konto')], ['NFZ', val('p_nfz')], ['Urząd skarbowy', val('p_us')], ['Członkowie rodziny', rodz ? 'zgłaszani: ' + rodz : 'nie zgłaszasz']]],
    ];
    var w = $('podsumowanie'); w.textContent = '';
    var el = function (t, txt, kl) { var x = document.createElement(t); if (txt != null) x.textContent = txt; if (kl) x.className = kl; return x; };
    cz.forEach(function (c) {
      var s = el('div', null, 'podsum'), g = el('div', null, 'podsum-g'), b = el('button', 'Zmień', 'lacze'), dl = el('dl');
      b.type = 'button'; b.dataset.zmien = c[0]; b.setAttribute('aria-label', 'Zmień: ' + c[1]);
      g.appendChild(el('h3', c[1])); g.appendChild(b); s.appendChild(g);
      c[2].forEach(function (p) { dl.appendChild(el('dt', p[0])); dl.appendChild(el('dd', p[1] || '—', p[1] === kadry ? 'brak' : '')); });
      s.appendChild(dl); w.appendChild(s);
    });
  }

  // ---------------- Test helpers ----------------
  $('przyklad').addEventListener('click', function () {
    var d = new Date(), iso = function (x) { return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
    var P = { z_nazwa: 'Przykładowa Firma Testowa Sp. z o.o.', z_miasto: 'Warszawa', z_ulica: 'ul. Testowa 1', z_email: 'biuro@example.com', u_typ: 'zlecenie', p_obywatelstwo: 'polskie',
      u_stanowisko: 'prace magazynowe', u_miejsce: 'Warszawa', u_od: iso(new Date(d.getFullYear(), d.getMonth() + 1, 1)), u_do: iso(new Date(d.getFullYear() + 1, d.getMonth() + 1, 0)), u_stawka: '40', u_godziny: '160',
      p_imiona: 'Testowy', p_nazwisko: 'Fikcyjny', p_dataur: '1990-01-01', p_miejsceur: 'Warszawa', p_dowod: 'TEST000000', a_kod: '00-001', a_miejscowosc: 'Warszawa', a_ulica: 'Testowa', a_nrdom: '1',
      p_email: 'pracownik@example.com', p_nfz: 'Mazowiecki OW NFZ', p_us: 'Urząd Skarbowy Testowy' };
    pytanoNip = ''; recznie = false; innyObyw = false; $('z_nip').value = '';
    Object.keys(P).forEach(function (k) { $(k).value = P[k]; zmien($(k)); });
    innyObyw = false;
    ['p_nopesel', 'p_gotowka'].forEach(function (k) { if (!$(k).checked) $(k).click(); });
    if (!A.docFiles.tozsamosc.length) { A.docFiles.tozsamosc.push({ file: new File(['%PDF-1.4 TEST'], 'przykladowy-dokument.pdf', { type: 'application/pdf' }), url: null }); A.renderCat('tozsamosc'); }
    // the sample file holds nothing to read: it is never sent for reading
    setTimeout(function () { odczytane = true; idz(teraz); }, 0);
  });
  form.addEventListener('koniec', function () { $('postep').hidden = true; document.querySelector('.test-info').hidden = true; });
  $('odNowa').addEventListener('click', function () { location.reload(); });

  window.FormKroki = { krok: function () { return teraz; }, ostatni: function () { return teraz === N; }, dalej: function () { dalej(false); }, pokazPole: pokazPole };
  // after a reload: back to the step, but never past the documents (files are not kept)
  if (val('z_nazwa')) pytanoNip = nip();
  try { history.replaceState({ krok: 1 }, ''); } catch (e) { /* ignore */ }
  var start = Math.min(A.przywrocony() || 1, 3);
  najdalej = start;
  idz(start, start > 1 ? undefined : 'start');
})();
