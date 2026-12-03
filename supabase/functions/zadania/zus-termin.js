/* The deadline for registering a new worker with ZUS, and whether a client sending the worker form now must be warned.
   Pure logic on top of ksieg-terminy.js (its public-holiday calendar); works in the browser (window.ZusTermin) and in node.
   Rules (read in ELI by the owner, 2026-12-03):
   - art. 36 ust. 4 ustawy o systemie ubezpieczeń społecznych (Dz.U. 2026 poz. 1474): the registration is made within
     7 days of the day the insurance obligation arises — for umowa o pracę and umowa zlecenie taken as the start date (u_od);
   - art. 111 § 2 KC (Dz.U. 2026 poz. 795): the day of the event is not counted, so the deadline is u_od + 7 days;
   - art. 115 KC: a deadline ending on a statutory day off or a Saturday ends on the next day that is neither.
   Used by formularz-pracownika.js (the warning and the client's acknowledgment) and zatrudnienie-karta.js (the card).
   Node tests: tests/zus-termin.test.cjs. */
(function (root) {
  'use strict';

  // ---- the office's working time, used for the "short deadline" warning (the owner may change these) ----
  var BIURO_OD = 9;        // office opens, hour (Warsaw time)
  var BIURO_DO = 17;       // office closes, hour (Warsaw time)
  var MIN_GODZIN = 8;      // fewer office hours than this left before the deadline ends = "krótki termin"
  var DNI = 7;             // art. 36 ust. 4 u.s.u.s.
  var STREFA = 'Europe/Warsaw';
  var MAIL = 'kadry@td-group.pl';

  var KT = root.KsiegTerminy || (typeof require === 'function' ? require('./ksieg-terminy.js') : null);

  function isDate(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')) && plus(v, 0) === v; } // no 30.02
  function plus(s, n) { var d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function pl(s) { return s.split('-').reverse().join('.'); }

  /** 'YYYY-MM-DD' start date -> 'YYYY-MM-DD' last day for the ZUS registration, or '' for no valid date. */
  function termin(uOd) {
    if (!isDate(uOd)) return '';
    return KT.przesun(plus(uOd, DNI));
  }

  /** a moment -> { data: 'YYYY-MM-DD', min: minutes since midnight } in Warsaw */
  function warszawa(teraz) {
    var t = {};
    new Intl.DateTimeFormat('en-GB', { timeZone: STREFA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(teraz).forEach(function (x) { t[x.type] = x.value; });
    return { data: t.year + '-' + t.month + '-' + t.day, min: (+t.hour) * 60 + (+t.minute) };
  }

  /** office hours left from `teraz` until the end of day `doDnia` (inclusive); counting stops at `limit` hours */
  function godzinyBiura(teraz, doDnia, limit) {
    var w = warszawa(teraz), d = w.data, min = 0, od = BIURO_OD * 60, zam = BIURO_DO * 60;
    limit = (limit || MIN_GODZIN) * 60;
    while (d <= doDnia && min < limit) {
      if (!KT.czyWolny(d)) min += d === w.data ? Math.max(0, zam - Math.max(od, w.min)) : zam - od;
      d = plus(d, 1);
    }
    return min / 60;
  }

  /** start date + the moment of sending -> null (no valid date) or
   *  { stan: 'ok' | 'po_terminie' | 'krotki_termin', termin: 'YYYY-MM-DD', godzin: office hours left (capped) } */
  function stan(uOd, teraz) {
    var t = termin(uOd);
    if (!t) return null;
    teraz = teraz || new Date();
    var dzis = warszawa(teraz).data;
    if (t < dzis) return { stan: 'po_terminie', termin: t, godzin: 0 };
    var g = godzinyBiura(teraz, t, MIN_GODZIN);
    return { stan: g < MIN_GODZIN ? 'krotki_termin' : 'ok', termin: t, godzin: g };
  }

  // ---- what the client reads on the form ----
  var PODSTAWA = 'Zgłoszenie do ZUS trzeba złożyć w ciągu 7 dni od dnia rozpoczęcia umowy (art. 36 ust. 4 ustawy o systemie ubezpieczeń społecznych)';
  var POTWIERDZENIE = 'Rozumiem — odpowiedzialność za termin zgłoszenia do ZUS ponosi pracodawca';
  /** -> { tytul, tekst, kontakt } for a warning state, null for 'ok' / no date */
  function tekst(s) {
    if (!s || s.stan === 'ok') return null;
    var kontakt = 'Skontaktuj się od razu z biurem: ';
    if (s.stan === 'po_terminie') return { tytul: 'Termin zgłoszenia do ZUS już minął', kontakt: kontakt,
      tekst: PODSTAWA + ' — w tym przypadku termin minął ' + pl(s.termin) + '. Zgłoszenie będzie spóźnione. ' +
        'Odpowiedzialność za nieterminowe zgłoszenie ponosi pracodawca jako płatnik składek.' };
    return { tytul: 'Krótki termin zgłoszenia do ZUS', kontakt: kontakt,
      tekst: PODSTAWA + ' — w tym przypadku do ' + pl(s.termin) + '. Biuro pracuje od poniedziałku do piątku (poza świętami) w godz. ' +
        BIURO_OD + '–' + BIURO_DO + ', więc zgłoszenie może nie zostać obsłużone w terminie. ' +
        'Za dotrzymanie terminu odpowiada pracodawca jako płatnik składek.' };
  }

  var api = { BIURO_OD: BIURO_OD, BIURO_DO: BIURO_DO, MIN_GODZIN: MIN_GODZIN, MAIL: MAIL, POTWIERDZENIE: POTWIERDZENIE,
    termin: termin, stan: stan, godzinyBiura: godzinyBiura, warszawa: warszawa, tekst: tekst, plData: pl };
  root.ZusTermin = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
