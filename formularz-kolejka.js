/* Sending the worker form, and keeping it on the worker's own device while the server does not answer.
   Used by formularz-pracownika.js; works in the browser (window.FormKolejka) and in node (tests/formularz-kolejka.test.cjs).

   One submission = one key (crypto.randomUUID), made when "Wyślij" is pressed and kept for every retry: it is the
   row id in zatrudnienie_zgloszenia and the name of the files' folder in the bucket. The database stores one row per
   id (migration formularz_idempotencja.sql), a file already in its place is not uploaded twice, and powiadom sends
   one Telegram notice per id — so sending the same submission again never makes a second one.

   What happens to an answer:
   - no answer (network error, the 20 s limit — longer for a big file), 408, 429 or 5xx (502, 503, 504, 522, 544…):
     "ponow" — the form keeps the submission in IndexedDB of this browser and tries again: on "online", when the page
     is shown again or reopened, and every 60 s while it is open (backing off up to 15 min);
   - 409 / 23505 on the row (stored by an earlier try whose answer was lost): "ok";
   - any other 4xx (fields refused, the debt block "td_obsluga_wstrzymana", a file type or size, too many submissions):
     "blad" — shown as before, never kept. Only for a submission already kept, "too many submissions" waits instead.
   RODO: the kept copy (fields and the document files) never leaves this browser except to the portal's own server;
   it is deleted as soon as the server has it, when the server refuses it, and at the latest after 7 days. */
(function (root) {
  'use strict';

  var SUPABASE_URL = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co';
  // anon (publishable) key — public by design; row level security decides what it may do (insert only).
  var SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRwZnh3a3hwenFxanRtZ3F3b3p3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzMyNTQxODksImV4cCI6MjA4ODgzMDE4OX0.sUFX90FKNuxM7u8ftOlDKdf1iD4gsfq2T3S0FDzRdC0';
  var BUCKET = 'zatrudnienie-dokumenty';
  var TABLE = 'zatrudnienie_zgloszenia';

  var LIMIT_MS = 20000;              // one request without an answer for this long counts as "no connection"
  var BAJTOW_NA_SEKUNDE = 64 * 1024; // an upload gets one more second per 64 KB (20 MB: about 5.5 min on a slow phone)
  var TTL_MS = 7 * 24 * 3600 * 1000; // a kept submission is deleted after 7 days, sent or not
  var CO_ILE_MS = 60000;             // retries while the page is open
  var MAX_ODSTEP_MS = 15 * 60000;
  var PLIK_ODRZUCONY = function (n) { return 'Plik „' + n + '” nie został przyjęty — dozwolone są zdjęcia i PDF do 20 MB.'; };
  var ZA_DUZO = /Za dużo zgłoszeń/i; // zz_limit_zgloszen (zatrudnienie_limity.sql)

  // ---------------- What an answer means ----------------
  function ponowic(status) { return !status || status === 408 || status === 429 || status >= 500; }
  // the row: ok | duplikat | ponow | blad
  function klasyfikuj(status, body, zKolejki) {
    body = body || {};
    if (status >= 200 && status < 300) return 'ok';
    if (status === 409 || body.code === '23505') return 'duplikat';
    if (ponowic(status)) return 'ponow';
    if (zKolejki && ZA_DUZO.test(body.message || '')) return 'ponow';
    return 'blad';
  }
  // the storage answers "already there" with 400 or 409 and its own statusCode 409
  function plikJuzJest(status, body) {
    body = body || {};
    return status === 409 || String(body.statusCode) === '409' || /already exists|duplicate/i.test(String(body.error || '') + ' ' + String(body.message || ''));
  }
  function opoznienie(proby) { return Math.min(CO_ILE_MS * Math.pow(2, Math.max(0, (proby || 1) - 1)), MAX_ODSTEP_MS); }

  // ---------------- One submission ----------------
  function nowyKlucz() {
    var c = root.crypto;
    if (c && c.randomUUID) return c.randomUUID();
    var b = new Uint8Array(16); c.getRandomValues(b);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  // pliki: [{cat, label, file}] as allDocs() gives them
  function rekord(klucz, data, pliki, teraz) {
    return {
      klucz: klucz, utworzono: (teraz || new Date()).getTime(), proby: 0, nastepna: 0, wgrane: [],
      data: data,
      pliki: (pliki || []).map(function (d, i) {
        var f = d.file, ext = String((String(f.name || '').split('.').pop() || 'jpg')).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'jpg';
        // the bucket takes images and PDF only; some phones give no type for HEIC photos
        var ctype = f.type || ({ pdf: 'application/pdf', heic: 'image/heic', heif: 'image/heif', png: 'image/png', webp: 'image/webp' }[ext] || 'image/jpeg');
        // a file object's own type is what gets sent: a file without one is re-wrapped
        return { cat: d.cat, label: d.label, name: f.name, path: klucz + '/' + d.cat + '/' + (i + 1) + '.' + ext, blob: f.type ? f : f.slice(0, f.size, ctype) };
      }),
    };
  }

  function naglowki(extra) {
    var h = { apikey: SUPABASE_ANON, Authorization: 'Bearer ' + SUPABASE_ANON };
    Object.keys(extra || {}).forEach(function (k) { h[k] = extra[k]; });
    return h;
  }
  // fetch with a time limit; {status: 0} when there was no answer
  async function zapytaj(f, url, init, ms) {
    var ac = typeof AbortController !== 'undefined' ? new AbortController() : null, t = null;
    if (ac) { init.signal = ac.signal; t = setTimeout(function () { ac.abort(); }, ms); }
    try {
      var res = await f(url, init), txt = await res.text(), body = {};
      try { body = txt ? JSON.parse(txt) : {}; } catch (e) { body = {}; }
      return { status: res.status, body: body };
    } catch (e) {
      return { status: 0, body: {}, siec: true };
    } finally { if (t) clearTimeout(t); }
  }
  function blad(body, tekst) {
    var e = new Error(tekst || body.message || body.error || 'Serwer odrzucił zgłoszenie.');
    if (body.hint) e.hint = body.hint;
    if (body.code) e.code = body.code;
    return e;
  }

  // o: {fetch, sprawdz (ask first whether the row is already stored), zKolejki}
  // -> {stan: 'ok', juz?} | {stan: 'ponow', przyczyna} | {stan: 'blad', blad: Error}
  async function wyslij(rec, o) {
    o = o || {};
    var f = o.fetch || root.fetch.bind(root), limit = o.limit || LIMIT_MS, r;
    var ok = function (juz) { powiadom(f, rec.klucz); return { stan: 'ok', juz: !!juz }; };

    // 1) stored by an earlier try whose answer never came? Then nothing is sent again (the function may be missing: go on)
    if (o.sprawdz) {
      r = await zapytaj(f, SUPABASE_URL + '/rest/v1/rpc/zz_zgloszenie_przyjete', { method: 'POST', headers: naglowki({ 'Content-Type': 'application/json' }), body: JSON.stringify({ p_id: rec.klucz }) }, limit);
      if (r.status === 200 && r.body === true) return ok(true);
      if (ponowic(r.status)) return { stan: 'ponow', przyczyna: r.siec ? 'siec' : 'http ' + r.status };
    }

    // 2) the documents, into the submission's own folder; a file already in its place counts as sent
    rec.wgrane = rec.wgrane || [];
    for (var i = 0; i < rec.pliki.length; i++) {
      var p = rec.pliki[i];
      if (rec.wgrane.indexOf(p.path) >= 0) continue;
      var fd = new FormData();
      fd.append('cacheControl', '3600');
      fd.append('', p.blob);
      r = await zapytaj(f, SUPABASE_URL + '/storage/v1/object/' + BUCKET + '/' + p.path, { method: 'POST', headers: naglowki({ 'x-upsert': 'false' }), body: fd },
        limit + Math.ceil((p.blob.size || 0) / BAJTOW_NA_SEKUNDE) * 1000);
      if (!(r.status >= 200 && r.status < 300) && !plikJuzJest(r.status, r.body)) {
        if (ponowic(r.status)) return { stan: 'ponow', przyczyna: r.siec ? 'siec' : 'http ' + r.status };
        var m = String(r.body.message || r.body.error || '');
        return { stan: 'blad', blad: blad(r.body, r.status === 413 || /mime|size|exceeded|too large/i.test(m) ? PLIK_ODRZUCONY(p.name) : 'Nie udało się przesłać pliku „' + p.name + '”: ' + (m || 'HTTP ' + r.status)) };
      }
      rec.wgrane.push(p.path);
    }

    // 3) the row; its id is the key
    var data = rec.data;
    r = await zapytaj(f, SUPABASE_URL + '/rest/v1/' + TABLE, {
      method: 'POST', headers: naglowki({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
      body: JSON.stringify({
        id: rec.klucz, status: 'nowe',
        worker_name: ((data.p_imiona || '') + ' ' + (data.p_nazwisko || '')).trim(),
        payload: data,
        doc_paths: rec.pliki.map(function (p) { return p.path; }),
      }),
    }, limit);
    var k = klasyfikuj(r.status, r.body, o.zKolejki);
    if (k === 'ok') return ok(false);
    if (k === 'duplikat') return ok(true);
    if (k === 'ponow') return { stan: 'ponow', przyczyna: r.siec ? 'siec' : 'http ' + r.status };
    return { stan: 'blad', blad: blad(r.body) };
  }

  // Telegram notice to the HR team — best effort; the function sends at most one per id
  function powiadom(f, id) {
    try {
      Promise.resolve(f(SUPABASE_URL + '/functions/v1/powiadom', {
        method: 'POST', keepalive: true,
        headers: naglowki({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ action: 'nowe', id: id }),
      })).catch(function () {});
    } catch (e) { /* ignore */ }
  }

  // ---------------- The copy in this browser (IndexedDB) ----------------
  var DB = 'tdcg_formularz', STORE = 'kolejka';
  function otworz() {
    return new Promise(function (ok, nie) {
      if (!root.indexedDB) return nie(new Error('Brak IndexedDB'));
      var q = root.indexedDB.open(DB, 1);
      q.onupgradeneeded = function () { if (!q.result.objectStoreNames.contains(STORE)) q.result.createObjectStore(STORE, { keyPath: 'klucz' }); };
      q.onsuccess = function () { ok(q.result); };
      q.onerror = function () { nie(q.error); };
      q.onblocked = function () { nie(new Error('IndexedDB zablokowana')); };
    });
  }
  function transakcja(tryb, rob) {
    return otworz().then(function (db) {
      return new Promise(function (ok, nie) {
        var t = db.transaction(STORE, tryb), wynik;
        Promise.resolve(rob(t.objectStore(STORE), function (w) { wynik = w; }));
        t.oncomplete = function () { db.close(); ok(wynik); };
        t.onerror = t.onabort = function () { db.close(); nie(t.error || new Error('IndexedDB')); };
      });
    });
  }
  var bazaIdb = {
    zapisz: function (rec) { return transakcja('readwrite', function (s) { s.put(rec); }); },
    usun: function (klucz) { return transakcja('readwrite', function (s) { s.delete(klucz); }); },
    lista: function () {
      return transakcja('readonly', function (s, wynik) { var q = s.getAll(); q.onsuccess = function () { wynik(q.result || []); }; });
    },
  };

  // ---------------- Retries ----------------
  // o: {baza, wyslij, teraz(): ms, onWyslane(rec, wynik), onOdrzucone(rec, blad), onWygasle(rec), onProba(rec, wynik)}
  function Kolejka(o) {
    var baza = o.baza || bazaIdb, send = o.wyslij || wyslij, teraz = o.teraz || function () { return Date.now(); };
    var trwa = null, nic = function () {};
    var onWyslane = o.onWyslane || nic, onOdrzucone = o.onOdrzucone || nic, onWygasle = o.onWygasle || nic, onProba = o.onProba || nic;

    async function przebieg(wymus) {
      var lista = await baza.lista(), t = teraz();
      for (var i = 0; i < lista.length; i++) {
        var rec = lista[i];
        if (!(t - rec.utworzono < TTL_MS)) { await baza.usun(rec.klucz); onWygasle(rec); continue; }
        if (!wymus && rec.nastepna > t) continue;
        var w = await send(rec, { sprawdz: true, zKolejki: true });
        if (w.stan === 'ok') { await baza.usun(rec.klucz); onWyslane(rec, w); continue; }
        if (w.stan === 'blad') { await baza.usun(rec.klucz); onOdrzucone(rec, w.blad); continue; }
        rec.proby = (rec.proby || 0) + 1;
        rec.nastepna = teraz() + opoznienie(rec.proby);
        rec.ostatnia = teraz();
        await baza.zapisz(rec); // keeps the files already uploaded, so they are not sent again
        onProba(rec, w);
      }
      return lista.length;
    }
    // one pass at a time; wymus = the connection may be back, do not wait for the back-off
    function ponow(wymus) {
      if (trwa) return trwa;
      trwa = przebieg(!!wymus).catch(function (e) { if (root.console) console.warn('[kolejka]', e); return 0; })
        .then(function (n) { trwa = null; return n; });
      return trwa;
    }
    function start(w) {
      w = w || root;
      w.addEventListener('online', function () { ponow(true); });
      w.addEventListener('pageshow', function (e) { if (e.persisted) ponow(true); });
      if (w.document) w.document.addEventListener('visibilitychange', function () { if (w.document.visibilityState === 'visible') ponow(true); });
      setInterval(function () { if (!(w.navigator && w.navigator.onLine === false)) ponow(false); }, CO_ILE_MS);
      return ponow(true);
    }
    return {
      ponow: ponow, start: start, lista: function () { return baza.lista(); },
      zapisz: function (rec) { rec.nastepna = teraz() + CO_ILE_MS; return baza.zapisz(rec); },
    };
  }

  var api = { LIMIT_MS: LIMIT_MS, TTL_MS: TTL_MS, CO_ILE_MS: CO_ILE_MS, klasyfikuj: klasyfikuj, plikJuzJest: plikJuzJest, opoznienie: opoznienie,
    nowyKlucz: nowyKlucz, rekord: rekord, wyslij: wyslij, Kolejka: Kolejka, bazaIdb: bazaIdb };
  root.FormKolejka = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
