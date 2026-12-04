/* Do uzupełnienia: what makes the Rejestr (and the HR billing computed from it) imprecise. Pure rules, no network:
   the page uzupelnij.html (window.UzupelnijReguly), node tests (tests/uzupelnij.test.cjs) and — as an IDENTICAL copy
   in supabase/functions/zadania/uzupelnij-reguly.js — the daily task of the HR officer. After a change:
   cp uzupelnij-reguly.js supabase/functions/zadania/ (a test compares the two).

   A card is a worker of the Rejestr when its status is neither "nowe" (nobody checked it) nor "archiwum": the same
   cards the billing (supabase/functions/rozliczenia/logic.ts) counts. The client of a card is the employer NIP, else
   "nazwa:<name>" (logic.ts klientKarty). Groups:
     bez_konca         no end date (u_do) and not marked open-ended: billed every month with no end
     bez_startu        no start date (u_od): the billing cannot place the card in time and skips it
     daty_odwrotne     the end is before the start: skipped by the billing
     firma_bez_nip     cards of a firm without a NIP: no invoice can be issued
     firma_decyzja     a firm with workers that the clients base does not show as an HR client (missing, ended,
                       suspended, no HR person) and whose billing settings nobody has set yet
     bez_zus           started within the billing window (up to today) without the ZUS registration date (k_zus)
     bez_pup           a foreigner started within the window without the job-office notification date (k_pup), no order
                       of the office and not filed by the client himself (praca_sami)
     bez_obywatelstwa  no citizenship: nobody can tell which duties of a foreigner's employer apply */
(function (root) {
  'use strict';

  var GRUPY = [
    { kod: 'bez_konca', typ: 'karta', tytul: 'Umowy bez daty końca', krotko: 'bez daty końca umowy',
      opis: 'Karta jest aktywna, nie ma daty końca umowy ani zaznaczenia „bezterminowo” — rozliczenie liczy ją co miesiąc bez końca. Wpisz datę końca albo zaznacz, że umowa jest bezterminowa.' },
    { kod: 'bez_startu', typ: 'karta', tytul: 'Karty bez daty rozpoczęcia', krotko: 'bez daty rozpoczęcia',
      opis: 'Bez daty rozpoczęcia pracy rozliczenie nie wie, w których miesiącach osoba pracowała, i jej nie liczy.' },
    { kod: 'daty_odwrotne', typ: 'karta', tytul: 'Koniec umowy przed jej początkiem', krotko: 'daty umowy odwrócone',
      opis: 'Data końca jest wcześniejsza niż data początku — rozliczenie pomija taką kartę. Popraw jedną z dat.' },
    { kod: 'firma_bez_nip', typ: 'firma', tytul: 'Firmy bez NIP', krotko: 'firma bez NIP',
      opis: 'Karty pracowników nie mają NIP pracodawcy — faktury za obsługę nie da się wystawić. Wpisz NIP firmy (zostanie zapisany na jej aktywnych kartach).' },
    { kod: 'firma_decyzja', typ: 'firma', tytul: 'Firmy do decyzji w rozliczeniach', krotko: 'firma do decyzji',
      opis: 'Firma ma pracowników w Rejestrze, ale Baza klientów nie pokazuje jej jako klienta kadrowego, a nikt jeszcze nie ustawił jej rozliczeń. Zdecyduj: rozliczać normalnie, zawiesić albo bez faktury.' },
    { kod: 'bez_zus', typ: 'karta', tytul: 'Zatrudnienia bez zgłoszenia do ZUS', krotko: 'brak daty zgłoszenia do ZUS',
      opis: 'Osoba zaczęła pracę w okresie rozliczeniowym, a karta nie ma daty zgłoszenia do ZUS (7 dni od rozpoczęcia pracy, art. 36 ust. 4 ustawy o systemie ubezpieczeń społecznych). Wpisz datę zgłoszenia.' },
    { kod: 'bez_pup', typ: 'karta', tytul: 'Cudzoziemcy bez powiadomienia urzędu pracy', krotko: 'brak daty powiadomienia urzędu pracy',
      opis: 'Cudzoziemiec zaczął pracę w okresie rozliczeniowym, a karta nie ma daty powiadomienia urzędu pracy ani zamówienia dokumentu. Wpisz datę złożenia albo oznacz, że składa je sam klient (wtedy biuro tego nie rozlicza).' },
    { kod: 'bez_obywatelstwa', typ: 'karta', tytul: 'Pracownicy bez obywatelstwa', krotko: 'brak obywatelstwa',
      opis: 'Bez obywatelstwa nie wiadomo, czy trzeba pilnować dokumentów pobytowych i powiadomienia urzędu pracy. Często dotyczy osób zaimportowanych z wFirma.' },
  ];
  var PO_KODZIE = {};
  GRUPY.forEach(function (g) { PO_KODZIE[g.kod] = g; });

  // flags of the billing function that this page already covers with its own groups, or that are information only
  var FLAGI_POMIJANE = ['brak_daty', 'daty_odwrotne', 'brak_zus', 'ua_bez_powiadomienia', 'brak_obywatelstwa', 'brak_nip', 'ponowne_zatrudnienie', 'w_innym_miesiacu'];

  function isDate(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')); }
  function cyfry(v) { return String(v == null ? '' : v).replace(/\D/g, ''); }
  function tak(v) { return v === true || v === 'true'; }
  function puste(v) { return v == null || String(v).trim() === ''; }

  /** The client of a card, as logic.ts klientKarty: the employer NIP, else "nazwa:<name>". */
  function klientKarty(p) {
    var n = cyfry(p && p.z_nip);
    if (n.length === 10) return n;
    var nazwa = String((p && p.z_nazwa) || '').toLowerCase().replace(/\s+/g, ' ').trim();
    return nazwa ? 'nazwa:' + nazwa.slice(0, 200) : null;
  }
  /** A worker of the Rejestr (counted by the billing). */
  function aktywna(k) { return !!k && k.status !== 'nowe' && k.status !== 'archiwum'; }
  /** Polish NIP check digit (weights 6 5 7 2 3 4 5 6 7). */
  function nipPoprawny(v) {
    var n = cyfry(v);
    if (n.length !== 10 || /^0+$/.test(n)) return false;
    var w = [6, 5, 7, 2, 3, 4, 5, 6, 7], s = 0;
    for (var i = 0; i < 9; i++) s += w[i] * Number(n[i]);
    return s % 11 === Number(n[9]);
  }
  /** "RRRR-MM" of a day and the first day of the billing window: the previous month, never before the go-live month. */
  function oknoOd(dzis, start) {
    var r = Number(dzis.slice(0, 4)), m = Number(dzis.slice(5, 7)) - 1;
    if (m === 0) { r--; m = 12; }
    var poprz = r + '-' + (m < 10 ? '0' : '') + m;
    return (start && start > poprz ? start : poprz) + '-01';
  }

  /** The problem of a firm in the clients base for the billing, or '' when it is a served HR client. */
  function problemFirmy(b, dzis) {
    if (!b) return 'firmy nie ma w Bazie klientów';
    if (b.status === 'zakonczony' && (!b.koniec_od || b.koniec_od <= dzis)) return 'w Bazie klientów obsługa zakończona' + (b.koniec_od ? ' od ' + b.koniec_od.split('-').reverse().join('.') : '');
    if (b.status === 'wstrzymany') return 'w Bazie klientów obsługa wstrzymana';
    if (b.zakres_kadry === false) return 'w Bazie klientów nie ma osoby z kadr (kadry poza zakresem obsługi?)';
    return '';
  }

  /**
   * o.karty: [{ id, worker_name, status, payload }]
   * o.firmy: rows of klienci_obsluga (id, nip, nazwa, status, koniec_od, zakres_kadry) or null when not read
   * o.ustawienia: rows of rozliczenia_klienci, or null when the account cannot read them (then no firma_decyzja)
   * o.dzis: "RRRR-MM-DD"; o.od: first day of the window for ZUS / job office (default oknoOd(dzis, o.start))
   * o.cudzoziemiec(text): does the law on foreigners apply (obywatelstwo.js)
   * -> { grupy: [{ kod, typ, tytul, opis, pozycje }], razem, firm }
   */
  function policz(o) {
    var dzis = o.dzis, od = o.od || oknoOd(dzis, o.start || '');
    var cudz = o.cudzoziemiec || function (t) { return !puste(t) && !/^(pl$|pol)/i.test(String(t).trim()); };
    var out = {};
    GRUPY.forEach(function (g) { out[g.kod] = []; });
    var bazaPo = {};
    (o.firmy || []).forEach(function (b) { if (b.nip) bazaPo[cyfry(b.nip)] = b; bazaPo[b.id] = b; });
    var ustPo = null;
    if (o.ustawienia) { ustPo = {}; o.ustawienia.forEach(function (u) { ustPo[u.klient] = u; }); }
    var firmy = {}; // klient -> { klient, firma, nip, karty: [] }

    (o.karty || []).forEach(function (k) {
      if (!aktywna(k)) return;
      var p = k.payload || {}, klient = klientKarty(p);
      var firma = String(p.z_nazwa || '').trim() || (klient && /^\d{10}$/.test(klient) && bazaPo[klient] ? bazaPo[klient].nazwa : '') || '—';
      var poz = function (kod, extra) {
        var x = { kod: kod, id: k.id, klient: klient, firma: firma, osoba: String(k.worker_name || '').trim() || '—', status: k.status, brak: PO_KODZIE[kod].krotko };
        if (extra) Object.keys(extra).forEach(function (e) { x[e] = extra[e]; });
        out[kod].push(x);
      };
      if (klient) (firmy[klient] = firmy[klient] || { klient: klient, firma: firma, karty: [] }).karty.push(k);
      var maOd = isDate(p.u_od), maDo = isDate(p.u_do), bezterm = tak(p.u_bezterminowo);
      if (!maOd) poz('bez_startu');
      if (!bezterm && !maDo) poz('bez_konca', puste(p.u_do) ? null : { brak: 'nieprawidłowa data końca umowy' });
      if (!bezterm && maOd && maDo && p.u_do < p.u_od) poz('daty_odwrotne');
      if (puste(p.p_obywatelstwo)) poz('bez_obywatelstwa');
      if (maOd && p.u_od >= od && p.u_od <= dzis) {
        if (!isDate(p.k_zus)) poz('bez_zus', { start: p.u_od, import: !!p._import });
        var zam = p.zamow_praca && typeof p.zamow_praca.k === 'string' ? p.zamow_praca.k : '';
        if (cudz(p.p_obywatelstwo) && !isDate(p.k_pup) && !zam && !tak(p.praca_sami)) poz('bez_pup', { start: p.u_od, obywatelstwo: String(p.p_obywatelstwo).trim() });
      }
    });

    Object.keys(firmy).sort().forEach(function (kl) {
      var f = firmy[kl], n = f.karty.length;
      if (kl.indexOf('nazwa:') === 0) {
        out.firma_bez_nip.push({ kod: 'firma_bez_nip', klient: kl, firma: f.firma, pracownikow: n, karty: f.karty.map(function (k) { return k.id; }), brak: PO_KODZIE.firma_bez_nip.krotko });
        return; // without a NIP the base cannot be matched: the NIP comes first
      }
      if (!o.firmy || !ustPo || ustPo[kl]) return;
      var pr = problemFirmy(bazaPo[kl], dzis);
      if (pr) out.firma_decyzja.push({ kod: 'firma_decyzja', klient: kl, nip: kl, firma: (bazaPo[kl] && bazaPo[kl].nazwa) || f.firma, pracownikow: n, brak: pr });
    });

    var razem = 0;
    var grupy = GRUPY.map(function (g) {
      var poz = out[g.kod].sort(function (a, b) { return a.firma.localeCompare(b.firma, 'pl') || String(a.osoba || '').localeCompare(String(b.osoba || ''), 'pl'); });
      razem += poz.length;
      return { kod: g.kod, typ: g.typ, tytul: g.tytul, opis: g.opis, pozycje: poz };
    });
    return { grupy: grupy, razem: razem, od: od };
  }

  /** The billing function's checks that this page shows as they are (the rest it covers itself). */
  function flagiDoPokazania(flagi) {
    return (flagi || []).filter(function (f) { return f && FLAGI_POMIJANE.indexOf(f.rodzaj) === -1; });
  }

  /** The daily task: title and text with counts and firm names, never a worker's name. null = nothing open. */
  function opisZadania(wynik, miesiacPl, maxFirm) {
    maxFirm = maxFirm || 5;
    if (!wynik || !wynik.razem) return null;
    var linie = [];
    wynik.grupy.forEach(function (g) {
      if (!g.pozycje.length) return;
      var po = {};
      g.pozycje.forEach(function (x) { po[x.firma] = (po[x.firma] || 0) + 1; });
      var lista = Object.keys(po).sort(function (a, b) { return po[b] - po[a] || a.localeCompare(b, 'pl'); });
      var firmy = lista.slice(0, maxFirm).map(function (f) { return g.typ === 'firma' ? f : f + ' — ' + po[f]; }).join(', ') + (lista.length > maxFirm ? ', i jeszcze ' + (lista.length - maxFirm) : '');
      linie.push('• ' + g.tytul + ': ' + g.pozycje.length + ' (' + firmy + ')');
    });
    return {
      tytul: 'Do uzupełnienia w Rejestrze: ' + wynik.razem + ' ' + odmiana(wynik.razem, 'sprawa', 'sprawy', 'spraw') + ' (' + miesiacPl + ')',
      opis: 'Te braki sprawiają, że Rejestr i rozliczenie kadr za ' + miesiacPl + ' są nieprecyzyjne:\n\n' + linie.join('\n') +
        '\n\nPopraw je na stronie „Do uzupełnienia” (Kadry) — większość jednym kliknięciem. Zadanie zamknie się samo, gdy lista będzie pusta.',
    };
  }
  function odmiana(n, jeden, kilka, wiele) {
    if (n === 1) return jeden;
    var d = n % 10, s = n % 100;
    return d >= 2 && d <= 4 && (s < 12 || s > 14) ? kilka : wiele;
  }

  var api = { GRUPY: GRUPY, FLAGI_POMIJANE: FLAGI_POMIJANE, policz: policz, klientKarty: klientKarty, aktywna: aktywna, nipPoprawny: nipPoprawny,
    oknoOd: oknoOd, problemFirmy: problemFirmy, flagiDoPokazania: flagiDoPokazania, opisZadania: opisZadania, odmiana: odmiana, isDate: isDate };
  root.UzupelnijReguly = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
