/* Portal shell: the same navigation on every protected page.
   Loaded by auth-guard.js once access is confirmed (needs window.PortalAccess and
   window.PortalUser). Desktop: fixed sidebar, content uses the full width.
   Phone: top bar + slide-in menu + bottom bar with the most used pages.
   Pages keep their own markup; the shell only hides their "back" link and logo
   and widens <main>. */
(function () {
  'use strict';
  if (document.getElementById('psSide')) return;
  // themes live in portal-theme.js (auth-guard loads it first; this is the fallback)
  if (!window.PortalTheme) { var th = document.createElement('script'); th.src = 'portal-theme.js'; document.head.appendChild(th); }
  var acc = window.PortalAccess || { has: function () { return true; } };
  // Uprawnienia szczegółowe (auth-guard.js): pages and functions switched off for this account. For an account
  // without restrictions both answers are always true, so the menu below is what it has always been.
  var mozeStrone = function (href) { return !acc.mozeStrone || acc.mozeStrone(href); };
  // … and the functions inside a page. Convention: an element that belongs to a function carries
  // data-upr="klucz" (several keys separated by spaces = all of them are needed). For a restricted account such an
  // element is hidden (or, with data-upr-tryb="wylacz", greyed out with the reason in its title) — also when the
  // page renders it later. A page asks PortalUpr.moze('klucz') before a write it does on its own and shows
  // PortalUpr.komunikat('klucz') in its usual message place. This only tidies the page: the server is what refuses.
  var ogr = !!acc.ograniczony;
  var uprMoze = function (k) { return !ogr || !acc.moze || !!acc.moze(k); };
  var uprKomunikat = function (k) {
    var n = acc.nazwa ? acc.nazwa(k) : '';
    return 'Ta funkcja jest wyłączona dla Twojego konta' + (n ? ': ' + n : '') + '. W sprawie dostępu skontaktuj się z administratorem portalu.';
  };
  function uprElement(el) {
    var klucze = String(el.getAttribute('data-upr') || '').split(/\s+/).filter(Boolean), brak = '';
    for (var i = 0; i < klucze.length && !brak; i++) if (!uprMoze(klucze[i])) brak = klucze[i];
    var bylo = el.getAttribute('data-upr-off'), wylacz = el.getAttribute('data-upr-tryb') === 'wylacz';
    if (!brak) {
      // the element's key changed (a page that switches between mailboxes) and is allowed now: give it back
      if (bylo === null) return;
      el.removeAttribute('data-upr-off');
      if (wylacz) { el.disabled = false; el.removeAttribute('aria-disabled'); el.removeAttribute('title'); } else el.classList.remove('ps-upr-off');
      return;
    }
    if (bylo === brak) return;
    el.setAttribute('data-upr-off', brak);
    // hidden by a class of its own, so the page's own `hidden` / `disabled` logic is never fought with
    if (wylacz) { el.disabled = true; el.setAttribute('aria-disabled', 'true'); el.title = uprKomunikat(brak); } else el.classList.add('ps-upr-off');
  }
  function uprZastosuj(root) {
    if (!ogr) return;
    root = root && root.querySelectorAll ? root : document;
    if (root.matches && root.matches('[data-upr]')) uprElement(root);
    var l = root.querySelectorAll('[data-upr]');
    for (var i = 0; i < l.length; i++) uprElement(l[i]);
  }
  // a refusal of a function ({ kod: "wylaczone" }): the server's own Polish sentence, shown once in a small box in
  // the corner — whatever the page does with the error. `portal:wylaczone` lets a page put it where it prefers
  // (event.preventDefault() keeps the box away).
  var uprOstatni = {};
  function uprOdmowa(b) {
    var tekst = String((b && b.error) || uprKomunikat((b && b.klucz) || '')).slice(0, 400), klucz = String((b && b.klucz) || '');
    var ev = new CustomEvent('portal:wylaczone', { detail: { error: tekst, klucz: klucz }, cancelable: true });
    if (!document.dispatchEvent(ev)) return;
    var t = Date.now();
    if (uprOstatni[klucz] && t - uprOstatni[klucz] < 8000) return;
    uprOstatni[klucz] = t;
    var box = document.getElementById('psUprInfo');
    if (!box) { box = document.createElement('div'); box.id = 'psUprInfo'; box.className = 'status error ps-upr-info'; box.setAttribute('role', 'status'); (document.body || document.documentElement).appendChild(box); }
    box.textContent = tekst; box.hidden = false;
    clearTimeout(uprOdmowa.t); uprOdmowa.t = setTimeout(function () { box.hidden = true; }, 9000);
    box.onclick = function () { box.hidden = true; };
  }
  window.PortalUpr = { ograniczony: ogr, moze: uprMoze, komunikat: uprKomunikat, zastosuj: uprZastosuj, odmowa: uprOdmowa };
  if (ogr) {
    // an account without restrictions never gets here: no observer, no wrapper, nothing to pay for
    // what a page renders later (or re-labels) is handled at once, before it is painted: only the added nodes
    // and the changed element are looked at, never the whole page
    try {
      new MutationObserver(function (zmiany) {
        for (var i = 0; i < zmiany.length; i++) {
          var z = zmiany[i];
          if (z.type === 'attributes') { uprElement(z.target); continue; }
          for (var j = 0; j < z.addedNodes.length; j++) if (z.addedNodes[j].nodeType === 1) uprZastosuj(z.addedNodes[j]);
        }
      }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-upr'] });
    } catch (e) { /* no observer: the scan at mount still runs */ }
    if (window.fetch) {
      var uprFetch = window.fetch;
      window.fetch = function (input) {
        var p = uprFetch.apply(this, arguments);
        try {
          var adres = typeof input === 'string' ? input : (input && input.url) || '';
          if (adres.indexOf('/functions/v1/') !== -1) p.then(function (res) {
            if (res.status !== 403) return;
            res.clone().json().then(function (b) { if (b && b.kod === 'wylaczone') uprOdmowa(b); }).catch(function () {});
          }).catch(function () {});
        } catch (e) { /* the request itself is never touched */ }
        return p;
      };
    }
  }
  var user = window.PortalUser || {};
  var page = window.PortalPage || location.pathname.split('/').pop() || 'index.html';
  var FORM_URL = location.origin + location.pathname.replace(/[^/]*$/, '') + 'formularz-pracownika.html';

  // sec = section required (see auth-guard.js); wide = list pages that use the whole width
  var NAV = [
    { label: 'Kadry', ico: '👥', sec: 'kadry', items: [
      { href: 'kontrola.html', ico: '🚦', text: 'Kontrola', short: 'Kontrola', wide: true },
      { href: 'uzupelnij.html', ico: '🧩', text: 'Do uzupełnienia', short: 'Uzupełnij', wide: true, notab: true },
      { href: 'zatrudnienie.html', ico: '📥', text: 'Zgłoszenia pracowników', short: 'Zgłoszenia', badge: true, wide: true },
      { href: 'umowa-zlecenie.html', ico: '🧾', text: 'Komplet dokumentów', short: 'Komplet' },
      { href: 'dokumenty.html', ico: '📝', text: 'Generator dokumentów', short: 'Dokumenty', wide: true },
      { href: 'rejestr.html', ico: '🏢', text: 'Rejestr i terminy', short: 'Rejestr', wide: true },
      { href: 'rozliczenia-kadr.html', ico: '💰', text: 'Rozliczenia kadr', short: 'Rozliczenia', wide: true },
      { href: 'akta.html', ico: '🗂️', text: 'Akta osobowe', short: 'Akta', wide: true },
      { href: 'podpisy.html', ico: '✍️', text: 'Podpisy elektroniczne', short: 'Podpisy', wide: true },
      { href: 'import.html', ico: '📤', text: 'Import pracowników', short: 'Import', wide: true },
      { href: 'wiedza.html', ico: '⚖️', text: 'Baza wiedzy — przepisy', short: 'Przepisy', wide: true },
      { href: 'historia.html?s=kadry', ico: '🕘', text: 'Historia dokumentów', short: 'Historia', wide: true },
    ] },
    { label: 'Spółka', ico: '🏢', items: [
      { href: 'index.html#rejestracja', ico: '📋', text: 'Rejestracja spółki', short: 'Rejestracja', sec: 'rejestracja' },
      { href: 'index.html#biezaca', ico: '💼', text: 'Bieżąca działalność', short: 'Bieżąca', sec: 'biezaca',
        pages: ['wynagrodzenie.html', 'e-urzad.html', 'pelnomocnictwo.html', 'nip-8.html'] },
      { href: 'historia.html?s=spolka', ico: '🕘', text: 'Historia dokumentów', short: 'Historia', wide: true },
    ] },
    { label: 'Legalizacja pobytu', ico: '🛂', sec: 'legalizacja', items: [
      { href: 'zalacznik-pobyt.html', ico: '🛂', text: 'Załącznik nr 1 do wniosku o pobyt', short: 'Załącznik' },
      { href: 'historia.html?s=legalizacja', ico: '🕘', text: 'Historia dokumentów', short: 'Historia', wide: true },
    ] },
    { label: 'Księgowość', ico: '📊', sec: 'onboarding', items: [
      { href: 'ksiegowosc.html', ico: '📒', text: 'Klienci i zamknięcia miesiąca', short: 'Zamknięcia', wide: true },
      { href: 'terminy-ksiegowe.html', ico: '📅', text: 'Kalendarz terminów', short: 'Kalendarz', wide: true },
      { href: 'narzedzia-ksiegowe.html', ico: '🧮', text: 'Narzędzia księgowe', short: 'Narzędzia' },
      { href: 'windykacja.html', ico: '💸', text: 'Windykacja — zaległe faktury', short: 'Windykacja', wide: true },
    ] },
    { label: 'Klienci', ico: '🗃️', items: [
      { href: 'klienci.html', ico: '🗃️', text: 'Baza klientów', short: 'Klienci', wide: true },
      { href: 'onboarding.html', ico: '🚀', text: 'Onboarding klientów', short: 'Onboarding', wide: true, secAny: ['onboarding'] },
      { href: 'onboarding.html?p=/deadlines', ico: '⏰', text: 'Terminy klientów', short: 'Terminy', wide: true, secAny: ['onboarding'] },
      { href: 'zgloszenia-klientow.html', ico: '📨', text: 'Zgłoszenia klientów', short: 'Zgłoszenia', wide: true, secAny: ['kadry', 'onboarding'] },
      { href: 'umowy.html', ico: '📑', text: 'Umowy z klientami — generator', short: 'Umowy', admin: true, wide: true },
      { href: 'sms.html', ico: '💬', text: 'SMS do klientów', short: 'SMS', wide: true, secAny: ['kadry', 'onboarding'] },
      { href: 'rozsylka.html', ico: '📣', text: 'Rozsyłki do klientów', short: 'Rozsyłki', wide: true, secAny: ['kadry', 'onboarding'] },
      { href: 'maile.html', ico: '📬', text: 'Wysłane e-maile', short: 'Wysłane', wide: true, secAny: ['kadry', 'onboarding'] },
    ] },
    { label: 'Ogólne', ico: '⚙️', mobile: true, items: [
      { href: 'pulpit.html', ico: '📊', text: 'Pulpit', short: 'Pulpit', admin: true, wide: true },
      { href: 'zadania.html', ico: '✅', text: 'Zadania', short: 'Zadania', wide: true, tasks: true },
      { href: 'poczta.html', ico: '✉️', text: 'Poczta', short: 'Poczta', wide: true, secAny: ['kadry', 'onboarding'] },
      { href: 'asystenci.html', ico: '🤖', text: 'Asystenci AI', short: 'Asystenci', wide: true },
      { href: 'zespol.html', ico: '👥', text: 'Zespół', short: 'Zespół', admin: true, wide: true },
      { href: 'dostep.html', ico: '🔑', text: 'Dostęp do portalu', short: 'Dostęp', admin: true, wide: true },
    ] },
  ];
  NAV[1].items[0].pages = ['rejestracja.html'];

  // someone limited to Kadry has nothing on the start page's default panel — open their inbox
  // (a restricted account: the first page it may open — never a page the guard would send straight back here;
  // and when the guard has just sent it back, it stays to read why)
  if (page === 'index.html' && !location.hash && acc.has('kadry') && !acc.has('rejestracja')) {
    var start = mozeStrone('kontrola.html') ? 'kontrola.html' : acc.pierwsza ? acc.pierwsza() : '';
    if (acc.ograniczony && /[?&]brak=/.test(location.search)) start = '';
    if (start && start.split(/[?#]/)[0] !== 'index.html') {
      location.replace(start);
      return;
    }
  }

  var items = [];
  NAV.forEach(function (g) {
    g.items = g.items.filter(function (it) {
      var sec = it.sec || g.sec;
      // secAny: a page for more than one module — any of the sections is enough
      if (it.secAny && !it.secAny.some(function (x) { return acc.has(x); })) return false;
      if (!((!sec || acc.has(sec)) && (!it.admin || user.admin))) return false;
      // switched off for this account: the page itself, or — for an entry of the start page — every page under it
      return it.pages ? it.pages.some(mozeStrone) : mozeStrone(it.href);
    });
    g.items.forEach(function (it) { items.push(it); });
  });

  function isActive(it) {
    var parts = it.href.split('#');
    if (it.pages && it.pages.indexOf(page) !== -1) return true;
    var q = parts[0].split('?');
    if (q[0] !== page) return false;
    if (q[1]) return location.search.replace('?', '') === q[1];
    if (page !== 'index.html') return !location.search || !items.some(function (o) { return o !== it && o.href.split('#')[0] === page + location.search; });
    // on the start page the open panel decides (no hash = the default panel)
    var open = document.querySelector('.panel.active');
    return (location.hash.replace('#', '') || (open ? open.getAttribute('data-panel') : '')) === (parts[1] || '');
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  // ---------------- styles ----------------
  var css = document.createElement('style');
  css.textContent = [
    ':root{--ps-w:256px;--ps-navy:#1B3F7F;--ps-tint:#EEF3F9}',
    '.ps-upr-off{display:none!important}',
    '.ps-upr-info{position:fixed;right:20px;bottom:20px;z-index:1200;max-width:380px;margin:0!important;display:block!important;padding:12px 16px;border-radius:10px;background:#fdecec;border:1px solid #f3c0c0;color:#8a1f1f;font:500 13.5px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;box-shadow:0 12px 32px rgba(15,23,42,.18);cursor:pointer}',
    '.ps-upr-info[hidden]{display:none!important}',
    // debt: the red line of a client whose service is suspended (solid colours: readable on every theme)
    '.ps-blokada{display:block;margin:0 0 12px;padding:9px 14px;border-radius:10px;background:#b91c1c!important;color:#fff!important;font:600 13.5px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;text-shadow:none!important;box-shadow:0 6px 18px rgba(185,28,28,.25)}',
    '.ps-blokada a{color:#fff!important;text-decoration:underline}',
    '.ps-blokada-znak{display:inline-block;margin:3px 0 0 6px;padding:2px 9px;border-radius:999px;background:#b91c1c!important;color:#fff!important;font:700 11.5px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;text-shadow:none!important;white-space:normal;vertical-align:1px}',
    '.ps-blokada-pas{display:block;margin:6px 0;padding:7px 12px;border-radius:9px;background:#b91c1c!important;color:#fff!important;font:600 13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;text-shadow:none!important}',
    'body.ps{padding-left:var(--ps-w);background:#f6f8fb}',
    '#psSide{position:fixed;left:0;top:0;bottom:0;width:var(--ps-w);z-index:900;background:var(--ps-tint);border-right:1px solid #e1e7f0;display:flex;flex-direction:column;padding:18px 14px;overflow-y:auto;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}',
    // the menu's own scrollbar: thin and see-through, no white track beside the menu
    '#psSide{scrollbar-width:thin;scrollbar-color:rgba(127,140,160,.45) transparent}',
    '#psSide::-webkit-scrollbar{width:8px;background:transparent}',
    '#psSide::-webkit-scrollbar-track{background:transparent}',
    '#psSide::-webkit-scrollbar-thumb{background:rgba(127,140,160,.45);border-radius:8px;border:2px solid transparent;background-clip:padding-box}',
    '#psSide .ps-brand{display:block;text-align:center;padding:4px 8px 14px}',
    // the logo in its own colours on a transparent background (logo-kolor.png)
    // (WebP, a quarter of the size, where the browser takes image-set with type(); the PNG everywhere else)
    '.ps-logo{display:inline-block;width:96px;height:68px;background:url(logo-kolor.png) center/contain no-repeat;background-image:image-set(url(logo-kolor.webp) type("image/webp"),url(logo-kolor.png) type("image/png"))}',
    '#psTop .ps-logo{width:50px;height:34px;flex:0 0 auto}',
    // a module is a group: its header is a row of its own, and an open group is one framed panel
    '.ps-group{margin:0 0 6px;border-radius:14px;border:1px solid transparent;transition:background .15s,border-color .15s}',
    '.ps-group.open{background:rgba(27,63,127,.05);border-color:rgba(27,63,127,.10);padding:4px 4px 2px}',
    '.ps-label{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;border:none;background:none;font-family:inherit;cursor:pointer;font-size:14px;font-weight:600;color:#3a4759;padding:9px 10px 9px 12px;border-radius:11px;text-align:left}',
    '.ps-gname{display:flex;align-items:center;gap:11px;min-width:0}',
    '.ps-label:hover{background:rgba(27,63,127,.07);color:var(--ps-navy)}',
    '.ps-group.open>.ps-label{color:#7a8699;font-weight:600}',
    '.ps-group.open>.ps-label .ps-ico{background:none}',
    '.ps-chev{font-size:17px;line-height:1;transition:transform .15s;opacity:.7}',
    '.ps-group.open .ps-chev{transform:rotate(90deg)}',
    '.ps-group .ps-items{display:none}',
    '.ps-group.ps-drag{opacity:.85;box-shadow:0 8px 24px rgba(0,0,0,.28);cursor:grabbing;position:relative;z-index:3}',
    '.ps-group.ps-drag .ps-label{cursor:grabbing}',
    'body.ps-dragging{user-select:none;-webkit-user-select:none}',
    '.ps-group.open .ps-items{display:block}',
    '.ps-group.has-on:not(.open){background:rgba(27,63,127,.08)}',
    '.ps-group.has-on:not(.open) .ps-label{color:var(--ps-navy)}',
    '.ps-item{display:flex;align-items:center;gap:11px;padding:10px 12px;margin-bottom:3px;border-radius:9px;font-size:14px;font-weight:500;color:#3a4759;text-decoration:none;line-height:1.3}',
    '.ps-item:hover{background:rgba(27,63,127,.07);color:var(--ps-navy)}',
    '.ps-item.on{background:var(--ps-navy);color:#fff;font-weight:600}',
    '.ps-ico{width:26px;height:26px;flex:0 0 26px;display:flex;align-items:center;justify-content:center;font-size:16px;border-radius:8px;background:rgba(27,63,127,.07);color:inherit}',
    '.ps-top svg,.ps-drop svg,.ps-rodo svg{flex:0 0 auto;vertical-align:-4px}',
    '.ps-drop a{display:flex!important;align-items:center;gap:10px}',
    '#psTabs .i{display:flex;align-items:center;justify-content:center;height:22px}',
    '.ps-item.on .ps-ico{background:rgba(255,255,255,.18)}',
    '.ps-badge{margin-left:auto;min-width:22px;padding:1px 7px;border-radius:999px;background:#dc2626;color:#fff;font-size:11.5px;font-weight:700;text-align:center}',
    // documents not back signed yet (checked, or sent and waiting for the scans): amber, next to the red count of new ones
    '.ps-badge.ps-badge-zolty{background:#f59e0b;color:#3a2600}', '.ps-badge + .ps-badge{margin-left:4px}',
    '.ps-foot{margin-top:auto;padding-top:14px}',
    'button.ps-copy{width:100%;border:none;background:none;font-family:inherit;cursor:pointer;text-align:left}',
    '.ps-user{display:flex;align-items:center;gap:8px;margin-top:10px;font-size:12px;color:#5a6577}',
    '.ps-user span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.ps-out{border:none;background:var(--ps-navy);color:#fff;border-radius:999px;padding:6px 12px;font:inherit;font-size:12px;font-weight:600;cursor:pointer}',
    '.ps-rodo{display:block;margin-top:8px;font-size:11.5px;color:#8a97ab;text-decoration:none}',
    // pages inside the shell: no own back link / logo, left-aligned heading, wider content
    'body.ps main>.back,body.ps main>.brand{display:none}',
    'body.ps main{max-width:1120px;margin:0 auto;padding-top:32px}',
    'body.ps.ps-wide main{max-width:1560px;margin:0;padding-left:36px;padding-right:36px}',
    'body.ps main>h1,body.ps main>.lead{text-align:left;margin-left:0;margin-right:0;max-width:none}',
    'body.ps.ps-wide .filters,body.ps.ps-wide .tabs{justify-content:flex-start}',
    'body.ps.ps-wide .search{margin-left:0}',
    // index.html brings its own sidebar layout — the shell replaces it
    'body.ps .layout{display:block}',
    'body.ps .layout>.sidebar{display:none}',
    'body.ps .layout>main.content{max-width:1560px;margin:0;padding:36px 36px 96px}',
    'body.ps .add-btn{display:inline-flex;align-items:center;gap:6px;padding:9px 14px;background:#fff;border:1.5px solid var(--ps-navy);color:var(--ps-navy);border-radius:8px;font:inherit;font-size:13.5px;font-weight:600;cursor:pointer}',
    'body.ps .add-btn:hover{background:var(--ps-tint)}',
    '#authBar{display:none!important}',
    // keyboard: a clickable row/header made focusable by a page (role="button") shows where the focus is
    'body.ps main [role="button"][tabindex]:focus-visible{outline:2px solid var(--ps-navy);outline-offset:-2px}',
    // table.rtab: on a phone each row becomes a small card and each cell shows its column name (td data-l="…"),
    // instead of a table wider than the screen
    '@media (max-width:640px){' +
      'body.ps main table.rtab,body.ps main table.rtab tbody,body.ps main table.rtab tr,body.ps main table.rtab td{display:block;width:100%}' +
      'body.ps main table.rtab thead{display:none}' +
      'body.ps main table.rtab tr{padding:10px 12px;border-bottom:1px solid rgba(127,140,160,.25)}' +
      'body.ps main table.rtab tr:last-child{border-bottom:none}' +
      'body.ps main table.rtab td{border:none!important;padding:2px 0!important;text-align:left!important}' +
      'body.ps main table.rtab td[data-l]::before{content:attr(data-l) ": ";font-weight:600;font-size:12px;opacity:.65}' +
      'body.ps main table.rtab td:first-child{font-weight:600}' +
      'body.ps main table.rtab td:first-child::before{display:none}' +
    '}',
    // actions menu ("⋯"): the button looks like the pages' small .mini buttons, the menu is matte glass
    '.ps-more{display:inline-flex;align-items:center;vertical-align:middle}',
    '.ps-more.ps-more-on>:not(.ps-more-btn){display:none!important}',
    '.ps-more>button.ps-more-btn{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;box-sizing:border-box;width:34px;height:30px;min-width:0;min-height:0;padding:0;margin:0;box-shadow:none;border-radius:8px;border:1px solid #d4dbe6;background:#fff;color:var(--brand-navy,var(--ps-navy));cursor:pointer;line-height:1;transition:background .12s,border-color .12s}',
    '.ps-more>button.ps-more-btn[hidden]{display:none}',
    '.ps-more>button.ps-more-btn:hover,.ps-more>button.ps-more-btn[aria-expanded="true"]{border-color:var(--ps-navy);background:var(--ps-tint)}',
    '.ps-more>button.ps-more-btn:focus-visible{outline:2px solid var(--ps-navy);outline-offset:2px}',
    '.ps-more>button.ps-more-btn svg{display:block}',
    '.ps-mnu{position:fixed;left:0;top:0;z-index:1150;min-width:210px;max-width:min(340px,calc(100vw - 16px));overflow-y:auto;overscroll-behavior:contain;padding:6px;border-radius:12px;background:rgba(255,255,255,.94);backdrop-filter:blur(18px) saturate(1.1);-webkit-backdrop-filter:blur(18px) saturate(1.1);border:1px solid rgba(15,23,42,.10);box-shadow:0 16px 40px rgba(15,23,42,.20);font:500 13.5px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;text-shadow:none;text-align:left}',
    '.ps-mnu>button.ps-mi{display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;min-height:36px;margin:0;padding:8px 12px;box-shadow:none;text-transform:none;letter-spacing:normal;border:none;border-radius:8px;background:none;font:inherit;color:#2b3648;text-align:left;cursor:pointer;white-space:normal}',
    '.ps-mnu>button.ps-mi:hover,.ps-mnu>button.ps-mi:focus{background:var(--ps-tint);color:var(--ps-navy);outline:none}',
    '.ps-mnu>button.ps-mi:focus-visible{box-shadow:inset 0 0 0 2px var(--ps-navy)}',
    '.ps-mnu>button.ps-mi[aria-disabled="true"]{opacity:.45;cursor:default}',
    '.ps-mnu>button.ps-mi[aria-disabled="true"]:hover{background:none;color:#2b3648}',
    '.ps-mnu>button.ps-mi-del{color:#b91c1c}',
    '.ps-mnu>button.ps-mi-del:hover,.ps-mnu>button.ps-mi-del:focus{background:#fdecec;color:#991b1b}',
    '.ps-msep{height:1px;margin:5px 8px;background:rgba(15,23,42,.10)}',
    '.ps-mnone{padding:10px 12px;color:#7a8699}',
    'html.pt-dark .ps-mnu{background:rgba(22,27,38,.86);border-color:rgba(255,255,255,.16);box-shadow:0 18px 44px rgba(0,0,0,.45)}',
    'html.pt-dark .ps-mnu>button.ps-mi{color:rgba(255,255,255,.92)}',
    'html.pt-dark .ps-mnu>button.ps-mi:hover,html.pt-dark .ps-mnu>button.ps-mi:focus{background:rgba(255,255,255,.13);color:#fff}',
    'html.pt-dark .ps-mnu>button.ps-mi:focus-visible{box-shadow:inset 0 0 0 2px rgba(255,255,255,.7)}',
    'html.pt-dark .ps-mnu>button.ps-mi-del{color:#fca5a5}',
    'html.pt-dark .ps-mnu>button.ps-mi-del:hover,html.pt-dark .ps-mnu>button.ps-mi-del:focus{background:rgba(239,68,68,.22);color:#fecaca}',
    'html.pt-dark .ps-mnu>button.ps-mi[aria-disabled="true"]:hover{background:none;color:rgba(255,255,255,.92)}',
    'html.pt-dark .ps-msep{background:rgba(255,255,255,.16)}',
    'html.pt-dark .ps-mnone{color:rgba(255,255,255,.65)}',
    '@media (max-width:900px),(pointer:coarse){.ps-more>button.ps-more-btn{width:42px;height:38px;border-radius:10px}.ps-mnu>button.ps-mi{min-height:46px;font-size:15px;padding:10px 14px}.ps-mnu{min-width:230px}}',
    '#psTop,#psTabs,#psDim{display:none}',
    'body.ps{padding-top:56px}',
    '#psBar{position:fixed;left:var(--ps-w);right:0;top:0;height:56px;z-index:890;display:flex;align-items:center;gap:16px;padding:0 28px 0 36px;background:#fff;border-bottom:1px solid #e1e7f0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}',
    '#psBar strong{font-size:15px;color:var(--ps-navy);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:1}',
    '#psBar nav{display:flex;align-items:center;gap:6px;flex:0 0 auto}',
    '.ps-top{position:relative;display:inline-flex;align-items:center;gap:6px;padding:8px 12px;border-radius:9px;border:none;background:none;font:inherit;font-size:13.5px;font-weight:600;color:#3a4759;text-decoration:none;cursor:pointer;white-space:nowrap}',
    // narrower screens: the bar keeps every item — the e-mail goes first, then the labels tighten
    '@media(max-width:1560px){#psBar .ps-who{display:none}}',
    '@media(max-width:1360px){#psBar .ps-top{padding:8px 8px;font-size:13px;gap:5px}}',
    '.ps-top:hover{background:var(--ps-tint);color:var(--ps-navy)}',
    '.ps-top.on{background:var(--ps-navy);color:#fff}',
    '.ps-top .ps-badge{margin-left:2px}',
    '.ps-menu{position:relative}',
    '.ps-drop{position:absolute;right:0;top:calc(100% + 6px);min-width:290px;background:#fff;border:1px solid #e1e7f0;border-radius:12px;box-shadow:0 12px 32px rgba(15,23,42,.14);padding:6px;z-index:5}',
    '.ps-drop[hidden]{display:none}',
    '.ps-drop a{display:block;padding:10px 12px;border-radius:8px;font-size:13.5px;font-weight:500;color:#3a4759;text-decoration:none}',
    '.ps-drop a:hover{background:var(--ps-tint);color:var(--ps-navy)}',
    '.ps-who{font-size:12.5px;color:#7a8699;max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-left:8px}',
    '.ps-m{display:none}',
    '.ps-user.ps-m{display:none}',
    '@media (max-width:1180px){.ps-who{display:none}}',
    '@media (max-width:900px){',
    ' body.ps{padding-left:0;padding-top:54px;padding-bottom:64px}',
    ' #psBar{display:none}',
    ' .ps-group.ps-m{display:block}',
    ' .ps-user.ps-m{display:flex}',
    ' .ps-rodo.ps-m{display:block}',
    ' #psTop{display:flex;position:fixed;left:0;right:0;top:0;height:54px;z-index:910;align-items:center;gap:10px;padding:0 12px;background:#fff;border-bottom:1px solid #e1e7f0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}',
    ' #psTop button{width:42px;height:42px;border:none;background:var(--ps-tint);border-radius:10px;font-size:20px;color:var(--ps-navy);cursor:pointer}',
    ' #psTop strong{flex:1;font-size:15.5px;color:var(--ps-navy);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    ' #psSide{transform:translateX(-102%);transition:transform .22s ease;width:min(86vw,300px);z-index:930;box-shadow:0 0 40px rgba(0,0,0,.25)}',
    ' body.ps-open #psSide{transform:none}',
    ' body.ps-open #psDim{display:block;position:fixed;inset:0;z-index:920;background:rgba(15,23,42,.45)}',
    ' .ps-item{padding:13px 12px;font-size:15px}',
    ' #psTabs{display:flex;position:fixed;left:0;right:0;bottom:0;height:60px;z-index:905;background:#fff;border-top:1px solid #e1e7f0;padding-bottom:env(safe-area-inset-bottom);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}',
    ' #psTabs a,#psTabs button{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;border:none;background:none;font:inherit;font-size:11px;font-weight:600;color:#6b7a90;text-decoration:none;cursor:pointer;position:relative}',
    ' #psTabs .i{font-size:20px;line-height:1}',
    ' #psTabs .on{color:var(--ps-navy)}',
    ' #psTabs .ps-badge{position:absolute;top:5px;left:calc(50% + 6px);margin:0}',
    ' body.ps main,body.ps.ps-wide main,body.ps .layout>main.content{padding:18px 14px 40px}',
    ' body.ps .toast{bottom:76px}',
    ' body.ps .ps-upr-info{left:12px;right:12px;bottom:76px;max-width:none}',
    ' body.ps input,body.ps select,body.ps textarea{font-size:16px}', // no zoom-on-focus on iOS
    '}',
  ].join('\n');
  document.head.appendChild(css);

  // ---------------- markup ----------------
  // one-colour line icons instead of emoji: they take the colour of the text around them
  var SVG = {
    '🚦': '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    '📥': '<path d="M4 13v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/><path d="M12 4v10"/><path d="m8 10 4 4 4-4"/>',
    '🧾': '<path d="M7 3h8l4 4v14H7z"/><path d="M15 3v4h4"/><path d="M10 12h6M10 16h6"/>',
    '🏢': '<path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/><path d="M16 9h2a2 2 0 0 1 2 2v10"/><path d="M3 21h18"/><path d="M8 7h4M8 11h4M8 15h4"/>',
    '📤': '<path d="M4 13v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/><path d="M12 15V4"/><path d="m8 8 4-4 4 4"/>',
    '⚖️': '<path d="M12 4v16"/><path d="M7 20h10"/><path d="M5 7h14"/><path d="m5 7-3 6a3 3 0 0 0 6 0z"/><path d="m19 7-3 6a3 3 0 0 0 6 0z"/>',
    '🕘': '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 8v4l3 2"/>',
    '🔗': '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    '📋': '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1"/><path d="M9 10h6M9 14h6"/>',
    '💼': '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/>',
    '🛂': '<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="10" r="3"/><path d="M9 17h6"/>',
    '🚀': '<path d="M5 19c1-4 3-6 3-6l3 3s-2 2-6 3z"/><path d="M9 13c1-5 5-9 11-9 0 6-4 10-9 11z"/><circle cx="15" cy="9" r="1.5"/>',
    '⏰': '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    '✅': '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8 12 3 3 5-6"/>',
    '🔑': '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9"/><path d="m16 7 3 3"/>',
    '📊': '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    '🗂️': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 11h18"/>',
    '📒': '<path d="M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
    '📅': '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    '🧮': '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01M16 16h.01"/>',
    '✍️': '<path d="M4 20h16"/><path d="M6 16l1-4 9-9 3 3-9 9z"/><path d="M14 5l3 3"/>',
    '🗃️': '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M10 7.5h4M10 16.5h4"/>',
    '📝': '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
    '💬': '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
    '✉️': '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
    '📣': '<path d="M4 10v4h3l6 4V6l-6 4z"/><path d="M16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/>',
    '📨': '<path d="M3 12l3-7h12l3 7v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M3 12h5l1.5 3h5L16 12h5"/>',
    '📬': '<path d="M21 11V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h7"/><path d="m3 7 9 6 9-6"/><path d="M15 18h6"/><path d="m18.5 15.5 2.5 2.5-2.5 2.5"/>',
    '🤖': '<rect x="5" y="8" width="14" height="11" rx="2"/><path d="M12 4v4M9 13h.01M15 13h.01M9 16h6M3 13v2M21 13v2"/>',
    '📑': '<path d="M8 3h9l3 3v12H8z"/><path d="M4 7v14h12"/><path d="M11 10h6M11 14h6"/>',
    '📇': '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><path d="M16 5a3 3 0 0 1 0 6M21 20a6 6 0 0 0-4-5.6"/>',
    '⚙️': '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
    '🎨': '<path d="M12 3a9 9 0 0 0 0 18c1.5 0 2-1 2-2 0-1.5 1-2 2-2h2a3 3 0 0 0 3-3c0-6-4-11-9-11z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10.5" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>',
    '👥': '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><path d="M16 5a3 3 0 0 1 0 6M21 20a6 6 0 0 0-4-5.6"/>',
    '🔔': '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
    '✉️': '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    '🛡️': '<path d="M12 3 5 6v6c0 4 3 7 7 9 4-2 7-5 7-9V6z"/>',
  };
  function ico(e) { return SVG[e] ? '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + SVG[e] + '</svg>' : e; }
  function link(it, cls) {
    return '<a class="' + cls + '" href="' + it.href + '" data-href="' + it.href + '">' +
      (cls === 'ps-item' ? '<span class="ps-ico">' + ico(it.ico) + '</span>' + esc(it.text) : '<span class="i">' + ico(it.ico) + '</span>' + esc(it.short)) +
      (it.badge ? '<span class="ps-badge" data-badge hidden title="Nowe zgłoszenia"></span><span class="ps-badge ps-badge-zolty" data-sbadge hidden title="Dokumenty jeszcze nie wróciły podpisane: sprawdzone (nie wysłane) i wysłane (czekamy na skany albo skany do sprawdzenia)"></span>' : '') + (it.tasks ? '<span class="ps-badge" data-tbadge hidden></span>' : '') + (it.href === 'poczta.html' ? '<span class="ps-badge" data-pbadge hidden></span>' : '') + '</a>';
  }
  // the user's own order of modules (saved per browser); modules not in the saved list keep their place after it
  var ORDER_KEY = 'tdcg_menu_order';
  function savedOrder() { try { var o = JSON.parse(localStorage.getItem(ORDER_KEY) || '[]'); return Array.isArray(o) ? o : []; } catch (e) { return []; } }
  (function () {
    var o = savedOrder(), pos = function (g) { var i = o.indexOf(g.label); return g.mobile ? 1e6 : i < 0 ? 1e3 + NAV.indexOf(g) : i; };
    NAV = NAV.slice().sort(function (x, y) { return pos(x) - pos(y); });
  })();
  var side = document.createElement('nav');
  side.id = 'psSide';
  // the logo leads to the dashboard (Pulpit) for those who may open it, to the start page for everybody else
  var startHref = user.admin && mozeStrone('pulpit.html') ? 'pulpit.html' : 'index.html';
  side.innerHTML = '<a class="ps-brand" href="' + startHref + '" title="' + (startHref === 'pulpit.html' ? 'Pulpit — TD Consulting Group' : 'TD Consulting Group') + '"><span class="ps-logo" role="img" aria-label="TD Consulting Group"></span></a>' +
    NAV.filter(function (g) { return g.items.length; }).map(function (g) {
      // every module folds; the one with the current page is open, the rest as the user left them
      return '<div class="ps-group' + (g.mobile ? ' ps-m' : '') + '" data-group="' + esc(g.label) + '">' +
        '<button type="button" class="ps-label" data-fold aria-expanded="false"><span class="ps-gname"><span class="ps-ico">' + ico(g.ico) + '</span>' + esc(g.label) + '</span><span class="ps-chev">›</span></button>' +
        '<div class="ps-items">' + g.items.map(function (it) { return link(it, 'ps-item'); }).join('') +
        (g.sec === 'kadry' ? '<button type="button" class="ps-item ps-copy" id="psCopy"><span class="ps-ico">' + ico('🔗') + '</span><span data-copy-text>Kopiuj link do formularza dla klienta</span></button>' : '') +
        '</div></div>';
    }).join('') +
    '<div class="ps-foot">' +
      '<div class="ps-user ps-m"><span title="' + esc(user.email) + '">' + esc(user.email || 'zalogowano') + '</span><button type="button" class="ps-out" id="psOut">Wyloguj</button></div>' +
      '<a class="ps-rodo ps-m" href="#" data-pt-open>' + ico('🎨') + ' Wygląd portalu</a>' +
      '<a class="ps-rodo" href="rodo.html" target="_blank" rel="noopener">Informacja RODO</a>' +
    '</div>';

  var top = document.createElement('div');
  top.id = 'psTop';
  top.innerHTML = '<button type="button" id="psMenu" aria-label="Menu">☰</button><strong id="psTitle"></strong><span class="ps-logo" aria-hidden="true"></span>';

  // desktop top bar: things used from every module
  var CRM_URL = 'https://kompaniy12-creator.github.io/td-crm/';
  var bar = document.createElement('div');
  bar.id = 'psBar';
  bar.innerHTML =
    '<strong id="psBarTitle"></strong>' +
    '<nav>' +
      (user.admin ? '<a class="ps-top" href="pulpit.html" data-top="pulpit.html">' + ico('📊') + ' Pulpit</a>' : '') +
      '<a class="ps-top" href="' + CRM_URL + '" target="_blank" rel="noopener" title="CRM — leady, sprawy, klienci (otwiera się w nowej karcie)">' + ico('📇') + ' CRM ↗</a>' +
      (mozeStrone('zadania.html') ? '<a class="ps-top" href="zadania.html" data-top="zadania.html">' + ico('✅') + ' Zadania<span class="ps-badge" data-tbadge hidden></span></a>' : '') +
      ((acc.has('kadry') || acc.has('onboarding')) && mozeStrone('poczta.html') ? '<a class="ps-top" href="poczta.html" data-top="poczta.html">' + ico('✉️') + ' Poczta<span class="ps-badge" data-pbadge hidden></span></a>' : '') +
      (acc.has('kadry') && mozeStrone('zatrudnienie.html') ? '<a class="ps-top" href="zatrudnienie.html" data-top="zatrudnienie.html" title="Zgłoszenia pracowników: czerwone — nowe, żółte — dokumenty jeszcze nie wróciły podpisane (nie wysłane albo czekamy na skany)">' + ico('📥') + '<span class="ps-badge" data-badge hidden></span><span class="ps-badge ps-badge-zolty" data-sbadge hidden></span></a>' : '') +
      (user.admin ? '<a class="ps-top" href="dostep.html" data-top="dostep.html">' + ico('🔑') + ' Dostęp do portalu</a>' : '') +
      '<button type="button" class="ps-top" data-pt-open title="Wygląd — motywy, tło i kolory">' + ico('🎨') + '</button>' +
      '<div class="ps-menu"><button type="button" class="ps-top" id="psGear" aria-haspopup="true" aria-expanded="false" title="Ustawienia">' + ico('⚙️') + ' Ustawienia</button>' +
        '<div class="ps-drop" id="psDrop" hidden>' +
          (mozeStrone('asystenci.html') ? '<a href="asystenci.html">' + ico('🤖') + ' Asystenci AI</a>' : '') +
          (user.admin ? '<a href="zespol.html">' + ico('👥') + ' Zespół — profile i odpowiedzialność</a><a href="dostep.html">' + ico('🔑') + ' Użytkownicy i dostęp do modułów</a><a href="zadania.html#settings">' + ico('🔔') + ' Powiadomienia Telegram i eskalacje</a>' : '') +
          (acc.has('kadry') && mozeStrone('kontrola.html') ? '<a href="kontrola.html#rem">' + ico('✉️') + ' Przypomnienia dla klientów</a>' : '') +
          (acc.has('kadry') && mozeStrone('wiedza.html') ? '<a href="wiedza.html">' + ico('⚖️') + ' Baza wiedzy — przepisy</a>' : '') +
          '<a href="#" data-pt-open>' + ico('🎨') + ' Wygląd — motywy, tło i kolory</a>' +
          '<a href="rodo.html" target="_blank" rel="noopener">' + ico('🛡️') + ' Informacja RODO</a>' +
        '</div></div>' +
      '<span class="ps-who" title="' + esc(user.email) + '">' + esc(user.email || '') + '</span>' +
      '<button type="button" class="ps-out" id="psOut2">Wyloguj</button>' +
    '</nav>';

  var dim = document.createElement('div');
  dim.id = 'psDim';

  var tabs = document.createElement('div');
  tabs.id = 'psTabs';
  // notab: a page reached from the menu only, so the phone's bottom bar keeps its usual three
  tabs.innerHTML = items.filter(function (it) { return !it.notab; }).slice(0, 3).map(function (it) { return link(it, 'ps-tab'); }).join('') +
    '<button type="button" id="psMore"><span class="i">☰</span>Menu</button>';

  function mount() {
    document.body.classList.add('ps');
    document.body.appendChild(side);
    document.body.appendChild(top);
    document.body.appendChild(bar);
    document.body.appendChild(dim);
    document.body.appendChild(tabs);
    refresh();
    uprZastosuj(document);
    moreScan(document.body);
    loadBadge(true);
    loadTasks(true);
    firstMail();
    blokadyLaduj();
    spekulacje();
  }

  // ---------------- faster page switches (Chrome / Edge; other browsers ignore it) ----------------
  // Speculation rules for the pages of this menu (only the ones this account sees, never the current one):
  //  - prefetch on hover (eagerness "moderate"): only the HTML of the page, from GitHub Pages — no script runs;
  //  - prerender when the click starts (pointerdown, "conservative"): the page the user is opening anyway is built
  //    ~100 ms earlier, with exactly the requests the click itself would make;
  //  - prerender on hover for the list pages in PRE_HOVER: their opening only reads (lists, counters), so a page
  //    built but never opened costs a few reads and nothing else. A page opened more than 30 s after it was built is
  //    loaded again (auth-guard.js), so nobody sees an old list.
  // Never: login, the form/import pages (they take over drafts from localStorage when they open: NO_PRE), links with
  // a hash (the start page's panels). Access is not touched: the prerendered page goes through auth-guard.js as usual.
  var NO_PRE = ['login.html', 'umowa-zlecenie.html', 'poczta.html', 'onboarding.html', 'import.html', 'dokumenty.html', 'zalacznik-pobyt.html'];
  var PRE_HOVER = ['index.html', 'kontrola.html', 'zatrudnienie.html', 'rejestr.html', 'klienci.html', 'zadania.html', 'ksiegowosc.html', 'terminy-ksiegowe.html', 'wiedza.html', 'historia.html'];
  function spekulacje() {
    try {
      if (!window.HTMLScriptElement || !HTMLScriptElement.supports || !HTMLScriptElement.supports('speculationrules')) return;
      if (document.getElementById('psSpec')) return;
      var tu = page + location.search, all = [], pre = [], hover = [];
      items.forEach(function (it) {
        var h = it.href;
        if (h.indexOf('#') !== -1 || h === tu || all.indexOf(h) !== -1) return;
        var plik = h.split('?')[0];
        all.push(h);
        if (NO_PRE.indexOf(plik) !== -1) return;
        pre.push(h);
        if (PRE_HOVER.indexOf(plik) !== -1) hover.push(h);
      });
      if (page !== 'index.html' && all.indexOf('index.html') === -1) { all.push('index.html'); pre.push('index.html'); hover.push('index.html'); }
      var cons = pre.filter(function (h) { return hover.indexOf(h) === -1; });
      var rules = { prefetch: [{ source: 'list', urls: all, eagerness: 'moderate' }], prerender: [] };
      if (hover.length) rules.prerender.push({ source: 'list', urls: hover, eagerness: 'moderate' });
      if (cons.length) rules.prerender.push({ source: 'list', urls: cons, eagerness: 'conservative' });
      var s = document.createElement('script');
      s.type = 'speculationrules'; s.id = 'psSpec';
      s.textContent = JSON.stringify(rules);
      document.head.appendChild(s);
    } catch (e) { /* no speculation: links work as plain links */ }
  }

  var FOLD_KEY = 'tdcg_menu_open';
  function foldState() { try { return JSON.parse(localStorage.getItem(FOLD_KEY) || '{}'); } catch (e) { return {}; } }
  function applyFold() {
    var st = foldState();
    document.querySelectorAll('#psSide .ps-group').forEach(function (g) {
      var name = g.getAttribute('data-group'), on = !!g.querySelector('.ps-item.on');
      // the module of the current page opens unless the user folded it on this very page
      var isOpen = name in st ? st[name] : on;
      if (on && st[name] === false && !g.dataset.touched) isOpen = true;
      g.classList.toggle('open', isOpen);
      g.classList.toggle('has-on', on);
      g.querySelector('[data-fold]').setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
  }

  // modules are reordered by pressing a module header and dragging it; a plain click still folds
  var drag = null, dragJust = false;
  document.addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || e.pointerType !== 'mouse') return; // on touch the menu scrolls instead
    var lab = e.target.closest && e.target.closest('#psSide .ps-group:not(.ps-m)>.ps-label');
    if (lab) drag = { g: lab.parentNode, y: e.clientY, on: false, id: e.pointerId };
  });
  document.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.on) {
      if (Math.abs(e.clientY - drag.y) < 7) return;
      drag.on = true; drag.g.classList.add('ps-drag'); document.body.classList.add('ps-dragging');
    }
    e.preventDefault();
    var gs = document.querySelectorAll('#psSide .ps-group:not(.ps-m)');
    for (var i = 0; i < gs.length; i++) {
      var o = gs[i]; if (o === drag.g) continue;
      var r = o.getBoundingClientRect();
      if (e.clientY < r.top || e.clientY > r.bottom) continue;
      var before = e.clientY < r.top + r.height / 2;
      if (before && o.previousElementSibling !== drag.g) o.parentNode.insertBefore(drag.g, o);
      else if (!before && o.nextElementSibling !== drag.g) o.parentNode.insertBefore(drag.g, o.nextElementSibling);
      break;
    }
  }, { passive: false });
  function dragEnd(e) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    if (drag.on) {
      drag.g.classList.remove('ps-drag'); document.body.classList.remove('ps-dragging');
      var order = [].map.call(document.querySelectorAll('#psSide .ps-group:not(.ps-m)'), function (x) { return x.getAttribute('data-group'); });
      try { localStorage.setItem(ORDER_KEY, JSON.stringify(order)); } catch (e3) {}
      dragJust = true; setTimeout(function () { dragJust = false; }, 300);
    }
    drag = null;
  }
  document.addEventListener('pointerup', dragEnd);
  document.addEventListener('pointercancel', dragEnd);
  function refresh() {
    var current = null;
    items.forEach(function (it) { if (!current && isActive(it)) current = it; });
    document.querySelectorAll('#psSide [data-href], #psTabs [data-href]').forEach(function (a) {
      a.classList.toggle('on', !!current && a.getAttribute('data-href') === current.href);
    });
    document.body.classList.toggle('ps-wide', !!(current && current.wide));
    document.getElementById('psTitle').textContent = current ? current.text : 'Portal dokumentów';
    document.getElementById('psBarTitle').textContent = current ? current.text : 'Portal dokumentów';
    document.querySelectorAll('#psBar [data-top]').forEach(function (l) { l.classList.toggle('on', l.getAttribute('data-top') === page); });
    document.body.classList.remove('ps-open');
    applyFold();
  }

  function toggleMenu() { document.body.classList.toggle('ps-open'); }
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t.closest('#psMenu') || t.closest('#psMore')) return toggleMenu();
    if (dragJust) { dragJust = false; if (t.closest('[data-fold]')) return; }
    var fold = t.closest('[data-fold]');
    if (fold) {
      var grp = fold.closest('.ps-group'), st = foldState();
      st[grp.getAttribute('data-group')] = !grp.classList.contains('open');
      grp.dataset.touched = '1';
      try { localStorage.setItem(FOLD_KEY, JSON.stringify(st)); } catch (e2) {}
      return applyFold();
    }
    if (t.closest('#psDim') || t.closest('#psSide a')) return document.body.classList.remove('ps-open');
    if (t.closest('[data-pt-open]')) {
      e.preventDefault();
      var dd = document.getElementById('psDrop'); if (dd) dd.hidden = true;
      document.body.classList.remove('ps-open');
      return window.PortalTheme ? window.PortalTheme.open() : undefined;
    }
    var drop = document.getElementById('psDrop');
    if (t.closest('#psGear')) {
      drop.hidden = !drop.hidden;
      document.getElementById('psGear').setAttribute('aria-expanded', drop.hidden ? 'false' : 'true');
      return;
    }
    if (drop && !drop.hidden && !t.closest('#psDrop')) drop.hidden = true;
    if (t.closest('#psOut') || t.closest('#psOut2')) {
      (t.closest('#psOut') || t.closest('#psOut2')).disabled = true;
      // drafts of forms hold PESEL and passport numbers: they do not stay in the browser after sign-out
      try { Object.keys(localStorage).forEach(function (k) { if (/^tdcg_(autosave_|zlecenie_import$)/.test(k)) localStorage.removeItem(k); }); } catch (e) {}
      try { sessionStorage.removeItem('tdcg_liczniki'); sessionStorage.removeItem('tdcg_klienci'); } catch (e) {}
      return window.sb.auth.signOut().then(function () { location.replace('login.html'); });
    }
    var copy = t.closest('#psCopy');
    if (copy) {
      var lbl = copy.querySelector('[data-copy-text]');
      var done = function () { lbl.textContent = '✓ Skopiowano — wyślij klientowi'; setTimeout(function () { lbl.textContent = 'Kopiuj link do formularza dla klienta'; }, 2200); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(FORM_URL).then(done, function () { prompt('Link do formularza:', FORM_URL); });
      else prompt('Link do formularza:', FORM_URL);
    }
  });
  window.addEventListener('hashchange', refresh);

  // The three counters of the menu. Each is a bare number, remembered for a minute in this tab (sessionStorage) and
  // shown at once on the next page. New submissions and tasks are still asked for on every page (cheap); unread
  // mail — the slow one, the server signs in to the mailboxes — is asked for again only when the number is older
  // than a minute or a page calls PortalShell.refreshMail(). Nothing but the numbers is stored.
  var CNT_KEY = 'tdcg_liczniki', CNT_TTL = 60000;
  var cntWho = (function (e) { var h = 5381; for (var i = 0; i < e.length; i++) h = ((h << 5) + h + e.charCodeAt(i)) | 0; return String(h); })(String(user.email || ''));
  function cntRead() { try { var o = JSON.parse(sessionStorage.getItem(CNT_KEY) || '{}'); return o && o.u === cntWho ? o : { u: cntWho }; } catch (e) { return { u: cntWho }; } }
  function cntGet(k) { var c = cntRead()[k]; return c && Date.now() - c.at < CNT_TTL && Date.now() >= c.at ? c.n : null; }
  function cntSet(k, n) { try { var o = cntRead(); o[k] = { n: n, at: Date.now() }; sessionStorage.setItem(CNT_KEY, JSON.stringify(o)); } catch (e) {} }
  function show(attr, n) { document.querySelectorAll('[' + attr + ']').forEach(function (b) { b.hidden = !n; b.textContent = n; }); }

  // number of new submissions waiting for the HR team
  function loadBadge(cached) {
    if (!acc.has('kadry') || !window.sb || !mozeStrone('zatrudnienie.html')) return;
    var c = cached === true ? cntGet('b') : null;
    if (c !== null) show('data-badge', c);
    window.sb.from('zatrudnienie_zgloszenia').select('id', { count: 'exact', head: true }).eq('status', 'nowe').then(function (r) {
      var n = r && !r.error ? r.count : 0;
      if (r && !r.error) cntSet('b', n);
      show('data-badge', n);
    });
    // documents not back signed yet (status sprawdzone: not sent; wyslane: waiting for the scans or for the HR check): amber
    var s = cached === true ? cntGet('s') : null;
    if (s !== null) show('data-sbadge', s);
    window.sb.from('zatrudnienie_zgloszenia').select('id', { count: 'exact', head: true }).in('status', ['sprawdzone', 'wyslane']).then(function (r) {
      var n = r && !r.error ? r.count : 0;
      if (r && !r.error) cntSet('s', n);
      show('data-sbadge', n);
    });
  }
  // my open tasks
  function loadTasks(cached) {
    if (!window.sb || !user.email || !mozeStrone('zadania.html')) return;
    var c = cached === true ? cntGet('t') : null;
    if (c !== null) show('data-tbadge', c);
    window.sb.from('portal_zadania').select('id', { count: 'exact', head: true }).eq('assignee', String(user.email).toLowerCase()).in('status', ['nowe', 'w_toku']).then(function (r) {
      var n = r && !r.error ? r.count : 0;
      if (r && !r.error) cntSet('t', n);
      show('data-tbadge', n);
    });
  }
  // unread mail in the office mailboxes the user may see (the function keeps a one-minute cache);
  // without the mail (no section, or switched off for the account) the server is never asked and no timer runs
  var mailOn = (acc.has('kadry') || acc.has('onboarding')) && mozeStrone('poczta.html');
  function loadMail(cached) {
    if (!mailOn || !window.sb) return;
    var c = cached === true ? cntGet('p') : null;
    if (c !== null) return show('data-pbadge', c);
    window.sb.auth.getSession().then(function (r) {
      var t = r && r.data && r.data.session && r.data.session.access_token; if (!t) return;
      return fetch('https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/poczta', { method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + t },
        body: JSON.stringify({ action: 'nieprzeczytane' }) }).then(function (x) { return x.json().then(function (o) { return { ok: x.ok, o: o }; }); }).then(function (w) {
          var n = (w.o && w.o.razem) || 0;
          if (w.ok && w.o && typeof w.o.razem === 'number') cntSet('p', n);
          show('data-pbadge', n);
        });
    }).catch(function () {});
  }
  // the first look at the mailboxes waits until the page itself has loaded its data: nothing on the page depends on it
  function firstMail() {
    var first = function () { loadMail(true); };
    var idle = function () { if (window.requestIdleCallback) window.requestIdleCallback(first, { timeout: 2500 }); else setTimeout(first, 600); };
    if (!mailOn) return;
    if (cntGet('p') !== null) first();
    else if (document.readyState === 'complete') idle();
    else window.addEventListener('load', idle, { once: true });
  }
  if (mailOn) setInterval(loadMail, 180000);
  // ---------------- actions menu ("⋯") ----------------
  // A row with several secondary actions shows one "⋯" button instead of a pile of them.
  // Declarative (works whenever the page renders the row): put the buttons/links in
  //   <span class="ps-more" data-ps-more>…buttons…</span>   (data-ps-more="Akcje dokumentu" = the button's label)
  // The shell puts the "⋯" button in front of them and hides them; a menu item clicks the original, so the page's
  // own handlers, data-upr, `disabled` and `hidden` keep working as before. Destructive items (class del/danger or
  // data-ps-danger) go to the bottom, red, after a line; data-ps-label gives an item a text of its own.
  // Without the shell (or before it loads) the buttons simply stay as they were.
  // Imperative: PortalShell.menu(buttonEl, [{ label, onSelect, danger, disabled, title }]) opens a menu at a button
  // the page draws itself (aria-haspopup / aria-expanded are set on it).
  var MORE_ICO = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>';
  var mnu = null, mnuSeq = 0;
  function mnuClose(back) {
    if (!mnu) return;
    var m = mnu; mnu = null;
    if (m.el.parentNode) m.el.parentNode.removeChild(m.el);
    m.btn.setAttribute('aria-expanded', 'false');
    if (back && m.btn.isConnected) m.btn.focus();
  }
  function mnuItems(m) { return Array.prototype.slice.call(m.el.querySelectorAll('.ps-mi')); }
  function mnuFocus(i) {
    var l = mnuItems(mnu); if (!l.length) return;
    l[(i + l.length) % l.length].focus({ preventScroll: true });
  }
  function mnuPlace() {
    var el = mnu.el, r = mnu.btn.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = window.innerHeight;
    var bottom = vh - (vw <= 900 ? 64 : 8), topMin = 8; // the phone's bottom bar covers the last 60px
    el.style.maxHeight = ''; el.style.left = '0px'; el.style.top = '0px';
    var w = el.offsetWidth, h = el.offsetHeight, below = bottom - r.bottom - 4, above = r.top - 4 - topMin;
    var up = h > below && above > below;
    if (h > (up ? above : below)) { el.style.maxHeight = Math.max(120, up ? above : below) + 'px'; h = el.offsetHeight; }
    var left = r.right - w;                     // right edges together: the button sits at the end of a row
    if (left < 8) left = r.left;                // no room on the left: open to the right
    if (left + w > vw - 8) left = vw - 8 - w;
    el.style.left = Math.max(8, left) + 'px';
    el.style.top = Math.max(topMin, up ? r.top - 4 - h : r.bottom + 4) + 'px';
  }
  function mnuOpen(btn, list, last) {
    mnuClose(false);
    list = (list || []).filter(function (x) { return x && x.label; });
    var norm = list.filter(function (x) { return !x.danger; }), dang = list.filter(function (x) { return x.danger; });
    var el = document.createElement('div');
    el.className = 'ps-mnu'; el.id = 'psMnu' + (++mnuSeq);
    el.setAttribute('role', 'menu');
    el.setAttribute('aria-label', btn.getAttribute('aria-label') || 'Więcej akcji');
    norm.concat(dang).forEach(function (x, i) {
      if (i === norm.length && norm.length) { var s = document.createElement('div'); s.className = 'ps-msep'; s.setAttribute('role', 'separator'); el.appendChild(s); }
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'ps-mi' + (x.danger ? ' ps-mi-del' : ''); b.tabIndex = -1;
      b.setAttribute('role', 'menuitem');
      b.textContent = x.label;
      if (x.disabled) b.setAttribute('aria-disabled', 'true');
      if (x.title) b.title = x.title;
      b._psItem = x;
      el.appendChild(b);
    });
    if (!list.length) { var e0 = document.createElement('div'); e0.className = 'ps-mnone'; e0.textContent = 'Brak dostępnych akcji'; el.appendChild(e0); }
    document.body.appendChild(el);
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'true');
    btn.setAttribute('aria-controls', el.id);
    mnu = { el: el, btn: btn };
    mnuPlace();
    mnuFocus(last ? -1 : 0);
    if (!list.length) el.tabIndex = -1, el.focus();
    el.addEventListener('click', function (e) {
      e.stopPropagation();
      var b = e.target.closest('.ps-mi'); if (!b || b.getAttribute('aria-disabled') === 'true') return;
      mnuClose(true);
      if (b._psItem.onSelect) b._psItem.onSelect();
    });
    el.addEventListener('keydown', function (e) {
      // keys pressed in the menu are the menu's: a page's own shortcuts (poczta: e, u, arrows…) never see them
      if (e.key !== 'Tab') e.stopPropagation();
      var l = mnuItems(mnu || { el: el }), i = l.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); mnuFocus(i + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); mnuFocus(i < 0 ? -1 : i - 1); }
      else if (e.key === 'Home' || e.key === 'PageUp') { e.preventDefault(); mnuFocus(0); }
      else if (e.key === 'End' || e.key === 'PageDown') { e.preventDefault(); mnuFocus(-1); }
      else if (e.key === 'Escape') { e.preventDefault(); mnuClose(true); }
      else if (e.key === 'Tab') { mnuClose(true); } // focus goes back to "⋯" and Tab moves on from there
      else if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // type-ahead: the next item starting with that letter
        var k = e.key.toLowerCase();
        for (var j = 1; j <= l.length; j++) { var c = l[(i + j) % l.length]; if (c.textContent.replace(/^[^\p{L}\p{N}]+/u, '').toLowerCase().indexOf(k) === 0) { c.focus({ preventScroll: true }); break; } }
      }
    });
  }
  // what a declarative group offers: its own buttons and links that the page and the permissions left visible
  function moreItems(box) {
    return Array.prototype.filter.call(box.children, function (o) {
      return !o.classList.contains('ps-more-btn') && o.matches('button,a,[role="button"]') && !o.hidden && !o.classList.contains('ps-upr-off') && o.style.display !== 'none';
    }).map(function (o) {
      return {
        label: (o.getAttribute('data-ps-label') || o.textContent || o.getAttribute('aria-label') || o.title || '').replace(/\s+/g, ' ').trim(),
        danger: o.hasAttribute('data-ps-danger') || o.classList.contains('del') || o.classList.contains('danger'),
        disabled: !!o.disabled || o.getAttribute('aria-disabled') === 'true',
        title: o.title && o.title !== o.textContent.trim() ? o.title : '',
        onSelect: function () { o.click(); }
      };
    });
  }
  function moreSync(box) { var b = box.querySelector(':scope>.ps-more-btn'); if (b) b.hidden = !moreItems(box).length; }
  function moreMake(box) {
    if (box._psMore) return;
    box._psMore = true;
    var label = box.getAttribute('data-ps-more') || 'Więcej akcji';
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'ps-more-btn';
    b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false');
    b.setAttribute('aria-label', label); b.title = 'Więcej akcji';
    b.innerHTML = MORE_ICO;
    // the row under the button never gets this click (rows that open on a click stay closed)
    b.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      if (mnu && mnu.btn === b) return mnuClose(true);
      mnuOpen(b, moreItems(box));
    });
    b.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); mnuOpen(b, moreItems(box), e.key === 'ArrowUp'); }
    });
    box.insertBefore(b, box.firstChild);
    box.classList.add('ps-more-on');
    moreSync(box);
    setTimeout(function () { moreSync(box); }, 0); // after the permissions observer has hidden what it hides
  }
  function moreScan(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.matches('[data-ps-more]')) moreMake(root);
    var l = root.querySelectorAll('[data-ps-more]');
    for (var i = 0; i < l.length; i++) moreMake(l[i]);
  }
  try {
    new MutationObserver(function (zmiany) {
      for (var i = 0; i < zmiany.length; i++) for (var j = 0; j < zmiany[i].addedNodes.length; j++) moreScan(zmiany[i].addedNodes[j]);
      if (mnu && !mnu.btn.isConnected) mnuClose(false); // the page drew the row again: its menu goes too
    }).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) { /* no observer: the groups found at mount still work */ }
  document.addEventListener('pointerdown', function (e) { if (mnu && !mnu.el.contains(e.target) && !mnu.btn.contains(e.target)) mnuClose(false); }, true);
  document.addEventListener('scroll', function (e) { if (mnu && !(e.target.nodeType === 1 && mnu.el.contains(e.target))) mnuClose(false); }, true);
  window.addEventListener('resize', function () { mnuClose(false); });
  window.addEventListener('hashchange', function () { mnuClose(false); });

  // ---------------- debt: clients whose service is suspended (module windykacja) ----------------
  // Every page gets a red line at the top of <main> naming the clients that are not served until their debt is paid.
  // A page marks where one client appears with data-blokada="<NIP>": the shell puts the red line "Obsługa wstrzymana
  // do spłaty zadłużenia: X zł (od DD.MM)" at the start of that element (data-blokada-tryb="znacznik": a small red label
  // at its end — for a name in a table row). Also when the page renders it later. PortalBlokady.dla(nip) answers the
  // page's own logic ({ klient, nazwa, kwota, od, tekst } or null); PortalBlokady.gotowe(fn) once the list is in.
  // The list (names, amounts, dates; no invoices) comes from windykacja_blokady() and is kept a minute in this tab.
  // This only shows the block: the functions refuse the stopped actions themselves.
  var BLK_KEY = 'tdcg_blokady', blk = null, blkCzeka = [];
  function blkZl(v) { var n = Math.round(Number(v || 0) * 100), c = String(Math.floor(Math.abs(n) / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); return c.replace(/ /g, '\u00a0') + ',' + ('0' + Math.abs(n) % 100).slice(-2) + '\u00a0zł'; }
  function blkTekst(b) { var d = String(b.od || '').slice(0, 10).split('-'); return 'Obsługa wstrzymana do spłaty zadłużenia' + (b.kwota == null ? '' : ': ' + blkZl(b.kwota)) + (d.length === 3 ? ' (od ' + d[2] + '.' + d[1] + ')' : ''); }
  function blkUstaw(lista) {
    blk = {};
    (lista || []).forEach(function (b) { if (b && /^\d{10}$/.test(String(b.klient))) blk[b.klient] = { klient: b.klient, nazwa: String(b.nazwa || ''), kwota: b.kwota, od: b.od, tekst: blkTekst(b) }; });
    blkPasek(); blkOznacz(document);
    var f = blkCzeka; blkCzeka = []; f.forEach(function (fn) { try { fn(); } catch (e) { /* the page's own callback */ } });
  }
  function blokadyLaduj() {
    if (!window.sb || !window.sb.rpc) return;
    try { var o = JSON.parse(sessionStorage.getItem(BLK_KEY) || 'null'); if (o && o.u === cntWho && Date.now() - o.at < CNT_TTL && Date.now() >= o.at) return blkUstaw(o.l); } catch (e) { /* no storage */ }
    window.sb.rpc('windykacja_blokady').then(function (r) {
      if (!r || r.error) { blkUstaw([]); return; }
      try { sessionStorage.setItem(BLK_KEY, JSON.stringify({ u: cntWho, at: Date.now(), l: r.data || [] })); } catch (e) { /* private mode */ }
      blkUstaw(r.data || []);
    }, function () { blkUstaw([]); });
  }
  function blkPasek() {
    var main = document.querySelector('main'), stary = document.getElementById('psBlokady');
    var l = Object.keys(blk || {}).map(function (k) { return blk[k]; });
    if (!l.length || !main) { if (stary) stary.remove(); return; }
    var el = stary || document.createElement('div');
    el.id = 'psBlokady'; el.className = 'ps-blokada'; el.setAttribute('role', 'status');
    var link = acc.has('onboarding') && mozeStrone('windykacja.html') && page !== 'windykacja.html';
    el.innerHTML = '⛔ Nie obsługujemy do spłaty zadłużenia: ' + l.slice(0, 4).map(function (b) { return esc(b.nazwa) + (b.kwota == null ? '' : ' — ' + esc(blkZl(b.kwota))); }).join(' · ') +
      (l.length > 4 ? ' i ' + (l.length - 4) + ' innych' : '') + (link ? ' · <a href="windykacja.html">szczegóły</a>' : '');
    if (!stary) main.insertBefore(el, main.firstChild);
  }
  function blkElement(el) {
    var nip = String(el.getAttribute('data-blokada') || '').replace(/\D/g, ''), b = blk && blk[nip], znak = el.getAttribute('data-blokada-tryb') === 'znacznik';
    var jest = el.querySelector(':scope>.ps-blokada-pas,:scope>.ps-blokada-znak');
    if (!b) { if (jest) jest.remove(); return; }
    if (jest && jest.getAttribute('data-nip') === nip) return;
    if (jest) jest.remove();
    var x = document.createElement(znak ? 'span' : 'div');
    x.className = znak ? 'ps-blokada-znak' : 'ps-blokada-pas'; x.setAttribute('data-nip', nip); x.setAttribute('role', 'status'); x.textContent = b.tekst;
    if (znak) el.appendChild(x); else el.insertBefore(x, el.firstChild);
  }
  function blkOznacz(root) {
    if (!blk || !root || root.nodeType !== 1 && root !== document) return;
    if (root.matches && root.matches('[data-blokada]')) blkElement(root);
    var l = root.querySelectorAll('[data-blokada]');
    for (var i = 0; i < l.length; i++) blkElement(l[i]);
  }
  try {
    new MutationObserver(function (zmiany) {
      if (!blk) return;
      for (var i = 0; i < zmiany.length; i++) {
        var z = zmiany[i];
        if (z.type === 'attributes') { blkElement(z.target); continue; }
        for (var j = 0; j < z.addedNodes.length; j++) if (z.addedNodes[j].nodeType === 1 && !/ps-blokada/.test(z.addedNodes[j].className || '')) blkOznacz(z.addedNodes[j]);
      }
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-blokada'] });
  } catch (e) { /* no observer: what is on the page when the list arrives is still marked */ }
  window.PortalBlokady = {
    dla: function (nip) { var k = String(nip || '').replace(/\D/g, ''); return blk && blk[k] ? blk[k] : null; },
    gotowe: function (fn) { if (blk) fn(); else blkCzeka.push(fn); },
    odswiez: function () { try { sessionStorage.removeItem(BLK_KEY); } catch (e) { /* no storage */ } blokadyLaduj(); },
  };

  window.PortalShell = { refreshBadge: function () { loadBadge(); }, refreshTasks: function () { loadTasks(); }, refreshMail: function () { loadMail(); },
    menu: function (btn, items) { if (mnu && mnu.btn === btn) return mnuClose(true); mnuOpen(btn, items); }, menuClose: function () { mnuClose(true); } };

  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
})();
