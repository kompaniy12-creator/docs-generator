// Run in the owner's Chrome on a wfirma.pl tab (logged in to the office account) via javascript_tool.
// Starts in the background and returns at once; poll window.__wf.fin, then read window.__wf.linie in slices.
// Read only: it switches the active firm (as clicking "Wejdź do firmy" does) and returns to the office firm at the end.
(() => {
  if (window.__wf && !window.__wf.fin) return 'already running ' + window.__wf.done;
  const BIURO = '767942';
  const wf = window.__wf = { done: 0, firm: 0, linie: [], bledy: [], fin: false, start: new Date().toISOString() };
  const html = async (u) => new DOMParser().parseFromString(await (await fetch(u, { credentials: 'include' })).text(), 'text/html');
  const wiersze = (d) => [...d.querySelectorAll('table tbody tr')].map((r) => [...r.querySelectorAll('td')].map((t) => t.innerText.trim().replace(/\s+/g, ' ')).filter(Boolean)).filter((c) => c.length >= 3 && /^\d+$/.test(c[0]));
  const typ = (s) => /pracę/.test(s) ? 'P' : /zlecen/.test(s) ? 'Z' : /dzieło/.test(s) ? 'D' : /organu|menedż/.test(s) ? 'O' : '?';
  (async () => {
    try {
      const firmy = new Map(); // nip -> {id, prac}
      for (let p = 1; p <= 5; p++) {
        const d = await html('/user_company_commons/index/staffs' + (p > 1 ? '/page:' + p : ''));
        let nowe = 0;
        for (const r of d.querySelectorAll('table tbody tr')) {
          const a = r.querySelector('a[href^="/user_companies/login/"]');
          const c = [...r.querySelectorAll('td')].map((t) => t.innerText.trim());
          const i = c.findIndex((x) => /^\d{10}$/.test(x));
          if (!a || i < 0) continue;
          const nip = c[i], id = a.getAttribute('href').split('/').pop();
          if (!firmy.has(nip)) { firmy.set(nip, { id, prac: c[i + 2] }); nowe++; }
        }
        if (!nowe) break;
      }
      wf.firm = firmy.size;
      for (const [nip, f] of firmy) {
        try {
          if (!f.prac || f.prac === '-') { wf.done++; continue; } // no staff this month in the office overview
          await fetch('/user_companies/login/' + f.id, { credentials: 'include' });
          for (let p = 1; p <= 10; p++) {
            const rows = wiersze(await html('/staff_employees/index' + (p > 1 ? '/page:' + p : '')));
            for (const c of rows) { const r = c.slice(1), d = r.filter((v) => /^\d{4}-\d{2}-\d{2}$/.test(v)); wf.linie.push([nip, f.id, r[0], typ(r[1] || ''), d[0] || '', d[1] || ''].join(';')); }
            if (rows.length < 10) break;
          }
        } catch (e) { wf.bledy.push(nip + ': ' + e); }
        wf.done++;
      }
    } catch (e) { wf.bledy.push('lista firm: ' + e); }
    try { await fetch('/user_companies/login/' + BIURO, { credentials: 'include' }); } catch (e) { /* the office firm is chosen again on the next login */ }
    wf.linie = [...new Set(wf.linie)];
    wf.fin = true;
  })();
  return 'started';
})()
