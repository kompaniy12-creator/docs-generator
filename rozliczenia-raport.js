// deno-lint-ignore-file no-var no-control-regex
/* Rozliczenia kadr — helpers of the page rozliczenia-kadr.html that need no browser: amounts, grouping of the lines
   and the client's report (an HTML document the person downloads or prints to PDF). Loaded by the page and by node
   (tests/rozliczenia-raport.test.cjs). Amounts are summed in grosze from the lines' own netto / VAT (rounded per line
   by the database), never recomputed from totals. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  root.RozliczeniaRaport = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var KOLEJNOSC = ['obsluga', 'uop', 'zatrudnienie', 'powiadomienie', 'oswiadczenie', 'zezwolenie', 'dodatkowe'];
  var MIESIACE = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];
  var FIRMA = 'TD CONSULTING GROUP sp. z o.o. · ul. Stanisława Taczaka 24/301, 61-819 Poznań · KRS 0001136960 · NIP 7831916366';
  var RODO_URL = 'https://docgenerator.td-group.pl/rodo.html';

  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  // "123.45" / 123.45 -> 12345 (grosze); anything else -> 0
  function gr(v) {
    var m = /^(-?)(\d+)(?:[.,](\d{1,2}))?$/.exec(String(v == null ? '' : v).trim());
    if (!m) return 0;
    var g = Number(m[2]) * 100 + Number(((m[3] || '') + '00').slice(0, 2));
    return m[1] ? -g : g;
  }
  // 123456 grosze -> "1 234,56 zł" (non-breaking spaces)
  function zl(g, bezWaluty) {
    var neg = g < 0, a = Math.abs(Math.round(g)), c = String(Math.floor(a / 100)), d = String(a % 100);
    c = c.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return (neg ? '−' : '') + c + ',' + (d.length < 2 ? '0' + d : d) + (bezWaluty ? '' : ' zł');
  }
  function ilosc(v) { var g = gr(v); return g % 100 === 0 ? String(g / 100) : zl(g, true); }
  // "2026-11" -> "listopad 2026"
  function miesiacPl(m) { var p = String(m || '').split('-'); return p.length === 2 && MIESIACE[+p[1] - 1] ? MIESIACE[+p[1] - 1] + ' ' + p[0] : String(m || ''); }
  function dataPl(iso) { var p = String(iso || '').slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : ''; }

  // totals of the lines that count (excluded ones left out)
  function sumy(pozycje) {
    var s = { netto: 0, vat: 0, brutto: 0, ile: 0 };
    (pozycje || []).forEach(function (p) { if (p.wylaczona) return; s.netto += gr(p.netto); s.vat += gr(p.vat); s.brutto += gr(p.brutto); s.ile++; });
    return s;
  }
  // the lines by service, in the order of the price list; each group with its totals
  function poUsludze(pozycje, nazwy) {
    var g = {};
    (pozycje || []).forEach(function (p) { (g[p.usluga] = g[p.usluga] || []).push(p); });
    var klucze = Object.keys(g).sort(function (a, b) { var x = KOLEJNOSC.indexOf(a), y = KOLEJNOSC.indexOf(b); return (x < 0 ? 99 : x) - (y < 0 ? 99 : y) || a.localeCompare(b); });
    return klucze.map(function (k) {
      var l = g[k].slice().sort(function (a, b) { return String(a.osoba || a.opis || '').localeCompare(String(b.osoba || b.opis || ''), 'pl'); });
      var s = sumy(l), szt = 0;
      l.forEach(function (p) { if (!p.wylaczona) szt += gr(p.ilosc); });
      return { usluga: k, nazwa: (nazwy && nazwy[k]) || k, pozycje: l, ilosc: szt / 100, netto: s.netto, vat: s.vat, brutto: s.brutto };
    });
  }
  // the lines by worker (lines without a worker under "Pozostałe usługi"), excluded lines left out
  function poPracowniku(pozycje) {
    var g = {}, kolej = [];
    (pozycje || []).forEach(function (p) {
      if (p.wylaczona) return;
      var k = p.zgloszenie_id ? 'z:' + p.zgloszenie_id : p.osoba ? 'o:' + p.osoba : '_';
      if (!g[k]) { g[k] = { osoba: p.osoba || (k === '_' ? '' : '—'), pozycje: [] }; kolej.push(k); }
      g[k].pozycje.push(p);
    });
    return kolej.map(function (k) { var x = g[k]; x.netto = sumy(x.pozycje).netto; return x; })
      .sort(function (a, b) { return (a.osoba ? 0 : 1) - (b.osoba ? 0 : 1) || a.osoba.localeCompare(b.osoba, 'pl'); });
  }

  // The client's report: every service of the month, per worker, then the summary. Names of workers only (no PESEL,
  // no addresses): the client is their employer. A standalone HTML document with print styles (Ctrl+P = PDF).
  function raportHtml(o) {
    var nazwy = o.nazwy || {}, poz = (o.pozycje || []).filter(function (p) { return !p.wylaczona; });
    var s = sumy(poz), osoby = poPracowniku(poz), grupy = poUsludze(poz, nazwy);
    var td = 'style="padding:7px 10px;border-bottom:1px solid #E2E8F2;vertical-align:top"';
    var tdr = 'style="padding:7px 10px;border-bottom:1px solid #E2E8F2;text-align:right;white-space:nowrap;vertical-align:top"';
    var th = 'style="padding:7px 10px;border-bottom:2px solid #1B3F7F;text-align:left;font-size:12px;color:#5B6779"';
    var thr = 'style="padding:7px 10px;border-bottom:2px solid #1B3F7F;text-align:right;font-size:12px;color:#5B6779"';
    var wiersze = osoby.map(function (x) {
      return x.pozycje.map(function (p, i) {
        var u = (p.usluga === 'dodatkowe' && p.opis) ? p.opis : (nazwy[p.usluga] || p.usluga);
        return '<tr>' + '<td ' + td + '>' + (i === 0 ? '<b>' + esc(x.osoba || 'Pozostałe usługi') + '</b>' : '') + '</td>' +
          '<td ' + td + '>' + esc(u) + (p.data_zdarzenia && p.usluga !== 'obsluga' && p.usluga !== 'uop' ? ' <span style="color:#5B6779">(' + dataPl(p.data_zdarzenia) + ')</span>' : '') + '</td>' +
          '<td ' + tdr + '>' + ilosc(p.ilosc) + '</td><td ' + tdr + '>' + zl(gr(p.cena_netto)) + '</td><td ' + tdr + '>' + zl(gr(p.netto)) + '</td></tr>';
      }).join('');
    }).join('');
    var podsum = grupy.map(function (g) {
      return '<tr><td ' + td + '>' + esc(g.nazwa) + '</td><td ' + tdr + '>' + ilosc(g.ilosc) + '</td><td ' + tdr + '>' + zl(g.netto) + '</td></tr>';
    }).join('');
    var logo = o.logo ? '<img src="' + esc(o.logo) + '" alt="TD Consulting Group" style="height:46px">' : '<b style="color:#1B3F7F;font-size:18px">TD Consulting Group</b>';
    return '<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>Rozliczenie usług kadrowych — ' + esc(o.firma || '') + ' — ' + esc(miesiacPl(o.miesiac)) + '</title>' +
      '<style>body{margin:0;background:#fff;color:#1B2434;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}' +
      'main{max-width:860px;margin:0 auto;padding:28px 20px 40px}table{border-collapse:collapse;width:100%}h1{font-size:20px;color:#1B3F7F;margin:18px 0 4px}' +
      'h2{font-size:15px;color:#1B3F7F;margin:26px 0 6px}.sub{color:#5B6779}.tot td{font-weight:700}@media print{main{padding:0}a{color:inherit}}' +
      '@media (max-width:600px){main{padding:16px 12px}td,th{padding:6px 5px!important;font-size:12.5px}}</style></head><body><main>' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:3px solid #1FA84B;padding-bottom:12px">' + logo +
      '<span class="sub" style="font-size:12px;text-align:right">Raport z dnia ' + esc(dataPl(o.dzis)) + '</span></div>' +
      '<h1>Rozliczenie usług kadrowych za ' + esc(miesiacPl(o.miesiac)) + '</h1>' +
      '<p class="sub" style="margin:0">' + esc(o.firma || '') + (o.nip ? ' · NIP ' + esc(o.nip) : '') + '</p>' +
      (poz.length ? '<h2>Usługi według pracowników</h2><table><thead><tr><th ' + th + '>Pracownik</th><th ' + th + '>Usługa</th><th ' + thr + '>Ilość</th><th ' + thr + '>Cena netto</th><th ' + thr + '>Netto</th></tr></thead><tbody>' + wiersze + '</tbody></table>' +
        '<h2>Podsumowanie</h2><table><thead><tr><th ' + th + '>Usługa</th><th ' + thr + '>Ilość</th><th ' + thr + '>Netto</th></tr></thead><tbody>' + podsum +
        '<tr class="tot"><td ' + td + '>Razem netto</td><td ' + td + '></td><td ' + tdr + '>' + zl(s.netto) + '</td></tr>' +
        '<tr><td ' + td + '>VAT</td><td ' + td + '></td><td ' + tdr + '>' + zl(s.vat) + '</td></tr>' +
        '<tr class="tot"><td ' + td + '>Razem brutto</td><td ' + td + '></td><td ' + tdr + '>' + zl(s.brutto) + '</td></tr></tbody></table>'
        : '<p>W tym miesiącu nie było usług do rozliczenia.</p>') +
      '<p class="sub" style="font-size:12px;margin-top:22px">Kwoty netto; VAT liczony od każdej pozycji. Raport jest zestawieniem do faktury — podstawą rozliczenia jest faktura.</p>' +
      '<p class="sub" style="font-size:11.5px;border-top:1px solid #E2E8F2;padding-top:10px;margin-top:24px">' + esc(FIRMA) + '<br>Informacja o przetwarzaniu danych osobowych (RODO): <a href="' + RODO_URL + '">' + RODO_URL + '</a></p>' +
      '</main></body></html>';
  }
  // a safe file name: "Rozliczenie_kadry_2026-11_Firma.html"
  function nazwaPliku(firma, m, ext) {
    var f = String(firma || 'klient').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'klient';
    return 'Rozliczenie_kadry_' + m + '_' + f + '.' + (ext || 'html');
  }

  return { esc: esc, gr: gr, zl: zl, ilosc: ilosc, miesiacPl: miesiacPl, dataPl: dataPl, sumy: sumy, poUsludze: poUsludze, poPracowniku: poPracowniku, raportHtml: raportHtml, nazwaPliku: nazwaPliku, KOLEJNOSC: KOLEJNOSC };
});
