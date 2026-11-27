/* Akta osobowe: scans of paper personnel files, filed by firm, worker and part of the file.
   A scan goes to the private bucket akta-osobowe, a row to akta_dokumenty, and the `akta`
   edge function reads it and proposes where it belongs. Sure matches are filed at once;
   the rest wait in "Do sprawdzenia" for a person. A filed file of one person holding several documents is cut
   into one file per document by the `skany` function (action rozdziel); the original stays, hidden (status zrodlo).
   Tabs (remembered in the address, #teczki …): Teczki — the explorer: tree Firma → Pracownik → Część with the
   state of each file (completeness from `skany`), the documents of the chosen part in the order of § 4 ust. 1 of
   the regulation (by date, numbered), and the viewer (akta-podglad.js); Do sprawdzenia — uploads and the inbox of
   scans sent through a link; Kompletność; Link i ustawienia and Raport skanowania for an administrator
   (the last three are drawn by akta-skany.js / akta-raport.js). */
(function () {
  'use strict';
  var FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/akta';
  var SKANY = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/skany';
  var KL = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/klienci-list';
  var T = 'akta_dokumenty', BUCKET = 'akta-osobowe', MAX = 24 * 1024 * 1024;
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function pl(iso) { var p = (iso || '').slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : ''; }
  function norm(s) { return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l'); }
  var PARTS = { A: 'A — ubieganie się o zatrudnienie, badania lekarskie', B: 'B — nawiązanie i przebieg zatrudnienia', C: 'C — ustanie zatrudnienia', D: 'D — kary porządkowe', E: 'E — kontrola trzeźwości', Z: 'Z — dokumenty zleceniobiorcy (poza aktami osobowymi)' };
  var KROTKO = { A: 'A — zatrudnienie, badania', B: 'B — przebieg zatrudnienia', C: 'C — ustanie zatrudnienia', D: 'D — kary porządkowe', E: 'E — kontrola trzeźwości', Z: 'Z — zlecenie' };
  var ST = { nowy: ['czeka na odczyt', 'p-grey'], analiza: ['odczytuję…', 'p-navy'], przypisany: ['przypisany', 'p-ok'], do_sprawdzenia: ['do sprawdzenia', 'p-amber'], blad: ['błąd odczytu', 'p-red'] };
  var STAN = { ok: 'komplet', brak: 'braki', konczy: 'kończy się (≤ 30 dni)', niewazny: 'nieważny dokument', pusta: 'bez skanów' };
  var STAN_POZ = { jest: 'jest', brak: 'brak', niewazny: 'nieważny', konczy_sie: 'kończy się' };
  var TABS = [['teczki', 'Teczki'], ['sprawdzenie', 'Do sprawdzenia'], ['kompletnosc', 'Kompletność'], ['ustawienia', 'Link i ustawienia'], ['raport', 'Raport skanowania']];

  var rows = [], workers = [], kompl = null, tab = 'teczki', me = '', editing = null, picked = null, zHasha = false, wanted = null;
  var ex = { q: '', braki: false, terminy: false, open: {}, sel: null, lista: [], otwarty: null };

  // Uprawnienia szczegółowe (portal-shell.js: PortalUpr): buttons of a switched-off function carry data-upr and are
  // hidden by the shell; the page asks before what it does on its own
  function uprMoze(k) { return !window.PortalUpr || window.PortalUpr.moze(k); }
  async function token() { var s = await window.sb.auth.getSession(); return s && s.data && s.data.session ? s.data.session.access_token : ''; }
  async function wolaj(url, body) {
    var res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + await token() }, body: JSON.stringify(body) });
    return res.json().catch(function () { return {}; });
  }
  function recognise(id) { return wolaj(FN, { action: 'rozpoznaj', id: id }); }
  // a filed file with several documents inside: one file per document (when the setting says so; no new reading)
  async function rozdziel(r) {
    if (!r || r.status !== 'przypisany' || r.rodzic || (r.spis || []).length < 2 || r.mime !== 'application/pdf') return null;
    var out = await wolaj(SKANY, { action: 'rozdziel', id: r.id });
    if (out && out.stan === 'podzielono') { await przeladuj(); }
    return out;
  }
  async function refreshRow(id) {
    var r = await window.sb.from(T).select('*').eq('id', id).single();
    if (r.data) { var i = rows.findIndex(function (x) { return x.id === id; }); if (i >= 0) rows[i] = r.data; else rows.unshift(r.data); }
    render();
    return r.data;
  }
  async function przeladuj() {
    var r = await window.sb.from(T).select('*').order('created_at', { ascending: false }).limit(5000);
    if (!r.error) rows = r.data || [];
    await wczytajKompl();
    render();
  }
  async function wczytajKompl() {
    try { var k = await wolaj(SKANY, { action: 'kompletnosc', pelna: true }); kompl = k && k.firmy ? k : kompl; } catch (e) { /* the tree works without the marks */ }
  }

  // ---------------- upload ----------------
  var queue = [], running = 0;
  function drawQueue() {
    $('queue').innerHTML = queue.slice(-12).map(function (x) { return '<div class="q"><span>' + esc(x.name) + '</span><span class="pill ' + x.cls + '">' + esc(x.state) + '</span></div>'; }).join('');
  }
  function pump() {
    while (running < 2) {
      var job = queue.filter(function (x) { return x.state === 'w kolejce'; })[0];
      if (!job) return;
      running++; run(job).then(function () { running--; drawQueue(); pump(); });
    }
  }
  async function run(job) {
    var set = function (state, cls) { job.state = state; job.cls = cls || 'p-grey'; drawQueue(); };
    try {
      set('wysyłam…', 'p-navy');
      var id = crypto.randomUUID();
      var safe = job.file.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.\-]+/g, '_').slice(-80) || 'skan';
      var path = id + '/' + safe;
      var mime = job.file.type || (/\.pdf$/i.test(job.file.name) ? 'application/pdf' : 'image/jpeg');
      var up = await window.sb.storage.from(BUCKET).upload(path, job.file, { contentType: mime, upsert: false });
      if (up.error) throw new Error(up.error.message);
      var ins = await window.sb.from(T).insert({ id: id, path: path, nazwa: job.file.name.slice(0, 200), rozmiar: job.file.size, mime: mime, uploaded_by: me, nip: job.nip || null, firma: job.firma || null }).select().single();
      if (ins.error) throw new Error(ins.error.message);
      rows.unshift(ins.data); render();
      // reading by AI switched off for this account: the scan waits to be described by hand
      if (!uprMoze('kadry.akta.ai')) { set(uprMoze('kadry.akta.edycja') ? 'dodany — przypisz ręcznie' : 'dodany — czeka na przypisanie', 'p-amber'); return; }
      set('odczytuję…', 'p-navy');
      var out = await recognise(id);
      var r = await refreshRow(id);
      if (out.error) set('błąd odczytu', 'p-red');
      else if (out.status === 'przypisany') {
        set('przypisany', 'p-ok');
        var p = await rozdziel(r);
        if (p && p.stan === 'podzielono') set('przypisany — podzielono na ' + p.czesci + ' dok.', 'p-ok');
      } else set('do sprawdzenia', 'p-amber');
    } catch (e) { set('błąd: ' + (e.message || e), 'p-red'); }
  }
  function addFiles(list) {
    var sel = $('hintFirm'), nip = sel.value, firma = nip ? sel.options[sel.selectedIndex].textContent : '';
    var skipped = 0;
    Array.prototype.forEach.call(list, function (f) {
      // what the bucket takes: PDF and JPG / PNG / WEBP / GIF (not HEIC — the reader cannot open it)
      if (f.size > MAX || !(/^image\/(jpeg|png|webp|gif)$/.test(f.type) || f.type === 'application/pdf' || /\.pdf$/i.test(f.name))) { skipped++; return; }
      queue.push({ file: f, name: f.name, state: 'w kolejce', cls: 'p-grey', nip: nip, firma: firma });
    });
    $('upMsg').textContent = skipped ? skipped + ' plik(ów) pominięto — przyjmujemy PDF oraz zdjęcia JPG, PNG i WEBP do 24 MB (zdjęcie HEIC z iPhone’a zapisz najpierw jako JPG albo PDF).' : '';
    drawQueue(); pump();
  }
  var drop = $('drop');
  drop.addEventListener('click', function () { $('file').click(); });
  $('file').addEventListener('change', function () { addFiles(this.files); this.value = ''; });
  ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
  drop.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });

  // ---------------- tabs ----------------
  function S() { return window.AktaSkany; }
  function widoczne() {
    var s = S(), inf = s && s.info ? s.info() : { dostep: false, admin: false };
    return TABS.filter(function (t) {
      if (t[0] === 'kompletnosc') return !!s;
      if (t[0] === 'ustawienia') return inf.admin;
      if (t[0] === 'raport') return inf.admin && !!window.AktaRaport;
      return true;
    });
  }
  function doSprawdzenia() { return rows.filter(function (r) { return r.status !== 'przypisany' && r.status !== 'zrodlo'; }); }
  function render() {
    var tabs = widoczne();
    // a tab asked for in the address (admin tabs appear only once the account is known) is kept until it shows up
    if (zHasha && wanted && tabs.some(function (t) { return t[0] === wanted; })) { tab = wanted; wanted = null; }
    if (!tabs.some(function (t) { return t[0] === tab; })) tab = 'teczki';
    var s = S(), z = s ? s.zakladki() : [], ile = function (k) { var x = z.filter(function (t) { return t[0] === k; })[0]; return x ? x[2] : 0; };
    var liczby = { teczki: '', sprawdzenie: doSprawdzenia().length + (Number(ile('skany')) || 0), kompletnosc: '', ustawienia: '', raport: '' };
    $('tabs').innerHTML = tabs.map(function (t) {
      return '<button type="button" role="tab" id="tab-' + t[0] + '" aria-controls="p-' + t[0] + '" aria-selected="' + (tab === t[0]) + '" data-t="' + t[0] + '" class="' + (tab === t[0] ? 'on' : '') + '">' + t[1] + (liczby[t[0]] ? '<b>' + liczby[t[0]] + '</b>' : '') + '</button>';
    }).join('');
    TABS.forEach(function (t) { var p = $('p-' + t[0]); if (p) p.hidden = t[0] !== tab; });
    if (tab === 'teczki') rysujTeczki();
    else if (tab === 'sprawdzenie') rysujSprawdzenie();
    else if (tab === 'kompletnosc' && s) s.rysuj('kompl', $('komplList'));
    else if (tab === 'raport' && s) s.rysuj('raport', $('raportList'));
  }
  function ustawTab(t, cicho) {
    if (tab !== t && window.AktaPodglad && window.AktaPodglad.otwarty()) window.AktaPodglad.zamknij();
    tab = t;
    if (!cicho) { try { history.replaceState(null, '', '#' + t + (t === 'teczki' && ex.sel && ex.sel.w ? '&w=' + ex.sel.w : '')); } catch (e) { location.hash = t; } }
    render();
  }
  $('tabs').addEventListener('click', function (e) { var b = e.target.closest('[data-t]'); if (b) ustawTab(b.getAttribute('data-t')); });
  $('tabs').addEventListener('keydown', function (e) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    var l = widoczne().map(function (t) { return t[0]; }), i = l.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : -1);
    ustawTab(l[(i + l.length) % l.length]); var b = $('tab-' + tab); if (b) b.focus();
  });
  window.addEventListener('hashchange', function () { var h = czytajHash(); if (h.tab && h.tab !== tab) { tab = h.tab; if (h.w) ex.sel = { w: h.w }; render(); } });
  function czytajHash() {
    var m = /^#([a-z]+)(?:&w=([0-9a-f-]{36}))?/i.exec(location.hash || '');
    return m && TABS.some(function (t) { return t[0] === m[1]; }) ? { tab: m[1], w: m[2] || null } : {};
  }

  // ---------------- Do sprawdzenia ----------------
  function docRow(r) {
    var st = ST[r.status] || [r.status, 'p-grey'];
    var inside = (r.spis || []).length > 1 ? (r.spis || []).map(function (d) { return 's. ' + esc(d.strony) + ': ' + esc(d.rodzaj) + ' [' + esc(d.czesc) + ']'; }).join(' · ') : '';
    return '<div class="doc" data-id="' + r.id + '"><div class="n"><b>' + esc(r.rodzaj || r.nazwa) + '</b>' +
      '<small>' + esc(r.worker_name || 'osoba nierozpoznana') + (r.firma ? ' · ' + esc(r.firma) : '') + (r.czesc ? ' · część ' + esc(r.czesc) : '') + '</small>' +
      '<small>' + [r.data_dok && 'z dnia ' + pl(r.data_dok), r.strony && r.strony + ' str.', 'plik: ' + esc(r.nazwa), 'wgrano ' + pl(r.created_at)].filter(Boolean).join(' · ') + '</small>' +
      (inside ? '<small>W środku: ' + inside + '</small>' : '') + (r.uwagi ? '<small style="color:#92400e">Uwaga: ' + esc(r.uwagi) + '</small>' : '') + '</div>' +
      '<div class="acts"><span class="pill ' + st[1] + '">' + st[0] + '</span><button type="button" class="mini" data-a="view">Zobacz</button>' +
      '<button type="button" class="mini' + (r.status === 'do_sprawdzenia' || r.status === 'blad' ? ' ok' : '') + '" data-a="edit" data-upr="kadry.akta.edycja">Przypisz</button>' +
      (r.status === 'blad' || r.status === 'nowy' ? '<button type="button" class="mini" data-a="again" data-upr="kadry.akta.ai">Odczytaj ponownie</button>' : '') +
      '<button type="button" class="mini del" data-a="del" data-upr="kadry.akta.usun">Usuń</button></div></div>';
  }
  function rysujSprawdzenie() {
    var l = doSprawdzenia();
    $('sprList').innerHTML = l.length ? '<div class="box"><h2>Wgrane na tej stronie — do sprawdzenia (' + l.length + ')</h2>' + l.slice(0, 300).map(docRow).join('') + '</div>' : '';
    var s = S(), inf = s && s.info ? s.info() : {};
    if (s && inf.dostep) s.rysuj('skany', $('skList'));
    else $('skList').innerHTML = l.length ? '' : '<div class="empty">Nic nie czeka na sprawdzenie.</div>';
  }
  $('sprList').addEventListener('click', async function (e) {
    var b = e.target.closest('[data-a]'); if (!b) return;
    var id = b.closest('[data-id]').getAttribute('data-id'), r = rows.filter(function (x) { return x.id === id; })[0], a = b.getAttribute('data-a');
    if (a === 'view') return zobaczWOknie(r);
    if (a === 'del') return usun(r);
    if (a === 'again') { b.disabled = true; b.textContent = 'Odczytuję…'; await recognise(id); var nr = await refreshRow(id); return rozdziel(nr); }
    if (a === 'edit') openEdit(r);
  });
  async function zobaczWOknie(r) {
    var okno = window.open('', '_blank'); // opened before the request, or the browser blocks it
    var s = await window.sb.storage.from(BUCKET).createSignedUrl(r.path, 300);
    if (s.error) { if (okno) okno.close(); return alert('Nie udało się otworzyć pliku: ' + s.error.message); }
    if (okno) { okno.opener = null; okno.location = s.data.signedUrl; }
  }
  async function usun(r) {
    if (!confirm('Usunąć dokument „' + (r.rodzaj || r.nazwa) + '” z portalu? Tej operacji nie można cofnąć.')) return;
    if (window.AktaPodglad && ex.otwarty === r.id) window.AktaPodglad.zamknij();
    await window.sb.storage.from(BUCKET).remove([r.path]);
    var d = await window.sb.from(T).delete().eq('id', r.id);
    if (d.error) return alert('Błąd: ' + d.error.message);
    rows = rows.filter(function (x) { return x.id !== r.id; }); render();
  }

  // ---------------- Teczki: the model ----------------
  var WAGA = { niewazny: 4, brak: 3, konczy: 2, ok: 1, pusta: 0 };
  function gorszy(a, b) { return (WAGA[a] || 0) >= (WAGA[b] || 0) ? a : b; }
  function stanPozycji(pz) {
    if (pz.some(function (x) { return x.stan === 'niewazny'; })) return 'niewazny';
    if (pz.some(function (x) { return x.poziom === 'wymagany' && x.stan === 'brak'; })) return 'brak';
    if (pz.some(function (x) { return x.stan === 'konczy_sie'; })) return 'konczy';
    return 'ok';
  }
  // § 4 ust. 1: within a part by date, undated after them, ties in the order of the file
  function porzadek(l) {
    var od = function (d) { return Number(String(d.zakres || '').split('-')[0]) || 0; };
    return l.slice().sort(function (a, b) {
      return (a.data_dok ? 0 : 1) - (b.data_dok ? 0 : 1) || String(a.data_dok || '').localeCompare(String(b.data_dok || '')) || String(a.created_at || '').localeCompare(String(b.created_at || '')) || od(a) - od(b);
    });
  }
  function model() {
    var firmy = {}, lista = [];
    function firma(nip, nazwa) {
      var k = (nip || '').replace(/\D/g, '') || 'n:' + (nazwa || '—');
      if (!firmy[k]) { firmy[k] = { key: k, nip: /^\d{10}$/.test(k) ? k : '', nazwa: nazwa || '—', w: {} }; lista.push(firmy[k]); }
      if (nazwa && firmy[k].nazwa === '—') firmy[k].nazwa = nazwa;
      return firmy[k];
    }
    function osoba(f, id, nazwa) { if (!f.w[id]) f.w[id] = { id: id, fkey: f.key, nazwa: nazwa || '—', docs: [], zrodla: [], k: null }; return f.w[id]; }
    ((kompl && kompl.firmy) || []).forEach(function (kf) { var f = firma(kf.nip, kf.firma); kf.osoby.forEach(function (o) { osoba(f, o.id, o.osoba).k = o; }); });
    rows.forEach(function (r) {
      if (r.status !== 'przypisany' && r.status !== 'zrodlo') return;
      var w = osoba(firma(r.nip, r.firma), r.worker_id || 'n:' + (r.worker_name || '—'), r.worker_name);
      (r.status === 'zrodlo' ? w.zrodla : w.docs).push(r);
    });
    lista.forEach(function (f) {
      f.osoby = Object.keys(f.w).map(function (k) { return f.w[k]; }).sort(function (a, b) { return a.nazwa.localeCompare(b.nazwa, 'pl'); });
      f.osoby.forEach(function (w) {
        var umowa = w.k ? w.k.umowa : '', pz = w.k ? w.k.pozycje : [];
        w.czesci = Object.keys(PARTS).filter(function (p) {
          if (w.docs.some(function (d) { return (d.czesc || 'B') === p; })) return true;
          if (umowa === 'praca') return p !== 'Z';
          if (umowa === 'zlecenie') return p === 'Z';
          return pz.some(function (x) { return x.czesc === p; });
        }).map(function (p) {
          var docs = porzadek(w.docs.filter(function (d) { return (d.czesc || 'B') === p; })), pp = pz.filter(function (x) { return x.czesc === p; });
          return { cz: p, docs: docs, pozycje: pp, stan: pp.length ? stanPozycji(pp) : docs.length ? 'ok' : '' };
        });
        w.stan = !w.k ? '' : !w.k.dokumentow && !w.docs.length ? 'pusta' : stanPozycji(pz);
        w.terminy = pz.some(function (x) { return x.stan === 'konczy_sie' || x.stan === 'niewazny'; });
        w.braki = pz.some(function (x) { return x.stan !== 'jest' && (x.poziom === 'wymagany' || x.stan === 'niewazny' || x.stan === 'konczy_sie'); }) || w.stan === 'pusta';
        var szukaj = [f.nazwa, f.nip, w.nazwa].concat(w.docs.map(function (d) { return [d.rodzaj, d.nazwa, (d.spis && d.spis[0] && d.spis[0].typ) || ''].join(' '); })).join(' ');
        w.tekst = norm(szukaj);
      });
      f.stan = f.osoby.reduce(function (s, w) { return w.stan ? gorszy(s, w.stan) : s; }, '');
    });
    return lista.sort(function (a, b) { return a.nazwa.localeCompare(b.nazwa, 'pl'); });
  }
  function pasuje(w) {
    if (ex.braki && !w.braki) return false;
    if (ex.terminy && !w.terminy) return false;
    return !ex.q || ex.q.split(/\s+/).every(function (s) { return w.tekst.indexOf(s) !== -1; });
  }
  function trafiaDok(d) { if (!ex.q) return false; var t = norm([d.rodzaj, d.nazwa, (d.spis && d.spis[0] && d.spis[0].typ) || ''].join(' ')); return ex.q.split(/\s+/).some(function (s) { return t.indexOf(s) !== -1; }); }

  // ---------------- Teczki: the tree ----------------
  var M = [];
  function mk(s, tytul) { return s ? '<i class="mk ' + s + '" title="' + esc(tytul || STAN[s]) + '" aria-hidden="true"></i>' : '<i class="mk" style="visibility:hidden" aria-hidden="true"></i>'; }
  function selKey() { var s = ex.sel; return !s ? '' : s.p ? 'p|' + s.w + '|' + s.p : s.w ? 'w|' + s.w : 'f|' + s.f; }
  function rysujTeczki() {
    M = model();
    var filtr = !!(ex.q || ex.braki || ex.terminy);
    // the first time: firms open when there are few; a person asked for in the address is shown
    if (ex.open._init !== true) { ex.open._init = true; if (M.length <= 4) M.forEach(function (f) { ex.open['f|' + f.key] = true; }); }
    if (ex.sel && ex.sel.w && !ex.sel.f) { M.forEach(function (f) { if (f.w[ex.sel.w]) { ex.sel.f = f.key; ex.open['f|' + f.key] = true; ex.open['w|' + ex.sel.w] = true; } }); }
    var h = [], sk = selKey();
    M.forEach(function (f) {
      var os = f.osoby.filter(pasuje);
      if (filtr && !os.length && !(ex.q && norm(f.nazwa + ' ' + f.nip).indexOf(ex.q) !== -1)) return;
      var fo = !!ex.open['f|' + f.key] || (filtr && os.length > 0), fk = 'f|' + f.key;
      h.push('<div class="ti l1' + (sk === fk ? ' on' : '') + '" role="treeitem" aria-level="1" aria-expanded="' + fo + '" aria-selected="' + (sk === fk) + '" tabindex="-1" data-tk="' + esc(fk) + '"><span class="tw">' + (fo ? '▾' : '▸') + '</span>' + mk(f.stan) + '<span class="tn">' + esc(f.nazwa) + '</span><span class="tc">' + os.length + ' os.</span></div>');
      if (!fo) return;
      os.forEach(function (w) {
        var wk = 'w|' + w.id, wo = !!ex.open[wk];
        h.push('<div class="ti l2' + (sk === wk ? ' on' : '') + '" role="treeitem" aria-level="2" aria-expanded="' + wo + '" aria-selected="' + (sk === wk) + '" tabindex="-1" data-tk="' + esc(wk) + '" data-f="' + esc(f.key) + '"><span class="tw">' + (w.czesci.length ? (wo ? '▾' : '▸') : '') + '</span>' + mk(w.stan) + '<span class="tn">' + esc(w.nazwa) + (w.k && w.k.status === 'archiwum' ? ' <small>(archiwum)</small>' : '') + '</span><span class="tc">' + w.docs.length + '</span></div>');
        if (!wo) return;
        w.czesci.forEach(function (c) {
          var pk = 'p|' + w.id + '|' + c.cz;
          h.push('<div class="ti l3' + (sk === pk ? ' on' : '') + '" role="treeitem" aria-level="3" aria-selected="' + (sk === pk) + '" tabindex="-1" data-tk="' + esc(pk) + '" data-f="' + esc(f.key) + '"><span class="tw"></span>' + mk(c.stan) + '<span class="tn">' + esc(KROTKO[c.cz]) + '</span><span class="tc">' + c.docs.length + '</span></div>');
        });
      });
    });
    var tree = $('tree');
    tree.innerHTML = h.length ? h.join('') : '<div class="empty">' + (filtr ? 'Nic nie pasuje do wyszukiwania i filtrów.' : 'Nie ma jeszcze przypisanych dokumentów.') + '</div>';
    // roving focus: one item of the tree takes Tab
    var on = tree.querySelector('.ti.on') || tree.querySelector('.ti');
    if (on) on.setAttribute('tabindex', '0');
    rysujPrawy();
  }
  function znajdz(sel) {
    var f = null, w = null;
    M.forEach(function (x) { if (sel.f && x.key === sel.f) f = x; if (sel.w && x.w[sel.w]) { f = x; w = x.w[sel.w]; } });
    return { f: f, w: w, c: w && sel.p ? w.czesci.filter(function (c) { return c.cz === sel.p; })[0] : null };
  }
  function wybierz(k, f, fokus) {
    var p = k.split('|');
    ex.sel = p[0] === 'f' ? { f: p[1] } : p[0] === 'w' ? { f: f, w: p[1] } : { f: f, w: p[1], p: p[2] };
    if (window.AktaPodglad && window.AktaPodglad.otwarty()) window.AktaPodglad.zamknij();
    try { history.replaceState(null, '', '#teczki' + (ex.sel.w ? '&w=' + ex.sel.w : '')); } catch (e) { /* the address stays */ }
    rysujTeczki();
    if (fokus) { var el = $('tree').querySelector('[data-tk="' + CSS.escape(k) + '"]'); if (el) el.focus(); }
    // on a phone the documents are below the tree: bring them into view
    if (!fokus && window.matchMedia('(max-width:860px)').matches) $('exR').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function przelacz(k) { ex.open[k] = !ex.open[k]; }
  $('tree').addEventListener('click', function (e) {
    var it = e.target.closest('.ti'); if (!it) return;
    var k = it.getAttribute('data-tk');
    if (e.target.closest('.tw') || (k[0] !== 'p' && selKey() === k)) przelacz(k);
    else if (k[0] !== 'p' && !ex.open[k]) ex.open[k] = true;
    wybierz(k, it.getAttribute('data-f'), false);
  });
  $('tree').addEventListener('keydown', function (e) {
    var it = e.target.closest('.ti'); if (!it) return;
    var all = Array.prototype.slice.call($('tree').querySelectorAll('.ti')), i = all.indexOf(it), k = it.getAttribute('data-tk');
    var idz = function (el) { if (el) wybierz(el.getAttribute('data-tk'), el.getAttribute('data-f'), true); };
    if (e.key === 'ArrowDown') { e.preventDefault(); idz(all[i + 1]); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); idz(all[i - 1]); }
    else if (e.key === 'Home') { e.preventDefault(); idz(all[0]); }
    else if (e.key === 'End') { e.preventDefault(); idz(all[all.length - 1]); }
    else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (k[0] !== 'p' && !ex.open[k]) { ex.open[k] = true; wybierz(k, it.getAttribute('data-f'), true); } else idz(all[i + 1]);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (k[0] !== 'p' && ex.open[k]) { ex.open[k] = false; wybierz(k, it.getAttribute('data-f'), true); return; }
      var lvl = Number(it.getAttribute('aria-level'));
      for (var j = i - 1; j >= 0; j--) if (Number(all[j].getAttribute('aria-level')) < lvl) return idz(all[j]);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (k[0] !== 'p') { przelacz(k); wybierz(k, it.getAttribute('data-f'), true); }
      else { var pierwszy = ex.lista[0]; if (pierwszy) otworzDok(pierwszy.id); }
    }
  });
  $('exQ').addEventListener('input', function () { ex.q = norm(this.value.trim()); rysujTeczki(); });
  $('fBraki').addEventListener('change', function () { ex.braki = this.checked; rysujTeczki(); });
  $('fTerminy').addEventListener('change', function () { ex.terminy = this.checked; rysujTeczki(); });

  // ---------------- Teczki: the right pane ----------------
  function wiersz(d, nr) {
    var sp = (d.spis && d.spis[0]) || {}, wazny = sp.wazny_do && /^\d{4}-\d{2}-\d{2}$/.test(sp.wazny_do) ? sp.wazny_do : '';
    var dzis = (kompl && kompl.dzis) || new Date().toISOString().slice(0, 10), dni = wazny ? Math.round((Date.parse(wazny) - Date.parse(dzis)) / 86400000) : null;
    var termin = wazny ? '<span class="pill ' + (dni < 0 ? 'p-red' : dni <= 30 ? 'p-amber' : 'p-grey') + '">ważny do ' + pl(wazny) + '</span>' : '';
    return '<div class="dr' + (ex.otwarty === d.id ? ' on' : '') + (trafiaDok(d) ? ' hit' : '') + '" data-id="' + d.id + '" tabindex="0" role="button" aria-label="Otwórz: ' + esc(d.rodzaj || d.nazwa) + '">' +
      '<span class="nr">' + nr + '.</span><div class="n"><b>' + esc(d.rodzaj || d.nazwa) + '</b><small>' + [d.data_dok ? 'z dnia ' + pl(d.data_dok) : 'bez daty', d.strony && d.strony + ' str.', d.uwagi && esc(d.uwagi)].filter(Boolean).join(' · ') + '</small></div>' +
      termin + '<span class="acts"><button type="button" class="mini" data-d="pobierz" title="Pobierz">Pobierz</button><button type="button" class="mini" data-d="edit" data-upr="kadry.akta.edycja">Zmień</button><button type="button" class="mini del" data-d="del" data-upr="kadry.akta.usun">Usuń</button></span></div>';
  }
  function braki(pz) {
    var l = pz.filter(function (x) { return x.stan !== 'jest' && (x.poziom === 'wymagany' || x.stan !== 'brak'); });
    return l.length ? '<ul class="gaps">' + l.map(function (x) {
      return '<li><span class="pill ' + (x.stan === 'konczy_sie' ? 'p-amber' : 'p-red') + '">' + STAN_POZ[x.stan] + '</span>' + esc(x.nazwa) + (x.czesc ? ' (część ' + esc(x.czesc) + ')' : '') + (x.wazny_do ? ' — do ' + pl(x.wazny_do) : '') + '</li>';
    }).join('') + '</ul>' : '';
  }
  function rysujPrawy() {
    var head = $('exHead'), body = $('exDocs');
    if (!ex.sel) {
      ex.lista = [];
      head.innerHTML = '<h2>Teczki pracowników</h2><p class="hint">Wybierz firmę, pracownika albo część akt po lewej (strzałki ↑ ↓ ← → też działają). Dokument otwiera się w podglądzie poniżej; ← → przechodzą do poprzedniego i następnego dokumentu.</p>';
      body.innerHTML = ''; return;
    }
    var z = znajdz(ex.sel);
    if (!z.f) { ex.sel = null; return rysujPrawy(); }
    var crumb = '<p class="crumb"><a data-go="f|' + esc(z.f.key) + '">' + esc(z.f.nazwa) + '</a>' + (z.w ? ' › <a data-go="w|' + esc(z.w.id) + '">' + esc(z.w.nazwa) + '</a>' : '') + (z.c ? ' › część ' + z.c.cz : '') + '</p>';
    if (!z.w) {
      ex.lista = [];
      var os = z.f.osoby.filter(pasuje);
      head.innerHTML = crumb + '<div class="ex-h"><h2>' + esc(z.f.nazwa) + '</h2><span class="hint">' + (z.f.nip ? 'NIP ' + esc(z.f.nip) + ' · ' : '') + os.length + ' os.</span></div>';
      body.innerHTML = os.map(function (w) {
        return '<div class="dr" data-go="w|' + esc(w.id) + '" tabindex="0" role="button">' + mk(w.stan) + '<div class="n"><b>' + esc(w.nazwa) + '</b><small>' + [w.docs.length + ' dok.', w.stan && STAN[w.stan], w.k && w.k.umowa === 'praca' ? 'umowa o pracę' : w.k && w.k.umowa === 'zlecenie' ? 'umowa zlecenie' : ''].filter(Boolean).join(' · ') + '</small></div></div>';
      }).join('') || '<div class="empty">Brak osób.</div>';
      return;
    }
    var w = z.w, czesci = z.c ? [z.c] : w.czesci;
    ex.lista = [];
    var info = [w.k && w.k.umowa === 'praca' ? 'umowa o pracę' : w.k && w.k.umowa === 'zlecenie' ? 'umowa zlecenie — dokumenty poza aktami osobowymi (Z)' : '', w.k && w.k.status === 'archiwum' ? 'archiwum' : '', w.docs.length + ' dok.'].filter(Boolean).join(' · ');
    head.innerHTML = crumb + '<div class="ex-h"><h2>' + esc(z.c ? PARTS[z.c.cz] : w.nazwa) + '</h2><span>' + (w.stan ? '<span class="pill ' + ({ ok: 'p-ok', brak: 'p-red', niewazny: 'p-red', konczy: 'p-amber', pusta: 'p-grey' }[z.c ? z.c.stan || 'ok' : w.stan]) + '">' + STAN[z.c ? z.c.stan || 'ok' : w.stan] + '</span>' : '') + '</span></div>' +
      '<p class="hint" style="margin:0">' + (z.c ? esc(w.nazwa) + ' · ' : '') + esc(info) + '</p>' + braki(z.c ? z.c.pozycje : (w.k ? w.k.pozycje : []));
    var h = czesci.map(function (c) {
      var l = c.docs.map(function (d, j) { ex.lista.push(d); return wiersz(d, j + 1); });
      return (z.c ? '' : '<div class="ph">' + mk(c.stan) + esc(PARTS[c.cz]) + ' · ' + c.docs.length + '</div>') + (l.join('') || '<div class="hint" style="padding:6px 8px">Brak dokumentów w tej części.</div>');
    }).join('');
    // numbering restarts in every part (§ 4 ust. 1)
    body.innerHTML = h;
    if (!z.c && w.zrodla.length) {
      body.insertAdjacentHTML('beforeend', '<details class="src"><summary>Pliki źródłowe — całe skany przed podziałem (' + w.zrodla.length + ')</summary>' + w.zrodla.map(function (d) {
        return '<div class="dr" data-id="' + d.id + '" tabindex="0" role="button"><span class="nr"></span><div class="n"><b>' + esc(d.nazwa) + '</b><small>' + [d.strony && d.strony + ' str.', 'wgrano ' + pl(d.created_at), ((d.ai || {}).podzial || {}).czesci ? 'podzielono na ' + d.ai.podzial.czesci.length + ' dok.' : ''].filter(Boolean).join(' · ') + '</small></div><span class="acts"><button type="button" class="mini" data-d="pobierz">Pobierz</button></span></div>';
      }).join('') + '</details>');
    }
    body.classList.toggle('zp', !!ex.otwarty);
  }
  function dokument(id) { return rows.filter(function (x) { return x.id === id; })[0]; }
  async function podpis(d, pobierz) {
    var s = await window.sb.storage.from(BUCKET).createSignedUrl(d.path, 600, pobierz ? { download: d.nazwa } : undefined);
    if (s.error) throw new Error('Nie udało się otworzyć pliku: ' + s.error.message);
    return s.data.signedUrl;
  }
  async function otworzDok(id) {
    var d = dokument(id); if (!d) return;
    var i = ex.lista.findIndex(function (x) { return x.id === id; });
    ex.otwarty = id;
    $('exDocs').querySelectorAll('.dr').forEach(function (el) { el.classList.toggle('on', el.getAttribute('data-id') === id); });
    $('exDocs').classList.add('zp');
    var on = $('exDocs').querySelector('.dr.on'); if (on) on.scrollIntoView({ block: 'nearest' });
    try {
      var url = await podpis(d);
      window.AktaPodglad.otworz($('viewer'), {
        url: url, mime: d.mime, nazwa: d.nazwa, tytul: (i >= 0 ? (i + 1) + '/' + ex.lista.length + ' · ' : '') + (d.rodzaj || d.nazwa),
        opis: [d.worker_name, d.czesc && 'część ' + d.czesc, d.data_dok && 'z dnia ' + pl(d.data_dok), d.strony && d.strony + ' str.'].filter(Boolean).join(' · '),
      }, {
        maPoprzedni: i > 0, maNastepny: i >= 0 && i < ex.lista.length - 1,
        poprzedni: function () { otworzDok(ex.lista[i - 1].id); }, nastepny: function () { otworzDok(ex.lista[i + 1].id); },
        onZamknij: function () { ex.otwarty = null; $('exDocs').classList.remove('zp'); $('exDocs').querySelectorAll('.dr.on').forEach(function (el) { el.classList.remove('on'); }); },
      });
      // the viewer sits under the list: bring it into sight when its top is not on the screen
      var vr = $('viewer').getBoundingClientRect();
      if (vr.top < 0 || vr.top > window.innerHeight * 0.4) $('viewer').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) { alert(e.message); }
  }
  async function pobierz(d) {
    try { var a = document.createElement('a'); a.href = await podpis(d, true); a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); } catch (e) { alert(e.message); }
  }
  $('exR').addEventListener('click', function (e) {
    var go = e.target.closest('[data-go]');
    if (go) { var k = go.getAttribute('data-go'); ex.open[k] = true; return wybierz(k, ex.sel && ex.sel.f, false); }
    var b = e.target.closest('[data-d]'), row = e.target.closest('.dr[data-id]');
    if (!row || !$('exDocs').contains(row)) return;
    var d = dokument(row.getAttribute('data-id')); if (!d) return;
    if (!b) return otworzDok(d.id);
    var a = b.getAttribute('data-d');
    if (a === 'pobierz') return pobierz(d);
    if (a === 'edit') return openEdit(d);
    if (a === 'del') return usun(d);
  });
  $('exR').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var row = e.target.closest('.dr'); if (!row || e.target.closest('button')) return;
    e.preventDefault(); row.click();
  });

  // ---------------- manual assignment / correction ----------------
  function drawCands() {
    var term = $('edQ').value.toLowerCase().trim();
    var ai = ((editing.ai || {}).kandydaci || []).map(function (c) { return c.id; });
    var list = workers.filter(function (w) { return !term ? ai.indexOf(w.id) !== -1 || w.id === editing.worker_id : (w.worker_name + ' ' + w.firma).toLowerCase().indexOf(term) !== -1; })
      .sort(function (a, b) { return (ai.indexOf(b.id) !== -1) - (ai.indexOf(a.id) !== -1) || a.worker_name.localeCompare(b.worker_name, 'pl'); }).slice(0, 40);
    $('edCands').innerHTML = list.length ? list.map(function (w) {
      return '<button type="button" class="cand' + (picked && picked.id === w.id ? ' on' : '') + '" data-w="' + w.id + '"><b>' + esc(w.worker_name) + '</b> <small>' + esc(w.firma) + (w.status === 'archiwum' ? ' · archiwum' : '') + (ai.indexOf(w.id) !== -1 ? ' · podpowiedź' : '') + '</small></button>';
    }).join('') : '<div class="empty" style="padding:14px">' + (term ? 'Brak takiej osoby w rejestrze.' : 'Wpisz nazwisko, aby wyszukać pracownika.') + '</div>';
  }
  function openEdit(r) {
    editing = r; picked = r.worker_id ? workers.filter(function (w) { return w.id === r.worker_id; })[0] || null : null;
    var ai = r.ai || {};
    $('edFile').textContent = 'Plik: ' + r.nazwa;
    $('edAi').textContent = ai.pracownik ? 'Odczytano: ' + [[ai.pracownik.imie, ai.pracownik.nazwisko].filter(Boolean).join(' '), ai.pracodawca && ai.pracodawca.nazwa].filter(Boolean).join(' · ') + (ai.pewnosc ? ' (pewność: ' + ai.pewnosc + ')' : '') : '';
    $('edQ').value = picked ? picked.worker_name : '';
    $('edPart').innerHTML = Object.keys(PARTS).map(function (p) { return '<option value="' + p + '"' + ((r.czesc || 'B') === p ? ' selected' : '') + '>' + PARTS[p] + '</option>'; }).join('');
    $('edDate').value = r.data_dok || ''; $('edKind').value = r.rodzaj || ''; $('edMsg').textContent = '';
    drawCands(); $('edit').hidden = false;
  }
  $('edQ').addEventListener('input', function () { picked = null; drawCands(); });
  $('edCands').addEventListener('click', function (e) { var b = e.target.closest('[data-w]'); if (!b) return; picked = workers.filter(function (w) { return w.id === b.getAttribute('data-w'); })[0]; $('edQ').value = picked.worker_name; drawCands(); });
  $('edCancel').addEventListener('click', function () { $('edit').hidden = true; });
  $('edit').addEventListener('click', function (e) { if (e.target === $('edit')) $('edit').hidden = true; });
  $('edSave').addEventListener('click', async function () {
    if (!picked) { $('edMsg').textContent = 'Wybierz pracownika z listy.'; return; }
    this.disabled = true;
    var u = await window.sb.from(T).update({
      status: 'przypisany', worker_id: picked.id, worker_name: picked.worker_name, nip: picked.nip || null, firma: picked.firma || null,
      czesc: $('edPart').value, data_dok: $('edDate').value || null, rodzaj: $('edKind').value.trim() || null, sprawdzil: me, sprawdzono_at: new Date().toISOString(),
    }).eq('id', editing.id).select().single();
    this.disabled = false;
    if (u.error) { $('edMsg').textContent = 'Błąd: ' + u.error.message; return; }
    Object.assign(editing, u.data); $('edit').hidden = true;
    await wczytajKompl(); render();
    rozdziel(editing);
  });

  // ---------------- load ----------------
  async function load() {
    if (!window.sb) return;
    me = (window.PortalUser && window.PortalUser.email) || '';
    var h = czytajHash();
    if (h.tab) { tab = h.tab; wanted = h.tab; zHasha = true; if (h.w) ex.sel = { w: h.w }; }
    var r = await window.sb.from(T).select('*').order('created_at', { ascending: false }).limit(5000);
    if (r.error) { $('tree').innerHTML = '<div class="empty">Błąd: ' + esc(r.error.message) + '</div>'; return; }
    rows = r.data || [];
    if (!zHasha && doSprawdzenia().length && !rows.some(function (x) { return x.status === 'przypisany'; })) tab = 'sprawdzenie';
    render();
    await wczytajKompl(); render();
    if (window.AktaSkany) window.AktaSkany.start();
    // workers for manual assignment (all, also the archive)
    for (var from = 0; ; from += 1000) {
      var w = await window.sb.from('zatrudnienie_zgloszenia').select('id,worker_name,status,nip:payload->>z_nip,firma:payload->>z_nazwa').range(from, from + 999);
      if (w.error || !w.data) break;
      workers = workers.concat(w.data.map(function (x) { return { id: x.id, worker_name: x.worker_name || '', status: x.status, nip: (x.nip || '').replace(/\D/g, ''), firma: x.firma || '' }; }));
      if (w.data.length < 1000) break;
    }
    try {
      var res = await fetch(KL, { headers: { apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + await token() } });
      var k = await res.json();
      $('hintFirm').innerHTML = '<option value="">— rozpoznaj automatycznie —</option>' + (k.clients || []).filter(function (c) { return c.nip; }).sort(function (a, b) { return a.nazwa.localeCompare(b.nazwa, 'pl'); }).map(function (c) { return '<option value="' + esc(c.nip) + '">' + esc(c.nazwa) + '</option>'; }).join('');
    } catch (e) {}
  }
  // what akta-skany.js needs from this page: the workers, a redraw, a reload of the filed documents, the session token
  window.AktaStrona = {
    pracownicy: function () { return workers; }, rysuj: render, token: token,
    // akta-skany.js opens the inbox when something waits — unless the address asked for another tab
    zakladka: function (t, sam) { if (sam && zHasha) return render(); ustawTab(t === 'skany' ? 'sprawdzenie' : t === 'kompl' ? 'kompletnosc' : t, !!sam); },
    odswiez: przeladuj,
    dodajPracownika: function (w) { workers.push(w); },
  };
  document.addEventListener('portal:access', function () { me = (window.PortalUser && window.PortalUser.email) || me; });
  load();
})();
