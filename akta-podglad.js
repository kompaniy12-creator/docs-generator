/* Akta osobowe — the document viewer of the file explorer (akta.js): a PDF page by page with thumbnails, zoom,
   rotation, download and print; an image in the same frame. Files come through short-lived signed addresses of
   the private bucket (the page asks for them); nothing is made public and nothing is kept in the browser.
   PDF.js comes from jsDelivr at one fixed version and is loaded only when the first PDF is opened.
   Keys: ← → previous / next document (given by the page), + − zoom, 0 fit to width, R rotate, Esc close. */
(function () {
  'use strict';
  var PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
  var lib = null;
  function pdfjs() {
    if (!lib) lib = import(PDFJS + 'pdf.min.mjs').then(function (m) { m.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs'; return m; });
    return lib;
  }
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  var V = null; // the open viewer: { el, doc, pdf, strony, skala, obrot, opcje, ... }
  function zamknij() {
    if (!V) return;
    if (V.pdf) V.pdf.destroy();
    if (V.obs) V.obs.disconnect();
    if (V.obsTh) V.obsTh.disconnect();
    if (V.blob) URL.revokeObjectURL(V.blob);
    if (document.fullscreenElement === V.el) document.exitFullscreen().catch(function () {});
    V.el.innerHTML = ''; V.el.hidden = true;
    var cb = V.opcje.onZamknij; V = null;
    if (cb) cb();
  }
  /** Opens `d` = { url, mime, nazwa, tytul, opis, numer } in the element `el`.
   *  opcje: { poprzedni(), nastepny(), maPoprzedni, maNastepny, onZamknij() } */
  async function otworz(el, d, opcje) {
    // another document in the same frame: the previous one is closed quietly
    if (V) { V.opcje.onZamknij = null; zamknij(); }
    opcje = opcje || {};
    V = { el: el, d: d, opcje: opcje, skala: 1, obrot: 0, pdf: null, strony: [], obraz: d.mime && d.mime.indexOf('image/') === 0 };
    el.hidden = false;
    el.innerHTML = '<div class="akv-bar">' +
        '<button type="button" class="akv-b" data-v="pop" title="Poprzedni dokument (←)"' + (opcje.maPoprzedni ? '' : ' disabled') + '>‹</button>' +
        '<div class="akv-t"><b>' + esc(d.tytul || d.nazwa) + '</b><small>' + esc(d.opis || '') + '</small></div>' +
        '<button type="button" class="akv-b" data-v="nast" title="Następny dokument (→)"' + (opcje.maNastepny ? '' : ' disabled') + '>›</button>' +
        '<span class="akv-sep"></span>' +
        '<button type="button" class="akv-b" data-v="mniej" title="Pomniejsz (−)">−</button><span class="akv-z" id="akvZ">100%</span><button type="button" class="akv-b" data-v="wiecej" title="Powiększ (+)">+</button>' +
        '<button type="button" class="akv-b" data-v="dopasuj" title="Dopasuj do szerokości (0)">↔</button>' +
        '<button type="button" class="akv-b" data-v="obroc" title="Obróć (R)">⟳</button>' +
        '<span class="akv-sep"></span>' +
        '<button type="button" class="akv-b" data-v="pobierz" title="Pobierz plik">⤓</button>' +
        '<button type="button" class="akv-b" data-v="drukuj" title="Drukuj">⎙</button>' +
        '<button type="button" class="akv-b" data-v="pelny" title="Pełny ekran">⛶</button>' +
        '<button type="button" class="akv-b" data-v="zamknij" title="Zamknij (Esc)">✕</button>' +
      '</div><div class="akv-body"><div class="akv-th" id="akvTh"></div><div class="akv-main" id="akvMain" tabindex="0"><div class="akv-msg">Ładowanie…</div></div></div>';
    el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
    var moj = V;
    try {
      if (moj.obraz) return pokazObraz(moj);
      var m = await pdfjs();
      if (V !== moj) return;
      moj.pdf = await m.getDocument({ url: d.url, isEvalSupported: false }).promise;
      if (V !== moj) { moj.pdf.destroy(); return; }
      await ulozStrony(moj);
    } catch (e) {
      if (V !== moj) return;
      el.querySelector('#akvMain').innerHTML = '<div class="akv-msg">Nie udało się wyświetlić pliku' + (e && e.message ? ' (' + esc(e.message.slice(0, 120)) + ')' : '') + '. Możesz go pobrać przyciskiem ⤓.</div>';
    }
  }
  function szerokosc(moj) { var m = moj.el.querySelector('#akvMain'); return Math.max(200, (m ? m.clientWidth : 600) - 28); }
  function pokazObraz(moj) {
    var main = moj.el.querySelector('#akvMain');
    moj.el.querySelector('#akvTh').hidden = true;
    main.innerHTML = '<div class="akv-img"><img alt="' + esc(moj.d.tytul || moj.d.nazwa) + '" src="' + esc(moj.d.url) + '" /></div>';
    var img = main.querySelector('img');
    img.onload = function () { moj.nat = { w: img.naturalWidth, h: img.naturalHeight }; zastosujObraz(moj); };
    img.onerror = function () { main.innerHTML = '<div class="akv-msg">Nie udało się wyświetlić obrazu — możesz go pobrać przyciskiem ⤓.</div>'; };
  }
  function zastosujObraz(moj) {
    var img = moj.el.querySelector('.akv-img img'); if (!img || !moj.nat) return;
    var bok = moj.obrot % 180 !== 0, w0 = bok ? moj.nat.h : moj.nat.w;
    var w = Math.round(Math.min(szerokosc(moj), w0) * moj.skala), sk = w / w0;
    img.style.width = Math.round(moj.nat.w * sk) + 'px';
    img.style.transform = 'rotate(' + moj.obrot + 'deg)';
    var box = img.parentElement;
    box.style.width = Math.round((bok ? moj.nat.h : moj.nat.w) * sk) + 'px';
    box.style.height = Math.round((bok ? moj.nat.w : moj.nat.h) * sk) + 'px';
    zoomTekst(moj);
  }
  function zoomTekst(moj) { var z = moj.el.querySelector('#akvZ'); if (z) z.textContent = Math.round(moj.skala * 100) + '%'; }
  // the pages one under another; each is drawn when it comes into view, and again after zoom or rotation
  async function ulozStrony(moj) {
    var main = moj.el.querySelector('#akvMain'), th = moj.el.querySelector('#akvTh');
    moj.strony = [];
    for (var i = 1; i <= moj.pdf.numPages; i++) moj.strony.push({ nr: i, page: await moj.pdf.getPage(i) });
    if (V !== moj) return;
    main.innerHTML = moj.strony.map(function (s) { return '<div class="akv-p" data-nr="' + s.nr + '"><canvas></canvas><span>' + s.nr + ' / ' + moj.pdf.numPages + '</span></div>'; }).join('');
    th.hidden = moj.pdf.numPages < 2;
    th.innerHTML = moj.strony.map(function (s) { return '<button type="button" class="akv-tb" data-nr="' + s.nr + '" title="Strona ' + s.nr + '"><canvas></canvas><span>' + s.nr + '</span></button>'; }).join('');
    var widac = function (wpisy) { wpisy.forEach(function (w) { if (w.isIntersecting) rysuj(moj, Number(w.target.getAttribute('data-nr')), w.target.classList.contains('akv-tb') ? 'mini' : 'duza'); }); };
    moj.obs = new IntersectionObserver(widac, { root: main, rootMargin: '400px 0px' });
    moj.obsTh = new IntersectionObserver(widac, { root: th, rootMargin: '300px 0px' });
    rozmiary(moj);
    main.querySelectorAll('.akv-p').forEach(function (p) { moj.obs.observe(p); });
    th.querySelectorAll('.akv-tb').forEach(function (p) { moj.obsTh.observe(p); });
  }
  function viewport(moj, s, szer) {
    var v1 = s.page.getViewport({ scale: 1, rotation: (s.page.rotate + moj.obrot) % 360 });
    return s.page.getViewport({ scale: szer / v1.width, rotation: (s.page.rotate + moj.obrot) % 360 });
  }
  function rozmiary(moj) {
    var szer = szerokosc(moj) * moj.skala;
    moj.el.querySelectorAll('.akv-p').forEach(function (p) {
      var s = moj.strony[Number(p.getAttribute('data-nr')) - 1], vp = viewport(moj, s, szer), c = p.querySelector('canvas');
      c.style.width = Math.floor(vp.width) + 'px'; c.style.height = Math.floor(vp.height) + 'px';
      p.removeAttribute('data-ok');
    });
    zoomTekst(moj);
  }
  async function rysuj(moj, nr, rodzaj) {
    if (V !== moj) return;
    var s = moj.strony[nr - 1], sel = rodzaj === 'mini' ? '.akv-tb[data-nr="' + nr + '"]' : '.akv-p[data-nr="' + nr + '"]';
    var box = moj.el.querySelector(sel); if (!box) return;
    var klucz = moj.skala + ':' + moj.obrot;
    if (box.getAttribute('data-ok') === klucz) return;
    box.setAttribute('data-ok', klucz);
    var szer = rodzaj === 'mini' ? 96 : szerokosc(moj) * moj.skala, vp = viewport(moj, s, szer), c = box.querySelector('canvas');
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = Math.floor(vp.width * dpr); c.height = Math.floor(vp.height * dpr);
    if (rodzaj === 'mini') { c.style.width = Math.floor(vp.width) + 'px'; c.style.height = Math.floor(vp.height) + 'px'; }
    try { await s.page.render({ canvasContext: c.getContext('2d'), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise; }
    catch (e) { box.removeAttribute('data-ok'); }
  }
  function przerysuj(moj) {
    if (moj.obraz) return zastosujObraz(moj);
    if (!moj.pdf) return;
    rozmiary(moj);
    moj.el.querySelectorAll('.akv-tb').forEach(function (t) { t.removeAttribute('data-ok'); });
    // what is in view now is drawn again at once
    var main = moj.el.querySelector('#akvMain'), r = main.getBoundingClientRect();
    moj.el.querySelectorAll('.akv-p,.akv-tb').forEach(function (p) {
      var b = p.getBoundingClientRect();
      if (b.bottom > r.top - 300 && b.top < r.bottom + 300) rysuj(moj, Number(p.getAttribute('data-nr')), p.classList.contains('akv-tb') ? 'mini' : 'duza');
    });
  }
  async function plik(moj) {
    if (moj.blob) return moj.blob;
    var r = await fetch(moj.d.url);
    if (!r.ok) throw new Error('Nie udało się pobrać pliku (' + r.status + ').');
    moj.blob = URL.createObjectURL(await r.blob());
    return moj.blob;
  }
  async function akcja(a) {
    var moj = V; if (!moj) return;
    if (a === 'zamknij') return zamknij();
    if (a === 'pop' && moj.opcje.maPoprzedni) return moj.opcje.poprzedni();
    if (a === 'nast' && moj.opcje.maNastepny) return moj.opcje.nastepny();
    if (a === 'wiecej') { moj.skala = Math.min(4, Math.round((moj.skala + 0.25) * 100) / 100); return przerysuj(moj); }
    if (a === 'mniej') { moj.skala = Math.max(0.25, Math.round((moj.skala - 0.25) * 100) / 100); return przerysuj(moj); }
    if (a === 'dopasuj') { moj.skala = 1; return przerysuj(moj); }
    if (a === 'obroc') { moj.obrot = (moj.obrot + 90) % 360; return przerysuj(moj); }
    if (a === 'pelny') { if (document.fullscreenElement) document.exitFullscreen(); else if (moj.el.requestFullscreen) moj.el.requestFullscreen().then(function () { setTimeout(function () { przerysuj(moj); }, 120); }).catch(function () {}); return; }
    try {
      if (a === 'pobierz') {
        var u = await plik(moj), l = document.createElement('a');
        l.href = u; l.download = moj.d.nazwa || 'dokument'; document.body.appendChild(l); l.click(); l.remove();
      } else if (a === 'drukuj') {
        var b = await plik(moj), f = document.createElement('iframe');
        f.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0';
        f.onload = function () { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { window.open(b, '_blank', 'noopener'); } setTimeout(function () { f.remove(); }, 60000); };
        if (moj.obraz) f.srcdoc = '<!doctype html><title>Druk</title><style>@page{margin:10mm}body{margin:0}img{max-width:100%;transform:rotate(' + moj.obrot + 'deg)}</style><img src="' + b + '" onload="window.focus()">';
        else f.src = b;
        document.body.appendChild(f);
      }
    } catch (e) { alert(e.message); }
  }
  document.addEventListener('click', function (e) {
    if (!V) return;
    var b = e.target.closest('.akv-b'); if (b && V.el.contains(b)) return akcja(b.getAttribute('data-v'));
    var t = e.target.closest('.akv-tb'); if (t && V.el.contains(t)) {
      var p = V.el.querySelector('.akv-p[data-nr="' + t.getAttribute('data-nr') + '"]');
      if (p) p.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  document.addEventListener('keydown', function (e) {
    if (!V || V.el.hidden || e.altKey || e.ctrlKey || e.metaKey) return;
    // only when nothing else is being typed in and the viewer is what the person works with
    var t = e.target, pisze = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if (pisze || document.querySelector('.modal:not([hidden])')) return;
    var k = e.key, a = k === 'ArrowLeft' ? 'pop' : k === 'ArrowRight' ? 'nast' : k === '+' || k === '=' ? 'wiecej' : k === '-' ? 'mniej' : k === '0' ? 'dopasuj' : k === 'r' || k === 'R' ? 'obroc' : k === 'Escape' ? 'zamknij' : '';
    if (!a) return;
    // arrows of the file tree stay with the tree
    if ((k === 'ArrowLeft' || k === 'ArrowRight') && t && t.closest && t.closest('[role="tree"]')) return;
    e.preventDefault(); akcja(a);
  });
  var rt = null;
  window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { if (V) przerysuj(V); }, 200); });
  window.AktaPodglad = { otworz: otworz, zamknij: zamknij, otwarty: function () { return !!V; } };
})();
