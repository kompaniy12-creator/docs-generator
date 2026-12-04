/* Wysłane e-maile — the registry of e-mails sent by the portal.
   Everything goes through the `maile` edge function (contract at the top of supabase/functions/maile/index.ts);
   it decides which rows a person sees. The text of a mail is shown as plain text: nothing in it is run, loaded
   or turned into a link.
   Links from other pages: maile.html?nip=<NIP> (a client), maile.html?zgloszenie=<id> (a worker's submission). */
(function () {
  'use strict';
  var FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/maile';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function plt(iso) { var d = new Date(iso); return !iso || isNaN(d) ? '' : d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' }); }
  function rozm(n) { return n >= 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B'; }
  function ma(o, k) { return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null; }
  var RODZAJ = { komplet: 'Komplet dokumentów do podpisu', termin: 'Przypomnienie o terminach', formularz_strony: 'Zapytanie ze strony td-group.pl', rozsylka: 'Rozsyłka', rozsylka_test: 'Rozsyłka — test',
    logowanie_profil: 'Profil klienta — link logowania', zaproszenie_profil: 'Profil klienta — zaproszenie', poczta: 'Wiadomość z modułu Poczta',
    skany_przypomnienie: 'Przypomnienie o podpisanych skanach', raport: 'Raport rozliczenia usług kadrowych', wezwanie: 'Wezwanie do zapłaty' };
  // the administrator's samples (maile/probki.ts): rodzaj probka_<kind>
  var PROBKA = { komplet: 'komplet', skany: 'skany_przypomnienie', termin: 'termin', rozsylka: 'rozsylka', logowanie: 'logowanie_profil', zaproszenie: 'zaproszenie_profil', strona: 'formularz_strony', raport: 'raport', wezwanie: 'wezwanie' };
  var WYNIK = { ok: ['wysłano', 'p-ok'], blad: ['błąd wysyłki', 'p-red'], niepewny: ['niepewne', 'p-amber'] };
  var BEZ = {
    bezpieczenstwo: 'Treść nie jest przechowywana ze względów bezpieczeństwa — wiadomość zawierała link logowania.',
    retencja: 'Treść usunięto po upływie okresu przechowywania.',
    sprzed_rejestru: 'Bez treści (sprzed rejestru) — zachował się tylko zapis o wysyłce.',
    poczta: 'Treść i załączniki tej wiadomości są w skrzynce pocztowej, w folderze „Wysłane”.',
  };
  var AKCJA = { otwarcie: 'otwarcie wiadomości', zalacznik: 'pobranie załącznika', eml: 'pobranie kopii (.eml)', usuniecie: 'usunięcie z rejestru', retencja: 'usunięcie po okresie przechowywania',
    wstrzymanie: 'oznaczenie „nie usuwać — spór”', zwolnienie: 'zdjęcie oznaczenia „nie usuwać”' };
  function rodzaj(w) {
    var p = /^probka_([a-z_]+)$/.exec(w.rodzaj || '');
    if (p) return 'Próbka — ' + (p[1] === 'spis' ? 'spis próbek' : ma(RODZAJ, ma(PROBKA, p[1]) || '') || p[1]);
    return ma(RODZAJ, w.rodzaj) || w.rodzaj;
  }
  function wynikPill(w) { var x = ma(WYNIK, w.wynik) || [w.wynik, 'p-grey']; return '<span class="pill ' + x[1] + '">' + esc(x[0]) + '</span>'; }

  var par = new URLSearchParams(location.search);
  var nip = /^\d{10}$/.test(par.get('nip') || '') ? par.get('nip') : '';
  var zgl = /^[0-9a-f-]{36}$/.test(par.get('zgloszenie') || '') ? par.get('zgloszenie') : '';
  var okno = 0, strona = 0, ja = { admin: false, pobieranie: false }, dzialy = {}, dzialyGotowe = false, tylkoWstrzymane = false, nr = 0, rows = [], wrocDo = null;

  async function wyslij(body) {
    var s = await window.sb.auth.getSession(), token = s && s.data && s.data.session ? s.data.session.access_token : '';
    var res = await fetch(FN, { method: 'POST', headers: { apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) { var b = await res.json().catch(function () { return {}; }); throw new Error(b.error || 'Błąd ' + res.status); }
    return res;
  }
  async function call(body) { return await (await wyslij(body)).json(); }
  async function pobierz(body, nazwa) {
    var url = URL.createObjectURL(await (await wyslij(body)).blob()), a = document.createElement('a');
    a.href = url; a.download = nazwa; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
  }

  // ---------------- list ----------------
  function wiersz(w) {
    var dok = (w.do_adresy || []).concat(w.dw || [], w.udw || []);
    var h = '<div class="item" data-id="' + esc(w.id) + '"><div class="meta">' +
      '<b class="t">' + esc(w.temat || '(bez zapisanego tematu)') + '</b>' +
      '<span class="s">' + esc((w.do_adresy || []).join(', ') || '—') + (dok.length > (w.do_adresy || []).length ? ' (+' + (dok.length - w.do_adresy.length) + ' w kopii)' : '') + (w.klient_nazwa ? ' · ' + esc(w.klient_nazwa) : '') + '</span>' +
      '<span class="d">' + esc([plt(w.czas), rodzaj(w), w.kto === 'system' ? 'automat' : w.kto, w.zalacznikow ? 'załączniki: ' + w.zalacznikow : ''].filter(Boolean).join(' · ')) + '</span></div>' +
      '<div class="acts">' + (w.wstrzymanie ? '<span class="pill p-amber">nie usuwać</span>' : '') + wynikPill(w) + '<button type="button" class="mini ok" data-a="otworz">Otwórz</button>';
    // what is used less often sits behind "⋯" (portal-shell.js)
    var wiecej = (w.ma_tresc && ja.pobieranie ? '<button type="button" class="mini" data-a="eml" data-ps-label="Pobierz kopię (.eml)">Pobierz kopię</button>' : '') +
      (ja.admin ? '<button type="button" class="mini" data-a="dziennik" data-ps-label="Kto otwierał i pobierał">Dziennik</button>' : '') +
      (ja.admin ? (w.wstrzymanie ? '<button type="button" class="mini" data-a="zwolnij">Zdejmij „nie usuwać”</button>' : '<button type="button" class="mini" data-a="wstrzymaj">Nie usuwać — spór</button>') : '') +
      (ja.admin && w.zrodlo !== 'poczta' ? '<button type="button" class="mini del" data-a="usun" data-ps-danger>Usuń z rejestru</button>' : '');
    return h + (wiecej ? '<span class="ps-more" data-ps-more="Więcej akcji wiadomości">' + wiecej + '</span>' : '') + '</div></div>';
  }
  async function laduj() {
    var moj = ++nr;
    $('prev').hidden = $('next').hidden = true;
    $('list').innerHTML = '<div class="empty">Ładowanie…</div>';
    try {
      var r = await call({ action: 'lista', szukaj: $('q').value, od: $('od').value, do: $('do').value, dzial: $('dzial').value, wynik: $('wynik').value, nip: nip, zgloszenie: zgl, strona: strona, wstrzymane: tylkoWstrzymane });
      if (moj !== nr) return; // a newer search is already on its way
      ja = r.ja; rows = r.wiersze;
      if (!dzialyGotowe) {
        dzialyGotowe = true;
        r.dzialy.forEach(function (d) { dzialy[d.id] = d.nazwa; $('dzial').add(new Option(d.nazwa, d.id)); });
        if (ja.admin) $('dzial').add(new Option('Pozostałe (tylko administrator)', 'inne'));
        $('log').hidden = $('held').hidden = $('probki').hidden = !ja.admin;
      }
      $('info').textContent = r.okresy ? 'Od wysłania przechowujemy: treść — ' + r.okresy.tresc + ' mies., kopie załączników — ' + r.okresy.zalaczniki + ' mies., zapis o wysyłce (także z modułu Poczta) — ' + r.okresy.zapis + ' mies.; potem są usuwane automatycznie. Wiadomości w skrzynce pocztowej pozostają bez zmian.' : '';
      $('warn').hidden = !(ja.admin && !r.okresy);
      $('warn').textContent = 'Okresy przechowywania w ustawieniach portalu są nieprawidłowe — automatyczne usuwanie jest wstrzymane.';
      $('list').innerHTML = rows.length ? rows.map(wiersz).join('') : '<div class="empty">' + (strona ? 'Nie ma starszych wiadomości.' : 'Brak wiadomości dla wybranych filtrów.') + '</div>';
      $('prev').hidden = !strona; $('next').hidden = !r.dalej;
    } catch (e) { if (moj === nr) $('list').innerHTML = '<div class="empty">' + esc(e.message || e) + '</div>'; }
  }

  // ---------------- dialog ----------------
  function zamknij() { okno++; $('modal').hidden = true; $('sheet').innerHTML = ''; if (wrocDo && wrocDo.isConnected) wrocDo.focus(); wrocDo = null; }
  function pokaz(html) {
    if ($('modal').hidden) wrocDo = document.activeElement;
    $('sheet').onclick = null; $('sheet').innerHTML = html; $('modal').hidden = false; $('sheet').scrollTop = 0; $('sheet').focus();
  }
  function bladOkna(e) { var x = $('sheet').querySelector('.err'); if (x && !$('modal').hidden) x.textContent = e.message || String(e); else window.alert(e.message || String(e)); }
  function dt(k, v) { return v ? '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>' : ''; }
  async function otworz(id) {
    var moje = ++okno; // closed or replaced while loading: the answer is not shown
    pokaz('<p class="hint">Ładowanie…</p>');
    var r;
    try { r = await call({ action: 'szczegoly', id: id }); if (moje !== okno) return; }
    catch (e) { if (moje === okno) pokaz('<p class="err">' + esc(e.message || e) + '</p><div class="row"><button type="button" class="mini" data-m="zamknij">Zamknij</button></div>'); return; }
    var m = r.mail, poczta = m.rodzaj === 'poczta', L = function (a) { return (a || []).join(', '); };
    var h = '<h3>' + esc(m.temat || '(bez zapisanego tematu)') + '</h3><p>' + wynikPill(m) + '</p><dl>' +
      dt('Wysłano', plt(m.czas)) + dt('Rodzaj', rodzaj(m)) + dt('Dział', m.dzial ? ma(dzialy, m.dzial) || m.dzial : 'tylko administrator') + dt('Od', m.od) + dt('Do', L(m.do_adresy)) + dt('DW', L(m.dw)) + dt('UDW', L(m.udw)) +
      dt('Klient', [m.klient_nazwa, m.nip && 'NIP ' + m.nip].filter(Boolean).join(', ')) + dt('Wysłał(a)', m.kto === 'system' ? 'automat portalu' : m.kto) +
      dt('Kod błędu', m.blad) + dt('Identyfikator', m.message_id) + dt('Załączniki', poczta && m.zalacznikow ? String(m.zalacznikow) : '') +
      dt('Nie usuwać', m.wstrzymanie && m.wstrzymanie.powod + ' (' + m.wstrzymanie.kto + ', ' + plt(m.wstrzymanie.at) + ')') + '</dl>';
    if (m.wynik === 'niepewny') h += '<p class="hint">Portal nie zapisał wyniku tej wysyłki — sprawdź folder „Wysłane” skrzynki.</p>';
    if (m.tresc != null) h += '<div class="txt">' + esc(m.tresc) + '</div>';
    else h += '<p class="hint">' + esc(ma(BEZ, m.bez_tresci) || 'Treść nie jest zapisana.') + (poczta ? ' <a class="mini" href="poczta.html">Otwórz Pocztę</a>' : '') + '</p>';
    h += m.zalaczniki.map(function (z) {
      return '<div class="plik"><span>' + esc(z.nazwa) + '<small>' + rozm(z.rozmiar) + (z.kopia ? '' : m.zalaczniki_po_okresie ? ' · plik usunięto po okresie przechowywania' : ' · bez kopii w rejestrze') + '</small></span>' +
        (z.kopia && r.ja.pobieranie ? '<button type="button" class="mini" data-m="plik" data-nr="' + z.nr + '">Pobierz</button>' : '') + '</div>';
    }).join('');
    pokaz(h + '<p class="err" role="alert"></p><div class="row">' + (m.tresc != null && r.ja.pobieranie ? '<button type="button" class="mini" data-m="eml">Pobierz kopię (.eml)</button>' : '') + '<button type="button" class="mini ok" data-m="zamknij">Zamknij</button></div>');
    $('sheet').onclick = function (e) {
      var b = e.target.closest('[data-m]');
      if (!b) return;
      if (b.dataset.m === 'zamknij') return zamknij();
      var z = b.dataset.m === 'plik' ? m.zalaczniki[+b.dataset.nr] : null;
      zablokuj(b, z ? pobierz({ action: 'zalacznik', id: m.id, nr: z.nr }, z.nazwa) : eml(m));
    };
  }
  function zablokuj(b, p) { b.disabled = true; p.catch(bladOkna).then(function () { b.disabled = false; }); }
  function eml(m) { return pobierz({ action: 'eml', id: m.id }, 'kopia-' + String(m.czas).slice(0, 10) + '-' + m.id.slice(0, 8) + '.eml'); }
  async function dziennik(id) {
    var moje = ++okno;
    pokaz('<p class="hint">Ładowanie…</p>');
    var tresc;
    try {
      var r = await call(id ? { action: 'dziennik', id: id } : { action: 'dziennik' });
      tresc = r.wpisy.length ? '<div class="tablewrap"><table class="log"><thead><tr><th>Kiedy</th><th>Kto</th><th>Co</th><th>Szczegóły</th>' + (id ? '' : '<th>Wiadomość</th>') + '</tr></thead><tbody>' + r.wpisy.map(function (x) {
        return '<tr><td>' + esc(plt(x.at)) + '</td><td>' + esc(x.kto === 'system' ? 'automat' : x.kto) + '</td><td>' + esc(ma(AKCJA, x.akcja) || x.akcja) + '</td><td>' + esc(x.szczegoly) + '</td>' + (id ? '' : '<td>' + esc(x.mail) + '</td>') + '</tr>';
      }).join('') + '</tbody></table></div>' : '<p class="hint">Brak wpisów.</p>';
    } catch (e) { tresc = '<p class="err">' + esc(e.message || e) + '</p>'; }
    if (moje !== okno) return;
    pokaz('<h3>Dziennik dostępu' + (id ? ' — ta wiadomość' : ' (ostatnie 200 wpisów)') + '</h3>' + tresc + '<div class="row"><button type="button" class="mini ok" data-m="zamknij">Zamknij</button></div>');
  }
  async function usun(id) {
    if (!window.confirm('Usunąć tę wiadomość z rejestru? Treść i załączniki zostaną trwale usunięte, a w dzienniku zostanie wpis, kto i kiedy to zrobił. Tej czynności nie można cofnąć.')) return;
    await call({ action: 'usun', id: id });
    await laduj();
  }

  // the form in the dialog: sends once, shows an error where it happened, then reloads the list
  function formularz(html, body) {
    var moje = ++okno;
    pokaz('<form>' + html + '<p class="err" role="alert"></p></form>');
    var f = $('sheet').querySelector('form'), b = f.querySelector('[type=submit]');
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      if (b.disabled) return;
      b.disabled = true;
      call(body()).then(function () { if (moje === okno) zamknij(); laduj(); }, function (x) {
        if (moje === okno) { b.disabled = false; bladOkna(x); }
        else window.alert('Nie udało się zapisać zmiany oznaczenia „nie usuwać”: ' + (x.message || x)); // closed meanwhile: a failure must not look like a success
      });
    });
  }
  function wstrzymaj(w) {
    formularz('<h3>Nie usuwać — spór</h3><p class="hint">' + esc(w.temat || '(bez zapisanego tematu)') + ' · ' + esc(plt(w.czas)) + '</p>' +
      '<p>' + (w.zrodlo === 'poczta' ? 'Zapis o wysyłce nie zostanie usunięty automatycznie. Samej wiadomości w skrzynce pocztowej to nie chroni.' : 'Treść, załączniki, zapis i wpisy w dzienniku dostępu nie zostaną usunięte — ani automatycznie, ani ręcznie.') + ' Zdejmij oznaczenie, gdy wiadomość nie będzie już potrzebna do ustalenia, dochodzenia lub obrony roszczeń.</p>' +
      '<p class="hint">Dane pracowników klienta przetwarzamy w jego imieniu: oznaczenie nie pozwala zatrzymać ich wbrew decyzji klienta o usunięciu lub zwrocie danych.</p>' +
      '<label for="powod">Powód</label><textarea id="powod" minlength="3" maxlength="300" required aria-describedby="powodInfo"></textarea>' +
      '<p class="hint" id="powodInfo">Krótko, do 300 znaków, np. „reklamacja — termin wysyłki dokumentów”. Nie wpisuj zbędnych danych osobowych (nazwisk, numerów, informacji o zdrowiu). Powód widzą tylko administratorzy; jest usuwany po zdjęciu oznaczenia.</p>' +
      '<div class="row"><button type="submit" class="mini ok">Oznacz „nie usuwać”</button><button type="button" class="mini" data-m="zamknij">Anuluj</button></div>',
    function () { return { action: 'wstrzymaj', id: w.id, powod: $('powod').value }; });
    $('powod').focus();
  }
  function zwolnij(w) {
    var h = w.wstrzymanie, u = h.usunie || [];
    var co = u.indexOf('zapis') >= 0 ? (w.zrodlo === 'poczta' ? 'cały zapis o wysyłce i jego starsze wpisy w dzienniku dostępu' : 'cała wiadomość: treść, załączniki, zapis o wysyłce i jej starsze wpisy w dzienniku dostępu') :
      [u.indexOf('tresc') >= 0 ? 'treść' : '', u.indexOf('zalaczniki') >= 0 ? 'zapisane kopie załączników' : ''].filter(Boolean).join(' i ');
    formularz('<h3>Zdjąć oznaczenie „nie usuwać”?</h3><dl>' + dt('Wiadomość', (w.temat || '(bez zapisanego tematu)') + ', ' + plt(w.czas)) + dt('Powód', h.powod) + dt('Oznaczył(a)', h.kto + ', ' + plt(h.at)) + '</dl>' +
      (co ? '<div class="warnbox mocne"><b>Okres przechowywania już minął.</b> Przy najbliższym nocnym sprzątaniu zostanie trwale usunięte: ' + co + '.' + (u.indexOf('zapis') >= 0 ? ' Z listy wiadomość zniknie od razu, więc nie będzie można oznaczyć jej ponownie.' : '') + ' Tego usunięcia nie można cofnąć.</div>' : '') +
      '<div class="warnbox">Od najbliższego nocnego sprzątania wiadomość znów podlega zwykłym okresom przechowywania' + (w.zrodlo === 'poczta' ? '' : ' i można ją usunąć ręcznie') + '. Zapisany powód zostanie usunięty od razu; w dzienniku pozostanie informacja, kto i kiedy ustawił i zdjął oznaczenie.</div>' +
      '<div class="row"><button type="submit" class="mini del">Zdejmij oznaczenie</button><button type="button" class="mini ok" data-m="zamknij">Anuluj</button></div>',
    function () { return { action: 'zwolnij', id: w.id }; });
  }

  // the administrator's samples: the server sends them only to the address of the signed-in account; the dialog says which
  async function probki() {
    var moje = ++okno;
    pokaz('<p class="hint">Ładowanie…</p>');
    var r;
    try { r = await call({ action: 'probki_info' }); if (moje !== okno) return; }
    catch (e) { if (moje === okno) pokaz('<p class="err">' + esc(e.message || e) + '</p><div class="row"><button type="button" class="mini" data-m="zamknij">Zamknij</button></div>'); return; }
    if (!r.do) return pokaz('<h3>Próbki maili</h3><p class="err">Twoje konto nie ma poprawnego adresu e-mail — próbek nie można wysłać.</p><div class="row"><button type="button" class="mini ok" data-m="zamknij">Zamknij</button></div>');
    var przycisk = 'Wyślij na ' + r.do;
    pokaz('<form><h3>Wysłać próbki maili do siebie?</h3>' +
      '<p>Portal wyśle <b>' + r.probki.length + ' próbek</b> (i na końcu ich spis) <b>wyłącznie na adres: ' + esc(r.do) + '</b> — adres Twojego konta. Nikt inny ich nie dostanie.</p>' +
      '<ul class="hint">' + r.probki.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>' +
      '<p class="hint">Dane w próbkach są fikcyjne („Przykładowa Firma Testowa Sp. z o.o.”, „Jan Testowy”, kwoty typu 123,45 zł); linki logowania niczego nie otwierają. Każdy temat zaczyna się od „[PRÓBKA]”. Próbki trafią też do tego rejestru (widoczne tylko dla administratorów). Można je wysyłać raz na ' + esc(r.co_ile_min) + ' minut.</p>' +
      (r.poczta ? '' : '<div class="warnbox mocne">Poczta portalu nie jest skonfigurowana — wysyłka się nie uda.</div>') +
      '<p class="err" role="alert"></p><div class="row"><button type="submit" class="mini ok">' + esc(przycisk) + '</button><button type="button" class="mini" data-m="zamknij">Anuluj</button></div></form>');
    var f = $('sheet').querySelector('form'), b = f.querySelector('[type=submit]');
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      if (b.disabled) return;
      b.disabled = true; b.textContent = 'Wysyłanie…';
      call({ action: 'probki' }).then(function (w) {
        laduj();
        if (moje !== okno) return;
        var zle = w.wyniki.filter(function (x) { return !x.ok; });
        pokaz('<h3>' + (zle.length ? 'Wysłano część próbek' : 'Próbki wysłane') + '</h3><p>Adres: <b>' + esc(w.do) + '</b></p><ul>' + w.wyniki.map(function (x) {
          return '<li>' + esc(x.nazwa) + ' — ' + (x.ok ? 'wysłano' : '<b>błąd wysyłki</b>') + '</li>';
        }).join('') + '</ul><div class="row"><button type="button" class="mini ok" data-m="zamknij">Zamknij</button></div>');
      }, function (x) { if (moje === okno) { b.disabled = false; b.textContent = przycisk; bladOkna(x); } });
    });
  }

  // ---------------- events ----------------
  // any dialog closes with its button; the mail dialog sets its own handler when it opens
  function domyslne(e) { if (e.target.closest('[data-m="zamknij"]')) zamknij(); }
  $('modal').addEventListener('click', function (e) { if (e.target === $('modal')) zamknij(); else domyslne(e); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('modal').hidden) zamknij(); });
  $('list').addEventListener('click', function (e) {
    var b = e.target.closest('[data-a]'), it = e.target.closest('.item');
    if (!b || !it) return;
    var id = it.dataset.id, w = rows.filter(function (x) { return x.id === id; })[0];
    if (!w) return;
    if (b.dataset.a === 'otworz') otworz(id);
    else if (b.dataset.a === 'dziennik') dziennik(id);
    else if (b.dataset.a === 'eml') zablokuj(b, eml(w));
    else if (b.dataset.a === 'wstrzymaj') wstrzymaj(w);
    else if (b.dataset.a === 'zwolnij') zwolnij(w);
    else if (b.dataset.a === 'usun') zablokuj(b, usun(id));
  });
  var czekaj = 0;
  function odNowa() { clearTimeout(czekaj); strona = 0; laduj(); }
  $('filters').addEventListener('submit', function (e) { e.preventDefault(); odNowa(); });
  $('q').addEventListener('input', function () { clearTimeout(czekaj); czekaj = setTimeout(odNowa, 450); });
  ['od', 'do', 'dzial', 'wynik'].forEach(function (id) { $(id).addEventListener('change', odNowa); });
  $('reload').addEventListener('click', laduj);
  $('log').addEventListener('click', function () { dziennik(); });
  $('probki').addEventListener('click', function () { probki(); });
  function wstrzymane(v) { tylkoWstrzymane = v; $('held').setAttribute('aria-pressed', String(v)); }
  $('held').addEventListener('click', function () { wstrzymane(!tylkoWstrzymane); odNowa(); });
  $('clear').addEventListener('click', function () { $('filters').reset(); wstrzymane(false); nip = zgl = ''; $('chip').hidden = true; history.replaceState(null, '', location.pathname); odNowa(); });
  $('prev').addEventListener('click', function () { strona = Math.max(0, strona - 1); laduj(); window.scrollTo(0, 0); });
  $('next').addEventListener('click', function () { strona++; laduj(); window.scrollTo(0, 0); });
  if (nip || zgl) { $('chip').hidden = false; $('chip').textContent = nip ? 'Klient: NIP ' + nip : 'Wybrane zgłoszenie pracownika'; }
  laduj();
})();
