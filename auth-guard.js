/* Auth guard for protected portal pages.
   Include AFTER supabase-config.js, as early as possible in <head>.
   Hides the page until a valid session is confirmed; otherwise redirects to login.
   SHELL_V (below) is the version of portal-theme.js, portal-shell.js and uprawnienia.js as this file loads them
   (?v=SHELL_V): BUMP IT whenever one of those three files changes. Browsers keep a copy for GitHub Pages' cache time
   (10 minutes) and then only revalidate it; a new number makes every page fetch the new copy at once. */
(function () {
  // Hide content immediately to avoid a flash of the protected page.
  var rootEl = document.documentElement;
  rootEl.style.visibility = 'hidden';

  function reveal() {
    rootEl.style.visibility = '';
  }
  // The page's own logo (main > .brand; index.html's sidebar) is hidden by the shell anyway: hidden here from the start
  // as well, so the browser does not download it (those <img> are loading="lazy"). Shown again only when the shell
  // could not be loaded (show(true) below).
  var logoCss = null;
  try {
    logoCss = document.createElement('style');
    logoCss.textContent = 'main>.brand,.layout>.sidebar>.sidebar-brand{display:none}';
    document.head.appendChild(logoCss);
  } catch (e) { logoCss = null; }

  // Speed only, no effect on access: open the connection to the backend and fetch the two shell scripts while the
  // session is being checked. They are still EXECUTED only after the check below, in the same order as before.
  var SHELL_V = '12';
  // An account with switched-off functions (the session saved in this browser says so) also needs the catalogue
  // (uprawnienia.js) before its page may open: fetched now as well instead of after the check.
  try {
    var wstepne = [['preconnect', 'https://dpfxwkxpzqqjtmgqwozw.supabase.co', ''], ['preload', 'portal-theme.js?v=' + SHELL_V, 'script'], ['preload', 'portal-shell.js?v=' + SHELL_V, 'script']];
    try { var zs = window.sb && zapisanaSesja(); if (zs && isRestricted(zs.user)) wstepne.push(['preload', 'uprawnienia.js?v=' + SHELL_V, 'script']); } catch (e) {}
    wstepne.forEach(function (x) {
      var l = document.createElement('link');
      l.rel = x[0]; l.href = x[1];
      if (x[2]) l.as = x[2]; else l.crossOrigin = 'anonymous';
      document.head.appendChild(l);
    });
  } catch (e) {}

  // ---------------- the backend does not answer ----------------
  // Supabase can stop answering (a hung database once kept every page loading for hours). Then the portal shows a
  // calm notice instead of an endless spinner, never signs anybody out and checks again by itself every 30 s.
  // Signals: a request to the backend that fails at the network level, answers 5xx or hangs for 10 s. A signal only
  // makes the guard ASK (sprawdz): GoTrue's /auth/v1/health and one read-only call into the database
  // (rpc portal_moze — granted to anon, it only returns false), 10 s each; the notice appears when that fails too.
  // When the check passes again the page reloads (if nothing was typed on it) or offers a button to do it.
  // PortalSerwer.awaria() / .sprawdz() and the event 'portal:serwer' ({ ok }) are there for pages that want them.
  var SB_BASE = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co', nativeFetch = window.fetch;
  var srv = { awaria: false, odStartu: false, sonda: null, ost: 0, timer: null, wpisano: false, el: null };
  var POWROT_KEY = 'tdcg_awaria_powrot';
  try { document.addEventListener('input', function () { srv.wpisano = true; }, true); } catch (e) {}
  function ping(url) {
    return new Promise(function (done) {
      var ac = window.AbortController ? new AbortController() : null;
      var t = setTimeout(function () { if (ac) ac.abort(); done(false); }, 25000);
      var key = '';
      try { key = (window.sb && window.sb.supabaseKey) || ''; } catch (e) {}
      nativeFetch.call(window, url, { headers: { apikey: key }, cache: 'no-store', signal: ac ? ac.signal : undefined })
        .then(function (r) { clearTimeout(t); done(r.status < 500); }, function () { clearTimeout(t); done(false); });
    });
  }
  // a slow server is not a dead one (on small compute a call can take 5-15 s): each probe waits 25 s, and before the
  // notice appears a failed probe is repeated once 8 s later
  function proba() { return Promise.all([ping(SB_BASE + '/auth/v1/health'), ping(SB_BASE + '/rest/v1/rpc/portal_moze?k=ping')]).then(function (r) { return r[0] && r[1]; }); }
  function sprawdz() {
    if (srv.sonda) return srv.sonda;
    srv.ost = Date.now();
    if (srv.el) srv.el.classList.add('ps-sv-czeka');
    srv.sonda = proba().then(function (ok) {
      if (ok || srv.awaria) return ok;
      return new Promise(function (d) { setTimeout(d, 8000); }).then(proba);
    }).then(function (ok) {
      srv.sonda = null;
      if (srv.el) srv.el.classList.remove('ps-sv-czeka');
      if (!ok) awariaPokaz(); else if (srv.awaria) awariaKoniec();
      return ok;
    });
    return srv.sonda;
  }
  // a signal from a request: ask, at most once every 20 s while all is well
  function sygnal() { if (srv.awaria || srv.sonda || Date.now() - srv.ost < 60000) return; sprawdz(); }
  function zdarzenie(ok) { try { document.dispatchEvent(new CustomEvent('portal:serwer', { detail: { ok: ok } })); } catch (e) {} }
  function awariaPokaz() {
    var nowa = !srv.awaria;
    srv.awaria = true;
    rysuj('awaria');
    if (!srv.timer) srv.timer = setInterval(sprawdz, 30000);
    if (nowa) zdarzenie(false);
  }
  function awariaKoniec() {
    srv.awaria = false;
    clearInterval(srv.timer); srv.timer = null;
    zdarzenie(true);
    // the page opened during the outage (no data on it) or nothing was typed on it: load it again. A reload that
    // happened less than 2 minutes ago and ran into the outage again is not repeated by itself (no reload loop).
    var niedawno = false;
    try { niedawno = Date.now() - Number(sessionStorage.getItem(POWROT_KEY) || 0) < 120000; } catch (e) {}
    if ((srv.odStartu || !srv.wpisano) && !niedawno) {
      try { sessionStorage.setItem(POWROT_KEY, String(Date.now())); } catch (e) {}
      location.reload();
      return;
    }
    rysuj('wrocil');
  }
  // the late answer about the session came after all: the page's requests waited for it and go on by themselves
  function awariaCicho() {
    srv.odStartu = false;
    if (!srv.awaria) return;
    srv.awaria = false;
    clearInterval(srv.timer); srv.timer = null;
    if (srv.el) srv.el.hidden = true;
    zdarzenie(true);
  }
  window.PortalSerwer = { awaria: function () { return srv.awaria; }, sprawdz: sprawdz };
  try { window.addEventListener('online', function () { if (srv.awaria) sprawdz(); }); } catch (e) {}

  // the notice: frosted card at the bottom, light on light themes, dark glass on dark ones (html.pt-dark)
  var SV_CSS = [
    '#psSerwer{position:fixed;z-index:10000;left:50%;bottom:20px;transform:translateX(-50%);width:min(600px,calc(100vw - 32px));box-sizing:border-box;display:flex;gap:14px;align-items:flex-start;padding:14px 16px;border-radius:16px;',
    'background:rgba(255,255,255,.9);backdrop-filter:blur(20px) saturate(1.1);-webkit-backdrop-filter:blur(20px) saturate(1.1);border:1px solid rgba(15,23,42,.08);box-shadow:0 14px 40px rgba(15,23,42,.18);',
    'color:#1f2937;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;text-align:left}',
    '#psSerwer[hidden]{display:none}',
    '#psSerwer *{text-shadow:none!important;box-sizing:border-box}',
    '#psSerwer .ps-sv-ico{flex:none;width:38px;height:38px;border-radius:11px;display:flex;align-items:center;justify-content:center;background:var(--pt-tint,#eef2f9);color:var(--pt-accent,#1B3F7F)}',
    '#psSerwer .ps-sv-ico svg{width:21px;height:21px}',
    '#psSerwer .ps-sv-txt{flex:1;min-width:0}',
    '#psSerwer strong{display:block;font-weight:650;font-size:14.5px;margin:0 0 2px;color:inherit}',
    '#psSerwer p{margin:0;color:#4b5563}',
    '#psSerwer .ps-sv-act{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:10px}',
    '#psSerwer button{border:0;border-radius:999px;padding:7px 15px;font:600 13px/1.3 inherit;font-family:inherit;background:var(--pt-accent,#1B3F7F);color:#fff;cursor:pointer}',
    '#psSerwer button:disabled{opacity:.6;cursor:default}',
    '#psSerwer button.ps-sv-zamknij{background:transparent;color:#4b5563;padding:7px 6px}',
    '#psSerwer button[hidden]{display:none}',
    '#psSerwer button:focus-visible{outline:2px solid var(--pt-accent,#1B3F7F);outline-offset:2px}',
    '#psSerwer .ps-sv-st{font-size:12.5px;color:#6b7280}',
    '#psSerwer.ps-sv-ok .ps-sv-ico{background:#dcfce7;color:#15803d}',
    'html.pt-dark #psSerwer{background:rgba(17,22,38,.84);border-color:rgba(255,255,255,.16);color:#fff;box-shadow:0 18px 44px rgba(0,0,0,.45)}',
    'html.pt-dark #psSerwer p{color:rgba(255,255,255,.84)}',
    'html.pt-dark #psSerwer .ps-sv-st{color:rgba(255,255,255,.66)}',
    'html.pt-dark #psSerwer .ps-sv-ico{background:rgba(255,255,255,.12);color:#fff}',
    'html.pt-dark #psSerwer.ps-sv-ok .ps-sv-ico{background:rgba(134,239,172,.18);color:#86efac}',
    'html.pt-dark #psSerwer button{background:#fff;color:#111827}',
    'html.pt-dark #psSerwer button.ps-sv-zamknij{background:transparent;color:rgba(255,255,255,.84)}',
    'html.pt-dark #psSerwer button:focus-visible{outline-color:#fff}',
    // narrow windows: full width above the theme button (#ptFab, bottom right)
    '@media (max-width:760px){#psSerwer{left:16px;right:16px;width:auto;transform:none;bottom:74px}}',
    '@media print{#psSerwer{display:none}}',
  ].join('');
  var SV_IKONA = {
    awaria: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 18.5h9.2a4.3 4.3 0 0 0 .9-8.5 6 6 0 0 0-10.4-2"/><path d="M5.3 9.6A4.5 4.5 0 0 0 7.5 18.5"/><path d="M3 3l18 18"/></svg>',
    wrocil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18.5h10a4.3 4.3 0 0 0 .7-8.5 6 6 0 0 0-11.6 1.6A3.5 3.5 0 0 0 7 18.5z"/><path d="M9.5 13.8l1.8 1.8 3.4-3.6"/></svg>',
  };
  function rysuj(stan) {
    function build() {
      if (!srv.el) {
        var st = document.createElement('style');
        st.id = 'psSerwerCss'; st.textContent = SV_CSS;
        document.head.appendChild(st);
        var el = document.createElement('div');
        el.id = 'psSerwer'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
        el.innerHTML = '<div class="ps-sv-ico"></div><div class="ps-sv-txt"><strong></strong><p></p><div class="ps-sv-act"><button type="button"></button><button type="button" class="ps-sv-zamknij">Zamknij</button><span class="ps-sv-st"></span></div></div>';
        el.querySelector('.ps-sv-zamknij').addEventListener('click', function () { el.hidden = true; });
        el.querySelector('button').addEventListener('click', function () {
          if (el.getAttribute('data-stan') === 'wrocil') { location.reload(); return; }
          var b = this;
          b.disabled = true; b.textContent = 'Sprawdzam…';
          sprawdz().then(function (ok) { if (!ok && el.getAttribute('data-stan') === 'awaria') { b.disabled = false; b.textContent = 'Spróbuj ponownie'; el.querySelector('.ps-sv-st').textContent = 'Nadal brak odpowiedzi — sprawdzamy co 30 s.'; } });
        });
        document.body.appendChild(el);
        srv.el = el;
      }
      var e = srv.el, offline = stan === 'awaria' && navigator.onLine === false;
      e.hidden = false;
      e.setAttribute('data-stan', stan);
      e.classList.toggle('ps-sv-ok', stan === 'wrocil');
      e.querySelector('.ps-sv-zamknij').hidden = stan !== 'wrocil';
      e.querySelector('.ps-sv-ico').innerHTML = SV_IKONA[stan];
      e.querySelector('strong').textContent = stan === 'wrocil' ? 'Serwer portalu znów odpowiada'
        : offline ? 'Brak połączenia z internetem' : 'Serwer portalu chwilowo nie odpowiada';
      e.querySelector('p').textContent = stan === 'wrocil' ? 'Zapisz to, co wpisujesz, i odśwież stronę, aby zobaczyć aktualne dane.'
        : offline ? 'Sprawdź połączenie tego komputera. Dane w portalu są bezpieczne — sprawdzamy automatycznie.'
        : 'Dane są bezpieczne — spróbuj ponownie za kilka minut. Sprawdzamy automatycznie.';
      var b = e.querySelector('button');
      if (!srv.sonda) { b.disabled = false; b.textContent = stan === 'wrocil' ? 'Odśwież stronę' : 'Spróbuj ponownie'; }
      e.querySelector('.ps-sv-st').textContent = stan === 'wrocil' ? '' : 'Ostatnia próba: ' + new Date(srv.ost || Date.now()).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
    }
    if (document.body) build(); else document.addEventListener('DOMContentLoaded', build);
  }

  // Routing hint: the portal's edge functions run in the region of the database (eu-west-1) instead of the one
  // nearest to the browser, so each of their own calls to the database and the auth server is a short hop
  // (measured: ~85 ms less per call). Same URL, same headers, same body. The same wrapper watches requests to the
  // backend for the outage signals above, and gives auth calls (session refresh) a 15 s limit: without one a hung
  // server kept getSession() — and so the whole page — waiting for ever. supabase-js counts an aborted call as
  // "retryable" and keeps the session (it signs out only on a real refusal such as an invalid refresh token).
  try {
    var FN_BASE = SB_BASE + '/functions/v1/', AUTH_BASE = SB_BASE + '/auth/v1/';
    if (nativeFetch && !nativeFetch.tdRegion) {
      var portalFetch = function (input, init) {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.indexOf(SB_BASE) !== 0) return nativeFetch.call(window, input, init);
        if (typeof input === 'string' && input.indexOf(FN_BASE) === 0 && input.indexOf('forceFunctionRegion=') === -1) {
          input += (input.indexOf('?') === -1 ? '?' : '&') + 'forceFunctionRegion=eu-west-1';
        }
        var limit = null, nasz = false;
        if (url.indexOf(AUTH_BASE) === 0 && window.AbortController && !(init && init.signal)) {
          var ac = new AbortController();
          init = Object.assign({}, init || {}, { signal: ac.signal });
          limit = setTimeout(function () { nasz = true; ac.abort(); }, 30000);
        }
        var wisi = setTimeout(sygnal, 25000);
        var p = nativeFetch.call(window, input, init);
        p.then(function (r) { clearTimeout(wisi); clearTimeout(limit); if (r.status >= 500) sygnal(); },
          function (e) { clearTimeout(wisi); clearTimeout(limit); if (nasz || !(e && e.name === 'AbortError')) sygnal(); });
        return p;
      };
      portalFetch.tdRegion = true;
      window.fetch = portalFetch;
    }
  } catch (e) {}

  function gotoLogin(extra) {
    var here = location.pathname.split('/').pop() || 'index.html';
    var ret = encodeURIComponent(here + location.search);
    location.replace('login.html?return=' + ret + (extra ? '&' + extra : ''));
  }

  // The auth project is shared with other apps, so authentication alone is not
  // enough — a user must be explicitly granted portal access via app_metadata.portal
  // (set server-side with the service_role key; cannot be forged from the browser).
  function hasPortalAccess(user) {
    return !!(user && user.app_metadata && user.app_metadata.portal === true);
  }

  // Sections: a user may be limited to some of them via app_metadata.portal_sections
  // (no list = all; admins = all). Data is protected by RLS on the server — this
  // only keeps people out of pages whose data they could not load anyway.
  var PAGE_SECTION = {
    'rejestracja.html': 'rejestracja',
    'wynagrodzenie.html': 'biezaca', 'e-urzad.html': 'biezaca', 'pelnomocnictwo.html': 'biezaca',
    'zalacznik-pobyt.html': 'legalizacja', 'nip-8.html': 'biezaca',
    'umowa-zlecenie.html': 'kadry', 'rejestr.html': 'kadry', 'zatrudnienie.html': 'kadry', 'import.html': 'kadry', 'kontrola.html': 'kadry', 'uzupelnij.html': 'kadry', 'rozliczenia-kadr.html': 'kadry', 'wiedza.html': 'kadry', 'akta.html': 'kadry', 'dokumenty.html': 'kadry', 'podpisy.html': 'kadry',
    'onboarding.html': 'onboarding', 'ksiegowosc.html': 'onboarding', 'terminy-ksiegowe.html': 'onboarding', 'narzedzia-ksiegowe.html': 'onboarding', 'windykacja.html': 'onboarding',
    // a list = any of these sections is enough; '@admin' = administrators only
    'sms.html': ['kadry', 'onboarding'], 'rozsylka.html': ['kadry', 'onboarding'], 'poczta.html': ['kadry', 'onboarding'], 'zgloszenia-klientow.html': ['kadry', 'onboarding'], 'maile.html': ['kadry', 'onboarding'],
    'pulpit.html': '@admin', 'umowy.html': '@admin', 'zespol.html': '@admin', 'dostep.html': '@admin',
  };
  function hasSection(user, section) {
    var m = (user && user.app_metadata) || {};
    if (section === '@admin') return m.portal_admin === true;
    if (Array.isArray(section)) return section.some(function (x) { return hasSection(user, x); });
    if (m.portal_admin === true || !Array.isArray(m.portal_sections)) return true;
    return m.portal_sections.indexOf(section) !== -1;
  }

  // Uprawnienia szczegółowe: an administrator can also switch single pages and functions off for a person
  // (app_metadata.portal_wylaczone, a deny list of catalogue keys — see uprawnienia.js). Accounts without that
  // claim, and administrators, are not restricted and go through exactly as before: the catalogue is not even
  // fetched for them. For a restricted account the catalogue decides which pages open; if it cannot be loaded
  // nothing but the start page opens (fail closed). The real barrier is the server (edge functions).
  function isRestricted(user) {
    var m = (user && user.app_metadata) || {};
    return m.portal_admin !== true && m.portal_wylaczone !== undefined && m.portal_wylaczone !== null;
  }
  function loadCatalogue(cb) {
    if (window.Uprawnienia) { cb(window.Uprawnienia); return; }
    var done = false, fin = function () { if (done) return; done = true; cb(window.Uprawnienia || null); };
    var c = document.createElement('script');
    c.src = 'uprawnienia.js?v=' + SHELL_V;
    c.onload = fin; c.onerror = fin;
    setTimeout(fin, 8000);
    document.head.appendChild(c);
  }

  if (!window.sb) {
    // Config failed to load — fail closed.
    gotoLogin();
    return;
  }

  // The session saved in this browser (supabase-js keeps it in localStorage). During an outage getSession() cannot
  // refresh an expired token and answers "no session" with a retryable error, while the saved session stays: that
  // is "the server does not answer", not "signed out", and must not send anybody to the login page.
  function zapisanaSesja() {
    try {
      var k = (window.sb.auth && window.sb.auth.storageKey) || 'sb-dpfxwkxpzqqjtmgqwozw-auth-token';
      var s = JSON.parse(localStorage.getItem(k) || 'null');
      if (s && !s.user) { var u = JSON.parse(localStorage.getItem(k + '-user') || 'null'); if (u && u.user) s.user = u.user; }
      return s && s.access_token && s.refresh_token && s.user ? s : null;
    } catch (e) { return null; }
  }

  // Startup: the answer about the session is awaited at most 10 s. Without it — or with an error while the saved
  // session is still there — the page opens on the saved session (the checks below read its app_metadata exactly
  // as they would read a fresh one; the server still checks every request) with the outage notice. If the answer
  // comes later after all, the notice goes away and the page's waiting requests simply continue.
  var wszedl = false, rozstrzygniete = false;
  function bezSerwera() {
    var z = zapisanaSesja();
    if (!z) { gotoLogin(); return; }
    srv.odStartu = true;
    awariaPokaz();
    if (!wszedl) dalej(z, true);
  }
  // A page prerendered by the menu's speculation rules (portal-shell.js) runs this before it is shown; the browser
  // holds some of its work (the session lock) until the user actually opens it, so the 20 s count starts then.
  var czekaj = null;
  function liczCzas() { czekaj = setTimeout(function () { if (!rozstrzygniete && !wszedl) bezSerwera(); }, 20000); }
  if (document.prerendering) document.addEventListener('prerenderingchange', liczCzas, { once: true }); else liczCzas();
  // … and a prerendered page opened more than 30 s after it was built is loaded again: no old list on the screen
  if (document.prerendering) document.addEventListener('prerenderingchange', function () {
    var n = null;
    try { n = performance.getEntriesByType('navigation')[0]; } catch (e) {}
    if (n && n.activationStart > 30000) { rootEl.style.visibility = 'hidden'; location.reload(); }
  }, { once: true });

  window.sb.auth.getSession().then(function (res) {
    rozstrzygniete = true; clearTimeout(czekaj);
    var session = res && res.data ? res.data.session : null;
    if (session) {
      if (wszedl) { awariaCicho(); return; }
      dalej(session, false);
      return;
    }
    if (res && res.error && zapisanaSesja()) { bezSerwera(); return; }
    gotoLogin();
  }).catch(function () {
    rozstrzygniete = true; clearTimeout(czekaj);
    if (zapisanaSesja()) bezSerwera(); else gotoLogin();
  });

  function dalej(session, offline) {
    wszedl = true;
    if (!hasPortalAccess(session.user)) {
      // without the server the saved session is only left behind; signing out needs the server anyway
      if (offline) { gotoLogin('denied=1'); return; }
      // Authenticated but not authorized for this portal — drop the session.
      window.sb.auth.signOut().then(function () { gotoLogin('denied=1'); });
      return;
    }
    var page = location.pathname.split('/').pop() || 'index.html';
    if (PAGE_SECTION[page] && !hasSection(session.user, PAGE_SECTION[page])) {
      location.replace('index.html?brak=1');
      return;
    }
    if (!isRestricted(session.user)) { enter(session, false, null); return; }
    loadCatalogue(function (U) {
      // the start page is never denied; every other page needs its key (and, without the catalogue, stays closed)
      var wolno = false;
      try { wolno = page === 'index.html' || !!(U && U.mozeStrone(session.user.app_metadata, page + location.search)); } catch (e) { U = null; wolno = page === 'index.html'; }
      if (!wolno) { location.replace('index.html?brak=1'); return; }
      try { enter(session, true, U); } catch (e) { gotoLogin(); }
    });
  }

  function enter(session, restricted, U) {
    var meta = (session.user && session.user.app_metadata) || {};
    window.PortalAccess = {
      has: function (s) { return hasSection(session.user, s); },
      // moze(key): is this function switched on for the account; mozeStrone(href): may the account open the page
      // (its sections included). An unrestricted account gets true for both — pages keep their own section checks.
      ograniczony: restricted,
      blad: restricted && !U, // the catalogue could not be loaded: everything stays hidden
      moze: function (k) { return !restricted || !!(U && U.mozna(meta, k)); },
      mozeStrone: function (href) { return !restricted || !!(U && U.mozeStrone(meta, href)); },
      // the first page of the menu the account may open ('' = none, or not restricted)
      pierwsza: function () { return restricted && U ? U.pierwszaStrona(meta) : ''; },
      // the name of a function as the administrator sees it ("Kadry › Akta osobowe › Usuwanie dokumentów z akt") —
      // for the message a page shows next to a switched-off function (portal-shell.js: PortalUpr)
      nazwa: function (k) { try { return U ? U.etykieta(k) : ''; } catch (e) { return ''; } },
    };
    window.PortalUser = {
      email: session.user && session.user.email,
      admin: !!(session.user && session.user.app_metadata && session.user.app_metadata.portal_admin === true),
    };
    document.dispatchEvent(new CustomEvent('portal:access'));
    // Navigation shell (sidebar / mobile menu). The page is revealed once it is in
    // place, so the layout does not jump; without it, fall back to the logout pill.
    var shown = false;
    var show = function (fallback) {
      if (shown) return;
      shown = true;
      if (fallback) {
        injectLogoutBar(window.PortalUser.email);
        try { if (logoCss && logoCss.parentNode) logoCss.parentNode.removeChild(logoCss); } catch (e) {}
      }
      reveal();
    };
    var shell = document.createElement('script');
    shell.src = 'portal-shell.js?v=' + SHELL_V;
    shell.onload = function () { show(false); };
    shell.onerror = function () { show(true); };
    // the look (theme, background, accent) first, so the shell appears already themed. Both are fetched side by
    // side; async = false keeps them running in this order (the theme, then the shell), and a theme that fails to
    // load does not hold the shell back.
    var theme = document.createElement('script');
    theme.src = 'portal-theme.js?v=' + SHELL_V;
    theme.async = false;
    shell.async = false;
    document.head.appendChild(theme);
    document.head.appendChild(shell);
    setTimeout(function () { show(!document.getElementById('psSide')); }, 2500);
  }

  // Redirect to login if the user signs out in another tab. A missing session while the saved one is still in
  // storage is an outage (supabase-js reports INITIAL_SESSION null when it cannot refresh), not a sign-out.
  window.sb.auth.onAuthStateChange(function (event, session) {
    if (session || (event !== 'SIGNED_OUT' && zapisanaSesja())) return;
    try { sessionStorage.removeItem('tdcg_klienci'); } catch (e) {}
    gotoLogin();
  });

  function injectLogoutBar(email) {
    function build() {
      if (document.getElementById('authBar')) return;
      var bar = document.createElement('div');
      bar.id = 'authBar';
      bar.style.cssText =
        'position:fixed;top:10px;right:12px;z-index:9999;display:flex;align-items:center;' +
        'gap:10px;padding:6px 10px 6px 12px;background:#fff;border:1px solid #e5e9ef;' +
        'border-radius:999px;box-shadow:0 2px 10px rgba(27,63,127,.10);' +
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;' +
        'font-size:12.5px;color:#555;';
      var who = document.createElement('span');
      who.textContent = email || 'zalogowano';
      who.style.cssText = 'max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Wyloguj';
      btn.style.cssText =
        'border:none;cursor:pointer;font:inherit;font-weight:600;font-size:12.5px;' +
        'color:#fff;background:#1B3F7F;padding:6px 12px;border-radius:999px;';
      btn.addEventListener('click', function () {
        btn.disabled = true; btn.textContent = '...';
        try { Object.keys(localStorage).forEach(function (k) { if (/^tdcg_(autosave_|zlecenie_import$)/.test(k)) localStorage.removeItem(k); }); } catch (e) {}
        try { sessionStorage.removeItem('tdcg_liczniki'); sessionStorage.removeItem('tdcg_klienci'); } catch (e) {}
        window.sb.auth.signOut().then(function () { location.replace('login.html'); });
      });
      bar.appendChild(who);
      bar.appendChild(btn);
      document.body.appendChild(bar);
    }
    if (document.body) build();
    else document.addEventListener('DOMContentLoaded', build);
  }
})();
