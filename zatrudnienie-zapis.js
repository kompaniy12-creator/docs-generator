/* Rejestr pracowników — saving a change of a worker's data (zatrudnienie_zgloszenia.payload) without overwriting
   what somebody else (another person, the scans' automatic dates) wrote in the meantime.
   Only the fields the person changed are sent, with the values they saw when the record was loaded; the database
   function zatrudnienie_payload_zmien (migration zatrudnienie_payload_zmien.sql) merges them in one statement and
   refuses when one of those fields is different now. The page then asks the person what to keep.
   Used by kontrola.js, akta-skany.js, import.js and umowa-zlecenie.js; node tests: tests/zatrudnienie-zapis.test.cjs. */
(function (root) {
  'use strict';
  var FN = 'zatrudnienie_payload_zmien';
  // empty in a form and empty in the record are the same: missing, null, '' and an unticked box
  function pusty(v) { return v === undefined || v === null || v === '' || v === false; }
  function rowne(a, b) { return (pusty(a) && pusty(b)) || JSON.stringify(a) === JSON.stringify(b); }
  /** What the person changed: `po` holds the values of the edited fields, `przed` the payload as loaded.
   *  -> { zmiany: {key: new}, oczekiwane: {key: as loaded, null when it was empty} } */
  function roznica(przed, po) {
    var zmiany = {}, oczekiwane = {}, p = przed || {};
    Object.keys(po || {}).forEach(function (k) {
      if (rowne(p[k], po[k])) return;
      zmiany[k] = po[k] === undefined ? null : po[k];
      oczekiwane[k] = p[k] === undefined ? null : p[k];
    });
    return { zmiany: zmiany, oczekiwane: oczekiwane };
  }
  function plData(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('.') : v; }
  function pokaz(v) { return pusty(v) ? '(puste)' : v === true ? 'tak' : typeof v === 'object' ? 'zmienione' : String(plData(v)); }
  function blad(tekst, kod, extra) { var e = new Error(tekst); e.kod = kod; if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; }); return e; }
  function odmowa() {
    var U = root.PortalUpr;
    return U && U.ograniczony && U.komunikat ? U.komunikat('kadry.dane.edycja') : 'Zmiana nie została zapisana — brak uprawnienia do zmiany danych pracowników.';
  }
  /** The text shown when fields were changed in the meantime. */
  function opisKonfliktu(konflikt, zmiany, etykiety) {
    return Object.keys(konflikt).map(function (k) {
      return '• ' + ((etykiety && etykiety[k]) || k) + ': teraz w Rejestrze ' + pokaz(konflikt[k]) + ', Twoja zmiana ' + pokaz(zmiany[k]);
    }).join('\n');
  }
  // the old way, only while the database function is not there yet: read, check the loaded values, write the whole
  async function zapiszBezFunkcji(sb, id, zmiany, oczekiwane) {
    var cur = await sb.from('zatrudnienie_zgloszenia').select('payload').eq('id', id).single();
    if (cur.error || !cur.data) return { ok: false, powod: 'brak' };
    var teraz = cur.data.payload || {}, konflikt = {}, k;
    // as the database function: missing and null are the same, anything else must be exactly what was loaded
    for (k in oczekiwane) if (JSON.stringify(teraz[k] == null ? null : teraz[k]) !== JSON.stringify(oczekiwane[k] == null ? null : oczekiwane[k])) konflikt[k] = teraz[k] == null ? null : teraz[k];
    if (Object.keys(konflikt).length) return { ok: false, powod: 'konflikt', konflikt: konflikt };
    var nowy = Object.assign({}, teraz);
    for (k in zmiany) { if (zmiany[k] === null) delete nowy[k]; else nowy[k] = zmiany[k]; }
    var u = await sb.from('zatrudnienie_zgloszenia').update({ payload: nowy }).eq('id', id).select('id');
    if (u.error) throw blad(u.error.message, 'blad');
    return u.data && u.data.length ? { ok: true, id: id, payload: nowy } : { ok: false, powod: 'odmowa' };
  }
  /** One attempt. -> {ok:true, payload} | {ok:false, powod:'konflikt', konflikt} ; 'brak' / 'odmowa' / errors throw. */
  async function zapiszRaz(sb, id, zmiany, oczekiwane) {
    var r = await sb.rpc(FN, { p_id: id, p_zmiany: zmiany, p_oczekiwane: oczekiwane || {} });
    var w = r.data;
    if (r.error) {
      // PGRST202 / 42883: the function is not in the database yet (the migration waits)
      if (r.error.code === 'PGRST202' || r.error.code === '42883') w = await zapiszBezFunkcji(sb, id, zmiany, oczekiwane || {});
      else throw blad('Nie udało się zapisać: ' + r.error.message, 'blad');
    }
    if (!w) throw blad('Nie udało się zapisać — spróbuj ponownie.', 'blad');
    if (w.ok) return w;
    if (w.powod === 'brak') throw blad('Nie znaleziono tego pracownika w Rejestrze — odśwież stronę.', 'brak');
    if (w.powod === 'odmowa') throw blad(odmowa(), 'odmowa');
    return w;
  }
  /** Saves `zmiany` (with the loaded values `oczekiwane`).
   *  opcje.etykiety: field -> Polish label; opcje.pytaj(text) -> true = write mine over the current value
   *  (default: window.confirm); opcje.pomijaj: true = a field changed in the meantime is simply left as it is now
   *  (import fills only empty fields). A field someone set meanwhile to the very value being saved is no conflict.
   *  -> { ok: true, payload, pominiete: [keys left as they were] }; refusal -> Error with kod 'konflikt', .payload unknown */
  async function zapisz(sb, id, zmiany, oczekiwane, opcje) {
    opcje = opcje || {};
    var z = Object.assign({}, zmiany), o = Object.assign({}, oczekiwane || {}), pominiete = [];
    for (var proba = 0; proba < 3; proba++) {
      if (!Object.keys(z).length) return { ok: true, payload: null, pominiete: pominiete };
      var w = await zapiszRaz(sb, id, z, o);
      if (w.ok) return { ok: true, payload: w.payload, pominiete: pominiete };
      var konf = w.konflikt || {}, inne = {};
      Object.keys(konf).forEach(function (k) {
        if (rowne(konf[k], z[k])) { delete z[k]; delete o[k]; } // already what we wanted
        else inne[k] = konf[k];
      });
      if (!Object.keys(inne).length) continue;
      if (opcje.pomijaj) { Object.keys(inne).forEach(function (k) { delete z[k]; delete o[k]; pominiete.push(k); }); continue; }
      var pytaj = opcje.pytaj || function (t) { return root.confirm ? root.confirm(t) : false; };
      var tekst = 'W międzyczasie ktoś zmienił te dane pracownika:\n' + opisKonfliktu(inne, z, opcje.etykiety) +
        '\n\nOK — zapisz moje zmiany zamiast obecnych.\nAnuluj — zostaw to, co jest teraz w Rejestrze (dane zostaną odświeżone).';
      if (!pytaj(tekst)) throw blad('Nie zapisano — w międzyczasie ktoś zmienił te dane. Zostawiono obecne wartości; dane odświeżono.', 'konflikt', { konflikt: inne });
      Object.keys(inne).forEach(function (k) { o[k] = inne[k]; }); // the person saw the current value and chose theirs
    }
    throw blad('Dane tego pracownika zmieniają się właśnie w innym miejscu — odśwież stronę i spróbuj ponownie.', 'konflikt');
  }
  var api = { roznica: roznica, zapisz: zapisz, opisKonfliktu: opisKonfliktu, rowne: rowne, FN: FN };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ZatrudnienieZapis = api;
})(typeof window !== 'undefined' ? window : globalThis);
