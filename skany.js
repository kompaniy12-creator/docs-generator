/* Skany akt — the page of the person who scans the office's paper personnel files (skany.html#t=<token>).
   No sign-in and no portal access: the token in the link is the only key; it travels in the x-skany-token
   header to the `skany` function and never in an address a server sees. The page can only send: every file gets a
   one-time upload address in a private quarantine store; nothing can be listed, opened or downloaded here —
   the list below is this visit's own queue, kept in memory only. */
(function () {
  'use strict';
  var FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/skany';
  var MAX = 24 * 1024 * 1024, DUZE = 4.5 * 1024 * 1024, BOK = 3000;
  var EXT = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', tif: 'image/tiff', tiff: 'image/tiff' };
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  var token = '';
  // only the fragment: a token in ?t= would reach the web server's logs, so such a link is not accepted
  var m = /[#&]t=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/.exec(location.hash);
  if (m) token = m[1];
  var partia = (crypto.randomUUID ? crypto.randomUUID() : ''), queue = [], running = 0, nr = 0;

  async function call(body) {
    var res, out;
    try { res = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-skany-token': token }, body: JSON.stringify(body) }); out = await res.json(); }
    catch (e) { var off = new Error('Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie.'); off.siec = true; throw off; }
    if (!res.ok || out.error) { var err = new Error(out.error || 'Błąd ' + res.status); err.kod = out.kod; err.status = res.status; throw err; }
    return out;
  }
  function gate(msg) { $('lead').hidden = true; $('app').hidden = true; $('gateMsg').textContent = msg; $('gate').hidden = false; }

  function rodzaj(f) {
    var e = (/\.([A-Za-z0-9]{2,5})$/.exec(f.name || '') || [])[1];
    if (e) return EXT[e.toLowerCase()] || '';
    return /^(application\/pdf|image\/(jpeg|png|webp|heic|heif|tiff))$/.test(f.type) ? f.type : '';
  }
  // A photo the reader cannot open (HEIC, TIFF) or a very large one is redrawn as a JPEG when this browser can
  // decode it; otherwise the original goes as it is and the office converts it.
  async function przygotuj(f, mime) {
    if (mime === 'application/pdf') return { plik: f, mime: mime, nazwa: f.name };
    var trzeba = mime === 'image/heic' || mime === 'image/heif' || mime === 'image/tiff' || f.size > DUZE;
    if (!trzeba) return { plik: f, mime: mime, nazwa: f.name };
    try {
      var bmp = await createImageBitmap(f);
      var k = Math.min(1, BOK / Math.max(bmp.width, bmp.height));
      var c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      if (bmp.close) bmp.close();
      var blob = await new Promise(function (ok) { c.toBlob(ok, 'image/jpeg', 0.88); });
      if (!blob || !blob.size) throw new Error('pusty');
      return { plik: blob, mime: 'image/jpeg', nazwa: (f.name || 'zdjecie').replace(/\.[A-Za-z0-9]{2,5}$/, '') + '.jpg' };
    } catch (e) { return { plik: f, mime: mime, nazwa: f.name }; }
  }
  async function sha256(blob) {
    var h = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return Array.prototype.map.call(new Uint8Array(h), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }
  function wyslij(url, blob, mime, nazwa, postep) {
    return new Promise(function (ok, zle) {
      var x = new XMLHttpRequest(), fd = new FormData();
      fd.append('cacheControl', '3600');
      fd.append('', new File([blob], nazwa, { type: mime }));
      x.open('PUT', url);
      x.setRequestHeader('x-upsert', 'false');
      x.upload.onprogress = function (e) { if (e.lengthComputable) postep(e.loaded / e.total); };
      x.onload = function () { if (x.status >= 200 && x.status < 300) ok(); else zle(new Error('Wysyłka nie powiodła się (' + x.status + ').')); };
      x.onerror = function () { var e = new Error('Połączenie zostało przerwane.'); e.siec = true; zle(e); };
      x.send(fd);
    });
  }

  var ST = { kolejka: ['w kolejce', 'p-grey'], przygot: ['przygotowuję…', 'p-navy'], wysyl: ['wysyłam…', 'p-navy'], ok: ['przyjęty', 'p-ok'], dup: ['już był przesłany', 'p-amber'], blad: ['nie wysłano', 'p-red'], pominiety: ['pominięty', 'p-red'] };
  function draw() {
    $('qbox').hidden = !queue.length;
    var n = function (s) { return queue.filter(function (x) { return x.stan === s; }).length; };
    var ok = n('ok'), dup = n('dup'), bl = n('blad'), pom = n('pominiety'), wt = n('kolejka') + n('przygot') + n('wysyl');
    $('sum').innerHTML = '<span class="pill p-ok">przyjęto: ' + ok + '</span>' + (wt ? '<span class="pill p-navy">w toku: ' + wt + '</span>' : '') +
      (dup ? '<span class="pill p-amber">już przesłane wcześniej: ' + dup + '</span>' : '') + (bl ? '<span class="pill p-red">nie wysłano: ' + bl + '</span>' : '') + (pom ? '<span class="pill p-grey">pominięto: ' + pom + '</span>' : '');
    $('queue').innerHTML = queue.slice().reverse().slice(0, 200).map(function (x) {
      var s = ST[x.stan];
      return '<div class="q"><div class="qh"><span>' + esc(x.nazwa) + '</span><span class="qr">' + (x.stan === 'blad' ? '<button type="button" class="mini" data-retry="' + x.nr + '">Ponów</button>' : '') +
        '<span class="pill ' + s[1] + '">' + s[0] + '</span></span></div>' +
        (x.stan === 'wysyl' ? '<div class="prog"><i style="width:' + Math.round(x.postep * 100) + '%"></i></div>' : '') + (x.info ? '<small>' + esc(x.info) + '</small>' : '') + '</div>';
    }).join('');
    var d = $('done');
    d.hidden = !!wt || !ok;
    if (!wt && ok) d.textContent = 'Przyjęto ' + ok + (ok === 1 ? ' plik' : ok < 5 ? ' pliki' : ' plików') + '. ' + (bl ? 'Pliki oznaczone „nie wysłano” wyślij ponownie.' : 'Możesz dodać kolejne albo zamknąć stronę.');
  }
  function pump() {
    while (running < 2) {
      var job = queue.filter(function (x) { return x.stan === 'kolejka'; })[0];
      if (!job) return;
      running++; job.stan = 'przygot';
      run(job).then(function () { running--; draw(); pump(); });
    }
    draw();
  }
  async function run(job) {
    try {
      job.info = ''; draw();
      var p = await przygotuj(job.file, job.mime);
      if (p.plik.size > MAX) { job.stan = 'pominiety'; job.info = 'Plik jest za duży (ponad 24 MB) — zeskanuj w niższej rozdzielczości albo podziel na części.'; return; }
      var suma = await sha256(p.plik);
      var s = await call({ action: 'start', nazwa: p.nazwa, rozmiar: p.plik.size, mime: p.mime, sha256: suma, partia: partia, firma: $('firma').value, notatka: $('notatka').value });
      if (s.duplikat) { job.stan = 'dup'; return; }
      job.stan = 'wysyl'; job.postep = 0; draw();
      await wyslij(s.url, p.plik, s.mime || p.mime, p.nazwa, function (v) { job.postep = v; draw(); });
      await call({ action: 'gotowe', id: s.id });
      job.stan = 'ok'; job.file = null;
    } catch (e) {
      // a dead or exhausted link ends the visit; anything else can be tried again
      if (e.status === 403 && !e.siec) { gate(e.message); return; }
      job.stan = e.kod === 'rodzaj' || e.kod === 'rozmiar' || e.kod === 'pusty' ? 'pominiety' : 'blad';
      job.info = e.message || 'Nie udało się wysłać.';
    }
  }
  function add(list) {
    Array.prototype.forEach.call(list || [], function (f) {
      var mime = rodzaj(f), job = { nr: ++nr, file: f, nazwa: f.name || 'zdjęcie', mime: mime, stan: 'kolejka', postep: 0, info: '' };
      if (!mime) { job.stan = 'pominiety'; job.info = 'Tego rodzaju pliku nie przyjmujemy — tylko PDF oraz zdjęcia JPG, PNG, WEBP, HEIC i TIFF.'; job.file = null; }
      else if (!f.size) { job.stan = 'pominiety'; job.info = 'Plik jest pusty.'; job.file = null; }
      else if (mime === 'application/pdf' && f.size > MAX) { job.stan = 'pominiety'; job.info = 'Plik jest za duży (ponad 24 MB) — zeskanuj w niższej rozdzielczości albo podziel na części.'; job.file = null; }
      queue.push(job);
    });
    pump();
  }

  var drop = $('drop');
  $('pick').addEventListener('click', function () { $('file').click(); });
  $('shot').addEventListener('click', function () { $('cam').click(); });
  $('file').addEventListener('change', function () { add(this.files); this.value = ''; });
  $('cam').addEventListener('change', function () { add(this.files); this.value = ''; });
  ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
  drop.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files) add(e.dataTransfer.files); });
  // a file dropped beside the box must not replace the page
  ['dragover', 'drop'].forEach(function (ev) { window.addEventListener(ev, function (e) { e.preventDefault(); }); });
  $('queue').addEventListener('click', function (e) {
    var b = e.target.closest('[data-retry]'); if (!b) return;
    var job = queue.filter(function (x) { return String(x.nr) === b.getAttribute('data-retry'); })[0];
    if (job && job.file) { job.stan = 'kolejka'; job.info = ''; pump(); }
  });
  window.addEventListener('beforeunload', function (e) {
    if (queue.some(function (x) { return x.stan === 'kolejka' || x.stan === 'przygot' || x.stan === 'wysyl'; })) { e.preventDefault(); e.returnValue = ''; }
  });

  (async function () {
    if (!token) return gate('Otwórz tę stronę linkiem otrzymanym z biura — w całości, razem z końcówką po znaku #.');
    if (!window.crypto || !crypto.subtle) return gate('Ta przeglądarka jest zbyt stara, aby bezpiecznie przesłać pliki. Otwórz link w aktualnej wersji Chrome, Safari, Edge albo Firefox.');
    try {
      var s = await call({ action: 'sesja' });
      $('lead').textContent = 'Dzień dobry' + (s.nazwa ? ', ' + s.nazwa : '') + '. Tutaj przesyłasz zeskanowane dokumenty z akt osobowych do biura. Link jest ważny do ' + new Date(s.wazny_do).toLocaleDateString('pl-PL') + '.';
      if (!s.odbior) return gate('Przyjmowanie skanów jest chwilowo wstrzymane. Spróbuj później albo skontaktuj się z biurem.');
      $('app').hidden = false;
    } catch (e) { gate(e.message); }
  })();
})();
