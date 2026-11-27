/* Import pracowników — section "Zgodność z wFirma": the last comparison of the client firms' staff in wFirma (Kadry)
   with the Rejestr, made by the function `wfirma-zgodnosc` (supabase/functions/wfirma-zgodnosc). Read-only here: the summary of the
   last list (wfirma_migawki), its differences firm by firm (wfirma_roznice) and the state of the tasks they opened
   (portal_zadania). Rows are visible to Kadry staff with "Import pracowników" (row level security); the section stays
   hidden when there is nothing to show or no access. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function pl(d) { var p = String(d || '').slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : ''; }
  function plt(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  var RODZAJ = {
    brak_w_portalu: ['nie było w Rejestrze — dodano kartę', 'p-ok'], brak_w_wfirma: ['nie ma w wFirma', 'p-red'], koniec_w_wfirma: ['umowa w wFirma skończona', 'p-amber'],
    inna_firma: ['w wFirma w innej firmie', 'p-amber'], inna_data: ['inna data końca umowy', 'p-amber'], archiwum_aktywny: ['w Rejestrze w archiwum, w wFirma aktywny', 'p-grey'],
    organ: ['członek organu (nie pracownik)', 'p-grey'], umowa_nieznana: ['w wFirma bez umowy i dat — tylko w raporcie', 'p-grey'], firma_pusta: ['pusta lista w wFirma', 'p-red'],
  };
  var UMOWA = { P: 'umowa o pracę', Z: 'umowa zlecenie', D: 'umowa o dzieło', O: 'organ zarządzający', '?': 'umowa nieznana' };
  var dane = null, tylkoOtwarte = true, q = '';

  function okres(od, d) { return esc((od ? pl(od) : '?') + ' – ' + (d ? pl(d) : 'bezterminowo')); }
  function wiersz(r, zad) {
    var rd = RODZAJ[r.rodzaj] || [r.rodzaj, 'p-grey'], z = r.zadanie_klucz ? zad[r.zadanie_klucz] : null;
    var wf = r.wf ? 'wFirma: ' + esc(UMOWA[r.wf.umowa] || '') + ', ' + okres(r.wf.od, r.wf.do) : '';
    var po = r.portal ? 'Rejestr: ' + esc(r.portal.status) + ', ' + okres(r.portal.u_od, r.portal.bezterminowo ? null : r.portal.u_do) : '';
    var akcje = [];
    if (r.worker_id) akcje.push('<a class="mini" href="kontrola.html#w=' + esc(r.worker_id) + '">Karta</a>');
    if (z) akcje.push('<span class="pill ' + (z.status === 'zrobione' ? 'p-ok' : z.status === 'anulowane' ? 'p-grey' : 'p-amber') + '">zadanie: ' + (z.status === 'zrobione' ? 'zamknięte' : z.status === 'anulowane' ? 'anulowane' : 'otwarte') + '</span><a class="mini" href="zadania.html">Zadania</a>');
    return '<div class="wfz-r"><div class="n"><b>' + esc(r.osoba || '—') + '</b> <span class="pill ' + rd[1] + '">' + esc(rd[0]) + '</span>' +
      '<small>' + [wf, po].filter(Boolean).join(' · ') + '</small>' + (r.wynik ? '<small>' + esc(r.wynik) + (z && z.assignee ? ' · ' + esc(z.assignee) : '') + '</small>' : z && z.assignee ? '<small>dla: ' + esc(z.assignee) + '</small>' : '') + '</div>' +
      '<div class="a">' + akcje.join('') + '</div></div>';
  }
  function otwarta(r, zad) {
    if (r.dzialanie === 'karta') return false;            // done at once
    if (r.dzialanie === 'tylko_raport') return r.rodzaj === 'firma_pusta';
    var z = zad[r.zadanie_klucz];
    return !z || z.status === 'nowe' || z.status === 'w_toku';
  }
  function rysuj() {
    var el = $('wfzBody');
    if (!dane) return;
    var m = dane.m, p = m.podsumowanie || {}, ile = p.roznic || {}, zad = dane.zad;
    var lista = dane.r.filter(function (r) { return (!tylkoOtwarte || otwarta(r, zad)) && (!q || (String(r.osoba || '') + ' ' + (r.firma || '') + ' ' + r.nip).toLowerCase().indexOf(q) !== -1); });
    var firmy = {}, kol = [];
    lista.forEach(function (r) { var k = r.nip; if (!firmy[k]) { firmy[k] = { nip: r.nip, firma: r.firma, r: [] }; kol.push(firmy[k]); } firmy[k].r.push(r); });
    kol.sort(function (a, b) { return String(a.firma || a.nip).localeCompare(String(b.firma || b.nip), 'pl'); });
    var otw = dane.r.filter(function (r) { return otwarta(r, zad); }).length;
    el.innerHTML = '<p class="hint" style="margin:0">Ostatnie porównanie: lista z wFirma z ' + plt(m.pobrano_at) + ', wczytana ' + plt(m.wczytano_at) + ' · firm: ' + m.firm + ' · pozycji w wFirma: ' + m.osob + '.</p>' +
      '<div class="wfz-sum">' + Object.keys(RODZAJ).filter(function (k) { return ile[k]; }).map(function (k) { return '<span class="pill ' + RODZAJ[k][1] + '">' + RODZAJ[k][0] + ': ' + ile[k] + '</span>'; }).join('') +
      (p.utworzono_kart ? '<span class="pill p-navy">nowe karty w tym porównaniu: ' + p.utworzono_kart + '</span>' : '') + (p.zamknij ? '<span class="pill p-ok">zadania zamknięte (rozwiązane): ' + p.zamknij + '</span>' : '') + '</div>' +
      '<div class="wfz-tools"><label><input type="checkbox" id="wfzOtw"' + (tylkoOtwarte ? ' checked' : '') + ' /> tylko do wyjaśnienia (' + otw + ')</label><input type="search" id="wfzQ" placeholder="Szukaj: osoba, firma, NIP…" value="' + esc(q) + '" aria-label="Szukaj w różnicach" /></div>' +
      (kol.length ? kol.map(function (f) {
        return '<div class="wfz-f"><b>' + esc(f.firma || 'firma spoza Bazy klientów') + '</b><small>NIP ' + esc(f.nip) + ' · ' + f.r.length + '</small>' + f.r.map(function (r) { return wiersz(r, zad); }).join('') + '</div>';
      }).join('') : '<div class="hint" style="padding:10px 0">' + (tylkoOtwarte ? 'Nic nie czeka na wyjaśnienie.' : 'Brak różnic.') + '</div>');
  }
  document.addEventListener('change', function (e) { if (e.target && e.target.id === 'wfzOtw') { tylkoOtwarte = e.target.checked; rysuj(); } });
  document.addEventListener('input', function (e) { if (e.target && e.target.id === 'wfzQ') { q = e.target.value.toLowerCase().trim(); rysuj(); var i = $('wfzQ'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } } });

  function komunikat(t) { var b = $('wfzBody'); if (b) b.innerHTML = '<div class="hint">' + t + '</div>'; }
  var proby = 0;
  async function wczytaj() {
    if (!$('wfz')) return;
    // the page restores the login after DOMContentLoaded: wait for the session, otherwise RLS answers as anonymous
    var s = window.sb ? await window.sb.auth.getSession() : null;
    if (!s || !s.data || !s.data.session) { if (++proby < 40) setTimeout(wczytaj, 250); return; }
    var m = await window.sb.from('wfirma_migawki').select('id,wczytano_at,pobrano_at,kto,firm,osob,podsumowanie').order('wczytano_at', { ascending: false }).limit(1);
    if (m.error) return; // no access (kadry.import) — the section stays hidden
    if (!m.data || !m.data.length) { $('wfz').hidden = false; komunikat('Porównania z wFirma jeszcze nie było.'); return; }
    var r = await window.sb.from('wfirma_roznice').select('nip,firma,rodzaj,osoba,worker_id,wf,portal,dzialanie,zadanie_klucz,wynik').eq('migawka_id', m.data[0].id).limit(5000);
    if (r.error) { $('wfz').hidden = false; komunikat('Nie udało się wczytać różnic: ' + esc(r.error.message)); return; }
    var klucze = (r.data || []).map(function (x) { return x.zadanie_klucz; }).filter(Boolean), zad = {};
    for (var i = 0; i < klucze.length; i += 100) {
      var z = await window.sb.from('portal_zadania').select('klucz,status,assignee').in('klucz', klucze.slice(i, i + 100));
      (z.data || []).forEach(function (x) { zad[x.klucz] = x; });
    }
    dane = { m: m.data[0], r: r.data || [], zad: zad };
    $('wfz').hidden = false;
    rysuj();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wczytaj); else wczytaj();
})();
