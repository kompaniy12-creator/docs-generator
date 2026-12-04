/* Pulpit właściciela: formatting and drawing helpers for the owner's panels on pulpit.html.
   The numbers come from one RPC, pulpit_wlasciciel() (supabase/migrations/pulpit_dashboard.sql); this file only turns
   them into text and plain HTML (no library: the column chart is HTML/CSS, so its labels keep their real size on a phone).
   Works in the browser (window.PulpitWl) and in node (tests/pulpit-wlasciciel.test.cjs). */
(function (root) {
  'use strict';

  var NBSP = ' ';
  var MIES = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];
  var MIES_KR = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];

  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function num(v) { var n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : 0; }
  // thousands with a non-breaking space, decimal comma (Polish)
  function grupuj(n, miejsc) {
    var neg = n < 0, s = Math.abs(n).toFixed(miejsc || 0).split('.');
    s[0] = s[0].replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
    return (neg ? '−' : '') + s.join(',');
  }
  /** 13780.4 -> "13 780 zł" (whole złoty; grosze only below 100 zł so small amounts stay exact) */
  function zl(v) { var n = num(v); return grupuj(n, Math.abs(n) < 100 && n % 1 ? 2 : 0) + NBSP + 'zł'; }
  /** compact for tiles and axes: under 10 000 in full, then "13,8 tys.", "1,2 mln" */
  function krotko(v, jedn) {
    var n = num(v), a = Math.abs(n), j = jedn === undefined ? NBSP + 'zł' : jedn;
    if (a < 10000) return grupuj(Math.round(n)) + j;
    if (a < 1e6) return (n / 1000).toFixed(a < 100000 ? 1 : 0).replace('.', ',').replace(/,0$/, '') + NBSP + 'tys.' + j;
    return (n / 1e6).toFixed(1).replace('.', ',').replace(/,0$/, '') + NBSP + 'mln' + j;
  }
  /** "2026-11" -> "listopad 2026" / short "lis" */
  function miesiac(ym, krotki) {
    var p = String(ym || '').split('-'), i = Number(p[1]) - 1;
    if (!(i >= 0 && i < 12)) return String(ym || '');
    return krotki ? MIES_KR[i] : MIES[i] + ' ' + p[0];
  }
  function plData(iso) { var p = String(iso || '').slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : ''; }
  /** Polish plural: odmiana(5, 'klient', 'klientów', 'klientów') */
  function odmiana(n, jeden, kilka, wiele) {
    n = Math.abs(n); var d = n % 10, s = n % 100;
    return n === 1 ? jeden : d >= 2 && d <= 4 && (s < 12 || s > 14) ? kilka : wiele;
  }
  function plusDni(iso, n) { var d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  /** the Sunday that ends the week of `dzis` (Mon–Sun) */
  function niedziela(dzis) { var w = new Date(dzis + 'T00:00:00Z').getUTCDay(); return plusDni(dzis, w === 0 ? 0 : 7 - w); }

  /** Start dates of hires without a ZUS registration -> how many deadlines passed, end this week, come later.
   *  terminFn is ZusTermin.termin (7 days, moved past Saturdays and holidays). */
  function zus(daty, dzis, terminFn) {
    var out = { po_terminie: 0, ten_tydzien: 0, pozniej: 0, najblizszy: null }, nd = niedziela(dzis);
    (daty || []).forEach(function (od) {
      var t = terminFn(od);
      if (!t) return;
      if (t < dzis) out.po_terminie++;
      else if (t <= nd) out.ten_tydzien++;
      else out.pozniej++;
      if (t >= dzis && (!out.najblizszy || t < out.najblizszy)) out.najblizszy = t;
    });
    return out;
  }

  /** freshness of the wFirma sync: same 24 h as windykacja/logic.ts SWIEZE_H */
  function swiezosc(iso, nowMs) {
    if (!iso || isNaN(Date.parse(iso))) return { ok: false, dni: null, tekst: 'brak synchronizacji' };
    var h = (nowMs - Date.parse(iso)) / 3600000, dni = Math.floor(h / 24);
    return { ok: h <= 24, dni: dni, tekst: h <= 24 ? 'aktualne' : 'nieaktualne — ' + dni + ' ' + odmiana(dni, 'dzień', 'dni', 'dni') };
  }

  /** a clean axis top and step for 3–4 gridlines */
  function skala(max) {
    max = num(max);
    if (max <= 0) return { top: 1000, krok: 500 };
    var surowy = max / 3, p = Math.pow(10, Math.floor(Math.log10(surowy))), k;
    var f = surowy / p;
    k = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
    return { top: Math.ceil(max / k) * k, krok: k };
  }

  /** months of the window -> HTML column chart (single series; the current month is partial and drawn lighter).
   *  Value labels only on the last full month and the current one; every column has a tooltip and a table view. */
  function wykres(miesiace, biezacy) {
    var l = miesiace || [], max = Math.max.apply(null, l.map(function (m) { return num(m.netto); }).concat([0]));
    var sk = skala(max), lin = [];
    for (var v = 0; v <= sk.top + 1e-9; v += sk.krok) lin.push(v);
    var etykieta = function (i) { return i === l.length - 1 || i === l.length - 2; };
    var opis = l.map(function (m) { return miesiac(m.m) + ': ' + zl(m.netto); }).join('; ');
    return '<div class="wl-chart" role="img" aria-label="Netto rozliczeń kadr miesiąc po miesiącu. ' + esc(opis) + '">' +
      '<div class="wl-plot">' +
        lin.map(function (v) { return '<div class="wl-grid" style="bottom:' + (v / sk.top * 100).toFixed(2) + '%"><span>' + esc(krotko(v, '')) + '</span></div>'; }).join('') +
        '<div class="wl-cols">' + l.map(function (m, i) {
          var n = num(m.netto), h = n > 0 ? Math.max(1.5, n / sk.top * 100) : 0, teraz = m.m === biezacy;
          var tip = miesiac(m.m) + (teraz ? ' (w toku)' : '') + '\nnetto ' + zl(n) + ' · ' + (m.klientow || 0) + ' ' + odmiana(m.klientow || 0, 'klient', 'klientów', 'klientów') +
            '\nszkice ' + (m.draft || 0) + ' · zatwierdzone ' + (m.zatwierdzony || 0) + ' · zafakturowane ' + (m.zafakturowany || 0) +
            (m.partner != null ? '\nudział partnera ' + zl(m.partner) : '');
          return '<div class="wl-col' + (teraz ? ' teraz' : '') + '" tabindex="0" data-tip="' + esc(tip) + '" aria-label="' + esc(tip.replace(/\n/g, '; ')) + '">' +
            (etykieta(i) && n > 0 ? '<span class="wl-val" style="bottom:' + h.toFixed(2) + '%">' + esc(krotko(n, '')) + '</span>' : '') +
            '<i style="height:' + h.toFixed(2) + '%"></i></div>';
        }).join('') + '</div>' +
      '</div>' +
      '<div class="wl-x">' + l.map(function (m) { return '<span>' + esc(miesiac(m.m, true)) + (m.m === biezacy ? '*' : '') + '</span>'; }).join('') + '</div>' +
    '</div>';
  }
  /** the same months as a table (the accessible view of the chart) */
  function tabela(miesiace, partner) {
    return '<table class="wl-tab"><thead><tr><th>Miesiąc</th><th>Netto</th><th>Klienci</th><th>Zatw. / zafakt.</th>' + (partner ? '<th>Partner</th>' : '') + '</tr></thead><tbody>' +
      (miesiace || []).slice().reverse().map(function (m) {
        return '<tr><td>' + esc(miesiac(m.m)) + '</td><td>' + zl(m.netto) + '</td><td>' + (m.klientow || 0) + '</td><td>' + (m.zatwierdzony || 0) + ' / ' + (m.zafakturowany || 0) + '</td>' +
          (partner ? '<td>' + zl(m.partner) + '</td>' : '') + '</tr>';
      }).join('') + '</tbody></table>';
  }

  /** the stages of the submissions pipeline, in order */
  function etapy(z) {
    z = z || {};
    return [
      { k: 'nowe', t: 'nowe — do sprawdzenia', n: z.nowe || 0, c: 'amber' },
      { k: 'sprawdzone', t: 'sprawdzone, niewysłane', n: z.sprawdzone || 0, c: 'amber' },
      { k: 'wyslane_czeka', t: 'wysłane — czekamy na skany', n: z.wyslane_czeka || 0, c: '' },
      { k: 'wyslane_skany', t: 'skany wpłynęły — do sprawdzenia', n: z.wyslane_skany || 0, c: 'amber' },
      { k: 'zatrudnieni_mies', t: 'zatrudnieni w tym miesiącu', n: z.zatrudnieni_mies || 0, c: 'green' },
    ];
  }

  // the same groups as uzupelnij-reguly.js (page uzupelnij.html); f: counted in firms, not worker cards
  var REJESTR = [
    { k: 'bez_daty_konca', t: 'Umowy bez daty końca (i nie bezterminowe)' },
    { k: 'bez_obywatelstwa', t: 'Pracownicy bez obywatelstwa' },
    { k: 'bez_k_zus', t: 'Bez daty zgłoszenia do ZUS (start w okresie rozliczeniowym)' },
    { k: 'bez_nip', t: 'Firmy bez NIP', f: true },
  ];

  // kinds of portal mails (maile_wyslane.rodzaj); reminders are grouped
  var MAILE = { komplet: 'Komplety dokumentów', termin: 'Przypomnienia o terminach', termin_klient: 'Przypomnienia o terminach', skany_przypomnienie: 'Przypomnienia o skanach',
    wezwanie: 'Wezwania do zapłaty', raport: 'Raporty rozliczeń', zaproszenie_profil: 'Zaproszenia do profilu', logowanie_profil: 'Logowanie do profilu',
    formularz_strony: 'Zapytania ze strony', rozsylka: 'Rozsyłki' };
  var PRZYPOMNIENIA = ['termin', 'termin_klient', 'skany_przypomnienie'];
  /** mails by kind -> { komplet, przypomnienia, bledy, wszystkie, lista:[{nazwa, ile}] } */
  function maile(l) {
    var out = { komplet: 0, przypomnienia: 0, bledy: 0, wszystkie: 0, lista: [] }, by = {};
    (l || []).forEach(function (x) {
      var ok = x.ok || 0;
      out.wszystkie += ok; out.bledy += x.bledy || 0;
      if (x.rodzaj === 'komplet') out.komplet += ok;
      if (PRZYPOMNIENIA.indexOf(x.rodzaj) !== -1) out.przypomnienia += ok;
      var n = MAILE[x.rodzaj] || x.rodzaj;
      by[n] = (by[n] || 0) + ok;
    });
    out.lista = Object.keys(by).map(function (n) { return { nazwa: n, ile: by[n] }; }).filter(function (x) { return x.ile; })
      .sort(function (a, b) { return b.ile - a.ile || a.nazwa.localeCompare(b.nazwa, 'pl'); });
    return out;
  }

  /** the segmented bar of month statuses (draft -> approved -> invoiced, one hue, darker = further) */
  function statusy(m) {
    var d = (m && m.draft) || 0, z = (m && m.zatwierdzony) || 0, f = (m && m.zafakturowany) || 0, all = d + z + f;
    if (!all) return '';
    var seg = function (n, cls, t) { return n ? '<i class="' + cls + '" style="flex-grow:' + n + '" title="' + t + ': ' + n + '"></i>' : ''; };
    return '<div class="wl-seg" role="img" aria-label="Szkice ' + d + ', zatwierdzone ' + z + ', zafakturowane ' + f + '">' +
      seg(d, 's1', 'szkice') + seg(z, 's2', 'zatwierdzone') + seg(f, 's3', 'zafakturowane') + '</div>';
  }

  var api = { NBSP: NBSP, esc: esc, zl: zl, krotko: krotko, miesiac: miesiac, plData: plData, odmiana: odmiana, niedziela: niedziela, zus: zus,
    swiezosc: swiezosc, skala: skala, wykres: wykres, tabela: tabela, etapy: etapy, REJESTR: REJESTR, maile: maile, statusy: statusy };
  root.PulpitWl = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
