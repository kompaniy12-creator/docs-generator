// Run in the owner's Chrome on the tab wfirma.pl/user_company_commons/index/staffs (office account) via javascript_tool.
// Starts in the background and returns at once; poll window.__wf.fin, then read window.__wf.linie in slices.
// Read only: it switches the active firm (as clicking "Wejdź do firmy" does) and returns to the office firm at the end.
// Only a table whose header has "Nazwisko i imię" and "Rodzaj umowy" is read (wFirma may serve another Kadry tab);
// a firm whose list fills a whole page is reported in `bledy` and left out (a partial list would raise false tasks).
(() => {
  if (window.__wf && !window.__wf.fin) return 'already running ' + window.__wf.done;
  const BIURO = '767942';
  const wf = window.__wf = { done: 0, firm: 0, linie: [], bledy: [], pominiete: [], fin: false, start: new Date().toISOString() };
  const html = async (u) => new DOMParser().parseFromString(await (await fetch(u, { credentials: 'include' })).text(), 'text/html');
  const typ = (s) => /pracę/.test(s) ? 'P' : /zlecen/.test(s) ? 'Z' : /dzieło/.test(s) ? 'D' : /organu|menedż/.test(s) ? 'O' : '?';
  const data = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  // wFirma draws the header and the rows as two tables; the header has one more leading cell than each row
  function pracownicy(d) {
    const tabele = [...d.querySelectorAll('table')];
    const naglowek = tabele.find((t) => [...t.querySelectorAll('thead th')].some((x) => /Rodzaj umowy/.test(x.innerText)));
    if (!naglowek) return null;
    const th = [...naglowek.querySelectorAll('thead th')].map((x) => x.innerText.trim());
    const iN = th.findIndex((x) => /Nazwisko i imi/.test(x)), iU = th.findIndex((x) => /Rodzaj umowy/.test(x));
    const iOd = th.findIndex((x) => /Zatrudnienie od/.test(x)), iDo = th.findIndex((x) => /Zatrudnienie do/.test(x));
    if (iN < 0 || iU < 0) return null;
    const out = [];
    for (const t of tabele) for (const r of t.querySelectorAll('tbody tr')) {
      const c = [...r.querySelectorAll('td')].map((x) => x.innerText.trim().replace(/\s+/g, ' '));
      const o = th.length - c.length; // 0 or 1
      if (!c.length || o < 0 || o > 1 || !c[iN - o]) continue;
      out.push({ n: c[iN - o], u: typ(c[iU - o]), od: iOd >= 0 ? data(c[iOd - o]) : '', do: iDo >= 0 ? data(c[iDo - o]) : '' });
    }
    return out;
  }
  (async () => {
    try {
      // the firm list is read from this tab's own table, paging with its "next" button (wFirma keeps the list view in
      // the session, so fetching other pages of it is unreliable)
      if (location.pathname !== '/user_company_commons/index/staffs') throw new Error('otwórz najpierw wfirma.pl/user_company_commons/index/staffs');
      const firmy = new Map(); // nip -> {id, prac}
      const czytaj = () => {
        let nowe = 0;
        for (const r of document.querySelectorAll('table tbody tr')) {
          const a = r.querySelector('a[href^="/user_companies/login/"]');
          const c = [...r.querySelectorAll('td')].map((t) => t.innerText.trim());
          const i = c.findIndex((x) => /^\d{10}$/.test(x));
          if (!a || i < 0) continue;
          const nip = c[i], id = a.getAttribute('href').split('/').pop();
          if (!firmy.has(nip)) { firmy.set(nip, { id, prac: c[i + 2] }); nowe++; }
        }
        return nowe;
      };
      czytaj();
      for (let p = 2; p <= 10; p++) {
        const nast = document.querySelector('button.next');
        if (!nast || nast.disabled || nast.classList.contains('disabled')) break;
        const pierwszy = (document.querySelector('table tbody tr') || {}).innerText;
        nast.click();
        for (let t = 0; t < 30 && (document.querySelector('table tbody tr') || {}).innerText === pierwszy; t++) await new Promise((r) => setTimeout(r, 300));
        if (!czytaj()) break;
      }
      wf.firm = firmy.size;
      for (const [nip, f] of firmy) {
        try {
          if (!f.prac || f.prac === '-') { wf.done++; continue; } // no staff this month in the office overview
          await fetch('/user_companies/login/' + f.id, { credentials: 'include' });
          const d = await html('/staff_employees/index');
          const lista = pracownicy(d);
          const naStrone = Number((d.querySelector('select:not([name])') || {}).value || 0);
          if (!lista) wf.bledy.push(nip + ': brak tabeli pracowników');
          else if (naStrone && lista.length >= naStrone) { wf.pominiete.push(nip + ': lista pełna (' + lista.length + '/' + naStrone + ') — ustaw 100 na stronę'); }
          else for (const x of lista) wf.linie.push([nip, f.id, x.n, x.u, x.od, x.do].join(';'));
        } catch (e) { wf.bledy.push(nip + ': ' + e); }
        wf.done++;
      }
    } catch (e) { wf.bledy.push('lista firm: ' + e); }
    try { await fetch('/user_companies/login/' + BIURO, { credentials: 'include' }); } catch (e) { /* chosen again on the next login */ }
    wf.linie = [...new Set(wf.linie)];
    wf.fin = true;
  })();
  return 'started';
})()
