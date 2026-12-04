/* Rozliczenia kadr: the monthly HR billing of each client firm, computed by the portal from the Rejestr (function
   `rozliczenia`, rules in supabase/functions/rozliczenia/logic.ts). The lines follow the data by themselves (database
   trigger + queue, nightly safety net); the page shows them, lets staff add a manual line, adjust or exclude one with
   a reason, approve the month, prepare a DRAFT invoice in wFirma and download the client's report.
   Amounts and the report helpers: rozliczenia-raport.js. */
(function () {
  'use strict';
  var FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/rozliczenia';
  var R = window.RozliczeniaRaport;
  var $ = function (id) { return document.getElementById(id); };
  var esc = R.esc, zl = R.zl, gr = R.gr;
  var STATUS = { draft: ['w przygotowaniu', 'p-grey'], zatwierdzony: ['zatwierdzony', 'p-ok'], zafakturowany: ['szkic FV w wFirma', 'p-ok'] };
  var RODZAJ = {
    brak_daty: 'Bez daty rozpoczęcia', daty_odwrotne: 'Daty umowy odwrócone', nowe_zgloszenie: 'Zgłoszenia niesprawdzone', zamowienie_otwarte: 'Zamówienia bez oznaczenia wykonania',
    ua_bez_powiadomienia: 'Obywatele Ukrainy bez powiadomienia PUP', brak_obywatelstwa: 'Zatrudnieni bez obywatelstwa i powiadomienia', brak_ceny: 'Brak ceny w cenniku',
    w_innym_miesiacu: 'Rozliczone w innym miesiącu', ponowne_zatrudnienie: 'Możliwe przedłużenie zamiast zatrudnienia', brak_zus: 'Zatrudnienia bez zgłoszenia do ZUS',
    brak_nip: 'Pracownicy firmy bez NIP', klient_bez_pozycji: 'Pracownicy w Rejestrze, brak pozycji', korekta: 'Zmiany po zatwierdzeniu (korekta)', zrodlo_zniknelo: 'Pozycje bez źródła',
  };
  var dane = null, otwarte = {}, q = '', filtr = '';

  function teraz() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() < 9 ? '0' : '') + (d.getMonth() + 1); }
  function mPlus(m, n) { var p = m.split('-').map(Number), x = p[0] * 12 + p[1] - 1 + n; return Math.floor(x / 12) + '-' + (x % 12 < 9 ? '0' : '') + (x % 12 + 1); }
  var M = (/^#m=(\d{4}-\d{2})$/.exec(location.hash) || [])[1] || teraz();

  async function api(body) {
    var sess = await window.sb.auth.getSession();
    var token = sess && sess.data && sess.data.session ? sess.data.session.access_token : '';
    var res = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
    var out = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(out.error || ('Błąd ' + res.status));
    return out;
  }
  function td(label, html, cls) { return '<td' + (label ? ' data-l="' + label + '"' : '') + (cls ? ' class="' + cls + '"' : '') + '>' + html + '</td>'; }
  function pill(t, c) { return '<span class="pill ' + c + '">' + esc(t) + '</span>'; }

  async function load() {
    $('mies').value = M;
    $('lista').innerHTML = '<tbody><tr><td class="empty">Ładowanie…</td></tr></tbody>';
    try { dane = await api({ action: 'miesiac', miesiac: M }); }
    catch (e) { $('lista').innerHTML = '<tbody><tr><td class="empty">Nie udało się wczytać rozliczenia: ' + esc(e.message) + '</td></tr></tbody>'; $('tiles').innerHTML = ''; return; }
    render();
  }

  function klientPoz(k) { return dane.pozycje.filter(function (p) { return p.klient === k; }); }
  function klientFlagi(k) { return dane.flagi.filter(function (f) { return f.klient === k; }); }
  function edytowalny(k) { return dane.uprawnienia.edycja && k.status === 'draft' && M >= dane.start; }

  function render() {
    var d = dane, wsz = R.sumy(d.pozycje), part = 0;
    d.klienci.forEach(function (k) { if (k.partner) part += gr(k.partner.kwota); });
    var nFlag = d.flagi.length, ileZatw = d.klienci.filter(function (k) { return k.status !== 'draft'; }).length;
    $('tiles').innerHTML =
      '<div class="tile"><b>' + d.klienci.length + '</b><span>klientów · zatwierdzonych ' + ileZatw + '</span></div>' +
      '<div class="tile"><b>' + zl(wsz.netto) + '</b><span>netto · VAT ' + zl(wsz.vat) + '</span></div>' +
      '<div class="tile"><b>' + zl(wsz.brutto) + '</b><span>brutto (' + wsz.ile + ' pozycji)</span></div>' +
      '<div class="tile ' + (nFlag ? 'amber' : 'green') + '" data-skok="uwagi"><b>' + nFlag + '</b><span>uwag do sprawdzenia</span></div>' +
      (d.admin ? '<div class="tile"><b>' + zl(part) + '</b><span>udział partnera (widzi tylko administrator)</span></div>' : '');
    var info = M < d.start ? '<div class="warnbox">Portal rozlicza od ' + esc(R.miesiacPl(d.start)) + '. Wcześniejsze miesiące są w arkuszu.</div>'
      : '<p class="hint">Pozycje liczą się same z Rejestru i zamówień (zmiana karty pracownika = nowe liczby w ciągu kilku minut, w nocy pełne sprawdzenie). Zatwierdzony miesiąc się nie zmienia — późniejsze zmiany danych pokazują się jako „korekta”.' +
        (d.wfirma_gotowe ? '' : ' Integracja z wFirma nie jest jeszcze skonfigurowana — fakturę trzeba wystawić ręcznie.') + '</p>';
    $('info').innerHTML = info;
    $('przelicz').hidden = !d.uprawnienia.edycja || M < d.start;
    var wiersze = d.klienci.filter(function (k) {
      if (q && (k.nazwa + ' ' + (k.nip || '')).toLowerCase().indexOf(q) === -1) return false;
      if (filtr === 'uwagi') return klientFlagi(k.klient).length > 0;
      if (filtr && filtr !== 'uwagi') return k.status === filtr;
      return true;
    });
    $('cnt').textContent = wiersze.length + ' z ' + d.klienci.length;
    if (!wiersze.length) { $('lista').innerHTML = '<tbody><tr><td class="empty">' + (d.klienci.length ? 'Nic nie pasuje do filtra.' : 'W tym miesiącu nie ma nic do rozliczenia.') + '</td></tr></tbody>'; renderUwagi(); return; }
    var head = ['Firma', 'Status', 'Pozycje', 'Netto', 'Brutto'].concat(d.admin ? ['Partner'] : []).concat(['Uwagi', '']);
    $('lista').innerHTML = '<thead><tr>' + head.map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr></thead><tbody>' + wiersze.map(function (k) {
      var poz = klientPoz(k.klient), fl = klientFlagi(k.klient), st = STATUS[k.status] || [k.status, 'p-grey'], u = k.ustawienia || {};
      var znaczki = (k.nip ? '<span class="sub">NIP ' + esc(k.nip) + '</span>' : pill('brak NIP', 'p-red')) +
        (u.bez_faktury ? ' ' + pill('bez faktury', 'p-amber') : '') + (u.zawieszony ? ' ' + pill('zawieszony', 'p-red') : '') + (u.nabywca_nip ? ' ' + pill('FV na ' + u.nabywca_nip, 'p-grey') : '') +
        (u.platnosc ? ' <span class="sub">· ' + esc(u.platnosc) + '</span>' : '') + (!k.w_bazie ? ' ' + pill('spoza bazy klientów', 'p-amber') : '');
      var menu = '<span class="ps-more" data-ps-more="Akcje: ' + esc(k.nazwa) + '">' +
        (d.uprawnienia.zatwierdzanie && k.status === 'draft' && M >= d.start ? '<button type="button" class="mini" data-a="zatwierdz" data-k="' + esc(k.klient) + '">Zatwierdź miesiąc</button>' : '') +
        (d.uprawnienia.zatwierdzanie && k.status === 'zatwierdzony' ? '<button type="button" class="mini" data-a="cofnij" data-k="' + esc(k.klient) + '">Cofnij zatwierdzenie</button>' : '') +
        (d.uprawnienia.wfirma && k.status === 'zatwierdzony' && !u.bez_faktury ? '<button type="button" class="mini" data-a="faktura" data-k="' + esc(k.klient) + '">Przygotuj fakturę w wFirma</button>' : '') +
        (d.uprawnienia.raport && k.status !== 'draft' ? '<button type="button" class="mini" data-a="wyslij" data-k="' + esc(k.klient) + '">Wyślij raport do klienta</button>' : '') +
        '<button type="button" class="mini" data-a="raport" data-k="' + esc(k.klient) + '">Raport dla klienta (pobierz)</button>' +
        '<button type="button" class="mini" data-a="drukuj" data-k="' + esc(k.klient) + '">Raport — drukuj / PDF</button>' +
        (d.uprawnienia.ustawienia ? '<button type="button" class="mini" data-a="ustawienia" data-k="' + esc(k.klient) + '">Ustawienia klienta</button>' : '') +
        (d.admin ? '<button type="button" class="mini" data-a="partner" data-k="' + esc(k.klient) + '">Udział partnera</button>' : '') + '</span>';
      // data-blokada: the shell adds the red label when the client's service is suspended until its debt is paid
      var r = '<tr>' + td('Firma', '<b>' + esc(k.nazwa) + '</b><br>' + znaczki + (k.nip ? '<span data-blokada="' + esc(k.nip) + '" data-blokada-tryb="znacznik"></span>' : '')) +
        td('Status', pill(st[0], st[1]) + (k.korekta || fl.some(function (f) { return f.rodzaj === 'korekta'; }) ? ' ' + pill('korekta', 'p-red') : '') +
          (k.status !== 'draft' ? '<br><span class="sub">' + (k.wfirma_numer ? 'FV ' + esc(k.wfirma_numer) : 'faktura w przygotowaniu') + '</span>' : '') +
          (k.faktura_w_toku ? '<br><span class="sub">trwa przygotowanie FV…</span>' : '') +
          (k.raport ? '<br><span class="sub">raport wysłany ' + esc(R.dataPl(k.raport.wyslano_at)) + '</span>' : '')) +
        td('Pozycje', String(poz.filter(function (p) { return !p.wylaczona; }).length) + (k.do_przeliczenia ? ' <span class="sub">(+' + k.do_przeliczenia + ' w drodze)</span>' : '')) +
        td('Netto', zl(gr(k.netto)), 'num') + td('Brutto', zl(gr(k.brutto)), 'num') +
        (d.admin ? td('Partner', k.partner ? zl(gr(k.partner.kwota)) + ' <span class="sub">(' + esc(String(k.partner.udzial)) + '%)</span>' : '—', 'num') : '') +
        td('Uwagi', fl.length ? pill(String(fl.length), 'p-amber') : '<span class="sub">—</span>') +
        td('', '<div class="acts"><button type="button" class="mini ok" data-a="pokaz" data-k="' + esc(k.klient) + '" aria-expanded="' + (otwarte[k.klient] ? 'true' : 'false') + '">' + (otwarte[k.klient] ? 'Zwiń' : 'Pozycje') + '</button>' + menu + '</div>') + '</tr>';
      if (otwarte[k.klient]) r += '<tr class="det"><td colspan="' + head.length + '">' + szczegoly(k) + '</td></tr>';
      return r;
    }).join('') + '</tbody>';
    renderUwagi();
  }

  function szczegoly(k) {
    var poz = klientPoz(k.klient), fl = klientFlagi(k.klient), ed = edytowalny(k), nazwy = {};
    dane.uslugi.forEach(function (u) { nazwy[u.kod] = u.nazwa; });
    var h = '';
    if (fl.length) h += '<div class="warnbox"><b>Uwagi (nic z tego nie zostało policzone na zgadywanie):</b><ul>' + fl.map(function (f) { return '<li>' + (f.osoba ? '<b>' + esc(f.osoba) + '</b>: ' : '') + esc(f.tekst) + '</li>'; }).join('') + '</ul></div>';
    if (!poz.length) h += '<p class="sub">Brak pozycji w tym miesiącu.</p>';
    R.poUsludze(poz, nazwy).forEach(function (g) {
      h += '<h3 class="grp">' + esc(g.nazwa) + ' <span class="sub">· ' + R.ilosc(String(g.ilosc)) + ' × · ' + zl(g.netto) + ' netto</span></h3>' +
        '<div class="tablewrap"><table class="rtab in"><thead><tr><th>Pracownik / opis</th><th>Data</th><th>Ilość</th><th>Cena</th><th>Netto</th><th>VAT</th><th>Źródło</th><th></th></tr></thead><tbody>' +
        g.pozycje.map(function (p) {
          var zr = p.zrodlo === 'auto' ? 'automatycznie' + (p.zrodlo_ref ? ' <span class="sub">(' + esc(p.zrodlo_ref) + ')</span>' : '') : 'ręcznie <span class="sub">(' + esc(p.created_by) + ')</span>';
          if (p.zmieniona_powod) zr += '<br>' + pill('zmieniona', 'p-amber') + ' <span class="sub">' + esc(p.zmieniona_powod) + '</span>';
          if (p.wylaczona) zr += '<br>' + pill('wyłączona', 'p-red') + ' <span class="sub">' + esc(p.wylaczona_powod) + '</span>';
          var akcje = ed ? '<button type="button" class="mini" data-a="zmien" data-id="' + esc(p.id) + '">Zmień</button> ' +
            (p.wylaczona ? '<button type="button" class="mini" data-a="przywroc" data-id="' + esc(p.id) + '">Przywróć</button>' : '<button type="button" class="mini del" data-a="wylacz" data-id="' + esc(p.id) + '">Wyłącz</button>') : '';
          return '<tr' + (p.wylaczona ? ' class="off"' : '') + '>' + td('Pracownik / opis', esc(p.osoba || '') + (p.opis ? (p.osoba ? '<br>' : '') + '<span class="sub">' + esc(p.opis) + '</span>' : '')) +
            td('Data', R.dataPl(p.data_zdarzenia) || '—') + td('Ilość', R.ilosc(p.ilosc), 'num') + td('Cena', zl(gr(p.cena_netto)), 'num') + td('Netto', zl(gr(p.netto)), 'num') +
            td('VAT', zl(gr(p.vat)) + ' <span class="sub">' + p.vat_stawka + '%</span>', 'num') + td('Źródło', zr) + td('', akcje) + '</tr>';
        }).join('') + '</tbody></table></div>';
    });
    if (ed) h += '<div class="dodaj"><button type="button" class="mini" data-a="dodaj" data-k="' + esc(k.klient) + '">+ Dodaj pozycję z cennika</button> <span class="sub">np. BHP, badania, dokument przygotowany poza formularzem — z opisem</span></div>';
    else if (k.status !== 'draft') h += '<p class="sub">Miesiąc zatwierdzony' + (k.zatwierdzil ? ' przez ' + esc(k.zatwierdzil) : '') + (k.zatwierdzono_at ? ' (' + R.dataPl(k.zatwierdzono_at) + ')' : '') + ' — pozycji nie można zmieniać.</p>';
    return h;
  }

  function renderUwagi() {
    var po = {};
    dane.flagi.forEach(function (f) { (po[f.rodzaj] = po[f.rodzaj] || []).push(f); });
    var nazwa = {}; dane.klienci.forEach(function (k) { nazwa[k.klient] = k.nazwa; });
    var r = Object.keys(po);
    $('uwagiLista').innerHTML = !r.length ? '<div class="empty">Brak uwag — dane są kompletne.</div>' : r.map(function (k) {
      return '<details class="uw"><summary><b>' + esc(RODZAJ[k] || k) + '</b> ' + pill(String(po[k].length), 'p-amber') + '</summary><p class="hint">' + esc(po[k][0].tekst.replace(/ \(.*\)$/, '')) + '</p><ul>' +
        po[k].slice(0, 200).map(function (f) { return '<li>' + esc(nazwa[f.klient] || f.klient.replace(/^nazwa:/, '')) + (f.osoba ? ' — ' + esc(f.osoba) : '') + '</li>'; }).join('') + '</ul></details>';
    }).join('');
  }

  // ---------------- small dialog: fields -> values
  function dialog(tytul, opis, pola, przycisk) {
    return new Promise(function (resolve) {
      var m = $('dlg');
      $('dlgT').textContent = tytul; $('dlgO').innerHTML = opis || '';
      $('dlgF').innerHTML = pola.map(function (p) {
        if (p.typ === 'select') return '<label>' + esc(p.etykieta) + '<select name="' + p.n + '">' + p.opcje.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === p.v ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></label>';
        if (p.typ === 'check') return '<label class="bt"><input type="checkbox" name="' + p.n + '"' + (p.v ? ' checked' : '') + '> ' + esc(p.etykieta) + '</label>';
        return '<label>' + esc(p.etykieta) + '<input name="' + p.n + '" value="' + esc(p.v == null ? '' : p.v) + '"' + (p.ph ? ' placeholder="' + esc(p.ph) + '"' : '') + (p.wym ? ' required' : '') + ' inputmode="' + (p.num ? 'decimal' : 'text') + '"></label>';
      }).join('');
      $('dlgOk').textContent = przycisk || 'Zapisz';
      $('dlgMsg').textContent = '';
      m.hidden = false;
      var f = $('dlgF').querySelector('input,select'); if (f) f.focus();
      function koniec(v) { m.hidden = true; $('dlgOk').onclick = null; $('dlgNo').onclick = null; resolve(v); }
      $('dlgNo').onclick = function () { koniec(null); };
      $('dlgOk').onclick = function () {
        var v = {}, brak = false;
        $('dlgF').querySelectorAll('input,select').forEach(function (el) { v[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim(); if (el.required && !el.value.trim()) brak = true; });
        if (brak) { $('dlgMsg').textContent = 'Uzupełnij wymagane pola.'; return; }
        koniec(v);
      };
    });
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('dlg').hidden) $('dlgNo').click(); });

  function klient(k) { return dane.klienci.filter(function (x) { return x.klient === k; })[0]; }
  function linia(id) { return dane.pozycje.filter(function (p) { return p.id === id; })[0]; }
  async function wykonaj(body, ok) {
    try { var r = await api(body); if (ok) toast(typeof ok === 'function' ? ok(r) : ok); await load(); }
    catch (e) { alert(e.message); }
  }
  function toast(t) { var el = $('msg'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { el.hidden = true; }, 6000); }

  function raport(k) {
    var nazwy = {}; dane.uslugi.forEach(function (u) { nazwy[u.kod] = u.nazwa; });
    return R.raportHtml({ firma: k.nazwa, nip: k.nip, miesiac: M, pozycje: klientPoz(k.klient), nazwy: nazwy, dzis: new Date().toISOString().slice(0, 10), logo: location.origin + '/logo-kolor.png' });
  }

  $('lista').addEventListener('click', async function (e) {
    var b = e.target.closest('[data-a]'); if (!b) return;
    var a = b.getAttribute('data-a'), k = klient(b.getAttribute('data-k')), id = b.getAttribute('data-id');
    if (a === 'pokaz') { otwarte[k.klient] = !otwarte[k.klient]; render(); return; }
    if (a === 'raport' || a === 'drukuj') {
      var html = raport(k);
      if (a === 'raport') {
        var url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' })), l = document.createElement('a');
        l.href = url; l.download = R.nazwaPliku(k.nazwa, M); document.body.appendChild(l); l.click(); l.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      } else { var w = window.open('', '_blank'); if (!w) { alert('Przeglądarka zablokowała nowe okno.'); return; } w.document.write(html); w.document.close(); setTimeout(function () { w.print(); }, 400); }
      return;
    }
    if (a === 'zatwierdz') {
      var s = R.sumy(klientPoz(k.klient)), fl = klientFlagi(k.klient).length;
      if (!confirm('Zatwierdzić rozliczenie ' + k.nazwa + ' za ' + R.miesiacPl(M) + '?\n\nNetto ' + zl(s.netto) + ', brutto ' + zl(s.brutto) + ' (' + s.ile + ' pozycji).' + (fl ? '\nUwaga: ' + fl + ' uwag do sprawdzenia.' : '') + '\n\nPo zatwierdzeniu pozycje się nie zmieniają.')) return;
      return wykonaj({ action: 'zatwierdz', miesiac: M, klient: k.klient }, 'Zatwierdzono.');
    }
    if (a === 'wyslij') {
      if (!dane.poczta_gotowa) { alert('Poczta nie jest skonfigurowana — raportu nie można teraz wysłać. Pobierz go i wyślij ręcznie.'); return; }
      if (!k.email) { alert('Ta firma nie ma adresu e-mail w Bazie klientów. Uzupełnij go tam i spróbuj ponownie.'); return; }
      var s3 = R.sumy(klientPoz(k.klient));
      if (!confirm('Wysłać raport rozliczenia za ' + R.miesiacPl(M) + ' do klienta?\n\nOdbiorca: ' + k.email + ' (' + k.nazwa + ')\nBrutto: ' + zl(s3.brutto) +
        '\nFaktura: ' + (k.wfirma_numer ? 'nr ' + k.wfirma_numer + ' (z wFirma osobno)' : 'w przygotowaniu — e-mail to powie') +
        (k.raport ? '\n\nUwaga: raport wysłano już ' + R.dataPl(k.raport.wyslano_at) + ' na ' + k.raport.do + '.' : '') +
        '\n\nRaport (HTML) jest w załączniku; będzie też widoczny w profilu klienta.')) return;
      return wykonaj({ action: 'raport', miesiac: M, klient: k.klient, potwierdzam: true }, function (r) { return 'Wysłano raport na ' + r.do + '.'; });
    }
    if (a === 'cofnij') { if (!confirm('Cofnąć zatwierdzenie ' + k.nazwa + '? Pozycje znów będą się liczyć z danych.')) return; return wykonaj({ action: 'cofnij', miesiac: M, klient: k.klient }, 'Cofnięto zatwierdzenie.'); }
    if (a === 'faktura') {
      var s2 = R.sumy(klientPoz(k.klient)), u = k.ustawienia || {};
      if (!dane.wfirma_gotowe) { alert('Integracja z wFirma nie jest jeszcze skonfigurowana. Wystaw fakturę ręcznie w wFirma na podstawie raportu.'); return; }
      if (!confirm('Przygotować SZKIC faktury w wFirma?\n\nNabywca: ' + (u.nabywca_nip ? (u.nabywca_nazwa || '') + ' NIP ' + u.nabywca_nip : k.nazwa + ' NIP ' + (k.nip || '—')) +
        '\nOkres: ' + R.miesiacPl(M) + '\nNetto ' + zl(s2.netto) + ', VAT ' + zl(s2.vat) + ', brutto ' + zl(s2.brutto) +
        '\n\nPowstanie faktura robocza (bez numeru). Nic nie zostanie wysłane do klienta ani do KSeF — wystawia ją osoba w wFirma.')) return;
      return wykonaj({ action: 'faktura', miesiac: M, klient: k.klient, potwierdzam: true }, function (r) { return r.juz_byl ? 'Szkic faktury już był w wFirma — połączono.' : 'Szkic faktury jest w wFirma. Sprawdź go i wystaw tam.'; });
    }
    if (a === 'ustawienia') {
      var u2 = k.ustawienia || {};
      var v = await dialog('Ustawienia rozliczeń', esc(k.nazwa), [
        { n: 'bez_faktury', typ: 'check', etykieta: 'Nie wystawiamy faktury', v: u2.bez_faktury },
        { n: 'zawieszony', typ: 'check', etykieta: 'Rozliczenia zawieszone (np. zaległość)', v: u2.zawieszony },
        { n: 'nabywca_nip', etykieta: 'Faktura na inny podmiot — NIP', v: u2.nabywca_nip, ph: '10 cyfr, puste = ta firma', num: true },
        { n: 'nabywca_nazwa', etykieta: 'Faktura na inny podmiot — nazwa', v: u2.nabywca_nazwa },
        { n: 'platnosc', etykieta: 'Płatność (uwaga na fakturze)', v: u2.platnosc, ph: 'np. gotówka' },
        { n: 'notatka', etykieta: 'Notatka', v: u2.notatka },
      ]);
      if (v) return wykonaj(Object.assign({ action: 'ustawienia', klient: k.klient }, v), 'Zapisano ustawienia.');
      return;
    }
    if (a === 'partner') {
      var v2 = await dialog('Udział partnera', esc(k.nazwa) + ' — widzi tylko administrator', [
        { n: 'partner', etykieta: 'Partner', v: k.partner ? k.partner.nazwa : 'Rel Project' }, { n: 'udzial', etykieta: 'Udział w netto (%)', v: k.partner ? k.partner.udzial : 50, num: true, wym: true }]);
      if (v2) return wykonaj({ action: 'partner', klient: k.klient, partner: v2.partner, udzial: v2.udzial }, 'Zapisano udział partnera.');
      return;
    }
    if (a === 'dodaj') {
      var ceny = {}; dane.cennik.forEach(function (c) { if (c.klient === k.klient || (c.klient === null && !(c.usluga in ceny))) ceny[c.usluga] = c.netto; });
      var prac = dane.pracownicy.filter(function (p) { return p.klient === k.klient; }).sort(function (x, y) { return x.osoba.localeCompare(y.osoba, 'pl'); });
      var pola = [
        { n: 'usluga', typ: 'select', etykieta: 'Usługa', v: 'dodatkowe', opcje: dane.uslugi.map(function (u) { return [u.kod, u.nazwa + (ceny[u.kod] != null ? ' — ' + zl(gr(ceny[u.kod])) : '')]; }) },
        { n: 'zgloszenie_id', typ: 'select', etykieta: 'Pracownik (opcjonalnie)', v: '', opcje: [['', '— bez pracownika —']].concat(prac.map(function (p) { return [p.id, p.osoba + (p.archiwum ? ' (archiwum)' : '')]; })) },
        { n: 'ilosc', etykieta: 'Ilość', v: '1', num: true, wym: true },
        { n: 'cena', etykieta: 'Cena netto (puste = z cennika)', v: '', num: true, ph: 'z cennika' },
        { n: 'opis', etykieta: 'Opis (wymagany)', v: '', wym: true, ph: 'np. szkolenie BHP wstępne' },
      ];
      var v3 = await dialog('Dodaj pozycję', esc(k.nazwa) + ' · ' + esc(R.miesiacPl(M)), pola, 'Dodaj');
      if (v3) return wykonaj({ action: 'dodaj', miesiac: M, klient: k.klient, usluga: v3.usluga, zgloszenie_id: v3.zgloszenie_id || null, ilosc: v3.ilosc, cena: v3.cena || null, opis: v3.opis }, 'Dodano pozycję.');
      return;
    }
    var p = linia(id); if (!p) return;
    if (a === 'zmien') {
      var v4 = await dialog('Zmień pozycję', esc(p.osoba || p.opis || ''), [
        { n: 'ilosc', etykieta: 'Ilość', v: R.ilosc(p.ilosc).replace(/\s/g, ''), num: true, wym: true }, { n: 'cena', etykieta: 'Cena netto', v: zl(gr(p.cena_netto), true).replace(/\s/g, ''), num: true, wym: true },
        { n: 'powod', etykieta: 'Powód zmiany (wymagany)', v: '', wym: true }]);
      if (v4) return wykonaj({ action: 'zmien', id: p.id, ilosc: v4.ilosc, cena: v4.cena, powod: v4.powod }, 'Zmieniono pozycję.');
      return;
    }
    if (a === 'wylacz') {
      var v5 = await dialog('Wyłącz pozycję', esc(p.osoba || p.opis || '') + ' — pozycja zostaje widoczna, ale nie liczy się do kwoty', [{ n: 'powod', etykieta: 'Powód (wymagany)', v: '', wym: true }], 'Wyłącz');
      if (v5) return wykonaj({ action: 'wylacz', id: p.id, powod: v5.powod }, 'Wyłączono pozycję.');
      return;
    }
    if (a === 'przywroc') return wykonaj({ action: 'przywroc', id: p.id }, 'Przywrócono pozycję.');
  });

  $('mies').addEventListener('change', function () { if (/^\d{4}-\d{2}$/.test(this.value)) { M = this.value; otwarte = {}; history.replaceState(null, '', '#m=' + M); load(); } });
  $('poprz').addEventListener('click', function () { M = mPlus(M, -1); otwarte = {}; history.replaceState(null, '', '#m=' + M); load(); });
  $('nast').addEventListener('click', function () { M = mPlus(M, 1); otwarte = {}; history.replaceState(null, '', '#m=' + M); load(); });
  $('q').addEventListener('input', function () { q = this.value.toLowerCase().trim(); if (dane) render(); });
  $('filtr').addEventListener('change', function () { filtr = this.value; if (dane) render(); });
  $('tiles').addEventListener('click', function (e) { if (e.target.closest('[data-skok]')) $('uwagi').scrollIntoView({ behavior: 'smooth' }); });
  $('przelicz').addEventListener('click', function () {
    this.disabled = true; var b = this;
    wykonaj({ action: 'przelicz', miesiac: M }, function (r) { return 'Przeliczono: dodano ' + r.dodano + ', zmieniono ' + r.zmieniono + ', usunięto ' + r.usunieto + (r.korekty ? ', korekty ' + r.korekty : '') + '.'; })
      .then(function () { b.disabled = false; });
  });
  window.RozliczeniaKadr = { load: load };
  if (window.sb) load();
})();
