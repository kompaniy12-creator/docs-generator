/* Akta osobowe: scans of paper personnel files, filed by firm, worker and part of the file.
   A scan goes to the private bucket akta-osobowe, a row to akta_dokumenty, and the `akta`
   edge function reads it and proposes where it belongs. Sure matches are filed at once;
   the rest wait in "Do sprawdzenia" for a person. A filed file of one person holding several documents is cut
   into one file per document by the `skany` function (action rozdziel); the original stays, hidden (status zrodlo).
   Tabs (remembered in the address, #teczki …): Teczki — the explorer: tree Firma → Pracownik → Część with the
   state of each file (completeness from `skany`), the documents of the chosen part in the order of § 4 ust. 1 of
   the regulation (by date, numbered), and the viewer (akta-podglad.js); Do sprawdzenia — uploads and the inbox of
   scans sent through a link; Kompletność; Link i ustawienia and Raport skanowania for an administrator
   (the last three are drawn by akta-skany.js / akta-raport.js).
   Teczki works like a file manager: parts A–E of the personnel file, "Dokumenty pracownicze" (P — papers outside
   the personnel file, § 6 of the regulation) and Z (civil contracts), each shown even when empty; search, filters by
   the document's year and month, sorting; checkboxes for several documents at once; moving to another part or to
   another person's file (also by dragging rows onto the tree); files dropped onto a file or a part go straight there;
   the whole file as a ZIP or one PDF with the list of every part, and the printed list (wykaz, § 4 ust. 1).
   Addresses of files come from `skany` (action pliki): signed for minutes, and who opened or downloaded what is in
   the trail. The list is loaded without the readings (light columns); a document's full row comes when it is edited. */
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
  // § 3 of the regulation on employee documentation (t.j. Dz.U. 2026 poz. 474); P and Z are the portal's own, outside the personnel file
  var ORDER = ['A', 'B', 'C', 'D', 'E', 'P', 'Z'], AKTA = { A: 1, B: 1, C: 1, D: 1, E: 1 };
  var TYTUL = {
    A: 'Część A — oświadczenia lub dokumenty zgromadzone w związku z ubieganiem się o zatrudnienie oraz skierowania i orzeczenia lekarskie',
    B: 'Część B — oświadczenia lub dokumenty dotyczące nawiązania stosunku pracy oraz przebiegu zatrudnienia',
    C: 'Część C — oświadczenia lub dokumenty związane z rozwiązaniem albo wygaśnięciem stosunku pracy',
    D: 'Część D — odpis zawiadomienia o ukaraniu i inne dokumenty związane z odpowiedzialnością porządkową',
    E: 'Część E — dokumenty związane z kontrolą trzeźwości lub kontrolą na obecność środków działających podobnie do alkoholu',
    P: 'Dokumenty pracownicze poza aktami osobowymi — czas pracy, urlopy, wynagrodzenie (§ 6 rozporządzenia), zaświadczenia, PIT, PPK',
    Z: 'Dokumenty zleceniobiorcy — umowy cywilnoprawne (poza aktami osobowymi)',
  };
  var KROTKO = { A: 'A — ubieganie się o zatrudnienie', B: 'B — nawiązanie i przebieg zatrudnienia', C: 'C — ustanie zatrudnienia', D: 'D — odpowiedzialność porządkowa', E: 'E — kontrola trzeźwości', P: 'Dokumenty pracownicze', Z: 'Z — umowy cywilnoprawne' };
  var WYBOR = { A: 'A — ubieganie się o zatrudnienie, badania', B: 'B — nawiązanie i przebieg zatrudnienia', C: 'C — ustanie zatrudnienia', D: 'D — odpowiedzialność porządkowa', E: 'E — kontrola trzeźwości', P: 'P — dokumenty pracownicze (poza aktami)', Z: 'Z — dokumenty zleceniobiorcy (poza aktami)' };
  var ST = { nowy: ['czeka na odczyt', 'p-grey'], analiza: ['odczytuję…', 'p-navy'], przypisany: ['przypisany', 'p-ok'], do_sprawdzenia: ['do sprawdzenia', 'p-amber'], blad: ['błąd odczytu', 'p-red'] };
  var STAN = { ok: 'komplet', brak: 'braki', konczy: 'kończy się (≤ 30 dni)', niewazny: 'nieważny dokument', pusta: 'bez skanów' };
  var STAN_POZ = { jest: 'jest', brak: 'brak', niewazny: 'nieważny', konczy_sie: 'kończy się' };
  var MIES = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];
  var TABS = [['teczki', 'Teczki'], ['sprawdzenie', 'Do sprawdzenia'], ['kompletnosc', 'Kompletność'], ['dziennik', 'Dziennik dostępu'], ['ustawienia', 'Link i ustawienia'], ['raport', 'Raport skanowania']];
  // what the list needs of a document; the reading (spis, ai) only for what waits for a person and for editing
  var KOL = 'id,path,nazwa,mime,rozmiar,status,nip,firma,worker_id,worker_name,czesc,rodzaj,data_dok,strony,uwagi,created_at,rodzic,zakres,sprawdzil,podczesc,typ:spis->0->>typ,wazny_do:spis->0->>wazny_do,podzial:ai->podzial->czesci';

  var rows = [], pcs = [], workers = [], kompl = null, tab = 'teczki', me = '', editing = null, picked = null, zHasha = false, wanted = null;
  var ex = { q: '', braki: false, terminy: false, zniszcz: false, open: {}, sel: null, lista: [], otwarty: null, zazn: {}, dq: '', rok: '', mies: '', sort: 'chron', msg: '', glowa: '' };

  // Uprawnienia szczegółowe (portal-shell.js: PortalUpr): buttons of a switched-off function carry data-upr and are
  // hidden by the shell; the page asks before what it does on its own
  function uprMoze(k) { return !window.PortalUpr || window.PortalUpr.moze(k); }
  async function token() { var s = await window.sb.auth.getSession(); return s && s.data && s.data.session ? s.data.session.access_token : ''; }
  async function wolaj(url, body) {
    var res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + await token() }, body: JSON.stringify(body) });
    var j = await res.json().catch(function () { return {}; });
    if (!res.ok && !j.error) j.error = 'Błąd ' + res.status;
    return j;
  }
  function recognise(id) { return wolaj(FN, { action: 'rozpoznaj', id: id }); }
  // a filed file with several documents inside: one file per document (when the setting says so; no new reading)
  async function rozdziel(r) {
    if (!r || r.status !== 'przypisany' || r.rodzic || (r.spis || []).length < 2 || r.mime !== 'application/pdf') return null;
    var out = await wolaj(SKANY, { action: 'rozdziel', id: r.id });
    if (out && out.stan === 'podzielono') { await przeladuj(); }
    return out;
  }
  // a full row (from an upload, an edit) gets the same light fields as the list
  function lekki(r) {
    if (r && r.spis !== undefined && r.typ === undefined) { var s = (r.spis || [])[0] || {}; r.typ = s.typ || null; r.wazny_do = s.wazny_do || null; r.podzial = (r.ai && r.ai.podzial && r.ai.podzial.czesci) || null; }
    return r;
  }
  async function refreshRow(id) {
    var r = await window.sb.from(T).select('*').eq('id', id).single();
    if (r.data) { lekki(r.data); var i = rows.findIndex(function (x) { return x.id === id; }); if (i >= 0) rows[i] = r.data; else rows.unshift(r.data); }
    render();
    return r.data;
  }
  async function wczytaj() {
    var t0 = performance.now(), out = [];
    // what waits for a person: whole rows (few); the files: light columns, page by page (the API gives 1000 at most)
    var cz = await window.sb.from(T).select('*').not('status', 'in', '(przypisany,zrodlo)').order('created_at', { ascending: false }).limit(1000);
    if (cz.error) throw cz.error;
    out = (cz.data || []).map(lekki);
    for (var from = 0; ; from += 1000) {
      var r = await window.sb.from(T).select(KOL).in('status', ['przypisany', 'zrodlo']).order('created_at', { ascending: false }).range(from, from + 999);
      if (r.error) throw r.error;
      out = out.concat(r.data || []);
      if (!r.data || r.data.length < 1000) break;
    }
    // sub-parts (A1…, D1 a penalty, E1 a check); before the migration the table is missing and the files work without them
    var pc = await window.sb.from('akta_podczesci').select('id,worker_id,czesc,nr,nazwa,data,kara_id,postepowanie,usun_od,zadanie_at').order('nr').limit(5000);
    pcs = pc.error ? [] : pc.data || [];
    ex.czas = Math.round(performance.now() - t0);
    return out;
  }
  async function przeladuj() {
    try { rows = await wczytaj(); } catch (e) { /* the list stays as it was */ }
    await wczytajKompl();
    render();
  }
  async function wczytajKompl() {
    try { var k = await wolaj(SKANY, { action: 'kompletnosc', pelna: true }); kompl = k && k.firmy ? k : kompl; } catch (e) { /* the tree works without the marks */ }
    // how long each file is kept and whether its time has come (akta-przechowanie.js)
    if (window.AktaPrzechowanie) await window.AktaPrzechowanie.wczytaj();
  }
  /** Short-lived addresses of documents: { id: url }. From `skany` (logged); before that function is redeployed,
   *  signed here as before. */
  async function adresy(ids, cel) {
    var m = {};
    for (var i = 0; i < ids.length; i += 500) {
      var out = await wolaj(SKANY, { action: 'pliki', ids: ids.slice(i, i + 500), cel: cel });
      if (out && out.pliki) { out.pliki.forEach(function (p) { m[p.id] = p.url; }); continue; }
      if (!(out && out.error === 'Nieznana akcja.')) throw new Error((out && out.error) || 'Nie udało się otworzyć pliku.');
      for (var j = i; j < Math.min(ids.length, i + 500); j++) {
        var d = dokument(ids[j]); if (!d) continue;
        var s = await window.sb.storage.from(BUCKET).createSignedUrl(d.path, cel === 'podglad' ? 300 : 600, cel === 'pobranie' ? { download: d.nazwa } : undefined);
        if (!s.error) m[d.id] = s.data.signedUrl;
      }
    }
    return m;
  }
  async function adres(d, cel) { var m = await adresy([d.id], cel); if (!m[d.id]) throw new Error('Nie udało się otworzyć pliku.'); return m[d.id]; }

  // ---------------- upload (AI path, Do sprawdzenia) ----------------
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
  function bezpiecznaSciezka(name) { return name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.\-]+/g, '_').slice(-80) || 'skan'; }
  function typPliku(f) { return f.type || (/\.pdf$/i.test(f.name) ? 'application/pdf' : 'image/jpeg'); }
  // what the bucket takes: PDF and JPG / PNG / WEBP / GIF (not HEIC — the reader cannot open it)
  function przyjmie(f) { return f.size <= MAX && (/^image\/(jpeg|png|webp|gif)$/.test(f.type) || f.type === 'application/pdf' || /\.pdf$/i.test(f.name)); }
  var ODMOWA = 'przyjmujemy PDF oraz zdjęcia JPG, PNG i WEBP do 24 MB (zdjęcie HEIC z iPhone’a zapisz najpierw jako JPG albo PDF)';
  async function run(job) {
    var set = function (state, cls) { job.state = state; job.cls = cls || 'p-grey'; drawQueue(); };
    try {
      set('wysyłam…', 'p-navy');
      var id = crypto.randomUUID(), path = id + '/' + bezpiecznaSciezka(job.file.name), mime = typPliku(job.file);
      var up = await window.sb.storage.from(BUCKET).upload(path, job.file, { contentType: mime, upsert: false });
      if (up.error) throw new Error(up.error.message);
      var ins = await window.sb.from(T).insert({ id: id, path: path, nazwa: job.file.name.slice(0, 200), rozmiar: job.file.size, mime: mime, uploaded_by: me, nip: job.nip || null, firma: job.firma || null }).select().single();
      if (ins.error) throw new Error(ins.error.message);
      rows.unshift(lekki(ins.data)); render();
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
      if (!przyjmie(f)) { skipped++; return; }
      queue.push({ file: f, name: f.name, state: 'w kolejce', cls: 'p-grey', nip: nip, firma: firma });
    });
    $('upMsg').textContent = skipped ? skipped + ' plik(ów) pominięto — ' + ODMOWA + '.' : '';
    drawQueue(); pump();
  }
  var drop = $('drop');
  drop.addEventListener('click', function () { $('file').click(); });
  drop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } });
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
      if (t[0] === 'dziennik') return !!window.AktaDziennik && uprMoze('kadry.akta.dziennik');
      if (t[0] === 'raport') return inf.admin && !!window.AktaRaport;
      return true;
    });
  }
  function doSprawdzenia() { return rows.filter(function (r) { return r.status !== 'przypisany' && r.status !== 'zrodlo'; }); }
  function render() {
    ex.glowa = ''; // the data may have changed: the head of the right pane is drawn anew
    var tabs = widoczne();
    // a tab asked for in the address (admin tabs appear only once the account is known) is kept until it shows up
    if (zHasha && wanted && tabs.some(function (t) { return t[0] === wanted; })) { tab = wanted; wanted = null; }
    if (!tabs.some(function (t) { return t[0] === tab; })) tab = 'teczki';
    var s = S(), z = s ? s.zakladki() : [], ile = function (k) { var x = z.filter(function (t) { return t[0] === k; })[0]; return x ? x[2] : 0; };
    var liczby = { teczki: '', sprawdzenie: doSprawdzenia().length + (Number(ile('skany')) || 0), kompletnosc: '', dziennik: '', ustawienia: '', raport: '' };
    $('tabs').innerHTML = tabs.map(function (t) {
      return '<button type="button" role="tab" id="tab-' + t[0] + '" aria-controls="p-' + t[0] + '" aria-selected="' + (tab === t[0]) + '" tabindex="' + (tab === t[0] ? 0 : -1) + '" data-t="' + t[0] + '" class="' + (tab === t[0] ? 'on' : '') + '">' + t[1] + (liczby[t[0]] ? '<b>' + liczby[t[0]] + '</b>' : '') + '</button>';
    }).join('');
    TABS.forEach(function (t) { var p = $('p-' + t[0]); if (p) p.hidden = t[0] !== tab; });
    if (tab === 'teczki') rysujTeczki();
    else if (tab === 'sprawdzenie') rysujSprawdzenie();
    else if (tab === 'kompletnosc' && s) s.rysuj('kompl', $('komplList'));
    else if (tab === 'raport' && s) s.rysuj('raport', $('raportList'));
    else if (tab === 'dziennik' && window.AktaDziennik) window.AktaDziennik.rysuj($('dziennikList'));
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
  window.addEventListener('hashchange', function () {
    var h = czytajHash();
    if (h.tab && (h.tab !== tab || (h.w && (!ex.sel || ex.sel.w !== h.w)))) { tab = h.tab; if (h.w) { ex.sel = { w: h.w }; ex.zazn = {}; } render(); }
  });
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
      (r.status === 'do_sprawdzenia' || r.status === 'blad' ? '<button type="button" class="mini ok" data-a="edit" data-upr="kadry.akta.edycja">Przypisz</button>' : '') +
      '<span class="ps-more" data-ps-more="Akcje skanu">' +
      (r.status === 'do_sprawdzenia' || r.status === 'blad' ? '' : '<button type="button" class="mini" data-a="edit" data-upr="kadry.akta.edycja">Przypisz</button>') +
      (r.status === 'blad' || r.status === 'nowy' ? '<button type="button" class="mini" data-a="again" data-upr="kadry.akta.ai">Odczytaj ponownie</button>' : '') +
      '<button type="button" class="mini del" data-a="del" data-upr="kadry.akta.usun">Usuń</button></span></div></div>';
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
    try { var u = await adres(r, 'podglad'); if (okno) { okno.opener = null; okno.location = u; } } catch (e) { if (okno) okno.close(); alert(e.message); }
  }
  async function usun(r) {
    if (!confirm('Usunąć dokument „' + (r.rodzaj || r.nazwa) + '” z portalu? Tej operacji nie można cofnąć.')) return;
    if (window.AktaPodglad && ex.otwarty === r.id) window.AktaPodglad.zamknij();
    await window.sb.storage.from(BUCKET).remove([r.path]);
    var d = await window.sb.from(T).delete().eq('id', r.id);
    if (d.error) return alert('Błąd: ' + d.error.message);
    rows = rows.filter(function (x) { return x.id !== r.id; }); delete ex.zazn[r.id]; render();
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
  function dzisiaj() { return (kompl && kompl.dzis) || new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(new Date()); }
  function plusLat(d, n, dni) {
    var p = d.split('-').map(Number), ost = new Date(Date.UTC(p[0] + n, p[1], 0)).getUTCDate();
    return new Date(Date.UTC(p[0] + n, p[1] - 1, Math.min(p[2], ost)) + (dni || 0) * 86400000).toISOString().slice(0, 10);
  }
  var DATA = /^\d{4}-\d{2}-\d{2}$/;
  /** From when a sub-part D / E must or may leave the file — the same rule as terminUsuniecia in skany/logic.ts (the
   *  server's daily task follows that one): D a year and a day after the penalty (art. 113 KP), E a year after the check
   *  (art. 22¹c § 6), with its penalty (§ 7), after a proceeding (§ 8, HR enters the day); a day HR entered wins. */
  function terminUsuniecia(pc, wszystkie, gl) {
    if (pc.czesc !== 'D' && pc.czesc !== 'E') return { data: null, powod: '' };
    if (DATA.test(pc.usun_od || '')) return { data: pc.usun_od, powod: 'data ustalona przez kadry' };
    if (pc.czesc === 'D') return DATA.test(pc.data || '') ? { data: plusLat(pc.data, 1, 1), powod: 'rok od ukarania (art. 113 KP)' } : { data: null, powod: 'wpisz datę ukarania' };
    if (pc.postepowanie) return { data: null, powod: 'do prawomocnego zakończenia postępowania — wpisz datę, gdy się zakończy' };
    var kara = pc.kara_id ? (wszystkie || []).filter(function (x) { return x.id === pc.kara_id && x.czesc === 'D'; })[0] : null;
    if (kara && (gl || 0) < 2) { var t = terminUsuniecia(kara, wszystkie, (gl || 0) + 1); return { data: t.data, powod: t.data ? 'razem z karą (art. 22¹c § 7 KP)' : 'razem z karą — ' + t.powod }; }
    return DATA.test(pc.data || '') ? { data: plusLat(pc.data, 1), powod: 'rok od kontroli (art. 22¹c § 6 KP)' } : { data: null, powod: 'wpisz datę kontroli' };
  }
  function tytulPc(x) {
    var rodz = x.pc.czesc === 'D' ? 'kara porządkowa' : x.pc.czesc === 'E' ? 'kontrola trzeźwości / na obecność środków' : 'wydzielona część ' + x.pc.czesc;
    return 'Część ' + x.oz + ' — ' + (x.pc.nazwa ? x.pc.nazwa + ' (' + rodz + ')' : rodz) + (x.pc.data ? ', ' + (x.pc.czesc === 'D' ? 'ukarano ' : x.pc.czesc === 'E' ? 'kontrola z ' : 'z dnia ') + pl(x.pc.data) : '');
  }
  function czescDok(d) { return ORDER.indexOf(d.czesc) !== -1 ? d.czesc : 'B'; }
  function tekstDok(d) { return norm([d.rodzaj, d.nazwa, d.typ || '', d.uwagi || ''].join(' ')); }
  function umowaTxt(w) { return w.k && w.k.umowa === 'praca' ? 'umowa o pracę' : w.k && w.k.umowa === 'zlecenie' ? 'umowa zlecenie' : ''; }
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
        // every part of the personnel file is shown, also an empty one (an inspector looks for all five)
        var stale = umowa === 'praca' ? 'ABCDEP' : umowa === 'zlecenie' ? 'Z' : 'ABCDEPZ';
        w.czesci = ORDER.filter(function (p) {
          return stale.indexOf(p) !== -1 || w.docs.some(function (d) { return czescDok(d) === p; }) || pz.some(function (x) { return x.czesc === p; });
        }).map(function (p) {
          var wszystkie = porzadek(w.docs.filter(function (d) { return czescDok(d) === p; })), pp = pz.filter(function (x) { return x.czesc === p; });
          // sub-parts of this part (§ 4 ust. 2–4): each its own order, numbering and list; the rest stays in the part
          var podcz = pcs.filter(function (x) { return x.worker_id === w.id && x.czesc === p; }).sort(function (a, b) { return a.nr - b.nr; }).map(function (x) {
            var t = terminUsuniecia(x, pcs), dni = t.data ? Math.round((Date.parse(t.data) - Date.parse(dzisiaj())) / 86400000) : null;
            var sd = wszystkie.filter(function (d) { return d.podczesc === x.id; });
            sd.forEach(function (d, i) { d._nr = i + 1; d._cz = p; d._pc = x; });
            return { pc: x, oz: p + x.nr, docs: sd, termin: t, stan: dni === null ? '' : dni <= 0 ? 'niewazny' : dni <= 30 ? 'konczy' : 'ok', dni: dni };
          });
          var znane = {}; podcz.forEach(function (x) { znane[x.pc.id] = 1; });
          var docs = wszystkie.filter(function (d) { return !znane[d.podczesc]; });
          docs.forEach(function (d, i) { d._nr = i + 1; d._cz = p; d._pc = null; }); // numbering restarts in every part (§ 4 ust. 1)
          var stan = pp.length ? stanPozycji(pp) : wszystkie.length ? 'ok' : '';
          podcz.forEach(function (x) { if (x.stan === 'niewazny' || x.stan === 'konczy') stan = gorszy(stan, x.stan); });
          return { cz: p, docs: docs, wszystkie: wszystkie, podcz: podcz, pozycje: pp, stan: stan };
        });
        w.doUsuniecia = []; w.czesci.forEach(function (c) { c.podcz.forEach(function (x) { if (x.dni !== null && x.dni <= 30) w.doUsuniecia.push(x); }); });
        w.stan = !w.k ? '' : !w.k.dokumentow && !w.docs.length ? 'pusta' : stanPozycji(pz);
        w.terminy = pz.some(function (x) { return x.stan === 'konczy_sie' || x.stan === 'niewazny'; }) || w.doUsuniecia.length > 0;
        if (w.doUsuniecia.length && w.stan) { var st0 = w.stan; w.stan = gorszy(w.stan, w.doUsuniecia.some(function (x) { return x.dni <= 0; }) ? 'niewazny' : 'konczy'); w.stanUsun = w.stan !== st0; }
        w.braki = pz.some(function (x) { return x.stan !== 'jest' && (x.poziom === 'wymagany' || x.stan === 'niewazny' || x.stan === 'konczy_sie'); }) || w.stan === 'pusta';
        w.tekst = norm([f.nazwa, f.nip, w.nazwa].join(' ')) + ' ' + w.docs.map(tekstDok).join(' ');
        w.f = f;
      });
      f.stan = f.osoby.reduce(function (s, w) { return w.stan ? gorszy(s, w.stan) : s; }, '');
    });
    return lista.sort(function (a, b) { return a.nazwa.localeCompare(b.nazwa, 'pl'); });
  }
  function pasuje(w) {
    if (ex.braki && !w.braki) return false;
    if (ex.terminy && !w.terminy) return false;
    if (ex.zniszcz && !(PZ() && PZ().doZniszczenia(w.id))) return false;
    return !ex.q || ex.q.split(/\s+/).every(function (s) { return w.tekst.indexOf(s) !== -1; });
  }
  function trafiaDok(d) { if (!ex.q) return false; var t = tekstDok(d); return ex.q.split(/\s+/).some(function (s) { return t.indexOf(s) !== -1; }); }
  // the filters of the right pane: text, the document's year and month, the order
  function filtrDok(d) {
    var dd = String(d.data_dok || '');
    if (ex.rok === '-' ? !!dd : ex.rok && dd.slice(0, 4) !== ex.rok) return false;
    if (ex.mies && dd.slice(5, 7) !== ex.mies) return false;
    if (ex.dq) { var t = tekstDok(d); if (!ex.dq.split(/\s+/).every(function (s) { return t.indexOf(s) !== -1; })) return false; }
    return true;
  }
  function filtrAktywny() { return !!(ex.dq || ex.rok || ex.mies); }
  function sortuj(l) {
    var n = function (d) { return d.rodzaj || d.nazwa || ''; };
    if (ex.sort === 'nowe') return l.slice().sort(function (a, b) { return (a.data_dok ? 0 : 1) - (b.data_dok ? 0 : 1) || String(b.data_dok || '').localeCompare(String(a.data_dok || '')); });
    if (ex.sort === 'nazwa') return l.slice().sort(function (a, b) { return n(a).localeCompare(n(b), 'pl'); });
    if (ex.sort === 'dodane') return l.slice().sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    return l; // chronologically, as kept (§ 4 ust. 1)
  }

  // ---------------- Teczki: the tree ----------------
  var M = [];
  function mk(s, tytul) { return s ? '<i class="mk ' + s + '" title="' + esc(tytul || STAN[s]) + '" aria-hidden="true"></i>' : '<i class="mk" style="visibility:hidden" aria-hidden="true"></i>'; }
  function selKey() { var s = ex.sel; return !s ? '' : s.s ? 's|' + s.w + '|' + s.s : s.p ? 'p|' + s.w + '|' + s.p : s.w ? 'w|' + s.w : 'f|' + s.f; }
  function lisc(k) { return /^[ps]\|/.test(k); } // a part or a sub-part: nothing to open below it
  function rysujTeczki() {
    M = model();
    var filtr = !!(ex.q || ex.braki || ex.terminy || ex.zniszcz);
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
        h.push('<div class="ti l2' + (sk === wk ? ' on' : '') + '" role="treeitem" aria-level="2" aria-expanded="' + wo + '" aria-selected="' + (sk === wk) + '" tabindex="-1" data-tk="' + esc(wk) + '" data-f="' + esc(f.key) + '"><span class="tw">' + (w.czesci.length ? (wo ? '▾' : '▸') : '') + '</span>' + mk(w.stan) + '<span class="tn">' + esc(w.nazwa) + (w.k && w.k.status === 'archiwum' ? ' <small>(archiwum)</small>' : '') + (PZ() ? PZ().znaczek(w.id) : '') + '</span><span class="tc">' + w.docs.length + '</span></div>');
        if (!wo) return;
        w.czesci.forEach(function (c) {
          var pk = 'p|' + w.id + '|' + c.cz;
          h.push('<div class="ti l3' + (sk === pk ? ' on' : '') + (c.docs.length ? '' : ' pusta') + '" role="treeitem" aria-level="3" aria-selected="' + (sk === pk) + '" tabindex="-1" data-tk="' + esc(pk) + '" data-f="' + esc(f.key) + '" title="' + esc(TYTUL[c.cz]) + '"><span class="tw"></span>' + mk(c.stan) + '<span class="tn">' + esc(KROTKO[c.cz]) + '</span><span class="tc">' + c.wszystkie.length + '</span></div>');
          c.podcz.forEach(function (x) {
            var skk = 's|' + w.id + '|' + x.pc.id;
            h.push('<div class="ti l4' + (sk === skk ? ' on' : '') + (x.docs.length ? '' : ' pusta') + '" role="treeitem" aria-level="4" aria-selected="' + (sk === skk) + '" tabindex="-1" data-tk="' + esc(skk) + '" data-f="' + esc(f.key) + '" title="' + esc(tytulPc(x)) + '"><span class="tw"></span>' + mk(x.stan, x.termin.data ? 'do usunięcia od ' + pl(x.termin.data) : '') + '<span class="tn">' + esc(x.oz + (x.pc.nazwa ? ' — ' + x.pc.nazwa : '')) + '</span><span class="tc">' + x.docs.length + '</span></div>');
          });
        });
      });
    });
    var tree = $('tree');
    tree.innerHTML = h.length ? h.join('') : '<div class="empty">' + (filtr ? 'Nic nie pasuje do wyszukiwania i filtrów.' : 'Nie ma jeszcze przypisanych dokumentów.<br><button type="button" class="mini ok" data-go-tab="sprawdzenie" style="margin-top:8px">Wgraj skany</button>') + '</div>';
    // roving focus: one item of the tree takes Tab
    var on = tree.querySelector('.ti.on') || tree.querySelector('.ti');
    if (on) on.setAttribute('tabindex', '0');
    rysujPrawy();
  }
  function znajdz(sel) {
    var f = null, w = null;
    M.forEach(function (x) { if (sel.f && x.key === sel.f) f = x; if (sel.w && x.w[sel.w]) { f = x; w = x.w[sel.w]; } });
    var c = w && sel.p ? w.czesci.filter(function (c) { return c.cz === sel.p; })[0] : null;
    return { f: f, w: w, c: c, s: c && sel.s ? c.podcz.filter(function (x) { return x.pc.id === sel.s; })[0] || null : null };
  }
  function wybierz(k, f, fokus) {
    var p = k ? k.split('|') : [];
    var sp = p[0] === 's' ? pcs.filter(function (x) { return x.id === p[2]; })[0] : null;
    var nowy = !k ? null : p[0] === 'f' ? { f: p[1] } : p[0] === 'w' ? { f: f, w: p[1] } : sp ? { f: f, w: p[1], p: sp.czesc, s: sp.id } : { f: f, w: p[1], p: p[2] };
    // another person: the ticks of the previous one go (moving them by mistake would be easy)
    if (!nowy || !ex.sel || nowy.w !== ex.sel.w) { ex.zazn = {}; ex.dq = ''; ex.dqRaw = ''; ex.rok = ''; ex.mies = ''; }
    ex.sel = nowy; ex.msg = '';
    if (window.AktaPodglad && window.AktaPodglad.otwarty()) window.AktaPodglad.zamknij();
    try { history.replaceState(null, '', '#teczki' + (ex.sel && ex.sel.w ? '&w=' + ex.sel.w : '')); } catch (e) { /* the address stays */ }
    rysujTeczki();
    if (fokus && k) { var el = $('tree').querySelector('[data-tk="' + CSS.escape(k) + '"]'); if (el) el.focus(); }
    // on a phone the documents are below the tree: bring them into view
    if (!fokus && window.matchMedia('(max-width:860px)').matches) $('exR').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function przelacz(k) { ex.open[k] = !ex.open[k]; }
  $('tree').addEventListener('click', function (e) {
    var t = e.target.closest('[data-go-tab]'); if (t) return ustawTab(t.getAttribute('data-go-tab'));
    var it = e.target.closest('.ti'); if (!it) return;
    var k = it.getAttribute('data-tk');
    if (e.target.closest('.tw') || (!lisc(k) && selKey() === k)) przelacz(k);
    else if (!lisc(k) && !ex.open[k]) ex.open[k] = true;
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
      if (!lisc(k) && !ex.open[k]) { ex.open[k] = true; wybierz(k, it.getAttribute('data-f'), true); } else idz(all[i + 1]);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (!lisc(k) && ex.open[k]) { ex.open[k] = false; wybierz(k, it.getAttribute('data-f'), true); return; }
      var lvl = Number(it.getAttribute('aria-level'));
      for (var j = i - 1; j >= 0; j--) if (Number(all[j].getAttribute('aria-level')) < lvl) return idz(all[j]);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!lisc(k)) { przelacz(k); wybierz(k, it.getAttribute('data-f'), true); }
      else { var pierwszy = $('exDocs').querySelector('.dr[data-id]'); if (pierwszy) pierwszy.focus(); }
    }
  });
  $('exQ').addEventListener('input', function () { ex.qRaw = this.value.trim(); ex.q = norm(ex.qRaw); rysujTeczki(); });
  $('fBraki').addEventListener('change', function () { ex.braki = this.checked; rysujTeczki(); });
  $('fTerminy').addEventListener('change', function () { ex.terminy = this.checked; rysujTeczki(); });
  $('fZniszcz').addEventListener('change', function () { ex.zniszcz = this.checked; ex.glowa = ''; rysujTeczki(); });

  // ---------------- Teczki: the right pane ----------------
  var moznaEdytowac = function () { return uprMoze('kadry.akta.edycja'); }, moznaDodac = function () { return uprMoze('kadry.akta.dodaj'); };
  function wiersz(d, opis) {
    var wazny = d.wazny_do && /^\d{4}-\d{2}-\d{2}$/.test(d.wazny_do) ? d.wazny_do : '';
    var dzis = (kompl && kompl.dzis) || new Date().toISOString().slice(0, 10), dni = wazny ? Math.round((Date.parse(wazny) - Date.parse(dzis)) / 86400000) : null;
    var termin = wazny ? '<span class="pill ' + (dni < 0 ? 'p-red' : dni <= 30 ? 'p-amber' : 'p-grey') + '">ważny do ' + pl(wazny) + '</span>' : '';
    var nazwa = d.rodzaj || d.nazwa, z = !!ex.zazn[d.id];
    return '<div class="dr' + (ex.otwarty === d.id ? ' on' : '') + (z ? ' zaz' : '') + (trafiaDok(d) ? ' hit' : '') + '" data-id="' + d.id + '" tabindex="0" draggable="true" aria-label="' + esc(d._nr + '. ' + nazwa) + '">' +
      '<input type="checkbox" class="cb" data-cb="' + d.id + '"' + (z ? ' checked' : '') + ' aria-label="Zaznacz: ' + esc(nazwa) + '" tabindex="-1" />' +
      '<span class="nr" title="Numer w części (§ 4 ust. 1)">' + (d._nr || '') + '.</span><div class="n"><b>' + esc(nazwa) + '</b><small>' + [opis, d.data_dok ? 'z dnia ' + pl(d.data_dok) : 'bez daty', d.strony && d.strony + ' str.', d.uwagi && esc(d.uwagi)].filter(Boolean).join(' · ') + '</small></div>' +
      termin + '<span class="acts"><span class="ps-more" data-ps-more="Akcje dokumentu ' + esc(nazwa) + '"><button type="button" class="mini" data-d="pobierz">Pobierz</button><button type="button" class="mini" data-d="przenies" data-upr="kadry.akta.edycja">Przenieś</button><button type="button" class="mini" data-d="edit" data-upr="kadry.akta.edycja">Zmień</button><button type="button" class="mini del" data-d="del" data-upr="kadry.akta.usun">Usuń</button></span></span></div>';
  }
  function braki(pz) {
    var l = pz.filter(function (x) { return x.stan !== 'jest' && (x.poziom === 'wymagany' || x.stan !== 'brak'); });
    return l.length ? '<ul class="gaps">' + l.map(function (x) {
      return '<li><span class="pill ' + (x.stan === 'konczy_sie' ? 'p-amber' : 'p-red') + '">' + STAN_POZ[x.stan] + '</span>' + esc(x.nazwa) + (x.czesc ? ' (część ' + esc(x.czesc) + ')' : '') + (x.wazny_do ? ' — do ' + pl(x.wazny_do) : '') + '</li>';
    }).join('') + '</ul>' : '';
  }
  // breadcrumbs as in a file manager: Teczki › Firma › Osoba › Akta osobowe › Część A
  function okruszki(z) {
    var l = ['<a data-go="">Teczki</a>'];
    if (z.f) l.push('<a data-go="f|' + esc(z.f.key) + '">' + esc(z.f.nazwa) + '</a>');
    if (z.w) l.push('<a data-go="w|' + esc(z.w.id) + '">' + esc(z.w.nazwa) + '</a>');
    if (z.c) l.push(z.s ? 'Akta osobowe › <a data-go="p|' + esc(z.w.id) + '|' + z.c.cz + '">część ' + z.c.cz + '</a> › ' + esc(z.s.oz) : AKTA[z.c.cz] ? 'Akta osobowe › część ' + z.c.cz : esc(KROTKO[z.c.cz]));
    return '<nav class="crumb" aria-label="Ścieżka">' + l.join(' › ') + '</nav>';
  }
  function filtryHtml(docs) {
    var lata = {}; docs.forEach(function (d) { lata[d.data_dok ? String(d.data_dok).slice(0, 4) : '-'] = 1; });
    var opt = function (v, t, s) { return '<option value="' + v + '"' + (s === v ? ' selected' : '') + '>' + t + '</option>'; };
    return '<div class="fl">' +
      '<input type="search" id="dQ" placeholder="Szukaj w dokumentach…" aria-label="Szukaj w dokumentach" value="' + esc(ex.dqRaw || '') + '" />' +
      '<select id="dRok" aria-label="Rok dokumentu">' + opt('', 'Każdy rok', ex.rok) + Object.keys(lata).filter(function (x) { return x !== '-'; }).sort().reverse().map(function (y) { return opt(y, y, ex.rok); }).join('') + (lata['-'] ? opt('-', 'bez daty', ex.rok) : '') + '</select>' +
      '<select id="dMies" aria-label="Miesiąc dokumentu">' + opt('', 'Każdy miesiąc', ex.mies) + MIES.map(function (m, i) { var v = (i < 9 ? '0' : '') + (i + 1); return opt(v, m, ex.mies); }).join('') + '</select>' +
      '<select id="dSort" aria-label="Kolejność">' + opt('chron', 'Chronologicznie (§ 4)', ex.sort) + opt('nowe', 'Najnowsze najpierw', ex.sort) + opt('nazwa', 'Według nazwy', ex.sort) + opt('dodane', 'Ostatnio dodane', ex.sort) + '</select>' +
      '</div>';
  }
  function zaznaczone() { return Object.keys(ex.zazn).filter(function (id) { return ex.zazn[id] && dokument(id); }); }
  // always in its place (ticking a document must not move the list under the pointer); greyed out until something is ticked
  function bulkHtml() {
    var n = zaznaczone().length, off = n ? '' : ' disabled';
    return '<div class="bulk' + (n ? ' ma' : '') + '" id="bulk" role="region" aria-label="Zaznaczone dokumenty"><b>' + (n ? 'Zaznaczono: ' + n : 'Zaznacz dokumenty, aby przenieść lub pobrać kilka naraz (w liście: Spacja)') + '</b>' +
      '<button type="button" class="mini ok" data-t="przenies" data-upr="kadry.akta.edycja"' + off + '>Przenieś…</button><button type="button" class="mini" data-t="zipZazn"' + off + '>Pobierz (ZIP)</button><button type="button" class="mini" data-t="odznacz"' + off + '>Odznacz</button></div>';
  }
  function rysujPrawy() {
    var head = $('exHead'), body = $('exDocs');
    var z = ex.sel ? znajdz(ex.sel) : { f: null, w: null, c: null };
    if (ex.sel && !z.f) { ex.sel = null; z = { f: null, w: null, c: null }; }
    var klucz = selKey() + '|' + (ex.q ? 'q' : '');
    // the head (with the filter inputs) is drawn again only when the place changes: typing keeps its focus
    if (ex.glowa !== klucz || !head.firstChild) { ex.glowa = klucz; head.innerHTML = glowaHtml(z); }
    else { var bl = $('bulk'); if (bl) bl.outerHTML = bulkHtml(); var m = $('exMsg'); if (m) m.innerHTML = ex.msg; }
    body.innerHTML = listaHtml(z);
    body.classList.toggle('zp', !!ex.otwarty);
    $('exR').classList.toggle('dropok', !!z.w && moznaDodac() && !/^n:/.test(z.w.id));
  }
  function glowaHtml(z) {
    var tb = function (dodaj, extra) {
      return '<div class="tb">' + (dodaj ? '<button type="button" class="mini ok" data-t="dodaj" data-upr="kadry.akta.dodaj">+ Dodaj dokumenty</button>' : '') + (extra || '') +
        (z.w && z.w.docs.length ? '<button type="button" class="mini" data-t="zip">Pobierz teczkę (ZIP)</button><button type="button" class="mini" data-t="pdf">Teczka w jednym PDF</button><button type="button" class="mini" data-t="wykaz">Drukuj wykaz</button>' : '') + '</div>';
    };
    var msg = '<div id="exMsg" class="exmsg" role="status">' + ex.msg + '</div>';
    if (!z.f) {
      var docs = rows.filter(function (r) { return r.status === 'przypisany'; }), osob = M.reduce(function (s, f) { return s + f.osoby.length; }, 0);
      if (ex.q) return okruszki(z) + '<div class="ex-h"><h2>Wyniki wyszukiwania</h2></div>' + filtryHtml(docs) + bulkHtml() + msg;
      if (ex.zniszcz && PZ()) return okruszki(z) + '<div class="ex-h"><h2>Teczki do zniszczenia</h2><span class="hint">' + PZ().ileDoZniszczenia() + ' teczek</span></div>' +
        '<p class="hint">Teczki, których okres przechowywania i termin na odbiór minęły (art. 94 pkt 9b, art. 94⁶–94⁷ KP), oraz te, przy których trzeba zawiadomić byłego pracownika o odbiorze (art. 94⁴ pkt 2 KP). Portal niczego nie niszczy sam — każdą teczkę niszczy się albo wydaje osobno, po sprawdzeniu dat.</p>' + msg;
      return okruszki(z) + '<div class="ex-h"><h2>Teczki pracowników</h2>' + (docs.length ? '<span class="hint">' + M.length + ' firm · ' + osob + ' os. · ' + docs.length + ' dok.</span>' : '') + '</div>' +
        '<p class="hint">' + (docs.length ? 'Wybierz firmę, pracownika albo część akt po lewej (↑ ↓ ← → też działają) albo wpisz w wyszukiwarkę rodzaj dokumentu — znajdzie go we wszystkich teczkach. W liście: Spacja zaznacza, Enter otwiera podgląd; ← → w podglądzie przechodzą między dokumentami. Pliki przeciągnięte na pracownika lub część w drzewie trafiają prosto tam.' : 'Nie ma jeszcze dokumentów w teczkach. Wgraj skany — portal sam je odczyta i ułoży — albo dodaj pliki prosto do teczki wybranej osoby.') + '</p>' +
        (docs.length ? '' : '<div class="acts"><button type="button" class="mini ok" data-go-tab="sprawdzenie">Wgraj skany do odczytu</button>' + (moznaDodac() ? '<button type="button" class="mini" data-t="dodaj" data-upr="kadry.akta.dodaj">Dodaj pliki do teczki osoby</button>' : '') + '</div>') + msg;
    }
    if (!z.w) {
      var os = z.f.osoby.filter(pasuje);
      return okruszki(z) + '<div class="ex-h"><h2>' + esc(z.f.nazwa) + '</h2><span class="hint">' + (z.f.nip ? 'NIP ' + esc(z.f.nip) + ' · ' : '') + os.length + ' os.</span></div>' + msg;
    }
    var w = z.w, c = z.c, x = z.s, wszystkie = x ? x.docs : c ? c.wszystkie : w.docs, mozeW = !/^n:/.test(w.id);
    var info = [umowaTxt(w) === 'umowa zlecenie' ? 'umowa zlecenie — dokumenty poza aktami osobowymi (Z)' : umowaTxt(w), w.k && w.k.status === 'archiwum' ? 'archiwum' : '', w.docs.length + ' dok.'].filter(Boolean).join(' · ');
    var hist = uprMoze('kadry.akta.dziennik') && window.AktaDziennik && mozeW ? '<details class="hist" data-hist="' + esc(w.id) + '"><summary>Historia teczki — kto oglądał, pobierał, przenosił i usuwał</summary><div class="histb"></div></details>' : '';
    if (x) {
      var pcTb = '<div class="tb">' + (moznaDodac() && mozeW ? '<button type="button" class="mini ok" data-t="dodaj" data-upr="kadry.akta.dodaj">+ Dodaj dokumenty</button>' : '') +
        '<button type="button" class="mini" data-t="pcEdytuj" data-upr="kadry.akta.edycja">Zmień dane podczęści</button>' + (x.docs.length ? '<button type="button" class="mini" data-t="wykaz">Drukuj wykaz</button>' : '') +
        '<button type="button" class="mini del" data-t="pcUsun" data-upr="kadry.akta.edycja">Usuń podczęść…</button></div>';
      return okruszki(z) + '<div class="ex-h"><h2>' + esc(tytulPc(x)) + '</h2><span>' + terminPill(x) + '</span></div>' +
        '<p class="hint" style="margin:0">' + esc(w.nazwa) + ' · ' + x.docs.length + ' dok. · ' + esc(x.termin.data ? x.termin.powod : x.termin.powod || 'wydzielona część (§ 4 ust. 2 rozporządzenia) — własna numeracja i wykaz') + '</p>' +
        pcTb + (x.docs.length > 1 ? filtryHtml(x.docs) : '') + (x.docs.length ? bulkHtml() : '') + msg + hist;
    }
    var stan = c ? c.stan || (c.wszystkie.length ? 'ok' : '') : w.stan;
    var nowaPc = c && AKTA[c.cz] && mozeW ? '<button type="button" class="mini" data-t="pcNowa" data-cz="' + c.cz + '" data-upr="kadry.akta.edycja">' + (c.cz === 'D' ? '+ Nowa kara (D' + (c.podcz.length + 1) + ')' : c.cz === 'E' ? '+ Nowa kontrola (E' + (c.podcz.length + 1) + ')' : '+ Podczęść ' + c.cz + (c.podcz.length + 1)) + '</button>' : '';
    var alerty = (c ? c.podcz.filter(function (y) { return y.dni !== null && y.dni <= 30; }) : w.doUsuniecia).map(function (y) {
      return '<li>' + terminPill(y) + '<a data-go="s|' + esc(w.id) + '|' + esc(y.pc.id) + '">' + esc(y.oz + (y.pc.nazwa ? ' — ' + y.pc.nazwa : '')) + '</a></li>';
    }).join('');
    return okruszki(z) + '<div class="ex-h"><h2>' + esc(c ? TYTUL[c.cz] : w.nazwa) + '</h2><span>' + (stan ? '<span class="pill ' + ({ ok: 'p-ok', brak: 'p-red', niewazny: 'p-red', konczy: 'p-amber', pusta: 'p-grey' }[stan]) + '">' + ((c ? c.podcz.some(function (y) { return y.stan === stan && stan !== 'ok'; }) : w.stanUsun) ? (stan === 'konczy' ? 'część do usunięcia wkrótce' : 'część do usunięcia') : STAN[stan]) + '</span>' : '') + '</span></div>' +
      '<p class="hint" style="margin:0">' + (c ? esc(w.nazwa) + ' · ' : '') + esc(info) + '</p>' + (!c && PZ() && mozeW ? PZ().blok(w) : '') + braki(c ? c.pozycje : (w.k ? w.k.pozycje : [])) + (alerty ? '<ul class="gaps">' + alerty + '</ul>' : '') +
      tb(moznaDodac() && mozeW, nowaPc) + (wszystkie.length > 1 ? filtryHtml(wszystkie) : '') + (wszystkie.length ? bulkHtml() : '') + msg + hist;
  }
  function terminPill(x) {
    if (!x.termin.data) return x.pc.czesc === 'D' || x.pc.czesc === 'E' ? '<span class="pill p-grey" title="' + esc(x.termin.powod) + '">bez daty usunięcia</span>' : '';
    return '<span class="pill ' + (x.dni <= 0 ? 'p-red' : x.dni <= 30 ? 'p-amber' : 'p-grey') + '" title="' + esc(x.termin.powod) + '">' + (x.dni <= 0 ? 'do usunięcia (od ' + pl(x.termin.data) + ')' : 'do usunięcia od ' + pl(x.termin.data)) + '</span>';
  }
  function pustaCzesc(c, w) {
    var dod = moznaDodac() && !/^n:/.test(w.id);
    return '<div class="pusto">' + (AKTA[c.cz] ? 'Brak dokumentów w tej części.' : 'Brak dokumentów.') + (dod ? ' Przeciągnij plik tutaj albo <button type="button" class="lnk" data-t="dodaj" data-cz="' + c.cz + '" data-upr="kadry.akta.dodaj">dodaj z dysku</button>.' : '') + '</div>';
  }
  function listaHtml(z) {
    ex.lista = [];
    if (!z.f) {
      if (!ex.q && ex.zniszcz && PZ()) return PZ().listaHtml(M, mk);
      if (!ex.q) return '';
      // search across every file: documents whose kind, file name or remark matches
      var traf = sortuj(porzadekWszystkich().filter(function (d) { return trafiaDokWszystkie(d) && filtrDok(d); }));
      var l = traf.slice(0, 300).map(function (d) { ex.lista.push(d); return wiersz(d, esc(d.worker_name || '—') + ' · ' + esc(d.firma || '') + ' · ' + (AKTA[d._cz] ? 'część ' + d._cz : KROTKO[d._cz])); });
      return l.length ? l.join('') + (traf.length > 300 ? '<p class="hint">Pokazano 300 z ' + traf.length + ' — zawęź wyszukiwanie.</p>' : '') : '<div class="empty">Żaden dokument nie pasuje do „' + esc(ex.qRaw || '') + '”.' + (filtrAktywny() ? ' <button type="button" class="lnk" data-t="czysc">Wyczyść filtry</button>' : '') + '</div>';
    }
    if (!z.w) {
      return z.f.osoby.filter(pasuje).map(function (w) {
        return '<div class="dr" data-go="w|' + esc(w.id) + '" tabindex="0" role="button">' + mk(w.stan) + '<div class="n"><b>' + esc(w.nazwa) + '</b><small>' + [w.docs.length + ' dok.', w.stan && STAN[w.stan], umowaTxt(w)].filter(Boolean).join(' · ') + '</small></div></div>';
      }).join('') || '<div class="empty">Brak osób.</div>';
    }
    var w = z.w, czesci = z.c ? [z.c] : w.czesci, ile = 0, mozeE = moznaEdytowac() && !/^n:/.test(w.id);
    var lista = function (docs) { return docs.map(function (d) { ex.lista.push(d); return wiersz(d, ''); }).join(''); };
    var cbAll = function (docs, attr, label) { var wz = docs.length && docs.every(function (d) { return ex.zazn[d.id]; }); return docs.length ? '<input type="checkbox" class="cb" ' + attr + (wz ? ' checked' : '') + ' aria-label="Zaznacz wszystkie w: ' + esc(label) + '" />' : ''; };
    // D and E: every penalty / check in a sub-part of its own; papers left loose are pointed out
    var luzemTxt = function (c) { return c.cz === 'D' || c.cz === 'E' ? '<p class="hint uw">' + (c.cz === 'D' ? 'Każda kara powinna mieć własną wydzieloną część (D1, D2…, § 4 ust. 3)' : 'Każda kontrola powinna mieć własną wydzieloną część (E1, E2…, § 4 ust. 4)') + ' — zaznacz dokumenty i przenieś je do podczęści' + (mozeE ? ' albo utwórz nową' : '') + '.</p>' : ''; };
    // a sub-part: its own block, numbering and list (§ 4 ust. 2–4)
    var blok = function (c, x, bezGlowki) {
      var docs = sortuj(x.docs.filter(filtrDok)); ile += docs.length;
      if (filtrAktywny() && !docs.length) return '';
      var g = bezGlowki ? '' : '<div class="ph pch">' + cbAll(docs, 'data-cbpc="' + x.pc.id + '"', x.oz) + mk(x.stan) + '<a data-go="s|' + esc(w.id) + '|' + esc(x.pc.id) + '" title="' + esc(tytulPc(x)) + '">' + esc(tytulPc(x)) + '</a>' + terminPill(x) + '<span class="tc">' + x.docs.length + '</span></div>';
      return '<section class="cz pc" data-cz="' + c.cz + '" data-pc="' + x.pc.id + '">' + g + (lista(docs) || '<div class="pusto">Brak dokumentów w tej podczęści.' + (moznaDodac() ? ' Przeciągnij plik tutaj albo <button type="button" class="lnk" data-t="dodaj" data-cz="' + c.cz + '" data-pc="' + x.pc.id + '" data-upr="kadry.akta.dodaj">dodaj z dysku</button>.' : '') + '</div>') + '</section>';
    };
    var h = z.s ? blok(z.c, z.s, true) : czesci.map(function (c) {
      var docs = sortuj(c.docs.filter(filtrDok)); ile += docs.length;
      var glowka = z.c ? '' : '<div class="ph">' + cbAll(docs, 'data-cbcz="' + c.cz + '"', KROTKO[c.cz]) + mk(c.stan) + '<span title="' + esc(TYTUL[c.cz]) + '">' + esc(TYTUL[c.cz]) + '</span><span class="tc">' + c.wszystkie.length + '</span></div>';
      var mainH = docs.length ? luzemTxt(c) + lista(docs) : '';
      var podcz = c.podcz.map(function (x) { return blok(c, x, false); }).join('');
      if (filtrAktywny() && !docs.length && !podcz) return '';
      var pusto = docs.length ? mainH : c.podcz.length ? '' : c.cz === 'D' || c.cz === 'E' ? '<div class="pusto">' + (c.cz === 'D' ? 'Brak kar porządkowych.' : 'Brak informacji o kontrolach.') + (mozeE ? ' <button type="button" class="lnk" data-t="pcNowa" data-cz="' + c.cz + '" data-upr="kadry.akta.edycja">' + (c.cz === 'D' ? 'Załóż część D1 dla kary' : 'Załóż część E1 dla kontroli') + '</button>' : '') + '</div>' : pustaCzesc(c, w);
      return '<section class="cz" data-cz="' + c.cz + '">' + glowka + pusto + '</section>' + podcz;
    }).join('');
    if (filtrAktywny() && !ile) h = '<div class="empty">Nic nie pasuje do filtrów. <button type="button" class="lnk" data-t="czysc">Wyczyść filtry</button></div>';
    if (!z.c && w.zrodla.length) {
      h += '<details class="src"><summary>Pliki źródłowe — całe skany przed podziałem (' + w.zrodla.length + ')</summary>' + w.zrodla.map(function (d) {
        return '<div class="dr" data-id="' + d.id + '" tabindex="0"><span class="nr"></span><div class="n"><b>' + esc(d.nazwa) + '</b><small>' + [d.strony && d.strony + ' str.', 'wgrano ' + pl(d.created_at), d.podzial && d.podzial.length ? 'podzielono na ' + d.podzial.length + ' dok.' : ''].filter(Boolean).join(' · ') + '</small></div><span class="acts"><span class="ps-more" data-ps-more="Akcje pliku"><button type="button" class="mini" data-d="pobierz">Pobierz</button><button type="button" class="mini del" data-d="del" data-upr="kadry.akta.usun">Usuń</button></span></span></div>';
      }).join('') + '</details>';
    }
    return h;
  }
  // every filed document with its part and number, for the search across all files
  function porzadekWszystkich() { var l = []; M.forEach(function (f) { f.osoby.forEach(function (w) { w.czesci.forEach(function (c) { l = l.concat(c.wszystkie); }); }); }); return l; }
  function trafiaDokWszystkie(d) { var t = tekstDok(d) + ' ' + norm((d.worker_name || '') + ' ' + (d.firma || '')); return ex.q.split(/\s+/).every(function (s) { return t.indexOf(s) !== -1; }); }
  function dokument(id) { return rows.filter(function (x) { return x.id === id; })[0]; }
  async function otworzDok(id) {
    var d = dokument(id); if (!d) return;
    var i = ex.lista.findIndex(function (x) { return x.id === id; });
    ex.otwarty = id;
    $('exDocs').querySelectorAll('.dr').forEach(function (el) { el.classList.toggle('on', el.getAttribute('data-id') === id); });
    $('exDocs').classList.add('zp');
    var on = $('exDocs').querySelector('.dr.on'); if (on) on.scrollIntoView({ block: 'nearest' });
    try {
      var url = await adres(d, 'podglad');
      window.AktaPodglad.otworz($('viewer'), {
        url: url, mime: d.mime, nazwa: d.nazwa, tytul: (i >= 0 ? (i + 1) + '/' + ex.lista.length + ' · ' : '') + (d.rodzaj || d.nazwa),
        opis: [d.worker_name, d._cz && (AKTA[d._cz] ? 'część ' + d._cz + (d._nr ? ', nr ' + d._nr : '') : KROTKO[d._cz]), d.data_dok && 'z dnia ' + pl(d.data_dok), d.strony && d.strony + ' str.'].filter(Boolean).join(' · '),
      }, {
        maPoprzedni: i > 0, maNastepny: i >= 0 && i < ex.lista.length - 1,
        poprzedni: function () { otworzDok(ex.lista[i - 1].id); }, nastepny: function () { otworzDok(ex.lista[i + 1].id); },
        onZamknij: function () { var was = ex.otwarty; ex.otwarty = null; $('exDocs').classList.remove('zp'); $('exDocs').querySelectorAll('.dr.on').forEach(function (el) { el.classList.remove('on'); }); var r = was && $('exDocs').querySelector('.dr[data-id="' + was + '"]'); if (r) r.focus(); },
      });
      // the viewer sits under the list: bring it into sight when its top is not on the screen
      var vr = $('viewer').getBoundingClientRect();
      if (vr.top < 0 || vr.top > window.innerHeight * 0.4) $('viewer').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) { alert(e.message); }
  }
  async function pobierz(d) {
    try { var a = document.createElement('a'); a.href = await adres(d, 'pobranie'); a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); } catch (e) { alert(e.message); }
  }
  function komunikat(t) { ex.msg = t; var m = $('exMsg'); if (m) m.innerHTML = t; }
  function ustawZazn(id, v) { if (v) ex.zazn[id] = true; else delete ex.zazn[id]; }
  $('exR').addEventListener('click', function (e) {
    var t = e.target.closest('[data-go-tab]'); if (t) return ustawTab(t.getAttribute('data-go-tab'));
    var go = e.target.closest('[data-go]');
    if (go) { var k = go.getAttribute('data-go'); if (k) ex.open[k] = true; return wybierz(k, ex.sel && ex.sel.f, false); }
    var tb = e.target.closest('[data-t]');
    if (tb) return narzedzie(tb.getAttribute('data-t'), tb);
    var cb = e.target.closest('.cb');
    if (cb) {
      if (cb.hasAttribute('data-cbcz')) { var c = (biezacy().w || { czesci: [] }).czesci.filter(function (x) { return x.cz === cb.getAttribute('data-cbcz'); })[0]; if (c) c.docs.filter(filtrDok).forEach(function (d) { ustawZazn(d.id, cb.checked); }); }
      else if (cb.hasAttribute('data-cbpc')) { var x = podczesc(cb.getAttribute('data-cbpc')); if (x) x.docs.filter(filtrDok).forEach(function (d) { ustawZazn(d.id, cb.checked); }); }
      else ustawZazn(cb.getAttribute('data-cb'), cb.checked);
      return rysujPrawy();
    }
    var b = e.target.closest('[data-d]'), row = e.target.closest('.dr[data-id]');
    if (!row || !$('exDocs').contains(row)) return;
    var d = dokument(row.getAttribute('data-id')); if (!d) return;
    if (!b) return otworzDok(d.id);
    var a = b.getAttribute('data-d');
    if (a === 'pobierz') return pobierz(d);
    if (a === 'przenies') return otworzPrzenies([d.id]);
    if (a === 'edit') return openEdit(d);
    if (a === 'del') return usun(d);
  });
  $('exR').addEventListener('keydown', function (e) {
    var row = e.target.closest('.dr'); if (!row || e.target.closest('button,input,select')) return;
    if (e.key === 'Enter') { e.preventDefault(); row.click(); return; }
    if (e.key === ' ' && row.hasAttribute('data-id') && !row.closest('.src')) { e.preventDefault(); var id = row.getAttribute('data-id'); ustawZazn(id, !ex.zazn[id]); rysujPrawy(); var r = $('exDocs').querySelector('.dr[data-id="' + id + '"]'); if (r) r.focus(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (window.AktaPodglad && window.AktaPodglad.otwarty() && row.closest('#viewer')) return;
      var l = Array.prototype.slice.call($('exDocs').querySelectorAll('.dr')), i = l.indexOf(row), n = l[i + (e.key === 'ArrowDown' ? 1 : -1)];
      if (n) { e.preventDefault(); n.focus(); }
    }
  });
  $('exR').addEventListener('input', function (e) {
    if (e.target.id === 'dQ') { ex.dqRaw = e.target.value; ex.dq = norm(e.target.value.trim()); $('exDocs').innerHTML = listaHtml(biezacy()); }
  });
  $('exR').addEventListener('change', function (e) {
    var id = e.target.id;
    if (id === 'dRok') ex.rok = e.target.value; else if (id === 'dMies') ex.mies = e.target.value; else if (id === 'dSort') ex.sort = e.target.value; else return;
    $('exDocs').innerHTML = listaHtml(biezacy());
  });
  function biezacy() { return ex.sel ? znajdz(ex.sel) : { f: null, w: null, c: null }; }
  function narzedzie(t, el) {
    var z = biezacy();
    if (/^okres/.test(t)) return PZ() ? PZ().akcja(t, z.w, el) : undefined;
    if (t === 'czysc') { ex.dq = ''; ex.dqRaw = ''; ex.rok = ''; ex.mies = ''; ex.glowa = ''; return rysujPrawy(); }
    if (t === 'odznacz') { ex.zazn = {}; return rysujPrawy(); }
    if (t === 'przenies') return otworzPrzenies(zaznaczone());
    if (t === 'dodaj') return otworzDodaj(z.w ? z.w.id : null, el.getAttribute('data-cz') || (z.c ? z.c.cz : ''), null, el.getAttribute('data-pc') || (z.s ? z.s.pc.id : ''));
    if (!z.w) { if (t === 'zipZazn') return pobierzTeczke('zip', null, zaznaczone()); return; }
    if (t === 'pcNowa') return otworzPc(null, z.w.id, el.getAttribute('data-cz') || (z.c ? z.c.cz : 'D'));
    if (t === 'pcEdytuj' && z.s) return otworzPc(z.s.pc, z.w.id, z.s.pc.czesc);
    if (t === 'pcUsun' && z.s) return usunPc(z.s, z.w);
    if (t === 'wykaz') return drukujWykaz(z.w, z.c ? z.c.cz : null, z.s ? z.s.pc.id : null);
    if (t === 'zip' || t === 'pdf') return pobierzTeczke(t, z.w, null, el);
    if (t === 'zipZazn') return pobierzTeczke('zip', z.w, zaznaczone());
  }

  // ---------------- the whole file: printed list, ZIP, one PDF ----------------
  // the lists follow the file: a part's own documents, then each of its sub-parts with its own numbering (§ 4 ust. 2–4)
  function teczka(w, tylko, ids, pcId) {
    var doc = function (d) { return { id: d.id, nr: d._nr, rodzaj: d.rodzaj, nazwa: d.nazwa, data_dok: d.data_dok, strony: d.strony, mime: d.mime, uwagi: d.uwagi, rozmiar: d.rozmiar }; };
    var wybrane = function (l) { return l.filter(function (d) { return !ids || ids.indexOf(d.id) !== -1; }).map(doc); };
    var out = [];
    w.czesci.filter(function (c) { return !tylko || c.cz === tylko; }).forEach(function (c) {
      if (!pcId && (c.docs.length || !c.podcz.length)) out.push({ cz: c.cz, tytul: TYTUL[c.cz], krotko: KROTKO[c.cz], akta: !!AKTA[c.cz], docs: wybrane(c.docs) });
      c.podcz.forEach(function (x) {
        if (pcId && x.pc.id !== pcId) return;
        out.push({ cz: x.oz, tytul: tytulPc(x), krotko: x.oz + (x.pc.nazwa ? ' — ' + x.pc.nazwa : ''), akta: true, docs: wybrane(x.docs) });
      });
    });
    return {
      firma: w.f.nazwa === '—' ? '' : w.f.nazwa, nip: w.f.nip, osoba: w.nazwa, umowa: umowaTxt(w), dzis: dzisiaj(),
      czesci: out.filter(function (c) { return !ids || c.docs.length; }),
    };
  }
  function drukujWykaz(w, tylko, pcId) {
    if (!window.AktaTeczka) return;
    $('druk').innerHTML = window.AktaTeczka.wykazHtml(teczka(w, tylko, null, pcId));
    document.body.classList.add('druk'); window.print();
    setTimeout(function () { document.body.classList.remove('druk'); }, 500);
  }
  function podczesc(id) { var z = null; M.forEach(function (f) { f.osoby.forEach(function (w) { w.czesci.forEach(function (c) { c.podcz.forEach(function (x) { if (x.pc.id === id) z = x; }); }); }); }); return z; }

  // ---------------- sub-parts: create, change, remove ----------------
  var pcd = { pc: null, w: null, cz: '' };
  function otworzPc(pc, workerId, cz) {
    if (!moznaEdytowac()) return komunikat(esc(window.PortalUpr ? window.PortalUpr.komunikat('kadry.akta.edycja') : 'Brak uprawnienia.'));
    pcd = { pc: pc, w: workerId, cz: cz };
    var nast = pcs.filter(function (x) { return x.worker_id === workerId && x.czesc === cz; }).length + 1;
    $('pcdT').textContent = pc ? 'Podczęść ' + cz + pc.nr : cz === 'D' ? 'Nowa kara — część D' + nast : cz === 'E' ? 'Nowa kontrola — część E' + nast : 'Nowa podczęść ' + cz + nast;
    $('pcdOpis').textContent = cz === 'D' ? 'Każda kara porządkowa ma własną wydzieloną część z odpisem zawiadomienia i dokumentami tej kary (§ 4 ust. 3). Po roku nienagannej pracy kara jest niebyła i całą część usuwa się z akt (art. 113 KP).'
      : cz === 'E' ? 'Każda kontrola trzeźwości lub na obecność środków działających podobnie do alkoholu ma własną wydzieloną część (§ 4 ust. 4). Informacje przechowuje się najwyżej rok od ich zebrania, dłużej tylko przy karze albo postępowaniu (art. 22¹c § 6–9 KP).'
      : 'Dokumenty powiązane tematycznie można trzymać w wydzielonej części z własną numeracją i wykazem (§ 4 ust. 2).';
    $('pcdNazwa').value = pc ? pc.nazwa || '' : '';
    $('pcdDataL').textContent = cz === 'D' ? 'Data ukarania (zawiadomienia o karze)' : cz === 'E' ? 'Data kontroli (zebrania informacji)' : 'Data (opcjonalnie)';
    $('pcdData').value = pc ? pc.data || '' : ''; $('pcdData').required = cz === 'D' || cz === 'E';
    $('pcdE').hidden = cz !== 'E'; $('pcdUsunW').hidden = cz !== 'D' && cz !== 'E';
    var kary = pcs.filter(function (x) { return x.worker_id === workerId && x.czesc === 'D'; });
    $('pcdKara').innerHTML = '<option value="">— nie —</option>' + kary.map(function (x) { return '<option value="' + x.id + '"' + (pc && pc.kara_id === x.id ? ' selected' : '') + '>D' + x.nr + (x.nazwa ? ' — ' + esc(x.nazwa) : '') + (x.data ? ' (' + pl(x.data) + ')' : '') + '</option>'; }).join('');
    $('pcdPost').checked = !!(pc && pc.postepowanie);
    $('pcdUsun').value = pc ? pc.usun_od || '' : '';
    $('pcdMsg').textContent = ''; pcdTermin();
    pokaz('pcd', 'pcdData');
  }
  function pcdWartosci() {
    var v = { nazwa: $('pcdNazwa').value.trim(), data: $('pcdData').value || null };
    if (pcd.cz === 'E') { v.kara_id = $('pcdKara').value || null; v.postepowanie = $('pcdPost').checked; }
    if (pcd.cz === 'D' || pcd.cz === 'E') v.usun_od = $('pcdUsun').value || null;
    return v;
  }
  // what the law gives, live, while the person fills the form
  function pcdTermin() {
    if (pcd.cz !== 'D' && pcd.cz !== 'E') { $('pcdTermin').textContent = ''; return; }
    var v = pcdWartosci(), t = terminUsuniecia(Object.assign({ id: pcd.pc ? pcd.pc.id : '-', czesc: pcd.cz }, v), pcs);
    $('pcdTermin').textContent = t.data ? 'Do usunięcia od ' + pl(t.data) + ' — ' + t.powod + '. W tym dniu portal da kadrom zadanie; sam niczego nie usuwa.' : t.powod ? 'Termin usunięcia: ' + t.powod + '.' : '';
  }
  ['pcdData', 'pcdKara', 'pcdPost', 'pcdUsun'].forEach(function (id) { $(id).addEventListener('change', pcdTermin); $(id).addEventListener('input', pcdTermin); });
  $('pcdCancel').addEventListener('click', function () { schowaj('pcd'); });
  $('pcdSave').addEventListener('click', async function () {
    var v = pcdWartosci();
    if ((pcd.cz === 'D' || pcd.cz === 'E') && !v.data) { $('pcdMsg').textContent = pcd.cz === 'D' ? 'Wpisz datę ukarania.' : 'Wpisz datę kontroli.'; return; }
    this.disabled = true;
    var out = await wolaj(SKANY, Object.assign(pcd.pc ? { action: 'podczesc_zmien', id: pcd.pc.id } : { action: 'podczesc_nowa', worker_id: pcd.w, czesc: pcd.cz }, v));
    this.disabled = false;
    if (!out || out.error) { $('pcdMsg').textContent = 'Błąd: ' + ((out && out.error) || 'nie udało się'); return; }
    schowaj('pcd');
    var pc = out.podczesc;
    ex.open['w|' + pcd.w] = true; ex.sel = { w: pcd.w, p: pc.czesc, s: pc.id }; ex.glowa = '';
    await przeladuj();
    komunikat(pcd.pc ? 'Zapisano podczęść ' + pc.czesc + pc.nr + '.' : 'Utworzono część ' + pc.czesc + pc.nr + '. Przenieś do niej dokumenty (zaznacz → „Przenieś…”, albo przeciągnij na nią w drzewie) albo dodaj pliki z dysku.');
  });
  async function usunPc(x, w) {
    if (!moznaEdytowac()) return;
    var dzis = dzisiaj(), wczesniej = !x.termin.data || x.termin.data > dzis;
    var tekst = 'Usunąć całą część ' + x.oz + ' z akt: ' + w.nazwa + '?\n\n' + x.docs.length + ' dok. zostanie usuniętych z portalu na zawsze — także ich strony z oryginalnego skanu. Pozostałe podczęści ' + x.pc.czesc + ' dostaną kolejne numery.' +
      (wczesniej ? '\n\nUWAGA: termin ustawowy ' + (x.termin.data ? 'to ' + pl(x.termin.data) : 'nie jest ustalony (' + x.termin.powod + ')') + '. Usuwaj wcześniej tylko wtedy, gdy ' + (x.pc.czesc === 'D' ? 'pracodawca uznał karę za niebyłą, uwzględnił sprzeciw albo sąd uchylił karę.' : x.pc.czesc === 'E' ? 'informacje nie są już potrzebne (kara niebyła, postępowanie zakończone).' : 'jest powód.') : '') +
      '\n\nUsuń też tę część z akt papierowych.';
    if (!confirm(tekst)) return;
    var out = await wolaj(SKANY, { action: 'podczesc_usun', id: x.pc.id, potwierdz: true });
    if (!out || out.error) return komunikat('<span class="err">Nie udało się: ' + esc((out && out.error) || '') + '</span>');
    ex.sel = { w: w.id, p: x.pc.czesc }; ex.glowa = '';
    await przeladuj();
    komunikat('Usunięto część ' + esc(x.oz) + ' (' + out.dokumentow + ' dok.' + (out.zrodel ? ', poprawiono oryginalne skany: ' + out.zrodel : '') + ')' + (out.przenumerowano ? '; pozostałe części mają nowe numery' : '') + '.' + (out.zrodel_niezmienionych ? ' <span class="err">Nie udało się wyciąć stron z ' + out.zrodel_niezmienionych + ' oryginalnego skanu — usuń go ręcznie w „Pliki źródłowe”.</span>' : ''));
  }
  var pracuje = false;
  async function pobierzTeczke(rodzaj, w, ids, el) {
    if (pracuje || !window.AktaTeczka) return;
    // selected documents of several people (search results): one folder per person
    var tz = [];
    if (w) tz.push(teczka(w, null, ids));
    else { M.forEach(function (f) { f.osoby.forEach(function (o) { if (o.docs.some(function (d) { return ids.indexOf(d.id) !== -1; })) tz.push(teczka(o, null, ids)); }); }); }
    var wszystkie = []; tz.forEach(function (t) { t.czesci.forEach(function (c) { c.docs.forEach(function (d) { wszystkie.push(d); }); }); });
    if (!wszystkie.length) return;
    var mb = wszystkie.reduce(function (s, d) { return s + (d.rozmiar || 0); }, 0) / 1048576;
    if (rodzaj === 'pdf' && mb > 150 && !confirm('Pliki tej teczki mają razem ok. ' + Math.round(mb) + ' MB — jeden PDF może być za duży dla przeglądarki. Spróbować mimo to? (Bezpieczniej: „Pobierz teczkę (ZIP)”.)')) return;
    pracuje = true; if (el) el.disabled = true;
    try {
      komunikat('Przygotowuję adresy plików…');
      var urls = await adresy(wszystkie.map(function (d) { return d.id; }), 'teczka');
      var postep = function (n, z) { komunikat((rodzaj === 'pdf' ? 'Składam PDF' : 'Pakuję ZIP') + ': ' + n + ' z ' + z + ' dok.…'); };
      var data = (tz.length === 1 ? tz[0].osoba : 'wybrane dokumenty') + ' ' + tz[0].dzis, nazwa = window.AktaTeczka.bezpieczna('Akta ' + data, 90);
      if (rodzaj === 'pdf') {
        var p = await window.AktaTeczka.pdfTeczki(tz[0], urls, postep);
        window.AktaTeczka.zapisz(new Blob([p.bytes], { type: 'application/pdf' }), nazwa + '.pdf');
        komunikat('Gotowe: PDF, ' + p.stron + ' str.' + (p.bledow ? ' — ' + p.bledow + ' plik(ów) nie dało się dołączyć (strona z informacją w środku).' : ''));
      } else {
        var pliki = [], braki = 0;
        for (var i = 0; i < tz.length; i++) { var r = await window.AktaTeczka.zipTeczki(tz[i], urls, postep); pliki.push(r.blob); braki += r.braki; }
        var blob = pliki.length === 1 ? pliki[0] : await polaczZipy(tz, urls, postep);
        window.AktaTeczka.zapisz(blob, nazwa + '.zip');
        komunikat('Gotowe: ZIP, ' + wszystkie.length + ' dok.' + (braki ? ' — ' + braki + ' nie udało się pobrać (lista w BRAKI.txt).' : '') + ' W środku wykaz dokumentów każdej części.');
      }
    } catch (e) { komunikat('<span class="err">Nie udało się: ' + esc(e.message || e) + '</span>'); }
    pracuje = false; if (el) el.disabled = false;
  }
  // several people in one ZIP: the files are fetched once more inside one archive (addresses live 15 minutes)
  async function polaczZipy(tz, urls, postep) {
    var A = window.AktaTeczka, files = [], enc = new TextEncoder();
    for (var i = 0; i < tz.length; i++) {
      var os = A.bezpieczna(tz[i].osoba, 60);
      files.push({ nazwa: os + '/00 Wykaz dokumentów.html', bytes: enc.encode(A.wykazHtml(tz[i], true)) });
      var l = A._plikiZip(tz[i]);
      for (var j = 0; j < l.length; j++) {
        if (postep) postep(j, l.length);
        try { var r = await fetch(urls[l[j].d.id], { credentials: 'omit', cache: 'no-store' }); if (r.ok) files.push({ nazwa: l[j].nazwa, bytes: new Uint8Array(await r.arrayBuffer()) }); } catch (e) { /* listed as missing in the person's own ZIP */ }
      }
    }
    return A._zip(files);
  }

  // ---------------- picking a person (move and upload dialogs) ----------------
  function kandydaci(q, wybrany, obecny) {
    var term = norm(q.trim());
    var l = workers.filter(function (w) { return term ? norm(w.worker_name + ' ' + w.firma).indexOf(term) !== -1 : w.id === obecny; })
      .sort(function (a, b) { return (b.id === obecny) - (a.id === obecny) || a.worker_name.localeCompare(b.worker_name, 'pl'); }).slice(0, 40);
    return l.length ? l.map(function (w) {
      return '<button type="button" class="cand' + (wybrany && wybrany.id === w.id ? ' on' : '') + '" data-w="' + w.id + '" aria-pressed="' + !!(wybrany && wybrany.id === w.id) + '"><b>' + esc(w.worker_name) + '</b> <small>' + esc(w.firma) + (w.status === 'archiwum' ? ' · archiwum' : '') + (w.id === obecny ? ' · obecna teczka' : '') + '</small></button>';
    }).join('') : '<div class="empty" style="padding:14px">' + (term ? 'Brak takiej osoby w Rejestrze.' : 'Wpisz nazwisko, aby wyszukać pracownika.') + '</div>';
  }
  function pracownik(id) { return workers.filter(function (w) { return w.id === id; })[0] || null; }
  var otwieracz = null;
  function pokaz(id, fokus) { otwieracz = document.activeElement; $(id).hidden = false; setTimeout(function () { var f = $(fokus); if (f) f.focus(); }, 0); }
  function schowaj(id) { $(id).hidden = true; if (otwieracz && document.contains(otwieracz)) otwieracz.focus(); otwieracz = null; }
  // retention of the whole file: its dialogs and the printed record live in akta-przechowanie.js
  function PZ() { return window.AktaPrzechowanie || null; }
  if (PZ()) PZ().init({ wolaj: function (b) { return wolaj(SKANY, b); }, pokaz: pokaz, schowaj: schowaj, komunikat: komunikat,
    odswiez: async function (t) { ex.glowa = ''; await przeladuj(); komunikat(t); } });
  function opcjeCzesci(wybrana, bezZmian) { return (bezZmian ? '<option value="">— bez zmian —</option>' : '') + ORDER.map(function (p) { return '<option value="' + p + '"' + (wybrana === p ? ' selected' : '') + '>' + WYBOR[p] + '</option>'; }).join(''); }

  // ---------------- moving documents ----------------
  var prz = { ids: [], w: null, obecny: null };
  function otworzPrzenies(ids, cel) {
    ids = ids.filter(function (id) { var d = dokument(id); return d && d.status === 'przypisany'; });
    if (!ids.length) return;
    if (!moznaEdytowac()) return komunikat(esc(window.PortalUpr ? window.PortalUpr.komunikat('kadry.akta.edycja') : 'Brak uprawnienia.'));
    var osoby = {}; ids.forEach(function (id) { osoby[dokument(id).worker_id] = 1; });
    prz = { ids: ids, obecny: Object.keys(osoby).length === 1 ? Object.keys(osoby)[0] : null, w: cel && cel.w ? pracownik(cel.w) : null };
    var czesci = {}; ids.forEach(function (id) { czesci[czescDok(dokument(id))] = 1; });
    $('przIle').textContent = (ids.length === 1 ? 'Dokument: ' + (dokument(ids[0]).rodzaj || dokument(ids[0]).nazwa) : 'Dokumentów: ' + ids.length) + ' · teraz: ' + Object.keys(czesci).map(function (c) { return AKTA[c] ? 'część ' + c : KROTKO[c]; }).join(', ');
    prz.czesci = Object.keys(czesci);
    $('przPart').innerHTML = opcjeCzesci(cel && cel.p ? cel.p : '', true);
    przPc(cel && cel.s ? cel.s : '-');
    $('przQ').value = prz.w && prz.w.id !== prz.obecny ? prz.w.worker_name : '';
    $('przCands').innerHTML = kandydaci($('przQ').value, prz.w, prz.obecny);
    $('przMsg').textContent = '';
    pokaz('prz', cel && cel.p ? 'przSave' : 'przPart');
  }
  // sub-parts of the target person and part: "bez zmian" (-), out of any (""), or one of them
  function przPc(wybrana) {
    var wid = prz.w ? prz.w.id : prz.obecny, cz = $('przPart').value || (prz.czesci.length === 1 ? prz.czesci[0] : '');
    var l = wid && cz ? pcs.filter(function (x) { return x.worker_id === wid && x.czesc === cz; }).sort(function (a, b) { return a.nr - b.nr; }) : [];
    if (wybrana === undefined) wybrana = $('przPc').value;
    $('przPcW').hidden = !l.length && !prz.ids.some(function (id) { return dokument(id) && dokument(id).podczesc; });
    $('przPc').innerHTML = '<option value="-">— bez zmian —</option><option value="">poza podczęściami (sama część ' + esc(cz) + ')</option>' + l.map(function (x) { return '<option value="' + x.id + '">' + x.czesc + x.nr + (x.nazwa ? ' — ' + esc(x.nazwa) : '') + (x.data ? ' (' + pl(x.data) + ')' : '') + '</option>'; }).join('');
    $('przPc').value = l.some(function (x) { return x.id === wybrana; }) || wybrana === '' ? wybrana : '-';
  }
  $('przPart').addEventListener('change', function () { przPc(); });
  $('przQ').addEventListener('input', function () { prz.w = null; $('przCands').innerHTML = kandydaci(this.value, prz.w, prz.obecny); przPc(); });
  $('przCands').addEventListener('click', function (e) { var b = e.target.closest('[data-w]'); if (!b) return; prz.w = pracownik(b.getAttribute('data-w')); $('przCands').innerHTML = kandydaci($('przQ').value, prz.w, prz.obecny); przPc(); });
  $('przCancel').addEventListener('click', function () { schowaj('prz'); });
  $('przSave').addEventListener('click', async function () {
    var cz = $('przPart').value, w = prz.w && prz.w.id !== prz.obecny ? prz.w : null, pcv = $('przPc').value;
    if (!cz && !w && pcv === '-') { $('przMsg').textContent = 'Wybierz część albo osobę, do której mają trafić dokumenty.'; return; }
    if (w && !confirm('Przenieść ' + (prz.ids.length === 1 ? 'dokument' : prz.ids.length + ' dok.') + ' do teczki: ' + w.worker_name + (w.firma ? ' (' + w.firma + ')' : '') + '?')) return;
    this.disabled = true; $('przMsg').textContent = 'Przenoszę…';
    var cel = { action: 'przenies', ids: prz.ids, worker_id: w ? w.id : null, czesc: cz || null };
    if (pcv !== '-') cel.podczesc_id = pcv || null;
    var out = await wolaj(SKANY, cel);
    if (out && out.error === 'Nieznana akcja.') out = await przeniesTutaj(prz.ids, w, cz);
    this.disabled = false;
    if (!out || out.error) { $('przMsg').textContent = 'Błąd: ' + ((out && out.error) || 'nie udało się'); return; }
    schowaj('prz'); ex.zazn = {};
    var pcN = pcv && pcv !== '-' ? pcs.filter(function (x) { return x.id === pcv; })[0] : null;
    var dokad = [w ? 'do teczki: ' + esc(w.worker_name) : '', pcN ? 'do części ' + pcN.czesc + pcN.nr : cz ? (AKTA[cz] ? 'do części ' + cz : 'do: ' + esc(KROTKO[cz])) : '', pcv === '' ? 'poza podczęści' : ''].filter(Boolean).join(', ');
    ex.msg = 'Przeniesiono ' + out.przeniesiono + ' dok. ' + dokad + '.' + (out.pominiete && out.pominiete.filter(function (x) { return x.powod !== 'bez zmian'; }).length ? ' Pominięto: ' + out.pominiete.filter(function (x) { return x.powod !== 'bez zmian'; }).length + '.' : '');
    var msg = ex.msg;
    await przeladuj(); komunikat(msg);
  });
  // before `skany` is redeployed: the same change through the table (the database trail notes it)
  async function przeniesTutaj(ids, w, cz) {
    var pola = {}; if (w) { pola.worker_id = w.id; pola.worker_name = w.worker_name; pola.nip = w.nip || null; pola.firma = w.firma || null; } if (cz) pola.czesc = cz;
    if (!w && !cz) return { error: 'Funkcja portalu nie jest jeszcze zaktualizowana — spróbuj za chwilę.' };
    var u = await window.sb.from(T).update(pola).in('id', ids).eq('status', 'przypisany').select('id');
    return u.error ? { error: u.error.message } : { ok: true, przeniesiono: (u.data || []).length, pominiete: [] };
  }

  // ---------------- adding files straight into a file ----------------
  var dod = { w: null, pliki: [] };
  function otworzDodaj(workerId, cz, pliki, pcId) {
    if (!moznaDodac()) return komunikat(esc(window.PortalUpr ? window.PortalUpr.komunikat('kadry.akta.dodaj') : 'Brak uprawnienia.'));
    dod = { w: workerId ? pracownik(workerId) : null, pliki: [] };
    $('dodQ').value = dod.w ? dod.w.worker_name : '';
    $('dodCands').innerHTML = kandydaci($('dodQ').value, dod.w, null);
    $('dodPart').innerHTML = opcjeCzesci(cz || domyslnaCzesc(workerId), false);
    dodPc(pcId || '');
    $('dodDate').value = ''; $('dodKind').value = ''; $('dodMsg').textContent = ''; $('dodSave').disabled = false;
    dodajPliki(pliki || []);
    pokaz('dod', dod.w ? (pliki && pliki.length ? 'dodKind' : 'dodDrop') : 'dodQ');
  }
  function domyslnaCzesc(workerId) {
    var w = null; M.forEach(function (f) { if (f.w[workerId]) w = f.w[workerId]; });
    return w && w.k && w.k.umowa === 'zlecenie' ? 'Z' : 'B';
  }
  function dodajPliki(list) {
    var pominiete = 0;
    Array.prototype.forEach.call(list, function (f) { if (przyjmie(f)) dod.pliki.push({ file: f, state: '', cls: 'p-grey' }); else pominiete++; });
    rysujDod(pominiete ? pominiete + ' plik(ów) pominięto — ' + ODMOWA + '.' : '');
  }
  function rysujDod(msg) {
    $('dodLista').innerHTML = dod.pliki.map(function (x, i) { return '<div class="q"><span>' + esc(x.file.name) + ' <small>' + Math.max(1, Math.round(x.file.size / 1024)) + ' KB</small></span>' + (x.state ? '<span class="pill ' + x.cls + '">' + esc(x.state) + '</span>' : '<button type="button" class="mini del" data-usun="' + i + '" aria-label="Usuń z listy: ' + esc(x.file.name) + '">×</button>') + '</div>'; }).join('');
    if (msg != null) $('dodMsg').textContent = msg;
  }
  function dodPc(wybrana) {
    var cz = $('dodPart').value, l = dod.w ? pcs.filter(function (x) { return x.worker_id === dod.w.id && x.czesc === cz; }).sort(function (a, b) { return a.nr - b.nr; }) : [];
    $('dodPcW').hidden = !l.length;
    $('dodPc').innerHTML = '<option value="">— bez podczęści —</option>' + l.map(function (x) { return '<option value="' + x.id + '"' + (x.id === wybrana ? ' selected' : '') + '>' + x.czesc + x.nr + (x.nazwa ? ' — ' + esc(x.nazwa) : '') + '</option>'; }).join('');
  }
  $('dodPart').addEventListener('change', function () { dodPc(''); });
  $('dodQ').addEventListener('input', function () { dod.w = null; $('dodCands').innerHTML = kandydaci(this.value, null, null); });
  $('dodCands').addEventListener('click', function (e) { var b = e.target.closest('[data-w]'); if (!b) return; dod.w = pracownik(b.getAttribute('data-w')); $('dodCands').innerHTML = kandydaci($('dodQ').value, dod.w, null); $('dodPart').value = domyslnaCzesc(dod.w.id); dodPc(''); });
  $('dodLista').addEventListener('click', function (e) { var b = e.target.closest('[data-usun]'); if (b) { dod.pliki.splice(Number(b.getAttribute('data-usun')), 1); rysujDod(); } });
  var dodDrop = $('dodDrop');
  dodDrop.addEventListener('click', function () { $('dodFile').click(); });
  dodDrop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('dodFile').click(); } });
  $('dodFile').addEventListener('change', function () { dodajPliki(this.files); this.value = ''; });
  ['dragenter', 'dragover'].forEach(function (ev) { dodDrop.addEventListener(ev, function (e) { e.preventDefault(); dodDrop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { dodDrop.addEventListener(ev, function (e) { e.preventDefault(); dodDrop.classList.remove('over'); }); });
  dodDrop.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files) dodajPliki(e.dataTransfer.files); });
  $('dodCancel').addEventListener('click', function () { schowaj('dod'); });
  $('dodSave').addEventListener('click', async function () {
    var w = dod.w, cz = $('dodPart').value, pcId = $('dodPc').value || null, data = $('dodDate').value || null, rodzaj = $('dodKind').value.trim();
    if (!w) { $('dodMsg').textContent = 'Wybierz osobę z Rejestru.'; return; }
    var doWyslania = dod.pliki.filter(function (x) { return x.state !== 'dodany'; });
    if (!doWyslania.length) { $('dodMsg').textContent = 'Dodaj co najmniej jeden plik.'; return; }
    this.disabled = true; var bledow = 0, ok = 0;
    for (var i = 0; i < doWyslania.length; i++) {
      var x = doWyslania[i]; x.state = 'wysyłam…'; x.cls = 'p-navy'; rysujDod('');
      try {
        var id = crypto.randomUUID(), path = id + '/' + bezpiecznaSciezka(x.file.name), mime = typPliku(x.file);
        var up = await window.sb.storage.from(BUCKET).upload(path, x.file, { contentType: mime, upsert: false });
        if (up.error) throw new Error(up.error.message);
        // filed at once, as the person said: no reading, no proposal; the description is the person's
        var ins = await window.sb.from(T).insert({ id: id, path: path, nazwa: x.file.name.slice(0, 200), rozmiar: x.file.size, mime: mime, status: 'przypisany',
          worker_id: w.id, worker_name: w.worker_name, nip: w.nip || null, firma: w.firma || null, czesc: cz, podczesc: pcId, data_dok: data, rodzaj: (rodzaj || x.file.name.replace(/\.[a-z0-9]{2,5}$/i, '')).slice(0, 200) }).select().single();
        if (ins.error) { await window.sb.storage.from(BUCKET).remove([path]); throw new Error(ins.error.message); }
        rows.unshift(lekki(ins.data)); x.state = 'dodany'; x.cls = 'p-ok'; ok++;
      } catch (e) { x.state = 'błąd: ' + (e.message || e); x.cls = 'p-red'; bledow++; }
      rysujDod();
    }
    this.disabled = false;
    if (bledow) { $('dodMsg').textContent = 'Dodano ' + ok + ', błędów: ' + bledow + ' — popraw i kliknij jeszcze raz (dodane pliki nie zostaną wysłane drugi raz).'; await wczytajKompl(); render(); return; }
    schowaj('dod');
    // the person sees where the files went
    ex.open['w|' + w.id] = true; ex.sel = pcId ? { w: w.id, p: cz, s: pcId } : { w: w.id, p: cz }; ex.glowa = '';
    await przeladuj();
    komunikat('Dodano ' + ok + ' dok. do: ' + esc(w.worker_name) + ' › ' + (AKTA[cz] ? 'część ' + cz : esc(KROTKO[cz])) + '. Rodzaj i datę możesz poprawić przyciskiem „Zmień”.');
  });

  // ---------------- dragging: files from the disk, documents onto the tree ----------------
  var TYP_DOK = 'application/x-akta-dokumenty';
  function maPliki(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') !== -1; }
  function maDok(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], TYP_DOK) !== -1; }
  function celTree(e) {
    var it = e.target.closest && e.target.closest('.ti.l2,.ti.l3,.ti.l4'); if (!it) return null;
    var p = it.getAttribute('data-tk').split('|'), pc = p[0] === 's' ? pcs.filter(function (x) { return x.id === p[2]; })[0] : null;
    return /^n:/.test(p[1]) ? null : { el: it, w: p[1], p: pc ? pc.czesc : p[0] === 'p' ? p[2] : '', s: pc ? pc.id : '' };
  }
  $('exDocs').addEventListener('dragstart', function (e) {
    var row = e.target.closest('.dr[data-id]'); if (!row || row.closest('.src')) return;
    var id = row.getAttribute('data-id'), ids = ex.zazn[id] ? zaznaczone() : [id];
    e.dataTransfer.setData(TYP_DOK, JSON.stringify(ids)); e.dataTransfer.effectAllowed = 'move';
  });
  var tree = $('tree');
  tree.addEventListener('dragover', function (e) {
    var c = celTree(e); tree.querySelectorAll('.ti.over').forEach(function (x) { if (!c || x !== c.el) x.classList.remove('over'); });
    if (!c || !((maPliki(e) && moznaDodac()) || (maDok(e) && moznaEdytowac()))) return;
    e.preventDefault(); c.el.classList.add('over'); e.dataTransfer.dropEffect = maDok(e) ? 'move' : 'copy';
  });
  tree.addEventListener('dragleave', function (e) { var c = celTree(e); if (c && !c.el.contains(e.relatedTarget)) c.el.classList.remove('over'); });
  tree.addEventListener('drop', function (e) {
    var c = celTree(e); tree.querySelectorAll('.ti.over').forEach(function (x) { x.classList.remove('over'); });
    if (!c) return;
    e.preventDefault();
    if (maDok(e)) { try { otworzPrzenies(JSON.parse(e.dataTransfer.getData(TYP_DOK)), { w: c.w, p: c.p, s: c.s }); } catch (x) { /* nothing dragged */ } return; }
    if (maPliki(e)) otworzDodaj(c.w, c.p, e.dataTransfer.files, c.s);
  });
  var exR = $('exR');
  exR.addEventListener('dragover', function (e) {
    if (!maPliki(e) || !exR.classList.contains('dropok')) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
    exR.classList.add('over');
    var s = e.target.closest && e.target.closest('section.cz'); exR.querySelectorAll('section.cz.over').forEach(function (x) { if (x !== s) x.classList.remove('over'); }); if (s) s.classList.add('over');
  });
  // the history of one file: loaded when opened (who saw it is itself a matter of record, so only on demand)
  exR.addEventListener('toggle', function (e) {
    var d = e.target; if (!d.matches || !d.matches('details[data-hist]') || !d.open || !window.AktaDziennik) return;
    window.AktaDziennik.historia(d.getAttribute('data-hist'), d.querySelector('.histb'), function (k) { wybierz(k, null, false); });
  }, true);
  exR.addEventListener('dragleave', function (e) { if (!exR.contains(e.relatedTarget)) { exR.classList.remove('over'); exR.querySelectorAll('section.cz.over').forEach(function (x) { x.classList.remove('over'); }); } });
  exR.addEventListener('drop', function (e) {
    exR.classList.remove('over'); var s = e.target.closest && e.target.closest('section.cz'); exR.querySelectorAll('section.cz.over').forEach(function (x) { x.classList.remove('over'); });
    if (!maPliki(e) || !exR.classList.contains('dropok')) return;
    e.preventDefault();
    var z = biezacy(); if (!z.w) return;
    otworzDodaj(z.w.id, s ? s.getAttribute('data-cz') : z.c ? z.c.cz : '', e.dataTransfer.files, s ? s.getAttribute('data-pc') || '' : z.s ? z.s.pc.id : '');
  });
  // a file dropped next to the targets must not replace the page with itself
  ['dragover', 'drop'].forEach(function (ev) { $('p-teczki').addEventListener(ev, function (e) { if (maPliki(e)) e.preventDefault(); }); });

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
  async function openEdit(r) {
    // the list holds light rows: the reading (candidates, what was read) comes with the full row
    if (r.ai === undefined) { var f = await window.sb.from(T).select('*').eq('id', r.id).single(); if (f.data) Object.assign(r, f.data); }
    editing = r; picked = r.worker_id ? workers.filter(function (w) { return w.id === r.worker_id; })[0] || null : null;
    var ai = r.ai || {};
    $('edFile').textContent = 'Plik: ' + r.nazwa;
    $('edAi').textContent = ai.pracownik ? 'Odczytano: ' + [[ai.pracownik.imie, ai.pracownik.nazwisko].filter(Boolean).join(' '), ai.pracodawca && ai.pracodawca.nazwa].filter(Boolean).join(' · ') + (ai.pewnosc ? ' (pewność: ' + ai.pewnosc + ')' : '') : '';
    $('edQ').value = picked ? picked.worker_name : '';
    $('edPart').innerHTML = opcjeCzesci(r.czesc || 'B', false);
    $('edDate').value = r.data_dok || ''; $('edKind').value = r.rodzaj || ''; $('edMsg').textContent = '';
    drawCands(); pokaz('edit', 'edKind');
  }
  $('edQ').addEventListener('input', function () { picked = null; drawCands(); });
  $('edCands').addEventListener('click', function (e) { var b = e.target.closest('[data-w]'); if (!b) return; picked = workers.filter(function (w) { return w.id === b.getAttribute('data-w'); })[0]; $('edQ').value = picked.worker_name; drawCands(); });
  $('edCancel').addEventListener('click', function () { schowaj('edit'); });
  $('edSave').addEventListener('click', async function () {
    if (!picked) { $('edMsg').textContent = 'Wybierz pracownika z listy.'; return; }
    this.disabled = true;
    var u = await window.sb.from(T).update({
      status: 'przypisany', worker_id: picked.id, worker_name: picked.worker_name, nip: picked.nip || null, firma: picked.firma || null,
      czesc: $('edPart').value, data_dok: $('edDate').value || null, rodzaj: $('edKind').value.trim() || null, sprawdzil: me, sprawdzono_at: new Date().toISOString(),
    }).eq('id', editing.id).select().single();
    this.disabled = false;
    if (u.error) { $('edMsg').textContent = 'Błąd: ' + u.error.message; return; }
    Object.assign(editing, u.data); editing.typ = undefined; lekki(editing); schowaj('edit');
    await wczytajKompl(); render();
    rozdziel(editing);
  });
  // dialogs: a click beside the sheet or Esc closes them; Esc also clears the ticks; / goes to the search
  ['edit', 'prz', 'dod', 'pcd'].forEach(function (id) { $(id).addEventListener('click', function (e) { if (e.target === $(id)) schowaj(id); }); });
  document.addEventListener('keydown', function (e) {
    var otw = document.querySelector('.modal:not([hidden])');
    if (e.key === 'Escape' && otw) { e.preventDefault(); schowaj(otw.id); return; }
    var t = e.target, pisze = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if (otw || pisze || tab !== 'teczki' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '/') { e.preventDefault(); $('exQ').focus(); }
    else if (e.key === 'Escape' && zaznaczone().length && !(window.AktaPodglad && window.AktaPodglad.otwarty())) { ex.zazn = {}; rysujPrawy(); }
  });

  // ---------------- load ----------------
  async function load() {
    if (!window.sb) return;
    me = (window.PortalUser && window.PortalUser.email) || '';
    var h = czytajHash();
    if (h.tab) { tab = h.tab; wanted = h.tab; zHasha = true; if (h.w) ex.sel = { w: h.w }; }
    try { rows = await wczytaj(); } catch (e) { $('tree').innerHTML = '<div class="empty">Błąd: ' + esc(e.message || e) + '</div>'; return; }
    if (!zHasha && doSprawdzenia().length && !rows.some(function (x) { return x.status === 'przypisany'; })) tab = 'sprawdzenie';
    render();
    await wczytajKompl(); render();
    if (window.AktaSkany) window.AktaSkany.start();
    // workers for manual assignment, moving and adding (all, also the archive)
    for (var from = 0; ; from += 1000) {
      var w = await window.sb.from('zatrudnienie_zgloszenia').select('id,worker_name,status,nip:payload->>z_nip,firma:payload->>z_nazwa').range(from, from + 999);
      if (w.error || !w.data) break;
      workers = workers.concat(w.data.map(function (x) { return { id: x.id, worker_name: x.worker_name || '', status: x.status, nip: (x.nip || '').replace(/\D/g, ''), firma: x.firma || '' }; }));
      if (w.data.length < 1000) break;
    }
    try {
      var res = await (window.KlienciCache ? window.KlienciCache.fetch : fetch)(KL, { headers: { apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + await token() } });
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
    czas: function () { return ex.czas; },
  };
  document.addEventListener('portal:access', function () { me = (window.PortalUser && window.PortalUser.email) || me; if (tab === 'teczki') { ex.glowa = ''; rysujPrawy(); } });
  load();
})();
