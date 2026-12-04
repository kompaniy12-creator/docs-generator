/* Windykacja: overdue invoices of the office's clients (wFirma -> invoices), the final payment demand (7 days), the
   suspension of service until the debt is paid and its lifting. Everything is decided and written by the function
   `windykacja` (rules: supabase/functions/windykacja/logic.ts); the page shows it and asks for confirmations. */
(function () {
  'use strict';
  var FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/windykacja';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function zl(gr, wal) {
    var n = Math.round(Number(gr) || 0), a = Math.abs(n), c = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return (n < 0 ? '−' : '') + c.replace(/ /g, '\u00a0') + ',' + ('0' + a % 100).slice(-2) + '\u00a0' + (!wal || wal === 'PLN' ? 'zł' : wal);
  }
  function pl(d) { var p = String(d || '').slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : '—'; }
  function plCzas(iso) {
    if (!iso) return 'brak danych';
    try { return new Date(iso).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) { return String(iso); }
  }
  function pill(t, c) { return '<span class="pill ' + c + '">' + esc(t) + '</span>'; }
  function td(label, html, cls) { return '<td' + (label ? ' data-l="' + label + '"' : '') + (cls ? ' class="' + cls + '"' : '') + '>' + html + '</td>'; }
  var ZDARZENIA = { wezwanie: 'Wezwanie ostateczne wysłane', blokada: 'Obsługa wstrzymana', odblokowanie: 'Obsługa przywrócona ręcznie', odblokowanie_auto: 'Obsługa przywrócona automatycznie (wFirma: opłacone)',
    splacone: 'Faktury z wezwania opłacone', zadanie: 'Termin minął — zadanie „zablokować?”', wyjatek: 'Wyjątek od blokady', wyjatek_cofniety: 'Wyjątek cofnięty' };
  var dane = null, otwarty = '', szczegoly = {}, q = '', filtr = '';

  async function api(body) {
    var sess = await window.sb.auth.getSession();
    var token = sess && sess.data && sess.data.session ? sess.data.session.access_token : '';
    var res = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
    var out = await res.json().catch(function () { return {}; });
    if (!res.ok) { var e = new Error(out.error || ('Błąd ' + res.status)); e.kod = out.kod; e.dane = out; throw e; }
    return out;
  }
  function toast(t, ms) { var m = $('msg'); m.textContent = t; m.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { m.hidden = true; }, ms || 4000); }

  async function load() {
    try { dane = await api({ action: 'przeglad' }); }
    catch (e) { $('lista').innerHTML = '<tbody><tr><td class="empty">Nie udało się wczytać danych: ' + esc(e.message) + '</td></tr></tbody>'; $('tiles').innerHTML = ''; return; }
    render();
    if (otwarty) otworz(otwarty, true);
  }

  function stan(k) {
    var s = k.sprawa;
    if (!s) return k.ile ? pill('bez wezwania', 'p-grey') : pill('spłacone', 'p-ok');
    if (s.status === 'zablokowany') return pill('obsługa wstrzymana od ' + pl(s.zablokowano_at), 'p-red');
    if (s.po_terminie) return pill('termin minął ' + pl(s.termin) + ' — decyzja', 'p-red');
    return pill('wezwanie — termin ' + pl(s.termin), 'p-amber');
  }
  function render() {
    var d = dane, l = d.klienci;
    var swieze = d.swieze;
    var panel = d.zrodlo === 'panel';
    $('swiezosc').innerHTML = (!panel && !d.wfirma_skonfigurowane ? '<div class="errbox">Brak aktualnych danych faktur z wFirma (zbieranie z panelu wFirma jeszcze nie wczytane, synchronizacja API bez klucza). Kwoty poniżej są ze stanu na ' + esc(plCzas(d.ostatnia_sync)) +
      ' — przed wezwaniem lub blokadą sprawdź płatności w wFirma; portal poprosi o potwierdzenie.</div>' : '') +
      ((panel || d.wfirma_skonfigurowane) && !swieze ? '<div class="warnbox">Dane faktur są nieaktualne: stan z wFirma na ' + esc(plCzas(d.ostatnia_sync)) + '. Wezwanie i blokada wymagają potwierdzenia, automatyczne odblokowanie czeka na świeże dane.</div>' : '');
    $('swiezoscP').innerHTML = 'Dane faktur z wFirma (' + (panel ? 'zbieranie z panelu wFirma' : 'synchronizacja API') + '): stan na <b>' + esc(plCzas(d.ostatnia_sync)) + '</b> ' + (swieze ? pill('aktualne', 'p-ok') : pill('nieaktualne', 'p-red'));
    kontrolaHtml(d.kontrola);
    var zal = l.filter(function (k) { return k.ile; }), suma = zal.reduce(function (a, k) { return a + (k.pln || 0); }, 0);
    var zab = l.filter(function (k) { return k.sprawa && k.sprawa.status === 'zablokowany'; }).length;
    var wez = l.filter(function (k) { return k.sprawa && k.sprawa.status === 'wezwanie_wyslane' && !k.sprawa.po_terminie; }).length;
    var dec = l.filter(function (k) { return k.sprawa && k.sprawa.po_terminie; }).length;
    $('tiles').innerHTML =
      '<button type="button" class="tile ' + (zal.length ? 'amber' : 'green') + '" data-f="zaleglosci"><b>' + zal.length + '</b><span>klientów z fakturami po terminie</span></button>' +
      '<div class="tile ' + (suma ? 'red' : 'green') + '"><b>' + zl(suma) + '</b><span>po terminie razem (PLN)' + (swieze ? '' : ' — dane nieaktualne') + '</span></div>' +
      '<button type="button" class="tile ' + (wez ? 'amber' : '') + '" data-f="wezwanie"><b>' + wez + '</b><span>wezwań w terminie</span></button>' +
      '<button type="button" class="tile ' + (dec ? 'red' : '') + '" data-f="decyzja"><b>' + dec + '</b><span>termin minął — decyzja o blokadzie</span></button>' +
      '<button type="button" class="tile ' + (zab ? 'red' : '') + '" data-f="zablokowany"><b>' + zab + '</b><span>obsługa wstrzymana</span></button>';
    $('bezNip').textContent = d.bez_nip.ile ? 'Faktur po terminie bez NIP nabywcy (nie da się ich przypisać do klienta): ' + d.bez_nip.ile + ', razem ' + zl(d.bez_nip.pln) + '. Uzupełnij NIP kontrahenta w wFirma.' : '';
    var wiersze = l.filter(function (k) {
      if (q && (k.nazwa + ' ' + k.klient).toLowerCase().indexOf(q) === -1) return false;
      if (filtr === 'zaleglosci') return k.ile > 0;
      if (filtr === 'wezwanie') return k.sprawa && k.sprawa.status === 'wezwanie_wyslane' && !k.sprawa.po_terminie;
      if (filtr === 'decyzja') return k.sprawa && k.sprawa.po_terminie;
      if (filtr === 'zablokowany') return k.sprawa && k.sprawa.status === 'zablokowany';
      return true;
    });
    $('cnt').textContent = wiersze.length + ' z ' + l.length;
    if (!wiersze.length) { $('lista').innerHTML = '<tbody><tr><td class="empty">' + (l.length ? 'Nic nie pasuje do filtra.' : 'Żaden klient nie ma faktur po terminie.') + '</td></tr></tbody>'; return; }
    $('lista').innerHTML = '<thead><tr><th>Firma</th><th>Faktury</th><th>Po terminie</th><th>Najstarszy termin</th><th>Dane</th><th>Stan</th><th></th></tr></thead><tbody>' + wiersze.map(function (k) {
      var u = d.uprawnienia, s = k.sprawa || {}, zab = s.status === 'zablokowany';
      var menu = '<span class="ps-more" data-ps-more="Akcje: ' + esc(k.nazwa) + '">' +
        (u.wezwanie && !zab && k.ile ? '<button type="button" class="mini" data-a="wezwanie" data-k="' + k.klient + '">Wyślij wezwanie ostateczne…</button>' : '') +
        (u.blokada && !zab && k.ile ? '<button type="button" class="mini" data-a="blokuj" data-k="' + k.klient + '" data-ps-danger>Zablokuj obsługę…</button>' : '') +
        (u.blokada && zab ? '<button type="button" class="mini" data-a="odblokuj" data-k="' + k.klient + '">Odblokuj obsługę…</button>' : '') +
        (u.wyjatek && zab ? '<button type="button" class="mini" data-a="wyjatek" data-k="' + k.klient + '">Wyjątek od blokady…</button>' : '') + '</span>';
      var r = '<tr class="kl">' + td('Firma', '<b>' + esc(k.nazwa) + '</b><small>NIP ' + esc(k.klient) + (k.opiekun ? ' · opiekun: ' + esc(k.opiekun) : '') + (k.w_bazie ? '' : ' · spoza bazy klientów') + '</small>' +
          (zab ? '<span class="pill p-red">Obsługa wstrzymana do spłaty zadłużenia: ' + esc(zl(s.blokada_kwota)) + ' (od ' + esc(pl(s.zablokowano_at).slice(0, 5)) + ')</span>' : '')) +
        td('Faktury', String(k.ile), 'num') + td('Po terminie', esc(k.kwota).replace(/ (?=[\d]|zł|[A-Z]{3})/g, '&nbsp;'), 'num') +
        td('Najstarszy termin', k.najstarszy ? pl(k.najstarszy) + '<small>' + k.dni + ' dni po terminie</small>' : '—') +
        td('Dane', k.swieze ? pill('aktualne', 'p-ok') : pill('nieaktualne', 'p-red') + '<small>' + esc(plCzas(k.synced)) + '</small>') +
        td('Stan', stan(k), 'stanc') +
        td('', '<div class="acts"><button type="button" class="mini" data-a="szczegoly" data-k="' + k.klient + '" aria-expanded="' + (otwarty === k.klient) + '">' + (otwarty === k.klient ? 'Zwiń' : 'Szczegóły') + '</button>' + menu + '</div>') + '</tr>';
      if (otwarty === k.klient) r += '<tr class="det"><td colspan="7" id="det-' + k.klient + '">' + (szczegoly[k.klient] ? detHtml(szczegoly[k.klient]) : '<div class="empty">Ładowanie…</div>') + '</td></tr>';
      return r;
    }).join('') + '</tbody>';
  }

  // "Kontrola faktur": the last collection from the wFirma panel, the counts after it and what changed since the previous one
  function kontrolaHtml(k) {
    var el = $('kontrola'); if (!el) return;
    var o = k && k.ostatni;
    if (!o) { el.innerHTML = '<h2>Kontrola faktur</h2><p class="hint">Faktury sprzedaży biura nie były jeszcze zbierane z panelu wFirma. Do tego czasu Windykacja czyta dane synchronizacji API (stan na ' + esc(plCzas(k && k.invoices_ostatnia)) + ').</p>'; return; }
    var l = o.liczby || {}, r = o.roznice || {}, lst = function (x) { return x && x.ile ? x.ile + (x.pln ? ' (' + zl(x.pln) + ')' : '') + '<small>' + esc((x.numery || []).slice(0, 12).join(', ')) + ((x.numery || []).length > 12 || x.ile > (x.numery || []).length ? ' …' : '') + '</small>' : '0'; };
    el.innerHTML = '<h2>Kontrola faktur</h2>' +
      (k.stare ? '<div class="warnbox">Ostatnie pełne zbieranie faktur z wFirma: ' + esc(plCzas(k.ostatni_pelny)) + (k.dni_robocze != null ? ' (' + k.dni_robocze + ' dni robocze temu)' : '') + '. Księgowość dostaje zadanie, by uruchomić zbieranie.</div>' : '') +
      '<div class="stan">Ostatnie zbieranie: <b>' + esc(plCzas(o.pobrano_at)) + '</b> ' + (o.pelny ? pill('pełne', 'p-ok') : pill('niepełne — braków nie oznaczono', 'p-amber')) +
      '<span class="sub">wczytane ' + esc(plCzas(o.at)) + ' · faktur w zbieraniu: ' + (o.wierszy || 0) + (k.ostatni_pelny && !o.pelny ? ' · ostatnie pełne: ' + esc(plCzas(k.ostatni_pelny)) : '') + '</span></div>' +
      '<div class="tablewrap"><table class="in"><tbody>' +
      '<tr><th>Opłacone</th><td class="num">' + (l.oplacone || 0) + '</td><th>Nieopłacone</th><td class="num">' + (l.nieoplacone || 0) + ' · ' + zl(l.nieoplacone_pln || 0) + '</td><th>Po terminie</th><td class="num">' + (l.po_terminie || 0) + ' · ' + zl(l.po_terminie_pln || 0) + '</td></tr>' +
      '<tr><th>Bez stanu płatności</th><td class="num">' + (l.bez_stanu || 0) + '</td><th>Otwarte bez NIP nabywcy</th><td class="num">' + (l.bez_nip || 0) + '</td><th>Zniknęły z wFirma</th><td class="num">' + (l.nieznane || 0) + '</td></tr>' +
      '</tbody></table></div>' +
      '<h3 class="grp">Od poprzedniego zbierania</h3><div class="tablewrap"><table class="in"><tbody>' +
      '<tr><th>Nowo opłacone</th><td>' + lst(r.nowo_oplacone) + '</td></tr><tr><th>Nowo po terminie</th><td>' + lst(r.nowo_po_terminie) + '</td></tr>' +
      '<tr><th>Nowe faktury</th><td>' + (r.nowe || 0) + '</td></tr><tr><th>Zniknęły z wFirma (stan nieznany)</th><td>' + lst(r.nieznane) + '</td></tr></tbody></table></div>' +
      ((o.uwagi || []).length ? '<p class="hint">Uwagi zbierania: ' + esc(o.uwagi.slice(0, 6).join('; ')) + '</p>' : '');
  }

  function detHtml(o) {
    var s = o.sprawa || { status: 'brak' }, h = '';
    h += '<div class="stan">' + (s.status === 'zablokowany' ? pill('obsługa wstrzymana', 'p-red') + ' od ' + esc(plCzas(s.zablokowano_at)) + ' · ' + esc(s.zablokowal || '') + ' · ' + esc(zl(Math.round(Number(s.blokada_kwota) * 100)))
      : s.status === 'wezwanie_wyslane' ? pill('wezwanie wysłane', 'p-amber') + ' ' + esc(plCzas(s.wezwanie_at)) + ' · termin zapłaty ' + esc(pl(s.termin)) + ' · ' + esc(s.wezwanie_kto || '')
        : pill('bez wezwania', 'p-grey')) +
      '<span class="sub">Kontakt do wezwania: e-mail ' + esc(o.kontakt.email || 'brak w bazie klientów') + ' · Telegram: ' + (o.kontakt.telegram ? o.kontakt.telegram + ' czat' + (o.kontakt.telegram > 1 ? 'y' : '') : 'brak') + '</span></div>';
    h += '<h3 class="grp">Faktury</h3>';
    h += o.faktury.length ? '<table class="in"><thead><tr><th>Numer</th><th>Wystawiona</th><th>Termin</th><th>Do zapłaty</th><th>Stan</th><th>Dane</th></tr></thead><tbody>' + o.faktury.map(function (f) {
      return '<tr><td>' + esc(f.numer) + '</td><td>' + pl(f.data) + '</td><td>' + pl(f.termin) + '</td><td class="num">' + esc(zl(f.kwota, f.waluta)) + (f.kwota !== f.razem ? '<small>z ' + esc(zl(f.razem, f.waluta)) + '</small>' : '') + '</td>' +
        '<td>' + (f.bez_stanu ? pill('bez stanu płatności', 'p-grey') : f.zaplacona ? pill('opłacona', 'p-ok') : f.po_terminie ? pill(f.dni + ' dni po terminie', 'p-red') : pill('w terminie', 'p-grey')) + '</td><td>' + (f.swieza ? pill('aktualne', 'p-ok') : pill(plCzas(f.synced), 'p-red')) + '</td></tr>';
    }).join('') + '</tbody></table>' : '<p class="hint">Brak otwartych faktur.</p>';
    var wy = (o.wyjatki || []).filter(function (w) { return w.aktywny; });
    if (wy.length) {
      h += '<h3 class="grp">Wyjątki od blokady</h3><ul class="hist">' + wy.map(function (w) {
        return '<li><b>' + esc((o.akcje_blokady.filter(function (a) { return a.kod === w.akcja; })[0] || {}).nazwa || w.akcja) + '</b> do ' + esc(plCzas(w.do_kiedy)) + ' — ' + esc(w.powod) + ' <span class="sub">(' + esc(w.kto) + ')</span>' +
          (dane.uprawnienia.wyjatek ? ' <button type="button" class="mini del" data-a="wyjatek_cofnij" data-id="' + esc(w.id) + '" data-k="' + o.klient + '">Cofnij</button>' : '') + '</li>';
      }).join('') + '</ul>';
    }
    h += '<h3 class="grp">Historia</h3>' + ((o.historia || []).length ? '<ul class="hist">' + o.historia.map(function (x) {
      return '<li>' + esc(plCzas(x.at)) + ' — <b>' + esc(ZDARZENIA[x.zdarzenie] || x.zdarzenie) + '</b>' + (x.kwota != null ? ' · ' + esc(zl(Math.round(Number(x.kwota) * 100))) : '') + (x.powod ? ' · ' + esc(x.powod) : '') +
        (x.dane && x.dane.termin ? ' · termin ' + esc(pl(x.dane.termin)) : '') + (x.dane && x.dane.akcja ? ' · ' + esc(x.dane.akcja) : '') + ' <span class="sub">(' + esc(x.kto) + ')</span></li>';
    }).join('') + '</ul>' : '<p class="hint">Brak wpisów.</p>');
    return h;
  }

  async function otworz(k, cicho) {
    otwarty = k; if (!cicho) render();
    try { szczegoly[k] = await api({ action: 'klient', klient: k }); }
    catch (e) { var el = $('det-' + k); if (el) el.innerHTML = '<div class="errbox">' + esc(e.message) + '</div>'; return; }
    if (otwarty === k) render();
  }

  // ---------------- dialogs
  var dlgAkcja = null;
  function dlg(tytul, opis, pola, przycisk, akcja, niebezpieczny) {
    $('dlgT').textContent = tytul; $('dlgO').innerHTML = opis; $('dlgF').innerHTML = pola; $('dlgMsg').textContent = '';
    $('dlgOk').textContent = przycisk; $('dlgOk').disabled = false; $('dlgOk').classList.toggle('danger', !!niebezpieczny);
    dlgAkcja = akcja; $('dlg').hidden = false;
    var f = $('dlgF').querySelector('input,textarea,select'); (f || $('dlgOk')).focus();
  }
  function zamknij() { $('dlg').hidden = true; dlgAkcja = null; }
  $('dlgNo').addEventListener('click', zamknij);
  $('dlg').addEventListener('click', function (e) { if (e.target === $('dlg')) zamknij(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('dlg').hidden) zamknij(); });
  $('dlgOk').addEventListener('click', async function () {
    if (!dlgAkcja) return;
    var b = $('dlgOk'); b.disabled = true; $('dlgMsg').textContent = '';
    try { await dlgAkcja(); }
    catch (e) {
      $('dlgMsg').textContent = e.message;
      // stale data: the person may confirm that the arrears were checked in wFirma
      if (e.kod === 'stare_dane' && !$('dStare')) $('dlgF').insertAdjacentHTML('beforeend', '<label class="bt"><input type="checkbox" id="dStare" /> Sprawdziłem(-am) zaległości w wFirma — są aktualne</label>');
    }
    b.disabled = false;
  });
  function ptak(id) { var x = $(id); return !!(x && x.checked); }
  function nazwa(k) { var x = dane.klienci.filter(function (y) { return y.klient === k; })[0]; return x ? x.nazwa : k; }

  async function wezwanie(k) {
    var p;
    try { p = await api({ action: 'wezwanie', klient: k, podglad: true, ponow: true }); }
    catch (e) { toast(e.message, 6000); return; }
    // a demand still running is replaced only when the person ticks it (the server refuses a resend without `ponow`)
    var s = (dane.klienci.filter(function (y) { return y.klient === k; })[0] || {}).sprawa, ponow = !!(s && s.status === 'wezwanie_wyslane');
    dlg('Wezwanie ostateczne do zapłaty', esc(nazwa(k)) + ' · NIP ' + esc(k),
      '<dl><dt>Razem do zapłaty</dt><dd>' + esc(p.razem) + '</dd><dt>Termin zapłaty</dt><dd>' + esc(pl(p.termin)) + ' (7 dni; sobota, niedziela i święto przesuwają na dzień roboczy)</dd>' +
      '<dt>E-mail</dt><dd>' + esc(p.do || 'nie wyjdzie (brak adresu w bazie albo poczta nieskonfigurowana)') + '</dd><dt>Telegram</dt><dd>' + (p.telegram ? p.telegram + ' czat(y) klienta' : 'brak') + '</dd></dl>' +
      (ponow ? '<div class="warnbox">Wezwanie wysłano już ' + esc(plCzas(s.wezwanie_at)) + ' (termin ' + esc(pl(s.termin)) + '). Nowe zastąpi je — z nowym terminem.</div>' +
        '<label class="bt"><input type="checkbox" id="dPonow" /> Wysyłam ponownie, z nowym terminem zapłaty</label>' : '') +
      '<label class="bt"><input type="checkbox" id="dPouczenie" checked /> Pouczenie o odsetkach ustawowych za opóźnienie w transakcjach handlowych i rekompensacie 40/70/100 euro (art. 7 ust. 1 i art. 10 ust. 1 ustawy, Dz. U. z 2023 r. poz. 1790)</label>' +
      '<details style="margin-top:10px"><summary>Treść wiadomości e-mail</summary><pre>' + esc(p.tekst) + '</pre></details>' +
      '<details><summary>Treść wiadomości Telegram</summary><pre>' + esc(p.telegram_tekst) + '</pre></details>' +
      '<label class="bt"><input type="checkbox" id="dPotw" /> Potwierdzam wysłanie wezwania do klienta</label>',
      'Wyślij wezwanie', async function () {
        if (!ptak('dPotw')) throw new Error('Zaznacz potwierdzenie.');
        if (ponow && !ptak('dPonow')) throw new Error('Zaznacz, że wysyłasz wezwanie ponownie.');
        var r = await api({ action: 'wezwanie', klient: k, potwierdzam: true, ponow: ponow && ptak('dPonow'), pouczenie: ptak('dPouczenie'), stare_dane: ptak('dStare') });
        zamknij(); toast('Wezwanie wysłane: e-mail ' + (r.mail === 'ok' ? r.do : r.mail) + ', Telegram: ' + r.telegram + '. Termin zapłaty ' + pl(r.termin) + '.', 7000);
        szczegoly[k] = null; await load();
      });
  }
  function blokuj(k) {
    var x = dane.klienci.filter(function (y) { return y.klient === k; })[0] || {}, s = x.sprawa, poTerminie = s && s.po_terminie;
    dlg('Wstrzymać obsługę klienta?', esc(nazwa(k)) + ' · NIP ' + esc(k),
      '<dl><dt>Po terminie</dt><dd>' + esc(x.kwota || '—') + ' (' + (x.ile || 0) + ' faktur)</dd><dt>Wezwanie</dt><dd>' + (s && s.termin ? 'termin ' + esc(pl(s.termin)) + (poTerminie ? ' — minął' : ' — jeszcze trwa') : 'nie wysłano z portalu') + '</dd></dl>' +
      '<p class="hint">Do spłaty: stop kompletów, nowych zgłoszeń z formularza, rozsyłek i przypomnień. Wszyscy w Kadrach i Księgowości dostaną zadanie i wiadomość na czacie zespołu, klient — wiadomość w bocie z kwotą i numerami faktur. Obsługa wróci sama, gdy wFirma pokaże opłacone faktury.</p>' +
      (!poTerminie && dane.admin ? '<label class="bt"><input type="checkbox" id="dBez" /> Bez wezwania z portalu (administrator — np. wezwanie wysłane listem)</label><label for="dPowod">Powód</label><textarea id="dPowod" maxlength="1000"></textarea>' : '') +
      '<label class="bt"><input type="checkbox" id="dPotw" /> Potwierdzam wstrzymanie obsługi tego klienta</label>',
      'Wstrzymaj obsługę', async function () {
        if (!ptak('dPotw')) throw new Error('Zaznacz potwierdzenie.');
        var r = await api({ action: 'blokuj', klient: k, potwierdzam: true, stare_dane: ptak('dStare'), bez_wezwania: ptak('dBez'), powod: ($('dPowod') || {}).value || null });
        zamknij(); toast('Obsługa wstrzymana (' + r.kwota + '). Zadania: ' + r.zadania + ', czat zespołu: ' + r.zespol_telegram + ', klient w bocie: ' + r.klient_telegram + '.', 7000);
        if (window.PortalBlokady) window.PortalBlokady.odswiez();
        szczegoly[k] = null; await load();
      }, true);
  }
  function odblokuj(k) {
    dlg('Przywrócić obsługę klienta?', esc(nazwa(k)) + ' · NIP ' + esc(k),
      '<p class="hint">Zwykle niepotrzebne: obsługa wraca sama, gdy wFirma pokaże opłacone faktury. Ręcznie — np. po porozumieniu o spłacie w ratach.</p>' +
      '<label for="dPowod">Powód (zapisze się w historii i trafi na czat zespołu)</label><textarea id="dPowod" maxlength="1000"></textarea>',
      'Przywróć obsługę', async function () {
        var p = ($('dPowod').value || '').trim();
        if (p.length < 5) throw new Error('Podaj powód (co najmniej 5 znaków).');
        await api({ action: 'odblokuj', klient: k, powod: p });
        zamknij(); toast('Obsługa przywrócona.', 5000);
        if (window.PortalBlokady) window.PortalBlokady.odswiez();
        szczegoly[k] = null; await load();
      });
  }
  async function wyjatek(k) {
    if (!szczegoly[k]) await otworz(k);
    var a = (szczegoly[k] || {}).akcje_blokady || [];
    dlg('Wyjątek od blokady', esc(nazwa(k)) + ' · tylko administrator, z powodem; zapisze się w historii',
      '<label for="dAkcja">Co dopuścić</label><select id="dAkcja">' + a.map(function (x) { return '<option value="' + x.kod + '">' + esc(x.nazwa) + '</option>'; }).join('') + '</select>' +
      '<label for="dDni">Na ile dni (1–30)</label><input id="dDni" type="number" min="1" max="30" value="1" />' +
      '<label for="dPowod">Powód</label><textarea id="dPowod" maxlength="500"></textarea>',
      'Zapisz wyjątek', async function () {
        var p = ($('dPowod').value || '').trim();
        if (p.length < 5) throw new Error('Podaj powód (co najmniej 5 znaków).');
        await api({ action: 'wyjatek', klient: k, akcja: $('dAkcja').value, dni: Number($('dDni').value), powod: p });
        zamknij(); toast('Wyjątek zapisany.', 4000); szczegoly[k] = null; await otworz(k);
      });
  }

  // ---------------- events
  $('lista').addEventListener('click', async function (e) {
    var b = e.target.closest('[data-a]'); if (!b) return;
    var k = b.getAttribute('data-k'), a = b.getAttribute('data-a');
    if (a === 'szczegoly') { if (otwarty === k) { otwarty = ''; render(); } else otworz(k); return; }
    if (a === 'wezwanie') { if (!szczegoly[k]) otworz(k); return wezwanie(k); }
    if (a === 'blokuj') return blokuj(k);
    if (a === 'odblokuj') return odblokuj(k);
    if (a === 'wyjatek') return wyjatek(k);
    if (a === 'wyjatek_cofnij') {
      if (!confirm('Cofnąć ten wyjątek? Zablokowane działanie znów będzie wstrzymane.')) return;
      try { await api({ action: 'wyjatek_cofnij', id: b.getAttribute('data-id') }); toast('Wyjątek cofnięty.'); szczegoly[k] = null; otworz(k); } catch (er) { toast(er.message, 6000); }
    }
  });
  $('tiles').addEventListener('click', function (e) { var t = e.target.closest('[data-f]'); if (!t) return; filtr = t.getAttribute('data-f'); $('filtr').value = filtr; render(); });
  $('q').addEventListener('input', function () { q = this.value.trim().toLowerCase(); render(); });
  $('filtr').addEventListener('change', function () { filtr = this.value; render(); });
  var start = function () { if (window.sb) load(); else setTimeout(start, 50); };
  start();
})();
