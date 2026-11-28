/* klienci-cache.js — the answer of the klienci-list edge function, kept for a minute in this tab.
   rejestr, import, ksiegowosc, akta and dokumenty all ask for the same client list when they open; going from one
   to the next within a minute now reuses the answer instead of calling the server again.
   - Kept in sessionStorage (this tab only, gone when it closes), under the id of the signed-in person, so another
     account signing in in the same tab never sees it; only a successful answer with a client list is kept.
   - Pages that change clients (klienci.js, telegram-grupa.js) call KlienciCache.wyczysc() after a change, and the
     sign-out buttons remove it (auth-guard.js, portal-shell.js), so the next page asks the server again.
   - KlienciCache.fetch(url, init) answers like fetch(): { ok, status, json() }. Each json() gives a fresh copy.
     Without sessionStorage (private mode, blocked storage) it is a plain fetch. */
(function () {
  'use strict';
  if (window.KlienciCache) return;
  var KEY = 'tdcg_klienci', TTL = 60000;

  function wyczysc() { try { sessionStorage.removeItem(KEY); } catch (e) {} }
  function czytaj(uid) {
    try {
      var o = JSON.parse(sessionStorage.getItem(KEY) || 'null');
      var wiek = o ? Date.now() - o.at : -1;
      if (o && o.uid === uid && typeof o.text === 'string' && wiek >= 0 && wiek < TTL) return o.text;
    } catch (e) {}
    return null;
  }
  function zapisz(uid, text) { try { sessionStorage.setItem(KEY, JSON.stringify({ uid: uid, at: Date.now(), text: text })); } catch (e) {} }
  function odpowiedz(status, text) {
    return { ok: status >= 200 && status < 300, status: status, json: function () { return new Promise(function (ok) { ok(JSON.parse(text)); }); } };
  }
  function kto() {
    try {
      return window.sb.auth.getSession().then(function (s) {
        var u = s && s.data && s.data.session && s.data.session.user;
        return u && u.id ? String(u.id) : '';
      }, function () { return ''; });
    } catch (e) { return Promise.resolve(''); }
  }

  // opts.odswiez: true = ask the server even when a fresh copy is kept
  function pobierz(url, init, opts) {
    return kto().then(function (uid) {
      var hit = uid && !(opts && opts.odswiez) ? czytaj(uid) : null;
      if (hit !== null) return odpowiedz(200, hit);
      return window.fetch(url, init).then(function (res) {
        if (!res.ok || !uid) return res;
        return res.text().then(function (text) {
          var lista = false;
          try { lista = Array.isArray(JSON.parse(text).clients); } catch (e) {}
          if (lista) zapisz(uid, text);
          return odpowiedz(res.status, text);
        });
      });
    });
  }

  window.KlienciCache = { fetch: pobierz, wyczysc: wyczysc, KEY: KEY };
})();
