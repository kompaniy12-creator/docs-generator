// Run in the owner's Chrome on the tab wfirma.pl/invoices/index/all of the OFFICE firm (TD CONSULTING GROUP, 767942)
// via javascript_tool. Options before the run (optional): window.__fkOpts = { od: 'YYYY-MM', miesiecy: 36, widokow: 400 }.
// Starts in the background and returns at once; poll
//   ({k: window.__fk.krok, d: window.__fk.done, n: window.__fk.all, fin: window.__fk.fin, b: window.__fk.bledy, f: window.__fk.faktur, p: window.__fk.plik})
// until fin. At the end the browser saves the lines straight to disk as wfirma-faktury-YYYYMMDD-HHMM.txt (Downloads;
// line 0 is "#META {...}", then one JSON array per invoice). window.__fk holds counts only, never the lines.
//
// Read only in wFirma: it changes the sales-list filters (year, month, payment state — wFirma keeps them per user and
// firm), reads the list page by page, reads contractors and, for open invoices without a NIP, the invoice view; at the
// end it puts the filters back exactly as they were (also after an error) and enters the office firm again.
// For each month of the window it reads the list four times: all, unpaid, paid, undefined; the "all" pass says which
// invoices exist, the other three their payment state. A month is complete only when every pass ended on a page that
// brought nothing new; the whole collection is complete (meta.pelny) only when every month is.
// The buyer's NIP: from wFirma's contractor list (by the contractor's id in the row link), else from the invoice view
// (the one NIP there that is not the office's own); never from a name. Rows without a NIP are kept and counted.
// The lines hold personal data (buyer names, NIPs): they stay in this closure and go only into the downloaded file, so
// nothing with names passes through the tool that drives the browser. Delete the file after wczytaj.py.
(() => {
  const TEST = typeof window !== 'undefined' && window.__fkTest === true;
  if (!TEST && window.__fk && !window.__fk.fin) return 'already running: ' + window.__fk.krok;
  const BIURO = '767942', BIURO_NIP = '7831916366';
  const LISTA = '/invoices/indexTable/all/0/0/0/0/0/null/0/0';
  const POLA = ['numer', 'wfirma_id', 'ksef', 'data', 'termin', 'razem', 'zaplacono', 'pozostalo', 'waluta', 'stan', 'nip', 'nabywca', 'typ', 'nip_zrodlo'];
  const STANY = ['unpaid', 'paid', 'undefined'];

  // ---------------------------------------------------------------- parsing (pure; unit-tested on a fictional fragment)
  const tekst = (el) => String(el ? el.textContent : '').replace(/\s+/g, ' ').trim();
  /** "1 230,50 zł" / "-1.230,50 PLN" / "1230.5" -> {v: 1230.5, w: 'PLN'} or null */
  function kwota(s) {
    const t = String(s || '').replace(/−/g, '-').replace(/ /g, ' ');
    const w = (t.match(/\b([A-Z]{3})\b/) || [])[1] || 'PLN';
    let n = t.replace(/[^\d,.\-]/g, '');
    if (!/\d/.test(n)) return null;
    if (n.includes(',') && n.includes('.')) n = n.replace(/\./g, '');
    n = n.replace(',', '.');
    const v = Number(n);
    return isFinite(v) ? { v: Math.round(v * 100) / 100, w } : null;
  }
  function data(s) {
    const t = String(s || '').trim();
    let m = t.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[0];
    m = t.match(/(\d{2})\.(\d{2})\.(\d{4})/);
    return m ? m[3] + '-' + m[2] + '-' + m[1] : '';
  }
  const WAGI = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  function nipOk(s) {
    const d = String(s || '').replace(/^PL/i, '').replace(/\D/g, '');
    if (d.length !== 10) return '';
    const k = WAGI.reduce((a, w, i) => a + w * Number(d[i]), 0) % 11;
    return k !== 10 && k === Number(d[9]) ? d : '';
  }
  const KOL = {
    numer: /^(Nr dokumentu|Numer dokumentu|Nr faktury|Numer)$/i, ksef: /KSeF/i, nabywca: /^Kontrahent|^Nabywca/i, data: /Data wystawienia/i,
    termin: /Termin płatności|^Termin/i, razem: /^Razem|^Brutto|Kwota brutto/i, zaplacono: /^Zapłacono/i, pozostalo: /^Pozostało/i, waluta: /^Waluta$/i, typ: /^(Typ|Rodzaj)( dokumentu)?$/i,
  };
  const WYMAGANE = ['numer', 'data', 'razem', 'nabywca'];
  /** The sales list of one page: wFirma draws the header and the rows as separate tables; cells are read by the
   *  header. Returns {wiersze: [...], pominiete} or null when no table has the needed header. */
  function faktury(doc) {
    const tabele = [...doc.querySelectorAll('table')];
    let th = null;
    for (const t of tabele) {
      const h = [...t.querySelectorAll('thead th, thead td')].map(tekst);
      if (h.some((x) => KOL.numer.test(x)) && h.some((x) => KOL.razem.test(x))) { th = h; break; }
    }
    if (!th) return null;
    const ix = {};
    for (const k of Object.keys(KOL)) ix[k] = th.findIndex((x) => KOL[k].test(x) && !(k === 'numer' && /KSeF/i.test(x)));
    if (WYMAGANE.some((k) => ix[k] < 0)) return null;
    const out = [];
    let pominiete = 0;
    for (const t of tabele) for (const r of t.querySelectorAll('tbody tr')) {
      const td = [...r.querySelectorAll('td')];
      if (td.length < 4) continue;
      const c = td.map(tekst);
      // the header may have one more leading cell than a row (or a row one more: a checkbox); pick the shift that
      // makes the issue date a date and the total an amount
      const o = th.length - c.length;
      const s = [o, 0, 1, -1].find((x) => data(c[ix.data - x]) && kwota(c[ix.razem - x]) && c[ix.numer - x]);
      if (s === undefined) { pominiete++; continue; }
      const g = (k) => ix[k] >= 0 ? (c[ix[k] - s] ?? '') : '';
      const linki = [...r.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') || '');
      const fid = (linki.map((h) => (h.match(/\/invoices\/(?:view|edit|preview|show|download|pdf|send)\/(\d+)/) || [])[1]).find(Boolean)) ||
        (String(r.getAttribute('data-id') || r.id || '').match(/(\d{3,})/) || [])[1] || '';
      const kid = linki.map((h) => (h.match(/\/contractors\/(?:view|edit|show|index)\/(\d+)/) || [])[1]).find(Boolean) || '';
      const rz = kwota(g('razem'));
      const za = kwota(g('zaplacono')), po = kwota(g('pozostalo'));
      out.push({
        numer: g('numer').slice(0, 80), wfirma_id: fid, ksef: g('ksef').replace(/^-$/, '').slice(0, 80), data: data(g('data')), termin: data(g('termin')),
        razem: rz.v, zaplacono: za ? za.v : null, pozostalo: po ? po.v : null, waluta: /^[A-Z]{3}$/.test(g('waluta')) ? g('waluta') : rz.w,
        nabywca: g('nabywca').slice(0, 200), typ: g('typ').slice(0, 40), kontrahent: kid,
      });
    }
    return { wiersze: out, pominiete };
  }
  /** wFirma's contractor list: [{id, nip}] from a table whose header has "NIP" (the id from the row's link). */
  function kontrahenci(doc) {
    const tabele = [...doc.querySelectorAll('table')];
    let th = null;
    for (const t of tabele) { const h = [...t.querySelectorAll('thead th, thead td')].map(tekst); if (h.some((x) => /^NIP/i.test(x))) { th = h; break; } }
    if (!th) return [];
    const iN = th.findIndex((x) => /^NIP/i.test(x)), out = [];
    for (const t of tabele) for (const r of t.querySelectorAll('tbody tr')) {
      const id = [...r.querySelectorAll('a[href]')].map((a) => ((a.getAttribute('href') || '').match(/\/contractors\/(?:view|edit|show)\/(\d+)/) || [])[1]).find(Boolean);
      if (!id) continue;
      const c = [...r.querySelectorAll('td')].map(tekst), o = th.length - c.length;
      const nip = [o, 0, 1, -1].map((x) => nipOk(c[iN - x])).find(Boolean) || '';
      out.push({ id, nip });
    }
    return out;
  }
  /** The buyer's NIP on an invoice view: every valid NIP on the page except the office's own; exactly one, else ''.
   *  `biuro`: whether the office's NIP is there at all (a view of another firm's invoice is refused). */
  function nipZWidoku(txt) {
    const all = new Set();
    for (const m of String(txt || '').matchAll(/NIP[^0-9A-Za-z]{0,6}(?:PL)?\s?([0-9][0-9 \-]{8,14}[0-9])/gi)) { const n = nipOk(m[1]); if (n) all.add(n); }
    const biuro = all.delete(BIURO_NIP);
    return { nip: all.size === 1 ? [...all][0] : '', biuro, inne: all.size };
  }
  /** A list fragment that says there is nothing to show (and is not a login form). */
  // wFirma marks an empty list with the class "no-results" (no message text in the fragment)
  const pusta = (doc) => !doc.querySelector('input[type=password]') && !faktury(doc) && (!!doc.querySelector('.no-results') || /brak (danych|dokument|faktur|wynik|pozycji)|nie znaleziono|no (records|results)/i.test(tekst(doc.body || doc)));
  /** One output line (JSON array in the order of POLA). */
  const linia = (f) => JSON.stringify(POLA.map((k) => f[k] === undefined || f[k] === '' ? null : f[k]));
  /** The download's name in local time: wfirma-faktury-YYYYMMDD-HHMM.txt */
  const nazwaPliku = (d) => 'wfirma-faktury-' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') +
    '-' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0') + '.txt';
  if (TEST) return { faktury, kontrahenci, nipZWidoku, kwota, data, nipOk, linia, pusta, nazwaPliku, POLA };

  // ---------------------------------------------------------------- the run
  const opts = Object.assign({ miesiecy: 36, od: '', widokow: 400, przerwa: 150, odbior: '' }, window.__fkOpts || {});
  const fk = window.__fk = { krok: 'start', done: 0, all: 0, faktur: 0, linii: 0, pelny: false, plik: '', bledy: [], uwagi: [], fin: false, start: new Date().toISOString() };
  let linie = [];  // never on window: see the note at the top
  /** Saves the lines straight to disk (an <a download> click on an object URL, revoked afterwards). */
  function zapisz(nazwa) {
    // opts.odbior: a receiver on this computer's loopback (e.g. http://127.0.0.1:8799/zapisz). A plain form post is a
    // navigation, so it works where a script download or fetch is blocked; the tab then shows the receiver's page.
    if (/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(opts.odbior || '')) {
      const f = document.createElement('form');
      f.method = 'POST'; f.action = opts.odbior; f.enctype = 'text/plain'; f.style.display = 'none';
      const t = document.createElement('textarea'); t.name = 'd'; t.value = linie.join('\n') + '\n';
      f.appendChild(t); document.body.appendChild(f); f.submit();
      return;
    }
    const url = URL.createObjectURL(new Blob([linie.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }));
    try {
      const a = document.createElement('a');
      a.href = url; a.download = nazwa; a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove();
    } finally { setTimeout(() => URL.revokeObjectURL(url), 10000); }
  }
  // no timer at all for 0: a hidden tab throttles timers to about one a minute
  const czekaj = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
  const parse = (h) => new DOMParser().parseFromString(h, 'text/html');
  async function post(body) {
    await czekaj(opts.przerwa);
    const r = await fetch(LISTA, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' }, body });
    if (!r.ok) throw new Error('lista ' + r.status);
    return parse(await r.text());
  }
  const filtry = (f) => new URLSearchParams({ 'filters[year]': f.year, 'filters[month]': f.month, 'filters[paymentstate]': f.paymentstate, 'filters[ksef]': f.ksef, setColumns: 'true' }).toString();
  /** All rows of the current filter: page after page until a page brings nothing new (max 60 pages). */
  async function wszystkieStrony(pierwsza) {
    const m = new Map();
    let d = pierwsza, kompletne = false;
    for (let p = 0; p < 60; p++) {
      const t = faktury(d);
      // no table: an empty month only when wFirma says so; a login page or anything else stops the month
      if (!t) { if (pusta(d)) { kompletne = true; break; } throw new Error('brak tabeli faktur (strona ' + (p + 1) + ')'); }
      let nowe = 0;
      for (const w of t.wiersze) if (!m.has(w.numer)) { m.set(w.numer, w); nowe++; }
      if (t.pominiete) fk.uwagi.push('nieczytelne wiersze: ' + t.pominiete);
      if (!nowe) { kompletne = true; break; }
      d = await post('page=next');
    }
    return { m, kompletne };
  }
  const $v = (sel) => { const j = window.jQuery; const v = j ? j(sel).first().val() : (document.querySelector(sel) || {}).value; return v == null ? null : String(v); };
  let oryg = null;
  (async () => {
    try {
      if (!/^\/invoices\/index/.test(location.pathname)) throw new Error('otwórz najpierw wfirma.pl/invoices/index/all w firmie biura');
      if (!/TD CONSULTING GROUP/i.test(document.body ? document.body.textContent : '')) throw new Error('to nie jest firma biura (TD CONSULTING GROUP) — wejdź do firmy 767942 i otwórz sprzedaż');
      oryg = { year: $v('#year'), month: $v('#month'), paymentstate: $v('#paymentstate'), ksef: $v('#ksef') };
      if (oryg.year === null || oryg.month === null || oryg.paymentstate === null) { oryg = null; throw new Error('nie widzę filtrów listy (#year, #month, #paymentstate)'); }
      if (oryg.ksef === null) oryg.ksef = '';
      // the window: from `od` (or `miesiecy` back) to this month
      const teraz = new Date(), mies = [];
      let [y, m] = opts.od && /^\d{4}-\d{2}$/.test(opts.od) ? opts.od.split('-').map(Number) : [teraz.getFullYear(), teraz.getMonth() + 1 - (opts.miesiecy - 1)];
      while (m < 1) { m += 12; y--; }
      for (; y < teraz.getFullYear() || (y === teraz.getFullYear() && m <= teraz.getMonth() + 1); m === 12 ? (m = 1, y++) : m++) mies.push([y, m]);
      fk.all = mies.length;
      const wszystkie = new Map(), meta = { wersja: 1, firma: BIURO, firma_ok: true, pobrano_at: fk.start, od: '', do: '', pelny: true, miesiace: [], pola: POLA };
      meta.od = mies[0][0] + '-' + String(mies[0][1]).padStart(2, '0');
      meta.do = mies[mies.length - 1][0] + '-' + String(mies[mies.length - 1][1]).padStart(2, '0');
      for (const [yy, mm] of mies) {
        const ym = yy + '-' + String(mm).padStart(2, '0'), st = { m: ym, n: 0, ok: true };
        try {
          fk.krok = ym + ' wszystkie';
          const caly = await wszystkieStrony(await post(filtry({ year: String(yy), month: String(mm), paymentstate: '', ksef: oryg.ksef })));
          if (!caly.kompletne) st.ok = false;
          const stan = new Map();
          for (const s of STANY) {
            fk.krok = ym + ' ' + s;
            const r = await wszystkieStrony(await post(filtry({ year: String(yy), month: String(mm), paymentstate: s, ksef: oryg.ksef })));
            if (!r.kompletne) st.ok = false;
            st[s] = r.m.size;
            for (const [n, w] of r.m) { stan.set(n, s); if (!caly.m.has(n)) { caly.m.set(n, w); st.dodane = (st.dodane || 0) + 1; } }
          }
          for (const [n, w] of caly.m) {
            w.stan = stan.get(n) || 'undefined';
            if (!stan.has(n)) st.bez_stanu = (st.bez_stanu || 0) + 1;
            wszystkie.set(n, w);
          }
          st.n = caly.m.size;
          if (st.dodane) fk.uwagi.push(ym + ': ' + st.dodane + ' faktur tylko w liście ze stanem');
        } catch (e) { st.ok = false; fk.bledy.push(ym + ': ' + e.message); }
        if (!st.ok) meta.pelny = false;
        meta.miesiace.push(st);
        fk.done++;
      }
      // the buyer's NIP: contractor list (id -> NIP), else the invoice view for open invoices
      fk.krok = 'kontrahenci';
      const kNip = new Map();
      try {
        const h = await (await fetch('/contractors/index', { credentials: 'include' })).text();
        let d = parse(h);
        const url = (h.match(/\/contractors\/indexTable[\w\/]*/) || [])[0];
        for (let p = 0; p < 40; p++) {
          let nowe = 0;
          for (const k of kontrahenci(d)) if (!kNip.has(k.id)) { kNip.set(k.id, k.nip); nowe++; }
          if (!nowe || !url) break;
          await czekaj(opts.przerwa);
          d = parse(await (await fetch(url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' }, body: 'page=next' })).text());
        }
      } catch (e) { fk.uwagi.push('lista kontrahentów: ' + e.message); }
      let widoki = 0, zWidoku = 0;
      const doWidoku = [];
      for (const w of wszystkie.values()) {
        const n = w.kontrahent && kNip.get(w.kontrahent);
        if (n) { w.nip = n; w.nip_zrodlo = 'kontrahent'; } else if (w.stan !== 'paid' && w.wfirma_id) doWidoku.push(w);
      }
      for (const w of doWidoku) {
        if (widoki >= opts.widokow) { fk.uwagi.push('limit podglądów faktur: ' + opts.widokow + ' (reszta bez NIP)'); break; }
        fk.krok = 'NIP z faktur ' + widoki + '/' + doWidoku.length;
        try {
          await czekaj(opts.przerwa);
          const r = nipZWidoku(parse(await (await fetch('/invoices/view/' + w.wfirma_id, { credentials: 'include' })).text()).body.textContent);
          widoki++;
          if (!r.biuro) { meta.firma_ok = false; throw new Error('faktura ' + w.numer + ' nie ma NIP-u biura — to nie jest firma biura'); }
          if (r.nip) { w.nip = r.nip; w.nip_zrodlo = 'faktura'; zWidoku++; if (w.kontrahent) kNip.set(w.kontrahent, r.nip); }
        } catch (e) { if (!meta.firma_ok) throw e; fk.uwagi.push('podgląd ' + w.numer + ': ' + e.message); }
      }
      meta.kontrahenci = kNip.size; meta.widoki = widoki; meta.nip_z_faktur = zWidoku;
      meta.bez_nip_otwarte = [...wszystkie.values()].filter((w) => w.stan !== 'paid' && !w.nip).length;
      meta.faktur = wszystkie.size;
      meta.koniec = new Date().toISOString();
      meta.uwagi = fk.uwagi.slice(0, 30);
      meta.bledy = fk.bledy.slice(0, 30);
      linie = ['#META ' + JSON.stringify(meta), ...[...wszystkie.values()].map(linia)];
      fk.faktur = wszystkie.size; fk.pelny = meta.pelny && meta.firma_ok; fk.bez_nip_otwarte = meta.bez_nip_otwarte;
    } catch (e) { fk.bledy.push(String(e && e.message || e)); linie = []; fk.faktur = 0; fk.pelny = false; }
    fk.krok = 'przywracanie filtrów';
    if (oryg) {
      try { await post(filtry(oryg)); fk.filtry_przywrocone = oryg; } catch (e) { fk.bledy.push('filtry NIE przywrócone: ' + e.message + ' — ustaw ręcznie ' + JSON.stringify(oryg)); }
    }
    try { await fetch('/user_companies/login/' + BIURO, { credentials: 'include' }); } catch (e) { /* chosen again on the next login */ }
    if (linie.length) {
      fk.krok = 'zapis pliku';
      try { const n = nazwaPliku(new Date()); zapisz(n); fk.plik = n; fk.linii = linie.length; } catch (e) { fk.bledy.push('plik NIE zapisany: ' + e.message); }
      linie = [];
    }
    fk.krok = 'koniec';
    fk.fin = true;
  })();
  return 'started';
})()
