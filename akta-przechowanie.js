/* Akta osobowe — how long a worker's whole file is kept, and its destruction or handing over (akta.js, tab Teczki).
   The state is computed by the `skany` function (action przechowanie: art. 94 pkt 9b, art. 94⁴–94⁷ KP; zatrudnienie
   sprzed 2019 r. — art. 7 ustawy z 10.01.2018; zleceniobiorcy — art. 125a ustawy emerytalnej); this page only shows it
   and asks. Nothing is destroyed on its own: the daily run gives HR a task, a person with the key kadry.akta.niszczenie
   destroys (typing the worker's surname) or marks the file as handed over; the function writes the protokół, which is
   printed here. Every field from the server goes through esc(). */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function pl(iso) { var p = (iso || '').slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : ''; }
  var STAN = { w_trakcie: ['w trakcie', 'p-grey'], do_zniszczenia: ['do zniszczenia', 'p-red'], wstrzymane: ['wstrzymane', 'p-amber'], wydano: ['wydano', 'p-navy'], zniszczono: ['zniszczono', 'p-grey'] };
  var ETAP = {
    zatrudnienie: 'Okres przechowywania liczy się od końca roku, w którym ustanie zatrudnienie.',
    brak_daty: 'Brak daty ustania zatrudnienia — wpisz ją w „Ustal okres…”.',
    przechowywanie: 'Dokumentację przechowuje się do końca okresu.',
    odbior: 'Okres minął — były pracownik może jeszcze odebrać dokumentację (art. 94⁶ pkt 2 KP).',
    zawiadomienie: 'Przedłużony okres minął — zawiadom byłego pracownika o możliwości odbioru w 30 dni (art. 94⁴ pkt 2 KP).',
    do_zniszczenia: 'Teczkę trzeba zniszczyć albo wydać byłemu pracownikowi (art. 94⁷ KP).',
    wstrzymane: 'Wstrzymane — dokumentacja jest dowodem w postępowaniu (art. 94⁴ pkt 1 KP).',
    wydano: 'Dokumentację wydano byłemu pracownikowi; kopie usunięto z portalu.',
    zniszczono: 'Teczkę zniszczono; w portalu został tylko protokół.',
  };
  var OKRES = { '10': '10 lat od końca roku ustania', '10_ria': '10 lat od końca roku złożenia ZUS RIA', '50': '50 lat od ustania (zatrudnienie sprzed 2019 r.)' };
  var PAPIER = ['Akta papierowe zniszczone (np. przez firmę niszczącą dokumenty, z jej potwierdzeniem)', 'Akta papierowe wydane byłemu pracownikowi', 'Akta papierowe prowadzi pracodawca — przekazano mu informację o zniszczeniu', 'Akta prowadzone tylko w postaci elektronicznej'];
  var cfg = null, mapa = {}, dzis = '', moznaNiszczyc = false, dlg = null;

  function init(c) { cfg = c; }
  async function wczytaj() {
    try {
      var out = await cfg.wolaj({ action: 'przechowanie' });
      if (!out || !out.teczki) return;
      mapa = {}; dzis = out.dzis || ''; moznaNiszczyc = out.mozna_niszczyc === true;
      out.teczki.forEach(function (t) { mapa[t.worker_id] = t; });
    } catch (e) { /* the files work without it (before the function is redeployed) */ }
  }
  function teczka(id) { return mapa[id] || null; }
  function doZniszczenia(id) { var t = mapa[id]; return !!t && (t.etap === 'do_zniszczenia' || t.etap === 'zawiadomienie'); }
  function pill(t) { var s = STAN[t.stan] || STAN.w_trakcie; return '<span class="pill ' + s[1] + '">' + esc(s[0]) + '</span>'; }
  /** A short mark for the tree. */
  function znaczek(id) {
    var t = mapa[id];
    if (!t) return '';
    if (t.stan === 'zniszczono' || t.stan === 'wydano' || t.stan === 'wstrzymane') return ' <small>(' + esc(STAN[t.stan][0]) + ')</small>';
    return doZniszczenia(id) ? ' <small class="okr-z">(do zniszczenia)</small>' : '';
  }
  function okresTxt(t) {
    if (t.stan === 'zniszczono' || t.stan === 'wydano') return '';
    return t.okres_do ? 'Okres przechowywania do ' + pl(t.okres_do) : 'Okres przechowywania: od ustania zatrudnienia';
  }
  /** The block in the head of a worker's file. */
  function blok(w) {
    var t = mapa[w.id];
    if (!t) return '';
    var daty = [t.od ? 'zatrudnienie od ' + pl(t.od) : '', t.koniec ? 'ustanie ' + pl(t.koniec) + (t.koniec_zrodlo === 'kadry' ? ' (wpisane przez kadry)' : t.koniec_zrodlo === 'ponowne' ? ' (ostatnie zatrudnienie u tego pracodawcy)' : ' (z Rejestru)') : '',
      t.okres_do && t.stan !== 'zniszczono' && t.stan !== 'wydano' ? OKRES[t.okres] + (t.potwierdz ? ' — do potwierdzenia' : '') : '',
      t.odbior_do && t.etap !== 'przechowywanie' && t.stan !== 'zniszczono' && t.stan !== 'wydano' ? 'odbiór do ' + pl(t.odbior_do) : '',
      t.zniszczyc_do && (t.etap === 'odbior' || t.etap === 'do_zniszczenia') ? 'zniszczyć najpóźniej ' + pl(t.zniszczyc_do) : ''].filter(Boolean).join(' · ');
    var u = t.ustawione || {};
    var info = [u.wstrzymanie ? 'Wstrzymanie: ' + (u.wstrzymanie === 'strona' ? 'pracodawca jest stroną postępowania' : 'pracodawca wie o powództwie lub postępowaniu') + (u.wstrzymanie_powod ? ' — ' + u.wstrzymanie_powod : '') + (u.wstrzymanie_od ? ' (od ' + pl(u.wstrzymanie_od) + ')' : '') : '',
      u.postepowanie_koniec ? 'Postępowanie zakończone prawomocnie ' + pl(u.postepowanie_koniec) : '', u.zawiadomiono ? 'Zawiadomienie o odbiorze doręczone ' + pl(u.zawiadomiono) : '',
      u.wniosek_wydania ? 'Były pracownik prosił o wydanie dokumentacji ' + pl(u.wniosek_wydania) : ''].filter(Boolean);
    var final = t.stan === 'zniszczono' || t.stan === 'wydano';
    var przyciski = (final ? '' : '<button type="button" class="mini" data-t="okresUstaw" data-upr="kadry.akta.edycja">Ustal okres i wstrzymania…</button>') +
      (!final && t.mozna_wydac ? '<button type="button" class="mini" data-t="okresWydaj" data-upr="kadry.akta.niszczenie">Wydano byłemu pracownikowi…</button>' : '') +
      (!final && t.stan === 'do_zniszczenia' ? '<button type="button" class="mini del" data-t="okresZniszcz" data-upr="kadry.akta.niszczenie"' + (t.mozna_zniszczyc ? '' : ' disabled title="' + esc(t.blokada) + '"') + '>Zniszcz teczkę…</button>' : '') +
      (u.protokol_id ? '<button type="button" class="mini" data-t="okresProtokol" data-id="' + esc(u.protokol_id) + '">Protokół ' + (t.stan === 'wydano' ? 'wydania' : 'zniszczenia') + '</button>' : '');
    return '<div class="okr" role="group" aria-label="Okres przechowywania">' +
      '<div class="okr-h"><b>' + esc(okresTxt(t) || 'Okres przechowywania') + '</b>' + pill(t) + '</div>' +
      (daty ? '<p class="hint" style="margin:2px 0 0">' + esc(daty) + '</p>' : '') +
      '<p class="hint" style="margin:2px 0 0">' + esc(t.blokada && t.etap !== 'do_zniszczenia' ? t.blokada : ETAP[t.etap] || '') + (t.etap === 'do_zniszczenia' && t.blokada ? ' ' + esc(t.blokada) : '') + '</p>' +
      (info.length || (t.uwagi || []).length ? '<ul class="gaps">' + info.concat(t.uwagi || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') +
      (przyciski ? '<div class="tb">' + przyciski + '</div>' : '') + '</div>';
  }
  /** The list "Do zniszczenia" (filter of the tree, no firm chosen): every file whose time has come, one by one. */
  function listaHtml(M, mk) {
    var l = [];
    M.forEach(function (f) { f.osoby.forEach(function (w) { if (doZniszczenia(w.id)) l.push({ f: f, w: w, t: mapa[w.id] }); }); });
    l.sort(function (a, b) { return String(a.t.zniszczyc_do || a.t.okres_do || '').localeCompare(String(b.t.zniszczyc_do || b.t.okres_do || '')); });
    if (!l.length) return '<div class="empty">Żadna teczka nie czeka na zniszczenie ani na zawiadomienie byłego pracownika.</div>';
    return l.map(function (x) {
      var t = x.t, opis = t.etap === 'zawiadomienie' ? 'zawiadom o odbiorze (art. 94⁴ pkt 2 KP)' : (t.mozna_zniszczyc ? 'zniszczyć od ' + pl(t.zniszczyc_od) + ', najpóźniej ' + pl(t.zniszczyc_do) : t.blokada);
      return '<div class="dr" data-go="w|' + esc(x.w.id) + '" tabindex="0" role="button">' + mk(t.zniszczyc_do && t.zniszczyc_do < dzis ? 'niewazny' : 'konczy') + '<div class="n"><b>' + esc(x.w.nazwa) + '</b><small>' +
        esc([x.f.nazwa, 'okres do ' + pl(t.okres_do), opis, (t.dokumentow || 0) + ' dok.'].filter(Boolean).join(' · ')) + '</small></div>' + pill(t) + '</div>';
    }).join('') + '<p class="hint">Teczki niszczy się pojedynczo: otwórz teczkę, sprawdź daty i wniosek o wydanie, potem „Zniszcz teczkę…” albo „Wydano…”.</p>';
  }
  function ileDoZniszczenia() { return Object.keys(mapa).filter(doZniszczenia).length; }

  // ---------------- dialogs ----------------
  function pokaz(id, fokus) { cfg.pokaz(id, fokus); }
  function schowaj(id) { cfg.schowaj(id); }
  function msg(id, t) { $(id).textContent = t || ''; }
  /** Period, end of employment, holds, a request to collect. Only what changed is sent (a shortening needs the
   *  destruction key, a hold does not). */
  function otworzUstaw(w) {
    var t = mapa[w.id]; if (!t) return;
    var u = t.ustawione || {};
    dlg = { w: w, t: t };
    $('okdT').textContent = 'Okres przechowywania — ' + w.nazwa;
    $('okdKoniec').value = u.koniec || '';
    $('okdKoniecH').textContent = t.koniec && t.koniec_zrodlo !== 'kadry' ? 'Zostaw puste — liczy się ' + pl(t.koniec) + (t.koniec_zrodlo === 'ponowne' ? ' (ostatnie zatrudnienie u tego pracodawcy).' : ' z Rejestru (osoba w archiwum, „umowa do”).') : 'Wpisz, gdy w Rejestrze nie ma daty albo stosunek pracy ustał inaczej niż w umowie.';
    $('okdOkres').value = u.okres || '';
    $('okdRia').value = u.ria_rok || '';
    $('okdPrzed').hidden = !t.potwierdz && !u.okres;
    $('okdWst').value = u.wstrzymanie || '';
    $('okdPowod').value = u.wstrzymanie_powod || '';
    $('okdPost').value = u.postepowanie_koniec || '';
    $('okdZaw').value = u.zawiadomiono || '';
    $('okdWniosek').value = u.wniosek_wydania || '';
    msg('okdMsg', ''); okdWidok();
    pokaz('okd', 'okdKoniec');
  }
  function okdWidok() {
    $('okdRiaW').hidden = $('okdOkres').value !== '10_ria';
    var w = $('okdWst').value;
    $('okdPowodW').hidden = !w; $('okdPostW').hidden = w !== 'strona'; $('okdZawW').hidden = w !== 'wiadomosc';
  }
  async function zapiszUstaw() {
    var u = dlg.t.ustawione || {}, v = {};
    var pole = function (k, val) { if ((val || null) !== (u[k] == null ? null : String(u[k]))) v[k] = val || null; };
    pole('koniec', $('okdKoniec').value); pole('okres', $('okdOkres').value);
    if ($('okdOkres').value === '10_ria') pole('ria_rok', $('okdRia').value.trim());
    pole('wstrzymanie', $('okdWst').value);
    if ($('okdWst').value) { pole('wstrzymanie_powod', $('okdPowod').value.trim()); if ('wstrzymanie' in v) v.wstrzymanie_powod = $('okdPowod').value.trim(); }
    if ($('okdWst').value === 'strona') pole('postepowanie_koniec', $('okdPost').value);
    if ($('okdWst').value === 'wiadomosc') pole('zawiadomiono', $('okdZaw').value);
    pole('wniosek_wydania', $('okdWniosek').value);
    if (!Object.keys(v).length) { schowaj('okd'); return; }
    if (v.okres === '10_ria' && !('ria_rok' in v)) v.ria_rok = $('okdRia').value.trim();
    $('okdSave').disabled = true;
    var out = await cfg.wolaj(Object.assign({ action: 'przechowanie_zmien', worker_id: dlg.w.id }, v));
    $('okdSave').disabled = false;
    if (!out || out.error) { msg('okdMsg', 'Błąd: ' + ((out && out.error) || 'nie udało się zapisać')); return; }
    if (out.teczka) mapa[dlg.w.id] = out.teczka;
    schowaj('okd');
    cfg.odswiez('Zapisano okres przechowywania teczki.');
  }
  /** Destroy (rodzaj 'zniszcz') or hand over ('wydaj'): the surname typed, then the function does it and the record is printed. */
  function otworzKoniec(w, rodzaj) {
    var t = mapa[w.id]; if (!t) return;
    if (!moznaNiszczyc) return cfg.komunikat(esc(window.PortalUpr ? window.PortalUpr.komunikat('kadry.akta.niszczenie') : 'Brak uprawnienia.'));
    dlg = { w: w, t: t, rodzaj: rodzaj };
    var zn = rodzaj === 'zniszcz';
    $('okzT').textContent = (zn ? 'Zniszczyć teczkę — ' : 'Wydano dokumentację — ') + w.nazwa;
    $('okzOpis').innerHTML = (zn
      ? 'Portal usunie <b>na zawsze</b> wszystkie skany i wpisy dokumentów tej teczki (' + esc(t.dokumentow) + ' dok.), jej podczęści i odczyty skanów. Nie da się tego cofnąć ani odtworzyć. Zostanie protokół zniszczenia; wpisy dziennika dostępu zostają według własnych terminów.'
      : 'Dokumentację wydano byłemu pracownikowi (art. 94⁷ § 2 KP). Portal usunie kopie skanów tej teczki (' + esc(t.dokumentow) + ' dok.) i zapisze protokół wydania.') +
      '<br>Okres przechowywania do <b>' + esc(pl(t.okres_do)) + '</b>' + (t.odbior_do ? ', odbiór do ' + esc(pl(t.odbior_do)) : '') + (t.zniszczyc_do ? ', zniszczyć najpóźniej ' + esc(pl(t.zniszczyc_do)) : '') + '.';
    $('okzKomuW').hidden = zn; $('okzKomu').value = '';
    $('okzPapier').innerHTML = '<option value="">— wybierz —</option>' + PAPIER.map(function (p) { return '<option>' + esc(p) + '</option>'; }).join('');
    $('okzUwagi').value = '';
    $('okzNazwL').textContent = 'Aby potwierdzić, wpisz nazwisko pracownika: ' + (t.nazwisko || '');
    $('okzNazw').value = ''; $('okzGo').disabled = true;
    $('okzGo').textContent = zn ? 'Zniszcz teczkę' : 'Zapisz wydanie';
    msg('okzMsg', '');
    pokaz('okz', zn ? 'okzNazw' : 'okzKomu');
  }
  function zgodne() { return !!dlg && !!dlg.t.nazwisko && $('okzNazw').value.normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('pl') === String(dlg.t.nazwisko).toLocaleLowerCase('pl'); }
  async function wykonaj() {
    if (!zgodne()) { msg('okzMsg', 'Nazwisko się nie zgadza.'); return; }
    var zn = dlg.rodzaj === 'zniszcz';
    if (!zn && $('okzKomu').value.trim().length < 3) { msg('okzMsg', 'Wpisz, komu wydano dokumentację.'); return; }
    $('okzGo').disabled = true; msg('okzMsg', zn ? 'Niszczę…' : 'Zapisuję…');
    var out = await cfg.wolaj({ action: zn ? 'teczka_zniszcz' : 'teczka_wydaj', worker_id: dlg.w.id, nazwisko: $('okzNazw').value, potwierdz: true,
      komu: zn ? null : $('okzKomu').value.trim(), papier: $('okzPapier').value || null, uwagi: $('okzUwagi').value.trim() || null });
    if (!out || out.error) { $('okzGo').disabled = !zgodne(); msg('okzMsg', 'Błąd: ' + ((out && out.error) || 'nie udało się')); return; }
    schowaj('okz');
    await wczytaj();
    cfg.odswiez((zn ? 'Teczkę zniszczono' : 'Zapisano wydanie dokumentacji') + ' — protokół nr ' + esc(out.protokol.nr) + '. <button type="button" class="lnk" data-t="okresProtokol" data-id="' + esc(out.protokol.id) + '">Drukuj protokół</button>');
  }

  // ---------------- the record (protokół), printed ----------------
  var CZ = { A: 'część A', B: 'część B', C: 'część C', D: 'część D', E: 'część E', P: 'dokumenty pracownicze poza aktami', Z: 'dokumenty zleceniobiorcy (Z)', '-': 'bez części' };
  function protokolHtml(p) {
    var zn = p.rodzaj === 'zniszczenie', czas = new Date(p.created_at);
    var kiedy = isNaN(czas) ? '' : new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', dateStyle: 'long', timeStyle: 'short' }).format(czas);
    var czesci = Object.keys(p.czesci || {}).sort().map(function (k) { return '<tr><td>' + esc(CZ[k] || k) + '</td><td>' + esc(p.czesci[k]) + '</td></tr>'; }).join('') || '<tr><td colspan="2">brak dokumentów w portalu</td></tr>';
    var r = function (a, b) { return b ? '<tr><th style="width:38%">' + esc(a) + '</th><td>' + b + '</td></tr>' : ''; };
    return '<section class="wk"><h1>Protokół ' + (zn ? 'zniszczenia' : 'wydania') + ' dokumentacji pracowniczej nr ' + esc(p.nr) + '</h1>' +
      '<p class="wk-m">Sporządzono ' + esc(kiedy) + ' w portalu TD Consulting Group.</p><table><tbody>' +
      r('Pracodawca', esc(p.firma || '—') + (p.nip ? ' · NIP ' + esc(p.nip) : '')) +
      r('Były pracownik / zleceniobiorca', esc(p.osoba)) +
      r('Rodzaj zatrudnienia', p.umowa === 'zlecenie' ? 'umowa zlecenia' : 'stosunek pracy') +
      r('Okres zatrudnienia', esc((p.zatrudnienie_od ? pl(p.zatrudnienie_od) : '—') + ' – ' + (p.zatrudnienie_do ? pl(p.zatrudnienie_do) : '—'))) +
      r('Okres przechowywania', esc((OKRES[p.okres] || p.okres || '') + (p.okres_do ? ', do ' + pl(p.okres_do) : ''))) +
      r('Liczba dokumentów', esc(p.dokumentow) + ' (plików w portalu: ' + esc(p.plikow) + (p.podczesci ? ', wydzielonych części: ' + esc(p.podczesci) : '') + ')') +
      r(zn ? 'Sposób zniszczenia' : 'Sposób', esc(p.sposob || '')) +
      r('Komu wydano', p.komu ? esc(p.komu) : '') +
      r('Akta papierowe', p.papier ? esc(p.papier) : '') +
      r('Uwagi', p.uwagi ? esc(p.uwagi) : '') +
      r('Podstawa prawna', esc(p.podstawa)) +
      r('Wykonał(a)', esc(p.kto)) + '</tbody></table>' +
      '<h2>Dokumenty według części</h2><table><thead><tr><th>Część</th><th style="width:20%">Dokumentów</th></tr></thead><tbody>' + czesci + '</tbody></table>' +
      '<p class="wk-s">Protokół nie zawiera nazw ani treści dokumentów. ' + (zn ? 'Dokumentację zniszczono w sposób uniemożliwiający odtworzenie jej treści (art. 94⁷ § 1 KP).' : 'Dokumentację wydano byłemu pracownikowi przed jej zniszczeniem (art. 94⁷ § 2 KP).') + '</p>' +
      '<p class="wk-m" style="margin-top:28pt">.................................................<br>podpis osoby wykonującej</p></section>';
  }
  async function drukujProtokol(id) {
    var out = await cfg.wolaj({ action: 'protokoly', id: id });
    var p = out && out.protokoly && out.protokoly[0];
    if (!p) return cfg.komunikat('<span class="err">Nie udało się wczytać protokołu.</span>');
    $('druk').innerHTML = protokolHtml(p);
    document.body.classList.add('druk'); window.print();
    setTimeout(function () { document.body.classList.remove('druk'); }, 500);
  }

  /** The page's tools (data-t on buttons of the head). */
  function akcja(t, w, el) {
    if (t === 'okresProtokol') return drukujProtokol(el.getAttribute('data-id'));
    if (!w) return;
    if (t === 'okresUstaw') return otworzUstaw(w);
    if (t === 'okresZniszcz') return otworzKoniec(w, 'zniszcz');
    if (t === 'okresWydaj') return otworzKoniec(w, 'wydaj');
  }
  function podlacz() {
    if (!$('okd')) return;
    ['okdOkres', 'okdWst'].forEach(function (id) { $(id).addEventListener('change', okdWidok); });
    $('okdCancel').addEventListener('click', function () { schowaj('okd'); });
    $('okdSave').addEventListener('click', zapiszUstaw);
    $('okzCancel').addEventListener('click', function () { schowaj('okz'); });
    $('okzNazw').addEventListener('input', function () { $('okzGo').disabled = !zgodne(); });
    $('okzGo').addEventListener('click', wykonaj);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', podlacz); else podlacz();

  window.AktaPrzechowanie = { init: init, wczytaj: wczytaj, teczka: teczka, doZniszczenia: doZniszczenia, ileDoZniszczenia: ileDoZniszczenia, znaczek: znaczek, blok: blok, listaHtml: listaHtml, akcja: akcja, protokolHtml: protokolHtml };
})();
