# Weekly wFirma ↔ Rejestr reconciliation

wFirma's public API has no employees module, so the staff lists are read in the owner's Chrome
(logged in to wfirma.pl, office account) and loaded into the portal function `wfirma-zgodnosc`.

1. Open https://wfirma.pl/user_company_commons/index/staffs in a tab, run `zbierz.js` with javascript_tool; poll `({d:window.__wf.done,n:window.__wf.firm,fin:window.__wf.fin,b:window.__wf.bledy})`
   until `fin` (≈ 3–5 min).
2. Read `window.__wf.linie.slice(i, i+90)` in slices, append the lines to a local file (scratchpad, never the repo — personal data).
3. `uv run python tools/wfirma-sverka/wczytaj.py FILE` (dry run) — check the summary; then `--real`.
4. Results: portal → Import pracowników → „Zgodność z wFirma”; tasks for HR in Zadania. Delete the local file.
Never archive or edit cards by hand from this list; the function creates cards for people missing in the Rejestr
and tasks for everything else (owner's decisions of 2026-11-27).
