/* Do uzupełnienia: everything that makes the Rejestr — and the HR billing computed from it — imprecise, grouped by
   problem, with a quick fix in the row where it is safe. The rules are in uzupelnij-reguly.js (node tests:
   tests/uzupelnij.test.cjs); the daily task of the HR officer uses the same file (function zadania).
   Data as the account may already read it: worker cards (zatrudnienie_zgloszenia, only the payload fields below),
   the clients base (klienci_obsluga), the billing settings (rozliczenia_klienci) and the billing checks of the month
   (function rozliczenia, action "miesiac") — the last two only with Rozliczenia kadr switched on.
   A worker's data is saved through zatrudnienie-zapis.js (only the changed fields, a change made meanwhile is not
   overwritten without asking, the database keeps the change log); a firm's billing setting through the function
   rozliczenia (action "ustawienia"). After a save the billing recomputes by itself (trigger + queue, a few minutes). */
(function () {
  'use strict';
  var TABLE = 'zatrudnienie_zgloszenia';
  var FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/rozliczenia';
  var START = '2026-11'; // the go-live month of the billing; replaced by the function's own value once it answers
  var R = window.UzupelnijReguly;
  // only the payload fields the rules and the fixes use (as kontrola.js: each under a short alias, put back into payload)
  var POLA = ['z_nazwa', 'z_nip', 'u_typ', 'u_od', 'u_do', 'u_bezterminowo', '_import', 'k_zus', 'k_pup', 'p_obywatelstwo', 'zamow_praca', 'praca_sami'];
  var KOLUMNY = 'id,worker_name,status,' + POLA.map(function (k, i) { return 'q' + i + ':payload->' + k; }).join(',');
  function zPayloadem(r) {
    var p = {};
    POLA.forEach(function (k, i) { var v = r['q' + i]; delete r['q' + i]; if (v !== null && v !== undefined) p[k] = v; });
    r.payload = p;
    return r;
  }
  var ETYKIETY = { u_od: 'Umowa — początek', u_do: 'Umowa — koniec', u_bezterminowo: 'Umowa bezterminowa', k_zus: 'Zgłoszenie do ZUS', k_pup: 'Powiadomienie urzędu pracy',
    praca_sami: 'Powiadomienie składa klient', p_obywatelstwo: 'Obywatelstwo', z_nip: 'NIP pracodawcy' };
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function pl(iso) { return R.isDate(iso) ? iso.split('-').reverse().join('.') : esc(iso || ''); }
  function dzisIso() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  var DZIS = dzisIso(), MIES = DZIS.slice(0, 7);

  var karty = [], firmy = null, ustawienia = null, flagi = null, klienciRozl = {}, wynik = null, widok = '', q = '', postepStart = 0;
  var uprRozl = false, uprZnane = false; // uprZnane: the account's switches are known (auth-guard has run)

  // ---------------------------------------------------------------- permissions
  function gotowe(cb) { if (window.PortalAccess) cb(); else document.addEventListener('portal:access', cb, { once: true }); }
  function moze(k) { return !window.PortalAccess || window.PortalAccess.moze(k); }

  // ---------------------------------------------------------------- progress ("Zostało 63 → 41"), per browser and day
  var KLUCZ_POSTEPU = 'tdcg_uzupelnij_postep';
  function postep(n) {
    var z = null;
    try { z = JSON.parse(localStorage.getItem(KLUCZ_POSTEPU) || 'null'); } catch (e) { z = null; }
    if (!z || z.d !== DZIS || !(z.start >= n)) z = { d: DZIS, start: Math.max(n, z && z.d === DZIS ? z.start || 0 : 0) };
    try { localStorage.setItem(KLUCZ_POSTEPU, JSON.stringify(z)); } catch (e) { /* private window: progress of this visit only */ }
    postepStart = Math.max(postepStart, z.start, n);
    return postepStart;
  }

  function przelicz() {
    wynik = R.policz({ karty: karty, firmy: firmy, ustawienia: ustawienia, dzis: DZIS, start: START, cudzoziemiec: window.Obywatelstwo.cudzoziemiec });
  }
  function flagiWidoczne() { return flagi ? R.flagiDoPokazania(flagi) : []; }

  // ---------------------------------------------------------------- drawing
  function kartaLink(id) {
    var k = karty.filter(function (x) { return x.id === id; })[0];
    if (!k) return '';
    return k.status === 'zatrudniony' ? '<a class="tl" href="kontrola.html#w=' + esc(id) + '">karta →</a>' : '<a class="tl" href="zatrudnienie.html#z=' + esc(id) + '">karta →</a>';
  }
  function firmaHtml(x) { return '<span data-blokada="' + esc(/^\d{10}$/.test(x.klient || '') ? x.klient : '') + '" data-blokada-tryb="znacznik"><b>' + esc(x.firma) + '</b></span>'; }
  function typUmowy(id) {
    var k = karty.filter(function (x) { return x.id === id; })[0], t = k && k.payload.u_typ;
    return t === 'praca' ? ' <span class="pill p-grey">umowa o pracę</span>' : t === 'zlecenie' ? ' <span class="pill p-grey">zlecenie</span>' : '';
  }
  var EDYCJA = ' data-upr="kadry.dane.edycja" data-upr-tryb="wylacz"';
  var USTAW = ' data-upr="kadry.rozliczenia.ustawienia" data-upr-tryb="wylacz"';
  function btn(a, tekst, cls, extra) { return '<button type="button" class="mini' + (cls ? ' ' + cls : '') + '" data-a="' + a + '"' + (extra || EDYCJA) + '>' + tekst + '</button>'; }
  function pole(kl, f, typ, v, extra) { return '<input type="' + typ + '" data-f="' + f + '" value="' + esc(v || '') + '" aria-label="' + esc(ETYKIETY[f] || f) + '"' + (extra || '') + ' />'; }

  function poprawka(x) {
    var k = karty.filter(function (c) { return c.id === x.id; })[0], p = k ? k.payload : {};
    switch (x.kod) {
      case 'bez_konca': return pole(x, 'u_do', 'date', '') + btn('u_do', 'Zapisz') + btn('bezterm', 'Bezterminowo');
      case 'bez_startu': return pole(x, 'u_od', 'date', '') + btn('u_od', 'Zapisz');
      case 'daty_odwrotne': return '<label>od</label>' + pole(x, 'u_od', 'date', p.u_od) + '<label>do</label>' + pole(x, 'u_do', 'date', p.u_do) + btn('daty', 'Zapisz');
      case 'bez_obywatelstwa':
        return '<select data-f="p_obywatelstwo" aria-label="Obywatelstwo"' + EDYCJA + '><option value="">— wybierz —</option>' +
          window.Obywatelstwo.LISTA.map(function (o) { return '<option>' + esc(o) + '</option>'; }).join('') + '<option value="*">inne…</option></select>';
      case 'bez_zus': return pole(x, 'k_zus', 'date', DZIS, ' max="' + DZIS + '"') + btn('k_zus', '✔ Zgłoszono', 'ok');
      case 'bez_pup': return pole(x, 'k_pup', 'date', DZIS, ' max="' + DZIS + '"') + btn('k_pup', '✔ Złożono', 'ok') + btn('sami', 'Składa klient');
      case 'firma_bez_nip': return '<input type="text" class="nip" data-f="z_nip" inputmode="numeric" maxlength="13" placeholder="NIP firmy" aria-label="NIP firmy" />' + btn('nip', 'Wpisz NIP na ' + x.pracownikow + ' ' + R.odmiana(x.pracownikow, 'karcie', 'kartach', 'kartach'));
      case 'firma_decyzja':
        return btn('rozliczac', 'Rozliczać normalnie', 'ok', USTAW) +
          '<span class="ps-more" data-ps-more="Inne decyzje: ' + esc(x.firma) + '">' + btn('zawies', 'Zawieś rozliczenia', '', USTAW) + btn('bez_fv', 'Bez faktury', '', USTAW) +
          '<a class="mini" href="rozliczenia-kadr.html#m=' + MIES + '">Otwórz Rozliczenia kadr</a></span>';
    }
    return '';
  }
  function wierszKarty(x) {
    var extra = x.kod === 'bez_zus' || x.kod === 'bez_pup' ? '<br><span class="sub">start ' + pl(x.start) + (x.obywatelstwo ? ' · ' + esc(x.obywatelstwo) : '') + (x.import ? ' · z importu wFirma' : '') + '</span>' : '';
    return [firmaHtml(x), esc(x.osoba), esc(x.brak) + typUmowy(x.id) + extra, '<div class="fix">' + poprawka(x) + '</div>', kartaLink(x.id)];
  }
  function wierszFirmy(x) {
    return [firmaHtml(x) + (x.nip ? '<br><span class="sub">NIP ' + esc(x.nip) + '</span>' : ''), String(x.pracownikow), esc(x.brak), '<div class="fix">' + poprawka(x) + '</div>'];
  }
  function tabela(head, wiersze, klucze) {
    return '<div class="tablewrap"><table class="rtab"><thead><tr>' + head.map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr></thead><tbody>' +
      wiersze.map(function (w, i) { return '<tr data-r="' + esc(klucze[i]) + '">' + w.map(function (c, j) { return '<td' + (head[j] ? ' data-l="' + esc(head[j]) + '"' : '') + '>' + c + '</td>'; }).join('') + '</tr>'; }).join('') +
      '</tbody></table></div>';
  }
  function pasuje(x) { return !q || ((x.firma || '') + ' ' + (x.osoba || '') + ' ' + (x.klient || '')).toLowerCase().indexOf(q) !== -1; }
  function kluczWiersza(x) { return x.kod + '|' + (x.id || x.klient); }

  function render() {
    // what was typed in a row and not saved yet survives the redraw
    var wpisane = {};
    document.querySelectorAll('#grupy tr[data-r]').forEach(function (tr) {
      tr.querySelectorAll('[data-f]').forEach(function (el) { if (el.value && el.tagName === 'INPUT') wpisane[tr.getAttribute('data-r') + '|' + el.getAttribute('data-f')] = el.value; });
    });
    var fl = flagiWidoczne();
    var n = wynik.razem + fl.length, start = postep(n), zrobione = start - n;
    $('postep').innerHTML = '<div class="prog"><span>Zostało</span><b>' + (zrobione > 0 ? start + ' → ' + n : n) + '</b><span class="sub">' +
      (n === 0 ? 'Wszystko uzupełnione — rozliczenie liczy się z pełnych danych.' : zrobione > 0 ? 'poprawiono dziś ' + zrobione + ' · ' + R.odmiana(n, 'została', 'zostały', 'zostało') + ' ' + n : 'spraw do uzupełnienia') + '</span></div>' +
      '<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + start + '" aria-valuenow="' + zrobione + '"><i style="width:' + (start ? Math.round(zrobione * 100 / start) : 100) + '%"></i></div>' +
      '<p class="hint">ZUS i powiadomienia urzędu pracy: osoby, które zaczęły pracę od ' + pl(wynik.od) + ' do dziś. Pozostałe grupy: wszyscy pracownicy w Rejestrze (bez archiwum i niesprawdzonych zgłoszeń).</p>' +
      (uprZnane && ustawienia === null && firmy ? '<div class="warnbox">Bez dostępu do Rozliczeń kadr: firmy do decyzji w rozliczeniach i uwagi rozliczenia nie są tu sprawdzane.</div>' : '') +
      (firmy === null ? '<div class="warnbox">Nie udało się wczytać Bazy klientów — firmy do decyzji nie są sprawdzane.</div>' : '');

    var tiles = wynik.grupy.map(function (g) {
      var c = g.pozycje.length;
      return '<button type="button" class="tile ' + (c ? (g.kod === 'bez_obywatelstwa' ? 'amber' : 'red') : 'zero') + (widok === g.kod ? ' on' : '') + '" data-v="' + g.kod + '"><b>' + c + '</b><span>' + esc(g.tytul) + '</span></button>';
    });
    if (flagi) tiles.push('<button type="button" class="tile ' + (fl.length ? 'amber' : 'zero') + (widok === 'rozl' ? ' on' : '') + '" data-v="rozl"><b>' + fl.length + '</b><span>Inne uwagi rozliczenia ' + esc(MIES.slice(5) + '.' + MIES.slice(0, 4)) + '</span></button>');
    $('tiles').innerHTML = tiles.join('') + (widok ? '<button type="button" class="tile" data-v=""><b>' + n + '</b><span>Pokaż wszystkie grupy</span></button>' : '');

    var html = '';
    wynik.grupy.forEach(function (g) {
      if (widok && widok !== g.kod) return;
      var poz = g.pozycje.filter(pasuje);
      if (!g.pozycje.length && !widok) return;
      html += '<section class="box" id="g-' + g.kod + '"><h2>' + esc(g.tytul) + ' · ' + g.pozycje.length + '</h2><p class="hint">' + esc(g.opis) + '</p>';
      if (!poz.length) html += '<div class="empty">' + (g.pozycje.length ? 'Brak wyników dla „' + esc(q) + '”.' : 'Nic do uzupełnienia ✓') + '</div>';
      else if (g.typ === 'firma') html += tabela(['Firma', 'Pracowników', 'Powód', 'Poprawka'], poz.map(wierszFirmy), poz.map(kluczWiersza));
      else html += tabela(['Firma', 'Pracownik', 'Brakuje', 'Poprawka', ''], poz.map(wierszKarty), poz.map(kluczWiersza));
      html += '</section>';
    });
    if (flagi && (!widok || widok === 'rozl') && (fl.length || widok)) {
      var poz = fl.filter(function (f) { return pasuje({ firma: nazwaKlienta(f.klient), osoba: f.osoba, klient: f.klient }); });
      html += '<section class="box" id="g-rozl"><h2>Inne uwagi rozliczenia ' + esc(MIES.slice(5) + '.' + MIES.slice(0, 4)) + ' · ' + fl.length + '</h2>' +
        '<p class="hint">Sprawdzenia z Rozliczeń kadr, których nie da się poprawić jednym kliknięciem — otwórz kartę albo rozliczenie.</p>' +
        (poz.length ? tabela(['Firma', 'Pracownik', 'Uwaga', ''], poz.map(function (f) {
          return [firmaHtml({ klient: f.klient, firma: nazwaKlienta(f.klient) }), esc(f.osoba || '—'), esc(f.tekst),
            f.zgloszenie_id && kartaLink(f.zgloszenie_id) ? kartaLink(f.zgloszenie_id) : '<a class="tl" href="rozliczenia-kadr.html#m=' + MIES + '">rozliczenie →</a>'];
        }), poz.map(function (f, i) { return 'rozl|' + i; })) : '<div class="empty">' + (fl.length ? 'Brak wyników dla „' + esc(q) + '”.' : 'Nic do sprawdzenia ✓') + '</div>') + '</section>';
    }
    if (!html) html = '<section class="box"><div class="empty">Nic do uzupełnienia ✓ Rejestr jest kompletny dla rozliczenia.</div></section>';
    $('grupy').innerHTML = html;
    Object.keys(wpisane).forEach(function (k) {
      var i = k.lastIndexOf('|'), tr = document.querySelector('#grupy tr[data-r="' + cssEsc(k.slice(0, i)) + '"]');
      var el = tr && tr.querySelector('[data-f="' + k.slice(i + 1) + '"]');
      if (el) el.value = wpisane[k];
    });
  }
  function cssEsc(s) { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'); }
  function nazwaKlienta(kl) {
    if (klienciRozl[kl]) return klienciRozl[kl];
    var b = (firmy || []).filter(function (f) { return f.id === kl || f.nip === kl; })[0];
    return b ? b.nazwa : String(kl || '').replace(/^nazwa:/, '');
  }

  // ---------------------------------------------------------------- saving
  var toastT = null;
  function toast(t, ms) { var el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(function () { el.hidden = true; }, ms || 4000); }
  function karta(id) { return karty.filter(function (k) { return k.id === id; })[0]; }
  // as kontrola.js: only the changed fields, against the values loaded; a conflict is the person's decision
  async function zapiszKarte(id, pola) {
    if (window.PortalUpr && !window.PortalUpr.moze('kadry.dane.edycja')) throw new Error(window.PortalUpr.komunikat('kadry.dane.edycja'));
    var k = karta(id), r = window.ZatrudnienieZapis.roznica(k ? k.payload : {}, pola);
    try {
      var z = await window.ZatrudnienieZapis.zapisz(window.sb, id, r.zmiany, r.oczekiwane, { etykiety: ETYKIETY });
      if (k) {
        var nowy = z.payload || Object.assign({}, k.payload, r.zmiany);
        var p = {};
        POLA.forEach(function (f) { if (nowy[f] !== null && nowy[f] !== undefined) p[f] = nowy[f]; });
        k.payload = p;
      }
    } catch (err) {
      if (err.kod === 'konflikt') await odswiezKarte(id);
      throw err;
    }
  }
  async function odswiezKarte(id) {
    var r = await window.sb.from(TABLE).select(KOLUMNY).eq('id', id).maybeSingle();
    if (!r.error && r.data) { var n = zPayloadem(r.data); karty = karty.map(function (k) { return k.id === id ? n : k; }); }
    przelicz(); render();
  }
  async function api(body) {
    var sess = await window.sb.auth.getSession();
    var token = sess && sess.data && sess.data.session ? sess.data.session.access_token : '';
    var res = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
    var out = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(out.error || ('Błąd ' + res.status));
    return out;
  }
  // a firm's billing setting: what is stored now is kept, only the decision is added (the action writes the whole row)
  async function ustawFirme(klient, tryb) {
    var cur = await window.sb.from('rozliczenia_klienci').select('klient,bez_faktury,zawieszony,nabywca_nip,nabywca_nazwa,platnosc,notatka').eq('klient', klient).maybeSingle();
    if (cur.error) throw new Error(cur.error.message);
    var u = cur.data || {};
    var co = tryb === 'zawies' ? 'rozliczenia zawieszone' : tryb === 'bez_fv' ? 'bez faktury' : 'rozliczać normalnie';
    var body = { action: 'ustawienia', klient: klient, bez_faktury: tryb === 'bez_fv' || u.bez_faktury === true, zawieszony: tryb === 'zawies' || u.zawieszony === true,
      nabywca_nip: u.nabywca_nip || '', nabywca_nazwa: u.nabywca_nazwa || '', platnosc: u.platnosc || '',
      notatka: u.notatka || ('Do uzupełnienia, ' + pl(DZIS) + ': ' + co + '.') };
    await api(body);
    ustawienia = (ustawienia || []).filter(function (x) { return x.klient !== klient; }).concat([{ klient: klient, bez_faktury: body.bez_faktury, zawieszony: body.zawieszony }]);
  }
  var flagiT = null;
  // the billing's checks are computed from the data on each read: asked again a moment after the last fix
  function odswiezFlagiPozniej() { if (!uprRozl) return; clearTimeout(flagiT); flagiT = setTimeout(wczytajFlagi, 4000); }

  async function akcja(b) {
    var tr = b.closest('tr[data-r]'); if (!tr) return;
    var r = tr.getAttribute('data-r'), i = r.indexOf('|'), kod = r.slice(0, i), ref = r.slice(i + 1);
    var a = b.getAttribute('data-a'), val = function (f) { var el = tr.querySelector('[data-f="' + f + '"]'); return el ? el.value.trim() : ''; };
    var pola = null, firma = null;
    if (a === 'u_do' || a === 'u_od') {
      var v = val(a);
      if (!R.isDate(v)) { toast('Wpisz datę.'); return; }
      var p0 = (karta(ref) || {}).payload || {};
      if (a === 'u_do' && R.isDate(p0.u_od) && v < p0.u_od) { toast('Koniec umowy nie może być przed jej początkiem (' + pl(p0.u_od) + ').'); return; }
      if (a === 'u_od' && R.isDate(p0.u_do) && p0.u_bezterminowo !== true && v > p0.u_do) { toast('Początek nie może być po końcu umowy (' + pl(p0.u_do) + ').'); return; }
      pola = {}; pola[a] = v; if (a === 'u_do') pola.u_bezterminowo = false;
    } else if (a === 'bezterm') pola = { u_do: '', u_bezterminowo: true };
    else if (a === 'daty') {
      var od = val('u_od'), dd = val('u_do');
      if (!R.isDate(od) || !R.isDate(dd)) { toast('Wpisz obie daty.'); return; }
      if (dd < od) { toast('Koniec nadal jest przed początkiem.'); return; }
      pola = { u_od: od, u_do: dd };
    } else if (a === 'k_zus' || a === 'k_pup') {
      var d = val(a);
      if (!R.isDate(d) || d > DZIS) { toast('Wpisz datę złożenia (nie późniejszą niż dziś).'); return; }
      pola = {}; pola[a] = d;
    } else if (a === 'sami') {
      if (!confirm('Oznaczyć, że powiadomienie urzędu pracy składa sam klient?\n\nBiuro nie będzie go pilnować ani rozliczać.')) return;
      pola = { praca_sami: true };
    } else if (a === 'nip') {
      var nip = val('z_nip').replace(/\D/g, '');
      if (!R.nipPoprawny(nip)) { toast('To nie jest poprawny NIP (10 cyfr, suma kontrolna).'); return; }
      firma = wynik.grupy.filter(function (g) { return g.kod === 'firma_bez_nip'; })[0].pozycje.filter(function (x) { return x.klient === ref; })[0];
      if (!firma || !confirm('Wpisać NIP ' + nip + ' na ' + firma.karty.length + ' ' + R.odmiana(firma.karty.length, 'karcie', 'kartach', 'kartach') + ' firmy „' + firma.firma + '”?')) return;
      pola = { z_nip: nip };
    } else if (a === 'rozliczac' || a === 'zawies' || a === 'bez_fv') {
      if (a !== 'rozliczac' && !confirm(a === 'zawies' ? 'Zawiesić rozliczenia tej firmy? Faktura i raport nie będą przygotowywane, dopóki ktoś nie zmieni ustawień.' : 'Oznaczyć, że tej firmie nie wystawiamy faktur za obsługę kadrową?')) return;
    } else return;

    var przyciski = tr.querySelectorAll('button,select,input');
    przyciski.forEach(function (x) { x.disabled = true; });
    tr.classList.add('gone');
    try {
      if (pola && firma) { for (var j = 0; j < firma.karty.length; j++) await zapiszKarte(firma.karty[j], pola); }
      else if (pola) await zapiszKarte(ref, pola);
      else await ustawFirme(ref, a);
      przelicz(); render();
      toast(pola ? 'Zapisano. Rozliczenie przeliczy się samo w ciągu kilku minut.' : 'Zapisano ustawienia rozliczeń firmy.');
      odswiezFlagiPozniej();
    } catch (err) {
      tr.classList.remove('gone');
      przyciski.forEach(function (x) { x.disabled = false; });
      toast('Nie zapisano: ' + err.message, 7000);
    }
  }
  $('grupy').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-a]');
    if (b && !b.disabled) akcja(b);
  });
  // citizenship: picking from the list is the whole fix (one click); "inne…" asks for the text
  $('grupy').addEventListener('change', async function (e) {
    var s = e.target.closest('select[data-f="p_obywatelstwo"]'); if (!s) return;
    var tr = s.closest('tr[data-r]'), r = tr.getAttribute('data-r'), id = r.slice(r.indexOf('|') + 1), v = s.value;
    if (v === '*') { v = (prompt('Obywatelstwo (np. „mołdawskie”):') || '').trim().slice(0, 60); if (!v) { s.value = ''; return; } }
    if (!v) return;
    s.disabled = true; tr.classList.add('gone');
    try { await zapiszKarte(id, { p_obywatelstwo: v }); przelicz(); render(); toast('Zapisano obywatelstwo: ' + v + '.'); odswiezFlagiPozniej(); }
    catch (err) { s.disabled = false; s.value = ''; tr.classList.remove('gone'); toast('Nie zapisano: ' + err.message, 7000); }
  });
  $('tiles').addEventListener('click', function (e) {
    var t = e.target.closest('[data-v]'); if (!t) return;
    widok = widok === t.getAttribute('data-v') ? '' : t.getAttribute('data-v');
    render();
    if (window.innerWidth < 700) $('grupy').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('q').addEventListener('input', function (e) { q = e.target.value.toLowerCase().trim(); render(); });

  // ---------------------------------------------------------------- loading
  async function wczytajFlagi() {
    try {
      var d = await api({ action: 'miesiac', miesiac: MIES });
      flagi = Array.isArray(d.flagi) ? d.flagi : [];
      if (d.start) START = d.start;
      klienciRozl = {};
      (d.klienci || []).forEach(function (k) { klienciRozl[k.klient] = k.nazwa; });
    } catch (e) { flagi = null; }
    przelicz(); render();
  }
  async function load() {
    if (!window.sb) return;
    var all = [], from = 0, page = 1000;
    for (;;) { // PostgREST returns at most 1000 rows per request
      var r = await window.sb.from(TABLE).select(KOLUMNY).neq('status', 'archiwum').order('created_at', { ascending: false }).range(from, from + page - 1);
      if (r.error) { $('postep').innerHTML = '<div class="empty">Błąd: ' + esc(r.error.message) + '</div>'; return; }
      all = all.concat((r.data || []).map(zPayloadem));
      if (!r.data || r.data.length < page) break;
      from += page;
    }
    karty = all;
    var b = await window.sb.from('klienci_obsluga').select('id,nip,nazwa,status,koniec_od,zakres_kadry');
    firmy = b.error ? null : (b.data || []);
    gotowe(async function () {
      uprRozl = moze('kadry.rozliczenia'); uprZnane = true;
      if (uprRozl) {
        var u = await window.sb.from('rozliczenia_klienci').select('klient,bez_faktury,zawieszony');
        ustawienia = u.error ? null : (u.data || []);
      }
      przelicz(); render();
      if (uprRozl) wczytajFlagi();
    });
    przelicz(); render();
  }
  load();
})();
