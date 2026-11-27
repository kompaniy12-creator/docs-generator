/* Akta osobowe — "Raport skanowania" (administrator only): who scanned what and how much, what the readings by AI cost,
   what HR did with the scans and how fast, per firm; clients added automatically from scans.
   Numbers only, from the function `skany` (action `raport`): no worker names, no PESEL, no file names.
   akta-skany.js shows the tab and hands it an element; every table can be saved as CSV. */
(function () {
  'use strict';
  var FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/skany';
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pl(iso) { var p = (iso || '').slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : ''; }
  function plt(iso) { var d = new Date(iso); return iso && !isNaN(d) ? d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''; }
  function liczba(n, m) { return n == null ? '—' : Number(n).toLocaleString('pl-PL', { minimumFractionDigits: m || 0, maximumFractionDigits: m || 0 }); }
  function usd(n) { return n == null ? '—' : '$' + Number(n).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(n) < 1 ? 4 : 2 }); }
  function zl(n) { return n == null ? '—' : Number(n).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' zł'; }
  function dzis() { return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(new Date()); }
  function minus(d, n) { var t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() - n); return t.toISOString().slice(0, 10); }

  var stan = { od: minus(dzis(), 29), do: dzis(), link: '', nip: '' }, dane = null, blad = '', laduje = false, el = null, tabele = {};

  async function wczytaj() {
    laduje = true; blad = ''; narysuj();
    try {
      var res = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + await window.AktaStrona.token() },
        body: JSON.stringify({ action: 'raport', od: stan.od, do: stan.do, link: stan.link || undefined, nip: stan.nip || undefined }) });
      var out = await res.json();
      if (!res.ok || out.error) throw new Error(out.error || 'Błąd ' + res.status);
      dane = out; stan.od = out.okres.od; stan.do = out.okres.do;
    } catch (e) { blad = e.message === 'Failed to fetch' ? 'Brak połączenia z serwerem.' : e.message; }
    laduje = false; narysuj();
  }

  // one table: [key, label, format?]; the rows are kept for the CSV
  function tabela(id, tytul, opis, kol, wiersze, pusto) {
    tabele[id] = { tytul: tytul, kol: kol, wiersze: wiersze };
    return '<div class="box rap"><div class="acts" style="justify-content:space-between;align-items:baseline"><h2>' + esc(tytul) + '</h2>' +
      (wiersze.length ? '<button type="button" class="mini" data-rcsv="' + id + '">CSV</button>' : '') + '</div>' + (opis ? '<p class="hint">' + opis + '</p>' : '') +
      (wiersze.length ? '<div class="tablewrap"><table><thead><tr>' + kol.map(function (k) { return '<th>' + esc(k[1]) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        wiersze.map(function (w) { return '<tr>' + kol.map(function (k) { return '<td>' + (k[2] ? k[2](w[k[0]], w) : esc(w[k[0]])) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>'
        : '<div class="empty">' + (pusto || 'Brak danych w tym okresie.') + '</div>') + '</div>';
  }
  function csv(id) {
    var t = tabele[id]; if (!t) return;
    var q = function (v) { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
    var tekst = function (v) { return v == null ? '' : typeof v === 'object' ? Object.keys(v).map(function (k) { return k + ': ' + v[k]; }).join(', ') : typeof v === 'number' ? String(v).replace('.', ',') : v; };
    var txt = [t.kol.map(function (k) { return k[1]; })].concat(t.wiersze.map(function (w) { return t.kol.map(function (k) { return tekst(w[k[0]]); }); })).map(function (r) { return r.map(q).join(';'); }).join('\r\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + txt], { type: 'text/csv;charset=utf-8' }));
    a.download = 'raport-skanowania-' + id + '-' + stan.od + '_' + stan.do + '.csv';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }

  var n0 = function (v) { return liczba(v); }, h1 = function (v) { return v == null ? '—' : liczba(v, 1) + ' h'; };
  var proc = function (v) { return v == null ? '—' : liczba(v, 1) + '%'; }, dt = function (v) { return v ? plt(v) : '—'; };
  var slownik = function (v) { var k = Object.keys(v || {}); return k.length ? k.map(function (x) { return esc(x) + ': ' + v[x]; }).join('<br>') : '—'; };
  var WYN = { w_aktach_auto: 'w aktach (auto)', w_aktach_kadry: 'w aktach (kadry)', czeka_na_odczyt: 'czeka na odczyt', do_przypisania: 'do przypisania', do_podzialu: 'do podziału', nieczytelne: 'nieczytelne', zly_format: 'zły format', blad_odczytu: 'błąd odczytu', odrzucone_przez_kadry: 'odrzucone przez kadry', duplikat: 'duplikat', podzielone: 'podzielone' };
  var ODM = { rodzaj: 'zły rodzaj pliku', rozmiar: 'za duży', sha256: 'uszkodzony', limit: 'limit dzienny', nazwa: 'bez nazwy', pusty: 'pusty' };
  function godziny(g) {
    var max = Math.max.apply(null, g.concat([1]));
    return '<div class="rgodz" title="Pliki według godziny wgrania (0–23)">' + g.map(function (n, i) { return '<span style="height:' + Math.round(4 + 26 * n / max) + 'px" title="' + i + ':00 — ' + n + '"' + (n ? '' : ' class="z"') + '></span>'; }).join('') + '</div>';
  }

  function narysuj() {
    if (!el) return;
    var opcje = function (l, v, wsz) { return '<option value="">' + wsz + '</option>' + l.map(function (x) { return '<option value="' + esc(x[0]) + '"' + (x[0] === v ? ' selected' : '') + '>' + esc(x[1]) + '</option>'; }).join(''); };
    var w = dane && dane.wybor ? dane.wybor : { linki: [], firmy: [] };
    var h = '<div class="box"><h2>Raport skanowania</h2><p class="hint">Kto skanował, ile i jak, ile kosztowały odczyty AI, co z tym zrobiły kadry i jak szybko. Same liczby — bez nazwisk pracowników i nazw plików; raport można pokazać bez ograniczeń. Dni i godziny według czasu polskiego.</p>' +
      '<div class="rfil"><div><label for="raOd">Od</label><input type="date" id="raOd" value="' + esc(stan.od) + '" /></div><div><label for="raDo">Do</label><input type="date" id="raDo" value="' + esc(stan.do) + '" /></div>' +
      '<div><label for="raLink">Osoba skanująca</label><select id="raLink">' + opcje(w.linki.map(function (l) { return [l.id, l.nazwa]; }), stan.link, 'wszystkie') + '</select></div>' +
      '<div><label for="raNip">Firma</label><select id="raNip">' + opcje(w.firmy.map(function (f) { return [f.nip, f.nazwa]; }), stan.nip, 'wszystkie') + '</select></div>' +
      '<button type="button" class="mini ok" id="raPokaz">' + (laduje ? 'Liczę…' : 'Pokaż') + '</button></div>' +
      '<div class="acts" style="margin-top:8px">' + [[0, 'Dziś'], [6, '7 dni'], [29, '30 dni'], [89, '90 dni']].map(function (x) { return '<button type="button" class="mini" data-rdni="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</div>' +
      (blad ? '<p class="hint" style="color:#b91c1c;margin:10px 0 0">' + esc(blad) + '</p>' : '') + '</div>';
    if (!dane) { el.innerHTML = h + (blad ? '' : '<div class="empty">Ładowanie…</div>'); return; }
    var d = dane, p = d.podsumowanie, k = d.koszty, lim = k.limity;
    var au = d.automaty || { podzialy_auto: 0, podzialy_recznie: 0, daty_do_rejestru_auto: 0, daty_do_rejestru_zalegle: 0, daty_do_rejestru_recznie: 0 };
    tabele = {};
    h += '<div class="box"><div class="sksum">' + [
      ['p-navy', 'plików: ' + liczba(p.plikow)], ['p-navy', 'stron: ' + liczba(p.stron)], ['p-grey', liczba(p.mb, 1) + ' MB'], ['p-ok', 'w aktach automatycznie: ' + liczba(p.w_aktach_auto)],
      ['p-ok', 'w aktach przez kadry: ' + liczba(p.w_aktach_kadry)], ['p-amber', 'czeka na kadry: ' + liczba(p.czeka_na_kadry)], ['p-navy', 'odczytów AI: ' + liczba(p.odczytow)],
      ['p-navy', 'koszt: ' + usd(p.usd) + ' ≈ ' + zl(p.pln)], ['p-grey', 'nowych klientów ze skanów: ' + liczba(d.klienci_auto.dodane)],
      ['p-grey', 'podzielone PDF: automatycznie ' + liczba(au.podzialy_auto) + ', przez kadry ' + liczba(au.podzialy_recznie)],
      ['p-grey', 'daty do Rejestru: automatycznie ' + liczba(au.daty_do_rejestru_auto) + (au.daty_do_rejestru_zalegle ? ' + zaległe ' + liczba(au.daty_do_rejestru_zalegle) : '') + ', przyciskiem ' + liczba(au.daty_do_rejestru_recznie)],
    ].map(function (x) { return '<span class="pill ' + x[0] + '">' + x[1] + '</span>'; }).join('') + '</div>' +
      '<p class="hint" style="margin:10px 0 0">Dziś: odczytów AI ' + liczba(lim.odczytow_dzis) + ' z ' + liczba(lim.limit_odczytow) + ' (limit dzienny), koszt ' + usd(lim.usd_dzis) + ' ≈ ' + zl(lim.pln_dzis) +
      (lim.budzet_usd_dzien ? ' z budżetu ' + usd(lim.budzet_usd_dzien) + ' (' + liczba(lim.usd_dzis / lim.budzet_usd_dzien * 100, 0) + '%)' : ' — budżet kwotowy nie jest ustawiony') +
      (lim.pelny_dzien_usd != null ? '. Pełny dzień przy limicie odczytów kosztowałby ok. ' + usd(lim.pelny_dzien_usd) + ' ≈ ' + zl(lim.pelny_dzien_pln) + '.' : '.') +
      ' Kurs: 1 USD = ' + liczba(d.kurs_usd_pln, 4) + ' zł (ustawienia odbioru).</p>' +
      (d.uwagi.length ? '<ul class="hint" style="margin:8px 0 0;padding-left:18px">' + d.uwagi.map(function (u) { return '<li>' + esc(u) + '</li>'; }).join('') + '</ul>' : '') + '</div>';

    var osoby = d.osoby.map(function (o) { var x = Object.assign({}, o); Object.keys(WYN).forEach(function (kk) { x['w_' + kk] = o.wyniki[kk]; }); return x; });
    h += tabela('osoby', 'Osoby skanujące', 'Pliki wysłane linkiem (części wydzielone przez kadry nie są liczone jako nowe pliki). Sesja = wgrywanie z przerwami krótszymi niż 20 minut. Jakość: ile plików trafiło do akt bez udziału kadr i ile było nieużytecznych (nieczytelne, zły format, odrzucone).', [
      ['osoba', 'Osoba'], ['link', 'Link'], ['plikow', 'Pliki', n0], ['stron', 'Strony', n0], ['mb', 'MB', function (v) { return liczba(v, 1); }], ['duplikatow', 'Duplikaty', n0], ['odmowy', 'Odmowy', function (v) { var o = {}; Object.keys(v || {}).forEach(function (x) { o[ODM[x] || x] = v[x]; }); return slownik(o); }],
      ['sesji', 'Sesje', n0], ['minut_w_sesjach', 'Minut', n0], ['plikow_na_godz', 'Plików / godz.', n0], ['dni_aktywnych', 'Dni', n0], ['pierwszy', 'Pierwszy plik', dt], ['ostatni', 'Ostatni plik', dt],
      ['godziny', 'Godziny 0–23', godziny],
    ].concat(Object.keys(WYN).map(function (kk) { return ['w_' + kk, WYN[kk], n0]; })).concat([
      ['odrzucone_powody', 'Powody odrzuceń', slownik], ['jakosc', 'Auto / nieużyteczne', function (v) { return v ? proc(v.auto_proc) + ' / ' + proc(v.nieuzyteczne_proc) : '—'; }],
      ['wskazane_firmy', 'Firmy wskazane przez skanującego', function (v) { return (v || []).length ? v.map(function (f) { return esc(f.nazwa) + ' (' + f.plikow + ')'; }).join('<br>') : '—'; }],
      ['odczytow', 'Odczyty AI', n0], ['usd', 'Koszt USD', usd], ['pln', 'Koszt zł', zl],
    ]), osoby);
    h += tabela('dzienne', 'Skanowanie dzień po dniu', '', [['dzien', 'Dzień', pl], ['osoba', 'Osoba'], ['plikow', 'Pliki', n0], ['stron', 'Strony', n0], ['mb', 'MB', function (v) { return liczba(v, 1); }]], d.dzienne);
    h += tabela('sesje', 'Sesje skanowania', 'Pojedynczy plik to sesja bez czasu trwania — tempo liczone jest dla sesji dłuższych niż minuta.', [['osoba', 'Osoba'], ['poczatek', 'Początek', dt], ['koniec', 'Koniec', dt], ['minut', 'Minut', n0], ['plikow', 'Pliki', n0], ['plikow_na_godz', 'Plików / godz.', n0]], d.sesje);

    var kc = [['odczytow', 'Odczyty', n0], ['nieudanych', 'Nieudane', n0], ['wejscie', 'Tokeny wejścia', n0], ['wyjscie', 'Tokeny wyjścia', n0], ['usd', 'USD', usd], ['pln', 'zł', zl]];
    h += '<div class="box"><h2>Koszty odczytów AI</h2><p class="hint">Każdy płatny odczyt skanu przez model (harmonogram, „Odczytaj ponownie”, strona Akta) z tokenami z odpowiedzi modelu i ceną z cennika Anthropic. Średnio: ' +
      usd(k.srednio_na_odczyt_usd) + ' na odczyt, ' + usd(k.srednio_na_skan_usd) + ' na dokument, ' + usd(k.srednio_na_strone_usd) + ' na stronę.</p></div>';
    h += tabela('koszt_dni', 'Koszty — dzień po dniu', '', [['dzien', 'Dzień', pl]].concat(kc), k.dzienne);
    h += tabela('koszt_osoby', 'Koszty — według osoby skanującej', '', [['osoba', 'Osoba']].concat(kc), k.wg_osob);
    h += tabela('koszt_firmy', 'Koszty — według firmy', '', [['firma', 'Firma'], ['nip', 'NIP']].concat(kc), k.wg_firm);
    h += tabela('koszt_kto', 'Koszty — kto zlecił odczyt', '„automatycznie” — harmonogram po wgraniu pliku; „ponowny” — przycisk „Odczytaj ponownie”; „akta” — odczyt skanu dodanego na stronie Akta.', [['kto', 'Kto'], ['powod', 'Rodzaj']].concat(kc), k.wg_zlecajacych);
    h += tabela('koszt_model', 'Koszty — według modelu', '', [['model', 'Model']].concat(kc), k.wg_modeli);
    h += tabela('koszt_dok', 'Najdroższe dokumenty', 'Dokument oznaczony skrótem identyfikatora (bez nazwy pliku).', [['dokument', 'Dokument'], ['zrodlo', 'Skąd'], ['osoba', 'Osoba skanująca'], ['firma', 'Firma'], ['wgrano', 'Wgrano', dt], ['stron', 'Strony', n0]].concat(kc), k.dokumenty);

    h += tabela('kadry', 'Kadry — decyzje i tempo', 'Czas czekania: od wgrania skanu do decyzji (mediana). „Przyjęte jak w propozycji” — osoba, część, rodzaj i data bez zmian; „poprawione” — coś zmieniono; „bez propozycji” — przypisane ręcznie.', [
      ['kto', 'Osoba'], ['decyzji', 'Decyzje', n0], ['przyjete_propozycja', 'Przyjęte jak w propozycji', n0], ['poprawione', 'Poprawione', n0], ['przypisane_bez_propozycji', 'Bez propozycji', n0], ['przyjete_inne', 'Przyjęte (bez rozróżnienia)', n0],
      ['podzielone', 'Podzielone', n0], ['odrzucone', 'Odrzucone', n0], ['przywrocone', 'Przywrócone', n0], ['ponowne_odczyty', 'Ponowne odczyty', n0], ['karty_pracownika', 'Karty pracownika', n0], ['daty_do_rejestru', 'Daty do Rejestru', n0],
      ['akta_dodane', 'Dodane na stronie Akta', n0], ['akta_zatwierdzone', 'Zatwierdzone na stronie Akta', n0], ['mediana_czekania_h', 'Mediana czekania', h1], ['usd_ponownych', 'Koszt zleconych odczytów', usd], ['pierwsza', 'Pierwsza', dt], ['ostatnia', 'Ostatnia', dt],
    ], d.kadry);
    h += tabela('kadry_dni', 'Kadry — decyzje dzień po dniu', '', [['dzien', 'Dzień', pl], ['kto', 'Osoba'], ['decyzji', 'Decyzje', n0]], d.kadry_dzienne);
    var z = d.zaleglosci;
    h += tabela('zaleglosci', 'Kto ma zaległości (stan teraz)', 'Skany czekające na kadry według kadrowej przypisanej do firmy w Bazie klientów. Do 24 h: ' + z.wiek.do_24h + ' · 1–3 dni: ' + z.wiek.od_1_do_3_dni + ' · ponad 3 dni: ' + z.wiek.ponad_3_dni + ' · czeka jeszcze na odczyt AI: ' + z.czeka_na_odczyt + '.',
      [['kadrowy', 'Kadrowa / kadrowy'], ['firm', 'Firm', n0], ['czeka', 'Czeka skanów', n0], ['najstarszy_h', 'Najstarszy (godz.)', n0], ['mediana_h', 'Mediana (godz.)', n0]], z.wg_kadrowych, 'Nic nie czeka na kadry.');
    h += tabela('firmy', 'Firmy', 'Kompletność: wymagane dokumenty obecne w aktach osób, które mają choć jeden skan (stan teraz); trend z codziennej kontroli.', [
      ['firma', 'Firma'], ['nip', 'NIP'], ['otrzymane', 'Otrzymane pliki', n0], ['stron', 'Strony', n0], ['w_aktach', 'W aktach', n0], ['czeka', 'Czeka', n0], ['odrzucone_duplikaty', 'Odrzucone / duplikaty', n0],
      ['kompletnosc_proc', 'Kompletność', proc], ['osob', 'Osób', n0], ['osob_bez_skanow', 'Bez skanów', n0], ['trend', 'Trend', function (t) { return (t || []).length ? t.map(function (x) { return pl(x.dzien).slice(0, 5) + ': ' + proc(x.proc); }).join('<br>') : '—'; }], ['usd', 'Koszt USD', usd],
    ], d.firmy);
    h += tabela('klienci_dni', 'Nowi klienci ze skanów — dzień po dniu', 'Pracodawcy spoza Bazy klientów dodani automatycznie z rejestru (albo nie dodani: brak w rejestrze, limit dzienny, błąd rejestru).', [['dzien', 'Dzień', pl], ['dodane', 'Dodani', n0], ['nie_dodane', 'Nie dodani', n0]], d.klienci_auto.dzienne);
    h += tabela('klienci_osoby', 'Nowi klienci ze skanów — według osoby skanującej', '', [['osoba', 'Osoba'], ['dodane', 'Dodani', n0], ['nie_dodane', 'Nie dodani', n0]], d.klienci_auto.wg_osob);
    el.innerHTML = h;
  }

  document.addEventListener('click', function (e) {
    var c = e.target.closest('[data-rcsv]'); if (c) return csv(c.getAttribute('data-rcsv'));
    var dn = e.target.closest('[data-rdni]');
    if (dn) { stan.do = dzis(); stan.od = minus(stan.do, Number(dn.getAttribute('data-rdni'))); return wczytaj(); }
    if (e.target.id === 'raPokaz' && !laduje) {
      stan.od = document.getElementById('raOd').value || stan.od; stan.do = document.getElementById('raDo').value || stan.do;
      stan.link = document.getElementById('raLink').value; stan.nip = document.getElementById('raNip').value;
      wczytaj();
    }
  });

  window.AktaRaport = {
    rysuj: function (element) { el = element; if (!dane && !laduje && !blad) wczytaj(); else narysuj(); },
  };
})();
