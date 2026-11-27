-- Zgodność z wFirma: the weekly comparison of each client firm's staff in wFirma (Kadry) with the portal's Rejestr.
-- Apply once against the shared TD CONSULTING GROUP project (before deploying the function `wfirma-zgodnosc`).
--
--   wfirma_migawki  one list read from wFirma (the JSON handed to the function `wfirma-zgodnosc`) and what came of it.
--                   The list itself (names, contract dates) is readable by the service role only; the portal reads
--                   the date, the counts and the summary.
--   wfirma_roznice  the differences of one list, person by person, and what was done: a card created in the Rejestr,
--                   a task for the firm's HR person, or reported only. Readable by Kadry staff with "Import
--                   pracowników" (kadry.import) — the import page shows them.
-- Written only by the function (service role). Retention (RODO, minimisation): the function keeps the last 8 lists
-- and nothing older than 9 weeks; the differences go with their list (on delete cascade).

create table if not exists public.wfirma_migawki (
  id           bigint generated always as identity primary key,
  wczytano_at  timestamptz not null default now(),
  pobrano_at   timestamptz not null,                                  -- when the list was read in wFirma
  suma         text not null unique check (suma ~ '^[0-9a-f]{64}$'),  -- the same list loaded twice is one list
  kto          text not null check (char_length(kto) between 1 and 200),
  firm         int not null check (firm >= 0),
  osob         int not null check (osob >= 0),
  podsumowanie jsonb not null default '{}'::jsonb,                   -- counts only, no names
  dane         jsonb not null                                         -- the list as validated
);
create index if not exists wfirma_migawki_at on public.wfirma_migawki (wczytano_at desc);

create table if not exists public.wfirma_roznice (
  id            bigint generated always as identity primary key,
  migawka_id    bigint not null references public.wfirma_migawki (id) on delete cascade,
  nip           text not null check (nip ~ '^[0-9]{10}$'),
  firma         text check (firma is null or char_length(firma) <= 300),
  rodzaj        text not null check (rodzaj in ('brak_w_portalu', 'brak_w_wfirma', 'koniec_w_wfirma', 'inna_firma', 'inna_data', 'archiwum_aktywny', 'organ', 'umowa_nieznana', 'firma_pusta')),
  osoba         text check (osoba is null or char_length(osoba) <= 200),
  worker_id     uuid,                                                  -- the Rejestr card (also the one just created)
  wf            jsonb,                                                 -- {umowa, od, do} in wFirma
  portal        jsonb,                                                 -- {status, u_od, u_do, bezterminowo} in the Rejestr
  dzialanie     text not null check (dzialanie in ('karta', 'zadanie', 'tylko_raport')),
  zadanie_klucz text,                                                  -- portal_zadania.klucz
  wynik         text check (wynik is null or char_length(wynik) <= 300) -- what happened (or why not)
);
-- the checks again, so the file can be re-applied over an earlier version of the table
alter table public.wfirma_roznice drop constraint if exists wfirma_roznice_rodzaj_check;
alter table public.wfirma_roznice add constraint wfirma_roznice_rodzaj_check check (rodzaj in ('brak_w_portalu', 'brak_w_wfirma', 'koniec_w_wfirma', 'inna_firma', 'inna_data', 'archiwum_aktywny', 'organ', 'umowa_nieznana', 'firma_pusta'));
alter table public.wfirma_roznice drop constraint if exists wfirma_roznice_dzialanie_check;
alter table public.wfirma_roznice add constraint wfirma_roznice_dzialanie_check check (dzialanie in ('karta', 'zadanie', 'tylko_raport'));
create index if not exists wfirma_roznice_migawka on public.wfirma_roznice (migawka_id, nip);

alter table public.wfirma_migawki enable row level security;
alter table public.wfirma_roznice enable row level security;
revoke all on public.wfirma_migawki, public.wfirma_roznice from anon, authenticated;
-- the portal reads the summary of a list, never the list itself
grant select (id, wczytano_at, pobrano_at, kto, firm, osob, podsumowanie) on public.wfirma_migawki to authenticated;
grant select on public.wfirma_roznice to authenticated;
drop policy if exists wfirma_migawki_select on public.wfirma_migawki;
create policy wfirma_migawki_select on public.wfirma_migawki for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.import'));
drop policy if exists wfirma_roznice_select on public.wfirma_roznice;
create policy wfirma_roznice_select on public.wfirma_roznice for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.import'));

-- an employer found only in wFirma is added to Baza klientów the way scans add one (klient_auto.ts), marked as
-- coming from wFirma; it waits "do ustalenia" with the others until an administrator sets its caretakers
alter table public.klienci_ze_skanow drop constraint if exists klienci_ze_skanow_zrodlo_nip_check;
alter table public.klienci_ze_skanow add constraint klienci_ze_skanow_zrodlo_nip_check
  check (zrodlo_nip in ('dokument', 'nazwa', 'krs', 'wfirma'));
