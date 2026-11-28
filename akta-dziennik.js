/* Akta osobowe — Dziennik dostępu (tab of akta.html) and the "Historia teczki" of one worker (Teczki).
   Who opened, downloaded (also a whole file), added, moved or deleted which documents of which worker, and the
   sub-parts created, changed and removed — from the append-only trail akta_skany_log, through the `skany` function
   (action dziennik, key kadry.akta.dziennik); nothing is read straight from the table. Filters: worker, person,
   action, dates; CSV for the controller's records. Retention (migration akta_podczesci.sql, Baza wiedzy
   "akta-dziennik-dostepu"): opening and downloading entries 3 years, the record of changes as long as the files. */
(function () {
  'use strict';
  var SKANY = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/skany';
  var AKCJE = [['otwarto', 'podgląd'], ['pobrano', 'pobranie'], ['pobrano_teczke', 'pobranie teczki'], ['dodano', 'dodanie'], ['przyjeto', 'przyjęcie ze skanu'],
    ['przeniesiono', 'przeniesienie'], ['usunieto', 'usunięcie'], ['rozdzielono', 'podział skanu na dokumenty'], ['podczesc_utworzona', 'nowa podczęść'],
    ['podczesc_zmieniona', 'zmiana podczęści'], ['podczesc_usunieta', 'usunięcie podczęści'],
    ['okres_zmieniony', 'okres przechowywania'], ['teczka_zniszczona', 'zniszczenie teczki'], ['teczka_wydana', 'wydanie teczki'], ['teczka_niepelna', 'niszczenie teczki — przerwane']];
  var KOLOR = { otwarto: 'p-grey', pobrano: 'p-navy', pobrano_teczke: 'p-navy', usunieto: 'p-red', podczesc_usunieta: 'p-red', teczka_zniszczona: 'p-red', teczka_wydana: 'p-amber', teczka_niepelna: 'p-red', przeniesiono: 'p-amber' };
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  var CZAS = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  function czas(at) { var t = Date.parse(at); return isNaN(t) ? '' : CZAS.format(new Date(t)); }
  function dzien(przesuniecie) { return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(new Date(Date.now() + przesuniecie * 86400000)); }
  async function wolaj(body) {
    var res = await fetch(SKANY, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + await window.AktaStrona.token() }, body: JSON.stringify(Object.assign({ action: 'dziennik' }, body)) });
    var j = await res.json().catch(function () { return {}; });
    if (!res.ok && !j.error) j.error = 'Błąd ' + res.status;
    return j;
  }
  function dokumenty(r) {
    var l = r.dokumenty.slice(0, 4).map(function (d) { return d.usuniety ? '<s title="dokument usunięty">' + esc(d.nazwa) + '</s>' : esc(d.nazwa); });
    return l.join(', ') + (r.dokumenty.length > 4 ? ' … (+' + (r.dokumenty.length - 4) + ')' : '');
  }
  function osoby(r) { return r.osoby.map(function (o) { return '<a data-osoba="' + esc(o.id) + '">' + esc(o.nazwa) + '</a>'; }).join(', ') || '—'; }

  // ---------------- the tab ----------------
  var st = { od: '', do: '', worker: '', workerTxt: '', kto: '', akcja: '', dane: null, osobyKto: [], laduje: false, el: null };
  function filtry() {
    var opt = function (v, t, s) { return '<option value="' + esc(v) + '"' + (s === v ? ' selected' : '') + '>' + esc(t) + '</option>'; };
    var pr = (window.AktaStrona.pracownicy() || []).slice().sort(function (a, b) { return a.worker_name.localeCompare(b.worker_name, 'pl'); });
    return '<div class="box"><h2>Dziennik dostępu do akt</h2><p class="hint">Kto i kiedy oglądał, pobierał, dodawał, przenosił lub usuwał dokumenty akt — i czyje. Wpisy o podglądzie i pobraniu przechowujemy 3 lata, zapis zmian w aktach tak długo jak dokumentację. Przy usunięciu części D lub E dziennik nie pamięta treści kary ani wyniku kontroli.</p>' +
      '<div class="rfil dzf">' +
      '<div><label for="dzW">Pracownik</label><input type="search" id="dzW" list="dzWl" placeholder="wszyscy" value="' + esc(st.workerTxt) + '" autocomplete="off" /><datalist id="dzWl">' + pr.map(function (w) { return '<option value="' + esc(w.worker_name + (w.firma ? ' — ' + w.firma : '')) + '"></option>'; }).join('') + '</datalist></div>' +
      '<div><label for="dzK">Kto</label><select id="dzK">' + opt('', 'wszyscy', st.kto) + st.osobyKto.map(function (k) { return opt(k, k, st.kto); }).join('') + '</select></div>' +
      '<div><label for="dzA">Czynność</label><select id="dzA">' + opt('', 'wszystkie', st.akcja) + AKCJE.map(function (a) { return opt(a[0], a[1], st.akcja); }).join('') + '</select></div>' +
      '<div><label for="dzOd">Od</label><input type="date" id="dzOd" value="' + esc(st.od) + '" /></div>' +
      '<div><label for="dzDo">Do</label><input type="date" id="dzDo" value="' + esc(st.do) + '" /></div>' +
      '<div class="acts"><button type="button" class="mini ok" data-dz="pokaz">Pokaż</button><button type="button" class="mini" data-dz="csv">Pobierz CSV</button></div>' +
      '</div><div class="hint" id="dzMsg" role="status" style="margin:8px 0 0"></div></div>';
  }
  function tabela(l) {
    if (!l.length) return '<div class="empty">Brak wpisów dla tych filtrów.</div>';
    return '<div class="tablewrap"><table class="dzt"><thead><tr><th>Kiedy</th><th>Kto</th><th>Czynność</th><th>Pracownik</th><th>Dokumenty</th><th>Szczegóły</th></tr></thead><tbody>' +
      l.map(function (r) {
        return '<tr><td>' + esc(czas(r.at)) + '</td><td>' + esc(r.kto) + '</td><td><span class="pill ' + (KOLOR[r.akcja] || 'p-grey') + '">' + esc(r.opis) + '</span></td><td>' + osoby(r) + '</td><td class="dzd">' + dokumenty(r) + '</td><td class="dzd">' + esc(r.szczegoly) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  function czytajFiltry() {
    var el = st.el; if (!el || !el.querySelector('#dzOd')) return;
    st.od = el.querySelector('#dzOd').value; st.do = el.querySelector('#dzDo').value; st.kto = el.querySelector('#dzK').value; st.akcja = el.querySelector('#dzA').value;
    st.workerTxt = el.querySelector('#dzW').value.trim();
    // the name as typed or picked from the list ("Name — firm") -> the worker's id; an unknown name filters nothing
    var t = st.workerTxt.toLowerCase(), w = t ? (window.AktaStrona.pracownicy() || []).filter(function (x) { return (x.worker_name + (x.firma ? ' — ' + x.firma : '')).toLowerCase() === t || x.worker_name.toLowerCase() === t; })[0] : null;
    st.worker = w ? w.id : '';
    return !t || !!w;
  }
  function zapytanie() { return { od: st.od || null, do: st.do || null, worker_id: st.worker || null, kto: st.kto || null, akcja: st.akcja || null }; }
  async function pokaz() {
    if (czytajFiltry() === false) { st.el.querySelector('#dzMsg').textContent = 'Nie ma takiej osoby w Rejestrze — wybierz z listy.'; return; }
    st.el.querySelector('#dzMsg').textContent = 'Wczytuję…';
    var out = await wolaj(zapytanie());
    if (out.error) { st.el.querySelector('#dzMsg').textContent = 'Błąd: ' + out.error; return; }
    st.dane = out.wiersze; if (out.osoby_kto && out.osoby_kto.length > st.osobyKto.length) st.osobyKto = out.osoby_kto;
    rysuj(st.el);
    st.el.querySelector('#dzMsg').textContent = out.wiersze.length + ' wpisów' + (out.wiecej ? ' — pokazano najnowsze; zawęź daty, aby zobaczyć starsze.' : '.');
  }
  async function csv() {
    if (czytajFiltry() === false) return;
    st.el.querySelector('#dzMsg').textContent = 'Przygotowuję CSV…';
    var out = await wolaj(Object.assign(zapytanie(), { csv: true }));
    if (out.error) { st.el.querySelector('#dzMsg').textContent = 'Błąd: ' + out.error; return; }
    var a = document.createElement('a'), u = URL.createObjectURL(new Blob([out.csv], { type: 'text/csv;charset=utf-8' }));
    a.href = u; a.download = 'dziennik-akt-' + (st.od || 'poczatek') + '_' + (st.do || dzien(0)) + '.csv'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 5000);
    st.el.querySelector('#dzMsg').textContent = 'Pobrano CSV' + (out.wiecej ? ' (najnowsze wpisy — zawęź daty, aby objąć starsze).' : '.');
  }
  function rysuj(el) {
    var pierwszy = !st.el;
    st.el = el;
    if (pierwszy) { st.od = dzien(-30); st.do = dzien(0); }
    el.innerHTML = filtry() + '<div class="box rap">' + (st.dane ? tabela(st.dane) : '<div class="empty">Wczytuję…</div>') + '</div>';
    if (!el._dz) {
      el._dz = true;
      el.addEventListener('click', function (e) {
        var b = e.target.closest('[data-dz]'); if (b) return b.getAttribute('data-dz') === 'csv' ? csv() : pokaz();
        var o = e.target.closest('[data-osoba]'); if (o) { location.hash = '#teczki&w=' + o.getAttribute('data-osoba'); }
      });
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.closest('.dzf input')) { e.preventDefault(); pokaz(); } });
    }
    if (pierwszy) pokaz();
  }

  // ---------------- one worker's file (Teczki) ----------------
  async function historia(workerId, el, idz) {
    el.innerHTML = '<p class="hint">Wczytuję…</p>';
    var out = await wolaj({ worker_id: workerId, od: dzien(-366 * 3) });
    if (out.error) { el.innerHTML = '<p class="hint">Błąd: ' + esc(out.error) + '</p>'; return; }
    var l = out.wiersze || [];
    el.innerHTML = !l.length ? '<p class="hint">Brak wpisów — nikt jeszcze nie otwierał ani nie zmieniał tej teczki w portalu (wpisy od wdrożenia dziennika).</p>'
      : '<ul class="hl">' + l.slice(0, 60).map(function (r) {
        return '<li><span class="hc">' + esc(czas(r.at)) + '</span> <b>' + esc(r.kto) + '</b> <span class="pill ' + (KOLOR[r.akcja] || 'p-grey') + '">' + esc(r.opis) + '</span> ' + dokumenty(r) + (r.szczegoly ? ' <small>· ' + esc(r.szczegoly) + '</small>' : '') + '</li>';
      }).join('') + '</ul>' + (l.length > 60 || out.wiecej ? '<p class="hint">Pokazano 60 najnowszych. Pełna lista: zakładka „Dziennik dostępu”.</p>' : '');
    if (idz) el.onclick = function (e) { var o = e.target.closest('[data-osoba]'); if (o) idz('w|' + o.getAttribute('data-osoba')); };
  }

  window.AktaDziennik = { rysuj: rysuj, historia: historia };
})();
