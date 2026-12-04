# Faktury sprzedaży biura z panelu wFirma → Windykacja

There is no wFirma API key (WFIRMA_APP_KEY), so the function `faktury` cannot sync. The office's sales invoices are read
in the owner's Chrome, logged in to wfirma.pl, and loaded into the portal table `windykacja_faktury` (migration
`supabase/migrations/windykacja_faktury.sql`). The module Windykacja reads that table whenever it is fresh or newer than
`invoices`. The portal never writes to `invoices`, because the office's notification bot reads it.

## One run (every working day)

1. In the wFirma tab, enter the office firm: open `https://wfirma.pl/user_companies/login/767942`, then
   `https://wfirma.pl/invoices/index/all` and wait until the list renders. Do not open `/user_company_commons/…` in
   between, because it drops the firm context.
2. Optional: `window.__fkOpts = { miesiecy: 36 }` (default). For a deeper refresh of old unpaid invoices, e.g. on the
   first working day of a month, use `{ od: '2019-01' }`.
3. Run `zbierz.js` with javascript_tool. Poll counts only:
   `({k: window.__fk.krok, d: window.__fk.done, n: window.__fk.all, fin: window.__fk.fin, b: window.__fk.bledy, f: window.__fk.faktur, p: window.__fk.plik})`
   until `fin` (about 3–6 min for 36 months: 4 list passes per month plus invoice views for open invoices without a NIP).
   At the end the script puts the list filters back exactly as they were (`window.__fk.filtry_przywrocone`). If `bledy`
   says "filtry NIE przywrócone", set them back by hand to the values it prints.
4. The lines never pass through the browser tool or the model: when the run ends, the browser saves them straight to
   `~/Downloads/wfirma-faktury-YYYYMMDD-HHMM.txt` (the name is in `window.__fk.plik`; line 0 is `#META {...}`). The
   lines are not kept in `window.__fk`. Never read the file into the chat and never put it in the repo: it holds buyer
   names and NIPs. If `plik` is empty and `bledy` says "plik NIE zapisany", allow downloads for wfirma.pl and run again.
5. `uv run python -I tools/wfirma-faktury/wczytaj.py ~/Downloads/wfirma-faktury-YYYYMMDD-HHMM.txt`. This is a dry run:
   the function plans the load and answers with the counts (the script prints counts only, in both modes). Check
   `pelny`, `wierszy`, `odrzucone`, `nieznane` and `liczby`. Then run the same command with `--real`.
6. Delete the file: `rm ~/Downloads/wfirma-faktury-YYYYMMDD-HHMM.txt`.

The `--real` load upserts every invoice it saw (`synced_at` = start of the collection). Only after a **complete**
collection (`pelny`: every month of the window read without error, firm confirmed, no rejected line), it also:

- marks invoices of the window that wFirma no longer lists as `nieznany`. They are never counted as paid (deleted only
  by retention, below), and an automatic unblock that needs them waits;
- closes the task "Faktury z wFirma nieaktualne";
- runs the Windykacja check at once (automatic unblock, "zablokować?" tasks).

A partial collection only refreshes what it saw. A file older than the last load is refused, and so is a file collected
more than 4 days ago.

## When the browser cannot download

The built-in browser of the desktop app does not save a script download, and it blocks `fetch` from wfirma.pl to
loopback. Then run `uv run python -I tools/wfirma-faktury/odbior.py <scratch dir>` and set
`window.__fkOpts = { ..., przerwa: 0, odbior: http://127.0.0.1:8799/zapisz }`: at the end the collector submits a hidden
form (a navigation, allowed) and the receiver writes the file. `przerwa: 0` avoids timers, which a hidden tab throttles
to about one a minute. Afterwards open `https://wfirma.pl/invoices/index/all` again and stop the receiver.

## Constant control

- Every working day, one run as above (the orchestrator's local scheduled task: collector in the browser, then the
  loader with `--real` when the dry run shows `pelny: true` and no unusual `nieznane`).
- In the portal, the box "Kontrola faktur" on Księgowość → Windykacja shows:
  - the time of the last collection, and whether it was complete;
  - counts of paid, unpaid and overdue invoices (with PLN totals), invoices without a payment state, open invoices
    without the buyer's NIP, and invoices gone from wFirma;
  - the differences since the previous collection: newly paid, newly overdue, new, gone. Only invoice numbers are
    listed, never names.
- The cron job `portal-windykacja` (every 3 h) gives the default accounting person one task when the newest complete
  collection is older than 2 working days (weekends and public holidays are not counted). The next complete load closes
  the task.
- Freshness of the data for decisions stays at 24 h (`logic.ts` SWIEZE_H). On older data, a demand or a block needs the
  person's confirmation, and the automatic unblock waits.

## What is read and how

- Sales list: `POST /invoices/indexTable/all/0/0/0/0/0/null/0/0` with `filters[year]`, `filters[month]`,
  `filters[paymentstate]` (`''` all, `unpaid`, `paid`, `undefined`), `filters[ksef]` (kept as it was) and
  `setColumns=true`. Paging uses `page=next` until a page brings nothing new. Cells are read by the header, which sits in
  a separate table.
- Buyer's NIP: wFirma's contractor list (contractor id from the row link → NIP), else the invoice view
  (`/invoices/view/<id>`, the one valid NIP that is not the office's own 7831916366). It is never matched by name. If an
  invoice view lacks the office's NIP, the run stops (wrong firm).
- Retention (at each load; a row past it is not inserted again): a paid invoice issued more than 24 months ago and
  unchanged for 90 days; a `nieznany` invoice 24 months after `brak_od`; an unpaid invoice or one without a payment state
  whose due date (the issue date when there is none) is more than 6 years ago (art. 118 KC, with a margin). Load log
  rows older than 24 months are deleted. The same periods are in rodo.html.

## Tests

- `deno test -A tools/wfirma-faktury/zbierz_test.ts`: the parsing, on fictional fragments in `test/`.
- `uv run python -I tools/wfirma-faktury/test_wczytaj.py`: the loader on a fictional file, sending nothing.
- `deno test -A supabase/functions/windykacja/panel_test.ts` and `handlers_test.ts`: mapping, plan, import, source
  choice, staleness task.
