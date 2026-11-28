-- Performance (2026-11-28) — PREPARED, NOT APPLIED.
--
-- What was measured (pg_stat_statements, pg_stat_user_tables, Supabase performance advisor, EXPLAIN ANALYZE):
--   * Every portal table is small (largest: invoices 786 rows, zatrudnienie_zgloszenia 284, poczta_wiadomosci 239,
--     klienci_baza / portal_klienci 128). Warm, a sequential scan of any of them takes ~0.2 ms; the slow figures in
--     pg_stat_statements (means of 30-110 ms, maxima ~1 s on one-row lookups) are stalls of the instance, not plans.
--     So indexes here are cheap insurance for growth and for FK checks on deletes, not a big win today.
--   * RLS: the portal policies call has_portal_section() / portal_moze() / is_portal_*() with constant arguments;
--     the planner already evaluates them once per query ("One-Time Filter" in EXPLAIN), so wrapping them in
--     (select ...) changes nothing measurable. The advisor's only auth_rls_initplan warning is on a table of another
--     app (public.attachments), which this file does not touch. No policy is changed here.
--
-- Additive and idempotent: CREATE INDEX IF NOT EXISTS only, portal tables only. Each index is a few kB.
-- (Plain CREATE INDEX takes a short write lock; on tables of this size it lasts milliseconds. If the file is ever
--  run by hand outside a transaction, CONCURRENTLY can be added to each line.)

-- ---------------------------------------------------------------- lookups the edge functions make by NIP
-- klient, klient-by-nip, akta, umowy, telegram-grupa: portal_klienci?nip=eq.<nip> / nip=in.(...) — there was no
-- index on nip (only the primary key on id).
create index if not exists portal_klienci_nip on public.portal_klienci (nip);

-- ---------------------------------------------------------------- lists the pages page through
-- rejestr.js / kontrola.js / import.js: zatrudnienie_zgloszenia ordered by created_at, in pages of 1000;
-- portal-shell.js counts status = 'nowe' on every staff page load (the badge).
create index if not exists zatrudnienie_zgloszenia_created on public.zatrudnienie_zgloszenia (created_at desc);
create index if not exists zatrudnienie_zgloszenia_nowe on public.zatrudnienie_zgloszenia (created_at desc) where status = 'nowe';

-- ksiegowosc.js: ksieg_zamkniecia .in('okres', …).order('okres').order('nip') — the primary key is (nip, okres),
-- which cannot serve a filter on okres alone.
create index if not exists ksieg_zamkniecia_okres on public.ksieg_zamkniecia (okres, nip);

-- history.js: portal_doc_history ordered by created_at desc, limit 300.
create index if not exists portal_doc_history_created on public.portal_doc_history (created_at desc);

-- ---------------------------------------------------------------- foreign keys without a covering index
-- (Supabase advisor "unindexed_foreign_keys", portal tables only). Without them a delete or key change on the
-- referenced row scans the referencing table.
create index if not exists poczta_wiadomosci_zadanie on public.poczta_wiadomosci (zadanie_id) where zadanie_id is not null;
create index if not exists portal_doc_history_user on public.portal_doc_history (user_id);
create index if not exists portal_pracownicy_zastepca on public.portal_pracownicy (zastepca) where zastepca is not null;
create index if not exists portal_workers_created_by on public.portal_workers (created_by);
create index if not exists klient_subskrypcje_zaproszenie on public.klient_subskrypcje (zaproszenie) where zaproszenie is not null;
create index if not exists klient_zgody_subskrypcja on public.klient_zgody (subskrypcja) where subskrypcja is not null;
create index if not exists umowy_dokumenty_szablon on public.umowy_dokumenty (szablon) where szablon is not null;

-- Akta tables: another change set is being prepared for them at the same time — apply this part after it, and
-- check first that it did not add the same index under another name.
create index if not exists akta_skany_rodzic on public.akta_skany (rodzic) where rodzic is not null;
create index if not exists akta_podczesci_kara on public.akta_podczesci (kara_id) where kara_id is not null;

-- Refresh planner statistics of the tables above (n_live_tup in pg_stat_user_tables was far off, e.g. 4 for the
-- 128 rows of portal_klienci, and no autovacuum/analyze had run on most of them).
analyze public.portal_klienci, public.zatrudnienie_zgloszenia, public.ksieg_zamkniecia, public.portal_doc_history,
  public.poczta_wiadomosci, public.portal_pracownicy, public.portal_workers, public.klient_subskrypcje,
  public.klient_zgody, public.umowy_dokumenty, public.akta_skany, public.akta_podczesci, public.klienci_baza;
