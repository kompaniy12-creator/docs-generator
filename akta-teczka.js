/* Akta osobowe — a worker's whole file at once (akta.js, tab Teczki): the printed list of documents of each part
   (§ 4 ust. 1 of the regulation on employee documentation: every part keeps its documents in date order, numbered,
   with a list of them), a ZIP of the files laid out by part, and one PDF with a table of contents and the list of
   every part in front of its documents — for an inspection (PIP) or for handing the files over.
   Everything is put together here, in the browser, from short-lived signed addresses the page asks for (nothing is
   made public, nothing is kept: the result goes straight to the person's disk). pdf-lib and the fonts are loaded
   only when a PDF is made, the same fixed versions as the contract generator (umowy.js).
   teczka = { firma, nip, osoba, umowa, dzis, czesci: [{ cz, tytul, krotko, akta, docs: [{ id, nr, rodzaj, nazwa,
   data_dok, strony, mime, uwagi, rozmiar }] }] } */
(function () {
  'use strict';
  var PDFLIB = [['https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js', 'PDFLib', 'sha384-weMABwrltA6jWR8DDe9Jp5blk+tZQh7ugpCsF3JwSA53WZM9/14PjS5LAJNHNjAI'],
    ['https://unpkg.com/@pdf-lib/fontkit@1.1.1/dist/fontkit.umd.min.js', 'fontkit', 'sha384-2p6U+1mmqF10USehFeRiyG2ESG9FwIqN+jxULn5w9jjQIihSn9Pt13dVCn/Hawjn']];
  var KROJE = { r: 'fonts/Roboto-Regular.ttf', b: 'fonts/Roboto-Bold.ttf' };
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function pl(iso) { var p = (iso || '').slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : ''; }
  function nazwaDok(d) { return d.rodzaj || d.nazwa || 'dokument'; }

  // ---------------- the printed list (wykaz) ----------------
  /** HTML of the lists: one block per part, each part on its own sheet. `samodzielny`: a whole page (for the ZIP). */
  function wykazHtml(t, samodzielny) {
    var glowa = '<p class="wk-m">Pracodawca: <b>' + esc(t.firma || '—') + '</b>' + (t.nip ? ' · NIP ' + esc(t.nip) : '') + '<br>Pracownik: <b>' + esc(t.osoba) + '</b>' + (t.umowa ? ' · ' + esc(t.umowa) : '') + ' · stan na ' + pl(t.dzis) + '</p>';
    var bloki = t.czesci.map(function (c, i) {
      var wiersze = c.docs.map(function (d) {
        return '<tr><td>' + d.nr + '</td><td>' + (d.data_dok ? pl(d.data_dok) : 'bez daty') + '</td><td>' + esc(nazwaDok(d)) + '</td><td>' + (d.strony || '') + '</td><td>' + esc(d.uwagi || '') + '</td></tr>';
      }).join('') || '<tr><td colspan="5">Brak dokumentów w tej części.</td></tr>';
      return '<section class="wk"' + (i ? ' style="page-break-before:always;break-before:page"' : '') + '>' +
        '<h1>' + (c.akta ? 'Wykaz dokumentów — ' : '') + esc(c.tytul) + '</h1>' + glowa +
        '<table><thead><tr><th style="width:7%">Lp.</th><th style="width:14%">Data dokumentu</th><th>Dokument</th><th style="width:8%">Stron</th><th style="width:24%">Uwagi</th></tr></thead><tbody>' + wiersze + '</tbody></table>' +
        '<p class="wk-s">' + (c.akta ? 'Dokumenty w porządku chronologicznym, numerowane w obrębie części (§ 4 ust. 1 rozporządzenia w sprawie dokumentacji pracowniczej, t.j. Dz.U. 2026 poz. 474).' : 'Dokumenty poza aktami osobowymi, w porządku chronologicznym.') +
        ' Zestawienie skanów w portalu TD Consulting Group; oryginałem pozostają akta prowadzone przez pracodawcę.</p></section>';
    }).join('');
    if (!samodzielny) return bloki;
    return '<!doctype html><html lang="pl"><head><meta charset="utf-8"><title>Wykaz dokumentów — ' + esc(t.osoba) + '</title><style>' +
      'body{font-family:Arial,Helvetica,sans-serif;color:#000;background:#fff;margin:24px;font-size:11pt}h1{font-size:14pt;margin:0 0 4pt}' +
      'table{border-collapse:collapse;width:100%}td,th{border:1px solid #999;padding:3pt 5pt;text-align:left;font-size:9.5pt;vertical-align:top}.wk-m,.wk-s{font-size:9.5pt}.wk-s{color:#444}.wk{margin-bottom:28px}' +
      '</style></head><body>' + bloki + '</body></html>';
  }

  // ---------------- ZIP (stored: scans are compressed already) ----------------
  var CRC = null;
  function crc32(b) {
    if (!CRC) { CRC = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; } }
    var x = 0xFFFFFFFF;
    for (var i = 0; i < b.length; i++) x = CRC[(x ^ b[i]) & 0xFF] ^ (x >>> 8);
    return (x ^ 0xFFFFFFFF) >>> 0;
  }
  /** files = [{ nazwa: 'a/b.pdf', bytes: Uint8Array }] -> Blob (UTF-8 names, no compression, no ZIP64: < 4 GB) */
  function zip(files) {
    var enc = new TextEncoder(), czesci = [], katalog = [], off = 0, t = new Date();
    var czas = (t.getHours() << 11) | (t.getMinutes() << 5) | (t.getSeconds() >> 1), data = ((t.getFullYear() - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate();
    files.forEach(function (f) {
      var n = enc.encode(f.nazwa), c = crc32(f.bytes), s = f.bytes.length;
      var h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint16(10, czas, true); h.setUint16(12, data, true); h.setUint32(14, c, true); h.setUint32(18, s, true); h.setUint32(22, s, true);
      h.setUint16(26, n.length, true); h.setUint16(28, 0, true);
      czesci.push(new Uint8Array(h.buffer), n, f.bytes);
      var k = new DataView(new ArrayBuffer(46));
      k.setUint32(0, 0x02014b50, true); k.setUint16(4, 20, true); k.setUint16(6, 20, true); k.setUint16(8, 0x0800, true); k.setUint16(10, 0, true);
      k.setUint16(12, czas, true); k.setUint16(14, data, true); k.setUint32(16, c, true); k.setUint32(20, s, true); k.setUint32(24, s, true);
      k.setUint16(28, n.length, true); k.setUint32(42, off, true);
      katalog.push(new Uint8Array(k.buffer), n);
      off += 30 + n.length + s;
    });
    var dl = katalog.reduce(function (a, x) { return a + x.length; }, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, dl, true); e.setUint32(16, off, true);
    return new Blob(czesci.concat(katalog, [new Uint8Array(e.buffer)]), { type: 'application/zip' });
  }
  // a name safe on every disk: no path signs, no control characters, not too long
  function bezpieczna(s, max) { return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 80) || 'dokument'; }
  function rozszerzenie(d) { var m = /\.([a-z0-9]{2,5})$/i.exec(d.nazwa || ''); return m ? m[1].toLowerCase() : d.mime === 'application/pdf' ? 'pdf' : (d.mime || '').split('/')[1] || 'bin'; }
  /** Names inside the ZIP: <person>/<part>/<nr> <date> <kind>.<ext> */
  function plikiZip(t) {
    var os = bezpieczna(t.osoba, 60), out = [];
    t.czesci.forEach(function (c) {
      c.docs.forEach(function (d) {
        var nr = (d.nr < 10 ? '0' : '') + d.nr;
        out.push({ d: d, nazwa: os + '/' + bezpieczna(String(c.krotko).replace(/—/g, '-'), 60) + '/' + nr + ' ' + (d.data_dok || 'bez daty') + ' ' + bezpieczna(nazwaDok(d), 70) + '.' + rozszerzenie(d) });
      });
    });
    return out;
  }
  async function pobierzBajty(url) {
    var r = await fetch(url, { credentials: 'omit', cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return new Uint8Array(await r.arrayBuffer());
  }
  /** urls: { id: signed url }; postep(n, z) -> Blob. A file that cannot be fetched is listed in BRAKI.txt. */
  async function zipTeczki(t, urls, postep) {
    var lista = plikiZip(t), files = [], braki = [];
    for (var i = 0; i < lista.length; i++) {
      if (postep) postep(i, lista.length);
      try { if (!urls[lista[i].d.id]) throw new Error('brak adresu'); files.push({ nazwa: lista[i].nazwa, bytes: await pobierzBajty(urls[lista[i].d.id]) }); } catch (e) { braki.push(lista[i].nazwa + ' — ' + (e.message || e)); }
    }
    var enc = new TextEncoder(), os = bezpieczna(t.osoba, 60);
    files.unshift({ nazwa: os + '/00 Wykaz dokumentów.html', bytes: enc.encode(wykazHtml(t, true)) });
    if (braki.length) files.push({ nazwa: os + '/BRAKI.txt', bytes: enc.encode('Nie udało się pobrać:\r\n' + braki.join('\r\n') + '\r\n') });
    if (postep) postep(lista.length, lista.length);
    return { blob: zip(files), braki: braki.length };
  }

  // ---------------- one PDF with a table of contents and the list of every part ----------------
  function skrypt(src, glob, sri) {
    if (window[glob]) return Promise.resolve();
    return new Promise(function (ok, zle) { var s = document.createElement('script'); s.src = src; s.integrity = sri; s.crossOrigin = 'anonymous'; s.onload = ok; s.onerror = function () { zle(new Error('Nie udało się wczytać biblioteki PDF.')); }; document.head.appendChild(s); });
  }
  var kroje = null;
  async function biblioteki() {
    for (var i = 0; i < PDFLIB.length; i++) await skrypt(PDFLIB[i][0], PDFLIB[i][1], PDFLIB[i][2]);
    if (!kroje) kroje = Promise.all(Object.keys(KROJE).map(function (k) { return fetch(KROJE[k]).then(function (r) { if (!r.ok) throw new Error('Brak kroju pisma.'); return r.arrayBuffer(); }).then(function (b) { return [k, b]; }); }))
      .then(function (l) { var o = {}; l.forEach(function (x) { o[x[0]] = x[1]; }); return o; });
    return await kroje.catch(function (e) { kroje = null; throw e; });
  }
  // an image the PDF cannot take as it is (WEBP, GIF): drawn once onto a canvas, saved as PNG
  async function naPng(bytes, mime) {
    var bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
    var c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0);
    var b = await new Promise(function (ok) { c.toBlob(ok, 'image/png'); });
    return new Uint8Array(await b.arrayBuffer());
  }
  var A4 = [595.28, 841.89], M = 48, WIERSZ = 15;
  function zawin(tekst, font, size, szer) {
    var slowa = String(tekst || '').split(/\s+/), out = [], l = '';
    slowa.forEach(function (s) { var p = l ? l + ' ' + s : s; if (l && font.widthOfTextAtSize(p, size) > szer) { out.push(l); l = s; } else l = p; });
    if (l) out.push(l);
    return out.length ? out : [''];
  }
  /** -> Uint8Array. urls as for the ZIP. A file that cannot be added gets a page saying so (nothing is skipped silently). */
  async function pdfTeczki(t, urls, postep) {
    var fonts = await biblioteki(), L = window.PDFLib;
    var out = await L.PDFDocument.create();
    out.registerFontkit(window.fontkit);
    var fr = await out.embedFont(fonts.r, { subset: true }), fb = await out.embedFont(fonts.b, { subset: true });
    out.setTitle('Akta osobowe — ' + t.osoba); out.setAuthor('TD Consulting Group'); out.setCreator('Portal TD — Akta osobowe');
    // 1. every source, so the page numbers are known before the lists are drawn
    var zrodla = [], wszystkie = [];
    t.czesci.forEach(function (c) { c.docs.forEach(function (d) { wszystkie.push(d); }); });
    for (var i = 0; i < wszystkie.length; i++) {
      var d = wszystkie[i], z = { d: d, stron: 1, strony: null, obraz: null, blad: '' };
      if (postep) postep(i, wszystkie.length);
      try {
        if (!urls[d.id]) throw new Error('brak adresu pliku');
        var b = await pobierzBajty(urls[d.id]);
        if (d.mime === 'application/pdf') { var src = await L.PDFDocument.load(b, { ignoreEncryption: true }); z.strony = await out.copyPages(src, src.getPageIndices()); z.stron = z.strony.length || 1; if (!z.strony.length) throw new Error('plik bez stron'); }
        else if (d.mime === 'image/jpeg') z.obraz = await out.embedJpg(b);
        else if (d.mime === 'image/png') z.obraz = await out.embedPng(b);
        else z.obraz = await out.embedPng(await naPng(b, d.mime));
      } catch (e) { z.blad = String(e.message || e).slice(0, 120); z.strony = null; z.obraz = null; z.stron = 1; }
      zrodla.push(z);
    }
    var NA_STRONE = Math.floor((A4[1] - 2 * M - 150) / WIERSZ);
    var po = {}; zrodla.forEach(function (z) { po[z.d.id] = z; });
    // 2. the plan: page 1 the contents, then for each part its list and its documents
    var strona = 2, plan = t.czesci.map(function (c) {
      var p = { c: c, wykazOd: strona, wykazStron: Math.max(1, Math.ceil(c.docs.length / NA_STRONE)) };
      strona += p.wykazStron;
      p.docs = c.docs.map(function (d) { var z = po[d.id], x = { d: d, z: z, od: strona }; strona += z.stron; return x; });
      return p;
    });
    var razem = strona - 1;
    function nowa() { return out.addPage(A4); }
    function stopka(pg, n) { var s = 'str. ' + n + ' z ' + razem + ' · ' + t.osoba + ' · stan na ' + pl(t.dzis); pg.drawText(s, { x: M, y: 24, size: 8, font: fr, color: L.rgb(0.4, 0.4, 0.4) }); }
    function pisz(pg, s, x, y, size, font, szer) { var l = zawin(s, font, size, szer); l.forEach(function (w, k) { pg.drawText(w, { x: x, y: y - k * (size + 3), size: size, font: font }); }); return l.length; }
    function glowa(pg, tytul) {
      var y = A4[1] - M, n = pisz(pg, tytul, M, y, 14, fb, A4[0] - 2 * M);
      y -= n * 17 + 4;
      pg.drawText('Pracodawca: ' + (t.firma || '—') + (t.nip ? ' · NIP ' + t.nip : ''), { x: M, y: y, size: 9.5, font: fr }); y -= 13;
      pg.drawText('Pracownik: ' + t.osoba + (t.umowa ? ' · ' + t.umowa : '') + ' · stan na ' + pl(t.dzis), { x: M, y: y, size: 9.5, font: fr });
      return y - 22;
    }
    // the contents
    var sp = nowa(), y = glowa(sp, 'Akta osobowe i dokumenty pracownika — spis treści');
    plan.forEach(function (p) {
      var n = pisz(sp, p.c.tytul, M, y, 10, fb, A4[0] - 2 * M - 60);
      sp.drawText(String(p.wykazOd), { x: A4[0] - M - fr.widthOfTextAtSize(String(p.wykazOd), 10), y: y, size: 10, font: fr });
      y -= n * 13 + 2;
      sp.drawText(p.c.docs.length ? 'dokumentów: ' + p.c.docs.length : 'brak dokumentów', { x: M + 10, y: y, size: 9, font: fr, color: L.rgb(0.35, 0.35, 0.35) });
      y -= 18;
    });
    pisz(sp, 'W każdej części dokumenty w porządku chronologicznym i numerowane, z wykazem przed dokumentami (§ 4 ust. 1 rozporządzenia w sprawie dokumentacji pracowniczej). Zestawienie skanów w portalu TD Consulting Group; oryginałem pozostają akta prowadzone przez pracodawcę.', M, Math.max(y - 10, 70), 8.5, fr, A4[0] - 2 * M);
    stopka(sp, 1);
    // 3. each part: its list, then its documents
    var KOL = [M, M + 34, M + 104, A4[0] - M - 70, A4[0] - M - 26];
    for (var j = 0; j < plan.length; j++) {
      var p = plan[j];
      for (var s = 0; s < p.wykazStron; s++) {
        var pg = nowa(), yy = glowa(pg, (p.c.akta ? 'Wykaz dokumentów — ' : '') + p.c.tytul + (p.wykazStron > 1 ? ' (' + (s + 1) + '/' + p.wykazStron + ')' : ''));
        [['Lp.', 0], ['Data', 1], ['Dokument', 2], ['Stron', 3], ['Str.', 4]].forEach(function (h) { pg.drawText(h[0], { x: KOL[h[1]], y: yy, size: 9, font: fb }); });
        yy -= 4; pg.drawLine({ start: { x: M, y: yy }, end: { x: A4[0] - M, y: yy }, thickness: 0.6, color: L.rgb(0.6, 0.6, 0.6) }); yy -= WIERSZ - 3;
        var kawalek = p.docs.slice(s * NA_STRONE, (s + 1) * NA_STRONE);
        if (!kawalek.length) pg.drawText('Brak dokumentów w tej części.', { x: M, y: yy, size: 9.5, font: fr });
        kawalek.forEach(function (x) {
          var nazwa = zawin(nazwaDok(x.d), fr, 9, KOL[3] - KOL[2] - 8)[0];
          if (nazwa.length < nazwaDok(x.d).length) nazwa = nazwa.replace(/.?$/, '…');
          pg.drawText(String(x.d.nr), { x: KOL[0], y: yy, size: 9, font: fr });
          pg.drawText(x.d.data_dok ? pl(x.d.data_dok) : 'bez daty', { x: KOL[1], y: yy, size: 9, font: fr });
          pg.drawText(nazwa, { x: KOL[2], y: yy, size: 9, font: fr });
          pg.drawText(String(x.z.stron), { x: KOL[3], y: yy, size: 9, font: fr });
          pg.drawText(String(x.od), { x: KOL[4], y: yy, size: 9, font: fr });
          yy -= WIERSZ;
        });
        stopka(pg, p.wykazOd + s);
      }
      for (var k = 0; k < p.docs.length; k++) {
        var x = p.docs[k], z = x.z;
        if (z.strony) { z.strony.forEach(function (pgx) { out.addPage(pgx); }); continue; }
        var ip = nowa();
        if (z.obraz) {
          var sk = Math.min((A4[0] - 2 * 24) / z.obraz.width, (A4[1] - 2 * 36) / z.obraz.height, 1.5), w = z.obraz.width * sk, h = z.obraz.height * sk;
          ip.drawImage(z.obraz, { x: (A4[0] - w) / 2, y: (A4[1] - h) / 2 + 8, width: w, height: h });
          stopka(ip, x.od);
        } else {
          var yb = glowa(ip, 'Nie udało się dołączyć dokumentu');
          pisz(ip, x.d.nr + '. ' + nazwaDok(x.d) + (x.d.data_dok ? ' z dnia ' + pl(x.d.data_dok) : '') + ' — plik „' + (x.d.nazwa || '') + '”: ' + (z.blad || 'nieznany powód') + '. Pobierz go osobno ze strony Akta osobowe.', M, yb, 10, fr, A4[0] - 2 * M);
          stopka(ip, x.od);
        }
      }
    }
    if (postep) postep(wszystkie.length, wszystkie.length);
    return { bytes: await out.save(), stron: razem, bledow: zrodla.filter(function (z) { return z.blad; }).length };
  }

  function zapisz(blob, nazwa) {
    var a = document.createElement('a'), u = URL.createObjectURL(blob);
    a.href = u; a.download = nazwa; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 10000);
  }
  window.AktaTeczka = { wykazHtml: wykazHtml, zipTeczki: zipTeczki, pdfTeczki: pdfTeczki, zapisz: zapisz, bezpieczna: bezpieczna, _zip: zip, _plikiZip: plikiZip };
})();
