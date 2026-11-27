/* Akta osobowe — scans sent through an upload link (function `skany`), and the completeness of the files.
   Loaded before akta.js, which owns the page: it asks this module for two extra tabs
   ("Skany do przejrzenia", "Kompletność") and lets it draw them. The box above the tabs shows the state of the
   intake and, for an administrator, the upload links and the settings; an administrator also gets the tab
   "Raport skanowania" (drawn by akta-raport.js). Employers added to Baza klientów automatically from scans are
   listed above the inbox until somebody sets who looks after them.
   Lists are read straight from akta_skany (row level security); every decision goes through the function. */
(function () {
  'use strict';
  var FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/skany';
  var STRONA = 'https://docgenerator.td-group.pl/skany.html';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pl(iso) { var p = (iso || '').slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : ''; }
  function plt(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  function moze(k) { return !window.PortalUpr || window.PortalUpr.moze(k); }
  var PARTS = { A: 'A — ubieganie się o zatrudnienie, badania wstępne', B: 'B — nawiązanie i przebieg zatrudnienia', C: 'C — ustanie zatrudnienia', D: 'D — kary porządkowe', E: 'E — kontrola trzeźwości', P: 'Dokumenty pracownicze (poza aktami osobowymi)', Z: 'Z — dokumenty zleceniobiorcy' };
  var ST = { nowy: ['czeka na odczyt', 'p-grey'], analiza: ['odczytuję…', 'p-navy'], do_przypisania: ['do przypisania', 'p-amber'], do_podzialu: ['do podziału', 'p-amber'], nieczytelne: ['nieczytelne', 'p-red'],
    do_konwersji: ['zły format', 'p-red'], blad: ['błąd odczytu', 'p-red'], przyjety: ['w aktach', 'p-ok'], odrzucony: ['odrzucony', 'p-grey'], duplikat: ['duplikat', 'p-grey'], podzielony: ['podzielony', 'p-grey'] };
  var KOLEJKA = ['do_przypisania', 'do_podzialu', 'nieczytelne', 'do_konwersji', 'blad'];
  var STAN = { jest: ['jest', 'p-ok'], brak: ['brak', 'p-red'], niewazny: ['nieważny', 'p-red'], konczy_sie: ['kończy się', 'p-amber'] };
  var POLE = { p_badania_do: 'badania lekarskie', p_karta_do: 'karta pobytu', p_zezwolenie_do: 'zezwolenie na pracę', p_paszport_do: 'paszport' };

  var skany = [], nowiKlienci = [], widok = 'kolejka', admin = false, dostep = false, firmy = null, karta = null, kartaBlad = '', edytowany = null, wybrany = null;

  async function call(body) {
    var res, out;
    try { res = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + await window.AktaStrona.token() }, body: JSON.stringify(body) }); out = await res.json(); }
    catch (e) { throw new Error('Brak połączenia z serwerem.'); }
    if (!res.ok || out.error) { var err = new Error(out.error || 'Błąd ' + res.status); err.kod = out.kod; throw err; }
    return out;
  }
  function rysuj() { window.AktaStrona.rysuj(); }
  async function wczytaj() {
    var r = await window.sb.from('akta_skany').select('id,created_at,link_nazwa,firma_hint,notatka,nazwa,rozmiar,mime,status,propozycja,odczyt,decyzja,decyzja_przez,decyzja_at,powod,plik_usuniety_at,rodzic').neq('status', 'wysylanie').order('created_at', { ascending: false }).limit(1000);
    if (r.error) { dostep = false; return; }
    dostep = true; skany = r.data || [];
    try { nowiKlienci = (await call({ action: 'klienci_nowi' })).nowi || []; } catch (e) { nowiKlienci = []; }
  }

  // ---------------- the tabs akta.js asks for ----------------
  function zakladki() {
    var out = [];
    if (dostep) out.push(['skany', 'Skany do przejrzenia', skany.filter(function (s) { return KOLEJKA.indexOf(s.status) !== -1; }).length]);
    out.push(['kompl', 'Kompletność', firmy ? firmy.filter(function (f) { return f.dokumentow; }).length : '']);
    if (admin && window.AktaRaport) out.push(['raport', 'Raport skanowania', '']);
    return out;
  }
  function moja(t) { return t === 'skany' || t === 'kompl' || t === 'raport'; }

  // ---------------- inbox ----------------
  function wiersz(s) {
    var st = ST[s.status] || [s.status, 'p-grey'], p = s.propozycja || {}, o = s.odczyt || {}, otwarty = KOLEJKA.indexOf(s.status) !== -1;
    var odcz = [[o.pracownik && [o.pracownik.imie, o.pracownik.nazwisko].filter(Boolean).join(' '), 'osoba'], [o.pracodawca && o.pracodawca.nazwa, 'pracodawca']].filter(function (x) { return x[0]; }).map(function (x) { return x[1] + ': ' + esc(x[0]); }).join(' · ');
    var prop = otwarty && (p.worker_name || p.firma || p.rodzaj) ? '<div class="prop"><b>Propozycja:</b> ' + [p.worker_name ? esc(p.worker_name) : 'osoba nieustalona', p.firma && esc(p.firma), p.rodzaj && esc(p.rodzaj), p.czesc && 'część ' + esc(p.czesc), p.data_dok && 'z dnia ' + pl(p.data_dok)].filter(Boolean).join(' · ') +
      ((p.spis || []).length > 1 ? '<small>W środku: ' + p.spis.map(function (d) { return 's. ' + esc(d.strony) + ': ' + esc(d.rodzaj) + (d.osoba ? ' (' + esc(d.osoba) + ')' : ''); }).join(' · ') + '</small>' : '') + '</div>' : '';
    var why = otwarty && (p.powody || []).length ? '<ul class="why">' + p.powody.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '';
    if (s.status === 'do_podzialu' && p.podzial && p.podzial.opis) why += '<small>Proponowany podział: ' + esc(p.podzial.opis) + '</small>';
    var nowa = otwarty && p.nowy_pracownik ? '<small>Tej osoby nie ma w Rejestrze: ' + esc([p.nowy_pracownik.imie, p.nowy_pracownik.nazwisko].join(' ')) + ' — ' + esc(p.nowy_pracownik.firma) + '.</small>' : '';
    var a = '';
    if (!s.plik_usuniety_at) a += '<button type="button" class="mini" data-s="podglad">Zobacz</button>';
    if (otwarty) {
      if (p.worker_id && p.czesc && s.status !== 'do_konwersji') a += '<button type="button" class="mini ok" data-s="przyjmij">Przyjmij propozycję</button>';
      if (s.status !== 'do_konwersji') a += '<button type="button" class="mini" data-s="popraw">' + (p.worker_id ? 'Popraw i przyjmij' : 'Przypisz') + '</button>';
      if (p.nowy_pracownik && moze('kadry.dane.edycja')) a += '<button type="button" class="mini" data-s="karta">Utwórz kartę pracownika</button>';
      if (s.mime === 'application/pdf') a += '<button type="button" class="mini" data-s="podziel">Podziel</button>';
      if (s.status !== 'do_konwersji') a += '<button type="button" class="mini" data-s="ponow">Odczytaj ponownie</button>';
      a += '<button type="button" class="mini del" data-s="odrzuc">Odrzuć</button>';
    } else if ((s.status === 'odrzucony' || s.status === 'duplikat') && !s.plik_usuniety_at) a += '<button type="button" class="mini" data-s="przywroc">Przywróć</button>';
    return '<div class="sk" data-sid="' + s.id + '"><div class="top"><div><b>' + esc(s.nazwa) + '</b>' +
      '<small>' + ['wgrano ' + plt(s.created_at), s.link_nazwa && 'skanował(a): ' + esc(s.link_nazwa), s.firma_hint && 'firma wg skanującego: ' + esc(s.firma_hint), Math.max(1, Math.round(s.rozmiar / 1024)) + ' KB'].filter(Boolean).join(' · ') + '</small>' +
      (s.notatka ? '<small>Uwaga skanującego: ' + esc(s.notatka) + '</small>' : '') + (odcz ? '<small>Odczytano — ' + odcz + (o.pewnosc ? ' (pewność: ' + esc(o.pewnosc) + ')' : '') + '</small>' : '') +
      (s.status === 'odrzucony' || s.status === 'duplikat' ? '<small>' + esc(s.powod || '') + (s.decyzja_przez && s.decyzja_przez !== 'auto' ? ' — ' + esc(s.decyzja_przez) : '') + (s.plik_usuniety_at ? ' · plik usunięty ' + pl(s.plik_usuniety_at) : '') + '</small>' : '') +
      (s.status === 'przyjety' ? '<small>' + (s.decyzja === 'auto' ? 'przypisano automatycznie' : 'przypisał(a) ' + esc(s.decyzja_przez)) + ' ' + plt(s.decyzja_at) + (p.worker_name ? ' · ' + esc(p.worker_name) : '') + (p.firma ? ' · ' + esc(p.firma) : '') + '</small>' : '') +
      (s.status === 'przyjety' && (p.rejestr || []).length ? '<small>Wpisano do Rejestru: ' + p.rejestr.map(function (r) { return esc(POLE[r.pole] || r.pole) + ' do ' + pl(r.data) + (r.bylo ? ' (było ' + (pl(r.bylo) || esc(r.bylo)) + ')' : ''); }).join(' · ') + '</small>' : '') +
      (s.status === 'podzielony' ? '<small>' + (s.decyzja === 'auto' ? 'podzielono automatycznie' : 'podzielił(a) ' + esc(s.decyzja_przez)) + ' ' + plt(s.decyzja_at) + '</small>' : '') +
      nowa + '</div><span class="pill ' + st[1] + '">' + st[0] + '</span></div>' + prop + why + (a ? '<div class="acts">' + a + '</div>' : '') + '</div>';
  }
  function rysujSkany(el) {
    var grupy = { kolejka: KOLEJKA, wtoku: ['nowy', 'analiza'], przyjete: ['przyjety'], zamkniete: ['odrzucony', 'duplikat', 'podzielony'] };
    var n = function (g) { return skany.filter(function (s) { return grupy[g].indexOf(s.status) !== -1; }).length; };
    var l = skany.filter(function (s) { return grupy[widok].indexOf(s.status) !== -1; });
    var dou = nowiKlienci.filter(function (k) { return k.do_ustalenia; });
    var nowi = dou.length ? '<div class="box"><h2>Nowi klienci ze skanów — do uzupełnienia</h2><p class="hint">Pracodawcy z dokumentów, których nie było w Bazie klientów — dodani automatycznie z rejestru. Wpisz w Bazie klientów opiekuna, kadrową i status obsługi; do tego czasu zakres obsługi jest „do ustalenia”.</p>' +
      dou.map(function (k) {
        return '<div class="q"><span><b>' + esc(k.nazwa) + '</b> · NIP ' + esc(k.nip) + ' · dodano ' + pl(k.dodano) + (k.rejestr ? ' · dane: ' + esc(k.rejestr.toUpperCase()) : '') + '</span><span class="acts"><a class="mini" href="klienci.html">Baza klientów</a>' +
          (admin ? '<button type="button" class="mini" data-kust="' + esc(k.nip) + '">Oznacz jako ustalone</button>' : '') + '</span></div>';
      }).join('') + '</div>' : '';
    el.innerHTML = nowi + '<div class="tabs" style="margin-bottom:10px">' + [['kolejka', 'Do przejrzenia'], ['wtoku', 'Czekają na odczyt'], ['przyjete', 'Przyjęte do akt'], ['zamkniete', 'Odrzucone i duplikaty']].map(function (t) {
      return '<button type="button" data-sw="' + t[0] + '" class="' + (widok === t[0] ? 'on' : '') + '">' + t[1] + '<b>' + n(t[0]) + '</b></button>'; }).join('') + '<button type="button" data-sw="odswiez">Odśwież</button></div>' +
      (l.length ? '<div class="box">' + l.slice(0, 200).map(wiersz).join('') + '</div>' : '<div class="empty">' + (widok === 'kolejka' ? 'Nic nie czeka na przejrzenie.' : 'Brak pozycji.') + '</div>');
  }

  // ---------------- completeness ----------------
  function rysujKompl(el) {
    if (karta) return rysujKarte(el);
    if (!firmy) { el.innerHTML = '<div class="empty">' + (kartaBlad ? esc(kartaBlad) : 'Ładowanie…') + '</div>'; if (!kartaBlad) wczytajFirmy(); return; }
    var z = firmy.filter(function (f) { return f.dokumentow; }), bez = firmy.length - z.length;
    el.innerHTML = '<div class="box"><h2>Kompletność akt według firm</h2><p class="hint">Firmy, które mają w portalu choć jeden dokument w aktach. Liczone są dokumenty wymagane przepisami — podstawy prawne są w Bazie wiedzy (dział „Akta osobowe”). Skan w portalu jest kopią roboczą: akta papierowe pozostają oryginałem.</p>' +
      (z.length ? z.map(function (f) {
        return '<div class="kf" data-nip="' + esc(f.nip) + '"><div><b>' + esc(f.firma) + '</b> <small>NIP ' + esc(f.nip) + ' · ' + f.osob + ' os. · ' + f.dokumentow + ' dok.</small></div><span>' +
          (f.brakow ? '<span class="pill p-red">braki: ' + f.brakow + '</span> ' : '<span class="pill p-ok">komplet</span> ') + (f.niewaznych ? '<span class="pill p-amber">terminy: ' + f.niewaznych + '</span> ' : '') + (f.osob_bez_skanow ? '<span class="pill p-grey">bez skanów: ' + f.osob_bez_skanow + ' os.</span>' : '') + ' ›</span></div>';
      }).join('') : '<div class="empty">Żadna firma nie ma jeszcze dokumentów w aktach.</div>') +
      (bez ? '<p class="hint" style="margin:10px 0 0">Firm bez żadnego skanu w aktach: ' + bez + ' — nie są tu pokazywane.</p>' : '') + '</div>';
  }
  async function wczytajFirmy() {
    try { firmy = (await call({ action: 'kompletnosc' })).firmy; kartaBlad = ''; } catch (e) { kartaBlad = e.message; }
    rysuj();
  }
  function pozycja(o, x) {
    var st = STAN[x.stan], lvl = x.poziom === 'wymagany' ? '' : x.poziom === 'warunkowy' ? ' <small style="display:inline">(jeśli dotyczy)</small>' : ' <small style="display:inline">(zalecane)</small>';
    var pill = x.poziom !== 'wymagany' && x.stan === 'brak' ? '<span class="pill p-grey">brak</span>' : '<span class="pill ' + st[1] + '">' + st[0] + '</span>';
    return '<div class="kp"><span class="n">' + esc(x.nazwa) + lvl + (x.czesc ? ' <small style="display:inline">· część ' + esc(x.czesc) + '</small>' : '') +
      (x.wazny_do ? '<small>ważny do ' + pl(x.wazny_do) + (x.w_rejestrze && x.w_rejestrze !== x.wazny_do ? ' (w Rejestrze: ' + pl(x.w_rejestrze) + ')' : '') + '</small>' : '') + (x.uwaga ? '<small>' + esc(x.uwaga) + '</small>' : '') + '</span>' +
      (x.rozni_sie && x.pole && moze('kadry.dane.edycja') ? '<button type="button" class="mini" data-rej="' + esc(o.id) + '" data-pole="' + esc(x.pole) + '" data-data="' + esc(x.ze_skanu) + '" data-bylo="' + esc(x.w_rejestrze || '') + '">Wpisz ' + pl(x.ze_skanu) + ' do Rejestru</button>' : '') + pill + '</div>';
  }
  function rysujKarte(el) {
    var braki = karta.osoby.reduce(function (s, o) { return s + (o.dokumentow ? o.brakow : 0); }, 0);
    el.innerHTML = '<div class="box"><div class="acts" style="justify-content:space-between;margin-bottom:8px"><button type="button" class="mini" data-k="wroc">← Wszystkie firmy</button><span class="acts"><button type="button" class="mini" data-k="csv">Braki w aktach — CSV</button><button type="button" class="mini" data-k="druk">Drukuj</button></span></div>' +
      '<h2>' + esc(karta.firma) + '</h2><p class="hint">NIP ' + esc(karta.nip) + ' · stan na ' + pl(karta.dzis) + ' · brakujących wymaganych dokumentów: ' + braki + '</p>' +
      karta.osoby.map(function (o) {
        return '<div class="kw"><b>' + esc(o.osoba) + '</b><small>' + [o.umowa === 'praca' ? 'umowa o pracę' : o.umowa === 'zlecenie' ? 'umowa zlecenie' : 'rodzaj umowy nieznany', o.cudzoziemiec && 'cudzoziemiec', o.status === 'archiwum' && 'archiwum', o.ustalo && o.status !== 'archiwum' && 'umowa zakończona', o.dokumentow + ' dok.'].filter(Boolean).join(' · ') + '</small>' +
          (!o.dokumentow ? '<div class="kp"><span class="n">Brak jakichkolwiek skanów akt tej osoby.</span><span class="pill p-grey">bez skanów</span></div>' : o.pozycje.map(function (x) { return pozycja(o, x); }).join('')) +
          o.uwagi.map(function (u) { return '<small style="display:block;margin:4px 0 0;color:#92400e">' + esc(u) + '</small>'; }).join('') + '</div>';
      }).join('') + '</div>';
  }
  function wierszeBrakow() {
    var out = [];
    karta.osoby.forEach(function (o) {
      if (!o.dokumentow) { if (o.status !== 'archiwum') out.push([o.osoba, 'cała teczka', '', 'brak skanów', '', 'wymagany']); return; }
      o.pozycje.forEach(function (x) { if (x.stan !== 'jest') out.push([o.osoba, x.nazwa, x.czesc || '', STAN[x.stan][0], x.wazny_do ? pl(x.wazny_do) : '', x.poziom === 'wymagany' ? 'wymagany' : x.poziom === 'warunkowy' ? 'jeśli dotyczy' : 'zalecany']); });
    });
    return out;
  }
  function csv() {
    var q = function (v) { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
    var txt = [['Pracownik', 'Dokument', 'Część akt', 'Stan', 'Ważny do', 'Poziom']].concat(wierszeBrakow()).map(function (r) { return r.map(q).join(';'); }).join('\r\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + txt], { type: 'text/csv;charset=utf-8' }));
    a.download = 'braki-w-aktach-' + karta.nip + '-' + karta.dzis + '.csv';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }
  function druk() {
    var w = wierszeBrakow();
    $('druk').innerHTML = '<h1>Braki w aktach osobowych — ' + esc(karta.firma) + '</h1><div>NIP ' + esc(karta.nip) + ' · stan na ' + pl(karta.dzis) + ' · osób: ' + karta.osoby.length + '</div>' +
      (w.length ? '<table><tr><th>Pracownik</th><th>Dokument</th><th>Część</th><th>Stan</th><th>Ważny do</th><th>Poziom</th></tr>' + w.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</table>' : '<p>Brak braków — akta kompletne.</p>');
    document.body.classList.add('druk'); window.print();
    setTimeout(function () { document.body.classList.remove('druk'); }, 500);
  }

  // ---------------- manual assignment of a scan ----------------
  function modal() {
    var m = $('skEdit');
    if (m) return m;
    m = document.createElement('div'); m.className = 'modal'; m.id = 'skEdit'; m.hidden = true;
    m.innerHTML = '<div class="sheet"><h3>Przypisz skan</h3><div class="hint" id="skeFile"></div><div class="hint" id="skeAi"></div>' +
      '<label for="skeQ">Pracownik</label><input type="search" id="skeQ" placeholder="Wpisz nazwisko albo firmę…" /><div class="cands" id="skeCands"></div>' +
      '<div class="two"><div><label for="skePart">Część akt</label><select id="skePart"></select></div><div><label for="skeDate">Data dokumentu</label><input type="date" id="skeDate" /></div></div>' +
      '<label for="skeKind">Rodzaj dokumentu</label><input type="text" id="skeKind" maxlength="200" /><div class="hint" id="skeMsg" style="color:#b91c1c;margin-top:8px"></div>' +
      '<div class="row"><button type="button" id="skeCancel">Anuluj</button><button type="button" class="go" id="skeSave">Zapisz i przyjmij do akt</button></div></div>';
    document.body.appendChild(m);
    m.addEventListener('click', function (e) { if (e.target === m) m.hidden = true; });
    $('skeCancel').addEventListener('click', function () { m.hidden = true; });
    $('skeQ').addEventListener('input', function () { wybrany = null; kandydaci(); });
    $('skeCands').addEventListener('click', function (e) { var b = e.target.closest('[data-w]'); if (!b) return; wybrany = window.AktaStrona.pracownicy().filter(function (w) { return w.id === b.getAttribute('data-w'); })[0]; $('skeQ').value = wybrany.worker_name; kandydaci(); });
    $('skeSave').addEventListener('click', async function () {
      if (!wybrany) { $('skeMsg').textContent = 'Wybierz pracownika z listy.'; return; }
      this.disabled = true;
      try { await call({ action: 'przyjmij', id: edytowany.id, worker_id: wybrany.id, czesc: $('skePart').value, rodzaj: $('skeKind').value.trim(), data_dok: $('skeDate').value || null }); m.hidden = true; await poDecyzji(true); }
      catch (e) { $('skeMsg').textContent = e.message; }
      this.disabled = false;
    });
    return m;
  }
  function kandydaci() {
    var term = $('skeQ').value.toLowerCase().trim(), ai = (((edytowany.propozycja || {}).kandydaci) || []).map(function (c) { return c.id; });
    var list = window.AktaStrona.pracownicy().filter(function (w) { return !term ? ai.indexOf(w.id) !== -1 : (w.worker_name + ' ' + w.firma).toLowerCase().indexOf(term) !== -1; })
      .sort(function (a, b) { return (ai.indexOf(b.id) !== -1) - (ai.indexOf(a.id) !== -1) || a.worker_name.localeCompare(b.worker_name, 'pl'); }).slice(0, 40);
    $('skeCands').innerHTML = list.length ? list.map(function (w) {
      return '<button type="button" class="cand' + (wybrany && wybrany.id === w.id ? ' on' : '') + '" data-w="' + w.id + '"><b>' + esc(w.worker_name) + '</b> <small>' + esc(w.firma) + (w.status === 'archiwum' ? ' · archiwum' : '') + (ai.indexOf(w.id) !== -1 ? ' · podpowiedź' : '') + '</small></button>';
    }).join('') : '<div class="empty" style="padding:14px">' + (term ? 'Brak takiej osoby w rejestrze.' : 'Wpisz nazwisko, aby wyszukać pracownika.') + '</div>';
  }
  function otworz(s) {
    var m = modal(), p = s.propozycja || {};
    edytowany = s; wybrany = p.worker_id ? window.AktaStrona.pracownicy().filter(function (w) { return w.id === p.worker_id; })[0] || null : null;
    $('skeFile').textContent = 'Plik: ' + s.nazwa;
    $('skeAi').textContent = (p.powody || []).join(' ');
    $('skeQ').value = wybrany ? wybrany.worker_name : '';
    $('skePart').innerHTML = Object.keys(PARTS).map(function (k) { return '<option value="' + k + '"' + ((p.czesc || 'B') === k ? ' selected' : '') + '>' + PARTS[k] + '</option>'; }).join('');
    $('skeDate').value = p.data_dok || ''; $('skeKind').value = p.rodzaj || ''; $('skeMsg').textContent = '';
    kandydaci(); m.hidden = false;
  }
  async function poDecyzji(doAkt) {
    await wczytaj(); firmy = null; karta = null;
    if (doAkt) await window.AktaStrona.odswiez(); else rysuj();
    stan();
  }
  // HR confirmed: the person read from the scan becomes a worker of that firm in the Rejestr (as the import does)
  async function utworzKarte(s) {
    var n = s.propozycja.nowy_pracownik, nazwa = (n.imie + ' ' + n.nazwisko).trim();
    if (!confirm('Dodać do Rejestru pracownika „' + nazwa + '” w firmie „' + n.firma + '”?\nKarta powstanie ze statusem „zatrudniony”; pozostałe dane uzupełnisz w Rejestrze.')) return;
    var payload = { z_nazwa: n.firma, z_nip: n.nip, p_imiona: n.imie, p_nazwisko: n.nazwisko, m_same: true, _import: 'skan ' + new Date().toISOString().slice(0, 10) };
    if (n.pesel) payload.p_pesel = n.pesel;
    if (n.data_urodzenia) payload.p_dataur = n.data_urodzenia;
    var ins = await window.sb.from('zatrudnienie_zgloszenia').insert({ status: 'zatrudniony', worker_name: nazwa, payload: payload, doc_paths: [] }).select('id').single();
    if (ins.error) return alert('Nie udało się dodać pracownika: ' + ins.error.message);
    window.AktaStrona.dodajPracownika({ id: ins.data.id, worker_name: nazwa, status: 'zatrudniony', nip: n.nip, firma: n.firma });
    call({ action: 'zdarzenie', typ: 'karta_pracownika', id: s.id }).catch(function () { /* the count in the report only */ });
    s.propozycja.worker_id = ins.data.id; s.propozycja.kandydaci = [{ id: ins.data.id }].concat(s.propozycja.kandydaci || []);
    otworz(s);
  }

  document.addEventListener('click', async function (e) {
    var sw = e.target.closest('[data-sw]');
    if (sw) { var v = sw.getAttribute('data-sw'); if (v === 'odswiez') { await wczytaj(); stan(); } else widok = v; return rysuj(); }
    var ku = e.target.closest('[data-kust]');
    if (ku) {
      if (!confirm('Oznaczyć klienta jako ustalonego? Jeśli nie wpisano opiekuna ani kadrowej, Baza klientów pokaże, że biuro go nie obsługuje.')) return;
      try { await call({ action: 'klient_ustalony', nip: ku.getAttribute('data-kust') }); await wczytaj(); } catch (er) { alert(er.message); }
      return rysuj();
    }
    var kf = e.target.closest('.kf[data-nip]');
    if (kf) { try { karta = await call({ action: 'kompletnosc', nip: kf.getAttribute('data-nip') }); } catch (er) { alert(er.message); } return rysuj(); }
    var k = e.target.closest('[data-k]');
    if (k) { var kk = k.getAttribute('data-k'); if (kk === 'wroc') { karta = null; rysuj(); } else if (kk === 'csv') csv(); else druk(); return; }
    var rej = e.target.closest('[data-rej]');
    if (rej) {
      var pole = rej.getAttribute('data-pole'), data = rej.getAttribute('data-data');
      if (!/^p_[a-z_]+_do$/.test(pole) || !/^\d{4}-\d{2}-\d{2}$/.test(data) || !confirm('Wpisać do Rejestru datę ważności ' + pl(data) + ' (ze skanu)?')) return;
      // only this field, and only over the value the card showed (zatrudnienie-zapis.js): a date written meanwhile
      // by someone else or by the scans is not overwritten without asking
      var zm = {}, ocz = {}, et = {}; zm[pole] = data; ocz[pole] = rej.getAttribute('data-bylo') || null; et[pole] = (POLE[pole] || pole) + ' do';
      try { await window.ZatrudnienieZapis.zapisz(window.sb, rej.getAttribute('data-rej'), zm, ocz, { etykiety: et }); }
      catch (er) {
        alert(er.message);
        try { karta = await call({ action: 'kompletnosc', nip: karta.nip }); } catch (e2) { /* the old card stays */ }
        return rysuj();
      }
      call({ action: 'zdarzenie', typ: 'data_do_rejestru' }).catch(function () { /* the count in the report only */ });
      try { karta = await call({ action: 'kompletnosc', nip: karta.nip }); } catch (er) { /* the old card stays */ }
      return rysuj();
    }
    var b = e.target.closest('[data-s]'); if (!b) return;
    var row = b.closest('[data-sid]'), s = skany.filter(function (x) { return x.id === row.getAttribute('data-sid'); })[0], a = b.getAttribute('data-s');
    if (!s) return;
    try {
      if (a === 'podglad') {
        var okno = window.open('', '_blank'); // opened before the request, or the browser blocks it
        try { var pg = await call({ action: 'podglad', id: s.id }); if (okno) { okno.opener = null; okno.location = pg.url; } }
        catch (er) { if (okno) okno.close(); throw er; }
        return;
      }
      if (a === 'popraw') return otworz(s);
      if (a === 'karta') return utworzKarte(s);
      b.disabled = true;
      if (a === 'przyjmij') {
        var p = s.propozycja;
        await call({ action: 'przyjmij', id: s.id, worker_id: p.worker_id, czesc: p.czesc, rodzaj: p.rodzaj, data_dok: p.data_dok }); return await poDecyzji(true);
      }
      if (a === 'odrzuc') { var powod = prompt('Powód odrzucenia (np. duplikat, zły dokument, nieczytelny — do ponownego zeskanowania):'); if (powod == null) { b.disabled = false; return; } await call({ action: 'odrzuc', id: s.id, powod: powod }); }
      else if (a === 'podziel') {
        var pp = s.propozycja || {}, pz = pp.podzial || {};
        var z = prompt('Podaj zakresy stron kolejnych dokumentów, np. 1-2, 3, 4-6. Każda część zostanie odczytana osobno.' + (pz.opis ? '\nPropozycja z odczytu: ' + pz.opis : ''), pz.zakresy || (pp.spis || []).map(function (d) { return d.strony; }).join(', '));
        if (z == null) { b.disabled = false; return; }
        await call({ action: 'podziel', id: s.id, zakresy: z });
      }
      else await call({ action: a, id: s.id });
      await poDecyzji(false);
    } catch (er) { b.disabled = false; alert(er.message); }
  });

  // ---------------- the box above the tabs: state, links, settings ----------------
  async function stan() {
    if (!dostep) return;
    try {
      var s = await call({ action: 'stan' }), l = s.licznik || {}, n = function (k) { return l[k] || 0; };
      var byl = admin;
      admin = s.admin === true;
      if (admin && !byl) rysuj(); // the report's tab appears
      var czeka = KOLEJKA.reduce(function (x, k) { return x + n(k); }, 0);
      $('skSum').innerHTML = [['p-amber', 'do przejrzenia: ' + czeka], ['p-navy', 'czekają na odczyt: ' + (n('nowy') + n('analiza'))], ['p-ok', 'przyjęte do akt: ' + n('przyjety')], ['p-grey', 'odrzucone / duplikaty: ' + (n('odrzucony') + n('duplikat'))], ['p-grey', 'wgrane w 7 dni: ' + (s.w_tygodniu || 0)]]
        .map(function (x) { return '<span class="pill ' + x[0] + '">' + x[1] + '</span>'; }).join('');
      $('skBox').hidden = false;
      if (admin && $('skAdmin').hidden) { $('skAdmin').hidden = false; linki(); ustaw(); }
    } catch (e) { /* the page works without the box */ }
  }
  async function linki() {
    try {
      var l = (await call({ action: 'linki' })).linki, SL = { ok: ['aktywny', 'p-ok'], wygasl: ['wygasł', 'p-grey'], uniewazniony: ['wyłączony', 'p-grey'] };
      $('skLinki').innerHTML = l.length ? l.map(function (x) {
        var st = SL[x.stan] || [x.stan, 'p-grey'];
        return '<div class="q" data-lid="' + x.id + '" data-ln="' + esc(x.nazwa) + '"><span><b>' + esc(x.nazwa) + '</b> · ważny do ' + pl(x.expires_at) + ' · plików: ' + x.n_plikow + (x.last_used_at ? ' · ostatnio ' + plt(x.last_used_at) : ' · nieużyty') + '</span>' +
          '<span class="acts"><span class="pill ' + st[1] + '">' + st[0] + '</span>' + (x.stan === 'ok' ? '<button type="button" class="mini" data-l="nowy">Wydaj nowy</button><button type="button" class="mini del" data-l="wylacz">Wyłącz</button>' : '') + '</span></div>';
      }).join('') : '';
    } catch (e) { $('skLinkMsg').textContent = e.message; }
  }
  async function nowyLink(nazwa, dni, zastap) {
    $('skLinkMsg').textContent = '';
    try {
      var r = await call({ action: 'link_nowy', nazwa: nazwa, dni: dni, zastap: zastap || undefined });
      $('skUrl').value = STRONA + '#t=' + r.token; $('skNowyLink').hidden = false;
      $('skLinkMsg').textContent = 'Link utworzony — skopiuj go teraz i przekaż tej osobie. Po odświeżeniu strony adresu nie da się już odczytać (można wydać nowy).';
      $('skNazwa').value = ''; linki();
    } catch (e) { $('skLinkMsg').textContent = e.message; }
  }
  var POLA = [['odbior', 'Przyjmowanie i odczyt skanów', 's'], ['auto', 'Automatyczne przypisywanie pewnych', 's'], ['podzial_auto', 'Automatyczny podział PDF kilku osób', 's'], ['podzial_dok', 'Teczka → osobny plik na każdy dokument', 's'], ['daty_auto', 'Daty ważności ze skanów → Rejestr', 's'], ['zadania', 'Codzienne zadania o brakach', 's'], ['ai_dzien', 'Odczytów AI dziennie (limit kosztu)', 'n'], ['na_przebieg', 'Odczytów na jeden przebieg (co 5 min)', 'n'], ['link_dzien', 'Plików dziennie na link', 'n'], ['retencja_dni', 'Dni przechowywania odrzuconych', 'n'],
    ['budzet_usd_dzien', 'Budżet odczytów AI dziennie, USD (0 = bez)', 'd'], ['kurs_usd_pln', 'Kurs USD → zł w raporcie', 'd'], ['klienci_auto', 'Nowi pracodawcy ze skanów → Baza klientów', 's'], ['klienci_dzien', 'Nowych klientów ze skanów dziennie', 'n']];
  async function ustaw(zapisz) {
    try {
      var r = await call({ action: 'ustawienia', zapisz: zapisz }), u = r.ustawienia;
      $('skUst').innerHTML = POLA.map(function (p) {
        return '<div><label for="sku_' + p[0] + '">' + p[1] + '</label>' + (p[2] === 's' ? '<select id="sku_' + p[0] + '"><option value="on"' + (u[p[0]] === 'on' ? ' selected' : '') + '>włączone</option><option value="off"' + (u[p[0]] === 'off' ? ' selected' : '') + '>wyłączone</option></select>'
          : '<input type="text" inputmode="' + (p[2] === 'd' ? 'decimal' : 'numeric') + '" id="sku_' + p[0] + '" value="' + esc(u[p[0]]) + '" maxlength="' + (p[2] === 'd' ? 8 : 5) + '" />') + '</div>';
      }).join('') + '<div class="acts"><button type="button" class="mini ok" id="skuZapisz">Zapisz ustawienia</button><button type="button" class="mini" id="skuPodglad">Podgląd zadań o brakach</button><button type="button" class="mini" id="skuDaty">Zaległe daty ze skanów → Rejestr</button><button type="button" class="mini" id="skuRozdziel">Podziel zapisane teczki na dokumenty</button></div>';
      $('skUstMsg').textContent = (zapisz ? 'Zapisano. ' : '') + 'Dziś wykonano odczytów AI: ' + r.odczytow_dzis + ' z ' + u.ai_dzien + (r.usd_dzis != null ? ', koszt $' + String(r.usd_dzis).replace('.', ',') + (u.budzet_usd_dzien ? ' z budżetu $' + String(u.budzet_usd_dzien).replace('.', ',') : '') : '') + '.';
    } catch (e) { $('skUstMsg').textContent = e.message; }
  }
  document.addEventListener('click', async function (e) {
    var t = e.target;
    if (t.id === 'skNowy') { t.disabled = true; await nowyLink($('skNazwa').value, $('skDni').value); t.disabled = false; return; }
    if (t.id === 'skKopiuj') { $('skUrl').select(); try { await navigator.clipboard.writeText($('skUrl').value); t.textContent = 'Skopiowano'; } catch (er) { document.execCommand('copy'); } return; }
    if (t.id === 'skuZapisz') { var z = {}; POLA.forEach(function (p) { var v = $('sku_' + p[0]).value; z[p[0]] = p[2] === 's' || p[2] === 'd' ? v.trim() : Number(v); }); return ustaw(z); }
    if (t.id === 'skuRozdziel') {
      // files filed before the split: first how many, then the split (no new reading, safe to run again)
      t.disabled = true;
      try {
        var r0 = await call({ action: 'rozdziel_zalegle', dry: true }), pom = Object.keys(r0.pominiete || {}).map(function (k) { return k + ': ' + r0.pominiete[k]; }).join('; ');
        if (!r0.podzielonych) $('skUstMsg').textContent = 'Nie ma teczek do podzielenia' + (pom ? ' (pominięte — ' + pom + ')' : '') + '.';
        else if (confirm('Podzielić zapisane teczki na osobne dokumenty?\nTeczek: ' + r0.podzielonych + ', dokumentów: ' + r0.czesci + (pom ? '\nPominięte (zostaną jednym plikiem): ' + pom : '') + '.\nDokumenty trafią do części akt według § 3 rozporządzenia, bez ponownego odczytu; oryginalny plik zostaje jako źródło.')) {
          var r1 = await call({ action: 'rozdziel_zalegle' });
          $('skUstMsg').textContent = 'Podzielono teczek: ' + r1.podzielonych + ', dokumentów: ' + r1.czesci + (r1.bledow ? ', błędów: ' + r1.bledow : '') + (r1.pozostalo ? ' — zostało ' + r1.pozostalo + ', kliknij jeszcze raz.' : '.');
          if (window.AktaStrona && window.AktaStrona.odswiez) window.AktaStrona.odswiez();
        }
      } catch (er) { $('skUstMsg').textContent = er.message; }
      t.disabled = false; return;
    }
    if (t.id === 'skuDaty') {
      // once, for scans filed before the automatic dates: first how many, then the writes (later dates only)
      t.disabled = true;
      try {
        var d = await call({ action: 'daty_zalegle', dry: true }), opis = Object.keys(d.pola).map(function (k) { return (POLE[k] || k) + ': ' + d.pola[k]; }).join(', ');
        if (!d.zmian) $('skUstMsg').textContent = 'Brak zaległych dat — Rejestr zgadza się ze skanami (albo odczyty były niepewne).';
        else if (confirm('Wpisać do Rejestru późniejsze daty ważności z przyjętych skanów?\nOsób: ' + d.osob + ', pól: ' + d.zmian + ' (' + opis + ').\nWcześniejsze daty w Rejestrze nie są zmieniane; każda zmiana jest zapisana w dzienniku skanów.')) {
          var w = await call({ action: 'daty_zalegle' });
          $('skUstMsg').textContent = 'Wpisano do Rejestru dat: ' + w.zapisano + (w.zapisano < w.zmian ? ' (pozostałe zmieniły się w międzyczasie — sprawdź w karcie kompletności)' : '') + '.';
        }
      } catch (er) { $('skUstMsg').textContent = er.message; }
      t.disabled = false; return;
    }
    if (t.id === 'skuPodglad') {
      t.disabled = true;
      try {
        var r = await call({ action: 'zadania_podglad' });
        $('skZadania').innerHTML = '<p class="hint" style="margin:10px 0 4px">Podgląd — nic nie zostało utworzone ani wysłane. Zadań: ' + r.zadania.length + (r.bez_osoby ? ' · firm bez osoby z kadr: ' + r.bez_osoby : '') + '.</p>' +
          r.zadania.slice(0, 30).map(function (x) { return '<div class="sk"><b>' + esc(x.tytul) + '</b><small>dla: ' + esc(x.assignee) + ' · termin ' + pl(x.termin) + '</small><div class="prop" style="white-space:pre-line">' + esc(x.opis) + '</div></div>'; }).join('');
      } catch (er) { $('skZadania').innerHTML = '<p class="hint">' + esc(er.message) + '</p>'; }
      t.disabled = false; return;
    }
    var l = t.closest('[data-l]'); if (!l) return;
    var wiersz = l.closest('[data-lid]'), id = wiersz.getAttribute('data-lid'), nazwa = wiersz.getAttribute('data-ln');
    if (l.getAttribute('data-l') === 'wylacz') {
      if (!confirm('Wyłączyć link osoby „' + nazwa + '”? Przestanie działać od razu.')) return;
      try { await call({ action: 'link_uniewaznij', id: id }); } catch (er) { alert(er.message); }
      linki();
    } else if (confirm('Wydać nowy link dla „' + nazwa + '”? Dotychczasowy przestanie działać.')) nowyLink(nazwa, 30, id);
  });

  window.AktaSkany = {
    zakladki: zakladki, moja: moja,
    // what the page needs for its tabs: may this account see the inbox, is it an administrator
    info: function () { return { dostep: dostep, admin: admin }; },
    rysuj: function (t, el) { if (t === 'skany') rysujSkany(el); else if (t === 'raport') { if (window.AktaRaport) window.AktaRaport.rysuj(el); } else rysujKompl(el); },
    start: async function () {
      if (!moze('kadry.akta.skany')) { rysuj(); return; }
      await wczytaj(); rysuj(); stan();
      // something waits for a person: that is where the page opens
      if (dostep && skany.some(function (s) { return KOLEJKA.indexOf(s.status) !== -1; })) window.AktaStrona.zakladka('sprawdzenie', true);
    },
  };
})();
