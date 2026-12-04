-- Windykacja: the office's sales invoices read from the wFirma web panel (no API key), the portal's own copy for the
-- debt-collection module (function windykacja, page windykacja.html).
--
--   windykacja_faktury         one row per sales invoice of the office firm (TD CONSULTING GROUP, wFirma firm 767942):
--                              number, dates, amounts, buyer, buyer's NIP, the payment state wFirma shows, and when a
--                              collection last saw it (synced_at)
--   windykacja_faktury_import  one row per load: when the collection ran, whether it was complete, the counts after the
--                              load and the differences since the previous one (newly paid, newly overdue, new, missing)
--
-- Why not `invoices`: that table is also read by the office's external invoice bot, which may write to clients when it
-- sees fresh overdue rows; the portal never writes there. windykacja reads this table first when its data is fresh
-- (logic: supabase/functions/windykacja/panel.ts wybierzZrodlo) and falls back to `invoices` otherwise.
--
-- How it is filled: tools/wfirma-faktury/zbierz.js runs in a logged-in browser on wfirma.pl and collects the sales
-- list month by month with the payment state; tools/wfirma-faktury/wczytaj.py sends the lines to the function
-- windykacja (action import_panel, x-cron-key from Vault via pg_net). Only the function writes (service role):
--   * every invoice seen is upserted with synced_at = the collection's start time;
--   * an invoice missing from a COMPLETE collection (every month of its window read) becomes stan = 'nieznany'
--     (never counted as paid; brak_od says since when); a partial collection marks nothing;
--   * retention (panel.ts planImportu, applied at each load; rows past it are not inserted again):
--       - PAID, issued more than 24 months ago and unchanged for 90 days: deleted;
--       - 'nieznany' (gone from wFirma): deleted 24 months after brak_od;
--       - unpaid or without a payment state ('unpaid', 'undefined'): deleted when the due date (the issue date when
--         there is none) is more than 6 years ago — art. 118 KC: 6 years in general, 3 years for business claims to
--         the end of the calendar year; 6 years is the safety margin, after which the debt is not pursued;
--     load log rows older than 24 months are deleted too.
-- Buyer names of sole traders are personal data (RODO art. 6 ust. 1 lit. b/f — the office's own receivables); they
-- live only here and in the collector's temporary file, readable only by staff with the Windykacja key.
--
-- Purely additive: nothing existing is altered; `invoices` and the function faktury are untouched.

begin;

create table if not exists public.windykacja_faktury (
  numer            text primary key check (char_length(numer) between 1 and 80),   -- wFirma "Nr dokumentu"
  wfirma_id        bigint unique,                                                  -- from the row link, when shown
  ksef             text check (ksef is null or char_length(ksef) <= 80),
  typ              text check (typ is null or char_length(typ) <= 40),             -- document kind when listed
  data_wystawienia date,
  termin           date,                                                           -- payment due date
  razem            numeric(14,2) not null,                                         -- gross total (negative: a correction)
  zaplacono        numeric(14,2),
  pozostalo        numeric(14,2),
  waluta           text not null default 'PLN' check (waluta ~ '^[A-Z]{3}$'),
  nabywca          text check (nabywca is null or char_length(nabywca) <= 200),
  nabywca_nip      text check (nabywca_nip is null or nabywca_nip ~ '^[0-9]{10}$'),
  nip_zrodlo       text check (nip_zrodlo is null or nip_zrodlo in ('kontrahent', 'faktura')),  -- wFirma contractor list / invoice view
  stan             text not null check (stan in ('paid', 'unpaid', 'undefined', 'nieznany')),
  stan_wfirma      text not null check (stan_wfirma in ('paid', 'unpaid', 'undefined')),   -- the last state wFirma showed
  zrodlo           text not null default 'panel' check (zrodlo = 'panel'),
  synced_at        timestamptz not null,                                           -- start of the last collection that saw it
  pierwszy_raz     timestamptz not null default now(),
  zmieniono_at     timestamptz not null default now(),                             -- the last change of its content
  brak_od          timestamptz,                                                    -- missing from a complete collection since
  constraint windykacja_faktury_nieznany check ((stan = 'nieznany') = (brak_od is not null))
);
create index if not exists windykacja_faktury_nip on public.windykacja_faktury (nabywca_nip);
create index if not exists windykacja_faktury_stan on public.windykacja_faktury (stan, termin);
create index if not exists windykacja_faktury_synced on public.windykacja_faktury (synced_at desc);

create table if not exists public.windykacja_faktury_import (
  id          uuid primary key default gen_random_uuid(),
  at          timestamptz not null default now(),                                  -- when it was loaded
  pobrano_at  timestamptz not null,                                                -- when the collection started
  pelny       boolean not null,                                                    -- every month of the window read
  od          date,
  do_dnia     date,
  wierszy     integer not null,
  nowe        integer not null default 0,
  zmienione   integer not null default 0,
  nieznane    integer not null default 0,
  odrzucone   integer not null default 0,
  usuniete    integer not null default 0,
  liczby      jsonb not null,                                                      -- counts after the load (paid, unpaid, overdue…)
  roznice     jsonb not null,                                                      -- since the previous load (numbers only, no names)
  uwagi       jsonb,
  kto         text not null,
  constraint windykacja_faktury_import_rozmiar check (pg_column_size(liczby) < 20000 and pg_column_size(roznice) < 60000 and (uwagi is null or pg_column_size(uwagi) < 20000))
);
create index if not exists windykacja_faktury_import_at on public.windykacja_faktury_import (at desc);

alter table public.windykacja_faktury enable row level security;
alter table public.windykacja_faktury_import enable row level security;
revoke all on public.windykacja_faktury, public.windykacja_faktury_import from public, anon, authenticated;
grant select on public.windykacja_faktury, public.windykacja_faktury_import to authenticated;
drop policy if exists windykacja_faktury_select on public.windykacja_faktury;
create policy windykacja_faktury_select on public.windykacja_faktury for select to authenticated
  using (public.has_portal_section('onboarding') and public.portal_moze('ksiegowosc.windykacja'));
drop policy if exists windykacja_faktury_import_select on public.windykacja_faktury_import;
create policy windykacja_faktury_import_select on public.windykacja_faktury_import for select to authenticated
  using (public.has_portal_section('onboarding') and public.portal_moze('ksiegowosc.windykacja'));

commit;

-- No schedule here: the collector runs in a browser on the office's computer every working day (README in
-- tools/wfirma-faktury). The existing job portal-windykacja ('sprawdz', every 3 hours) also gives the accounting
-- person a task when the newest collection is older than 2 working days.

-- ROLLBACK (nothing else depends on these objects; windykacja falls back to `invoices` by itself):
--   drop table if exists public.windykacja_faktury_import, public.windykacja_faktury;
